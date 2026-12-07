# xLabs night job

One read-only script that checks an xLabs gateway fleet and prints four numbers. It runs on
your own server; nothing here depends on anyone's laptop.

## Files

| file | what it is |
| --- | --- |
| `xlabs_night_job.py` | the whole job, one file, standard library plus paho-mqtt |
| `xlabs_night_job_config.json` | broker address, topic prefix, timings. Credentials go here or in the environment |
| `xlabs_night_job_requirements.txt` | one dependency: `paho-mqtt` |
| `gateways.txt` | the fleet list, one gateway id per line (1,446 ids) |
| `xlabs_night_job_seed.json` | what we know today: every gateway's state and every meter's last result (1,446 gateways, 7,849 meters), so the first daily run is useful instead of blind |
| `xlabs_night_job_state.db` | created on first run. All state lives here |

Put all of them in one directory. The script reads and writes only that directory.

## Install

```
python3 -m pip install -r xlabs_night_job_requirements.txt
python3 xlabs_night_job.py selftest
```

`selftest` needs no network and no broker. It prints 20 checks and fails loudly if anything
other than a read could ever be published.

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
python3 xlabs_night_job.py daily      # the 18:00 run
python3 xlabs_night_job.py full       # a full sweep, only when someone presses the button
python3 xlabs_night_job.py readout    # print the four numbers from stored state, no network
python3 xlabs_night_job.py selftest   # prove the read-only guard, no network
```

`daily` does exactly this, in this order:

1. every gateway currently known offline, 3 tries each
2. every online gateway that still has no meter list, 3 tries each
3. every meter currently known to be a problem, 3 tries each
4. the four numbers

`full` adds a sweep of every gateway in `gateways.txt` and one read of every meter, then
retries whatever failed, then prints the same four numbers.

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
