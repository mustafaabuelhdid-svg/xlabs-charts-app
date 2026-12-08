#!/usr/bin/env python3
"""pipeline.py - one run of the daily fleet pipeline, in order, and nothing that writes to a device.

The stages, and only these:

  0 wait    if something is already running on the server (a scan or a job), wait for it to finish instead of
            colliding with it. Two guards: a status check (--status-url) and a lock file (--lock), so a second
            copy of this pipeline on the same host waits too.
  1 ingest  the modems the chat sends are merged into the fleet list: union, append only, with a backup and a
            record. This is our own record, never a write to a device.
  2 scan    ask every id in the range with info/cmd. What answers is real; what does not answer is absent, not
            deleted. Ids that answered and are not in the fleet list are added on top of it.
  3 read    every modem in the fleet list: is it online or offline, what its own configuration says
            (read/config with an empty meter list, so it is a read and not a config write), and one read per
            meter on its own list. A modem that answers with an empty list is no_meters and is never sent a
            meter read.
  4 state   all of it in one place: one JSON, one text summary, and the no_meters ids as a plain list to hand
            over. Nothing is written into the day workbook.
  5 sheets  the rows the day sheets would take, built from real read results only, written as a csv of our own
            (--out-dir). Writing them into the workbook itself is the app's job and is not done here.

Every publish passes broker_read.guard(), so the only calls that can reach the broker are info/cmd, read/cmd and
read/config with an empty meter list.

Usage:
  python3 pipeline.py --plan --scan-from 1 --scan-to 60
  python3 pipeline.py --inbox /data/chat-inbox --apply-fleet --scan-from 1 --scan-to 2000 --workers 40
"""
import argparse
import csv
import json
import os
import sys
import time
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import broker_read as B     # noqa: E402
import fleet_sync as F      # noqa: E402


def gwid(n):
    return 'XL%s_4GR4' % str(int(n)).zfill(5)


def scan_ids(scan_from, scan_to):
    return [gwid(n) for n in range(int(scan_from), int(scan_to) + 1)]


def wait_for_idle(busy, wait_seconds=1800, poll=15, sleeper=time.sleep, say=B.say):
    """Wait until nothing else is running. `busy` returns True while a scan or a job holds the server.

    Returns (seconds waited, started). started is False when the wait ran out: the caller must not start then,
    because starting on top of a live job is exactly the collision this stage exists to avoid."""
    waited = 0
    while True:
        if not busy():
            return waited, True
        if waited >= wait_seconds:
            say('step0', 'something is still running after %ds: not starting on top of it' % waited)
            return waited, False
        say('step0', 'a scan or a job is running: waiting %ds before starting' % poll)
        sleeper(poll)
        waited += poll


class Lock:
    """A lock file, so a second copy of the pipeline on the same host waits instead of colliding."""

    def __init__(self, path, stale_seconds=6 * 3600):
        self.path = path
        self.stale = stale_seconds

    def held(self):
        try:
            with open(self.path, encoding='utf-8') as f:
                j = json.load(f)
            if time.time() - float(j.get('at', 0)) > self.stale:
                return False
        except (OSError, ValueError):
            return False
        return True

    def take(self):
        os.makedirs(os.path.dirname(os.path.abspath(self.path)) or '.', exist_ok=True)
        with open(self.path, 'w', encoding='utf-8') as f:
            json.dump({'at': time.time(), 'pid': os.getpid(),
                       'since': datetime.now(timezone.utc).isoformat()}, f)
        return self

    def drop(self):
        try:
            os.unlink(self.path)
        except OSError:
            pass

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.drop()
        return False


def scan_range(broker, ids, workers, attempts, say=B.say):
    """Ask every id in the range with info/cmd. Returns (answered ids in range order, seconds)."""
    started = time.time()
    answered = []
    lock = __import__('threading').Lock()

    def one(gid):
        ok, _rtt, _detail = B.ask_modem(broker, gid, attempts)
        if ok:
            with lock:
                answered.append(gid)

    if ids:
        from concurrent.futures import ThreadPoolExecutor
        say('step2', 'scanning %d ids, %d at a time' % (len(ids), workers))
        with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
            list(pool.map(one, ids))
    order = {g: i for i, g in enumerate(ids)}
    return sorted(answered, key=lambda g: order[g]), time.time() - started


def state_text(state):
    """The one place, as a short text anyone can read."""
    c = state['counts']
    lines = ['xLabs fleet read %s' % state['finished'],
             'fleet list: %d ids' % state['fleet_ids'],
             'scan: %d ids asked, %d answered, %d added on top' % (state['scan']['asked'],
                                                                  state['scan']['answered'],
                                                                  len(state['scan']['added'])),
             'modems asked %d: %d with meters, %d answered with no meters, %d no reply%s'
             % (state['modems_asked'], c['with_meters'], c['no_meters'], c['no_reply'],
                (', %d meter list unread' % c['list_unread']) if c['list_unread'] else ''),
             'meters asked %d: %d answered, %d failed, %d with no model'
             % (state['meters_asked'], state['meters_answered'], state['meters_failed'],
                state['meters_no_model']),
             'meters online %d, meters offline %d, meters in fault %d'
             % (state['tally']['meters_online'], state['tally']['meters_offline'],
                state['tally']['meters_in_fault']),
             'modems read fine %d, modems with an empty list %d, modems with no reply %d, meters in fault %d'
             % (state['tally']['modems_read_fine'], state['tally']['modems_empty_list'],
                state['tally']['modems_no_reply'], state['tally']['meters_in_fault']),
             'faults list: %d rows in %s' % (len(state['faults']), state['faults_export']),
             'no_meters list to hand over: %d ids in %s' % (c['no_meters'], state['no_meters_export']),
             'wall time %.1fs' % state['seconds']]
    return '\n'.join(lines) + '\n'


def sheet_rows(state):
    """The rows the day sheets would take: one per modem, from what the device itself answered. No invented
    value: a modem that did not answer says so, and a modem with no meters says it has none."""
    rows = []
    for gid, m in sorted(state['modems'].items()):
        reads = m.get('meter_reads') or []
        rows.append({'gateway': gid, 'state': m.get('group'),
                     'meters_on_modem': len(m.get('meters') or []),
                     'meters_read': sum(1 for r in reads if r.get('online')),
                     'meters_offline': sum(1 for r in reads if not r.get('online')),
                     'meters_in_fault': sum(1 for r in reads if r.get('fault')),
                     'detail': m.get('detail') or ''})
    return rows


def main(argv=None):
    ap = argparse.ArgumentParser(description='One run of the daily fleet pipeline.')
    ap.add_argument('--fleet', default=B.FLEET_FILE)
    ap.add_argument('--config', default=B.CONFIG_FILE)
    ap.add_argument('--inbox', action='append', default=[])
    ap.add_argument('--apply-fleet', action='store_true')
    ap.add_argument('--scan-from', type=int, default=1)
    ap.add_argument('--scan-to', type=int, default=2000)
    ap.add_argument('--scan', action='store_true', help='run stage 2 (the range scan)')
    ap.add_argument('--workers', type=int, default=40)
    ap.add_argument('--scan-workers', type=int, default=40)
    ap.add_argument('--attempts', type=int, default=3)
    ap.add_argument('--limit', type=int, default=0, help='read only the first N fleet ids (0 = all)')
    ap.add_argument('--out-dir', default='out')
    ap.add_argument('--status-url', default='', help='a url whose json says whether a job is running')
    ap.add_argument('--status-wait', type=int, default=1800)
    ap.add_argument('--lock', default='', help='a lock file: a second copy waits while it is held')
    ap.add_argument('--plan', action='store_true', help='say what would run, open no connection')
    args = ap.parse_args(argv)

    started = time.time()
    os.makedirs(args.out_dir, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    fleet = B.read_fleet(args.fleet)
    if args.plan:
        B.say('plan', 'fleet list %s: %d ids' % (os.path.abspath(args.fleet), len(fleet)))
        B.say('plan', 'stage 1 ingest: %s' % (', '.join(args.inbox) or 'no inbox given'))
        B.say('plan', 'stage 2 scan: %s' % ('XL%s..XL%s' % (gwid(args.scan_from)[2:7], gwid(args.scan_to)[2:7])
                                            if args.scan else 'off (no --scan)'))
        B.say('plan', 'stage 3 read: %d modems, %d at a time' % (args.limit or len(fleet), args.workers))
        B.say('plan', 'stage 0 wait: %s' % (args.status_url or args.lock or 'no other work to wait for'))
        B.say('plan', 'no connection opened')
        return 0

    lock = Lock(args.lock) if args.lock else None
    if lock and lock.held():
        waited, go = wait_for_idle(lock.held, args.status_wait, 15)
        if not go:
            return 3
    if lock:
        lock.take()
    try:
        # ---- 0. wait for whatever is running ----
        busy = (lambda: False)
        if args.status_url:
            import urllib.request

            def busy():  # noqa: F811
                try:
                    with urllib.request.urlopen(args.status_url, timeout=10) as r:
                        j = json.loads(r.read().decode('utf-8', 'replace'))
                    return bool(j.get('running')) or str(j.get('status') or '').lower() == 'running'
                except Exception:
                    return False      # cannot tell: do not block the whole run on a status page
        waited, go = wait_for_idle(busy, args.status_wait, 15)
        if not go:
            return 3

        # ---- 1. the chat's modems ----
        sync = None
        if args.inbox:
            sync = F.sync(args.fleet, args.inbox, apply=args.apply_fleet)
            B.say('step1', 'chat inbox: %d files, %d ids found, %d already there, %d new%s'
                  % (len(sync['sources']), sync['found'], sync['skipped'], len(sync['added']),
                     '' if sync['applied'] or not sync['added'] else ' (not written: no --apply-fleet)'))
            fleet = sync['merged_ids']
        else:
            B.say('step1', 'no chat inbox given: the fleet list is read as it is')

        cfg = {}
        if os.path.exists(args.config):
            with open(args.config, encoding='utf-8') as f:
                cfg = json.load(f)
        host = cfg.get('broker') or 'mqtt.xlabstechnology.com'
        port = cfg.get('port') or 1883
        prefix = cfg.get('topic_prefix') or 'xlabs/gw'
        user = os.environ.get('MQTT_USER') or cfg.get('username') or ''
        password = os.environ.get('MQTT_PASS') or cfg.get('password') or ''
        if B.mqtt is None:
            B.say('step2', 'paho-mqtt is not installed: pip install paho-mqtt')
            return 2

        broker = B.Broker(host, port, prefix, user, password)
        scan = {'asked': 0, 'answered': 0, 'added': [], 'seconds': 0}
        report = {'modems': {}, 'meters': []}
        try:
            B.say('step2', 'connecting: host=%s port=%s client_id=%s' % (host, port, broker.client_id))
            rc = broker.connect()
            B.say('step2', 'CONNACK reason_code=%s' % rc)
            if rc != 0:
                return 2

            # ---- 2. the whole range, and the new ids on top ----
            if args.scan:
                ids = scan_ids(args.scan_from, args.scan_to)
                answered, secs = scan_range(broker, ids, args.scan_workers, args.attempts)
                scan.update({'asked': len(ids), 'answered': len(answered), 'seconds': round(secs, 1)})
                have = set(fleet)
                added = [g for g in answered if g not in have]
                B.say('step2', 'scan: %d asked, %d answered in %.1fs, %d answered ids were not in the list'
                      % (len(ids), len(answered), secs, len(added)))
                if added:
                    # the same union as the chat merge, on the ids the scan found: append only, never remove
                    with open(args.fleet, encoding='utf-8') as f:
                        text = f.read()
                    next_text, appended = F.merge_text(text, added)
                    if appended and args.apply_fleet:
                        with open(args.fleet + '.part', 'w', encoding='utf-8') as f:
                            f.write(next_text)
                        os.replace(args.fleet + '.part', args.fleet)
                    scan['added'] = appended
                    B.say('step2', 'added on top%s: %s' % ('' if args.apply_fleet else ' (not written)',
                                                           ', '.join(appended) or 'nothing'))
                    fleet = B.read_fleet(args.fleet) if args.apply_fleet else fleet + appended
            else:
                B.say('step2', 'scan skipped (no --scan)')

            # ---- 3. every modem: online or offline, its own configuration, its meters ----
            ids = fleet if args.limit <= 0 else fleet[:args.limit]
            B.say('step3', 'reading %d modems, %d at a time' % (len(ids), args.workers))
            for gid in ids:
                report['modems'][gid] = B.read_one(broker, gid, args.attempts)
        finally:
            broker.close()

        # ---- 4. one place ----
        groups, counts = B.summarize(report['modems'])
        meters = [dict(r, gwid=g) for g, m in report['modems'].items() for r in (m.get('meter_reads') or [])]
        stamped, latest = B.write_no_meters_export(args.out_dir, groups['no_meters'], stamp=stamp)
        fstamped, flatest = B.write_faults_export(args.out_dir, B.fault_rows(report['modems']), stamp=stamp)
        elapsed = time.time() - started
        state = {'finished': datetime.now(timezone.utc).isoformat(), 'seconds': round(elapsed, 1),
                 'fleet_ids': len(fleet), 'fleet_sync': ({k: sync[k] for k in ('found', 'before', 'after',
                                                                              'added', 'skipped', 'applied')}
                                                          if sync else None),
                 'scan': scan, 'groups': groups, 'counts': counts, 'modems': report['modems'],
                 'meters': meters, 'modems_asked': len(report['modems']),
                 'meters_asked': len(meters),
                 'meters_answered': sum(1 for m in meters if m['result'] == 'answered'),
                 'meters_failed': sum(1 for m in meters if m['result'] != 'answered'),
                 'meters_no_model': sum(1 for m in meters if not (m.get('model') or '').strip()),
                 'tally': B.meter_tally(report['modems']),
                 'faults': B.fault_rows(report['modems']),
                 'no_meters_export': stamped, 'no_meters_export_latest': latest,
                 'faults_export': fstamped, 'faults_export_latest': flatest}
        state_path = os.path.join(args.out_dir, 'fleet-state-%s.json' % stamp)
        with open(state_path + '.part', 'w', encoding='utf-8') as f:
            json.dump(state, f, ensure_ascii=False, indent=1)
        os.replace(state_path + '.part', state_path)
        text_path = os.path.join(args.out_dir, 'fleet-read-%s.txt' % stamp)
        with open(text_path + '.part', 'w', encoding='utf-8') as f:
            f.write(state_text(state))
        os.replace(text_path + '.part', text_path)
        rows = sheet_rows(state)
        rows_path = os.path.join(args.out_dir, 'sheet-rows-%s.csv' % stamp)
        with open(rows_path + '.part', 'w', encoding='utf-8', newline='') as f:
            w = csv.DictWriter(f, fieldnames=list(rows[0]) if rows else ['gateway'])
            w.writeheader()
            w.writerows(rows)
        os.replace(rows_path + '.part', rows_path)
        B.say('step4', 'one place: %s' % os.path.abspath(state_path))
        B.say('step4', 'summary: %s' % os.path.abspath(text_path))
        B.say('step5', 'sheet rows from real results: %d rows in %s (the workbook itself is not written here)'
              % (len(rows), os.path.abspath(rows_path)))
        for line in state_text(state).splitlines():
            B.say('done', line)
        return 0
    finally:
        if lock:
            lock.drop()


if __name__ == '__main__':
    sys.exit(main())
