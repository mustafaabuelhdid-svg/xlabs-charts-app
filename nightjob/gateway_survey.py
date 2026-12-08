#!/usr/bin/env python3
"""gateway_survey.py - the Gateway survey: a list of gateways, read by five separate workers at once.

Five workers means five separate processes, each with its own MQTT connection and its own client id, each
taking an even share of the list, so the survey is five times faster and a worker can sit on another machine.
The supervisor splits the list, runs the workers, merges their results into one state file and one export.

The owner's own tool, run here: for every gateway in the list it asks the device for its info (firmware,
IMEI, ICCID, signal, uptime) and reads every meter the device itself lists, with the time of the reading.
Nothing on a gateway is changed: only `info`, `config` and `read` are published.

Usage:
  python3 gateway_survey.py --numbers '1-500' --suffix 4GR4 --out /tmp/survey.json
"""
import argparse
import json
import os
import queue
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import broker_read as br  # noqa: E402  (Broker, payloads, classify_meter)

RETRY_OFFLINE = 3      # an offline gateway gets three more tries, then it is settled as offline
PARTIAL_MAX = 10       # a partial keeps being retried until every meter answers, but never more than ten tries in one run

INFO_KEYS = {
    'firmware': ('fw', 'firmware', 'fw_ver', 'firmware_version', 'ver'),
    'imei': ('imei',),
    'iccid': ('iccid', 'sim', 'sim_id', 'simid'),
    'signal': ('csq', 'rssi', 'signal', 'rsrp', 'signal_level'),
    'uptime': ('uptime', 'up', 'uptime_s', 'uptime_seconds'),
}


def is_handshake(*texts):
    """A handshake failure is its own thing: the device said the handshake timed out, the meter is not at fault."""
    for t in texts:
        if t and 'handshake' in str(t).lower():
            return True
    return False


def parse_numbers(text):
    """Single numbers and ranges, separated by commas, in the order entered, without repeats."""
    out, seen = [], set()
    for part in str(text or '').replace(' ', '').split(','):
        if not part:
            continue
        if '-' in part and part.count('-') == 1:
            a, b = part.split('-')
            if a.isdigit() and b.isdigit():
                lo, hi = sorted((int(a), int(b)))
                for n in range(lo, hi + 1):
                    if n not in seen:
                        seen.add(n)
                        out.append(n)
            continue
        if part.isdigit() and int(part) not in seen:
            seen.add(int(part))
            out.append(int(part))
    return out


def build_ids(numbers, suffix):
    return ['XL%05d_%s' % (n, suffix) for n in numbers]


def pick(d, names):
    """The first of `names` that the device actually sent, at the top level or under info/device."""
    if not isinstance(d, dict):
        return None
    for scope in (d, d.get('info') or {}, d.get('device') or {}, d.get('dev') or {}):
        if not isinstance(scope, dict):
            continue
        for name in names:
            for key in scope:
                if str(key).lower() == name:
                    return scope[key]
    return None


def survey_one(broker, gwid, args, progress=None):
    """One gateway end to end: info, then its own meter list, then one read per meter.

    progress() is called as the work moves, so a worker that is reading meter 6 of 11 is visibly working rather
    than looking stuck: the number in the progress line is what the worker is on right now."""
    rec = {'gwid': gwid, 'status': 'not_checked', 'detail': '', 'seconds': None, 'info': None,
           'firmware': None, 'imei': None, 'iccid': None, 'signal': None, 'uptime': None,
           'meters': [], 'reads': []}
    started = time.time()
    body, rtt = None, None
    for attempt in range(1, args.attempts + 1):
        body, rtt = broker.request(gwid, 'cmd', br.info_payload(gwid), args.timeout)
        if body:
            rec['detail'] = 'info reply on attempt %d' % attempt
            break
        rec['detail'] = 'no reply to attempt %d of %d' % (attempt, args.attempts)
    rec['seconds'] = round(time.time() - started, 2)
    if not body:
        rec['status'] = 'offline'
        return rec
    try:
        info = json.loads(body)
    except ValueError:
        rec['status'] = 'gateway_error'
        rec['detail'] = 'reply was not json'
        rec['info'] = body[:400]
        return rec
    rec['info'] = info
    if str(info.get('st') or '') != 'ok':
        err = str(info.get('err') or '')
        rec['status'] = 'unknown_gw' if 'unknown' in err.lower() else 'gateway_error'
        rec['detail'] = err or ('st=%s' % info.get('st'))
        return rec
    for field, names in INFO_KEYS.items():
        rec[field] = pick(info, names)
    if progress:
        progress({'gwid': gwid, 'at': 'info', 'meter': 0, 'of': 0})
    meters, _raw, _rtt = br.read_meter_list(broker, gwid, args.attempts)
    if meters is None:
        rec['status'] = 'partial'
        rec['detail'] = 'answered, its meter list could not be read'
        return rec
    rec['meters'] = [{'serial': str(m.get('serial')), 'model': m.get('model')} for m in meters]
    if not meters:
        rec['status'] = 'online'
        rec['detail'] = 'answered with an empty meter list'
        return rec
    bad = 0
    for i, m in enumerate(meters, 1):
        if progress:
            progress({'gwid': gwid, 'at': 'meter', 'meter': i, 'of': len(meters)})
        res, det, secs, raw, used = br.read_meter(broker, gwid, m.get('serial'), m.get('model'), args.meter_attempts)
        cls = br.classify_meter(raw)
        hand = False
        if (res != 'answered' or cls['fault']) and is_handshake(det, cls.get('fault'), raw):
            # a handshake error is retried once inside the same survey and counted as a retry, not a straight timeout
            hand = True
            res, det, secs, raw, used = br.read_meter(broker, gwid, m.get('serial'), m.get('model'), 1)
            cls = br.classify_meter(raw)
        if res != 'answered' or cls['fault']:
            bad += 1
        md = None
        if raw:
            try:
                md = json.loads(raw).get('md')
            except ValueError:
                md = None
        rec['reads'].append({'serial': str(m.get('serial')), 'model': m.get('model'), 'index': i,
                             'of': len(meters), 'result': res, 'detail': det,
                             'online': cls['online'], 'fault': cls['fault'], 'mtr_st': cls['mtr_st'],
                             'handshake_retry': hand, 'md': md, 'seconds': round(secs, 2) if secs else None,
                             'at': time.strftime('%Y-%m-%d %H:%M:%S')})
    rec['status'] = 'partial' if bad else 'online'
    rec['detail'] = '%d of %d meters did not answer cleanly' % (bad, len(meters)) if bad else 'all meters answered'
    return rec


def counts(recs):
    c = {'online': 0, 'partial': 0, 'offline': 0, 'gateway_error': 0, 'unknown_gw': 0, 'not_checked': 0}
    m = {'answered': 0, 'timeout': 0, 'error': 0}
    for r in recs:
        c[r['status']] = c.get(r['status'], 0) + 1
        for rd in r.get('reads') or []:
            m['answered' if rd['result'] == 'answered' else ('timeout' if rd['result'] == 'timeout' else 'error')] += 1
    return c, m


def write_state(path, state):
    tmp = path + '.part'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(state, f, ensure_ascii=False)
    os.replace(tmp, path)


def control(path):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f) or {}
    except Exception:
        return {}


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--numbers', required=True, help='single numbers and ranges, separated by commas')
    ap.add_argument('--suffix', default='4GR4')
    ap.add_argument('--timeout', type=int, default=30, help='gateway reply timeout (s)')
    ap.add_argument('--attempts', type=int, default=1, help='attempts per gateway')
    ap.add_argument('--meter-timeout', type=int, default=30, help='meter reply timeout (s)')
    ap.add_argument('--meter-attempts', type=int, default=1, help='attempts per meter')
    ap.add_argument('--workers', type=int, default=10, help='separate survey workers, each its own connection')
    ap.add_argument('--in-flight', type=int, default=1, help='gateways in flight inside one worker')
    ap.add_argument('--mode', default='supervisor', choices=('supervisor', 'worker'))
    ap.add_argument('--ids', default='', help='worker mode: the gateway ids this worker owns')
    ap.add_argument('--part', default='', help='worker mode: the state file this worker writes')
    ap.add_argument('--config', default=os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                                     'xlabs_night_job_config.json'))
    ap.add_argument('--out', required=True, help='state json the page reads')
    ap.add_argument('--control', default='', help='pause/stop json')
    ap.add_argument('--excel', default='', help='csv the page turns into Excel')
    args = ap.parse_args(argv)

    if args.mode == 'worker':
        return run_worker(args)
    return run_supervisor(args)


def run_worker(args):
    """One worker: its own connection, its own client id, its own share of the list, its own state file."""
    br.MODEM_TIMEOUTS[:] = [args.timeout] * 4
    br.METER_TIMEOUTS[:] = [args.meter_timeout] * 4
    cfg = json.load(open(args.config, encoding='utf-8'))
    # the broker credentials live in the service env, the same two the night job reads: a worker that only
    # read the config file would connect with no name and the broker refuses it
    cfg['username'] = os.environ.get('MQTT_USER') or cfg.get('username') or ''
    cfg['password'] = os.environ.get('MQTT_PASS') or cfg.get('password') or ''
    ids = [x for x in str(args.ids or '').split(',') if x]
    state = {'worker': os.path.basename(args.part or 'worker'), 'ids': ids, 'gateways': [], 'finished': False,
             'error': '', 'started_at': time.strftime('%Y-%m-%d %H:%M:%S')}
    write_state(args.part, state)
    broker = br.Broker(cfg.get('broker'), cfg.get('port'), cfg.get('topic_prefix'),
                       cfg.get('username') or None, cfg.get('password') or None,
                       client_id='%s-survey-%s-%06d' % (cfg.get('client_id_prefix', 'xlabs-night-job'),
                                                        os.path.basename(args.part or 'w').replace('.json', ''),
                                                        int(time.time()) % 1000000))
    try:
        broker.connect()
    except Exception as exc:
        rc = getattr(broker, 'connack', None)
        state.update(finished=True, error='the broker did not answer: %s%s' % (
            exc, '' if rc is None else ' (rc=%s)' % rc))
        write_state(args.part, state)
        return 3
    work = queue.Queue()
    for gwid in ids:
        work.put(gwid)
    lock = threading.Lock()

    def one():
        while True:
            try:
                gwid = work.get_nowait()
            except queue.Empty:
                return
            if args.control:
                ctl = control(args.control)
                if ctl.get('stop'):
                    return
                while ctl.get('paused') and not ctl.get('stop'):
                    time.sleep(1)
                    ctl = control(args.control)
            def progress(info, _gw=gwid):
                with lock:
                    state['progress'] = info
                    write_state(args.part, state)
            rec = survey_one(broker, gwid, args, progress)
            with lock:
                state['progress'] = {}
                state['gateways'].append(rec)
                write_state(args.part, state)

    threads = [threading.Thread(target=one, daemon=True) for _ in range(max(1, args.in_flight))]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    broker.close()
    state['finished'] = True
    write_state(args.part, state)
    return 0


def split_even(ids, workers):
    """An even share for every worker, in order, with no id twice."""
    n = max(1, min(workers, len(ids) or 1))
    return [ids[i::n] for i in range(n)]


def spawn_batch(ids, args, base, tag):
    """One round of workers over these ids, each its own process and connection."""
    import subprocess
    n = max(1, min(args.workers, len(ids)))
    procs = []
    for i in range(n):
        chunk = ids[i::n]
        part = '%s.%s_%d.json' % (base, tag, i + 1)
        try:
            os.unlink(part)
        except OSError:
            pass
        cmd = [sys.executable, os.path.abspath(__file__), '--mode', 'worker', '--ids', ','.join(chunk),
               '--part', part, '--out', part, '--numbers', '1', '--suffix', args.suffix,
               '--timeout', str(args.timeout), '--attempts', str(args.attempts),
               '--meter-timeout', str(args.meter_timeout), '--meter-attempts', str(args.meter_attempts),
               '--in-flight', str(args.in_flight), '--config', args.config]
        if args.control:
            cmd += ['--control', args.control]
        procs.append({'n': i + 1, 'chunk': chunk, 'part': part, 'proc': subprocess.Popen(cmd)})
    return procs


def merge_retry(state, procs, out, tries):
    """Take the fresh answer for a gateway and replace its old line; nothing is added twice."""
    order = [g['gwid'] for g in state['gateways']]
    by = {g['gwid']: g for g in state['gateways']}
    ws = []
    for p in procs:
        try:
            part = json.load(open(p['part'], encoding='utf-8'))
        except (OSError, ValueError):
            part = {}
        fresh = part.get('gateways', []) if isinstance(part, dict) else []
        for g in fresh:
            gwid = g.get('gwid')
            if not gwid:
                continue
            g['tries'] = tries.get(gwid, 1)
            by[gwid] = g
        ws.append({'worker': p['n'], 'ids': len(p['chunk']), 'done': len(fresh),
                   'alive': p['proc'].poll() is None, 'error': (part or {}).get('error', ''),
                   'progress': (part or {}).get('progress') or {}, 'exit': p['proc'].poll()})
    state['gateways'] = [by[w] for w in order if w in by]
    state['worker_state'] = ws
    c, m = counts(state['gateways'])
    state['counts'], state['meters'] = c, m
    state['done'] = len(state['gateways'])
    write_state(out, state)


def stopped(args):
    try:
        if not args.control or not os.path.exists(args.control):
            return False
        return bool(json.load(open(args.control, encoding='utf-8')).get('stop'))
    except (OSError, ValueError):
        return False


def run_supervisor(args):
    """The supervisor: splits the list, runs the workers as separate processes, merges their results."""
    import subprocess
    cfg = json.load(open(args.config, encoding='utf-8'))
    ids = build_ids(parse_numbers(args.numbers), args.suffix)
    state = {'started_at': time.strftime('%Y-%m-%d %H:%M:%S'), 'started_ms': int(time.time() * 1000),
             'numbers': args.numbers, 'suffix': args.suffix, 'timeout': args.timeout, 'attempts': args.attempts,
             'meter_timeout': args.meter_timeout, 'meter_attempts': args.meter_attempts,
             'workers': args.workers, 'total': len(ids), 'gateways': [], 'finished': False,
             'stopped': False, 'error': '', 'worker_state': []}
    write_state(args.out, state)
    if not ids:
        state.update(finished=True, error='no gateway numbers')
        write_state(args.out, state)
        return 2
    chunks = split_even(ids, args.workers)
    base = args.out[:-5] if args.out.endswith('.json') else args.out
    procs = []
    for i, chunk in enumerate(chunks):
        part = '%s.w%d.json' % (base, i + 1)
        try:
            os.unlink(part)
        except OSError:
            pass
        cmd = [sys.executable, os.path.abspath(__file__), '--mode', 'worker', '--ids', ','.join(chunk),
               '--part', part, '--out', part, '--numbers', '1', '--suffix', args.suffix, '--timeout', str(args.timeout),
               '--attempts', str(args.attempts), '--meter-timeout', str(args.meter_timeout),
               '--meter-attempts', str(args.meter_attempts), '--in-flight', str(args.in_flight),
               '--config', args.config]
        if args.control:
            cmd += ['--control', args.control]
        procs.append({'n': i + 1, 'chunk': chunk, 'part': part, 'proc': subprocess.Popen(cmd),
                      'seen': {}})
    while any(p['proc'].poll() is None for p in procs):
        merge_workers(state, procs, args.out)
        time.sleep(1)
    for p in procs:
        p['proc'].wait()
    merge_workers(state, procs, args.out)
    # a gateway no worker ever reported is not checked, never offline: a dead worker is not a dead modem
    reported = {g['gwid'] for g in state['gateways']}
    for p in procs:
        if p['proc'].returncode not in (0, None):
            for gwid in p['chunk']:
                if gwid not in reported:
                    state['gateways'].append({'gwid': gwid, 'status': 'not_checked', 'detail':
                                              'worker %d stopped (exit %s)' % (p['n'], p['proc'].returncode),
                                              'meters': [], 'reads': []})
    # ---- stage two: the problems get another go on their own, nobody presses anything ----
    # a partial keeps being retried until every meter answers, never more than ten tries in one run;
    # an offline gateway gets three more tries and is then settled as offline.
    tries = {}
    for g in state['gateways']:
        tries[g['gwid']] = 1
        g['tries'] = 1
    round_no = 0
    while True:
        todo = []
        for g in state['gateways']:
            n = tries.get(g['gwid'], 1)
            if g['status'] == 'partial' and n < PARTIAL_MAX:
                todo.append(g['gwid'])
            elif g['status'] == 'offline' and n < 1 + RETRY_OFFLINE:
                todo.append(g['gwid'])
        if not todo or stopped(args):
            break
        round_no += 1
        for gwid in todo:
            tries[gwid] = tries.get(gwid, 1) + 1
        state.update(stage='retry', stage_round=round_no, stage_trying=len(todo))
        write_state(args.out, state)
        rprocs = spawn_batch(todo, args, base, 'r%d' % round_no)
        while any(p['proc'].poll() is None for p in rprocs):
            merge_retry(state, rprocs, args.out, tries)
            time.sleep(1)
        for p in rprocs:
            p['proc'].wait()
        merge_retry(state, rprocs, args.out, tries)
    for g in state['gateways']:
        n = tries.get(g['gwid'], 1)
        g['tries'] = n
        if g['status'] == 'partial':
            g['detail'] = 'tried %d times, still partial' % n
        elif g['status'] == 'offline':
            g['detail'] = 'tried %d times, never answered' % n
    state['stage'] = 'done'
    state['finished'] = True
    state['stopped'] = stopped(args)
    state['elapsed'] = round((time.time() * 1000 - state['started_ms']) / 1000, 1)
    c, m = counts(state['gateways'])
    state['counts'], state['meters'] = c, m
    state['done'] = len(state['gateways'])
    write_state(args.out, state)
    if args.excel:
        write_excel(state, args.excel)
    return 0


def merge_workers(state, procs, out_path):
    """Fold every worker's own state file into the one state the page reads."""
    merged, workers = {}, []
    for p in procs:
        try:
            with open(p['part'], encoding='utf-8') as f:
                part = json.load(f)
        except Exception:
            workers.append({'worker': p['n'], 'ids': len(p['chunk']), 'done': 0, 'alive': p['proc'].poll() is None})
            continue
        for rec in part.get('gateways') or []:
            merged[rec['gwid']] = rec
        workers.append({'worker': p['n'], 'ids': len(p['chunk']), 'done': len(part.get('gateways') or []),
                        'alive': p['proc'].poll() is None, 'error': part.get('error') or '',
                        'progress': part.get('progress') or {}, 'exit': p['proc'].poll()})
    state['gateways'] = list(merged.values())
    state['worker_state'] = workers
    c, m = counts(state['gateways'])
    state['counts'], state['meters'] = c, m
    state['done'] = len(state['gateways'])
    state['elapsed'] = round((time.time() * 1000 - state['started_ms']) / 1000, 1)
    write_state(out_path, state)


def write_excel(state, path):
    import csv
    rows = [['Gateway', 'Status', 'Firmware', 'IMEI', 'ICCID', 'Signal', 'Uptime', 'Meter', 'Model',
             'Reading', 'Meter status', 'Detail', 'Reading time']]
    for r in state['gateways']:
        if not r.get('reads'):
            rows.append([r['gwid'], r['status'], r.get('firmware') or '', r.get('imei') or '',
                         r.get('iccid') or '', r.get('signal') or '', r.get('uptime') or '',
                         '', '', '', '', r.get('detail') or '', ''])
        for rd in r['reads']:
            reading = json.dumps(rd.get('md'), ensure_ascii=False) if rd.get('md') else ''
            rows.append([r['gwid'], r['status'], r.get('firmware') or '', r.get('imei') or '',
                         r.get('iccid') or '', r.get('signal') or '', r.get('uptime') or '',
                         rd['serial'], rd.get('model') or '', reading,
                         'answered' if rd['result'] == 'answered' else rd['result'],
                         rd.get('fault') or rd.get('detail') or '', rd.get('at') or ''])
    with open(path, 'w', encoding='utf-8-sig', newline='') as f:
        csv.writer(f).writerows(rows)
    return 0


if __name__ == '__main__':
    sys.exit(main())
