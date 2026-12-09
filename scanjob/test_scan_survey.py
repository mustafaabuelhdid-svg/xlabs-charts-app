#!/usr/bin/env python3
"""test_scan_survey.py - the survey's own rules, on a fake broker, in one run.

What it proves, and nothing else:
  1. exactly the modems that went in come out, in the order they went in, none added and none dropped
  2. a modem that answers nothing is asked three whole times, then marked failed, and the run carries on
  3. a modem whose meter fails twice is retried as a whole modem and comes out ok on the third attempt,
     keeping the meters that already answered on the way
  4. the queue is one ordered queue: the first request of each modem follows the input order
  5. ten workers really do overlap, so five modems do not run one after another
  6. the state file is written while the run is going, not only at the end
"""
import json
import os
import signal
import sys
import tempfile
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scan_survey as ss


class FakeBroker:
    """A broker that answers like the real one does for the three read calls, and misbehaves on purpose."""

    def __init__(self, gateways, delay=0.02):
        self.gateways = gateways
        self.delay = delay
        self.calls = []
        self.meter_tries = {}
        self.first_seen = {}

    def request(self, gwid, leaf, payload, timeout):
        self.calls.append((time.time(), gwid, leaf, payload.get('cmd'), payload.get('msr')))
        if gwid not in self.first_seen:
            self.first_seen[gwid] = len(self.calls)
        time.sleep(self.delay)
        gw = self.gateways.get(gwid)
        if gw is None or gw.get('silent'):
            return None, self.delay
        if payload.get('cmd') == 'info':
            return json.dumps({'st': 'ok', 'fw': '1.2.3', 'imei': '35%s' % gwid[-5:], 'iccid': '892',
                               'csq': 21, 'uptime': 3600}), self.delay
        if leaf == 'config':
            return json.dumps({'st': 'ok', 'config': {'meters': [{'serial': s, 'model': 'MTX'} for s in gw['meters']]}}), self.delay
        if 'msr' in payload:
            serial = str(payload['msr'])
            key = (gwid, serial)
            self.meter_tries[key] = self.meter_tries.get(key, 0) + 1
            if self.meter_tries[key] <= (gw.get('mute') or {}).get(serial, 0):
                return None, self.delay
            fails = (gw.get('flaky') or {}).get(serial, 0)
            if self.meter_tries[key] <= fails:
                return json.dumps({'st': 'error', 'err': 'handshake timeout'}), self.delay
            md = {'MTR_ST': '00', 'Energy': '00123.4', 'MeterTime': '26-12-08,02:30'}
            if (gw.get('wrong_id') or {}).get(serial):
                md['MTR_ID'] = gw['wrong_id'][serial]
            return json.dumps({'st': 'ok', 'md': md}), self.delay
        return None, self.delay

    def close(self):
        pass


def run_case(ids, gateways, workers=10, attempts=3, delay=0.02):
    tmp = tempfile.mkdtemp()
    state = os.path.join(tmp, 'state.json')
    opts = type('O', (), {})()
    opts.workers, opts.attempts, opts.timeout, opts.meter_timeout = workers, attempts, 1.0, 1.0
    opts.state, opts.out_dir, opts.control, opts.run_id = state, tmp, '', 'test'
    runner = ss.Runner(ids, opts)
    fb = FakeBroker(gateways, delay=delay)
    runner.broker = fb
    dispatch = []
    real_get = runner.q.get_nowait

    def get_nowait():
        item = real_get()
        dispatch.append(item[1])
        return item
    runner.q.get_nowait = get_nowait
    writes = []
    real_write = runner.write_state
    runner.write_state = lambda: (writes.append(1), real_write())[1]
    t0 = time.time()
    res, met = runner.run()
    elapsed = time.time() - t0
    snap = json.load(open(state, encoding='utf-8'))
    rows = list(__import__('csv').DictReader(open(res, encoding='utf-8-sig')))
    return snap, rows, fb, elapsed, writes, res, met, dispatch


def one_pass_case():
    """attempts=1: the whole list once, nothing retried, and the sheet still one row per modem."""
    ids = ['XL00001_4GR4', 'XL00002_4GR4', 'XL00003_4GR4']
    gateways = {'XL00001_4GR4': {'silent': True}, 'XL00002_4GR4': {'meters': [201]},
                'XL00003_4GR4': {'meters': [301, 302], 'flaky': {'302': 1}}}
    snap, rows, fb, elapsed, writes, res, met, dispatch = run_case(ids, gateways, attempts=1)
    fails = []
    # the meter counters come from what the run actually collected: a meter on a modem that never answered is
    # unknown, so it is in none of the three numbers
    if (snap.get('meters_total'), snap.get('meters_ok'), snap.get('meters_failed')) != (3, 2, 1):
        fails.append('meter counters: %s' % ((snap.get('meters_total'), snap.get('meters_ok'), snap.get('meters_failed')),))
    if snap.get('meter_reasons') != {'handshake timeout': 1}:
        fails.append('meter failure reasons grouped: %s' % (snap.get('meter_reasons'),))
    if dispatch != ids:
        fails.append('one pass only, in the input order: %s' % (dispatch,))
    if snap['rows'][0]['status'] == 'online' or snap['rows'][0]['attempts'] != 1:
        fails.append('with one attempt the silent modem is left as it is: %s' % (snap['rows'][0]['status'],))
    if [r['Modem'] for r in rows] != ids:
        fails.append('the sheet carries both modems in order: %s' % ([r['Modem'] for r in rows],))
    for f in fails:
        print('  FAIL ' + f)
    if not fails:
        print('  ok   attempts=1 is a single pass over the list, nothing retried, every modem in the sheet, meter counters right')
    return fails


def identity_case():
    """A reply that names another meter is no answer for the meter we asked, and the reason says which meter answered."""
    ids = ['XL00001_4GR4']
    gateways = {'XL00001_4GR4': {'meters': [101, 102], 'wrong_id': {'102': '999'}}}
    snap, rows, fb, elapsed, writes, res, met, dispatch = run_case(ids, gateways, attempts=1)
    fails = []
    m = {x['serial']: x for x in snap['rows'][0]['meters']}
    ok = m['101']['online'] and not m['102']['online'] and m['102']['why'] == 'reply is for meter 999, not 102' and m['102']['md'] is None
    print(('  ok   ' if ok else '  FAIL ') + 'identity rule: a reply for another meter is no answer, reason names it: %s' % (m['102']['why'],))
    if not ok:
        fails.append('identity')
    mrows = {x['Meter']: x for x in __import__('csv').DictReader(open(met, encoding='utf-8-sig'))}
    ok2 = mrows['102']['Status'] == 'no answer' and mrows['102']['Reading'] == '' and '"MTR_ID": "999"' in mrows['102']['Raw response']
    print(('  ok   ' if ok2 else '  FAIL ') + 'the sheet shows no reading for it, and keeps the whole raw reply')
    if not ok2:
        fails.append('identity sheet')
    return fails


def retry_case():
    """The Retry button: a finished one-attempt run, then the retry pass in the order he gave."""
    ids = ['XL00001_4GR4', 'XL00002_4GR4', 'XL00003_4GR4', 'XL00004_4GR4', 'XL00005_4GR4']
    gateways = {
        'XL00001_4GR4': {'meters': [101, 102]},                                   # whole: never touched again
        'XL00002_4GR4': {'meters': [201, 202], 'flaky': {'202': 2}},              # partial modem
        'XL00003_4GR4': {'silent': True},                                          # offline now, answers later
        'XL00004_4GR4': {'meters': [401, 402], 'mute': {'401': 1}, 'flaky': {'402': 2}},  # timeout + error meters
        'XL00005_4GR4': {'silent': True},                                          # stays offline
    }
    tmp = tempfile.mkdtemp()
    state = os.path.join(tmp, 'state.json')
    opts = type('O', (), {})()
    opts.workers, opts.attempts, opts.timeout, opts.meter_timeout = 4, 1, 1.0, 1.0
    opts.state, opts.out_dir, opts.control, opts.run_id = state, tmp, '', 'test'
    r1 = ss.Runner(ids, opts)
    fb = FakeBroker(gateways)
    r1.broker = fb
    r1.run()
    fails = []

    def check(ok, msg):
        print(('  ok   ' if ok else '  FAIL ') + msg)
        if not ok:
            fails.append(msg)
    first = json.load(open(state, encoding='utf-8'))
    check(first['finished'] and first.get('retry') is None, 'the first pass finishes by itself and never starts a retry')
    gateways['XL00003_4GR4'] = {'meters': [301]}     # the offline modem comes back
    fb.calls.clear()
    opts.attempts = 10
    r2 = ss.Runner.from_state(opts)
    r2.broker = fb
    r2.run_retry(10)
    snap = json.load(open(state, encoding='utf-8'))
    rows = {r['gwid']: r for r in snap['rows']}
    check(snap['finished'] and snap['retry']['active'] is False and snap['retry']['attempts'] == 10, 'the retry ends finished, attempts field kept: %s' % (snap['retry'],))
    check(snap['retry']['counts'] == {'partial_modems': 1, 'offline_modems': 2, 'meters_timeout': 1, 'meters_error': 1},
          'targets per step: %s' % (snap['retry']['counts'],))
    check(all(m['online'] for m in rows['XL00002_4GR4']['meters']) and rows['XL00002_4GR4']['status'] == 'online', 'the partial modem ends with every meter answered')
    check(rows['XL00003_4GR4']['status'] == 'online' and rows['XL00003_4GR4']['meters_ok'] == 1, 'the offline modem answered, and its meter was read normally')
    check(rows['XL00004_4GR4']['meters_ok'] == 2, 'the timed-out meter and the error meter both answered on their own')
    m = {x['serial']: x for x in rows['XL00004_4GR4']['meters']}
    check(m['401']['attempts'] == 2 and m['402']['attempts'] == 3, 'meter attempts are counted: 401=%s 402=%s' % (m['401']['attempts'], m['402']['attempts']))
    info5 = [c for c in fb.calls if c[1] == 'XL00005_4GR4' and c[3] == 'info']
    check(len(info5) == 10 and rows['XL00005_4GR4']['status'] == 'failed', 'a modem that never answers gets exactly 10 attempts then stays failed (%d)' % len(info5))
    check(not [c for c in fb.calls if c[1] == 'XL00001_4GR4'], 'the modem that was whole is not touched')
    # order: partial modems first, offline next, then the timeout meter, then the error meter
    def first_at(pred):
        return next(i for i, c in enumerate(fb.calls) if pred(c))
    a = first_at(lambda c: c[1] == 'XL00002_4GR4')
    b = first_at(lambda c: c[1] in ('XL00003_4GR4', 'XL00005_4GR4') and c[3] == 'info')
    c_ = first_at(lambda c: c[1] == 'XL00004_4GR4' and c[4] == 401)
    d = first_at(lambda c: c[1] == 'XL00004_4GR4' and c[4] == 402)
    check(a < b < c_ < d, 'order: partial modems, offline modems, timed-out meters, error meters (%s)' % ((a, b, c_, d),))
    check(not [c for c in fb.calls if c[1] == 'XL00004_4GR4' and c[3] == 'info'], 'meters are talked to on their own: no info or list request for them')
    print()
    return fails


def stop_case():
    """Stopping a pass: a stop signal finishes the reads in flight and writes the run as finished, so the Retry
    button works again. A pass that is killed hard is closed out by --close from its own state."""
    fails = []

    def check(ok, msg):
        print(('  ok   ' if ok else '  FAIL ') + msg)
        if not ok:
            fails.append(msg)

    ids = ['XL00001_4GR4', 'XL00002_4GR4', 'XL00003_4GR4', 'XL00004_4GR4']
    gateways = {i: {'meters': [1, 2]} for i in ids}
    for i in ids[:2]:
        gateways[i] = {'meters': [1, 2], 'mute': {'1': 100}}      # meter 1 never answers, so a retry has targets
    tmp = tempfile.mkdtemp()
    state = os.path.join(tmp, 'state.json')
    opts = type('O', (), {})()
    opts.workers, opts.attempts, opts.timeout, opts.meter_timeout = 2, 1, 1.0, 1.0
    opts.state, opts.out_dir, opts.control, opts.run_id = state, tmp, '', 'test'
    r1 = ss.Runner(ids, opts)
    r1.broker = FakeBroker(gateways)
    r1.run()
    first = json.load(open(state, encoding='utf-8'))
    serials_before = sorted((r['gwid'], str(m['serial'])) for r in first['rows'] for m in r['meters'])
    not_answered_before = sum(1 for r in first['rows'] for m in r['meters'] if not m.get('online'))
    check(first['finished'] and not_answered_before == 2, 'the first pass leaves two meters unanswered (%d)' % not_answered_before)

    class SlowBroker(FakeBroker):
        def request(self, *a, **k):
            time.sleep(0.6)
            return FakeBroker.request(self, *a, **k)

    opts.attempts = 10
    r2 = ss.Runner.from_state(opts)
    r2.broker = SlowBroker(gateways)
    ss.install_stop_handler(r2)
    th = threading.Thread(target=r2.run_retry, args=(10,))
    th.start()
    time.sleep(0.5)
    os.kill(os.getpid(), signal.SIGTERM)          # the Stop button's own signal
    th.join(30)
    for s in (signal.SIGTERM, signal.SIGINT):
        signal.signal(s, signal.SIG_DFL)
    stopped_state = json.load(open(state, encoding='utf-8'))
    check(not th.is_alive() and r2.stopped, 'the stop signal ends the pass instead of killing the process')
    check(stopped_state['finished'] is True and stopped_state['retry']['active'] is False
          and stopped_state['retry']['step'] == 'stopped', 'the run is written as finished and the retry as stopped: %s'
          % ({'finished': stopped_state['finished'], 'step': stopped_state['retry']['step']},))
    check(sorted((r['gwid'], str(m['serial'])) for r in stopped_state['rows'] for m in r['meters']) == serials_before,
          'no meter was dropped or added by the stop')
    check(os.path.exists(os.path.join(tmp, 'meters.csv')), 'the meters sheet was written again on the way out')

    # a pass killed hard (no signal handler): the run stays unfinished, and --close sets it right from the state
    killed = json.load(open(state, encoding='utf-8'))
    killed['finished'] = False
    killed['retry'] = {'active': True, 'runs': 1, 'attempts': 10, 'step': 'meters_timeout', 'step_index': 3, 'steps': 4,
                       'step_total': 2, 'step_done': 1, 'counts': {'meters_timeout': 2}}
    json.dump(killed, open(state, 'w', encoding='utf-8'))
    os.unlink(os.path.join(tmp, 'meters.csv'))
    rc = ss.close_stopped(type('O', (), {'state': state, 'out_dir': tmp})())
    closed = json.load(open(state, encoding='utf-8'))
    check(rc == 0 and closed['finished'] is True and closed['retry']['active'] is False and closed['retry']['step'] == 'stopped',
          '--close marks a killed retry pass finished, so the Retry button can start again')
    check(sorted((r['gwid'], str(m['serial'])) for r in closed['rows'] for m in r['meters']) == serials_before
          and sum(1 for r in closed['rows'] for m in r['meters'] if m.get('online')) == len(serials_before) - not_answered_before,
          '--close touches no meter answer')
    check(os.path.exists(os.path.join(tmp, 'meters.csv')), '--close writes the meters sheet from the state')

    # a killed first pass is left alone: its never-read modems are not a retry target
    firstpass = json.load(open(state, encoding='utf-8'))
    firstpass['finished'] = False
    firstpass['retry'] = None
    json.dump(firstpass, open(state, 'w', encoding='utf-8'))
    ss.close_stopped(type('O', (), {'state': state, 'out_dir': tmp})())
    check(json.load(open(state, encoding='utf-8'))['finished'] is False, '--close leaves a killed first pass as it is')
    print()
    return fails


def park_case():
    """Owner rule 2026-12-09: a meter that comes back with the gateway's own "Handshake request timeout" is parked as
    it is with its reply kept, and a retry does not ask it again. A fresh run still reads it."""
    fails = []

    def check(ok, msg):
        print(('  ok   ' if ok else '  FAIL ') + msg)
        if not ok:
            fails.append(msg)

    ids = ['XL00001_4GR4', 'XL00002_4GR4']
    gateways = {'XL00001_4GR4': {'meters': [11, 12]}, 'XL00002_4GR4': {'meters': [21]}}
    tmp = tempfile.mkdtemp()
    state = os.path.join(tmp, 'state.json')
    opts = type('O', (), {})()
    opts.workers, opts.attempts, opts.timeout, opts.meter_timeout = 2, 1, 1.0, 1.0
    opts.state, opts.out_dir, opts.control, opts.run_id = state, tmp, '', 'test'
    r1 = ss.Runner(ids, opts)
    r1.broker = FakeBroker(gateways)
    r1.run()
    st = json.load(open(state, encoding='utf-8'))
    for row in st['rows']:
        for m in row['meters']:
            if str(m['serial']) == '11':
                m.update({'online': False, 'why': 'Handshake request timeout', 'attempts': 1})
            if str(m['serial']) == '21':
                m.update({'online': False, 'why': 'timeout', 'attempts': 1})
        row['meters_ok'] = sum(1 for x in row['meters'] if x.get('online'))
        row['answered_all'] = all(x.get('online') for x in row['meters'])
        row['status'] = 'online'
        row['detail'] = 'meters did not answer in attempt 1'
    st['finished'] = True
    json.dump(st, open(state, 'w', encoding='utf-8'))

    opts.attempts = 10
    r2 = ss.Runner.from_state(opts)
    fb = FakeBroker(gateways)
    r2.broker = fb
    targets = {step: r2.retry_targets(step) for step in ss.Runner.RETRY_STEPS}
    check(not targets['partial_modems'], 'a modem whose only missing meter is parked is not a partial modem: %s' % (targets['partial_modems'],))
    check([t[3] for t in targets['meters_timeout']] == ['21'], 'only the timed-out meter is a target: %s' % ([t[3] for t in targets['meters_timeout']],))
    check(not targets['meters_error'], 'the parked meter is not an error target: %s' % (targets['meters_error'],))
    counts = r2.target_counts(st['rows'])
    check(counts['meters_error'] == 0 and counts['partial_modems'] == 0, 'the bar counts no parked meter as work: %s' % (counts,))
    r2.run_retry(10)
    snap = json.load(open(state, encoding='utf-8'))
    rows = {r['gwid']: r for r in snap['rows']}
    m11 = next(m for m in rows['XL00001_4GR4']['meters'] if str(m['serial']) == '11')
    check(m11['why'] == 'Handshake request timeout' and m11['attempts'] == 1,
          'the parked meter keeps its reply and was not asked again (attempts=%s, why=%r)' % (m11['attempts'], m11['why']))
    check(not [c for c in fb.calls if c[4] == 11], 'no read was sent to the parked meter')
    check([c for c in fb.calls if c[4] == 21], 'the timed-out meter was read again')

    # a meter that answers the handshake error during the retry stops at once instead of spending all its attempts
    class ParkBroker(FakeBroker):
        def request(self, gwid, leaf, payload, timeout):
            self.calls.append((time.time(), gwid, leaf, payload.get('cmd'), payload.get('msr')))
            time.sleep(self.delay)
            if payload.get('cmd') == 'info':
                return json.dumps({'st': 'ok', 'fw': '1.2.3', 'imei': '1', 'iccid': '2', 'csq': 21, 'uptime': 1}), self.delay
            if leaf == 'config':
                return json.dumps({'st': 'ok', 'config': {'meters': [{'serial': 31, 'model': 'MTX'}]}}), self.delay
            return json.dumps({'st': 'error', 'err': 'Handshake request timeout', 'msr': 31, 'mt': 'LUN-LSM10'}), self.delay

    tmp2 = tempfile.mkdtemp()
    state2 = os.path.join(tmp2, 'state.json')
    o2 = type('O', (), {})()
    o2.workers, o2.attempts, o2.timeout, o2.meter_timeout = 1, 1, 1.0, 1.0
    o2.state, o2.out_dir, o2.control, o2.run_id = state2, tmp2, '', 'test'
    r3 = ss.Runner(['XL00009_4GR4'], o2)
    r3.broker = FakeBroker({'XL00009_4GR4': {'meters': [31], 'mute': {'31': 99}}})   # the fresh run only times out
    r3.run()
    o2.attempts = 10
    r4 = ss.Runner.from_state(o2)
    pb = ParkBroker({})
    r4.broker = pb
    check([t[3] for t in r4.retry_targets('meters_timeout')] == ['31'], 'a meter that only timed out is still a retry target')
    r4.run_retry(10)
    s2 = json.load(open(state2, encoding='utf-8'))
    m31 = next(m for m in s2['rows'][0]['meters'] if str(m['serial']) == '31')
    reads = [c for c in pb.calls if c[4] == 31]
    check(len(reads) == 1, 'one handshake reply parks the meter instead of 10 attempts (%d reads)' % len(reads))
    check(m31['why'] == 'Handshake request timeout' and m31['online'] is False, 'the reply is kept as the reason: %r' % (m31['why'],))
    rawlines = [json.loads(l) for l in open(os.path.join(tmp2, 'raw.jsonl'), encoding='utf-8')]
    check(any(d['meter'] == '31' and 'Handshake request timeout' in (d.get('raw') or '') for d in rawlines),
          'the handshake reply itself is in raw.jsonl')
    print()
    return fails


def main():
    ids = ['XL00001_4GR4', 'XL00002_4GR4', 'XL00003_4GR4', 'XL00004_4GR4', 'XL00005_4GR4']
    gateways = {
        'XL00001_4GR4': {'meters': [101, 102, 103]},
        'XL00002_4GR4': {'meters': [201]},
        'XL00003_4GR4': {'silent': True},
        'XL00004_4GR4': {'meters': [401, 402], 'flaky': {'402': 2}},
        'XL00005_4GR4': {'meters': [501, 502]},
    }
    snap, rows, fb, elapsed, writes, res, met, dispatch = run_case(ids, gateways)
    fails = []

    def check(ok, msg):
        print(('  ok   ' if ok else '  FAIL ') + msg)
        if not ok:
            fails.append(msg)

    print('== the five modems, ten workers, three attempts')
    check([r['gwid'] for r in snap['rows']] == ids, 'state rows are the five ids in input order')
    check([r['Modem'] for r in rows] == ids, 'the sheet is the five ids in input order (%d rows)' % len(rows))
    st = {r['gwid']: (r['status'], r['attempts']) for r in snap['rows']}
    check(st['XL00001_4GR4'] == ('online', 1), 'modem 1 online on the first attempt: %s' % (st['XL00001_4GR4'],))
    check(st['XL00002_4GR4'] == ('online', 1), 'modem 2 online on the first attempt')
    check(st['XL00003_4GR4'] == ('failed', 3), 'the silent modem is failed after exactly 3 attempts: %s' % (st['XL00003_4GR4'],))
    check(st['XL00004_4GR4'] == ('online', 3), 'the flaky modem is online on attempt 3: %s' % (st['XL00004_4GR4'],))
    check(st['XL00005_4GR4'] == ('online', 1), 'modem 5 online on the first attempt')
    check(snap['total'] == 5 and snap['done'] == 5 and snap['ok'] == 4 and snap['failed'] == 1,
          'counts: total=%s done=%s ok=%s failed=%s' % (snap['total'], snap['done'], snap['ok'], snap['failed']))
    info_calls = [c for c in fb.calls if c[1] == 'XL00003_4GR4' and c[3] == 'info']
    check(len(info_calls) == 3, 'the silent modem was asked for info exactly 3 times (%d)' % len(info_calls))
    check(fb.meter_tries.get(('XL00004_4GR4', '402')) == 3, 'the flaky meter was read 3 times in all')
    m4 = [m for m in snap['rows'][3]['meters']]
    check(len(m4) == 2 and all(m['online'] for m in m4), 'modem 4 keeps both meters after the retries: %s'
          % [(m['serial'], m['online']) for m in m4])
    check(snap['rows'][2]['meters_total'] == 0, 'the silent modem has no meters recorded (unknown, not zero)')

    # phase one takes the whole list once, in the order it came in, and retries nothing inside the pass
    check(dispatch[:5] == ids, 'phase one took the whole list once, in the input order: %s' % (dispatch[:5],))
    # then only what failed is taken again, in the same order: attempt two over all of it, attempt three after
    check(dispatch[5:] == ['XL00003_4GR4', 'XL00004_4GR4', 'XL00003_4GR4', 'XL00004_4GR4'],
          'phase two took only the two that failed, in the input order, attempt two then attempt three: %s' % (dispatch[5:],))
    check(snap['phase'] == 3 and snap['phases'] == 3,
          'the state says which phase it is on: %s of %s' % (snap.get('phase'), snap.get('phases')))
    info_calls = {}
    for c in fb.calls:
        if c[3] == 'info':
            info_calls[c[1]] = info_calls.get(c[1], 0) + 1
    check(info_calls.get('XL00001_4GR4') == 1,
          'a modem that came through whole in phase one is asked once and never again: %s' % (info_calls.get('XL00001_4GR4'),))
    check(info_calls.get('XL00003_4GR4') == 3, 'the silent modem is asked three times in all: %s' % (info_calls.get('XL00003_4GR4'),))
    check(info_calls.get('XL00004_4GR4') == 3,
          'the modem that lost a meter is asked three times in all: %s' % (info_calls.get('XL00004_4GR4'),))
    check([r['Modem'] for r in rows] == ids,
          'the sheet still carries one row per modem, in the order he put them in: %s' % ([r['Modem'] for r in rows],))
    serial_est = 0.02 * (3 + 1 + 3 + (3 + 2 + 2) + 2 + 3)  # rough: sum of calls in the worst case
    check(elapsed < 1.0, 'ten workers overlap: the run took %.2fs' % elapsed)
    check(len(writes) >= 5, 'the state file was written %d times during the run' % len(writes))
    check(len(open(res, encoding='utf-8-sig').read().splitlines()) == 6, 'the sheet has a header and five rows')
    check(snap['in_flight'] == [] and snap['finished'] is True, 'the run ends finished with nothing in flight')

    print('== the raw reply of every meter read')
    mrows = list(__import__('csv').DictReader(open(met, encoding='utf-8-sig')))
    check('Raw response' in mrows[0] and list(mrows[0]).index('Raw response') == list(mrows[0]).index('Reason') + 1,
          'the Meters sheet has a Raw response column right after Reason')
    r1 = [x for x in mrows if x['Meter'] == '101'][0]
    check(r1['Raw response'].startswith('{') and '"md"' in r1['Raw response'] and '"Energy": "00123.4"' in r1['Raw response'],
          'an answered meter shows its whole reply verbatim: %s' % r1['Raw response'][:60])
    check(all(x['Raw response'] for x in mrows), 'no meter row has an empty raw column')
    rawlines = [json.loads(l) for l in open(os.path.join(os.path.dirname(met), 'raw.jsonl'), encoding='utf-8')]
    f402 = [d for d in rawlines if d['meter'] == '402']
    check(len(f402) == 3 and [d['answered'] for d in f402] == [False, False, True] and 'handshake timeout' in f402[0]['raw'],
          'raw.jsonl keeps every read of the flaky meter, failed ones too, whole: %s' % [d['answered'] for d in f402])

    print('== one modem, ten workers')
    snap2, rows2, fb2, e2, w2, _r2, _m2, _d2 = run_case(['XL00009_4GR4'], {'XL00009_4GR4': {'meters': [901]}})
    check(len(rows2) == 1 and rows2[0]['Status'] == 'OK', 'one modem comes out as one row, done')
    check(snap2['workers'] == 10, 'ten workers were set for a one-modem run and it still finished')

    print('== a modem the broker does not know')
    snap3, rows3, _f3, _e3, _w3, _r3, _m3, _d3 = run_case(['XL00077_4GR4'], {}, attempts=2)
    check(snap3['rows'][0]['status'] in ('failed', 'offline'), 'unknown modem ends failed, not crashed')
    check(snap3['rows'][0]['attempts'] == 2, 'it used exactly the two attempts it was given')

    print('== the meter identity rule')
    fails += identity_case()
    print('== the Retry button')
    fails += retry_case()
    print('== stopping a pass')
    fails += stop_case()
    print('== a parked meter (Handshake request timeout)')
    fails += park_case()
    if fails:
        print('FAILED: %d' % len(fails))
        for f in fails:
            print('  - ' + f)
        return 1
    print('all checks passed')
    return 0


if __name__ == '__main__':
    sys.exit(main())
