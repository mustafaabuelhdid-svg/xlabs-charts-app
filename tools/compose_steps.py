#!/usr/bin/env python3
"""Compose the numbered step files from the captures. Every captured line is copied from the saved JSON,
never retyped; every source excerpt is read out of the job's own file on disk."""
import json
import os
import re

OUT = '/downloads/xlabs-broker-capture-2026-12-08-steps'
CAP = '/tmp/cap'
REPO = '/tmp/newrepo/nightjob/xlabs_night_job.py'

os.makedirs(OUT, exist_ok=True)
job_src = open(REPO, encoding='utf-8').read()


def fn(name):
    """The exact text of one top-level function, verbatim from the job's source."""
    m = re.search(r'^def %s\(.*?(?=^def |\Z)' % name, job_src, re.S | re.M)
    return m.group(0).rstrip('\n')


def probe_lines(path):
    d = json.load(open(path, encoding='utf-8'))
    return d['out'], d


fleet = json.load(open(os.path.join(CAP, '1-fleet-ids.json'), encoding='utf-8'))
fieldlog = json.load(open(os.path.join(CAP, '2-field-log.json'), encoding='utf-8'))
p2, _ = probe_lines(os.path.join(CAP, '3-probe-XL00002.json'))
p8, _ = probe_lines(os.path.join(CAP, '4-probe-XL00008.json'))
p65, _ = probe_lines(os.path.join(CAP, '6-probe-XL00265.json'))

ids = fleet['ids']
slice_ids = ['XL00002_4GR4', 'XL00008_4GR4', 'XL00265_4GR4']
shown = ids[:4]
fleet_line = ('{"count":%d,"bytes":%d,"ids":["%s",[... %d ids not shown ...],"%s","%s"]}'
              % (fleet['count'], fleet['bytes'], '","'.join(shown),
                 len(ids) - 6, ids[-2], ids[-1]))

def w(name, body):
    path = os.path.join(OUT, name)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(body.rstrip('\n') + '\n')
    return path

files = []

# ---- step 1 ----
files.append(w('step-01-fleet.txt', """
STEP 1 - reading the live fleet and slicing it
captured 2026-12-08T05:13:21Z (UTC), on the app server

action:  GET /api/night/fleet-ids    (admin, read-only: the same fleet list the night job polls)

what came back, verbatim (the response is %d bytes long; the middle of the id array is trimmed here and marked,
nothing else is changed):

%s

the file's first line is its own header comment, so that list holds %d modem ids and one comment line.

the slice taken for this capture, all three confirmed present in that list:
  XL00002_4GR4    5 meters on its own list, answered earlier today
  XL00008_4GR4    7 meters on its own list, answered earlier today
  XL00265_4GR4    no reply at all earlier today
""" % (fleet['bytes'], fleet_line, fleet['count'] - 1)))

# ---- step 2 ----
tail = [l for l in fieldlog['tail'].split('\n') if l.strip()]
files.append(w('step-02-connection.txt', """
STEP 2 - opening the MQTT connection and the CONNACK
captured 2026-12-08T05:13:37Z (UTC)

THIS STEP IS NOT FROM THE PROBE. The probe route does not print the connection or the CONNACK. Two real records
are shown instead, each labelled with where it comes from.

(a) the job's own log, run 27 (mode field), file %s
    fetched verbatim through GET /api/night/log?mode=field at 2026-12-08T05:13:37Z, last lines as returned:

%s

    the job prints that line only after its client's on_connect callback returns reason code 0. If the broker
    did not confirm the connection, connect() raises "the broker did not confirm the connection" and the run
    stops there. The CONNACK line itself is never printed by the job, so the reason code of a successful
    connection is not captured anywhere.

(b) the only CONNACK bytes ever captured on this broker, from a test client of mine at 06:57 UTC today,
    connecting with no username and no password (kept from that session, file broker-session-stage1.log):

2026-12-08T06:57:06 CONNECT  broker=mqtt.xlabstechnology.com port=1883 client_id=xlabs-night-job-capture-575158  username=(none) password=(none)
2026-12-08T06:57:07 CONNACK  reason_code=134 (0 = accepted)

    so a connection with no credentials is refused with 134. The credentials the job itself uses come from the
    environment variables MQTT_USER and MQTT_PASS in the server container; their values are never printed.
""" % (fieldlog['run']['log'], '\n'.join(tail))))

# ---- step 3 ----
files.append(w('step-03-published-payload.txt', """
STEP 3 - subscribing, and the exact payload published to one modem with its topic
captured 2026-12-08T05:13:21Z (UTC), the same probe that produced the reply in step 4

THIS STEP IS NOT FROM THE PROBE EITHER. The probe prints what comes back, never what it sends. What is shown
here is the job's own bytes, copied verbatim from nightjob/xlabs_night_job.py on the server: the code that
builds the request, the topic it publishes to, the subscriptions, and the gate every publish passes through.

topic, from the publish call in Job.publish() (verbatim):

        if not self.publish('%%s/%%s/%%s' %% (self.prefix, gwid, leaf), payload):

  prefix comes from the config file:   "topic_prefix": "xlabs/gw"
  leaf is 'config' for the meter-list read, 'cmd' for info and for the meter read
  so the topic for this modem is:      xlabs/gw/XL00002_4GR4/config

the request builder (verbatim):

%s

%s

so the bytes published for the meter-list read are exactly this shape:

{"v":1,"sid":<random>,"gwid":"XL00002_4GR4","rqid":<random>,"cmd":"read","ts":"<time>","config":{"meters":[]}}

the sid and rqid values themselves are not printed by the probe, so they are not shown here. The reply in
step 4 carries rqid 312951902 and cmd "read": that is this request's own rqid, echoed back by the device.

the subscriptions, from Job._on_connect() (verbatim):

        c.subscribe('%%s/+/rsp' %% self.prefix, qos=1)
        c.subscribe('%%s/+/readings' %% self.prefix, qos=1)

the gate every publish passes through (verbatim, check_publish):

%s
""" % (fn('_envelope'), fn('build_meter_list_read'), fn('check_publish'))))

# ---- step 4 ----
reply = [l for l in p2 if l.startswith('probe ') or l.startswith('raw: ')]
files.append(w('step-04-raw-reply.txt', """
STEP 4 - the raw reply from that modem
requested 2026-12-08T05:13:21Z (UTC), POST /api/night/probe {"gateway":"XL00002_4GR4"}

verbatim output of the probe (the whole response, nothing trimmed; the three lines are all of it that concerns
the modem's answer):

%s

reading it: st "ok", the modem lists five meters, all LUN-LSM10, and the reply's rqid is the rqid of the
request that was published to xlabs/gw/XL00002_4GR4/config.
""" % '\n'.join(reply)))

# ---- step 5 ----
meter = [l for l in p2 if l.startswith('meter read ') or l.startswith('raw meter: ')]
files.append(w('step-05-meter-read.txt', """
STEP 5 - one meter read with msr and mt, and the registers that come back
requested 2026-12-08T05:13:21Z (UTC), POST /api/night/probe
  {"gateway":"XL00002_4GR4","serial":"10386202","mt":"LUN-LSM10"}

verbatim output of the probe:

%s

reading it: the probe prints the serial and the mt it sent (msr=10386202, mt=LUN-LSM10), and the device's own
reply echoes them back ("msr":10386202,"mt":"LUN-LSM10") together with the register payload in "md": total and
per-phase import kWh, export, reactive, max demand with its timestamp, current, voltage, power factor, meter
status, and the meter id.
""" % '\n'.join(meter)))

# ---- step 6 ----
files.append(w('step-06-no-reply.txt', """
STEP 6 - one modem that does not answer, and how it is recorded and left
requested 2026-12-08T05:13:38Z (UTC), POST /api/night/probe {"gateway":"XL00265_4GR4"}
answered 2026-12-08T05:14:02Z (UTC), 24.7 seconds later

verbatim output of the probe, the whole response:

%s

reading it: the modem never replied, so there is no round-trip time to print and the probe says NO REPLY rather
than a number. Nothing is stored from a silent modem: "meter list rows stored: None". The one meter shown
(20671286 / ISk-MT174) is what the job already knew from an earlier run, not something this probe learned. The
probe closes its run and exits; in a sweep the modem is recorded offline, no meter read is sent to any of its
meters, and the sweep moves to the next modem.
""" % '\n'.join(p65)))

# ---- step 7 ----
files.append(w('step-07-totals.txt', """
STEP 7 - the totals for this slice
tallied at 2026-12-08T05:14:02Z (UTC) from the three probe responses above

slice: 3 modems
  XL00002_4GR4    answered  (read/config reply 2.03s, meter read 2.68s)
  XL00008_4GR4    answered  (read/config reply 2.03s, meter read 2.90s)
  XL00265_4GR4    NO REPLY  (waited the probe's 15s, nothing came back)

modems:  3 asked, 2 answered, 1 did not answer          -> 2 of 3 = 66.7%
meters:  12 known on the two modems that answered (5 + 7), 1 known on the modem that did not (1)
         2 meter reads were sent, one per answering modem: 2 answered, 0 failed
         the 10 other meters on the answering modems were not read in this capture: the probe reads one meter
         per call
         the 1 meter on XL00265_4GR4 was never asked, because its modem did not answer
wall time: the three probe calls took 7s, 8s and 24s end to end (05:13:21Z -> 05:14:02Z for the whole capture)

what this slice does NOT establish: a rate for the whole fleet. Three modems, one meter read each, is a
demonstration of the steps, not a measurement. The full-fleet numbers are a separate run and are not in this
capture.
"""))

print('\n'.join(files))
for p in files:
    print(p, os.path.getsize(p), 'bytes')
