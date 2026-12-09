#!/usr/bin/env python3
"""broker.py - the broker client the survey uses: one connection, a table of the replies it waits for,
and the three read calls it is allowed to publish. Nothing here writes to a modem.

The three calls and their exact keys come from the same contract the owner's own broker_read.py uses:
info/cmd, read/config with an empty meter list, and read/cmd naming one meter. `guard()` refuses anything else
before it reaches the broker.
"""
import json
import random
import threading
import time

try:
    import paho.mqtt.client as mqtt
except ImportError:  # pragma: no cover - the server image carries paho
    mqtt = None

ALLOWED = {
    ('info', 'cmd'): {'v', 'sid', 'gwid', 'rqid', 'cmd', 'ts'},
    ('read', 'cmd'): {'v', 'sid', 'gwid', 'rqid', 'cmd', 'ts', 'msr', 'mt'},
    ('read', 'config'): {'v', 'sid', 'gwid', 'rqid', 'cmd', 'ts', 'config'},
}

MODEM_TIMEOUTS = [8, 12, 30]     # one per attempt, the last one repeated (owner rule 2026-12-09: the third attempt and later get 30 s, not 20)
METER_TIMEOUTS = [40, 50, 60]   # one per attempt, the last one repeated (owner rule 2026-12-09: 40 s, then 50 s, then 60 s). The live probe of XL00003_4GR4 showed a modem answering a meter read after 36 s, so the first attempt needs more than 30 s.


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
    """One client, one connection, and a table of the replies we are waiting for.

    `request()` may be called from several worker threads at once: each call is keyed by (gateway, request id),
    so a reply is only ever handed to the call that asked for it."""

    def __init__(self, host, port, prefix, username=None, password=None, client_id=None):
        self.host, self.port, self.prefix = host, int(port), prefix
        self.username, self.password = username, password
        self.client_id = client_id or 'xlabs-scan-%06d' % random.randint(0, 999999)
        self.waiting = {}
        self.lock = threading.Lock()
        self.connected = threading.Event()
        self.connack = None
        self.client = None
        self.tap = None          # when a list: every reply of tap_gwid is kept whole, matched or not (the probe uses it)
        self.tap_gwid = None

    def connect(self, timeout=20):
        if mqtt is None:
            raise RuntimeError('paho-mqtt is not installed')
        c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION1 if hasattr(mqtt, 'CallbackAPIVersion') else None,
                        client_id=self.client_id, clean_session=True, protocol=mqtt.MQTTv311)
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
        if self.connack == 0:
            c.subscribe('%s/+/rsp' % self.prefix, qos=1)
        self.connected.set()

    def _on_message(self, c, userdata, msg):
        parts = msg.topic.split('/')
        if len(parts) < 4 or parts[3] != 'rsp':
            return
        gwid = parts[2]
        if self.tap is not None and gwid == self.tap_gwid:
            self.tap.append({'ts': time.strftime('%Y-%m-%dT%H:%M:%S'), 'topic': msg.topic,
                             'payload': msg.payload.decode('utf-8', 'replace')})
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


def same_meter(a, b):
    a, b = str(a).strip().lstrip('0'), str(b).strip().lstrip('0')
    return a == b


def classify_meter(raw, expect=None):
    """Online or offline for one meter, from that meter's own reply and nothing else.

    A meter is judged only by its own answer: st=ok plus a number in md is online; anything else is a fault
    whose reason is the device's own words, or 'timeout' when nothing came back at all."""
    if not raw:
        return {'online': False, 'fault': 'timeout', 'st': None, 'mtr_st': None, 'md': None}
    try:
        reply = json.loads(raw)
    except ValueError:
        return {'online': False, 'fault': 'reply was not json: %s' % str(raw)[:120], 'st': None,
                'mtr_st': None, 'md': None}
    md = reply.get('md') or {}
    st = reply.get('st')
    mtr_st = md.get('MTR_ST')
    if st != 'ok':
        return {'online': False, 'fault': str(reply.get('err') or ('st=%s' % st)), 'st': st,
                'mtr_st': mtr_st, 'md': md}
    if not readable_numbers(md):
        return {'online': False, 'fault': 'md carries no number: %s' % json.dumps(md, ensure_ascii=False)[:160],
                'st': st, 'mtr_st': mtr_st, 'md': md}
    # identity: a reply that names another meter is not this meter's reading, however well it parses
    if expect is not None and md.get('MTR_ID') not in (None, '') and not same_meter(md.get('MTR_ID'), expect):
        return {'online': False, 'fault': 'reply is for meter %s, not %s' % (str(md.get('MTR_ID')).strip(), str(expect).strip()),
                'st': st, 'mtr_st': mtr_st, 'md': None, 'seen_md': md}
    fault = None
    if mtr_st is not None and str(mtr_st) != '00':
        fault = 'MTR_ST=%s' % mtr_st
    return {'online': True, 'fault': fault, 'st': st, 'mtr_st': mtr_st, 'md': md}
