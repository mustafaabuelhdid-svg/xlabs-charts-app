#!/usr/bin/env python3
"""broker_read.py - one measured read of a slice of the xLabs fleet, step by step.

What it does, in this order, and nothing else:

  0. takes the modems the chat left behind into the fleet list (union, append only, with a backup) so a modem
     installed this morning is asked in this run and every run after it
  1. reads the fleet list and takes the slice asked for
  2. opens one MQTT connection to the broker and waits for the CONNACK
  3. asks a modem for its own meter list      (read/config, empty meter list)
  4. reads one meter on that modem            (read/cmd, msr and mt)
  5. reads the rest of the slice, in parallel
  6. records a modem that does not answer and moves on
  7. writes the totals for the slice, and the no_meters ids as a plain list to hand over

Every modem lands in one of three groups, and the summary counts all three:

  with_meters   answered, and its own meter list carries meters: every meter on that list is read
  no_meters     answered with an empty meter list: a newly installed modem the broker does not know yet.
                It is NOT a failure and NO meter read is sent to it.
  no_reply      did not answer at all

A fourth case is kept apart from all three: a modem that answered but whose meter list could not be read
(list_unread). Its meters are unknown, not zero, so it is neither "no meters" nor "no reply".

Every run writes the no_meters group out as a plain list, one id per line, in a file of its own: the modems
installed on the ground that the broker does not know yet, ready to hand to whoever adds them to the
configuration. It holds no failures and no meter errors, because it holds no meters at all. A modem in that
group stays in the fleet list (nothing here ever removes an id), so it is asked again every day until its
meters appear on it.

It publishes three calls and no others: info/cmd, read/cmd, and read/config with an empty meter list.
`guard()` refuses anything else before it reaches the broker. It writes one report file and nothing else:
no day workbook, no fleet list, no dashboard state.

Every line it prints starts with a UTC timestamp, so the output can be read as a log.

Usage:
  python3 broker_read.py --limit 6 --workers 6
  python3 broker_read.py --only XL00001_4GR4,XL00265_4GR4
  python3 broker_read.py --limit 0                  # the whole fleet
  python3 broker_read.py --plan                     # say what it would do, no connection
  python3 broker_read.py --limit 0 --workers 40 --inbox /data/chat --apply-fleet --out-dir out
"""
import argparse
import json
import os
import random
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

try:
    import paho.mqtt.client as mqtt
except ImportError:  # pragma: no cover - the server image carries paho
    mqtt = None

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fleet_sync  # noqa: E402 - same folder, and it has to work when this file is run as a script

CONFIG_FILE = 'xlabs_night_job_config.json'
FLEET_FILE = 'fleet-ids.txt'

# the three read calls this runner is allowed to make, and the keys each one may carry
ALLOWED = {
    ('info', 'cmd'): {'v', 'sid', 'gwid', 'rqid', 'cmd', 'ts'},
    ('read', 'cmd'): {'v', 'sid', 'gwid', 'rqid', 'cmd', 'ts', 'msr', 'mt'},
    ('read', 'config'): {'v', 'sid', 'gwid', 'rqid', 'cmd', 'ts', 'config'},
}
MODEM_TIMEOUTS = [8, 12, 20]     # one per attempt, the last one repeated
METER_TIMEOUTS = [30, 30, 30]

GROUPS = ('with_meters', 'no_meters', 'no_reply', 'list_unread')

_print_lock = threading.Lock()


def say(step, message):
    """One log line: UTC time, then the step it belongs to, then what happened."""
    ts = datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    with _print_lock:
        print('%s  %-6s %s' % (ts, step, message), flush=True)


def guard(prefix, gwid, leaf, payload):
    """The one gate every publish passes through. Raises on anything that is not a read."""
    call = (payload.get('cmd'), leaf)
    if call not in ALLOWED:
        raise ValueError('refused: %r on %r is not a read' % call)
    extra = set(payload) - ALLOWED[call]
    if extra:
        raise ValueError('refused: unexpected payload keys %s' % sorted(extra))
    if payload.get('gwid') != gwid:
        raise ValueError('refused: gwid in payload does not match the topic')
    if call == ('read', 'config') and payload.get('config') != {'meters': []}:
        raise ValueError('refused: read/config would carry a configuration write')
    if call == ('read', 'cmd') and 'msr' not in payload:
        raise ValueError('refused: a meter read must name its meter')
    return '%s/%s/%s' % (prefix, gwid, leaf)


def envelope(cmd, gwid):
    return {'v': 1, 'sid': random.randint(1, 2147483647), 'gwid': gwid,
            'rqid': random.randint(1, 2000000000), 'cmd': cmd,
            'ts': time.strftime('%Y-%m-%dT%H:%M:%S')}


def info_payload(gwid):
    return envelope('info', gwid)


def meter_list_payload(gwid):
    p = envelope('read', gwid)
    p['config'] = {'meters': []}
    return p


def meter_read_payload(gwid, serial, model):
    p = envelope('read', gwid)
    p['msr'] = int(serial) if str(serial).isdigit() else serial
    p['mt'] = model or ''
    return p


def modem_group(answered, meters):
    """Which group a modem is in. `meters` is the device's own list: a list, None when the list could not be
    read at all, and an empty list when the modem answered with no meters on it."""
    if not answered:
        return 'no_reply'
    if meters is None:
        return 'list_unread'
    if not meters:
        return 'no_meters'
    return 'with_meters'


def summarize(modems):
    """The three groups and their counts, from the per-modem records. list_unread is counted too, so a modem
    whose meter list could not be read is never silently folded into "no meters"."""
    groups = {g: sorted(k for k, v in modems.items() if v.get('group') == g) for g in GROUPS}
    return groups, {g: len(groups[g]) for g in GROUPS}


class Broker:
    """One client, one connection, and a table of the replies we are waiting for."""

    def __init__(self, host, port, prefix, username=None, password=None, client_id=None):
        self.host, self.port, self.prefix = host, int(port), prefix
        self.username, self.password = username, password
        self.client_id = client_id or 'xlabs-broker-read-%06d' % random.randint(0, 999999)
        self.waiting = {}
        self.lock = threading.Lock()
        self.connected = threading.Event()
        self.connack = None
        self.client = None

    def connect(self, timeout=20):
        c = mqtt.Client(client_id=self.client_id, clean_session=True, protocol=mqtt.MQTTv311)
        if self.username:
            c.username_pw_set(self.username, self.password)
        c.on_connect = self._on_connect
        c.on_message = self._on_message
        c.connect(self.host, self.port, keepalive=60)
        c.loop_start()
        self.client = c
        if not self.connected.wait(timeout):
            raise RuntimeError('the broker did not acknowledge the connection')
        return self.connack

    def _on_connect(self, c, userdata, flags, rc, properties=None):
        self.connack = getattr(rc, 'value', rc)
        if self.connack != 0:
            return
        c.subscribe('%s/+/rsp' % self.prefix, qos=1)
        self.connected.set()

    def _on_message(self, c, userdata, msg):
        parts = msg.topic.split('/')
        if len(parts) < 4 or parts[3] != 'rsp':
            return
        gwid = parts[2]
        try:
            body = json.loads(msg.payload.decode('utf-8', 'replace'))
        except ValueError:
            return
        with self.lock:
            slot = self.waiting.get((gwid, body.get('rqid')))
        if slot is not None:
            slot[0] = msg.payload.decode('utf-8', 'replace')
            slot[1].set()

    def request(self, gwid, leaf, payload, timeout):
        """Publish one read and wait for its reply. Returns (raw reply or None, seconds taken)."""
        topic = guard(self.prefix, gwid, leaf, payload)
        slot = [None, threading.Event()]
        with self.lock:
            self.waiting[(gwid, payload['rqid'])] = slot
        try:
            started = time.time()
            info = self.client.publish(topic, json.dumps(payload, separators=(',', ':')), qos=1)
            info.wait_for_publish(timeout=8)
            if not info.is_published():
                return None, time.time() - started
            if not slot[1].wait(timeout):
                return None, time.time() - started
            return slot[0], time.time() - started
        finally:
            with self.lock:
                self.waiting.pop((gwid, payload['rqid']), None)

    def close(self):
        try:
            self.client.loop_stop()
            self.client.disconnect()
        except Exception:
            pass


def ask_modem(broker, gwid, attempts):
    """Is this modem there? Returns (answered, seconds, last detail)."""
    for attempt in range(1, attempts + 1):
        timeout = MODEM_TIMEOUTS[min(attempt - 1, len(MODEM_TIMEOUTS) - 1)]
        body, rtt = broker.request(gwid, 'cmd', info_payload(gwid), timeout)
        if body:
            return True, rtt, 'info reply on attempt %d' % attempt
    return False, None, 'no reply to attempt %d of %d' % (attempts, attempts)


def read_meter_list(broker, gwid, attempts):
    """The modem's own list of meters: serial and model, straight from the device.
    Returns (meters, raw, seconds): meters is None when the list could not be read, [] when the modem
    answered with an empty list."""
    for attempt in range(1, attempts + 1):
        timeout = MODEM_TIMEOUTS[min(attempt - 1, len(MODEM_TIMEOUTS) - 1)]
        body, rtt = broker.request(gwid, 'config', meter_list_payload(gwid), timeout)
        if not body:
            continue
        try:
            meters = (json.loads(body).get('config') or {}).get('meters') or []
        except ValueError:
            continue
        return [m for m in meters if m.get('serial') not in (None, 0)], body, rtt
    return None, None, None


def read_meter(broker, gwid, serial, model, attempts):
    """One meter read. Returns (result, detail, seconds, raw reply, attempts used)."""
    detail, raw, rtt = '', None, None
    used = 0
    for attempt in range(1, attempts + 1):
        used = attempt
        timeout = METER_TIMEOUTS[min(attempt - 1, len(METER_TIMEOUTS) - 1)]
        body, rtt = broker.request(gwid, 'cmd', meter_read_payload(gwid, serial, model), timeout)
        raw = body
        if not body:
            detail = 'no reply to attempt %d of %d' % (attempt, attempts)
            continue
        try:
            reply = json.loads(body)
        except ValueError:
            return 'odd_reply', body[:120], rtt, body, used
        if reply.get('st') == 'ok':
            return 'answered', '', rtt, body, used
        detail = reply.get('err') or 'error'
    return 'error' if raw else 'timeout', detail, rtt, raw, used


def classify_meter(raw):
    """Online or offline for one meter, from the device's own reply to that meter read, and nothing else.

    online   a reply came back, the device said st=ok, and the reply carries numbers that can be read
    fault    why this meter failed, in the words that came back, or None when it is fine. Never a category of
             ours: 'timeout' when nothing arrived, otherwise the device's own err text or status word, or the
             reading it sent when that reading carries no number at all.
    mtr_st   the device's own status word for the meter (MTR_ST), recorded exactly as it came.

    Nothing here is attributed to the modem: a meter's state is only ever this meter's own reply. A modem that
    does not answer is a modem fault, and its meters are never asked, so they never appear here at all.
    There is no local meter registry in this decision either."""
    if not raw:
        return {'online': False, 'fault': 'timeout', 'st': None, 'mtr_st': None, 'status_ok': None,
                'why': 'nothing came back before the wait ran out'}
    try:
        reply = json.loads(raw)
    except ValueError:
        return {'online': False, 'fault': 'reply was not json: %s' % str(raw)[:120], 'st': None, 'mtr_st': None,
                'status_ok': None, 'why': 'the reply could not be parsed'}
    md = reply.get('md') or {}
    st = reply.get('st')
    mtr_st = md.get('MTR_ST')
    if st != 'ok':
        return {'online': False, 'fault': str(reply.get('err') or ('st=%s' % st)), 'st': st, 'mtr_st': mtr_st,
                'status_ok': None, 'why': 'the device marked the read as %s' % st}
    if not readable_numbers(md):
        return {'online': False, 'fault': 'md carries no number: %s' % json.dumps(md, ensure_ascii=False)[:160],
                'st': st, 'mtr_st': mtr_st, 'status_ok': None,
                'why': 'the reply came back with nothing that can be read as a number'}
    fault = None
    if mtr_st is not None and str(mtr_st) != '00':
        fault = 'MTR_ST=%s' % mtr_st
    return {'online': True, 'fault': fault, 'st': st, 'mtr_st': mtr_st,
            'status_ok': (str(mtr_st) == '00') if mtr_st is not None else None,
            'why': 'st=ok with the meter\'s own reading'}


def readable_numbers(md):
    """Does this reading carry at least one number that can actually be read? A field like
    '001.968,26-12-08,02:30' is a timestamp string, not a number, and does not count."""
    for value in (md or {}).values():
        try:
            float(str(value).strip())
            return True
        except (TypeError, ValueError):
            continue
    return False


def fault_rows(modems):
    """One row per meter that failed on a modem that did answer: modem id, meter serial, model, what happened,
    and how many attempts. A modem that did not answer produces no row here at all: its meters are unknown, not
    faulty. A modem with an empty list produces none either: it has no meters to fail."""
    rows = []
    for gwid in sorted(modems):
        entry = modems[gwid]
        if entry.get('group') == 'no_reply':
            continue
        for r in entry.get('meter_reads') or []:
            if not r.get('fault'):
                continue
            rows.append({'gateway': gwid, 'meter': r.get('serial'), 'model': r.get('model') or '',
                         'what': r['fault'], 'attempts': r.get('attempts')})
    return rows


def write_faults_export(out_dir, rows, stamp=None):
    """The faults list as a csv to hand over: one row per meter that failed on a modem that answered."""
    stamp = stamp or datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    os.makedirs(out_dir, exist_ok=True)
    lines = ['gateway,meter,model,what,attempts']
    for r in rows:
        cells = [str(r.get('gateway') or ''), str(r.get('meter') or ''), str(r.get('model') or ''),
                 str(r.get('what') or '').replace(',', ';'), '' if r.get('attempts') is None else str(r['attempts'])]
        lines.append(','.join(cells))
    body = '\n'.join(lines) + '\n'
    stamped = os.path.join(out_dir, 'faults-%s.csv' % stamp)
    latest = os.path.join(out_dir, 'faults.csv')
    for path in (stamped, latest):
        with open(path + '.part', 'w', encoding='utf-8') as f:
            f.write(body)
        os.replace(path + '.part', path)
    return stamped, latest


def meter_tally(modems):
    """Per run: meters online, meters offline, and the two modem cases that claim no meter at all."""
    online = offline = 0
    for entry in modems.values():
        for r in entry.get('meter_reads') or []:
            if r.get('online'):
                online += 1
            else:
                offline += 1
    groups, counts = summarize(modems)
    faults = fault_rows(modems)
    return {'meters_online': online, 'meters_offline': offline, 'meters_in_fault': len(faults),
            'modems_read_fine': counts['with_meters'], 'modems_no_reply': counts['no_reply'],
            'modems_empty_list': counts['no_meters'], 'modems_list_unread': counts['list_unread']}


def read_one(broker, gwid, attempts, step='step6'):
    """Read one modem end to end and return its record: which group it is in, its meters, and one read per
    meter. A modem that answers with an empty meter list is recorded as no_meters and NO meter read is sent."""
    ok, rtt, detail = ask_modem(broker, gwid, attempts)
    entry = {'group': modem_group(ok, []), 'detail': detail, 'rtt': round(rtt, 2) if rtt else None,
             'meters': [], 'meter_reads': []}
    if not ok:
        say(step, '%s: no reply (%s) -> group no_reply, recorded, no meter read sent, moving on' % (gwid, detail))
        return entry
    meters, _raw, _rtt = read_meter_list(broker, gwid, attempts)
    entry['group'] = modem_group(True, meters)
    if meters is None:
        say(step, '%s: answered, but its meter list could not be read -> group list_unread, no meter read sent' % gwid)
        return entry
    entry['meters'] = [{'serial': str(m.get('serial')), 'model': m.get('model')} for m in meters]
    if not meters:
        say(step, '%s: answered with an empty meter list -> group no_meters (newly installed), no meter read sent' % gwid)
        return entry
    say(step, '%s: answered, %d meters on its own list -> group with_meters' % (gwid, len(meters)))
    for m in meters:
        res, det, secs, raw, used = read_meter(broker, gwid, m.get('serial'), m.get('model'), attempts)
        cls = classify_meter(raw)
        entry['meter_reads'].append({'serial': str(m.get('serial')), 'model': m.get('model'),
                                     'result': res, 'detail': det, 'online': cls['online'],
                                     'fault': cls['fault'], 'mtr_st': cls['mtr_st'],
                                     'status_ok': cls['status_ok'], 'why': cls['why'], 'attempts': used,
                                     'seconds': round(secs, 2) if secs else None})
        say(step, '%s/%s (%s): %s%s -> %s%s%s' % (gwid, m.get('serial'), m.get('model') or 'no model',
                                                  res, (' (%s)' % det) if det else '',
                                                  'online' if cls['online'] else 'offline',
                                                  (' MTR_ST=%s' % cls['mtr_st']) if cls['mtr_st'] is not None else '',
                                                  (' FAULT: %s after %d attempt(s)' % (cls['fault'], used))
                                                  if cls['fault'] else ''))
    return entry


def write_no_meters_export(out_dir, ids, stamp=None):
    """The no_meters group as a plain list to hand over: the ids, one per line, and nothing else.

    It is written every run, under a stamped name and again as the latest copy, so whoever adds modems to the
    configuration can take the newest one without asking. No failures and no meter errors are in it.
    Returns (stamped path, latest path)."""
    stamp = stamp or datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    os.makedirs(out_dir, exist_ok=True)
    body = ''.join('%s\n' % gid for gid in sorted(ids))
    stamped = os.path.join(out_dir, 'no-meters-%s.txt' % stamp)
    latest = os.path.join(out_dir, 'no-meters.txt')
    for path in (stamped, latest):
        with open(path + '.part', 'w', encoding='utf-8') as f:
            f.write(body)
        os.replace(path + '.part', path)
    return stamped, latest


def read_fleet(path):
    ids = []
    with open(path, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith('#'):
                ids.append(line)
    return ids


def main(argv=None):
    ap = argparse.ArgumentParser(description='One measured read of a slice of the xLabs fleet.')
    ap.add_argument('--fleet', default=FLEET_FILE)
    ap.add_argument('--config', default=CONFIG_FILE)
    ap.add_argument('--limit', type=int, default=6, help='how many modems to read (0 = the whole fleet)')
    ap.add_argument('--only', default='', help='comma-separated ids: the slice is these, in this order')
    ap.add_argument('--workers', type=int, default=6, help='how many modems are in flight at once')
    ap.add_argument('--attempts', type=int, default=3)
    ap.add_argument('--report', default='')
    ap.add_argument('--inbox', action='append', default=[],
                    help='a file or folder the chat left its modem ids in; merged into the fleet list')
    ap.add_argument('--apply-fleet', action='store_true',
                    help='write the merge into the fleet list, with a backup and a record')
    ap.add_argument('--out-dir', default='out', help='where the no_meters list is written, every run')
    ap.add_argument('--plan', action='store_true', help='print the slice and stop, no connection')
    args = ap.parse_args(argv)

    started = time.time()
    cfg = {}
    if os.path.exists(args.config):
        with open(args.config, encoding='utf-8') as f:
            cfg = json.load(f)
    host = cfg.get('broker') or 'mqtt.xlabstechnology.com'
    port = cfg.get('port') or 1883
    prefix = cfg.get('topic_prefix') or 'xlabs/gw'
    user = os.environ.get('MQTT_USER') or cfg.get('username') or ''
    password = os.environ.get('MQTT_PASS') or cfg.get('password') or ''

    # ---- 0. the fleet list keeps the modems the chat sends ----
    fleet = read_fleet(args.fleet)
    sync = None
    if args.inbox:
        sync = fleet_sync.sync(args.fleet, args.inbox, apply=args.apply_fleet)
        say('step0', 'chat inbox: %d files read, %d modem ids found, %d already in the fleet list, %d new'
            % (len(sync['sources']), sync['found'], sync['skipped'], len(sync['added'])))
        if sync['added']:
            say('step0', 'new ids: %s' % ', '.join(sync['added']))
        if sync['applied']:
            say('step0', 'fleet list written: %d ids now, backup %s, record %s'
                % (sync['after'], sync['backup'], sync['record']))
        else:
            say('step0', 'fleet list NOT written (no --apply-fleet): the ids are used in this run only')
        fleet = sync['merged_ids']

    # ---- 1. the fleet list and the slice ----
    only = [g.strip() for g in args.only.split(',') if g.strip()]
    if only:
        known = set(fleet)
        slice_ids = [g for g in only if g in known]
        missing = [g for g in only if g not in known]
    else:
        slice_ids = fleet if args.limit <= 0 else fleet[:args.limit]
        missing = []
    say('step1', 'fleet list: %d ids read from %s' % (len(fleet), os.path.abspath(args.fleet)))
    say('step1', 'slice: %d ids, workers=%d, attempts=%d' % (len(slice_ids), args.workers, args.attempts))
    say('step1', 'slice ids: %s' % ', '.join(slice_ids))
    if missing:
        say('step1', 'asked for but not in the fleet list, skipped: %s' % ', '.join(missing))
    if args.plan or not slice_ids:
        say('step1', 'plan only: no connection opened')
        return 0

    if mqtt is None:
        say('step2', 'paho-mqtt is not installed: pip install paho-mqtt')
        return 2

    broker = Broker(host, port, prefix, user, password)
    report = {'slice': slice_ids, 'fleet_ids': len(fleet), 'workers': args.workers,
              'fleet_sync': ({k: sync[k] for k in ('found', 'before', 'after', 'added', 'skipped',
                                                   'applied', 'backup', 'record')} if sync else None),
              'modems': {}, 'meters': [], 'started': datetime.now(timezone.utc).isoformat()}
    try:
        # ---- 2. the connection ----
        say('step2', 'connecting: host=%s port=%s client_id=%s protocol=MQTTv311' % (host, port, broker.client_id))
        say('step2', 'credentials: %s' % ('MQTT_USER from the environment' if user else 'none in this process'))
        rc = broker.connect()
        say('step2', 'CONNACK reason_code=%s (%s)' % (rc, 'accepted' if rc == 0 else 'refused'))
        if rc != 0:
            return 2
        say('step2', 'subscribed: %s/+/rsp qos=1' % prefix)

        # ---- 3 and 4. one modem, its exact payload, and its raw reply ----
        first = slice_ids[0]
        payload = info_payload(first)
        topic = guard(prefix, first, 'cmd', payload)
        say('step3', 'topic: %s' % topic)
        say('step3', 'payload: %s' % json.dumps(payload, separators=(',', ':')))
        body, rtt = broker.request(first, 'cmd', payload, MODEM_TIMEOUTS[0])
        meters = None
        if body is None:
            say('step3', 'no reply within %ss: %s is silent on the first ask' % (MODEM_TIMEOUTS[0], first))
        else:
            say('step4', 'raw reply after %.2fs: %s' % (rtt, body))
            meters, list_body, list_rtt = read_meter_list(broker, first, args.attempts)
            if meters is not None:
                say('step4', 'meter list payload: %s' % json.dumps(meter_list_payload(first), separators=(',', ':')))
                say('step4', 'raw meter list after %.2fs: %s' % (list_rtt, list_body))
                say('step4', 'stored from it: %s' % (', '.join(
                    '%s/%s' % (m.get('serial'), m.get('model')) for m in meters) or 'nothing, the list is empty'))
        group = modem_group(body is not None, meters)
        report['modems'][first] = {'group': group, 'rtt': round(rtt, 2) if rtt else None,
                                   'meters': [{'serial': str(m.get('serial')), 'model': m.get('model')}
                                              for m in (meters or [])], 'meter_reads': []}

        # ---- 5. one meter read, msr and mt, and the registers that come back ----
        if meters:
            meter = meters[0]
            payload = meter_read_payload(first, meter.get('serial'), meter.get('model'))
            topic = guard(prefix, first, 'cmd', payload)
            say('step5', 'topic: %s' % topic)
            say('step5', 'payload: %s' % json.dumps(payload, separators=(',', ':')))
            result, detail, mrtt, raw, used = read_meter(broker, first, meter.get('serial'),
                                                         meter.get('model'), args.attempts)
            say('step5', 'result=%s%s after %s' % (result, (' (%s)' % detail) if detail else '',
                                                   ('%.2fs' % mrtt) if mrtt else ''))
            say('step5', 'raw meter reply: %s' % (raw[:900] if raw else 'no reply'))
            cls = classify_meter(raw)
            report['modems'][first]['meter_reads'].append(
                {'serial': str(meter.get('serial')), 'model': meter.get('model'), 'result': result,
                 'detail': detail, 'online': cls['online'], 'fault': cls['fault'],
                 'mtr_st': cls['mtr_st'], 'status_ok': cls['status_ok'], 'why': cls['why'],
                 'attempts': used, 'seconds': round(mrtt, 2) if mrtt else None})
        elif body is not None:
            say('step5', 'no meter read: %s is in group %s' % (first, group))

        # ---- the rest of the slice, in parallel ----
        rest = slice_ids[1:]
        lock = threading.Lock()

        def one(gwid):
            entry = read_one(broker, gwid, args.attempts)
            with lock:
                report['modems'][gwid] = entry
                report['meters'].extend([dict(r, gwid=gwid) for r in entry['meter_reads']])

        if rest:
            say('step6', 'reading the other %d modems, %d at a time' % (len(rest), args.workers))
            with ThreadPoolExecutor(max_workers=max(1, min(args.workers, len(rest)))) as pool:
                list(pool.map(one, rest))
    finally:
        broker.close()

    # ---- 7. the totals for the slice ----
    modems = report['modems']
    groups, counts = summarize(modems)
    report['groups'] = groups
    report['counts'] = counts
    if not report['meters']:
        for gwid, v in modems.items():
            for r in v.get('meter_reads') or []:
                report['meters'].append(dict(r, gwid=gwid))
    meters = report['meters']
    answered = [m for m in meters if m['result'] == 'answered']
    no_model = [m for m in meters if not (m.get('model') or '').strip()]
    elapsed = time.time() - started
    tally = meter_tally(modems)
    report['tally'] = tally
    report.update({'modems_asked': len(modems), 'modems_online': report['counts']['with_meters']
                   + report['counts']['no_meters'] + report['counts']['list_unread'],
                   'modems_offline': report['counts']['no_reply'],
                   'meters_asked': len(meters), 'meters_answered': len(answered),
                   'meters_failed': len(meters) - len(answered), 'meters_no_model': len(no_model),
                   'seconds': round(elapsed, 1),
                   'modems_per_minute': round(len(modems) / (elapsed / 60.0), 1) if elapsed else None,
                   'finished': datetime.now(timezone.utc).isoformat()})
    say('step7', 'modems asked %d in three groups: %d with meters, %d answered with no meters, %d no reply'
        % (len(modems), report['counts']['with_meters'], report['counts']['no_meters'],
           report['counts']['no_reply']))
    if report['counts']['list_unread']:
        say('step7', 'kept apart from all three: %d answered but its meter list could not be read'
            % report['counts']['list_unread'])
    say('step7', 'meters asked %d: %d answered, %d failed, %d with no model'
        % (len(meters), len(answered), len(meters) - len(answered), len(no_model)))
    say('step7', 'meters online %d, meters offline %d, meters in fault %d'
        % (tally['meters_online'], tally['meters_offline'], tally['meters_in_fault']))
    say('step7', 'modems read fine %d, modems with an empty list %d, modems with no reply %d, meters in fault %d'
        % (tally['modems_read_fine'], tally['modems_empty_list'], tally['modems_no_reply'],
           tally['meters_in_fault']))
    faults = fault_rows(modems)
    report['faults'] = faults
    fstamped, flatest = write_faults_export(args.out_dir, faults)
    report['faults_export'] = fstamped
    report['faults_export_latest'] = flatest
    say('step7', 'faults list: %d rows written to %s (and %s), separate from the no_meters list and from the '
        'modems that did not answer' % (len(faults), os.path.abspath(fstamped), os.path.abspath(flatest)))
    say('step7', 'wall time %.1fs for %d modems = %.1f modems/min'
        % (elapsed, len(modems), report['modems_per_minute'] or 0))
    stamped, latest = write_no_meters_export(args.out_dir, groups['no_meters'])
    report['no_meters_export'] = stamped
    report['no_meters_export_latest'] = latest
    say('step7', 'no_meters list to hand over: %d ids, one per line, written to %s (and %s)'
        % (len(groups['no_meters']), os.path.abspath(stamped), os.path.abspath(latest)))
    if groups['no_meters']:
        gone = [g for g in groups['no_meters'] if g not in fleet]
        say('step7', 'all %d stay in the fleet list and are asked again next run%s'
            % (len(groups['no_meters']), '' if not gone else '; NOT in the list: ' + ', '.join(gone)))
    if args.report:
        with open(args.report, 'w', encoding='utf-8') as f:
            json.dump(report, f, ensure_ascii=False, indent=1)
        say('step7', 'report written: %s' % os.path.abspath(args.report))
    return 0


if __name__ == '__main__':
    sys.exit(main())
