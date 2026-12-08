# xLabs night job

One read-only script that checks an xLabs gateway fleet and prints four numbers. It runs on
your own server; nothing here depends on anyone's laptop.

## Files

| file | what it is |
| --- | --- |
| `xlabs_night_job.py` | the whole job, one file, standard library plus paho-mqtt |
| `xlabs_night_job_config.json` | broker address, topic prefix, timings. Credentials go here or in the environment |
| `xlabs_night_job_requirements.txt` | one dependency: `paho-mqtt` |
| `gateways.txt` | the fleet list the job walks. Rebuilt at the start of every run from the Daily Report sheet (see below), so do not edit it by hand |
| `xlabs_night_job_seed.json` | what we know today: every gateway's state and every meter's last result (1,446 gateways, 7,849 meters), so the first daily run is useful instead of blind |
| `xlabs_night_job_state.db` | created on first run. All state lives here |
| `meter_map.csv` | meter lists we hold from the sheet, `gwid,serial,model` one per line (7,602 rows, 1,257 gateways). Fills in meters for modems we have never seen online. Optional |
| `new_items.txt` | the day's new meters and modems, dropped in by hand. Optional, see below |

Put all of them in one directory. The script reads and writes only that directory.

## The fleet list comes from the sheet

At the start of every run, before anything is probed, the job rebuilds `gateways.txt` from the
current Daily Report sheet: every number 1..1450, plus whatever ids the sheet lists above 1450.
It reads the sheet as a `.csv` or as the `.xlsx` workbook the app exports, with no extra package.

Three config keys control it:

| key | meaning |
| --- | --- |
| `fleet_sheet_dir` | the app's legacy folder, `<DATA_DIR>/legacy`. Today's date folder is used; if today has no sheet, it walks back to the newest one that does |
| `fleet_sheet_name` | the workbook name inside the date folder. `legacy-modems.xlsx` |
| `fleet_sheet_lookback_days` | how far back to walk. 30 |
| `fleet_source_url` | optional. If set, the sheet is fetched from this URL instead (http or https, csv or xlsx) |
| `fleet_source_csv` | optional. Read from this path when neither of the above is set |
| `fleet_source_file` | where a fetched sheet is saved, so the last one fetched can be inspected |
| `fleet_range_max` | the number range that is filled in full. 1450 today |

The sheet is the app's own Daily Report workbook, so the job reads its `Gateway Name (Modem)`
column as-is, and says which sheet it used in the run log, with the age when it had to walk back
(`read from today's sheet ...` or `read from sheet ... (3 days old)`).

If the sheet cannot be read, or comes back with implausibly few gateway names, the job does not
rebuild: it keeps the existing `gateways.txt` and prints a line starting with `FLEET LIST NOT
REBUILT` that says why and how many ids it is keeping. A stale list is never silent, and a bad
sheet can never leave a half-written list behind (the rebuild writes a temp file and moves it
into place).

## Install

```
python3 -m pip install -r xlabs_night_job_requirements.txt
python3 xlabs_night_job.py selftest
```

`selftest` needs no network and no broker. It prints 50 checks and fails loudly if anything
other than a read could ever be published, or if the nightly run would ever read a meter that
it is not supposed to touch.

## Configure

Open `xlabs_night_job_config.json` and fill in `username` and `password`, or leave them empty
and set `MQTT_USER` and `MQTT_PASS` in the service environment, which is the safer place for
them. If the file holds the password, `chmod 600` it.

```json
{
  "broker": "mqtt.xlabstechnology.com",
  "port": 1883,
  "topic_prefix": "xlabs/gw",
  "attempts": 3,
  "timeouts_seconds": [8, 12, 20],
  "meter_timeouts_seconds": [12, 12, 12],
  "concurrency": 20
}
```

`attempts` is how many tries each gateway and each problem meter gets. `timeouts_seconds` is
the wait for each of those tries, in order. `concurrency` is how many gateways are worked on at
the same time; meters on one gateway are always read one after another.

## Modes

```
python3 xlabs_night_job.py daily      # the nightly run
python3 xlabs_night_job.py full       # every meter of every online modem, only on the button
python3 xlabs_night_job.py survey     # the full survey from scratch: scan, every modem, every meter list, every meter. Scheduled every 48 h at 23:00 Cairo
python3 xlabs_night_job.py nightly    # the retry: what is new, every offline modem, every meter that did not answer. Scheduled every day at 21:00 Cairo
python3 xlabs_night_job.py daily --plan    # say exactly what tonight would touch, no connection
python3 xlabs_night_job.py readout    # print the numbers from stored state, no network
python3 xlabs_night_job.py selftest   # prove the read-only guard, no network
```

`daily` does exactly this, in this order, and nothing else:

1. ask every modem currently known offline whether it is online now, 3 tries each
2. every meter of a modem that is still offline goes in as a problem, reason
   `modem is offline`, state `No reason`. No read is sent to it, because the modem is not there
3. the day's new meters and modems from `new_items.txt`, one read each
4. three retries on the meters that came back as problems last time. A meter that reads is
   online again. Handshake failures are set aside and not retried
5. the numbers

`daily` never reads the meters of a healthy online modem. It does not ask a healthy modem
anything at all. `--plan` prints that list without connecting to the broker, so anyone can see
the night's work before it runs.

`full` is the Run now button: it asks every modem in `gateways.txt`, reads the meter list of
every online modem that has none, reads every meter once, then retries every problem with the
handshake failures included. That is the only path that touches the whole fleet.

### The day's new meters: `new_items.txt`

One per line, plain text, next to the script. The file is read at the start of each `daily` run
and then left alone; the job never edits or deletes it, so empty it yourself when the day's
list is done, or leave it and the same meters are read again the next night (harmless, one
read each).

```
XL01448_4GR4 77788899        # a new meter on a known modem: one read
XL01448_4GR4                 # a new modem: its meter list is read, then its meters
XL01448_4GR4 77788899 LUN-LSM10   # model is optional, it is passed through in the read
```

Commas work as well as spaces. Blank lines and lines starting with `#` are ignored. If the
file is absent the step is skipped, so a night with nothing new needs no file.

Exit code is 0 when the run finished, 2 on a configuration problem (no broker, no paho-mqtt),
and 1 only if the selftest fails. A run that the broker interrupts stops itself, leaves its
state, and resumes where it stopped on the next invocation.

## The four numbers

```
1. Modems online: 1,389 of 1,446   (45 offline, 0 not yet checked)
2. Meters online: 7,440 of 7,850
3. Meters offline: 410
4. Meters offline that have a problem: 202
```

Number 4 is the one that needs a sentence. Of the meters that did not answer, some sit on a
gateway that answers its other meters, and there the fault is the meter. The rest sit on a
gateway that answers no meter at all, and there the fault is the modem or the bus behind it.
The readout prints both halves, so a dead modem is never counted as a hundred dead meters.

## Read-only, by construction

Exactly three things can ever be published:

```
cmd "info"  to  xlabs/gw/<id>/cmd                         (is this gateway alive)
cmd "read"  to  xlabs/gw/<id>/cmd      with msr and mt    (read one meter)
cmd "read"  to  xlabs/gw/<id>/config   with {"meters": []} (read the meter list)
```

Every publish passes through one function that refuses any other command name (`config`,
`open`, `close`, `ota`, `restart`, anything else), any other topic, any payload key outside
the allowed set, a read that carries a real meter list, and a gateway id that does not match
the topic. The script subscribes only to `xlabs/gw/+/rsp` and `xlabs/gw/+/readings`, which are
replies the fleet sends anyway. There is no code path that can write a configuration, open or
close a valve, or trigger an update. `selftest` demonstrates that.

## What it stores

`xlabs_night_job_state.db` (SQLite, created next to the script) holds the gateway list with its
state, the meter list with each meter's last result, and one row per check per run so a
half-finished run can resume and so any number can be traced back to the reply that produced it.

If the database is empty, the script loads `xlabs_night_job_seed.json` first, so day one starts
from what is already known rather than from nothing.

A meter the fleet reports on its readings topic is added to the state automatically, even if it
was missing from that gateway's meter list. That is how new meters show up without a full sweep.

## What a meter's state says

The dashboard gets one state per meter, and the state is never invented:

| state | when |
| --- | --- |
| `Online` | the meter answered the read with `st: ok` |
| `Meter timeout` | nothing came back at all, three times |
| the device's own words | the modem answered with `st: error`; the text is copied verbatim, and only these four have ever been seen: `Handshake request timeout`, `Readout request timeout`, `Failed to decode identification response`, `Readout response parse error` |
| `No reason` | the meter was never asked, because its modem is offline. The reason on the row is `modem is offline` |

`Handshake request timeout` is a modem that could not finish talking to the meter. It is kept
apart from `Meter timeout` (silence), it is not retried on a schedule, and it is retried only
by the Run now button. Api Status and Disabled from the sheet are never used as a device reason.

## Counting rules (2026-12-08)

- One serial is one meter. A serial listed on two modems is counted once, in its best state (online, then problem, then not read).
- A gateway status the job does not know (the seed once held `heard`) is treated as not yet checked and is asked in the next survey.
- The readout warns when modems it knows are not in `fleet-ids.txt`, since those are not polled.
