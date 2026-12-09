#!/usr/bin/env python3
"""scan_survey.py - the modem survey: one ordered queue, N workers, every modem finished before the next one.

The modems go into ONE ordered queue. N workers pull from that queue; a worker takes the next modem and finishes
it whole - its info, the modem's own meter list, then one read per meter on that list - before it pulls the next
one. So the modems are taken one after another in the order they came in, up to N are in flight at once, no modem
is ever split between two workers, and the order of the list is the order of the sheet.

The run is two phases. Phase one takes the whole list once: every modem gets a single attempt, in order, and
nothing is retried inside the pass, so a modem that is down never holds the queue. Only after the whole list has
been through does phase two take the ones that failed, again in the order they came in: one pass for attempt two
over all of them, and one last pass for attempt three over whatever is still down. Three whole attempts at most
for a modem, and the run never stops because of one modem.

Results are written to the state file the moment a modem finishes, so the page shows them as they arrive, and the
export carries exactly the modems that came in, in the order they came in: none added, none dropped.

Only reads are published: info/cmd, read/config with an empty meter list, and read/cmd for one meter.
Nothing on a modem is ever changed.

Usage:
  python3 scan_survey.py --numbers '1-5' --suffix 4GR4 --workers 10 --state /data/scan/state.json
  python3 scan_survey.py --ids 'XL00001_4GR4,XL00002_4GR4' --workers 10 --state /data/scan/state.json
"""
import argparse
import csv
import json
import os
import queue
import re
import signal
import sys
import threading
import time
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import broker as br  # noqa: E402  (Broker, payloads, classify_meter, guard)

def install_stop_handler(runner):
    """A stop signal (the Stop button, or the app being shut down under the pass) ends the pass the same way the
    stop control file does: the reads already in flight finish, then the run is written as finished. Without this a
    kill leaves the run marked unfinished, and the Retry button refuses to start on an unfinished run."""
    def on_stop(signum, _frame):
        runner.stopped = True
        print('stop signal %s: finishing the reads in flight' % signum, flush=True)
    for s in (signal.SIGTERM, signal.SIGINT):
        try:
            signal.signal(s, on_stop)
        except (ValueError, OSError):
            pass


INFO_KEYS = {
    'firmware': ('fw', 'firmware', 'fw_ver', 'firmware_version', 'ver'),
    'imei': ('imei',),
    'iccid': ('iccid', 'sim', 'sim_id', 'simid'),
    'signal': ('csq', 'rssi', 'signal', 'rsrp', 'signal_level'),
    'uptime': ('uptime', 'up', 'uptime_s', 'uptime_seconds'),
}

ID_RE = re.compile(r'\bXL\s*0*(\d{1,6})\s*_\s*([A-Za-z0-9]{2,8})\b', re.I)


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')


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


def ids_from_text(text):
    """Every modem id in a sheet or a pasted list, in the order it appears, one per row kept once.
    A cell that is only a number takes the suffix of the row it is in (or 4GR4)."""
    found = []
    for line in str(text or '').splitlines():
        for m in ID_RE.finditer(line):
            found.append('XL%05d_%s' % (int(m.group(1)), m.group(2)))
    return found


def pick(d, names):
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


class Runner:
    """The ordered queue, the workers, and the state file they all write through one lock."""

    def __init__(self, ids, opts, broker=None):
        self.ids = list(ids)
        self.o = opts
        self.broker = broker
        self.order = [(i, gid) for i, gid in enumerate(self.ids)]
        self.q = queue.Queue()          # one queue object, filled again for each pass
        self.best = {}                  # idx -> the best record any attempt of that modem produced
        self.phase = 0                  # which attempt number is running now: 1 is the first pass over the list
        self.phases = max(1, int(getattr(self.o, 'attempts', 3) or 3))
        self.phase_total = len(self.order)
        self.phase_done = 0
        self.lock = threading.Lock()
        self.wlock = threading.Lock()   # one writer at a time: the state and the sheets
        self.rows = [{'idx': i, 'gwid': gid, 'status': 'pending', 'attempts': 0, 'meters_total': 0,
                      'meters_ok': 0, 'detail': '', 'seconds': None, 'started_at': None,
                      'finished_at': None, 'firmware': None, 'imei': None, 'iccid': None,
                      'signal': None, 'uptime': None, 'meters': []} for i, gid in enumerate(self.ids)]
        self.in_flight = {}
        self.started_at = now_iso()
        self.finished = False
        self.stopped = False
        self.error = None
        self.started_ms = time.time()
        self.identity_checked = True    # a fresh run applies the meter identity rule while it reads
        self.raw = {}                   # (modem, meter) -> the meter's own reply, verbatim, for the Meters sheet
        self.raw_ok = set()             # keys whose shown reply is the one that answered
        self.rlock = threading.Lock()
        self.raw_path = os.path.join(getattr(self.o, 'out_dir', '') or '.', 'raw.jsonl')
        self.retry = False              # True while the Retry button's pass is running
        self.retry_info = None          # what the page shows about the retry: step, counts, attempts

    # ---- the raw reply of every meter read, kept verbatim ----
    NO_REPLY = '(nothing came back from the modem)'

    def note_raw(self, gwid, m, attempt, raw, cls):
        """Every read, answered or not, is appended whole to raw.jsonl. The sheet shows, per meter, the reply that
        answered, or else the latest one. A read that got no reply at all is said so, never left looking empty."""
        key = (gwid, str(m.get('serial')))
        text = raw if raw else self.NO_REPLY
        with self.rlock:
            if cls.get('online') or key not in self.raw_ok:
                self.raw[key] = text
                if cls.get('online'):
                    self.raw_ok.add(key)
            try:
                with open(self.raw_path, 'a', encoding='utf-8') as f:
                    f.write(json.dumps({'ts': now_iso(), 'run_id': self.o.run_id, 'modem': gwid, 'meter': key[1],
                                        'model': m.get('model') or '', 'attempt': attempt, 'answered': bool(cls.get('online')),
                                        'fault': cls.get('fault') or '', 'raw': raw}, ensure_ascii=False) + '\n')
            except OSError:
                pass

    def load_raw(self):
        try:
            with open(self.raw_path, encoding='utf-8') as f:
                for line in f:
                    try:
                        d = json.loads(line)
                    except ValueError:
                        continue
                    key = (d['modem'], str(d['meter']))
                    if d.get('answered') or key not in self.raw_ok:
                        self.raw[key] = d.get('raw') or self.NO_REPLY
                        if d.get('answered'):
                            self.raw_ok.add(key)
        except OSError:
            pass

    # ---- the state file the page reads ----
    RETRY_STEPS = ('partial_modems', 'offline_modems', 'meters_timeout', 'meters_error')

    def target_counts(self, rows):
        """How many targets each retry step would take right now, from the rows as they stand: the same rules as
        retry_targets, over a copy of the rows and without a lock, so the page can show one bar for the whole pass."""
        out = {step: 0 for step in self.RETRY_STEPS}
        for r in rows:
            if r['status'] in self.GW_SKIP or self._no_list(r):
                continue
            mt, mo = r.get('meters_total') or 0, r.get('meters_ok') or 0
            if r['status'] == 'online' and mt > 0 and 0 < mo < mt and self._retryable_missing(r):
                out['partial_modems'] += 1
            if self._offline(r):
                out['offline_modems'] += 1
                continue
            for m in self._retryable_missing(r):
                why = str(m.get('why') or '')
                out['meters_timeout' if why == 'timeout' else 'meters_error'] += 1
        return out

    def progress(self, rows, done_modems):
        """One number for the whole run: the four retry steps while the Retry button's pass is going, the list of
        modems otherwise. A step that has not started yet is counted from what the rows hold at this moment."""
        if not self.retry:
            # a first pass: the bar is the pass over the list that is running now, and the label says which phase it is
            return {'scope': 'run', 'done': self.phase_done, 'total': self.phase_total or len(rows),
                    'step': '', 'step_index': self.phase, 'steps': self.phases, 'active': not self.finished}
        rt = self.retry_info or {}
        counts = dict(rt.get('counts') or {})
        est = self.target_counts(rows)
        idx = int(rt.get('step_index') or 0)
        done = total = 0
        for i, step in enumerate(self.RETRY_STEPS):
            if i < idx - 1:
                done += counts.get(step, 0)
                total += counts.get(step, 0)
            elif i == idx - 1:
                cur = counts.get(step, 0) or int(rt.get('step_total') or 0)
                total += cur
                done += min(int(rt.get('step_done') or 0), cur)
            else:
                total += est.get(step, 0)
        return {'scope': 'retry', 'done': done, 'total': total, 'step': rt.get('step') or '',
                'step_index': idx, 'steps': len(self.RETRY_STEPS), 'active': bool(rt.get('active'))}

    def snapshot(self):
        with self.lock:
            rows = [dict(r) for r in self.rows]
            flight = [dict(v) for v in self.in_flight.values()]
            done = sum(1 for r in rows if r['status'] not in ('pending', 'running'))
            # the meters, counted from what the run actually collected: one meter on a modem that never
            # answered is unknown, not failed, so it is not in these numbers
            meters = [m for r in rows for m in (r.get('meters') or [])]
            m_ok = sum(1 for m in meters if m.get('online'))
            m_reasons = {}
            for m in meters:
                if not m.get('online'):
                    k = str(m.get('why') or 'no reason').strip() or 'no reason'
                    if k.startswith('reply is for meter '):
                        k = 'reply is for another meter'   # one line in the totals; the sheet keeps the exact meter
                    m_reasons[k] = m_reasons.get(k, 0) + 1
            return {
                'run_id': self.o.run_id, 'started_at': self.started_at, 'finished': self.finished,
                'stopped': self.stopped, 'error': self.error, 'workers': self.o.workers,
                'total': len(rows), 'done': done,
                'ok': sum(1 for r in rows if r['status'] == 'online'),
                'failed': sum(1 for r in rows if r['status'] in ('failed', 'offline', 'gateway_error', 'unknown_gw')),
                'elapsed': round(time.time() - self.started_ms, 1),
                'meters_total': len(meters), 'meters_ok': m_ok, 'meters_failed': len(meters) - m_ok,
                'meter_reasons': m_reasons,
                'identity_checked': self.identity_checked,
                'retry': dict(self.retry_info) if self.retry_info else None,
                'phase': self.phase, 'phases': self.phases, 'phase_retry': self.phase > 1,
                'phase_total': self.phase_total, 'phase_done': self.phase_done,
                'in_flight': sorted(flight, key=lambda x: x['idx']),
                'progress': self.progress(rows, done),
                'rows': rows,
            }

    def write_state(self):
        snap = self.snapshot()
        path = self.o.state
        os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
        tmp = '%s.part%d' % (path, threading.get_ident())
        with self.wlock:
            with open(tmp, 'w', encoding='utf-8') as f:
                json.dump(snap, f, ensure_ascii=False, separators=(',', ':'))
            os.replace(tmp, path)

    def write_exports(self):
        """The sheet: exactly the modems that came in, in the order they came in."""
        snap = self.snapshot()
        os.makedirs(self.o.out_dir, exist_ok=True)
        res = os.path.join(self.o.out_dir, 'results.csv')
        met = os.path.join(self.o.out_dir, 'meters.csv')
        self.wlock.acquire()
        try:
            self._write_sheets(snap, res, met)
        finally:
            self.wlock.release()
        return res, met

    def _write_sheets(self, snap, res, met):
        tag = threading.get_ident()
        with open('%s.part%d' % (res, tag), 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.writer(f)
            w.writerow(['#', 'Modem', 'Status', 'Attempts', 'Meters', 'Meters answered', 'Firmware',
                        'IMEI', 'ICCID', 'Signal', 'Uptime', 'Seconds', 'Details'])
            for r in snap['rows']:
                w.writerow([r['idx'] + 1, r['gwid'], ar_status(r['status']), r['attempts'], r['meters_total'],
                            r['meters_ok'], r.get('firmware') or '', r.get('imei') or '', r.get('iccid') or '',
                            r.get('signal') if r.get('signal') is not None else '', r.get('uptime') or '',
                            r['seconds'] if r['seconds'] is not None else '', r['detail'] or ''])
        os.replace('%s.part%d' % (res, tag), res)
        with open('%s.part%d' % (met, tag), 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.writer(f)
            w.writerow(['Modem', 'Meter', 'Model', 'Modem online', 'Modem error', 'Gateway status',
                        'Status', 'Reason', 'Raw response', 'Reading', 'Attempts'])
            for r in snap['rows']:
                for m in r.get('meters') or []:
                    gw_on = m.get('gw_online')
                    if gw_on is None:
                        gw_on = r.get('modem_online')
                    gw_err = m.get('gw_err')
                    if gw_err is None:
                        gw_err = r.get('modem_error') or ''
                    w.writerow([r['gwid'], m.get('serial'), m.get('model') or '',
                                'yes' if gw_on else 'no', gw_err, m.get('gw_status') or '',
                                'answered' if m.get('online') else 'no answer', m.get('why') or '',
                                self.raw.get((r['gwid'], str(m.get('serial'))), ''),
                                json.dumps(m.get('md'), ensure_ascii=False, separators=(',', ':'))
                                if m.get('md') else '', m.get('attempts') or ''])
        os.replace('%s.part%d' % (met, tag), met)

    # ---- one modem, whole ----
    def set_flight(self, idx, gwid, attempt, step):
        with self.lock:
            self.in_flight[idx] = {'idx': idx, 'gwid': gwid, 'attempt': attempt, 'step': step,
                                   'since': now_iso()}

    def clear_flight(self, idx):
        with self.lock:
            self.in_flight.pop(idx, None)

    def one_pass(self, idx, gwid, attempt):
        """One whole attempt at one modem: info, its meter list, every meter on it.
        Returns (ok, record-part). The record carries whatever came back, even when the attempt failed."""
        o = self.o
        rec = {'firmware': None, 'imei': None, 'iccid': None, 'signal': None, 'uptime': None,
               'meters': [], 'status': 'failed', 'detail': '', 'ok': False,
               'modem_online': False, 'modem_error': ''}
        mt = br.MODEM_TIMEOUTS[min(attempt - 1, len(br.MODEM_TIMEOUTS) - 1)]
        self.set_flight(idx, gwid, attempt, 'info')
        body, _rtt = self.broker.request(gwid, 'cmd', br.info_payload(gwid), min(mt, o.timeout))
        if not body:
            rec['detail'] = 'no reply to the info request (attempt %d)' % attempt
            rec['modem_error'] = 'no reply to the info request'
            return rec
        try:
            info = json.loads(body)
        except ValueError:
            rec['status'] = 'gateway_error'
            rec['detail'] = 'reply was not json: %s' % str(body)[:120]
            return rec
        if str(info.get('st') or '') != 'ok':
            err = str(info.get('err') or 'st=%s' % info.get('st'))
            rec['status'] = 'unknown_gw' if 'unknown' in err.lower() else 'gateway_error'
            rec['detail'] = err
            rec['modem_error'] = err
            return rec
        rec['modem_online'] = True
        for field, names in INFO_KEYS.items():
            rec[field] = pick(info, names)

        self.set_flight(idx, gwid, attempt, 'meter list')
        body, _rtt = self.broker.request(gwid, 'config', br.meter_list_payload(gwid), min(mt, o.timeout))
        if not body:
            rec['detail'] = 'answered, but the meter list did not come'
            return rec
        try:
            meters = (json.loads(body).get('config') or {}).get('meters') or []
        except ValueError:
            rec['detail'] = 'meter list was not json'
            return rec
        meters = [m for m in meters if m.get('serial') not in (None, 0)]
        rec['meters'] = [{'serial': str(m.get('serial')), 'model': m.get('model') or '', 'online': False,
                          'why': 'not read', 'md': None, 'attempts': 0,
                          'gw_online': rec['modem_online'], 'gw_err': rec['modem_error'],
                          'gw_status': 'not read'} for m in meters]
        if not meters:
            rec['status'] = 'no_meters'
            rec['detail'] = 'answered with an empty meter list'
            rec['ok'] = True
            return rec

        ok_all = True
        have = {}
        if self.retry:   # a retry reads only the meters that have not answered yet; the answered ones stay as they are
            have = {m['serial']: m for m in ((self.best.get(idx) or {}).get('meters') or []) if m.get('online')}
        for i, m in enumerate(meters):
            if str(m.get('serial')) in have:
                rec['meters'][i] = dict(have[str(m.get('serial'))])
                continue
            self.set_flight(idx, gwid, attempt, 'meter %d/%d' % (i + 1, len(meters)))
            timeout = min(br.METER_TIMEOUTS[min(attempt - 1, len(br.METER_TIMEOUTS) - 1)], o.meter_timeout)
            raw, _rtt = self.broker.request(gwid, 'cmd',
                                            br.meter_read_payload(gwid, m.get('serial'), m.get('model')),
                                            timeout)
            cls = br.classify_meter(raw, m.get('serial'))
            self.note_raw(gwid, m, attempt, raw, cls)
            # the status word the gateway's own tool shows: Error when it answered with st=error, a plain
            # "no reply within N seconds" only when nothing at all came back, otherwise the reading answered
            if not raw:
                gw_status = 'no reply within %d seconds' % int(timeout)
            elif str(cls.get('st')) == 'error':
                gw_status = 'Error'
            elif cls['online']:
                gw_status = 'OK'
            else:
                gw_status = 'answered, no reading'
            rec['meters'][i].update({'online': bool(cls['online']), 'why': cls['fault'] or '',
                                     'md': cls.get('md'), 'attempts': 1, 'seen_md': cls.get('seen_md'),
                                     'gw_status': gw_status, 'gw_online': rec['modem_online'],
                                     'gw_err': rec['modem_error']})
            if not cls['online']:
                ok_all = False
        rec['status'] = 'online'
        rec['detail'] = 'ok' if ok_all else 'meters did not answer in attempt %d' % attempt
        rec['ok'] = ok_all
        return rec

    def one_attempt(self, idx, gwid, attempt):
        """One whole attempt at one modem, and nothing more. The row keeps the best of every attempt it has had:
        a later attempt never throws away a meter that already answered."""
        with self.lock:
            row = self.rows[idx]
            row['status'] = 'running'
            row['started_at'] = row.get('started_at') or now_iso()
        self.write_state()
        started = time.time()
        rec = self.one_pass(idx, gwid, attempt)
        best = self.best.get(idx)
        if best is None:
            best = rec
        else:
            best['firmware'] = best['firmware'] or rec['firmware']
            best['imei'] = best['imei'] or rec['imei']
            best['iccid'] = best['iccid'] or rec['iccid']
            best['signal'] = best['signal'] if best['signal'] is not None else rec['signal']
            best['uptime'] = best['uptime'] or rec['uptime']
            if rec['meters']:
                merged = {m['serial']: m for m in best['meters']}
                for m in rec['meters']:
                    old = merged.get(m['serial'])
                    if not old or (m['online'] and not old.get('online')):
                        merged[m['serial']] = m
                    elif self.retry and not old.get('online') and m.get('why') not in ('not read', ''):
                        merged[m['serial']] = dict(m, attempts=(old.get('attempts') or 0) + (m.get('attempts') or 0))
                best['meters'] = list(merged.values())
            best['detail'] = rec['detail'] or best['detail']
            if not (self.retry and rec['status'] == 'failed' and best['status'] == 'online'):
                best['status'] = rec['status'] or best['status']
            best['ok'] = best['ok'] or rec['ok']
        self.best[idx] = best
        with self.lock:
            row = self.rows[idx]
            row.update({'status': ('stopped' if self.stopped and not best['ok']
                                   else ('online' if best['ok'] else (best['status'] or 'failed'))),
                        'attempts': attempt, 'detail': best['detail'],
                        'meters': best['meters'], 'meters_total': len(best['meters']),
                        'meters_ok': sum(1 for m in best['meters'] if m.get('online')),
                        'firmware': best['firmware'], 'imei': best['imei'], 'iccid': best['iccid'],
                        'signal': best['signal'], 'uptime': best['uptime'],
                        'seconds': round((row.get('seconds') or 0) + (time.time() - started), 1),
                        'finished_at': now_iso(),
                        # what decides a retry: the modem came through whole, every meter on it answered.
                        # It is kept apart from the status the page shows, so a modem that answered with a
                        # meter missing is still taken again in the next phase.
                        'answered_all': bool(best['ok'])})
        self.clear_flight(idx)
        self.write_state()
        self.write_exports()
        return bool(best['ok'])

    def worker(self):
        while not self.stopped:
            try:
                idx, gwid = self.q.get_nowait()
            except queue.Empty:
                return
            try:
                self.one_attempt(idx, gwid, self.phase)
            except Exception as exc:  # one modem never stops the run
                with self.lock:
                    self.rows[idx].update({'status': 'failed', 'detail': 'error: %s' % exc,
                                           'finished_at': now_iso(), 'seconds': 0})
                self.clear_flight(idx)
                self.write_state()
            finally:
                with self.lock:
                    self.phase_done += 1
                self.q.task_done()

    def fail_all(self, msg):
        """The run could not start at all: the sheet still carries every modem that came in, each with the reason."""
        with self.lock:
            for r in self.rows:
                if r['status'] in ('pending', 'running'):
                    r.update({'status': 'failed', 'detail': msg, 'finished_at': now_iso()})
            self.finished = True
            self.error = msg
        self.write_state()
        self.write_exports()

    def _refill(self, items):
        """Fill the one queue again for the next pass, so the object itself stays the same."""
        with self.q.mutex:
            self.q.queue.clear()
        for it in items:
            self.q.put(it)

    def run_phase(self, items, attempt):
        """One pass over these modems, in this order, on the worker pool. Nothing is retried inside the pass."""
        self.phase = attempt
        self.phase_total = len(items)
        self.phase_done = 0
        self._refill(items)
        self.write_state()
        threads = [threading.Thread(target=self.worker, daemon=True) for _ in range(max(1, self.o.workers))]
        for t in threads:
            t.start()
        while any(t.is_alive() for t in threads):
            for t in threads:
                t.join(0.5)
            if self.o.control and os.path.exists(self.o.control):
                try:
                    with open(self.o.control, encoding='utf-8') as f:
                        if (json.load(f) or {}).get('stop'):
                            self.stopped = True
                except Exception:
                    pass
        self.write_state()

    def still_down(self):
        """The modems that did not come through whole, in the order they were given."""
        with self.lock:
            return sorted([(r['idx'], r['gwid']) for r in self.rows if not r.get('answered_all')])

    def run(self):
        """Phase one takes the whole list once, in order. Then only what failed is taken again, in the same
        order: one pass for attempt two over every one of them, and one last pass for attempt three over what
        is still down. A modem gets three attempts at most, spread across the phases, never inline."""
        self.write_state()
        self.write_exports()
        self.run_phase(list(self.order), 1)
        for attempt in range(2, self.phases + 1):
            if self.stopped:
                break
            left = self.still_down()
            if not left:
                break
            print('phase %d: %d modems still down, taken again in the order they came in' % (attempt, len(left)),
                  flush=True)
            self.run_phase(left, attempt)
        with self.lock:
            self.finished = True
        self.write_state()
        res, met = self.write_exports()
        return res, met


    # ---- the Retry button: a pass he starts himself over the problems of a finished run ----
    # Order: partial modems, then offline modems, then meters that timed out, then meters that returned an error.
    # Each target gets up to N attempts in its own step, and stops at the first answer. A meter that answers on any
    # attempt counts as answered. Nothing here runs unless the button was pressed; the first pass never calls it.
    GW_SKIP = ('unknown_gw', 'gateway_error')

    @classmethod
    def from_state(cls, opts):
        with open(opts.state, encoding='utf-8') as f:
            st = json.load(f)
        r = cls([x['gwid'] for x in st['rows']], opts)
        r.rows = st['rows']
        for row in r.rows:
            row.setdefault('meters', [])
            if 'answered_all' not in row:
                row['answered_all'] = bool(row['meters']) and all(m.get('online') for m in row['meters'])
            r.best[row['idx']] = {'firmware': row.get('firmware'), 'imei': row.get('imei'), 'iccid': row.get('iccid'),
                                  'signal': row.get('signal'), 'uptime': row.get('uptime'),
                                  'meters': [dict(m) for m in row['meters']], 'status': row['status'],
                                  'detail': row.get('detail') or '', 'ok': bool(row['answered_all'])}
        r.load_raw()
        r.finished = bool(st.get('finished'))
        r.identity_checked = bool(st.get('identity_checked'))
        r.started_at = st.get('started_at') or r.started_at
        r.phases = st.get('phases') or r.phases
        r.phase = st.get('phase') or r.phase
        r.started_ms = time.time() - float(st.get('elapsed') or 0)
        prev = st.get('retry') or {}
        r.retry_runs = int(prev.get('runs') or 0) + 1
        return r

    def _no_list(self, row):
        return str(row.get('detail') or '').startswith('answered, but the meter list did not come')

    def _offline(self, row):
        return row['status'] in ('failed', 'offline') and str(row.get('detail') or '').startswith('no reply to the info request')

    # Owner rule 2026-12-09: a meter that comes back with the gateway's own "Handshake request timeout" is parked as it
    # is, its reply kept, and a retry does not ask it again: that is a wiring problem, a retry will not fix it, and it
    # only comes back on a full fresh run. The fresh run is untouched and still reads it.
    PARKED = 'handshake request timeout'

    def _parked(self, m):
        return str(m.get('why') or '').strip().lower() == self.PARKED

    def _retryable_missing(self, row):
        """The meters of this modem a retry may still ask: not answered, read at least once, and not parked."""
        return [m for m in row.get('meters') or []
                if not m.get('online') and str(m.get('why') or '') != 'not read' and not self._parked(m)]

    def retry_targets(self, step):
        with self.lock:
            out = []
            for r in self.rows:
                if r['status'] in self.GW_SKIP or self._no_list(r):
                    continue
                mt, mo = r.get('meters_total') or 0, r.get('meters_ok') or 0
                if step == 'partial_modems':
                    if r['status'] == 'online' and mt > 0 and 0 < mo < mt and self._retryable_missing(r):
                        out.append(('modem', r['idx'], r['gwid'], None))
                elif step == 'offline_modems':
                    if self._offline(r):
                        out.append(('modem', r['idx'], r['gwid'], None))
                elif not self._offline(r):
                    for m in self._retryable_missing(r):
                        why = str(m.get('why') or '')
                        if (step == 'meters_timeout') == (why == 'timeout'):
                            out.append(('meter', r['idx'], r['gwid'], m['serial']))
            return out

    def retry_meter(self, idx, gwid, serial, n):
        """One meter on its own, up to n attempts, stopping at the first answer. The last raw reply is kept."""
        for k in range(n):
            if self.stopped:
                return
            with self.lock:
                row = self.rows[idx]
                m = next((x for x in row['meters'] if x['serial'] == serial), None)
                if m is None or m.get('online'):
                    return
                model = m.get('model')
            self.set_flight(idx, gwid, (m.get('attempts') or 0) + 1, 'meter %s alone' % serial)
            raw, _ = self.broker.request(gwid, 'cmd', br.meter_read_payload(gwid, serial, model),
                                         min(br.METER_TIMEOUTS[-1], self.o.meter_timeout))
            cls = br.classify_meter(raw, serial)
            self.note_raw(gwid, m, (m.get('attempts') or 0) + 1, raw, cls)
            with self.lock:
                m['attempts'] = (m.get('attempts') or 0) + 1
                m.update({'online': bool(cls['online']), 'why': cls['fault'] or '', 'md': cls.get('md'), 'seen_md': cls.get('seen_md')})
                row['meters_ok'] = sum(1 for x in row['meters'] if x.get('online'))
                row['answered_all'] = all(x.get('online') for x in row['meters'])
                if row['answered_all']:
                    row['detail'] = 'ok'
                row['finished_at'] = now_iso()
            self.clear_flight(idx)
            self.write_state()
            if cls['online']:
                return
            if self._parked(m):
                # parked with its own reply: the remaining attempts are not spent on a wiring problem
                return

    def retry_modem(self, idx, gwid, n):
        """One modem, up to n whole attempts, stopping once it comes through whole."""
        for k in range(n):
            if self.stopped:
                return
            with self.lock:
                nxt = int(self.rows[idx].get('attempts') or 0) + 1
            if self.one_attempt(idx, gwid, nxt):
                return

    def retry_worker(self, n):
        while not self.stopped:
            try:
                kind, idx, gwid, serial = self.q.get_nowait()
            except queue.Empty:
                return
            try:
                if kind == 'modem':
                    self.retry_modem(idx, gwid, n)
                else:
                    self.retry_meter(idx, gwid, serial, n)
            except Exception as exc:
                self.clear_flight(idx)
                print('retry error %s: %s' % (gwid, exc), flush=True)
            finally:
                with self.lock:
                    self.phase_done += 1
                    if self.retry_info:
                        self.retry_info['step_done'] = self.phase_done
                self.q.task_done()

    def run_retry(self, n):
        n = max(1, int(n))
        with self.lock:
            self.finished = False
            self.stopped = False
        steps = ['partial_modems', 'offline_modems', 'meters_timeout', 'meters_error']
        self.retry = True
        self.retry_info = {'active': True, 'runs': getattr(self, 'retry_runs', 1), 'attempts': n, 'step': '',
                           'step_index': 0, 'steps': len(steps), 'step_total': 0, 'step_done': 0, 'counts': {}}
        self.write_state()
        for si, step in enumerate(steps):
            if self.stopped:
                break
            items = self.retry_targets(step)   # taken fresh at the start of each step, from what the run holds now
            self.retry_info.update({'step': step, 'step_index': si + 1, 'step_total': len(items), 'step_done': 0})
            self.retry_info['counts'][step] = len(items)
            self.phase_total, self.phase_done = len(items), 0
            print('retry %s: %d targets, up to %d attempts each' % (step, len(items), n), flush=True)
            self.write_state()
            if not items:
                continue
            self._refill(items)
            threads = [threading.Thread(target=self.retry_worker, args=(n,), daemon=True)
                       for _ in range(max(1, self.o.workers))]
            for t in threads:
                t.start()
            while any(t.is_alive() for t in threads):
                for t in threads:
                    t.join(0.5)
                if self.o.control and os.path.exists(self.o.control):
                    try:
                        with open(self.o.control, encoding='utf-8') as f:
                            if (json.load(f) or {}).get('stop'):
                                self.stopped = True
                    except Exception:
                        pass
            self.write_exports()
        self.retry_info['active'] = False
        self.retry_info['step'] = 'done' if not self.stopped else 'stopped'
        self.retry = False
        with self.lock:
            self.finished = True
        self.write_state()
        return self.write_exports()


def close_stopped(args):
    """A pass that was killed (the app restarted under it, or it was stopped hard) leaves the run marked unfinished,
    and the Retry button refuses to start on an unfinished run. This closes it out from what its own state file already
    holds: nothing is read from any modem, no meter answer is touched, and the sheets are written again from the state.
    Only a killed retry pass is closed. A killed first pass is left as it is, because the modems it never read are not
    a retry target."""
    with open(args.state, encoding='utf-8') as f:
        st = json.load(f)
    if st.get('finished') is True or not st.get('retry'):
        print('close: nothing to close (finished=%s, retry=%s)' % (st.get('finished'), bool(st.get('retry'))), flush=True)
        return 0
    r = Runner.from_state(args)
    # the state file is the authority for what the run was: keep its own run id and worker count in the written state
    r.o.run_id = st.get('run_id') or getattr(r.o, 'run_id', '') or ''
    r.o.workers = st.get('workers') or getattr(r.o, 'workers', None) or 10
    info = dict(st.get('retry') or {})
    info.update({'active': False, 'step': 'stopped'})
    r.retry_info = info
    r.stopped = True
    r.finished = True
    r.write_state()
    r.write_exports()
    meters = [m for row in r.rows for m in (row.get('meters') or [])]
    print('close: the retry pass is closed as stopped: %d modems, %d meters answered, %d not answered'
          % (len(r.rows), sum(1 for m in meters if m.get('online')), sum(1 for m in meters if not m.get('online'))), flush=True)
    return 0


def reclassify(args):
    """One-time: apply the meter identity rule to a finished run that was read before the rule existed. A meter whose
    stored reading names another meter (MTR_ID) stops counting as answered; nothing is read from any modem."""
    r = Runner.from_state(args)
    changed = []
    for row in r.rows:
        hit = False
        for m in row.get('meters') or []:
            md = m.get('md') or {}
            if m.get('online') and md.get('MTR_ID') not in (None, '') and not br.same_meter(md.get('MTR_ID'), m.get('serial')):
                m.update({'online': False, 'why': 'reply is for meter %s, not %s' % (str(md.get('MTR_ID')).strip(), str(m.get('serial')).strip()),
                          'seen_md': md, 'md': None})
                changed.append((row['gwid'], m['serial'], str(md.get('MTR_ID')).strip()))
                hit = True
        if hit:
            row['meters_ok'] = sum(1 for x in row['meters'] if x.get('online'))
            row['answered_all'] = False
            row['detail'] = 'meters did not answer in attempt %s' % (row.get('attempts') or '')
            r.best[row['idx']]['meters'] = [dict(x) for x in row['meters']]
            r.best[row['idx']]['ok'] = False
    r.identity_checked = True
    if args.finish:     # the run had finished; this pass only re-wrote its state
        r.finished = True
    r.write_state()
    r.write_exports()
    print('reclassify: %d meters no longer count as answered: %s' % (len(changed), json.dumps(changed)), flush=True)
    return 0


def run_probe(args):
    """One modem, read once, every raw reply kept whole. Same three read calls as the survey and nothing else; it writes
    only probe-<id>.json and never the run's state or sheets. Late or unmatched replies of that modem are kept too."""
    gwid = args.probe.strip()
    out = {'modem': gwid, 'started_at': now_iso(), 'steps': [], 'tap': [], 'done': False}
    path = os.path.join(args.out_dir, 'probe-%s.json' % gwid)

    def save():
        os.makedirs(args.out_dir, exist_ok=True)
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(out, f, ensure_ascii=False, indent=1)
    broker = br.Broker(args.host, args.port, args.prefix, os.environ.get('MQTT_USER') or '', os.environ.get('MQTT_PASS') or '')
    try:
        rc = broker.connect(args.connect_timeout)
    except Exception as exc:
        out['error'] = 'the broker would not connect: %s' % exc
        out['done'] = True
        save()
        return 3
    if rc != 0:
        out['error'] = 'the broker refused the connection (rc=%s)' % rc
        out['done'] = True
        save()
        return 3
    broker.tap, broker.tap_gwid = out['tap'], gwid
    try:
        def step(name, leaf, payload, timeout):
            t0 = time.time()
            raw, _ = broker.request(gwid, leaf, payload, timeout)
            out['steps'].append({'step': name, 'sent': payload, 'reply': raw, 'seconds': round(time.time() - t0, 1)})
            save()
            return raw
        raw = step('info', 'cmd', br.info_payload(gwid), 20)
        meters = []
        raw2 = step('meter list', 'config', br.meter_list_payload(gwid), 20)
        try:
            meters = [m for m in ((json.loads(raw2).get('config') or {}).get('meters') or []) if m.get('serial') not in (None, 0)]
        except Exception:
            meters = []
        for m in meters:
            step('meter %s' % m.get('serial'), 'cmd', br.meter_read_payload(gwid, m.get('serial'), m.get('model')), 60)
        time.sleep(10)          # a late reply of this modem still lands in the tap
    finally:
        broker.close()
        out['finished_at'] = now_iso()
        out['done'] = True
        save()
    print('probe %s: %d steps, %d replies seen' % (gwid, len(out['steps']), len(out['tap'])), flush=True)
    return 0


def ar_status(s):
    return {'online': 'OK', 'no_meters': 'Online, no meters', 'failed': 'Failed', 'offline': 'No reply',
            'gateway_error': 'Bad reply', 'unknown_gw': 'Unknown modem', 'pending': 'Waiting',
            'running': 'Running', 'stopped': 'Stopped'}.get(s, s)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--ids', default='', help='the exact ids, comma separated, in the order to read them')
    ap.add_argument('--numbers', default='', help='single numbers and ranges, e.g. 1,2,5-9')
    ap.add_argument('--suffix', default='4GR4')
    ap.add_argument('--workers', type=int, default=10)
    ap.add_argument('--attempts', type=int, default=3,
                    help='whole attempts per modem at most: one pass over the whole list, then the failed ones again')
    ap.add_argument('--timeout', type=float, default=30.0, help='the most one reply wait for info and the meter list may be; the per-attempt steps are 8, 12 then 30 seconds')
    ap.add_argument('--meter-timeout', type=float, default=60.0, help='the most one meter read may wait; the per-attempt steps are 40, 50 then 60 seconds')
    ap.add_argument('--retry', action='store_true',
                    help='the Retry button: work over the problems of the finished run in --state; --attempts is the number per target')
    ap.add_argument('--reclassify', action='store_true', help='apply the meter identity rule to the finished run in --state, reading nothing')
    ap.add_argument('--finish', action='store_true', help='with --reclassify: mark the run finished again (it was finished when the pass began)')
    ap.add_argument('--close', action='store_true', help='close out a retry pass that was killed: mark the run finished from its own state, read nothing')
    ap.add_argument('--probe', default='', help='read ONE modem and its meters once and write every raw reply to probe-<id>.json; touches no run data')
    ap.add_argument('--state', required=True)
    ap.add_argument('--out-dir', default='')
    ap.add_argument('--control', default='')
    ap.add_argument('--run-id', default='')
    ap.add_argument('--host', default=os.environ.get('MQTT_HOST') or 'mqtt.xlabstechnology.com')
    ap.add_argument('--port', type=int, default=int(os.environ.get('MQTT_PORT') or 1883))
    ap.add_argument('--prefix', default=os.environ.get('MQTT_PREFIX') or 'xlabs/gw')
    ap.add_argument('--connect-timeout', type=float, default=25.0)
    args = ap.parse_args(argv)
    args.out_dir = args.out_dir or os.path.dirname(os.path.abspath(args.state))
    args.run_id = args.run_id or datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')

    if args.probe:
        return run_probe(args)
    if args.reclassify:
        return reclassify(args)
    if args.close:
        return close_stopped(args)

    if args.retry:
        runner = Runner.from_state(args)
        install_stop_handler(runner)
        user = os.environ.get('MQTT_USER') or ''
        password = os.environ.get('MQTT_PASS') or ''
        broker = br.Broker(args.host, args.port, args.prefix, user, password)
        try:
            rc = broker.connect(args.connect_timeout)
        except Exception as exc:
            print('connect failed: %s' % exc, flush=True)
            return 3
        if rc != 0:
            print('connack %s' % rc, flush=True)
            return 3
        runner.broker = broker
        print('retry connected: %d modems, %d workers, %d attempts per target' % (len(runner.rows), args.workers, args.attempts), flush=True)
        try:
            runner.run_retry(args.attempts)
        finally:
            broker.close()
        return 0

    ids = [g.strip() for g in args.ids.split(',') if g.strip()]
    if not ids and args.numbers:
        ids = build_ids(parse_numbers(args.numbers), args.suffix)
    runner = Runner(ids, args)
    install_stop_handler(runner)
    if not ids:
        runner.error = 'no modems in the request'
        runner.finished = True
        runner.write_state()
        runner.write_exports()
        print('no ids', flush=True)
        return 2

    user = os.environ.get('MQTT_USER') or ''
    password = os.environ.get('MQTT_PASS') or ''
    broker = br.Broker(args.host, args.port, args.prefix, user, password)
    try:
        rc = broker.connect(args.connect_timeout)
    except Exception as exc:
        runner.fail_all('the broker would not connect: %s' % exc)
        print('connect failed: %s' % exc, flush=True)
        return 3
    if rc != 0:
        runner.fail_all('the broker refused the connection (rc=%s): check MQTT_USER and MQTT_PASS' % rc)
        print('connack %s' % rc, flush=True)
        return 3
    runner.broker = broker
    print('connected: %s:%s, %d modems, %d workers, %d attempts'
          % (args.host, args.port, len(ids), args.workers, args.attempts), flush=True)
    try:
        runner.run()
    finally:
        broker.close()
    snap = runner.snapshot()
    print('done: %d/%d, ok=%d failed=%d in %.1fs'
          % (snap['done'], snap['total'], snap['ok'], snap['failed'], snap['elapsed']), flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
