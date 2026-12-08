#!/usr/bin/env python3
"""Compose the five scan/discovery step files from the captures on disk and the code on the server.
Every captured line is copied out of the saved JSON; every code excerpt is read out of the repo file."""
import json
import os
import re

OUT = '/downloads/xlabs-scan-capture-2026-12-08-steps'
CAP, CAP2 = '/tmp/cap', '/tmp/cap2'
PY = '/tmp/newrepo/nightjob/xlabs_night_job.py'
JS = '/tmp/newrepo/server.js'
CFG = '/tmp/newrepo/nightjob/xlabs_night_job_config.json'

os.makedirs(OUT, exist_ok=True)
src = open(PY, encoding='utf-8').read()
js = open(JS, encoding='utf-8').read().split('\n')


def fn(name):
    m = re.search(r'^def %s\(.*?(?=^def |\Z)' % name, src, re.S | re.M)
    return m.group(0).rstrip('\n')


def block(start_marker, end_marker):
    """The exact text between two markers, verbatim from the job's source."""
    a = src.index(start_marker)
    b = src.index(end_marker, a)
    return src[a:b].rstrip('\n')


def js_lines(a, b):
    return '\n'.join(js[a - 1:b])


def jlines(path):
    d = json.load(open(path, encoding='utf-8'))
    return d['out'], d


fleet_ids = json.load(open(os.path.join(CAP, '1-fleet-ids.json'), encoding='utf-8'))
fleet = json.load(open(os.path.join(CAP2, 'fleet.json'), encoding='utf-8'))
scan = json.load(open(os.path.join(CAP2, 'scan.json'), encoding='utf-8'))
seen = json.load(open(os.path.join(CAP2, 'seen.json'), encoding='utf-8'))
gap, _ = jlines(os.path.join(CAP2, 'probe-gap.json'))
answered, _ = jlines(os.path.join(CAP, '3-probe-XL00002.json'))
cfg_lines = [l for l in open(CFG, encoding='utf-8').read().split('\n')
             if '"scan' in l or '"fleet' in l]

have = {i for i in fleet_ids['ids'] if i.startswith('XL')}
gaps = ['XL%05d_4GR4' % n for n in range(1, 2001) if 'XL%05d_4GR4' % n not in have]
never = 2000 - scan['progress']['answered']

files = []


def w(name, body):
    p = os.path.join(OUT, name)
    open(p, 'w', encoding='utf-8').write(body.rstrip('\n') + '\n')
    files.append(p)


# ---------------- step 1 ----------------
w('step-01-id-range.txt', """
STEP 1 - the id range the scan walks, and where that range comes from
read 2026-12-08T05:19:56Z (UTC) from the code on the server and from the last scan run's own record

the range is fixed in the app's server.js, verbatim:

""" + js_lines(233, 235) + """

and it is handed to the job when a scan run starts (verbatim, server.js line 259):

""" + js_lines(259, 259) + """

the job turns that into ids (verbatim, scan_ids_for from nightjob/xlabs_night_job.py):

""" + fn('scan_ids_for') + """

so with prefix XL, 5 digits and suffix _4GR4 the scan walks XL00001_4GR4 .. XL02000_4GR4, which is 2,000 ids.

where the values come from: the config file carries no scan_from / scan_to / scan_prefix keys, so the job's own
defaults apply (prefix XL, suffix _4GR4, digits 5, first 1, last 2000). these are the only scan and fleet keys in
xlabs_night_job_config.json, verbatim:

""" + '\n'.join(cfg_lines) + """

and the last scan run says the range it actually walked, verbatim from GET /api/night/scan (run 19):

""" + json.dumps(scan['progress'], ensure_ascii=False) + """

the run itself, verbatim:

""" + json.dumps({k: scan['run'][k] for k in ('id', 'mode', 'status', 'started_at', 'finished_at', 'exit_code', 'note')},
                ensure_ascii=False) + """
""")

# ---------------- step 2 ----------------
w('step-02-info-payload.txt', """
STEP 2 - the exact info payload published to one id, with its topic
read 2026-12-08T05:19:56Z (UTC) from the code on the server

THE SCAN DOES NOT PRINT WHAT IT PUBLISHES. What follows is the job's own code, verbatim, from
nightjob/xlabs_night_job.py on the server. Nothing here was captured off the wire.

what the scan calls for each id (verbatim, run_scan -> one()):

            job.check_gateway(gwid, 1, False)

and check_gateway asks with the info command (verbatim):

""" + block("            body, rtt = self.request(gwid, 'cmd', build_info(gwid), timeout)",
            "            self.store.ex('UPDATE gateways SET attempts=? WHERE gwid=?', (attempt, gwid))") + """

the topic, from the publish call in Job.publish() (verbatim):

""" + block("    def publish(self, topic, payload):", "        try:\n            info.wait_for_publish") + """

prefix comes from the config file:  "topic_prefix": "xlabs/gw"
leaf is 'cmd' for the info ask
so for the id in step 3 the topic is:  xlabs/gw/XL00244_4GR4/cmd

the payload (verbatim):

""" + fn('build_info') + """

""" + fn('_envelope') + """

so the bytes published are exactly this shape:

{"v":1,"sid":<random>,"gwid":"XL00244_4GR4","rqid":<random>,"cmd":"info","ts":"<time>"}

the sid and rqid values themselves are never printed by the scan, so they are not shown here.

and the gate every publish passes through refuses anything else (verbatim):

""" + [l for l in src.split('\n') if l.startswith('ALLOWED_CALLS')][0] + """
""")

# ---------------- step 3 ----------------
w('step-03-answered-vs-not.txt', """
STEP 3 - an id that answered versus one that never answers
read 2026-12-08T05:19:49Z (UTC); the one probe below ran 2026-12-08T05:19:58Z -> 2026-12-08T05:20:23Z

(a) the last scan, verbatim from GET /api/night/scan:

note: """ + scan['run']['note'] + """
progress: """ + json.dumps(scan['progress'], ensure_ascii=False) + """

    of the 2,000 ids in the range, """ + str(scan['progress']['answered']) + """ answered and """ + str(never) + """ never did.

(b) the list the scan writes is fleet-scanned.txt: one answered id per line and nothing else (verbatim, run_scan):

""" + block("    answered = [g for (g,) in store.all('SELECT gwid FROM scan_ids WHERE answered=1 ORDER BY gwid')]",
            "    rep = {'mode': 'scan'") + """

(c) what the scan records per id (verbatim, run_scan -> one()):

""" + block("            store.ex('INSERT INTO scan_ids (gwid, last_ms, last_run, answered, detail) VALUES (?,?,?,?,?) '",
            "            with lock:") + """

(d) an id that answered: XL00002_4GR4. it is in the fleet list, and GET /api/night/fleet reports "scanned":""" +
   str(fleet['scanned']) + """ and "broker_only":""" + str(fleet['broker_only']) + """, so every id the broker answered is in the
    list and 1,499 of them came from the scan. today's probe on it, verbatim:

""" + '\n'.join(answered) + """

(e) an id that never answered: XL00244_4GR4 sits inside the range XL00001..XL02000 and is not in the fleet list
    at all, so it never answered a scan and was never added. today's probe on it, verbatim:

""" + '\n'.join(gap) + """

    nothing is stored for it: "meter list rows stored: None" and "device_meters: []".

    what I ran for this step: one POST /api/night/probe {"gateway":"XL00244_4GR4"}. No scan was started, and the
    probe publishes only read/config with an empty meter list.
""")

# ---------------- step 4 ----------------
w('step-04-fleet-composition.txt', """
STEP 4 - how fleet-ids.txt is composed, and the arithmetic that lands on 1,570
read 2026-12-08T05:19:49Z (UTC)

the file's first line, verbatim from GET /api/night/fleet-ids:

""" + fleet_ids['ids'][0] + """

how the file is written (verbatim, build_fleet_ids_exact):

""" + fn('build_fleet_ids_exact') + """

what feeds it (verbatim, refresh_fleet_list, the scan branch):

""" + block("    if str(cfg.get('fleet_mode') or '') == 'scan':", "    url = (cfg.get('fleet_source_url') or '').strip()") + """

the live numbers, verbatim from GET /api/night/fleet at 2026-12-08T05:19:49Z:

""" + json.dumps(fleet, ensure_ascii=False) + """

and from GET /api/night/scan, run 19: 2,000 ids asked, 1,499 answered.

the arithmetic:

  1,499   ids the broker answered in the scan of 2026-12-07          ("scanned":1499)
+    71   ids in the list the scan never answered                    ("in_list_not_scanned":71)
= 1,570   ids in fleet-ids.txt                                      ("count":1570)

of those 71: 52 were added today at 04:52:30Z by the admin fleet-add, whose own response reported before 1,518,
added 52, after 1,570 (record fleet/fleet-add-2026-12-08T04-52-30.json), and 19 were in the list before today.
1,499 + 19 = 1,518, which is the count before that add. the file's mtime 2026-12-08T04:52:30.273Z is the moment
of that write.

the same arithmetic from the other side:

  2,000 - 1,499 = """ + str(never) + """ ids in the range that never answered
  """ + str(never) + """ - 71 = """ + str(never - 71) + """ ids in the range that are neither answered nor in the list
  a script over the two lists gives the same """ + str(len(gaps)) + """ gaps, the first ones:
  """ + ', '.join(gaps[:8]) + """

  "above_1450": """ + str(fleet['above_1450']) + """ ids in the list are numbered above 1,450; they are still inside the scanned range,
  which runs to 2,000.

note: the 52/19 split comes from the fleet-add run's own response at 04:52:30Z and from its record file. There is
no read-only route that prints that record, so it is not quoted here from this capture.
""")

# ---------------- step 5 ----------------
s = seen['seen']
w('step-05-discover.txt', """
STEP 5 - the discover / listen mode, and what it recorded
read 2026-12-08T05:19:50Z (UTC). No new listen was started: this is the record already on the server.

verbatim from GET /api/night/broker-seen (the summary fields, exactly as returned):

""" + json.dumps({k: s[k] for k in ('mode', 'generated_at', 'minutes', 'listened_seconds', 'broker', 'prefix',
                                    'fleet', 'seen', 'seen_in_fleet', 'seen_not_in_fleet', 'fleet_never_seen',
                                    'messages')}, ensure_ascii=False) + """

"not_in_fleet": """ + json.dumps(s['not_in_fleet'], ensure_ascii=False) + """
"never_seen": the response carries """ + str(len(s['never_seen'])) + """ of them, capped at 200 by the code; the first five are
""" + ', '.join(s['never_seen'][:5]) + """

what it records (verbatim, run_discover):

""" + block("    rep = {'mode': 'discover'", "    print('broker listen") + """

and what it keeps per gateway (verbatim):

""" + block("    store.many('INSERT INTO broker_seen", "    gws = sorted(seen)") + """

reading it: in a 600-second listen on 2026-12-07 the job saw 63 gateways, 62 of them in the fleet and 1 outside it
(XL01582_4GR4), 521 messages in total, and 1,419 fleet ids were never seen in that window. A listen only sees
modems that publish on their own during the window, so "never seen" is not the same as offline.

one thing about that run, verbatim from the same response: status "failed", exit_code 0, note
"readout not ingested: ENOENT: no such file or directory, open '/data/nightjob/readout-discover-2026-12-07T15-22-52.json'".
The listen ran and wrote broker-seen.json, but the app marks the run failed because it expects a readout file that
the discover mode does not write. Nothing was changed.
""")

for p in files:
    print(p, os.path.getsize(p), 'bytes')
