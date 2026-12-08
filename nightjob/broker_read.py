#!/usr/bin/env python3
"""broker_read.py - one measured read of a slice of the xLabs fleet, step by step.

What it does, in this order, and nothing else:

  1. reads the fleet list and takes the slice asked for
  2. opens one MQTT connection to the broker and waits for the CONNACK
  3. asks a modem for its own meter list      (read/config, empty meter list)
  4. reads one meter on that modem            (read/cmd, msr and mt)
  5. reads the rest of the slice, in parallel (read/config, then read/cmd per meter)
  6. records a modem that does not answer and moves on
  7. writes the totals for the slice

It publishes three calls and no others: info/cmd, read/cmd, and read/config with an empty
meter list. `guard()` refuses anything else before it reaches the broker. It writes one report
file and nothing else: no day workbook, no fleet list, no dashboard state.

Every line it prints starts with a UTC timestamp, so the output can be read as a log.

Usage:
  python3 broker_read.py --limit 6 --workers 6
  python3 broker_read.py --only XL00001_4GR4,XL00265_4GR4
  python3 broker_read.py --limit 0                  # the whole fleet
  python3 broker_read.py --plan                     # say what it would do, no connection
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
    """The modem's own list of meters: serial and model, straight from the device."""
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
    """One meter read. Returns (result, detail, seconds, raw reply)."""
    detail, raw, rtt = '', None, None
    for attempt in range(1, attempts + 1):
        timeout = METER_TIMEOUTS[min(attempt - 1, len(METER_TIMEOUTS) - 1)]
        body, rtt = broker.request(gwid, 'cmd', meter_read_payload(gwid, serial, model), timeout)
        raw = body
        if not body:
            detail = 'no reply to attempt %d of %d' % (attempt, attempts)
            continue
        try:
            reply = json.loads(body)
        except ValueError:
            return 'odd_reply', body[:120], rtt, body
        if reply.get('st') == 'ok':
            return 'answered', '', rtt, body
        detail = reply.get('err') or 'error'
    return 'error' if raw else 'timeout', detail, rtt, raw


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

    # ---- 1. the fleet list and the slice ----
    fleet = read_fleet(args.fleet)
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
        if body is None:
            say('step3', 'no reply within %ss: %s is silent on the first ask' % (MODEM_TIMEOUTS[0], first))
        else:
            say('step4', 'raw reply after %.2fs: %s' % (rtt, body))
        meters, list_body, list_rtt = (None, None, None)
        if body:
            meters, list_body, list_rtt = read_meter_list(broker, first, args.attempts)
            if meters is not None:
                say('step4', 'meter list payload: %s' % json.dumps(meter_list_payload(first), separators=(',', ':')))
                say('step4', 'raw meter list after %.2fs: %s' % (list_rtt, list_body))
                say('step4', 'stored from it: %s' % ', '.join(
                    '%s/%s' % (m.get('serial'), m.get('model')) for m in meters))
            report['modems'][first] = {'status': 'online', 'rtt': round(rtt, 2),
                                       'meters': [{'serial': str(m.get('serial')), 'model': m.get('model')}
                                                  for m in (meters or [])]}

        # ---- 5. one meter read, msr and mt, and the registers that come back ----
        if meters:
            meter = meters[0]
            payload = meter_read_payload(first, meter.get('serial'), meter.get('model'))
            topic = guard(prefix, first, 'cmd', payload)
            say('step5', 'topic: %s' % topic)
            say('step5', 'payload: %s' % json.dumps(payload, separators=(',', ':')))
            result, detail, mrtt, raw = read_meter(broker, first, meter.get('serial'), meter.get('model'), args.attempts)
            say('step5', 'result=%s%s after %s' % (result, (' (%s)' % detail) if detail else '',
                                                   ('%.2fs' % mrtt) if mrtt else ''))
            say('step5', 'raw meter reply: %s' % (raw[:900] if raw else 'no reply'))
            report['meters'].append({'gwid': first, 'serial': str(meter.get('serial')),
                                     'model': meter.get('model'), 'result': result, 'detail': detail,
                                     'seconds': round(mrtt, 2) if mrtt else None})

        # ---- the rest of the slice, in parallel ----
        rest = slice_ids[1:]
        lock = threading.Lock()

        def one(gwid):
            ok, rtt, detail = ask_modem(broker, gwid, args.attempts)
            entry = {'status': 'online' if ok else 'offline', 'detail': detail,
                     'rtt': round(rtt, 2) if rtt else None, 'meters': []}
            with lock:
                report['modems'][gwid] = entry
            say('step6', '%s: %s (%s)' % (gwid, entry['status'], detail))
            if not ok:
                say('step6', '%s: recorded offline, no meter read sent, moving on' % gwid)
                return
            meters_here, _raw, _rtt = read_meter_list(broker, gwid, args.attempts)
            if meters_here is None:
                say('step6', '%s: online but gave no meter list, nothing to read' % gwid)
                return
            entry['meters'] = [{'serial': str(m.get('serial')), 'model': m.get('model')} for m in meters_here]
            for m in meters_here:
                res, det, secs, raw = read_meter(broker, gwid, m.get('serial'), m.get('model'), args.attempts)
                with lock:
                    report['meters'].append({'gwid': gwid, 'serial': str(m.get('serial')),
                                             'model': m.get('model'), 'result': res, 'detail': det,
                                             'seconds': round(secs, 2) if secs else None})
                say('step6', '%s/%s (%s): %s%s' % (gwid, m.get('serial'), m.get('model') or 'no model',
                                                   res, (' (%s)' % det) if det else ''))

        if rest:
            say('step6', 'reading the other %d modems, %d at a time' % (len(rest), args.workers))
            with ThreadPoolExecutor(max_workers=max(1, min(args.workers, len(rest)))) as pool:
                list(pool.map(one, rest))
    finally:
        broker.close()

    # ---- 7. the totals for the slice ----
    modems = report['modems']
    online = [g for g, v in modems.items() if v['status'] == 'online']
    offline = [g for g, v in modems.items() if v['status'] == 'offline']
    meters = report['meters']
    answered = [m for m in meters if m['result'] == 'answered']
    no_model = [m for m in meters if not (m.get('model') or '').strip()]
    elapsed = time.time() - started
    report.update({'modems_asked': len(modems), 'modems_online': len(online),
                   'modems_offline': len(offline), 'meters_asked': len(meters),
                   'meters_answered': len(answered), 'meters_failed': len(meters) - len(answered),
                   'meters_no_model': len(no_model),
                   'seconds': round(elapsed, 1),
                   'modems_per_minute': round(len(modems) / (elapsed / 60.0), 1) if elapsed else None,
                   'finished': datetime.now(timezone.utc).isoformat()})
    say('step7', 'modems asked %d: %d online, %d offline' % (len(modems), len(online), len(offline)))
    say('step7', 'meters asked %d: %d answered, %d failed, %d with no model'
        % (len(meters), len(answered), len(meters) - len(answered), len(no_model)))
    say('step7', 'wall time %.1fs for %d modems = %.1f modems/min'
        % (elapsed, len(modems), report['modems_per_minute'] or 0))
    if args.report:
        with open(args.report, 'w', encoding='utf-8') as f:
            json.dump(report, f, ensure_ascii=False, indent=1)
        say('step7', 'report written: %s' % os.path.abspath(args.report))
    return 0


if __name__ == '__main__':
    sys.exit(main())
