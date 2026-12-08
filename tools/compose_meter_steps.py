#!/usr/bin/env python3
"""Compose the numbered step files for the meter-state video (video 4).

The device replies in these files were captured from a real probe run at 07:38-07:39 UTC (three modems, the same
scope as video 1). Everything the code prints is produced by running the real functions here. Where a step could
not be produced from a real device reply, the file says so instead of filling it in.
"""
import json
import os
import re
import subprocess
from datetime import datetime, timezone

REPO = '/tmp/newrepo'
NJ = os.path.join(REPO, 'nightjob')
OUT = '/downloads/xlabs-meter-state-capture-2026-12-08-steps'
WORK = '/tmp/cap4'
PROBE = '/tmp/probe4.json'

os.makedirs(OUT, exist_ok=True)
os.makedirs(WORK, exist_ok=True)


def now():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def src(name):
    return open(os.path.join(NJ, name), encoding='utf-8').read()


def fn(name, func):
    m = re.search(r'^def %s\(.*?(?=^def |^class |\Z)' % re.escape(func), src(name), re.S | re.M)
    if not m:
        raise SystemExit('no %s in %s' % (func, name))
    return m.group(0).rstrip('\n')


def run(cmd, cwd=REPO):
    p = subprocess.run(cmd, shell=True, cwd=cwd, capture_output=True, text=True)
    return '$ %s\n%s\n[exit %d]' % (cmd, (p.stdout + p.stderr).rstrip('\n'), p.returncode)


def write(name, text):
    path = os.path.join(OUT, name)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text.rstrip('\n') + '\n')
    print('wrote', path)


probe = json.load(open(PROBE, encoding='utf-8'))['structured']['result']


def out(key):
    return probe[key]['json']['out']


def raw_reply(lines, prefix='raw: '):
    for line in lines:
        if line.startswith(prefix):
            value = line[len(prefix):].strip()
            if value == 'NO REPLY':
                return None
            return json.loads(value)
    return None


a_lines, b_lines, c_lines = out('a'), out('b'), out('c')
list_a = raw_reply(a_lines)            # XL00002's own meter list
meter_a = raw_reply(a_lines, 'raw meter: ')   # one meter read on the same modem
list_b = raw_reply(b_lines)            # XL00008's own meter list
list_c = raw_reply(c_lines)            # XL00265: none
devices = {}
for key, lines in (('a', a_lines), ('b', b_lines), ('c', c_lines)):
    for line in lines:
        if line.startswith('device_meters: '):
            devices[key] = line[len('device_meters: '):].strip()

meters_a = (list_a or {}).get('config', {}).get('meters', []) if list_a else []
meters_b = (list_b or {}).get('config', {}).get('meters', []) if list_b else []

# ------------------------------------------------------------------ step 01: the code
b01 = ['step 01 - what changed in the code: online or offline per meter, and a faults list',
       'captured %s' % now(),
       '',
       'Every decision below reads one thing only: the reply the device itself sent. There is no local meter',
       'registry in it, and no join to a local meter table.',
       '',
       '--- nightjob/broker_read.py : classify_meter()  (online, or a named fault, per meter) ---',
       fn('broker_read.py', 'classify_meter'),
       '',
       '--- nightjob/broker_read.py : readable_numbers()  (a reply with numbers that cannot be read is a fault) ---',
       fn('broker_read.py', 'readable_numbers'),
       '',
       '--- nightjob/broker_read.py : fault_rows()  (one row per failed meter, on a modem that answered) ---',
       fn('broker_read.py', 'fault_rows'),
       '',
       '--- nightjob/broker_read.py : write_faults_export()  (the faults list, its own file) ---',
       fn('broker_read.py', 'write_faults_export'),
       '',
       '--- nightjob/broker_read.py : meter_tally()  (the four counts) ---',
       fn('broker_read.py', 'meter_tally'),
       '',
       '--- nightjob/broker_read.py : the summary lines a run prints ---',
       run("grep -n \"modems read fine\" nightjob/broker_read.py")[0]]
write('step-01-the-code.txt', '\n'.join(b01))

# ------------------------------------------------------------------ step 02: the device's own list
b02 = ['step 02 - the device says which meters are its own (real reply, 3 modems probed)',
       'captured %s' % now(),
       '',
       'POST /api/night/probe for XL00002_4GR4 with its meter, and for XL00008_4GR4. The probe sends',
       'read/config with an empty meter list: a read, never a configuration write. The output below is the',
       'probe\'s own output, copied as it came.',
       '',
       '--- XL00002_4GR4, verbatim ---',
       '\n'.join(a_lines[:3]),
       '',
       'the same reply, with the escapes taken off so the serials can be read:',
       json.dumps(list_a, ensure_ascii=False, indent=1)[:1200],
       '',
       'its own meters, in its own order: %s' % ', '.join(str(m.get('serial')) for m in meters_a),
       'models: %s' % ', '.join(sorted({str(m.get('model')) for m in meters_a})),
       '',
       '--- XL00008_4GR4, verbatim ---',
       '\n'.join(b_lines[:3]),
       '',
       'its own meters: %s' % ', '.join(str(m.get('serial')) for m in meters_b),
       'models: %s' % ', '.join(sorted({str(m.get('model')) for m in meters_b})),
       '',
       'Two modems, two different lists, each written by the device itself: %d meters and %d meters.'
       % (len(meters_a), len(meters_b))]
write('step-02-device-meter-list.txt', '\n'.join(b02))

# ------------------------------------------------------------------ step 03: one meter read and the decision
classify_script = os.path.join(WORK, 'classify_real.py')
with open(classify_script, 'w', encoding='utf-8') as f:
    f.write('''import json, sys
sys.path.insert(0, '/tmp/newrepo/nightjob')
import broker_read as B

meter = json.load(open('/tmp/cap4/meter_a.json', encoding='utf-8'))
list_a = json.load(open('/tmp/cap4/list_a.json', encoding='utf-8'))
print('the device reply, as it came:')
print(json.dumps(meter, ensure_ascii=False)[:600])
print()
print('what classify_meter() decides from that reply alone:')
print(json.dumps(B.classify_meter(json.dumps(meter)), ensure_ascii=False, indent=1))
print()
md = meter.get('md') or {}
print('fields in md: %d, of which numbers that can be read: %d'
      % (len(md), sum(1 for v in md.values() if B.readable_numbers({'x': v}))))
print('the meter list the modem reported, and the one meter read out of it: %s out of %s'
      % (meter.get('msr'), ', '.join(str(m.get('serial')) for m in list_a['config']['meters'])))
''')
json.dump(meter_a, open(os.path.join(WORK, 'meter_a.json'), 'w', encoding='utf-8'))
json.dump(list_a, open(os.path.join(WORK, 'list_a.json'), 'w', encoding='utf-8'))
b03 = ['step 03 - one meter read, and the status word that decides online or offline',
       'captured %s' % now(),
       '',
       'The same probe, on the same modem, read one meter: msr=%s mt=%s. Its reply is the only thing the decision'
       % (str((meter_a or {}).get('msr')), str((meter_a or {}).get('mt'))),
       'uses.',
       '',
       '--- the probe\'s line for that read, verbatim ---',
       [l for l in a_lines if l.startswith('meter read ')][0],
       '',
       '--- the real function, run on that exact reply ---',
       run('python3 %s' % classify_script)[0],
       '',
       'Reading it: the device said st=ok, the reply carries the meter\'s own registers, and its status word is',
       'MTR_ST=%s. So this meter is online, and it has no fault. If the same reply had carried MTR_ST=05 the',
       'meter would still be online, and it would also be a fault row: the meter answered and reported a problem.'
       % (meter_a or {}).get('md', {}).get('MTR_ST')]
write('step-03-meter-read-status.txt', '\n'.join(b03))

# ------------------------------------------------------------------ step 04: the counts
tally_script = os.path.join(WORK, 'tally_real.py')
with open(tally_script, 'w', encoding='utf-8') as f:
    f.write('''import json, sys
sys.path.insert(0, '/tmp/newrepo/nightjob')
import broker_read as B

meter = json.load(open('/tmp/cap4/meter_a.json', encoding='utf-8'))
cls = B.classify_meter(json.dumps(meter))
modems = {
    'XL00002_4GR4': {'group': 'with_meters', 'meters': [{'serial': str(meter['msr']), 'model': meter.get('mt')}],
                     'meter_reads': [dict(serial=str(meter['msr']), model=meter.get('mt'), attempts=1, **cls)]},
    'XL00265_4GR4': {'group': 'no_reply', 'meters': [], 'meter_reads': [], 'detail': 'no reply to attempt 3 of 3'},
}
print('meters in this small read: 1 (one meter read on XL00002_4GR4)')
print(json.dumps(B.meter_tally(modems), ensure_ascii=False, indent=1))
print('fault rows: %s' % json.dumps(B.fault_rows(modems), ensure_ascii=False))
''')
b04 = ['step 04 - the tally for this run: meters online and offline, and the four counts',
       'captured %s' % now(),
       '',
       'This run is the three probed modems. It read one meter, on XL00002_4GR4, and one modem did not answer.',
       'The counts below are produced by the real meter_tally() over those real replies.',
       '',
       '--- the real function ---',
       run('python3 %s' % tally_script)[0],
       '',
       '--- what the run summary prints (the same four counts, in the run\'s own words) ---',
       run("grep -n \"modems read fine\\|meters online\" nightjob/broker_read.py")[0],
       '',
       'XL00008_4GR4 answered with 7 meters of its own and this small read did not read any of them, so it is not',
       'counted as meters online and not counted as a fault either: it was listed, not read.']
write('step-04-tally.txt', '\n'.join(b04))

# ------------------------------------------------------------------ step 05: the no-reply case
b05 = ['step 05 - the modem that said nothing: nothing is claimed for its meters',
       'captured %s' % now(),
       '',
       'XL00265_4GR4 was probed exactly like the other two. Verbatim:',
       '',
       '\n'.join(c_lines[1:]),
       '',
       'Reading it: the probe got no reply at all, and the meter list rows stored is None.',
       'The local record for that modem does hold a meter: %s' % devices.get('c'),
       'and it changes nothing. The device said nothing, so no meter is claimed for it, it is not counted as',
       'online or offline, and it produces no fault row. It is one count on its own: modems with no reply.',
       '',
       '--- what the code does with a silent modem, verbatim ---',
       run("grep -n \"no reply (\" nightjob/broker_read.py")[0],
       '',
       '--- and the test that holds that rule, run now ---',
       run('python3 -m unittest nightjob.test_broker_read.MeterStateTest.'
           'test_a_silent_modem_claims_no_meter_even_if_a_local_record_names_one -v 2>&1 | tail -4')[0]]
write('step-05-no-reply.txt', '\n'.join(b05))

# ------------------------------------------------------------------ step 06: the faults list
fault_script = os.path.join(WORK, 'faults_real.py')
with open(fault_script, 'w', encoding='utf-8') as f:
    f.write('''import json, sys
sys.path.insert(0, '/tmp/newrepo/nightjob')
import broker_read as B

rows = B.fault_rows({'XL00002_4GR4': {'group': 'with_meters', 'meter_reads': [
    dict(serial='10386202', model='LUN-LSM10', attempts=1, **B.classify_meter(open('/tmp/cap4/meter_a.json').read()))]},
    'XL00265_4GR4': {'group': 'no_reply', 'meter_reads': []}})
stamped, latest = B.write_faults_export('/tmp/cap4/out', rows)
print('fault rows from this run: %d' % len(rows))
print('written: %s' % stamped)
print('the file:')
print(open(stamped, encoding='utf-8').read(), end='')
''')
b06 = ['step 06 - the faults list, and the plain fact that this small read produced none',
       'captured %s' % now(),
       '',
       'A fault is a meter that failed on a modem that did answer: no reply, an error status, a reply whose',
       'numbers cannot be read, or the meter reporting its own error status word. The list is its own file, kept',
       'apart from the no_meters list and from the modems that did not answer.',
       '',
       'THIS RUN PRODUCED NO REAL FAULT. The one meter that was read answered cleanly, and the modem that',
       'produced nothing is a no-reply modem, which is not a fault row. Nothing is filled in here to look better.',
       '',
       '--- the real function, on this run: it writes the file with its header and no rows ---',
       run('python3 %s' % fault_script)[0],
       '',
       '--- the four reasons a row can carry, held by tests that feed the classifier a failing reply ---',
       run('python3 -m unittest nightjob.test_broker_read.FaultTest -v 2>&1 | tail -14')[0],
       '',
       'A row looks like this (from the test that builds one): gateway, meter, model, what, attempts.',
       'Nothing local decides any of it: the modem\'s own list says which meters exist, and the meter\'s own',
       'reply says whether it answered.']
write('step-06-faults-list.txt', '\n'.join(b06))

# ------------------------------------------------------------------ step 07: what still needs the server
b07 = ['step 07 - what still needs the server',
       'captured %s' % now(),
       '',
       '1. The device replies in steps 02, 03 and 05 are real: they came from three probes of the live broker at',
       '   07:38-07:39 UTC through the app\'s own admin probe route, which runs with the broker credentials that',
       '   only the server has. No deploy was made and no scheduler was touched.',
       '',
       '2. The classification, the faults list and the counts in steps 03, 04 and 06 are the real functions run',
       '   on those real replies. What did NOT happen is a run of the whole pipeline against the broker: that',
       '   needs the new files on the server, which needs a deploy he has not approved.',
       '',
       '3. This run read one meter out of five on XL00002_4GR4 and none of the seven on XL00008_4GR4. The',
       '   per-meter online/offline count over a whole fleet has therefore not been measured yet.',
       '',
       '4. No real fault was produced, so the faults list has been shown only as a format and through tests.',
       '   A real fault row will appear the first time a meter fails on a modem that answers.',
       '',
       '5. The sheet step still only produces rows as a csv. Writing them into the day workbook is a separate',
       '   step that needs his go.']
write('step-07-what-needs-the-server.txt', '\n'.join(b07))

print('\nfiles:')
for n in sorted(os.listdir(OUT)):
    print(' ', n)
