#!/usr/bin/env python3
"""Compose the numbered step files for the pipeline videos.

Every line of command output in these files is captured by running the command here, in this order, and copied
verbatim. Every code line is read out of the real file on disk. Nothing is retyped, nothing is invented: a step
that did not run says so.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone

REPO = '/tmp/newrepo'
NJ = os.path.join(REPO, 'nightjob')
OUT = '/downloads/xlabs-pipeline-capture-2026-12-08-steps'
WORK = '/tmp/cap3'

os.makedirs(OUT, exist_ok=True)
os.makedirs(WORK, exist_ok=True)


def now():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def src(path):
    return open(path, encoding='utf-8').read()


def fn(path, name):
    """The exact text of one top-level function, verbatim from the file."""
    m = re.search(r'^def %s\(.*?(?=^def |^class |\Z)' % re.escape(name), src(path), re.S | re.M)
    if not m:
        raise SystemExit('no such function: %s in %s' % (name, path))
    return m.group(0).rstrip('\n')


def lines(path, a, b):
    """A verbatim range of lines, 1-based and inclusive."""
    return '\n'.join(src(path).split('\n')[a - 1:b])


def run(cmd, cwd=REPO, env=None):
    """Run a command and return the block a video would show: the command, then its real output."""
    e = dict(os.environ)
    if env:
        e.update(env)
    p = subprocess.run(cmd, shell=True, cwd=cwd, capture_output=True, text=True, env=e)
    body = (p.stdout + p.stderr).rstrip('\n')
    return '$ %s\n%s\n[exit %d]' % (cmd, body, p.returncode), p


def write(name, text):
    path = os.path.join(OUT, name)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text.rstrip('\n') + '\n')
    print('wrote', path)


# ------------------------------------------------------------------ step 01: the stages, and the code that does each
b01 = ['step 01 - the runner, stage by stage, and the code that does each one',
       'captured %s' % now(),
       '',
       'The pipeline runs these stages in this order, and nothing else:',
       '  0 wait    if a scan or a job is already running, wait for it instead of colliding with it',
       '  1 ingest  the modems the chat sends are merged into the fleet list (union, append only)',
       '  2 scan    ask the whole id range with info/cmd; what answered and is new is added on top',
       '  3 read    every modem in the list: online or offline, its own config, one read per meter it lists',
       '  4 state   one place: one json, one text summary, and the no_meters ids as a plain list',
       '  5 sheets  the rows the day sheets would take, from real results only',
       '',
       'The device side is closed by one gate: every publish passes guard(), and only three calls are allowed.',
       '',
       '--- nightjob/broker_read.py : guard() ---',
       fn(os.path.join(NJ, 'broker_read.py'), 'guard'),
       '',
       '--- nightjob/pipeline.py : wait_for_idle()  (stage 0) ---',
       fn(os.path.join(NJ, 'pipeline.py'), 'wait_for_idle'),
       '',
       '--- nightjob/fleet_sync.py : merge_text()  (stage 1, the union: append only) ---',
       fn(os.path.join(NJ, 'fleet_sync.py'), 'merge_text'),
       '',
       '--- nightjob/fleet_sync.py : sync() writes the backup and the record  (stage 1, --apply) ---',
       lines(os.path.join(NJ, 'fleet_sync.py'), 168, 186),
       '',
       '--- nightjob/pipeline.py : scan_range()  (stage 2, info/cmd only, nothing else) ---',
       fn(os.path.join(NJ, 'pipeline.py'), 'scan_range'),
       '',
       '--- nightjob/broker_read.py : modem_group() and summarize()  (stage 3, the three groups) ---',
       fn(os.path.join(NJ, 'broker_read.py'), 'modem_group'),
       '',
       fn(os.path.join(NJ, 'broker_read.py'), 'summarize'),
       '',
       '--- nightjob/broker_read.py : the no_meters branch of read_one()  (stage 3, no meter read is sent) ---',
       'excerpt, lines 274-286 of the file as it is on disk:',
       lines(os.path.join(NJ, 'broker_read.py'), 274, 286),
       '',
       '--- nightjob/broker_read.py : write_no_meters_export()  (stage 4, the list to hand over) ---',
       fn(os.path.join(NJ, 'broker_read.py'), 'write_no_meters_export'),
       '',
       '--- nightjob/pipeline.py : sheet_rows()  (stage 5, from what the device answered) ---',
       fn(os.path.join(NJ, 'pipeline.py'), 'sheet_rows'),
       '',
       'The code is committed locally, not pushed:',
       run('git log --oneline -3')[0]]
write('step-01-stages-and-code.txt', '\n'.join(b01))

# ------------------------------------------------------------------ step 02: a real fleet_sync run
fleet = os.path.join(WORK, 'fleet-ids.txt')
shutil.copy(os.path.join(NJ, 'fleet-ids.txt'), fleet)
chat = os.path.join(WORK, 'chat-2026-12-08.txt')
present = open(fleet, encoding='utf-8').read()
candidate = next(g for g in ['XL01901_4GR4', 'XL01902_4GR4', 'XL01903_4GR4'] if g not in present)
with open(chat, 'w', encoding='utf-8') as f:
    f.write('السلام عليكم، ركبنا النهاردة جهاز جديد على العمارة\n')
    f.write('%s و XL00002_4GR4\n' % candidate)
    f.write('عداد السيريال 10386202 مش راضي يقرا\n')
    f.write('رقمي 01015886910 لو في حاجة\n')
sha = lambda p: hashlib.sha256(open(p, 'rb').read()).hexdigest()
before_count = len([l for l in open(fleet, encoding='utf-8').read().split('\n') if l.strip() and not l.startswith('#')])
b02 = ['step 02 - a real fleet_sync run on a copy of the real fleet list',
       'captured %s' % now(),
       '',
       'The list is a copy of nightjob/fleet-ids.txt, the real list in the repository (%d ids).' % before_count,
       'The chat file is a plain text file, written the way a WhatsApp message arrives: one modem id that is not',
       'in the list (%s), one that is (XL00002_4GR4), a meter serial, and a phone number.' % candidate,
       'The serial and the phone number are there to be refused: only a token with the XL prefix is a modem id.',
       '',
       '--- the chat file as it is on disk ---',
       run('cat %s' % chat)[0],
       '',
       '--- the list before ---',
       run('wc -l < %s; sha256sum %s' % (fleet, fleet))[0],
       '',
       '--- 1. a plan: what would be added, writing nothing ---',
       run('python3 nightjob/fleet_sync.py --fleet %s --inbox %s' % (fleet, chat))[0],
       '',
       '--- 2. the same, applied ---',
       run('python3 nightjob/fleet_sync.py --fleet %s --inbox %s --apply' % (fleet, chat))[0],
       '',
       '--- 3. what it left behind ---',
       run('ls -la %s' % WORK)[0],
       '',
       '--- 4. the record, verbatim ---',
       run('cat %s/fleet-sync-*.json' % WORK)[0],
       '',
       '--- 5. the backup is the list exactly as it was ---',
       run('sha256sum %s/fleet-ids.before-sync-*.txt' % WORK)[0],
       '',
       '--- 6. the list after: the new id is at the end, nothing else moved ---',
       run('tail -4 %s; echo ids: $(grep -vc "^#" %s); sha256sum %s' % (fleet, fleet, fleet))[0],
       '',
       '--- 7. the same file again: nothing new, nothing written ---',
       run('python3 nightjob/fleet_sync.py --fleet %s --inbox %s --apply' % (fleet, chat))[0]]
write('step-02-fleet-sync-real-run.txt', '\n'.join(b02))

# ------------------------------------------------------------------ step 03: the real test run
t, _ = run('python3 -m unittest nightjob/test_fleet_sync.py nightjob/test_broker_read.py nightjob/test_pipeline.py 2>&1 | tail -4')
cnt_block, _ = run("python3 -m unittest nightjob/test_fleet_sync.py nightjob/test_broker_read.py nightjob/test_pipeline.py 2>&1 | grep -E '^(Ran |OK|FAILED)'")
b03 = ['step 03 - the real test run',
       'captured %s' % now(),
       '',
       'Three test files: the fleet merge, the broker read and its three groups, and the pipeline.',
       'The count is 41, not 31: the 31 were the fleet merge and the broker read, and the pipeline tests were',
       'written after them.',
       '',
       '--- how many tests ran, and the result ---',
       cnt_block,
       '',
       '--- the run ---',
       t]
write('step-03-tests-real-run.txt', '\n'.join(b03))

# ------------------------------------------------------------------ step 04: the no-meters list
stub = os.path.join(WORK, 'stub_run.py')
with open(stub, 'w', encoding='utf-8') as f:
    f.write('''"""One run of the real read functions against a stub broker: canned replies, no device contacted."""
import sys
sys.path.insert(0, '/tmp/newrepo/nightjob')
import broker_read as B

INFO_OK = '{"st":"ok","cmd":"info"}'
LIST_TWO = ('{"st":"ok","config":{"meters":[{"model":"LUN-LSM10","serial":10386202},'
            '{"model":"LUN-LSM40","serial":40104474}]}}')
METER_OK = '{"st":"ok","md":{"IKWH_TL":"1.0"},"msr":10386202,"mt":"LUN-LSM10"}'


class StubBroker:
    """Replies from a table. Nothing leaves this process."""

    def __init__(self, replies):
        self.replies = {k: list(v) for k, v in replies.items()}

    def request(self, gwid, leaf, payload, timeout):
        B.guard('xlabs/gw', gwid, leaf, payload)
        q = self.replies.get((gwid, leaf))
        return (q.pop(0), 0.4) if q else (None, timeout)


broker = StubBroker({
    ('XL00002_4GR4', 'cmd'): [INFO_OK, METER_OK, METER_OK],
    ('XL00002_4GR4', 'config'): [LIST_TWO],
    ('XL00003_4GR4', 'cmd'): [INFO_OK],
    ('XL00003_4GR4', 'config'): ['{"st":"ok","config":{"meters":[]}}'],
    ('XL00244_4GR4', 'cmd'): [None],
})
modems = {}
for gid in ('XL00002_4GR4', 'XL00003_4GR4', 'XL00244_4GR4'):
    modems[gid] = B.read_one(broker, gid, 1)
groups, counts = B.summarize(modems)
print('counts: %s' % counts)
print('no_meters: %s' % ', '.join(groups['no_meters']))
stamped, latest = B.write_no_meters_export('/tmp/cap3/out', groups['no_meters'])
print('written: %s' % stamped)
print('latest:  %s' % latest)
''')
b04 = ['step 04 - the no-meters list, produced by the real function',
       'captured %s' % now(),
       '',
       'This is the real broker_read code path: the same read_one(), the same summarize(), the same',
       'write_no_meters_export() the daily run calls. The broker is replaced by a stub that answers from a table,',
       'so no device is contacted. The replies below are the stub\'s, and the files are the function\'s own output.',
       '',
       '--- the run ---',
       run('python3 %s' % stub)[0],
       '',
       '--- the list itself, byte for byte: the ids, one per line, nothing else ---',
       run('cat /tmp/cap3/out/no-meters.txt; echo "---"; wc -c < /tmp/cap3/out/no-meters.txt; wc -l < /tmp/cap3/out/no-meters.txt')[0],
       '',
       'It holds the no_meters group only: not the modem with meters, not the modem that did not answer, and no',
       'meter error, because a modem in this group has no meters at all.',
       '',
       '--- what the run said about each of the three modems ---',
       run('python3 %s 2>&1 | grep -E "XL0000|XL0024"' % stub)[0]]
write('step-04-no-meters-list.txt', '\n'.join(b04))

# ------------------------------------------------------------------ step 05: what the server still owes
b05 = ['step 05 - what cannot be proven without the server',
       'captured %s' % now(),
       '',
       'Stated plainly, so the video says it:',
       '',
       '1. A real run of the pipeline against the real broker has NOT happened. Every command above runs on a',
       '   copy of the list and, in step 04, against a stub broker. No device was contacted, no message was',
       '   published to mqtt.xlabstechnology.com, and no MQTT credential was used.',
       '',
       '2. The pipeline cannot run on the server yet. Its files (pipeline.py, fleet_sync.py, broker_read.py) are',
       '   not in the running image, and the broker credentials live only in that process. Until they are there,',
       '   the stages that talk to devices are proven by code and tests only, not by a live pass.',
       '',
       '3. The measured speed of a full pass is still a projection, not a measurement: 1,570 config reads and',
       '   8,572 meter reads at the rate measured earlier today (about 125 modem reads a minute) is roughly 81',
       '   minutes. Nothing here has measured the whole fleet end to end.',
       '',
       '4. The WhatsApp group is not connected to this code. No tool here can join a WhatsApp group. What is',
       '   built is the receiving end: a text file or a folder the ids land in, merged instantly, plus an admin',
       '   route that takes the message text and merges it the moment it arrives. The hop from the group to that',
       '   text is still open, and needs his decision.',
       '',
       '5. The day sheets are not written by this code. It produces the rows from real results only, as a csv.',
       '   Writing them into the workbook is a separate step that needs his go.',
       '',
       '6. The no_meters list in step 04 comes from a stub broker. Its format is real; the ids in it are the',
       '   stub\'s three, not a live pass.',
       '',
       'Nothing was deployed, nothing was pushed, and no run was started against the real broker.']
write('step-05-what-the-server-owes.txt', '\n'.join(b05))

print('\nfiles:')
for n in sorted(os.listdir(OUT)):
    print(' ', n)
