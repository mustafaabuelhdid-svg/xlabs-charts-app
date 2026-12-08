#!/usr/bin/env python3
"""xlabs_night_job.py - read-only nightly check of an xLabs gateway fleet.

Modes, in the order the owner set
---------------------------------
  daily   (this is what the 18:00 schedule runs)
    1. every gateway currently known offline, 3 tries each
    2. every online gateway that still has no meter list, 3 tries each
    3. every meter currently known to be a problem, 3 tries each
    4. the readout: modems online, meters online, meters offline,
       meters offline that have a problem

  full    (only ever started by hand, never on a schedule)
    1. every gateway in the fleet list, 3 tries each
    2. every online gateway that still has no meter list, 3 tries each
    3. every meter, one read each
    4. every meter that just failed, 3 tries each
    5. the same readout

  readout   print the four numbers from the stored state, no network
  selftest  prove the read-only guard, no network

Read-only, enforced inside this file
------------------------------------
Exactly three things can ever be published:

    cmd "info"  to  <prefix>/<gwid>/cmd
    cmd "read"  to  <prefix>/<gwid>/cmd      carrying msr and mt (one meter)
    cmd "read"  to  <prefix>/<gwid>/config   carrying {"meters": []} (meter list)

Everything else is refused before it reaches the broker: any other command
name (config write, open, close, ota, restart, anything), any other topic,
any payload key outside the allowed set, a read that carries a real meter
list, or a gwid that does not match the topic. `--selftest` proves it.

The only subscriptions are <prefix>/+/rsp and <prefix>/+/readings, both of
which are replies the fleet sends anyway.

Layout: one script, one config file, one state database and one seed file,
all next to each other. Nothing outside that directory is touched.

Requires Python 3.8+ and paho-mqtt.
"""

import argparse
import json
import os
import re
import random
import sqlite3
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

try:
    import paho.mqtt.client as mqtt
except ImportError:  # only needed for the live modes
    mqtt = None

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_CONFIG = os.path.join(SCRIPT_DIR, 'xlabs_night_job_config.json')


# ---------------------------------------------------------------------------
# the read-only guard
# ---------------------------------------------------------------------------

ALLOWED_CALLS = {('info', 'cmd'), ('read', 'cmd'), ('read', 'config')}

ALLOWED_KEYS = {
    ('info', 'cmd'): {'v', 'sid', 'gwid', 'rqid', 'cmd', 'ts'},
    ('read', 'cmd'): {'v', 'sid', 'gwid', 'rqid', 'cmd', 'ts', 'msr', 'mt'},
    ('read', 'config'): {'v', 'sid', 'gwid', 'rqid', 'cmd', 'ts', 'config'},
}


# a meter the modem's own list gives no model for: no read is sent and the failure is named as its own,
# so it can never be mistaken for the device answering "missing meter type"
NO_MODEL_LABEL = 'no meter model in the modem list'


class ReadOnlyViolation(RuntimeError):
    pass


def _envelope(cmd, gwid):
    return {'v': 1,
            'sid': random.randint(1, 2147483647),
            'gwid': gwid,
            'rqid': random.randint(1, 2000000000),
            'cmd': cmd,
            'ts': time.strftime('%Y-%m-%dT%H:%M:%S')}


def build_info(gwid):
    return _envelope('info', gwid)


def build_meter_read(gwid, serial, model):
    p = _envelope('read', gwid)
    p['msr'] = int(serial) if str(serial).isdigit() else serial
    p['mt'] = model or ''
    return p


def build_meter_list_read(gwid):
    p = _envelope('read', gwid)
    p['config'] = {'meters': []}
    return p


def check_publish(topic, payload, prefix='xlabs/gw'):
    """The single gate every publish passes through. Raises on anything else."""
    cmd = payload.get('cmd')
    parts = topic.split('/')
    pfx = prefix.split('/')
    if len(parts) != 4 or parts[0] != pfx[0] or parts[1] != pfx[1]:
        raise ReadOnlyViolation('refused: topic %r is outside the read-only set' % (topic,))
    leaf = parts[3]
    if (cmd, leaf) not in ALLOWED_CALLS:
        raise ReadOnlyViolation('refused: %r on %r is not a read' % (cmd, leaf))
    extra = set(payload) - ALLOWED_KEYS[(cmd, leaf)]
    if extra:
        raise ReadOnlyViolation('refused: unexpected payload keys %s' % sorted(extra))
    if str(payload.get('gwid')) != parts[2]:
        raise ReadOnlyViolation('refused: gwid in payload does not match the topic')
    if (cmd, leaf) == ('read', 'config') and payload.get('config') != {'meters': []}:
        raise ReadOnlyViolation('refused: read carries a configuration write')
    if (cmd, leaf) == ('read', 'cmd') and 'msr' not in payload:
        raise ReadOnlyViolation('refused: a meter read must name its meter')
    return True


def selftest_selection():
    """Prove the nightly selection: no meter of an offline modem is ever read, handshake set aside."""
    import tempfile
    out = []
    db = tempfile.mktemp(suffix='.db')
    store = Store(db)
    cfg = dict(DEFAULTS)
    store.many('INSERT INTO gateways (gwid, status) VALUES (?,?)',
               [('XL00001_4GR4', 'online'), ('XL00002_4GR4', 'offline')])
    store.many('INSERT INTO meters (gwid, serial, model, last_result, last_err, state) VALUES (?,?,?,?,?,?)',
               [('XL00001_4GR4', '111', 'LUN-LSM10', 'answered', None, 'Online'),
                ('XL00001_4GR4', '222', 'LUN-LSM10', 'error', 'Handshake request timeout',
                 'Handshake request timeout'),
                ('XL00001_4GR4', '333', 'LUN-LSM10', None, None, None),
                ('XL00002_4GR4', '444', 'LUN-LSM10', None, None, None)])
    job = Job(cfg, store, 1)
    job.mark_offline_gateway_meters(['XL00002_4GR4'], 1)
    row = store.one('SELECT last_result, state, state_reason FROM meters WHERE serial=?', ('444',))
    out.append(('offline modem meter is a problem, no read sent',
                row == ('modem_offline', 'No reason', 'modem is offline')))
    out.append(('nightly leaves a never-read meter alone', problem_meters(store) == []))
    out.append(('nightly with never-read allowed picks the unread meter',
                [r[1] for r in problem_meters(store, include_never_read=True)] == ['333']))
    full = sorted(r[1] for r in problem_meters(store, include_handshake=True, include_never_read=True))
    out.append(('full run includes the handshake meter, not the offline modem one',
                full == ['222', '333']))
    out.append(('handshake meter is in the retry set',
                [r[1] for r in problem_meters(store, include_handshake=True)] == ['222']))
    out.append(('handshake detection', is_handshake('Handshake request timeout')
                and not is_handshake('Readout request timeout') and not is_handshake(None)))
    f = tempfile.mktemp(suffix='.txt')
    open(f, 'w').write('# today\nXL00003_4GR4 555\n\nXL00004_4GR4\nXL00005_4GR4,666 LUN-LSM40\n')
    items = read_new_items(f)
    out.append(('new items parse: gwid+serial, gwid alone, comma and model',
                items == [('XL00003_4GR4', '555', None), ('XL00004_4GR4', None, None),
                          ('XL00005_4GR4', '666', 'LUN-LSM40')]))
    out.append(('missing new items file is skipped', read_new_items('/nonexistent/new_items.txt') == []))

    csvp = tempfile.mktemp(suffix='.csv')
    open(csvp, 'w').write('id_number,gateway_name\n1,XL00001_4GR4\n1451,XL01451_4GR4\n1600,XL01600_4GR4\n')
    outpath = tempfile.mktemp(suffix='.txt')
    n = build_fleet_ids(csvp, outpath, 1450)
    built = [x.strip() for x in open(outpath) if x.strip() and not x.startswith('#')]
    out.append(('fleet rebuilt: every number 1..1450 plus the sheet ids above',
                n == 1452 and len(built) == 1452 and 'XL00002_4GR4' in built
                and 'XL01451_4GR4' in built and 'XL01600_4GR4' in built
                and 'XL01450_4GR4' in built and 'XL01601_4GR4' not in built))
    # the sheet the app exports is a workbook, not a csv: read it without any extra package
    xp = tempfile.mktemp(suffix='.xlsx')
    import zipfile
    ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    with zipfile.ZipFile(xp, 'w') as z:
        z.writestr('xl/workbook.xml', '<workbook %s><sheets><sheet name="Daily Report"/></sheets></workbook>' % ns)
        rows = ''.join('<row><c><v>%d</v></c><c t="inlineStr"><is><t>XL%05d_4GR4</t></is></c></row>'
                       % (i, i) for i in list(range(1, 1461)) + [1600])
        z.writestr('xl/worksheets/sheet1.xml', '<worksheet %s><sheetData>%s</sheetData></worksheet>'
                   % (ns, rows))
    outpath2 = tempfile.mktemp(suffix='.txt')
    n2 = build_fleet_ids(xp, outpath2, 1450)
    built2 = [x.strip() for x in open(outpath2) if x.strip() and not x.startswith('#')]
    out.append(('fleet rebuilt from an xlsx sheet: workbook read, ids above the range kept',
                n2 == 1461 and 'XL01451_4GR4' in built2 and 'XL01600_4GR4' in built2
                and 'XL00001_4GR4' in built2 and 'XL01601_4GR4' not in built2))
    # a sheet that cannot be read must leave the standing list alone and say so
    keep = outpath2 + '.keep'
    open(keep, 'w').write('XL00001_4GR4\nXL01451_4GR4\n')
    base_cfg = {'gateways_file': keep, 'fleet_range_max': 1450, 'fleet_source_url': '',
                'fleet_source_file': tempfile.mktemp(suffix='.csv')}
    got, how, detail = refresh_fleet_list(dict(base_cfg, fleet_source_csv='/nonexistent.csv'))
    out.append(('missing sheet: no rebuild, standing list kept, reason given',
                got is None and how == 'fallback' and 'missing' in detail
                and open(keep).read() == 'XL00001_4GR4\nXL01451_4GR4\n'))
    thin = tempfile.mktemp(suffix='.csv')
    open(thin, 'w').write('id_number,gateway_name\n1,XL00001_4GR4\n')
    got, how, detail = refresh_fleet_list(dict(base_cfg, fleet_source_csv=thin))
    out.append(('thin or empty sheet rejected: no rebuild, standing list untouched',
                got is None and how == 'fallback' and 'gateway names' in detail
                and open(keep).read() == 'XL00001_4GR4\nXL01451_4GR4\n'))
    got, how, detail = refresh_fleet_list(dict(base_cfg, fleet_source_csv=xp))
    out.append(('readable sheet: rebuilt and reported as built',
                how == 'built' and got == 1461 and 'XL01600_4GR4' in open(keep).read()))
    # the app's own sheet layout: <dir>/<YYYY-MM-DD>/legacy-modems.xlsx, newest folder wins
    import datetime
    import shutil
    root = tempfile.mkdtemp()
    today = datetime.date(2026, 12, 7)
    def make_sheet(day, ids):
        d = os.path.join(root, day.strftime('%Y-%m-%d'))
        os.makedirs(d, exist_ok=True)
        path = os.path.join(d, 'legacy-modems.xlsx')
        rows = ''.join('<row><c t="inlineStr"><is><t>XL%05d_4GR4</t></is></c></row>' % i
                       for i in list(range(1, 1461)) + ids)
        with zipfile.ZipFile(path, 'w') as z:
            z.writestr('xl/worksheets/sheet1.xml',
                       '<worksheet %s><sheetData>%s</sheetData></worksheet>' % (ns, rows))
        return path
    make_sheet(today - datetime.timedelta(days=3), [1600])
    make_sheet(today, [1700])
    dir_cfg = dict(base_cfg, fleet_sheet_dir=root, fleet_sheet_name='legacy-modems.xlsx',
                   fleet_sheet_lookback_days=30)
    got, how, detail = refresh_fleet_list(dir_cfg, today=today)
    out.append(("app sheet: today's date folder used when it exists",
                how == 'built' and "today's sheet" in detail and 'XL01700_4GR4' in open(keep).read()))
    shutil.rmtree(os.path.join(root, today.strftime('%Y-%m-%d')))
    got, how, detail = refresh_fleet_list(dir_cfg, today=today)
    out.append(('app sheet: walks back to the newest folder when today has none',
                how == 'built' and '3 days old' in detail and 'XL01600_4GR4' in open(keep).read()
                and 'XL01700_4GR4' not in open(keep).read()))
    got, how, detail = refresh_fleet_list(dict(dir_cfg, fleet_sheet_lookback_days=1), today=today)
    out.append(('app sheet: past the lookback it falls back and says so',
                got is None and how == 'fallback'
                and 'no legacy-modems' in detail and 'legacy-modems.xlsx' in detail
                and 'XL01600_4GR4' in open(keep).read()))
    hdr = tempfile.mktemp(suffix='.csv')
    open(hdr, 'w').write('Gateway Name (Modem),status\nXL00001_4GR4,up\nXL01600_4GR4,up\n')
    out.append(('csv with the app column name "Gateway Name (Modem)" is read',
                sheet_gateway_names(hdr) == ['XL00001_4GR4', 'XL01600_4GR4']))
    shutil.rmtree(root, ignore_errors=True)
    got, how, detail = refresh_fleet_list(dict(base_cfg, fleet_source_url='http://127.0.0.1:1/none.csv'))
    out.append(('fetch failure falls back and says why',
                got is None and how == 'fallback' and 'fetch of' in detail
                and 'XL01600_4GR4' in open(keep).read()))
    # the -all workbook holds the whole fleet, so it wins over the plain one in the same folder
    d0 = os.path.join(root, today.strftime('%Y-%m-%d'))
    make_sheet(today, [1700])
    all_rows = ''.join('<row><c t="inlineStr"><is><t>XL%05d_4GR4</t></is></c></row>' % i
                       for i in list(range(1, 1461)) + [1750])
    with zipfile.ZipFile(os.path.join(d0, 'legacy-modems-all.xlsx'), 'w') as z:
        z.writestr('xl/worksheets/sheet1.xml',
                   '<worksheet %s><sheetData>%s</sheetData></worksheet>' % (ns, all_rows))
    got, how, detail = refresh_fleet_list(dict(dir_cfg, fleet_sheet_name_all='legacy-modems-all.xlsx'), today=today)
    out.append(('app sheet: the -all workbook is preferred over the plain one when it is named in the config',
                how == 'built' and 'legacy-modems-all.xlsx' in detail
                and 'XL01750_4GR4' in open(keep).read()))
    os.remove(os.path.join(d0, 'legacy-modems-all.xlsx'))
    for q in (xp, outpath2, keep, thin, hdr, base_cfg['fleet_source_file']):
        try:
            os.remove(q)
        except OSError:
            pass
    rep = readout(store, cfg)
    out.append(('readout: a modem that does not answer is offline, and its meters are in no meter count',
                rep['offline_modems'] == 1 and rep['offline_modem_list'] == ['XL00002_4GR4']
                and rep['meters_total'] == 3 and rep['meters_offline'] == 1
                and all(x['serial'] != '444' for x in rep['meter_fault_list'])))
    out.append(('readout: the fault list carries the meter own reason, verbatim, and never-read is separate',
                [(x['serial'], x['reason']) for x in rep['meter_fault_list']]
                == [('222', 'Handshake request timeout')]
                and rep['meters_never_read'] == 1))
    out.append(('readout: no gateway-side or meter-side split is published any more',
                'meters_offline_gateway_side' not in rep and 'gateway_fault_list' not in rep
                and 'meters_offline_modem_list' not in rep))
    tpath = os.path.join(os.path.dirname(db), 'field-targets.json')
    with open(tpath, 'w', encoding='utf-8') as f2:
        json.dump({'generated_at': 'test', 'deadline_ms': now_ms() + 60000,
                   'window_start_ms': now_ms() - 3600000,
                   'gateways': ['XL00001_4GR4', 'XL00001_4GR4', 'XL00002_4GR4'],
                   'meters': [{'gwid': 'XL00001_4GR4', 'serial': '222', 'model': 'm'},
                              {'gwid': 'XL00001_4GR4', 'serial': '222', 'model': 'm'},
                              {'gwid': 'XL00002_4GR4', 'serial': '333'}]}, f2)
    tg = read_field_targets(tpath)
    out.append(('field: the target list is read with each modem and each meter once',
                bool(tg) and tg['gateways'] == ['XL00001_4GR4', 'XL00002_4GR4']
                and len(tg['meters']) == 2 and tg['meters'][0] == ('XL00001_4GR4', '222', 'm')))
    j = Job(dict(cfg, topic_prefix='xlabs'), store, 1)
    j.deadline_ms = now_ms() - 1
    out.append(('field: nothing new starts once the window has closed',
                j.past_deadline() is True and 'deadline' in str(j.abort_reason)))
    j2 = Job(dict(cfg, topic_prefix='xlabs'), store, 1)
    j2.deadline_ms = now_ms() + 60000
    out.append(('field: inside the window the sweep keeps going', j2.past_deadline() is False))
    store.many('INSERT OR IGNORE INTO meters (gwid, serial, model) VALUES (?,?,?)',
               [('XL00001_4GR4', '999', None)])
    out.append(('field: only gateways whose targeted meters have no model get their list re-read',
                field_gateways_without_model(store, [('XL00001_4GR4', '111', 'LUN-LSM10'),
                                                     ('XL00001_4GR4', '999', None)], 1) == ['XL00001_4GR4']
                and field_gateways_without_model(store, [('XL00001_4GR4', '111', 'LUN-LSM10')], 1) == []
                and meters_missing_model(store, [('XL00001_4GR4', '999', None),
                                                 ('XL00001_4GR4', '111', 'LUN-LSM10')]) == 1))
    dg = [{'gwid': 'A', 'meters': [{'serial': '1', 'state': 'online', 'error': ''},
                                   {'serial': '2', 'state': 'problem', 'error': 'Meter timeout'}]},
          {'gwid': 'B', 'meters': [{'serial': '1', 'state': 'problem', 'error': 'Meter timeout'},
                                   {'serial': '3', 'state': 'never_read', 'error': 'modem is offline'}]}]
    db_ = dedupe_fleet_state(dg, {'online': 0, 'meter_problem': 0, 'never_read': 0, 'modem_offline': 0,
                                  'list_not_read': 0, 'not_read_in_run': 0})
    out.append(('fleet state: a serial listed on two modems is counted once, in its best state',
                db_['online'] == 1 and db_['meter_problem'] == 1 and db_['never_read'] == 1
                and db_['modem_offline'] == 1 and db_['duplicate_serials'] == 1
                and [len(g['meters']) for g in dg] == [2, 1]))
    pl = build_meter_read('XL00001_4GR4', '999', '')
    try:
        check_publish('xlabs/gw/XL00001_4GR4/cmd', pl, 'xlabs/gw')
        gate_ok = True
    except ReadOnlyViolation:
        gate_ok = False
    out.append(('field: a meter with no model is still asked (mt empty), through the read-only gate',
                pl.get('mt') == '' and pl.get('cmd') == 'read' and gate_ok))
    os.remove(tpath)
    store.db.close()
    for q in (db, f):
        try:
            os.remove(q)
        except OSError:
            pass
    return out


def selftest():
    """Prove the guard refuses everything that is not a read. No network."""
    gw = 'XL00001_4GR4'
    results = []

    def allowed(payload, leaf, topic=None):
        topic = topic or 'xlabs/gw/%s/%s' % (gw, leaf)
        try:
            check_publish(topic, payload)
            return True
        except ReadOnlyViolation:
            return False

    def base(cmd, **extra):
        d = {'v': 1, 'sid': 1, 'gwid': gw, 'rqid': 2, 'cmd': cmd,
             'ts': time.strftime('%Y-%m-%dT%H:%M:%S')}
        d.update(extra)
        return d

    results.append(('info on cmd is allowed', allowed(build_info(gw), 'cmd')))
    results.append(('meter read on cmd is allowed',
                    allowed(build_meter_read(gw, '10387851', 'LUN-LSM10'), 'cmd')))
    results.append(('meter list read on config is allowed',
                    allowed(build_meter_list_read(gw), 'config')))

    bad = [
        ('config write refused', 'config', base('config')),
        ('open refused', 'cmd', base('open')),
        ('close refused', 'cmd', base('close')),
        ('ota refused', 'cmd', base('ota')),
        ('restart refused', 'cmd', base('restart')),
        ('info on config refused', 'config', build_info(gw)),
        ('meter list read on cmd refused', 'cmd', build_meter_list_read(gw)),
        ('meter read on config refused', 'config', build_meter_read(gw, '1', 'm')),
        ('reply topic refused', 'rsp', base('info')),
        ('readings topic refused', 'readings', build_meter_read(gw, '1', 'm')),
        ('ota topic refused', 'ota', base('ota')),
        ('unknown leaf refused', 'cfg', build_info(gw)),
        ('extra payload key refused', 'cmd', base('info', meters=[{'serial': 1}])),
        ('read carrying a meter list refused', 'config',
         base('read', config={'meters': [{'serial': 1234}]})),
        ('meter read without msr refused', 'cmd', base('read', mt='LUN-LSM10')),
        ('gwid mismatch refused', 'cmd', dict(build_info(gw), gwid='XL99999_4GR4')),
    ]
    for name, leaf, payload in bad:
        results.append((name, not allowed(payload, leaf)))
    results.append(('topic outside the prefix refused',
                    not allowed(build_info(gw), 'cmd', topic='xlabs/gw2/%s/cmd' % gw)))

    import tempfile as _tf
    _c = _tf.mktemp(suffix='.json')
    open(_c, 'w').write('{"concurrency": 900}')
    results.append(('concurrency is clamped to 500', load_config(_c)['concurrency'] == 500))
    open(_c, 'w').write('{"concurrency": 500}')
    results.append(('concurrency 500 is kept', load_config(_c)['concurrency'] == 500))
    os.remove(_c)
    results.extend(selftest_selection())

    for name, good in results:
        print('%-44s %s' % (name, 'ok' if good else 'FAILED'))
    failed = [n for n, good in results if not good]
    if failed:
        print('\nselftest FAILED: %s' % ', '.join(failed))
        return 1
    print('\nselftest passed: %d checks, the read-only guard holds' % len(results))
    return 0


# ---------------------------------------------------------------------------
# state
# ---------------------------------------------------------------------------

SCHEMA = """
CREATE TABLE IF NOT EXISTS gateways (
    gwid TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'unknown',   -- online / offline / unknown
    info_json TEXT,
    reply_ms INTEGER,
    checked_ms INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    note TEXT
);
CREATE TABLE IF NOT EXISTS meters (
    gwid TEXT NOT NULL,
    serial TEXT NOT NULL,
    model TEXT,
    first_seen_ms INTEGER,
    last_seen_ms INTEGER,
    last_result TEXT,                          -- answered / timeout / error / odd_reply / modem_offline
    last_result_ms INTEGER,
    last_detail TEXT,
    last_err TEXT,                             -- the device's own error text, verbatim
    last_rqid INTEGER,
    last_attempt INTEGER,
    state TEXT,                                -- what the dashboard shows: Online / Meter timeout / the device error / No reason
    state_reason TEXT,                         -- set only when the state is not a device reading
    PRIMARY KEY (gwid, serial)
);
CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mode TEXT NOT NULL,
    started_ms INTEGER NOT NULL,
    ended_ms INTEGER,
    status TEXT NOT NULL DEFAULT 'open'
);
CREATE TABLE IF NOT EXISTS device_meters (
    gwid TEXT NOT NULL,
    serial TEXT NOT NULL,
    model TEXT,
    read_ms INTEGER,
    run_id INTEGER,
    PRIMARY KEY (gwid, serial)
);
CREATE TABLE IF NOT EXISTS scan_ids (
    gwid TEXT PRIMARY KEY,
    last_ms INTEGER,
    last_run INTEGER,
    answered INTEGER,
    detail TEXT
);
CREATE TABLE IF NOT EXISTS broker_seen (
    gwid TEXT PRIMARY KEY,
    first_ms INTEGER,
    last_ms INTEGER,
    msgs INTEGER,
    leaf TEXT
);
CREATE TABLE IF NOT EXISTS device_pull (
    gwid TEXT PRIMARY KEY,
    last_ms INTEGER,
    last_run INTEGER,
    result TEXT,
    detail TEXT,
    meters INTEGER
);
CREATE TABLE IF NOT EXISTS gateway_checks (
    run_id INTEGER NOT NULL,
    gwid TEXT NOT NULL,
    ts_ms INTEGER,
    result TEXT,
    detail TEXT,
    rtt_ms INTEGER,
    PRIMARY KEY (run_id, gwid)
);
CREATE TABLE IF NOT EXISTS meter_checks (
    run_id INTEGER NOT NULL,
    gwid TEXT NOT NULL,
    serial TEXT NOT NULL,
    ts_ms INTEGER,
    result TEXT,
    detail TEXT,
    rtt_ms INTEGER,
    PRIMARY KEY (run_id, gwid, serial)
);
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts_ms INTEGER NOT NULL,
    gwid TEXT,
    serial TEXT,
    kind TEXT NOT NULL,
    detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_meters_result ON meters (last_result);
"""


def now_ms():
    return int(time.time() * 1000)


def stamp(ms=None):
    return datetime.fromtimestamp((ms or now_ms()) / 1000.0).isoformat(timespec='seconds')


class Store:
    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        self.db = sqlite3.connect(path, check_same_thread=False, timeout=30)
        self.db.execute('PRAGMA journal_mode=WAL')
        self.db.execute('PRAGMA synchronous=NORMAL')
        self.db.executescript(SCHEMA)
        self._migrate()
        self.db.commit()

    def _migrate(self):
        have = {r[1] for r in self.db.execute('PRAGMA table_info(meters)')}
        for col, typ in (('last_err', 'TEXT'), ('last_rqid', 'INTEGER'), ('last_attempt', 'INTEGER'),
                         ('state', 'TEXT'), ('state_reason', 'TEXT')):
            if col not in have:
                self.db.execute('ALTER TABLE meters ADD COLUMN %s %s' % (col, typ))

    def ex(self, sql, args=()):
        with self.lock:
            cur = self.db.execute(sql, args)
            self.db.commit()
            return cur

    def many(self, sql, rows):
        with self.lock:
            self.db.executemany(sql, rows)
            self.db.commit()

    def one(self, sql, args=()):
        with self.lock:
            return self.db.execute(sql, args).fetchone()

    def all(self, sql, args=()):
        with self.lock:
            return self.db.execute(sql, args).fetchall()


# ---------------------------------------------------------------------------
# config, fleet list, seed
# ---------------------------------------------------------------------------

MAX_CONCURRENCY = 500

DEFAULTS = {
    'broker': '',
    'port': 1883,
    'username': '',
    'password': '',
    'topic_prefix': 'xlabs/gw',
    'gateways_file': 'gateways.txt',
    'broker_seen_file': 'broker-seen.json',
    'scan_progress_file': 'scan-progress.json',
    'scan_fleet_file': 'fleet-scanned.txt',
    'fleet_state_file': 'fleet-state.json',
    'new_items_file': 'new_items.txt',
    'meter_map_file': '',
    'fleet_source_url': '',
    'fleet_sheet_dir': '',
    'fleet_sheet_name': 'legacy-modems.xlsx',
    'fleet_new_modems_name': 'new-modems.csv',
    'fleet_sheet_lookback_days': 30,
    'fleet_source_csv': 'daily-report-fleet.csv',
    'fleet_source_file': 'fleet-sheet-latest.csv',
    'fleet_range_max': 1450,
    'state_db': 'xlabs_night_job_state.db',
    'seed_file': 'xlabs_night_job_seed.json',
    'attempts': 3,
    'timeouts_seconds': [8, 12, 20],
    'meter_timeouts_seconds': [12, 12, 12],
    'concurrency': 20,
    'max_publish_fail_rate': 0.10,
    'max_disconnects': 3,
    'client_id_prefix': 'xlabs-night-job',
}


def load_config(path):
    cfg = dict(DEFAULTS)
    if path and os.path.exists(path):
        with open(path, encoding='utf-8') as f:
            cfg.update(json.load(f))
    # measured on this broker: 600 concurrent conversations clean, 700 the first
    # publish failures. 500 is the chosen width; nothing above it is allowed.
    try:
        cfg['concurrency'] = min(int(cfg.get('concurrency') or 20), MAX_CONCURRENCY)
    except (TypeError, ValueError):
        cfg['concurrency'] = 20
    cfg['username'] = os.environ.get('MQTT_USER') or cfg.get('username') or ''
    cfg['password'] = os.environ.get('MQTT_PASS') or cfg.get('password') or ''
    for key in ('gateways_file', 'state_db', 'seed_file', 'meter_map_file', 'new_items_file',
                'fleet_source_csv', 'fleet_source_file', 'fleet_sheet_dir'):
        if cfg.get(key) and not os.path.isabs(cfg[key]):
            cfg[key] = os.path.join(SCRIPT_DIR, cfg[key])
    return cfg


GATEWAY_NAME_RE = re.compile(r'^XL\d{5}_[A-Z0-9]+$')


def _local(tag):
    return tag.rsplit('}', 1)[-1]


def sheet_gateway_names(path):
    """Gateway names from a Daily Report sheet. Reads .csv and .xlsx (the workbook
    the app exports); no third-party packages, so it runs wherever the job runs."""
    names = []
    low = path.lower()
    if low.endswith('.xlsx') or low.endswith('.xlsm'):
        import zipfile
        import xml.etree.ElementTree as ET
        with zipfile.ZipFile(path) as z:
            shared = []
            if 'xl/sharedStrings.xml' in z.namelist():
                root = ET.fromstring(z.read('xl/sharedStrings.xml'))
                for si in root:
                    shared.append(''.join(t.text or '' for t in si.iter()
                                          if _local(t.tag) == 't'))
            sheets = sorted(n for n in z.namelist() if n.startswith('xl/worksheets/sheet'))
            for sheet in sheets:
                root = ET.fromstring(z.read(sheet))
                for c in root.iter():
                    if _local(c.tag) != 'c':
                        continue
                    t = c.get('t')
                    v = None
                    for kid in c:
                        if _local(kid.tag) == 'v':
                            v = kid.text
                        elif _local(kid.tag) == 'is':
                            v = ''.join(x.text or '' for x in kid.iter()
                                        if _local(x.tag) == 't')
                    if v is None:
                        continue
                    if t == 's':
                        try:
                            v = shared[int(v)]
                        except (ValueError, IndexError):
                            continue
                    v = (v or '').strip().upper()
                    if GATEWAY_NAME_RE.match(v):
                        names.append(v)
    else:
        import csv
        with open(path, encoding='utf-8-sig') as f:
            rdr = csv.reader(f)
            head = next(rdr, [])
            cols = [i for i, h in enumerate(head)
                    if (h or '').strip().lower() in ('gateway_name', 'gateway', 'name',
                                                     'gateway name (modem)', 'gateway name')]
            for row in rdr:
                vals = [row[i] for i in cols if i < len(row)] if cols else row
                for v in vals:
                    v = (v or '').strip().upper()
                    if GATEWAY_NAME_RE.match(v):
                        names.append(v)
    return names


def _num(gwid):
    d = ''.join(c for c in gwid.split('_')[0] if c.isdigit())
    return int(d) if d else 0


def build_fleet_ids_from_names(names, out_path, range_max=1450, source_label='sheet'):
    """Write the id list: every number 1..range_max, plus the sheet ids above
    range_max. Written to a temp file and moved into place, so a bad sheet can
    never leave a half-written list behind."""
    ids = {'XL%05d_4GR4' % n for n in range(1, range_max + 1)}
    # sheet ids above the range, and any sheet id inside the range whose model
    # suffix is not the default: the list follows the sheet
    ids |= {g for g in names if _num(g) > range_max or not g.endswith('_4GR4')}
    ordered = sorted(ids, key=lambda i: (_num(i), i))
    tmp = out_path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write('# xLabs fleet ids: every number 1..%d, plus the sheet ids above %d.\n'
                % (range_max, range_max))
        f.write('# rebuilt from %s at the start of this run.\n' % source_label)
        for i in ordered:
            f.write(i + '\n')
    os.replace(tmp, out_path)
    return len(ordered)


def build_fleet_ids(src_csv, out_path, range_max=1450):
    """Rebuild the id list from a Daily Report sheet file (.csv or .xlsx)."""
    return build_fleet_ids_from_names(sheet_gateway_names(src_csv), out_path, range_max,
                                      source_label=src_csv)


def resolve_fleet_sheet(cfg, today=None):
    """The newest Daily Report workbook the app has stored: today's date folder
    first, then back through the earlier ones. Returns (path, detail) or
    (None, reason)."""
    import datetime
    root = (cfg.get('fleet_sheet_dir') or '').strip()
    if not root:
        return None, 'no fleet_sheet_dir configured'
    # fullest first: the -all workbook holds the whole fleet for the day, the plain
    # workbook is often only a slice. The -all file is looked for across the whole
    # window before the plain one is used, so a full sheet beats a thin one.
    names = [n.strip() for n in str(cfg.get('fleet_sheet_names') or '').split(',') if n.strip()]
    if not names:
        all_name = (cfg.get('fleet_sheet_name_all') or '').strip()
        names = ([all_name] if all_name else []) + [(cfg.get('fleet_sheet_name') or 'legacy-modems.xlsx').strip()]
    days = int(cfg.get('fleet_sheet_lookback_days') or 30)
    base = datetime.date.today() if today is None else today
    for name in names:
        for back in range(0, max(1, days) + 1):
            day = base - datetime.timedelta(days=back)
            cand = os.path.join(root, day.strftime('%Y-%m-%d'), name)
            if os.path.isfile(cand):
                if back == 0:
                    return cand, "today's sheet %s" % cand
                return cand, 'sheet %s (%d day%s old)' % (cand, back, '' if back == 1 else 's')
    return None, 'no %s under %s for the last %d day%s' % (' or '.join(names), root, days,
                                                           '' if days == 1 else 's')


def build_fleet_ids_exact(ids, out_path, source_label='scan'):
    """Write the list exactly as given: the fleet is what the broker answered, plus whatever was added since.
    No synthetic 1..N block, so nothing that never answers is asked again."""
    ordered = sorted({str(i).strip().upper() for i in ids if str(i).strip()},
                     key=lambda i: (_num(i), i))
    tmp = out_path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write('# xLabs fleet ids: %s.\n' % source_label)
        for i in ordered:
            f.write(i + '\n')
    os.replace(tmp, out_path)
    return len(ordered)


def refresh_fleet_list(cfg, timeout=30, today=None):
    """Rebuild the id list from the current Daily Report sheet at the start of a run.

    The sheet comes from fleet_source_url when that is set (fetched now), otherwise
    from fleet_source_csv on disk. Returns (built, how, detail): built is the id
    count when the list was rebuilt, or None when it was not, in which case the
    existing list is kept and the reason is returned so the caller can say so out
    loud. A stale list is never silent."""
    out_path = cfg['gateways_file']
    range_max = int(cfg['fleet_range_max']) if str(cfg.get('fleet_range_max') or '').strip() != '' else 1450
    # 'list' (owner decision 2026-12-08): the walk list is fleet-ids.txt exactly as it stands. Nothing rebuilds
    # it: no 1..N range block, no sheet, no scan. It only changes when a modem is added to it on purpose.
    if str(cfg.get('fleet_mode') or '') == 'list':
        n = 0
        try:
            with open(out_path, encoding='utf-8-sig') as f:
                n = len([l for l in f if l.strip() and not l.startswith('#')])
        except Exception:
            return None, 'fallback', 'no fleet list at %s' % out_path
        return None, 'kept', 'the walk list is %s as it stands (%d ids): nothing rebuilds it' % (out_path, n)
    # the fleet comes from what the broker answered, not from a sheet
    if str(cfg.get('fleet_mode') or '') == 'scan':
        ids = []
        scan_file = cfg.get('fleet_scan_file') or 'fleet-scanned.txt'
        if os.path.exists(scan_file):
            with open(scan_file, encoding='utf-8') as f:
                ids += [l.strip() for l in f if l.strip() and not l.startswith('#')]
        if not ids:
            return None, 'fallback', 'no scan result at %s yet' % scan_file
        import datetime
        nday = (today or datetime.date.today()).strftime('%Y-%m-%d')
        ndir = (cfg.get('fleet_new_modems_dir') or '').strip()
        if ndir:
            nfp = os.path.join(ndir, nday, cfg.get('fleet_new_modems_name') or 'new-modems.csv')
            try:
                ids += sheet_gateway_names(nfp)
            except Exception:
                pass
        floor = max(1, range_max // 2)
        if len(ids) < floor:
            return None, 'fallback', 'scan list has only %d ids, under the %d a real fleet has' % (len(ids), floor)
        n = build_fleet_ids_exact(ids, out_path, source_label='the broker scan + new modems of %s' % nday)
        return n, 'built', 'from the scan: %d answered ids, %d after adding new modems, %d in the list' % (
            len(ids) - 0, len(ids), n)
    url = (cfg.get('fleet_source_url') or '').strip()
    src = None
    how = ''
    if url:
        import urllib.request
        dest = cfg['fleet_source_file']
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'xlabs-night-job'})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                body = r.read()
                ctype = (r.headers.get('Content-Type') or '').lower()
            if not body:
                raise ValueError('empty response')
            path_part = url.lower().split('?')[0]
            if 'xlsx' in ctype or path_part.endswith(('.xlsx', '.xlsm')):
                dest = os.path.splitext(dest)[0] + '.xlsx'
            elif path_part.endswith('.csv') or 'csv' in ctype:
                dest = os.path.splitext(dest)[0] + '.csv'
            with open(dest, 'wb') as f:
                f.write(body)
            src, how = dest, 'fetched from %s' % url
        except Exception as exc:
            return None, 'fallback', 'fetch of %s failed (%s)' % (url, exc)
    elif cfg.get('fleet_sheet_dir'):
        src, detail = resolve_fleet_sheet(cfg, today=today)
        if src is None:
            return None, 'fallback', detail
        how = 'read from %s' % detail
    elif cfg.get('fleet_source_csv'):
        if not os.path.exists(cfg['fleet_source_csv']):
            return None, 'fallback', 'fleet sheet %s is missing' % cfg['fleet_source_csv']
        src, how = cfg['fleet_source_csv'], 'read from %s' % cfg['fleet_source_csv']
    else:
        return None, 'fallback', 'no fleet_source_url or fleet_source_csv configured'
    try:
        names = sheet_gateway_names(src)
    except Exception as exc:
        return None, 'fallback', 'sheet %s could not be read (%s)' % (src, exc)
    floor = max(1, range_max // 2)
    if len(names) < floor:
        return None, 'fallback', ('sheet %s gave only %d gateway names, under the %d a real '
                                  'Daily Report has' % (src, len(names), floor))
    # a modem that was added today is in the day's new-modems file, not in the Daily Report sheet yet:
    # the fleet has to carry it from the day it appears, or it is never checked at all
    new_path, new_names = '', []
    try:
        ndir = (cfg.get('fleet_new_modems_dir') or '').strip()
        if ndir:
            import datetime
            nday = (today or datetime.date.today()).strftime('%Y-%m-%d')
            new_path = os.path.join(ndir, nday, cfg.get('fleet_new_modems_name') or 'new-modems.csv')
        else:
            new_path = os.path.join(os.path.dirname(src) or '.', cfg.get('fleet_new_modems_name') or 'new-modems.csv')
        if os.path.isfile(new_path):
            new_names = sheet_gateway_names(new_path)
    except Exception:
        new_names = []
    merged = list(dict.fromkeys(list(names) + list(new_names)))
    label = src + (' + ' + os.path.basename(new_path) if new_names else '')
    n = build_fleet_ids_from_names(merged, out_path, range_max, source_label=label)
    return n, 'built', '%s: %d gateway names (%d of them from %s), %d ids' % (
        how, len(merged), len(new_names), os.path.basename(new_path) or 'new modems', n)


def read_fleet(path):
    """Gateway ids, one per line. Also accepts XL00001-XL01000 ranges and bare numbers."""
    ids, seen = [], set()
    if not path or not os.path.exists(path):
        return ids
    with open(path, encoding='utf-8-sig') as f:
        for raw in f:
            line = raw.strip()
            if not line or line.startswith('#'):
                continue
            if line.upper().startswith('XL'):
                if line not in seen:
                    seen.add(line)
                    ids.append(line)
                continue
            for part in line.replace(',', ' ').split():
                if '-' in part and part.count('-') == 1:
                    a, b = part.split('-')
                    if a.isdigit() and b.isdigit():
                        for n in range(int(a), int(b) + 1):
                            gw = 'XL%05d' % n
                            if gw not in seen:
                                seen.add(gw)
                                ids.append(gw)
                    continue
                if part.isdigit():
                    gw = 'XL%05d' % int(part)
                    if gw not in seen:
                        seen.add(gw)
                        ids.append(gw)
    return ids


def seed_state(store, cfg):
    """Load the seed file into an empty state database so the first daily run works."""
    path = cfg.get('seed_file')
    if not path or not os.path.exists(path):
        return 0, 0
    if store.one('SELECT count(*) FROM meters')[0] or store.one('SELECT count(*) FROM gateways')[0]:
        return 0, 0
    with open(path, encoding='utf-8') as f:
        data = json.load(f)
    ts = now_ms()
    store.many('INSERT OR REPLACE INTO gateways (gwid, status, checked_ms, note) VALUES (?,?,?,?)',
               [(g['gwid'], g.get('status') if g.get('status') in ('online', 'offline') else 'unknown', ts, 'from seed')
                for g in data.get('gateways', [])])
    store.many('INSERT OR REPLACE INTO meters (gwid, serial, model, first_seen_ms, last_seen_ms, '
               'last_result, last_result_ms, last_detail, last_err) VALUES (?,?,?,?,?,?,?,?,?)',
               [(m['gwid'], str(m['serial']), m.get('model'), ts, ts,
                 m.get('last_result'), ts, m.get('last_detail'),
                 m.get('last_detail') if m.get('last_result') == 'error' else None)
                for m in data.get('meters', [])])
    return len(data.get('gateways', [])), len(data.get('meters', []))


# ---------------------------------------------------------------------------
# the job
# ---------------------------------------------------------------------------

class Job:
    def __init__(self, cfg, store, run_id):
        self.cfg = cfg
        self.store = store
        self.run_id = run_id
        self.prefix = cfg['topic_prefix']
        self.replies = {}
        self.reply_lock = threading.Lock()
        self.connected = threading.Event()
        self.client = None
        self.pub_ok = 0
        self.pub_fail = 0
        self.disconnects = 0
        self.abort_reason = None
        self.lock = threading.Lock()
        self.gateways_done = 0
        self.meters_done = 0
        self.list_refresh = None
        self.strict_no_model = False
        self.pulled = 0
        self.pulled_ok = 0
        self.meters_found = 0
        self.meters_with_model = 0
        self.pull_progress = {}
        # a field run has to stop inside its window: past this ms nothing new is started
        self.deadline_ms = None

    def past_deadline(self):
        if self.deadline_ms and now_ms() >= self.deadline_ms:
            if not self.abort_reason:
                self.abort_reason = 'deadline reached: the window closed before the list was finished'
            return True
        return False

    # ---- connection ----
    def connect(self):
        cid = '%s-%06d' % (self.cfg.get('client_id_prefix', 'xlabs-night-job'),
                           random.randint(0, 999999))
        try:
            c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=cid,
                            clean_session=True, protocol=mqtt.MQTTv311)
        except (AttributeError, TypeError):
            c = mqtt.Client(client_id=cid, clean_session=True, protocol=mqtt.MQTTv311)
        if self.cfg.get('username'):
            c.username_pw_set(self.cfg['username'], self.cfg['password'])
        c.on_connect = self._on_connect
        c.on_message = self._on_message
        c.on_disconnect = self._on_disconnect
        c.connect(self.cfg['broker'], int(self.cfg.get('port', 1883)), keepalive=60)
        c.loop_start()
        self.client = c
        if not self.connected.wait(20):
            raise RuntimeError('the broker did not confirm the connection')
        return c

    def _on_connect(self, c, u, flags, rc, properties=None):
        if getattr(rc, 'value', rc) != 0:
            return
        c.subscribe('%s/+/rsp' % self.prefix, qos=1)
        c.subscribe('%s/+/readings' % self.prefix, qos=1)
        self.connected.set()

    def _on_disconnect(self, c, u, *args):
        # paho 1.x passes rc; paho 2.x passes (disconnect_flags, reason_code, properties)
        self.connected.clear()
        code = None
        for a in args:
            if hasattr(a, 'value') or isinstance(a, int):
                code = getattr(a, 'value', a)
                break
        if code not in (0, None):
            self.disconnects += 1

    def _on_message(self, c, u, msg):
        parts = msg.topic.split('/')
        if len(parts) < 4:
            return
        gwid, leaf = parts[2], parts[3]
        body = msg.payload.decode('utf-8', 'replace')
        try:
            d = json.loads(body)
        except Exception:
            return
        if leaf == 'rsp':
            with self.reply_lock:
                ev = self.replies.get((gwid, d.get('rqid')))
            if ev is not None:
                ev[0] = body
                ev[1].set()
            return
        if leaf != 'readings':
            return
        # passive readings are evidence of life, never a command
        ts = now_ms()
        self.store.ex(
            'INSERT INTO gateways (gwid, status, checked_ms) VALUES (?,?,?) '
            "ON CONFLICT(gwid) DO UPDATE SET status=CASE WHEN gateways.status='unknown' "
            "THEN 'online' ELSE gateways.status END", (gwid, 'online', ts))
        serial, model = d.get('msr'), d.get('mt')
        if serial in (None, 0, ''):
            return
        self.store.ex(
            'INSERT INTO meters (gwid, serial, model, first_seen_ms, last_seen_ms) VALUES (?,?,?,?,?) '
            'ON CONFLICT(gwid, serial) DO UPDATE SET last_seen_ms=excluded.last_seen_ms, '
            'model=COALESCE(excluded.model, meters.model)', (gwid, str(serial), model, ts, ts))

    # ---- publishing, always through the guard ----
    def publish(self, topic, payload):
        check_publish(topic, payload, self.prefix)
        body = json.dumps(payload, separators=(',', ':'))
        info = self.client.publish(topic, body, qos=1)
        try:
            info.wait_for_publish(timeout=8)
        except Exception:
            pass
        ok = bool(info.is_published())
        with self.lock:
            if ok:
                self.pub_ok += 1
            else:
                self.pub_fail += 1
            total = self.pub_ok + self.pub_fail
            if total >= 25 and self.pub_fail / total > self.cfg['max_publish_fail_rate']:
                self.abort_reason = 'publish failure rate %.0f%%' % (100.0 * self.pub_fail / total)
            if self.disconnects > self.cfg['max_disconnects']:
                self.abort_reason = 'the broker disconnected us %d times' % self.disconnects
        return ok

    def request(self, gwid, leaf, payload, timeout_s):
        key = (gwid, payload['rqid'])
        ev = [None, threading.Event()]
        with self.reply_lock:
            self.replies[key] = ev
        try:
            t0 = time.time()
            if not self.publish('%s/%s/%s' % (self.prefix, gwid, leaf), payload):
                return None, None
            if not ev[1].wait(timeout_s):
                return None, None
            return ev[0], time.time() - t0
        finally:
            with self.reply_lock:
                self.replies.pop(key, None)

    def timeout_plan(self, kind='gateway'):
        if kind == 'meter':
            plan = list(self.cfg.get('meter_timeouts_seconds') or [12])
        else:
            plan = list(self.cfg.get('timeouts_seconds') or [12])
        return plan or [12]

    # ---- one gateway ----
    def check_gateway(self, gwid, attempts, want_meter_list):
        if self.abort_reason:
            return
        plan = self.timeout_plan()
        result, detail, rtt_ms = 'timeout', '', None
        answered = False
        for attempt in range(1, attempts + 1):
            if self.abort_reason:
                return
            timeout = plan[min(attempt - 1, len(plan) - 1)]
            body, rtt = self.request(gwid, 'cmd', build_info(gwid), timeout)
            self.store.ex('UPDATE gateways SET attempts=? WHERE gwid=?', (attempt, gwid))
            if body:
                answered = True
                result = 'online'
                detail = 'info reply on attempt %d' % attempt
                rtt_ms = int(rtt * 1000)
                self.store.ex('UPDATE gateways SET status=?, info_json=?, reply_ms=?, checked_ms=?, '
                              'note=? WHERE gwid=?', ('online', body, rtt_ms, now_ms(), detail, gwid))
                break
            detail = 'no reply to attempt %d of %d' % (attempt, attempts)
        if not answered:
            result = 'offline'
            self.store.ex('UPDATE gateways SET status=?, checked_ms=?, note=? WHERE gwid=?',
                          ('offline', now_ms(), detail, gwid))
        self.store.ex('INSERT OR REPLACE INTO gateway_checks (run_id, gwid, ts_ms, result, detail, rtt_ms) '
                      'VALUES (?,?,?,?,?,?)', (self.run_id, gwid, now_ms(), result, detail, rtt_ms))
        with self.lock:
            self.gateways_done += 1
        if answered and want_meter_list:
            self.read_meter_list(gwid, attempts)

    def read_meter_list(self, gwid, attempts, force=False):
        """Ask the modem for its own meter list: a read/config carrying an empty meter list, nothing to write.
        force=True re-reads a list we already hold, so the model a read uses can never come from a stale list."""
        if not force and self.store.one('SELECT count(*) FROM meters WHERE gwid=?', (gwid,))[0]:
            return None
        plan = self.timeout_plan()
        for attempt in range(1, attempts + 1):
            if self.abort_reason:
                return
            timeout = plan[min(attempt - 1, len(plan) - 1)]
            body, rtt = self.request(gwid, 'config', build_meter_list_read(gwid), timeout)
            if not body:
                continue
            try:
                cfg = json.loads(body).get('config') or {}
            except Exception:
                continue
            ts = now_ms()
            rows = [(gwid, str(m['serial']), m.get('model'), ts, ts)
                    for m in (cfg.get('meters') or []) if m.get('serial') not in (None, 0)]
            if rows:
                self.store.many('INSERT INTO meters (gwid, serial, model, first_seen_ms, last_seen_ms) '
                                'VALUES (?,?,?,?,?) ON CONFLICT(gwid, serial) DO UPDATE SET '
                                'model=COALESCE(excluded.model, meters.model)', rows)
                # the device's own list, kept as it was reported: this is the source for meters and models
                self.store.many('INSERT INTO device_meters (gwid, serial, model, read_ms, run_id) '
                                'VALUES (?,?,?,?,?) ON CONFLICT(gwid, serial) DO UPDATE SET '
                                'model=COALESCE(excluded.model, device_meters.model), '
                                'read_ms=excluded.read_ms, run_id=excluded.run_id',
                                [(g, se, mo, ts, self.run_id) for g, se, mo, _a, _b in rows])
            if rows:
                # the modem's list is the truth, but only when it carries meters: a meter it no longer
                # reports is no longer on that modem
                self.store.ex('DELETE FROM device_meters WHERE gwid=? AND run_id<>?', (gwid, self.run_id))
            # an explicit empty list is "not known", not "no meters": nothing is deleted for it, so a modem
            # that answers with an empty config can never wipe a list we already hold
            self.store.ex('INSERT INTO events (ts_ms, gwid, kind, detail) VALUES (?,?,?,?)',
                          (ts, gwid, 'meter_list',
                           '%d meters' % len(rows) if rows else 'empty meter list, nothing deleted'))
            return len(rows)
        return None

    def refresh_meter_lists(self, gwids, attempts):
        """Read the modem's own meter list for these gateways, one attempt each, nothing new after the
        deadline: this is where the model that goes in mt comes from, never the sheet."""
        asked, answered = 0, 0
        for gwid in gwids:
            if self.abort_reason or self.past_deadline():
                break
            asked += 1
            if self.read_meter_list(gwid, attempts, force=True) is not None:
                answered += 1
        self.list_refresh = {'gateways_to_ask': len(gwids), 'gateways_asked': asked,
                             'gateways_answered': answered}
        print('meter list refresh: %d gateways asked, %d answered, one attempt each' % (asked, answered),
              flush=True)

    # ---- one meter ----
    def check_meter(self, gwid, serial, model, attempts):
        if self.abort_reason:
            return
        if self.strict_no_model:
            # the model comes from the modem's own list first, then from what the run was handed
            if not str(model or '').strip():
                row = self.store.one('SELECT model FROM meters WHERE gwid=? AND serial=?',
                                     (gwid, str(serial)))
                model = (row[0] if row else None) or ''
            if not str(model or '').strip():
                # a meter the run was handed with no model: the modem's own list, read this run, is the model
                row = self.store.one('SELECT model FROM device_meters WHERE gwid=? AND serial=?',
                                     (gwid, str(serial)))
                model = (row[0] if row else None) or ''
            if not str(model or '').strip():
                # no model for this meter in the modem's own list or anywhere else. A model is not needed to
                # ask: the read carries mt:'' and the device answers by serial. Ask anyway and keep the model
                # unknown; never put a model in that the device did not give.
                model = ''
        plan = self.timeout_plan('meter')
        result, detail, rtt_ms = 'timeout', '', None
        err, rqid, state = None, None, 'Meter timeout'
        for attempt in range(1, attempts + 1):
            if self.abort_reason:
                return
            timeout = plan[min(attempt - 1, len(plan) - 1)]
            payload = build_meter_read(gwid, serial, model)
            rqid = payload.get('rqid')
            body, rtt = self.request(gwid, 'cmd', payload, timeout)
            if not body:
                result = 'timeout'
                detail = 'no reply to attempt %d of %d' % (attempt, attempts)
                continue
            try:
                d = json.loads(body)
            except Exception:
                d = {}
            rtt_ms = int(rtt * 1000)
            if d.get('st') == 'ok':
                result, detail, state = 'answered', '', 'Online'
                err = None
                break
            if d.get('st') == 'error':
                err = d.get('err') or 'error'
                result, detail, state = 'error', err, err
                rqid = d.get('rqid', rqid)
                continue
            result, detail, state = 'odd_reply', body[:160], 'Unexpected reply'
        ts = now_ms()
        self.store.ex('INSERT OR REPLACE INTO meter_checks (run_id, gwid, serial, ts_ms, result, detail, '
                      'rtt_ms) VALUES (?,?,?,?,?,?,?)',
                      (self.run_id, gwid, str(serial), ts, result, detail, rtt_ms))
        self.store.ex('UPDATE meters SET last_result=?, last_result_ms=?, last_detail=?, last_seen_ms=?, '
                      'last_err=?, last_rqid=?, last_attempt=?, state=?, state_reason=NULL '
                      'WHERE gwid=? AND serial=?',
                      (result, ts, detail, ts, err, rqid, attempt, state, gwid, str(serial)))
        with self.lock:
            self.meters_done += 1

    def mark_offline_gateway_meters(self, gwids, run_id):
        """Every meter of a modem that is offline is a problem by definition: no read is sent."""
        n = 0
        for gwid in gwids:
            rows = self.store.all('SELECT serial FROM meters WHERE gwid=?', (gwid,))
            for (serial,) in rows:
                self.store.ex('UPDATE meters SET last_result=?, state=?, state_reason=?, '
                              'last_result_ms=?, last_detail=? WHERE gwid=? AND serial=?',
                              ('modem_offline', 'No reason', 'modem is offline', now_ms(),
                               'modem is offline', gwid, str(serial)))
                n += 1
        print('offline modems: %d meters recorded as problems, reason "modem is offline", no read sent'
              % n, flush=True)
        return n

    # ---- phases ----
    def run_gateway_phase(self, gwids, attempts, want_meter_list, label):
        todo = [g for g in gwids
                if not self.store.one('SELECT 1 FROM gateway_checks WHERE run_id=? AND gwid=?',
                                      (self.run_id, g))]
        print('%s: %d gateways, %d already done this run, %d to go'
              % (label, len(gwids), len(gwids) - len(todo), len(todo)), flush=True)
        if not todo:
            return
        queue, qlock = list(todo), threading.Lock()
        before = self.gateways_done

        def worker():
            while not self.abort_reason and not self.past_deadline():
                with qlock:
                    if not queue:
                        return
                    gwid = queue.pop(0)
                self.check_gateway(gwid, attempts, want_meter_list)

        with ThreadPoolExecutor(max_workers=int(self.cfg['concurrency'])) as pool:
            list(pool.map(lambda _: worker(), range(int(self.cfg['concurrency']))))
        print('%s: done, %d gateways checked' % (label, self.gateways_done - before), flush=True)

    def run_meter_phase(self, items, attempts, label):
        per_gw = {}
        for gwid, serial, model in items:
            if self.store.one('SELECT 1 FROM meter_checks WHERE run_id=? AND gwid=? AND serial=?',
                              (self.run_id, gwid, str(serial))):
                continue
            per_gw.setdefault(gwid, []).append((serial, model))
        total = sum(len(v) for v in per_gw.values())
        print('%s: %d meters on %d gateways to go' % (label, total, len(per_gw)), flush=True)
        if not total:
            return
        queue, qlock = list(per_gw.items()), threading.Lock()
        before = self.meters_done

        def worker():
            while not self.abort_reason and not self.past_deadline():
                with qlock:
                    if not queue:
                        return
                    gwid, meters = queue.pop(0)
                for serial, model in meters:
                    if self.abort_reason or self.past_deadline():
                        return
                    self.check_meter(gwid, serial, model, attempts)

        with ThreadPoolExecutor(max_workers=int(self.cfg['concurrency'])) as pool:
            list(pool.map(lambda _: worker(), range(int(self.cfg['concurrency']))))
        print('%s: done, %d meters checked' % (label, self.meters_done - before), flush=True)


# ---------------------------------------------------------------------------
# selection and readout
# ---------------------------------------------------------------------------

def gateway_rows(store, statuses=None):
    sql = 'SELECT gwid, status FROM gateways'
    args = ()
    if statuses:
        sql += ' WHERE status IN (%s)' % ','.join('?' * len(statuses))
        args = tuple(statuses)
    return store.all(sql + ' ORDER BY gwid', args)


def meters_of(store, gwids=None):
    if gwids is None:
        return store.all('SELECT gwid, serial, model FROM meters ORDER BY gwid, serial')
    out = []
    for i in range(0, len(gwids), 500):
        chunk = gwids[i:i + 500]
        out.extend(store.all('SELECT gwid, serial, model FROM meters WHERE gwid IN (%s) '
                             'ORDER BY gwid, serial' % ','.join('?' * len(chunk)), tuple(chunk)))
    return out


HANDSHAKE = 'handshake'


def is_handshake(detail):
    return bool(detail) and HANDSHAKE in str(detail).lower()


def problem_meters(store, gwids=None, include_handshake=False, include_never_read=False):
    """Meters that came back as problems.

    Meters of an offline modem are not here: they were never read and cannot be.
    Handshake failures are set aside unless include_handshake is set (the full run).
    A meter never read at all is not a problem that came back, so the nightly run leaves
    it alone unless include_never_read is set (the full run reads every meter anyway).
    """
    if include_never_read:
        sql = ("SELECT gwid, serial, model FROM meters WHERE (last_result IS NULL "
               "OR (last_result <> 'answered' AND last_result <> 'modem_offline'))")
    else:
        sql = ("SELECT gwid, serial, model FROM meters WHERE (last_result IS NOT NULL "
               "AND last_result <> 'answered' AND last_result <> 'modem_offline')")
    if not include_handshake:
        sql += " AND (last_err IS NULL OR lower(last_err) NOT LIKE '%%handshake%%')"

    rows = store.all(sql + ' ORDER BY gwid, serial')
    if gwids is None:
        return rows
    keep = set(gwids)
    return [r for r in rows if r[0] in keep]


def read_new_items(path):
    """The day's new meters and modems, one per line: `gwid serial` or `gwid` alone.

    A gwid alone means a new modem: its meter list is read, then its meters.
    Blank lines and # comments are ignored. A missing file is not an error.
    """
    if not path or not os.path.exists(path):
        return []
    out = []
    with open(path, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            parts = line.replace(',', ' ').replace('\t', ' ').split()
            gwid = parts[0]
            serial = parts[1] if len(parts) > 1 else None
            model = ' '.join(parts[2:]) or None
            out.append((gwid, serial, model))
    return out


def load_meter_map(store, path):
    """Meter lists we hold from outside the broker (the meter sheet), one per line:
    `gwid,serial[,model]`. Only fills meters we have no row for; never overwrites a reading.
    A missing file is not an error."""
    if not path or not os.path.exists(path):
        return 0
    rows = []
    with open(path, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            parts = [x.strip() for x in line.split(',')]
            if len(parts) < 2 or not parts[0] or not parts[1]:
                continue
            rows.append((parts[0], parts[1], parts[2] if len(parts) > 2 and parts[2] else None))
    if rows:
        store.many('INSERT OR IGNORE INTO meters (gwid, serial, model) VALUES (?,?,?)', rows)
    return len(rows)


def read_field_targets(path):
    """The list the app builds for a field run: the day's offline modems and every problem meter, one entry each."""
    if not path or not os.path.exists(path):
        return None
    try:
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
    except Exception:
        return None
    gws = {str(g).strip() for g in (data.get('gateways') or []) if str(g).strip()}
    mtrs, seen = [], set()
    for m in (data.get('meters') or []):
        g = str(m.get('gwid') or '').strip()
        s = str(m.get('serial') or '').strip()
        if not g or not s or (g, s) in seen:
            continue
        seen.add((g, s))
        mtrs.append((g, s, m.get('model') or None))
    return {'generated_at': str(data.get('generated_at') or ''), 'gateways': sorted(gws),
            'meters': mtrs, 'deadline_ms': data.get('deadline_ms'),
            'window_start_ms': data.get('window_start_ms')}


def scan_ids_for(cfg, args):
    """The id shape the broker actually uses: prefix + zero-padded number + suffix, the same shape every id in the
    fleet list and the one gateway the broker showed outside it both have."""
    pre = getattr(args, 'scan_prefix', '') or cfg.get('scan_prefix') or 'XL'
    suf = getattr(args, 'scan_suffix', None)
    if suf is None:
        suf = cfg.get('scan_suffix', '_4GR4')
    digits = int(getattr(args, 'scan_digits', 0) or cfg.get('scan_digits') or 5)
    first = int(getattr(args, 'scan_from', 0) or cfg.get('scan_from') or 1)
    last = int(getattr(args, 'scan_to', 0) or cfg.get('scan_to') or 2000)
    return ['%s%0*d%s' % (pre, digits, i, suf) for i in range(first, last + 1)]


def run_summary(cfg, store, args):
    """Read-only tally of one run: how many modems and meters ended in each result, with the reasons grouped.
    Nothing is published and nothing is written; this only reads what the run recorded."""
    run_id = (os.environ.get('SUMMARY_RUN') or '').strip()
    if not run_id:
        row = store.one('SELECT id FROM runs ORDER BY id DESC LIMIT 1')
        run_id = str(row[0]) if row else ''
    rcols = [c[1] for c in store.all('PRAGMA table_info(runs)')]
    rrow = store.all('SELECT * FROM runs WHERE CAST(id AS TEXT)=?', (run_id,))
    run = dict(zip(rcols, rrow[0])) if rrow else None
    g = store.all('SELECT result, count(*) FROM gateway_checks WHERE CAST(run_id AS TEXT)=? GROUP BY result ORDER BY 2 DESC', (run_id,))
    gd = store.all("SELECT result, substr(coalesce(detail,''),1,70), count(*) FROM gateway_checks "
                   'WHERE CAST(run_id AS TEXT)=? GROUP BY 1,2 ORDER BY 3 DESC LIMIT 15', (run_id,))
    m = store.all('SELECT result, count(*) FROM meter_checks WHERE CAST(run_id AS TEXT)=? GROUP BY result ORDER BY 2 DESC', (run_id,))
    md = store.all("SELECT result, substr(coalesce(detail,''),1,70), count(*) FROM meter_checks "
                   'WHERE CAST(run_id AS TEXT)=? GROUP BY 1,2 ORDER BY 3 DESC LIMIT 15', (run_id,))
    ms = store.all('SELECT count(*), count(DISTINCT gwid) FROM meter_checks WHERE CAST(run_id AS TEXT)=?', (run_id,))
    print(json.dumps({'run': run, 'gateways_by_result': g, 'gateway_reasons': gd,
                      'meters_by_result': m, 'meter_reasons': md,
                      'meters_asked': ms[0][0] if ms else 0,
                      'meter_gateways': ms[0][1] if ms else 0,
                      'recent_runs': store.all('SELECT id, typeof(id), mode, status FROM runs ORDER BY rowid DESC LIMIT 4')}, ensure_ascii=False))
    return 0


def probe_reply_line(gwid, body, rtt):
    """One line for a probe's meter-list read: the round trip when the device answered, NO REPLY when it did not.
    A silent device has no round-trip time at all, so a missing reply is never formatted as a number."""
    if not body:
        return 'probe %s: NO REPLY' % gwid
    return 'probe %s: reply after %.2fs' % (gwid, rtt or 0.0)


def probe_meter_line(gwid, serial, mt, body, rtt):
    """The same line for the single meter read a probe can do, so a dead meter reads as NO REPLY too."""
    if not body:
        return 'meter read %s/%s mt=%r: NO REPLY' % (gwid, serial, mt)
    return 'meter read %s/%s mt=%r: reply after %.2fs' % (gwid, serial, mt, rtt or 0.0)


def run_probe(cfg, store, args):
    """One gateway, one meter-list read: print exactly what the device replies, so a missing meter list can be
    seen instead of guessed. Read-only: a read/config carrying an empty meter list, nothing written."""
    gwid = (getattr(args, 'only_gateways', '') or '').split(',')[0].strip()
    if not gwid:
        print('probe needs --only-gateways <gwid>', file=sys.stderr)
        return 2
    run_id = open_run(store, 'probe', resume=False)
    job = Job(cfg, store, run_id)
    try:
        job.connect()
    except Exception as e:
        print('cannot reach the broker: %s' % e, file=sys.stderr, flush=True)
        return 2
    try:
        body, rtt = job.request(gwid, 'config', build_meter_list_read(gwid), 15)
        print(probe_reply_line(gwid, body, rtt), flush=True)
        print('raw: %s' % (json.dumps(body, ensure_ascii=False)[:1500] if body else 'NO REPLY'), flush=True)
        n = job.read_meter_list(gwid, 1, force=True)
        serial = (os.environ.get('PROBE_SERIAL') or '').strip()
        if serial:
            mt = (os.environ.get('PROBE_MT') or '').strip()
            body2, rtt2 = job.request(gwid, 'cmd', build_meter_read(gwid, serial, mt), 15)
            print(probe_meter_line(gwid, serial, mt, body2, rtt2), flush=True)
            print('raw meter: %s' % (json.dumps(body2, ensure_ascii=False)[:1200] if body2 else 'NO REPLY'), flush=True)
        print('meter list rows stored: %s' % n, flush=True)
        rows = store.all('SELECT serial, model FROM device_meters WHERE gwid=? ORDER BY serial LIMIT 10', (gwid,))
        print('device_meters: %s' % (rows,), flush=True)
    finally:
        try:
            job.client.loop_stop(); job.client.disconnect()
        except Exception:
            pass
        try:
            close_run(store, run_id, 'probe done')
        except Exception:
            pass
    return 0


def run_scan(cfg, store, args):
    """Ask every possible gateway id for its info and keep whoever answers, so the fleet list comes from the broker
    itself instead of any sheet. Only the read-only info command is sent: nothing is written to a device.
    Batched and resumable: an id scanned today is skipped, so the whole range can be covered in batches."""
    all_ids = scan_ids_for(cfg, args)
    day_start = int(args.day_start_ms or 0)
    scanned = {g for (g,) in store.all('SELECT gwid FROM scan_ids WHERE last_ms>=?', (day_start,))}
    todo = [g for g in all_ids if g not in scanned]
    batch = todo[:int(args.batch or 0) or len(todo)]
    known = int(store.one('SELECT count(*) FROM scan_ids WHERE answered=1')[0] or 0)
    print('gateway scan: ids %d, already scanned today %d, left %d, this batch %d, known answered %d'
          % (len(all_ids), len(scanned), len(todo), len(batch), known), flush=True)
    if not batch:
        print('gateway scan: every id in the range has been scanned today', flush=True)
        return 0
    run_id = open_run(store, 'scan', resume=False)
    job = Job(cfg, store, run_id)
    job.deadline_ms = int(args.deadline_ms) if args.deadline_ms else None
    started = time.time()
    progress_path = cfg.get('scan_progress_file') or 'scan-progress.json'
    state = {'asked': 0, 'answered': 0}
    lock = threading.Lock()

    def write_progress(st):
        rep = {'at': stamp(), 'run_id': run_id, 'state': st, 'ids': len(all_ids),
               'already_scanned_today': len(scanned), 'left_before_batch': len(todo), 'batch': len(batch),
               'asked': state['asked'], 'answered': state['answered'],
               'deadline_ms': job.deadline_ms,
               'minutes': round((time.time() - started) / 60.0, 1)}
        try:
            with open(progress_path + '.part', 'w', encoding='utf-8') as f:
                json.dump(rep, f, ensure_ascii=False, indent=1)
            os.replace(progress_path + '.part', progress_path)
        except Exception:
            pass

    write_progress('running')
    try:
        try:
            job.connect()
        except Exception as e:
            print('cannot reach the broker: %s' % e, file=sys.stderr, flush=True)
            store.ex('UPDATE runs SET ended_ms=?, status=? WHERE id=?', (now_ms(), 'aborted', run_id))
            write_progress('failed')
            return 2
        store.many('INSERT OR IGNORE INTO gateways (gwid, status) VALUES (?,?)', [(g, 'unknown') for g in batch])
        queue, qlock = list(batch), threading.Lock()

        def one(gwid):
            if job.abort_reason or job.past_deadline():
                return
            job.check_gateway(gwid, 1, False)
            row = store.one('SELECT status FROM gateways WHERE gwid=?', (gwid,))
            ok = 1 if row and row[0] == 'online' else 0
            store.ex('INSERT INTO scan_ids (gwid, last_ms, last_run, answered, detail) VALUES (?,?,?,?,?) '
                     'ON CONFLICT(gwid) DO UPDATE SET last_ms=excluded.last_ms, last_run=excluded.last_run, '
                     'answered=excluded.answered, detail=excluded.detail',
                     (gwid, now_ms(), run_id, ok, 'info reply' if ok else 'no reply'))
            with lock:
                state['asked'] += 1
                state['answered'] += ok
                if state['asked'] % 50 == 0:
                    write_progress('running')

        def worker():
            while not job.abort_reason and not job.past_deadline():
                with qlock:
                    if not queue:
                        return
                    gwid = queue.pop(0)
                one(gwid)

        n_workers = min(int(cfg['concurrency']), len(batch))
        with ThreadPoolExecutor(max_workers=n_workers) as pool:
            list(pool.map(lambda _: worker(), range(n_workers)))
        store.ex('UPDATE runs SET ended_ms=?, status=? WHERE id=?',
                 (now_ms(), 'aborted' if job.abort_reason else 'done', run_id))
    finally:
        try:
            job.client.loop_stop()
            job.client.disconnect()
        except Exception:
            pass
    answered = [g for (g,) in store.all('SELECT gwid FROM scan_ids WHERE answered=1 ORDER BY gwid')]
    fleet_out = cfg.get('scan_fleet_file') or 'fleet-scanned.txt'
    try:
        with open(fleet_out + '.part', 'w', encoding='utf-8') as f:
            f.write('\n'.join(answered) + '\n')
        os.replace(fleet_out + '.part', fleet_out)
    except Exception:
        pass
    rep = {'mode': 'scan', 'generated_at': stamp(), 'run_id': run_id,
           'server_run_id': (os.environ.get('NIGHT_RUN_ID') or None),
           'ids': len(all_ids), 'already_scanned_today': len(scanned), 'batch': len(batch),
           'asked': state['asked'], 'answered': state['answered'],
           'answered_total': len(answered), 'fleet_file': fleet_out,
           'stopped': job.abort_reason or 'finished the batch',
           'minutes': round((time.time() - started) / 60.0, 1)}
    if args.report:
        with open(args.report + '.json', 'w', encoding='utf-8') as f:
            json.dump(rep, f, ensure_ascii=False, indent=1)
    write_progress('done')
    print('gateway scan done (run %d): asked %d, answered %d, %d answered ids known in total, stopped: %s (%.1f minutes)'
          % (run_id, state['asked'], state['answered'], len(answered), rep['stopped'], rep['minutes']), flush=True)
    return 0


def run_discover(cfg, store, args):
    """Listen on the broker and record which gateways actually publish, so the modem list can come from the
    broker itself instead of any sheet. Read-only: this mode never publishes a single message."""
    prefix = cfg.get('topic_prefix', 'xlabs/gw')
    secs = int(getattr(args, 'listen_seconds', 0) or 600)
    fleet = read_fleet(cfg.get('gateways_file'))
    seen = {}
    state = {'connected': False, 'rc': None}

    def on_connect(c, u, flags, rc, properties=None):
        state['rc'] = getattr(rc, 'value', rc)
        if state['rc'] == 0:
            c.subscribe('%s/+/readings' % prefix, qos=0)
            c.subscribe('%s/+/rsp' % prefix, qos=0)
            state['connected'] = True

    def on_message(c, u, msg):
        parts = msg.topic.split('/')
        if len(parts) < 4:
            return
        gwid, leaf = parts[2], parts[3]
        ts = now_ms()
        rec = seen.get(gwid)
        if rec is None:
            seen[gwid] = [ts, ts, 1, leaf]
        else:
            rec[1] = ts
            rec[2] += 1

    cid = '%s-disc-%06d' % (cfg.get('client_id_prefix', 'xlabs-night-job'), random.randint(0, 999999))
    try:
        c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=cid, clean_session=True,
                        protocol=mqtt.MQTTv311)
    except (AttributeError, TypeError):
        c = mqtt.Client(client_id=cid, clean_session=True, protocol=mqtt.MQTTv311)
    if cfg.get('username'):
        c.username_pw_set(cfg['username'], cfg['password'])
    c.on_connect = on_connect
    c.on_message = on_message
    c.connect(cfg['broker'], int(cfg.get('port', 1883)), keepalive=60)
    c.loop_start()
    started = time.time()
    while time.time() - started < secs:
        time.sleep(1)
        if state['rc'] not in (0, None):
            break
    c.loop_stop()
    try:
        c.disconnect()
    except Exception:
        pass
    if state['rc'] not in (0, None):
        print('the broker refused the connection (rc=%s): check MQTT_USER and MQTT_PASS'
              % state['rc'], file=sys.stderr, flush=True)
        return 2
    store.many('INSERT INTO broker_seen (gwid, first_ms, last_ms, msgs, leaf) VALUES (?,?,?,?,?) '
               'ON CONFLICT(gwid) DO UPDATE SET last_ms=excluded.last_ms, msgs=broker_seen.msgs+excluded.msgs',
               [(g, r[0], r[1], r[2], r[3]) for g, r in seen.items()])
    gws = sorted(seen)
    fleet_set = set(fleet)
    in_fleet = [g for g in gws if g in fleet_set]
    outside = [g for g in gws if g not in fleet_set]
    missing = [g for g in fleet if g not in seen]
    rep = {'mode': 'discover', 'generated_at': stamp(), 'minutes': round((time.time() - started) / 60.0, 1),
           'listened_seconds': secs, 'broker': cfg.get('broker'), 'prefix': prefix,
           'fleet': len(fleet), 'seen': len(gws), 'seen_in_fleet': len(in_fleet),
           'seen_not_in_fleet': len(outside), 'fleet_never_seen': len(missing),
           'messages': sum(r[2] for r in seen.values()),
           'not_in_fleet': outside[:200], 'never_seen': missing[:200]}
    out = cfg.get('broker_seen_file') or 'broker-seen.json'
    try:
        with open(out + '.part', 'w', encoding='utf-8') as f:
            json.dump(rep, f, ensure_ascii=False, indent=1)
        os.replace(out + '.part', out)
    except Exception:
        pass
    print('broker listen %d s: %d gateways seen, %d of them in the fleet list, %d outside it, %d fleet ids never seen'
          % (secs, len(gws), len(in_fleet), len(outside), len(missing)), flush=True)
    return 0


def run_pull(cfg, store, args):
    """Read every modem's own meter list and keep what the device reports: serial, model, the gateway and the time.
    Batched and resumable: a gateway already read today is skipped, so the whole fleet can be covered in batches
    and no batch repeats another's work. Nothing here comes from a sheet."""
    fleet = read_fleet(cfg.get('gateways_file'))
    if not fleet:
        print('no fleet list: nothing to pull', file=sys.stderr)
        return 2
    store.many('INSERT OR IGNORE INTO gateways (gwid, status) VALUES (?,?)', [(g, 'unknown') for g in fleet])
    day_start = int(args.day_start_ms or 0)
    done_today = {g for (g,) in store.all('SELECT gwid FROM device_pull WHERE last_ms>=?', (day_start,))}
    todo = [g for g in fleet if g not in done_today]
    batch = todo[:int(args.batch or 0) or len(todo)]
    print('device pull: fleet %d, already read today %d, left %d, this batch %d'
          % (len(fleet), len(done_today), len(todo), len(batch)), flush=True)
    if not batch:
        print('device pull: every gateway has been read today, nothing left', flush=True)
        return 0
    run_id = open_run(store, 'pull', resume=False)
    job = Job(cfg, store, run_id)
    job.deadline_ms = int(args.deadline_ms) if args.deadline_ms else None
    started = time.time()
    progress_path = cfg.get('pull_progress_file') or 'pull-progress.json'

    def write_progress(state):
        job.pull_progress = {'at': stamp(), 'run_id': run_id, 'state': state,
                             'fleet': len(fleet), 'already_read_today': len(done_today),
                             'left_before_batch': len(todo), 'batch': len(batch),
                             'gateways_read': job.pulled, 'gateways_answered': job.pulled_ok,
                             'meters_found': job.meters_found, 'meters_with_model': job.meters_with_model,
                             'deadline_ms': job.deadline_ms,
                             'minutes': round((time.time() - started) / 60.0, 1)}
        try:
            with open(progress_path + '.part', 'w', encoding='utf-8') as f:
                json.dump(job.pull_progress, f, ensure_ascii=False, indent=1)
            os.replace(progress_path + '.part', progress_path)
        except Exception:
            pass

    write_progress('running')
    try:
        try:
            job.connect()
        except Exception as e:
            print('cannot reach the broker: %s' % e, file=sys.stderr, flush=True)
            store.ex('UPDATE runs SET ended_ms=?, status=? WHERE id=?', (now_ms(), 'aborted', run_id))
            write_progress('failed')
            return 2
        print('connected to %s' % cfg['broker'], flush=True)

        def pull_one(gwid):
            if job.abort_reason or job.past_deadline():
                return
            n = job.read_meter_list(gwid, 1, force=True)
            ts = now_ms()
            found, with_model = 0, 0
            if n is not None:
                row = store.one("SELECT count(*), count(NULLIF(TRIM(model), '')) FROM device_meters "
                                "WHERE gwid=?", (gwid,))
                found, with_model = int(row[0] or 0), int(row[1] or 0)
            store.ex('INSERT INTO device_pull (gwid, last_ms, last_run, result, detail, meters) '
                     'VALUES (?,?,?,?,?,?) ON CONFLICT(gwid) DO UPDATE SET last_ms=excluded.last_ms, '
                     'last_run=excluded.last_run, result=excluded.result, detail=excluded.detail, '
                     'meters=excluded.meters',
                     (gwid, ts, run_id, 'answered' if n is not None else 'no_reply',
                      '' if n is not None else 'no reply to one attempt', found))
            with job.lock:
                job.pulled += 1
                if n is not None:
                    job.pulled_ok += 1
                    job.meters_found += found
                    job.meters_with_model += with_model
                if job.pulled % 20 == 0:
                    write_progress('running')

        queue, qlock = list(batch), threading.Lock()

        def worker():
            while not job.abort_reason and not job.past_deadline():
                with qlock:
                    if not queue:
                        return
                    gwid = queue.pop(0)
                pull_one(gwid)

        n_workers = min(int(cfg['concurrency']), len(batch))
        with ThreadPoolExecutor(max_workers=n_workers) as pool:
            list(pool.map(lambda _: worker(), range(n_workers)))
        store.ex('UPDATE runs SET ended_ms=?, status=? WHERE id=?',
                 (now_ms(), 'aborted' if job.abort_reason else 'done', run_id))
    finally:
        try:
            job.client.loop_stop()
            job.client.disconnect()
        except Exception:
            pass
    rep = {'mode': 'pull', 'generated_at': stamp(), 'run_id': run_id,
           'server_run_id': (os.environ.get('NIGHT_RUN_ID') or None),
           'fleet': len(fleet), 'already_read_today': len(done_today), 'left_before_batch': len(todo),
           'batch': len(batch), 'gateways_read': job.pulled, 'gateways_answered': job.pulled_ok,
           'gateways_no_reply': job.pulled - job.pulled_ok,
           'meters_found': job.meters_found, 'meters_with_model': job.meters_with_model,
           'stopped': job.abort_reason or 'finished the batch',
           'minutes': round((time.time() - started) / 60.0, 1)}
    if args.report:
        with open(args.report + '.json', 'w', encoding='utf-8') as f:
            json.dump(rep, f, ensure_ascii=False, indent=1)
    write_progress('done')
    print('device pull done (run %d): %d/%d gateways read, %d answered, %d meters found, %d with a model, '
          'stopped: %s (%.1f minutes)'
          % (run_id, job.pulled, len(batch), job.pulled_ok, job.meters_found, job.meters_with_model,
             rep['stopped'], rep['minutes']), flush=True)
    return 0


def meters_missing_model(store, mtrs):
    """How many of the targeted meters have no model, from the store first and the target list second."""
    n = 0
    for gwid, serial, model in mtrs:
        row = store.one('SELECT model FROM meters WHERE gwid=? AND serial=?', (gwid, str(serial)))
        have = (row[0] if row else None) or model
        if not str(have or '').strip():
            n += 1
    return n


def field_gateways_without_model(store, mtrs, run_id):
    """The gateways whose targeted meters have no model, so their list is worth re-reading. A gateway that
    did not answer this run is left out: a modem that is not there has no list to read."""
    failed = {g for (g,) in store.all(
        "SELECT gwid FROM gateway_checks WHERE run_id=? AND result<>'online'", (run_id,))}
    need = []
    for gwid, serial, model in mtrs:
        if gwid in failed or gwid in need:
            continue
        row = store.one('SELECT model FROM meters WHERE gwid=? AND serial=?', (gwid, str(serial)))
        have = (row[0] if row else None) or model
        if not str(have or '').strip():
            need.append(gwid)
    return need


def run_field(cfg, store, args):
    """The field sweep: the day's offline modems and every problem meter, each touched once (the store refuses a
    second check in the same run), three attempts, and nothing new started after the window closes."""
    tpath = cfg.get('field_targets_file') or 'field-targets.json'
    targets = read_field_targets(tpath)
    if not targets:
        print('no %s: nothing to sweep' % tpath, file=sys.stderr)
        return 2
    gws, mtrs = targets['gateways'], targets['meters']
    print('field targets from %s (built %s): %d offline modems, %d problem meters'
          % (tpath, targets['generated_at'] or 'unknown',
             len(gws), len(mtrs)), flush=True)
    if not gws and not mtrs:
        print('field targets are empty: nothing to do', flush=True)
        return 0
    if gws:
        store.many('INSERT OR IGNORE INTO gateways (gwid, status) VALUES (?,?)',
                   [(g, 'unknown') for g in gws])
    run_id = open_run(store, 'field', resume=False)
    job = Job(cfg, store, run_id)
    job.deadline_ms = targets.get('deadline_ms')
    attempts = int(cfg['attempts'])
    started = time.time()
    try:
        try:
            job.connect()
        except Exception as e:
            print('cannot reach the broker: %s' % e, file=sys.stderr, flush=True)
            store.ex('UPDATE runs SET ended_ms=?, status=? WHERE id=?',
                     (now_ms(), 'aborted', run_id))
            return 2
        print('connected to %s' % cfg['broker'], flush=True)
        job.run_gateway_phase(gws, attempts, True, 'field phase 1, offline modems')
        # the model that goes in mt is the modem's own: refresh the list for the gateways whose targeted
        # meters have none, one attempt each, and never take a model from the sheet
        job.strict_no_model = True
        missing_before = meters_missing_model(store, mtrs)
        need = field_gateways_without_model(store, mtrs, run_id)
        if need:
            job.refresh_meter_lists(need, int(cfg.get('meter_list_attempts') or 1))
        missing_after = meters_missing_model(store, mtrs)
        job.run_meter_phase(mtrs, attempts, 'field phase 2, problem meters, three retries')
        store.ex('UPDATE runs SET ended_ms=?, status=? WHERE id=?',
                 (now_ms(), 'aborted' if job.abort_reason else 'done', run_id))
    finally:
        try:
            job.client.loop_stop()
            job.client.disconnect()
        except Exception:
            pass
    refresh = dict(job.list_refresh or {'gateways_to_ask': 0, 'gateways_asked': 0, 'gateways_answered': 0})
    refresh['meters_missing_model_before'] = missing_before
    refresh['meters_missing_model_after'] = missing_after
    refresh['meters_gained_model'] = max(0, missing_before - missing_after)
    no_model = store.one("SELECT count(*) FROM meter_checks WHERE run_id=? AND result='no_model'",
                         (run_id,))[0]
    asked_gw = store.one('SELECT count(*) FROM gateway_checks WHERE run_id=?', (run_id,))[0]
    asked_m = store.one('SELECT count(*) FROM meter_checks WHERE run_id=?', (run_id,))[0]
    answered_gw = store.one("SELECT count(*) FROM gateway_checks WHERE run_id=? AND result='online'",
                            (run_id,))[0]
    answered_m = store.one("SELECT count(*) FROM meter_checks WHERE run_id=? AND result='answered'",
                           (run_id,))[0]
    # what did not answer, grouped by the device's own words, so a run reports its failures and their kinds
    m_fail = {str(k): n for k, n in store.all(
        "SELECT COALESCE(NULLIF(TRIM(detail), ''), result) AS k, count(*) FROM meter_checks "
        "WHERE run_id=? AND result<>'answered' GROUP BY k ORDER BY 2 DESC", (run_id,))}
    g_fail = {str(k): n for k, n in store.all(
        "SELECT COALESCE(NULLIF(TRIM(detail), ''), result) AS k, count(*) FROM gateway_checks "
        "WHERE run_id=? AND result<>'online' GROUP BY k ORDER BY 2 DESC", (run_id,))}
    rep = {'mode': 'field', 'generated_at': stamp(),
           'run_id': run_id, 'server_run_id': (os.environ.get('NIGHT_RUN_ID') or None),
           'targets_gateways': len(gws), 'targets_meters': len(mtrs),
           'asked_gateways': asked_gw, 'asked_meters': asked_m,
           'answered_gateways': answered_gw, 'answered_meters': answered_m,
           'meter_failures': m_fail, 'gateway_failures': g_fail,
           'no_model_label': NO_MODEL_LABEL, 'meters_no_model': no_model,
           'meter_list_refresh': refresh,
           'still_problem': max(0, asked_m - answered_m),
           'window_start_ms': targets.get('window_start_ms'), 'deadline_ms': job.deadline_ms,
           'stopped': job.abort_reason or 'finished the list',
           'minutes': round((time.time() - started) / 60.0, 1),
           'published': job.pub_ok, 'failed': job.pub_fail, 'disconnects': job.disconnects}
    if args.report:
        with open(args.report + '.json', 'w', encoding='utf-8') as f:
            json.dump(rep, f, ensure_ascii=False, indent=1)
    print('field done (run %d): %d/%d modems asked, %d/%d meters asked, %d answered, stopped: %s (%.1f minutes)'
          % (run_id, asked_gw, len(gws), asked_m, len(mtrs), answered_m, rep['stopped'], rep['minutes']),
          flush=True)
    return 0



# ---------------------------------------------------------------------------
# survey: the whole chain, broker -> modems -> meters -> the dashboard's fleet file
# ---------------------------------------------------------------------------

def _gw_num(g):
    m = re.search(r'(\d+)', str(g))
    return (int(m.group(1)) if m else 10 ** 9, str(g))


def survey_fleet_ids(cfg, store):
    """Every modem the broker is known to carry: the live fleet list, every id that answered a scan, every id
    heard on the broker. Nothing comes from a sheet."""
    seen, ids = set(), []

    def add(g):
        g = str(g or '').strip()
        if g and g not in seen:
            seen.add(g)
            ids.append(g)

    for g in read_fleet(cfg.get('gateways_file')):
        add(g)
    for (g,) in store.all('SELECT gwid FROM scan_ids WHERE answered=1'):
        add(g)
    for (g,) in store.all('SELECT gwid FROM broker_seen'):
        add(g)
    # a scan only finds modems that answer, so a modem that went offline would silently leave the list. Every
    # modem this state ever held stays in the fleet (it is asked, and shown offline if it does not answer).
    for (g,) in store.all('SELECT gwid FROM gateways'):
        add(g)
    for (g,) in store.all('SELECT DISTINCT gwid FROM device_meters'):
        add(g)
    try:
        with open(cfg.get('seed_file') or '', encoding='utf-8') as f:
            for g in (json.load(f).get('gateways') or []):
                add(g.get('gwid'))
    except Exception:
        pass
    return sorted(ids, key=_gw_num)


def dedupe_fleet_state(gateways, b):
    """One serial is one meter. A serial listed on two modems is kept once, in its best state (online, then
    problem, then never_read), and the buckets are recounted from what is kept."""
    rank = {'online': 3, 'problem': 2, 'never_read': 1}
    best = {}
    for gi, g in enumerate(gateways):
        for mi, m in enumerate(g['meters']):
            k = str(m['serial'])
            if k not in best or rank.get(m['state'], 0) > rank.get(best[k][2]['state'], 0):
                best[k] = (gi, mi, m)
    keep = {(gi, mi) for gi, mi, _ in best.values()}
    dropped = 0
    nb = {x: 0 for x in b}
    for gi, g in enumerate(gateways):
        kept = [m for mi, m in enumerate(g['meters']) if (gi, mi) in keep]
        dropped += len(g['meters']) - len(kept)
        g['meters'] = kept
        for m in kept:
            if m['state'] == 'online':
                nb['online'] += 1
            elif m['state'] == 'problem':
                nb['meter_problem'] += 1
            else:
                nb['never_read'] += 1
                e = m.get('error') or ''
                if e == 'modem is offline':
                    nb['modem_offline'] += 1
                elif e == 'meter list not read':
                    nb['list_not_read'] += 1
                else:
                    nb['not_read_in_run'] += 1
    nb['duplicate_serials'] = dropped
    return nb


def build_fleet_state(store, run_id, fleet, list_state):
    """The record the dashboard ingests (POST /api/fleet-state shape), built only from what this run asked the
    broker, the modems and the meters. One meter, one state:
      online      the meter answered the read with st ok
      problem     the modem is online and the meter did not answer; the error is the device's own words
                  (or 'Meter timeout' when nothing came back)
      never_read  the meter was not asked: its modem is offline ('modem is offline'), the modem's list could not
                  be read ('meter list not read'), or the run stopped before this meter ('not read in this run')
    list_state: gwid -> True (list read this run) / False (modem online, list not read)."""
    checked = {g: st for g, st in store.all('SELECT gwid, status FROM gateways')}
    gateways, b = [], {'online': 0, 'meter_problem': 0, 'never_read': 0, 'modem_offline': 0,
                       'list_not_read': 0, 'not_read_in_run': 0}
    for gwid in fleet:
        status = 'online' if checked.get(gwid) == 'online' else 'offline'
        meters = []
        if status == 'offline':
            rows = store.all('SELECT serial, model FROM device_meters WHERE gwid=? ORDER BY serial', (gwid,)) \
                or store.all('SELECT serial, model FROM meters WHERE gwid=? ORDER BY serial', (gwid,))
            for serial, model in rows:
                meters.append({'serial': str(serial), 'model': model, 'state': 'never_read',
                               'error': 'modem is offline'})
                b['modem_offline'] += 1
                b['never_read'] += 1
        elif list_state.get(gwid):
            rows = store.all('SELECT dm.serial, dm.model, mc.result, mt.state, mt.last_err FROM device_meters dm '
                             'LEFT JOIN meter_checks mc ON mc.run_id=? AND mc.gwid=dm.gwid AND mc.serial=dm.serial '
                             'LEFT JOIN meters mt ON mt.gwid=dm.gwid AND mt.serial=dm.serial '
                             'WHERE dm.gwid=? AND dm.run_id=? ORDER BY dm.serial', (run_id, gwid, run_id))
            for serial, model, result, mstate, err in rows:
                if result == 'answered':
                    meters.append({'serial': str(serial), 'model': model, 'state': 'online', 'error': ''})
                    b['online'] += 1
                elif result is None:
                    meters.append({'serial': str(serial), 'model': model, 'state': 'never_read',
                                   'error': 'not read in this run'})
                    b['never_read'] += 1
                    b['not_read_in_run'] += 1
                else:
                    meters.append({'serial': str(serial), 'model': model, 'state': 'problem',
                                   'error': err or mstate or 'Meter timeout'})
                    b['meter_problem'] += 1
        else:
            rows = store.all('SELECT serial, model FROM device_meters WHERE gwid=? ORDER BY serial', (gwid,))
            for serial, model in rows:
                meters.append({'serial': str(serial), 'model': model, 'state': 'never_read',
                               'error': 'meter list not read'})
                b['never_read'] += 1
                b['list_not_read'] += 1
        gateways.append({'gwid': gwid, 'status': status, 'meters': meters})
    b = dedupe_fleet_state(gateways, b)
    return {'generated_at': stamp(), 'source': 'broker survey run %s' % run_id,
            'complete': True, 'gateways': gateways, 'buckets': b}


def run_survey(cfg, store, args):
    """The whole chain the owner asked for, read-only, in one run:
      0. (optional) scan the id range so modems new on the broker join the fleet
      1. ask every modem on the broker whether it is online (info), with retries
      2. every online modem reports its own meter list: serial and model, straight from the device
      3. every meter in those lists is read with its own model: it answers (online) or the device's words say why not
      4. a modem that did not answer is offline, and its meters are not asked: they are listed as 'modem is offline'
    Output: fleet-state.json, the exact record /api/fleet-state ingests. A run that stopped early writes
    fleet-state.partial.json instead, so half a survey can never replace a whole one on the dashboard."""
    import copy
    if getattr(args, 'scan_first', False):
        sargs = copy.copy(args)
        sargs.report = None
        print('survey step 0: scanning the id range for new modems', flush=True)
        run_scan(cfg, store, sargs)
    fleet = survey_fleet_ids(cfg, store)
    if args.only_gateways:
        only = {g.strip() for g in args.only_gateways.split(',') if g.strip()}
        fleet = [g for g in fleet if g in only] or sorted(only, key=_gw_num)
    if not fleet:
        print('survey: no modems known (fleet list empty and nothing scanned)', file=sys.stderr)
        return 2
    store.many('INSERT OR IGNORE INTO gateways (gwid, status) VALUES (?,?)', [(g, 'unknown') for g in fleet])
    run_id = open_run(store, 'survey', resume=False)
    job = Job(cfg, store, run_id)
    job.deadline_ms = int(args.deadline_ms) if args.deadline_ms else None
    job.strict_no_model = True
    attempts = int(cfg['attempts'])
    started = time.time()
    list_state = {}
    try:
        try:
            job.connect()
        except Exception as e:
            print('cannot reach the broker: %s' % e, file=sys.stderr, flush=True)
            store.ex('UPDATE runs SET ended_ms=?, status=? WHERE id=?', (now_ms(), 'aborted', run_id))
            return 2
        print('connected to %s, %d modems to check' % (cfg['broker'], len(fleet)), flush=True)
        # 1. modems: online or offline (no meter list yet, it is read in step 2 so the answer is this run's own)
        job.run_gateway_phase(fleet, attempts, False, 'survey 1, every modem on the broker')
        online = [g for g, st in gateway_rows(store, ('online',)) if g in set(fleet)]
        # 2. each online modem reports its own meter list, serial and model
        def pull_list(gwid):
            if job.abort_reason or job.past_deadline():
                return
            n = job.read_meter_list(gwid, attempts, force=True)
            list_state[gwid] = n is not None
        queue, qlock = list(online), threading.Lock()

        def lworker():
            while not job.abort_reason and not job.past_deadline():
                with qlock:
                    if not queue:
                        return
                    gwid = queue.pop(0)
                pull_list(gwid)
        n_workers = max(1, min(int(cfg['concurrency']), len(online)))
        with ThreadPoolExecutor(max_workers=n_workers) as pool:
            list(pool.map(lambda _: lworker(), range(n_workers)))
        print('survey 2: meter lists read from %d of %d online modems' %
              (sum(1 for v in list_state.values() if v), len(online)), flush=True)
        # 3. every meter of those lists, read with the model the modem itself reported
        items = []
        for gwid in online:
            if list_state.get(gwid):
                items.extend(store.all('SELECT gwid, serial, model FROM device_meters WHERE gwid=? AND run_id=? '
                                       'ORDER BY serial', (gwid, run_id)))
        job.run_meter_phase(items, attempts, 'survey 3, every meter of every online modem')
        store.ex('UPDATE runs SET ended_ms=?, status=? WHERE id=?',
                 (now_ms(), 'aborted' if job.abort_reason else 'done', run_id))
    finally:
        try:
            job.client.loop_stop()
            job.client.disconnect()
        except Exception:
            pass
    st = build_fleet_state(store, run_id, fleet, list_state)
    n_on = sum(1 for g in st['gateways'] if g['status'] == 'online')
    # a run that stopped early, or that saw no modem at all (the broker, not the fleet, is the problem), is never
    # allowed to replace the last whole survey
    complete = not job.abort_reason and not job.past_deadline() and n_on > 0
    st['complete'] = complete
    st['stopped'] = job.abort_reason or ('finished' if complete else 'no modem answered')
    out = cfg.get('fleet_state_file') or 'fleet-state.json'
    target = out if complete else (out[:-5] if out.endswith('.json') else out) + '.partial.json'
    with open(target + '.part', 'w', encoding='utf-8') as f:
        json.dump(st, f, ensure_ascii=False)
    os.replace(target + '.part', target)
    b = st['buckets']
    rep = {'mode': 'survey', 'generated_at': st['generated_at'], 'run_id': run_id,
           'server_run_id': (os.environ.get('NIGHT_RUN_ID') or None), 'complete': complete,
           'modems_total': len(st['gateways']), 'modems_online': n_on,
           'modems_offline': len(st['gateways']) - n_on,
           'online_modems_list_not_read': sum(1 for g in st['gateways']
                                              if g['status'] == 'online' and not list_state.get(g['gwid'])),
           'meters_online': b['online'], 'meters_problem': b['meter_problem'],
           'meters_never_read': b['never_read'], 'meters_modem_offline': b['modem_offline'],
           'meter_problem_reasons': {str(k): n for k, n in store.all(
               "SELECT COALESCE(NULLIF(TRIM(last_err),''), state, 'Meter timeout') k, count(*) FROM meters "
               "WHERE last_result IS NOT NULL AND last_result NOT IN ('answered','modem_offline') "
               "AND (gwid, serial) IN (SELECT gwid, serial FROM meter_checks WHERE run_id=?) GROUP BY k ORDER BY 2 DESC",
               (run_id,))},
           'stopped': st['stopped'], 'file': target,
           'minutes': round((time.time() - started) / 60.0, 1),
           'published': job.pub_ok, 'failed': job.pub_fail, 'disconnects': job.disconnects}
    if args.report:
        with open(args.report + '.json', 'w', encoding='utf-8') as f:
            json.dump(rep, f, ensure_ascii=False, indent=1)
    print('survey done (run %d): %d modems, %d online, %d offline | meters: %d online, %d problem, %d never read '
          '(%d of them because their modem is offline) | %s -> %s (%.1f minutes)'
          % (run_id, rep['modems_total'], n_on, rep['modems_offline'], b['online'], b['meter_problem'],
             b['never_read'], b['modem_offline'], 'WHOLE' if complete else 'PARTIAL, not for the dashboard',
             target, rep['minutes']), flush=True)
    return 0



def build_fleet_state_from_store(store, fleet):
    """The same dashboard record as build_fleet_state, but from the latest known result of every modem and meter in
    the state, so a nightly retry that touched only part of the fleet still produces the whole picture."""
    status_of = {g: st for g, st in store.all('SELECT gwid, status FROM gateways')}
    meters_of_gw = {}
    for gwid, serial, model, result, mstate, err in store.all(
            'SELECT dm.gwid, dm.serial, dm.model, mt.last_result, mt.state, mt.last_err FROM device_meters dm '
            'LEFT JOIN meters mt ON mt.gwid=dm.gwid AND mt.serial=dm.serial ORDER BY dm.gwid, dm.serial'):
        meters_of_gw.setdefault(gwid, []).append((serial, model, result, mstate, err))
    gateways, b = [], {'online': 0, 'meter_problem': 0, 'never_read': 0, 'modem_offline': 0,
                       'list_not_read': 0, 'not_read_in_run': 0}
    for gwid in fleet:
        status = 'online' if status_of.get(gwid) == 'online' else 'offline'
        meters = []
        for serial, model, result, mstate, err in meters_of_gw.get(gwid, []):
            if status == 'offline':
                meters.append({'serial': str(serial), 'model': model, 'state': 'never_read', 'error': 'modem is offline'})
                b['modem_offline'] += 1
                b['never_read'] += 1
            elif result == 'answered':
                meters.append({'serial': str(serial), 'model': model, 'state': 'online', 'error': ''})
                b['online'] += 1
            elif result is None or result == 'modem_offline':
                meters.append({'serial': str(serial), 'model': model, 'state': 'never_read', 'error': 'not read yet'})
                b['never_read'] += 1
                b['not_read_in_run'] += 1
            else:
                meters.append({'serial': str(serial), 'model': model, 'state': 'problem',
                               'error': err or mstate or 'Meter timeout'})
                b['meter_problem'] += 1
        gateways.append({'gwid': gwid, 'status': status, 'meters': meters})
    b = dedupe_fleet_state(gateways, b)
    return {'generated_at': stamp(), 'complete': True, 'gateways': gateways, 'buckets': b}


def run_nightly(cfg, store, args):
    """The 21:00 run. Read-only, and it touches exactly this, all of it, not one chosen meter:
      1. what is new: modems that appeared on the broker since the last survey, plus new_items.txt
      2. every modem currently offline is asked again (3 tries)
      3. every modem that is online now has its own meter list read, and all its meters are read
      4. every meter that did not answer on an online modem is read again (3 tries), handshake failures included
    Then the dashboard record is rebuilt from the whole state, so the screen shows the full fleet."""
    import copy
    known_before = {g for g, st in store.all('SELECT gwid, status FROM gateways') if st in ('online', 'offline')}
    if getattr(args, 'scan_first', False):
        sargs = copy.copy(args)
        sargs.report = None
        print('nightly step 0: scanning the id range for new modems', flush=True)
        run_scan(cfg, store, sargs)
    new_items = read_new_items(cfg.get('new_items_file'))
    store.many('INSERT OR IGNORE INTO gateways (gwid, status) VALUES (?,?)', [(g, 'unknown') for g in {x[0] for x in new_items}])
    fleet = survey_fleet_ids(cfg, store)
    if not fleet:
        print('nightly: no modems known', file=sys.stderr)
        return 2
    store.many('INSERT OR IGNORE INTO gateways (gwid, status) VALUES (?,?)', [(g, 'unknown') for g in fleet])
    new_gws = [g for g in fleet if g not in known_before]
    new_gws += [g for g in sorted({x[0] for x in new_items}) if g not in new_gws]
    offline = [g for g, st in gateway_rows(store, ('offline',)) if g in set(fleet)]
    targets = list(dict.fromkeys(new_gws + offline))
    print('nightly: %d modems in the fleet, %d new, %d offline to ask again' % (len(fleet), len(new_gws), len(offline)),
          flush=True)
    run_id = open_run(store, 'nightly', resume=False)
    job = Job(cfg, store, run_id)
    job.deadline_ms = int(args.deadline_ms) if args.deadline_ms else None
    job.strict_no_model = True
    attempts = int(cfg['attempts'])
    started = time.time()
    try:
        try:
            job.connect()
        except Exception as e:
            print('cannot reach the broker: %s' % e, file=sys.stderr, flush=True)
            store.ex('UPDATE runs SET ended_ms=?, status=? WHERE id=?', (now_ms(), 'aborted', run_id))
            return 2
        print('connected to %s' % cfg['broker'], flush=True)
        job.run_gateway_phase(targets, attempts, False, 'nightly 1, new and offline modems')
        came_online = [g for g in targets if (store.one('SELECT status FROM gateways WHERE gwid=?', (g,)) or [''])[0] == 'online']
        # the modem's own list, read fresh, for every modem that is online now and was new or offline
        queue, qlock = list(came_online), threading.Lock()

        def worker():
            while not job.abort_reason and not job.past_deadline():
                with qlock:
                    if not queue:
                        return
                    gwid = queue.pop(0)
                job.read_meter_list(gwid, attempts, force=True)
        n_workers = max(1, min(int(cfg['concurrency']), len(came_online)))
        with ThreadPoolExecutor(max_workers=n_workers) as pool:
            list(pool.map(lambda _: worker(), range(n_workers)))
        items = []
        for gwid in came_online:
            items.extend(store.all('SELECT gwid, serial, model FROM meters WHERE gwid=? ORDER BY serial', (gwid,)))
        items += [(g, s, m) for g, s, m in new_items if s is not None]
        job.run_meter_phase(items, attempts, 'nightly 2, every meter of the new and returned modems')
        # every meter that did not answer on a modem that is online: all of them, handshake included
        online_set = {g for g, st in gateway_rows(store, ('online',))}
        prob = [r for r in problem_meters(store, None, include_handshake=True) if r[0] in online_set]
        job.run_meter_phase(prob, attempts, 'nightly 3, every meter that did not answer, three tries')
        store.ex('UPDATE runs SET ended_ms=?, status=? WHERE id=?',
                 (now_ms(), 'aborted' if job.abort_reason else 'done', run_id))
    finally:
        try:
            job.client.loop_stop()
            job.client.disconnect()
        except Exception:
            pass
    st = build_fleet_state_from_store(store, fleet)
    n_on = sum(1 for g in st['gateways'] if g['status'] == 'online')
    complete = not job.abort_reason and not job.past_deadline() and n_on > 0
    st['complete'] = complete
    st['source'] = 'broker survey nightly run %s' % run_id
    st['stopped'] = job.abort_reason or ('finished' if complete else 'no modem answered')
    out = cfg.get('fleet_state_file') or 'fleet-state.json'
    target = out if complete else (out[:-5] if out.endswith('.json') else out) + '.partial.json'
    with open(target + '.part', 'w', encoding='utf-8') as f:
        json.dump(st, f, ensure_ascii=False)
    os.replace(target + '.part', target)
    b = st['buckets']
    rep = {'mode': 'nightly', 'generated_at': st['generated_at'], 'run_id': run_id,
           'server_run_id': (os.environ.get('NIGHT_RUN_ID') or None), 'complete': complete,
           'new_modems': len(new_gws), 'offline_asked_again': len(offline),
           'came_online': len(came_online), 'problem_meters_retried': len(prob),
           'modems_total': len(st['gateways']), 'modems_online': n_on, 'modems_offline': len(st['gateways']) - n_on,
           'meters_online': b['online'], 'meters_problem': b['meter_problem'],
           'meters_never_read': b['never_read'], 'meters_modem_offline': b['modem_offline'],
           'stopped': st['stopped'], 'file': target, 'minutes': round((time.time() - started) / 60.0, 1),
           'published': job.pub_ok, 'failed': job.pub_fail, 'disconnects': job.disconnects}
    if args.report:
        with open(args.report + '.json', 'w', encoding='utf-8') as f:
            json.dump(rep, f, ensure_ascii=False, indent=1)
    print('nightly done (run %d): %d new, %d offline asked again (%d came online), %d problem meters retried | '
          '%d modems %d online | meters %d online, %d problem, %d not asked | %s (%.1f minutes)'
          % (run_id, len(new_gws), len(offline), len(came_online), len(prob), len(st['gateways']), n_on,
             b['online'], b['meter_problem'], b['never_read'], 'WHOLE' if complete else 'PARTIAL', rep['minutes']),
          flush=True)
    return 0


def readout(store, cfg):
    # online and offline are counted from the fleet list itself, never from the store's own rows: the store
    # keeps every modem it has ever seen, so counting its rows made online exceed the fleet (1532 of 1481).
    # a modem the store knows and the list does not is reported on its own line and never added to online.
    fleet_ids = read_fleet(cfg.get('gateways_file')) or sorted(
        g for (g,) in store.all('SELECT gwid FROM gateways'))
    fleet = len(fleet_ids)
    meters = store.all('SELECT gwid, serial, model, last_result, last_err, last_rqid, state, '
                       'state_reason FROM meters ORDER BY gwid, serial')
    # one meter is one serial: the same serial listed on two modems is counted once. If it answered
    # anywhere it is online, and the copy that timed out on the other modem is not a second fault.
    best = {}
    for row in meters:
        k = str(row[1])
        rank = 2 if row[3] == 'answered' else (1 if row[3] is not None else 0)
        if k not in best or rank > best[k][0]:
            best[k] = (rank, row)
    duplicate_serials = len(meters) - len(best)
    meters = [v[1] for v in best.values()]
    gw_status = dict(store.all('SELECT gwid, status FROM gateways'))
    known_not_in_fleet = sorted(set(gw_status) - set(fleet_ids))
    on_list = [g for g in fleet_ids if gw_status.get(g) == 'online']
    off_list = [g for g in fleet_ids if gw_status.get(g) == 'offline']
    unknown_list = [g for g in fleet_ids if gw_status.get(g) not in ('online', 'offline')]
    # a modem that does not answer is offline, and its meters are never asked: they are in no meter
    # count and in no fault list. A meter is judged by its own reply only, and the reason shown is
    # exactly what came back from the device: its error text, or a timeout when nothing came back.
    offline_modems = {g for g, stt in gw_status.items() if stt == 'offline'}
    meters = [row for row in meters if str(row[0]) not in offline_modems]
    online = [(g, str(s)) for g, s, m, r, e, q, st, sr in meters if r == 'answered']
    never_read = [(g, str(s)) for g, s, m, r, e, q, st, sr in meters if r is None]
    offline = [(g, str(s), m, e, q, st, sr) for g, s, m, r, e, q, st, sr in meters
               if r is not None and r != 'answered']
    online_unconfirmed = [1 for g, s in online if gw_status.get(g) != 'online']
    no_list = [g for g, st in gateway_rows(store, ('online',))
               if store.one('SELECT count(*) FROM meters WHERE gwid=?', (g,))[0] == 0]
    return {
        'generated_at': stamp(),
        'modems_total': fleet,
        'modems_online': len(on_list),
        'modems_offline': len(off_list),
        'modems_unknown': len(unknown_list),
        'modems_in_store_not_in_fleet': len(known_not_in_fleet),
        'meters_duplicate_serials': duplicate_serials,
        'meters_online_on_unconfirmed_modems': len(online_unconfirmed),
        'known_modems_not_in_fleet_list': len(known_not_in_fleet),
        'known_modems_not_in_fleet_list_ids': known_not_in_fleet,
        'online_gateways_without_meter_list': len(no_list),
        'meters_total': len(meters),
        'meters_online': len(online),
        'meters_never_read': len(never_read),
        'meters_offline': len(offline),
        'meters_offline_meter_side': len(offline),
        'meters_offline_meter_side_gateways': len({x[0] for x in offline}),
        'meter_fault_list': [{'gwid': g, 'serial': s, 'model': m,
                              'reason': (str(e).strip() if e else 'timeout'),
                              'state': st or None, 'rqid': q}
                             for g, s, m, e, q, st, sr in sorted(offline)],
        'offline_modems': len(offline_modems),
        'offline_modem_list': sorted(offline_modems),
        'offline_modems_note': (
            'A modem that does not answer is offline. Its meters are never asked, so they are in no '
            'meter count and in no fault list.'),
    }


def print_readout(rep, path=None):
    lines = [
        'xLabs fleet readout, %s' % rep['generated_at'],
        '',
        '1. Modems online: %d of %d  (%d offline, %d not yet checked)'
        % (rep['modems_online'], rep['modems_total'], rep['modems_offline'], rep['modems_unknown']),
        '2. Meters online: %d of %d' % (rep['meters_online'], rep['meters_total']),
        '3. Meters offline: %d  (%d more have never been read yet, so they are unknown, not offline)'
        % (rep['meters_offline'], rep['meters_never_read']),
        '4. Meters in fault, each with its own reason exactly as it came back: %d on %d modems that did answer'
        % (rep['meters_offline'], rep['meters_offline_meter_side_gateways']),
        '5. Modems offline: %d. Their meters were never asked, so they are in no meter count.'
        % rep['offline_modems'],
    ]
    if rep['online_gateways_without_meter_list']:
        lines.append('   %d online gateways still have no meter list, so their meters are unknown, not clean.'
                     % rep['online_gateways_without_meter_list'])
    if rep.get('meters_duplicate_serials'):
        lines.append('   %d meter rows were the same serial listed on two modems; each serial is counted once.'
                     % rep['meters_duplicate_serials'])
    if rep.get('meters_online_on_unconfirmed_modems'):
        lines.append('   %d online meters sit on modems not confirmed online yet (they answered, so the modem is alive; its status is re-checked in the next survey).'
                     % rep['meters_online_on_unconfirmed_modems'])
    if rep.get('known_modems_not_in_fleet_list'):
        lines.append('   WARNING: %d modems we know are not in the fleet list, so they are not being polled and are '
                     'not counted in online or offline.' % rep['known_modems_not_in_fleet_list'])
    text = '\n'.join(lines)
    print(text, flush=True)
    if path:
        with open(path, 'w', encoding='utf-8') as f:
            f.write(text + '\n')
        with open(path + '.json', 'w', encoding='utf-8') as f:
            json.dump(rep, f, indent=2)
        print('readout written to %s and %s.json' % (path, path), flush=True)
    return text


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------

def open_run(store, mode, resume=True):
    """Daily and full runs resume a run a crash left open, so a restart carries on where it stopped.
    A field run never does: its once-per-target rule is scoped to one run, so every field run starts
    with an empty run id and touches every target again (a run left open by a killed process is closed first)."""
    if resume:
        row = store.one("SELECT id FROM runs WHERE mode=? AND status='open' ORDER BY id DESC LIMIT 1", (mode,))
        if row:
            print('resuming run %d (%s)' % (row[0], mode), flush=True)
            return row[0]
    else:
        for (stale_id,) in store.all("SELECT id FROM runs WHERE mode=? AND status='open'", (mode,)):
            store.ex('UPDATE runs SET ended_ms=?, status=? WHERE id=?', (now_ms(), 'aborted', stale_id))
            print('closed run %d (%s), left open by a process that stopped; this run starts fresh'
                  % (stale_id, mode), flush=True)
    cur = store.ex('INSERT INTO runs (mode, started_ms) VALUES (?,?)', (mode, now_ms()))
    print('started run %d (%s)' % (cur.lastrowid, mode), flush=True)
    return cur.lastrowid


def fleet_check(cfg):
    """Rebuild the fleet list from the sheet and report what it came out as.
    Touches no network and no broker: this is the check to run on the server."""
    range_max = int(cfg.get('fleet_range_max') or 1450)
    n, how, detail = refresh_fleet_list(cfg)
    if how != 'built':
        print('FLEET LIST NOT REBUILT (%s). Keeping the existing %s, %d ids. That list may be '
              'stale until the sheet can be read again.'
              % (detail, cfg['gateways_file'], len(read_fleet(cfg['gateways_file']))), flush=True)
        return 1
    print('fleet list rebuilt: %s -> %s' % (detail, cfg['gateways_file']), flush=True)
    ids = read_fleet(cfg['gateways_file'])
    above = [i for i in ids if _num(i) > range_max]
    odd = [i for i in ids if not i.endswith('_4GR4')]
    print('  ids in the list: %d' % len(ids), flush=True)
    print('  from the 1..%d range: %d' % (range_max, len(ids) - len(above)), flush=True)
    print('  above the range, taken from the sheet: %d%s'
          % (len(above), (' (' + ', '.join(above[:40]) + ('...' if len(above) > 40 else '')) if above else ''),
          flush=True)
    if odd:
        print('  with a model suffix other than _4GR4: %d (%s)'
              % (len(odd), ', '.join(odd[:20])), flush=True)
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description='Read-only nightly check of an xLabs gateway fleet.')
    ap.add_argument('mode', nargs='?', default='daily',
                    choices=['daily', 'full', 'readout', 'selftest', 'fleet', 'field', 'pull', 'discover', 'scan', 'probe', 'summary', 'survey', 'nightly'])
    ap.add_argument('--config', default=DEFAULT_CONFIG)
    ap.add_argument('--report', default=None, help='write the readout to this file and <file>.json')
    ap.add_argument('--only-gateways', default='', help='comma-separated ids, for a small test run')
    ap.add_argument('--plan', action='store_true',
                    help='print exactly what this run would touch, then stop. No connection, no publish.')
    ap.add_argument('--scan-from', type=int, default=0, help='first id number the scan asks about')
    ap.add_argument('--scan-to', type=int, default=0, help='last id number the scan asks about')
    ap.add_argument('--scan-prefix', default='', help='id prefix, XL by default')
    ap.add_argument('--scan-suffix', default=None, help='id suffix, _4GR4 by default')
    ap.add_argument('--scan-digits', type=int, default=0, help='zero padding of the id number, 5 by default')
    ap.add_argument('--listen-seconds', type=int, default=600,
                    help='how long the discover mode listens on the broker')
    ap.add_argument('--batch', type=int, default=0,
                    help='pull: how many gateways this batch reads (0 = every gateway not yet read today)')
    ap.add_argument('--day-start-ms', type=int, default=0,
                    help='pull: a gateway read at or after this time today is skipped')
    ap.add_argument('--deadline-ms', type=int, default=0,
                    help='pull: nothing new starts after this time')
    ap.add_argument('--scan-first', action='store_true',
                    help='survey: scan the id range first so modems new on the broker join the fleet')
    args = ap.parse_args(argv)

    if args.mode == 'selftest':
        return selftest()

    cfg = load_config(args.config)
    store = Store(cfg['state_db'])

    if args.mode == 'readout':
        print_readout(readout(store, cfg), args.report)
        return 0

    if args.mode == 'fleet':
        return fleet_check(cfg)

    if not cfg.get('broker'):
        print('no broker set in %s' % args.config, file=sys.stderr)
        return 2
    if mqtt is None:
        print('paho-mqtt is not installed (pip install -r xlabs_night_job_requirements.txt)',
              file=sys.stderr)
        return 2

    if args.mode == 'summary':
        return run_summary(cfg, store, args)
    if args.mode == 'probe':
        return run_probe(cfg, store, args)
    if args.mode == 'scan':
        return run_scan(cfg, store, args)
    if args.mode == 'discover':
        return run_discover(cfg, store, args)
    if args.mode == 'pull':
        return run_pull(cfg, store, args)
    if args.mode == 'field':
        return run_field(cfg, store, args)
    if args.mode == 'survey':
        return run_survey(cfg, store, args)
    if args.mode == 'nightly':
        return run_nightly(cfg, store, args)

    seeded_gw, seeded_m = seed_state(store, cfg)
    if seeded_gw or seeded_m:
        print('seeded state from %s: %d gateways, %d meters' % (cfg['seed_file'], seeded_gw, seeded_m),
              flush=True)

    n, how, detail = refresh_fleet_list(cfg)
    if how == 'built':
        print('fleet list rebuilt: %s -> %s' % (detail, cfg['gateways_file']), flush=True)
    else:
        print('FLEET LIST NOT REBUILT (%s). Keeping the existing %s, %d ids. That list may be '
              'stale until the sheet can be read again.'
              % (detail, cfg['gateways_file'], len(read_fleet(cfg['gateways_file']))), flush=True)

    mapped = load_meter_map(store, cfg.get('meter_map_file'))
    if mapped:
        print('meter map from %s: %d meter rows offered' % (cfg['meter_map_file'], mapped), flush=True)

    fleet = read_fleet(cfg.get('gateways_file'))
    if fleet:
        store.many('INSERT OR IGNORE INTO gateways (gwid, status) VALUES (?,?)',
                   [(g, 'unknown') for g in fleet])
    only = [g.strip() for g in args.only_gateways.split(',') if g.strip()] or None
    if only:
        store.many('INSERT OR IGNORE INTO gateways (gwid, status) VALUES (?,?)',
                   [(g, 'unknown') for g in only])

    if args.plan:
        offline = [g for g, st in gateway_rows(store, ('offline',))]
        offline = [g for g in offline if not only or g in set(only)]
        full = args.mode == 'full'
        prob = problem_meters(store, only, include_handshake=True, include_never_read=full)
        hs = [r for r in prob
              if is_handshake((store.one('SELECT COALESCE(last_err, last_detail) FROM meters '
                                        'WHERE gwid=? AND serial=?', (r[0], str(r[1])))[0]))]
        new = read_new_items(cfg.get('new_items_file'))
        if only:
            new = [x for x in new if x[0] in set(only)]
        off_meters = sum(store.one('SELECT count(*) FROM meters WHERE gwid=?', (g,))[0]
                         for g in offline)
        print('plan for mode %s - nothing is published in plan mode' % args.mode, flush=True)
        if args.mode == 'full':
            print('  1. ask every one of the %d modems online/offline'
                  % store.one('SELECT count(*) FROM gateways')[0], flush=True)
            print('  2. read the meter list of every online modem that has none', flush=True)
            print('  3. read every meter once: %d meters'
                  % store.one('SELECT count(*) FROM meters')[0], flush=True)
            print('  4. three retries on %d problem meters, handshake included' % len(prob), flush=True)
        else:
            print('  1. ask the %d offline modems online/offline' % len(offline), flush=True)
            print('  2. their %d meters recorded as problems, reason "modem is offline", '
                  'state "No reason", no read sent' % off_meters, flush=True)
            print('  3. %d new meters/modems from %s' % (len(new), cfg.get('new_items_file')), flush=True)
            print('  4. three retries on %d problem meters' % len(prob), flush=True)
            print('  of those, handshake failures retried instead of set aside: %d' % len(hs), flush=True)
            print('  not touched at all: every meter of every online modem '
                  '(that is the Run now button)', flush=True)
        for gwid, serial, model in prob[:10]:
            print('    problem: %s %s %s' % (gwid, serial, model or ''), flush=True)
        if len(prob) > 10:
            print('    ... and %d more' % (len(prob) - 10), flush=True)
        return 0

    run_id = open_run(store, args.mode)
    job = Job(cfg, store, run_id)
    attempts = int(cfg['attempts'])
    started = time.time()

    def keep(gwids):
        return [g for g in gwids if g in set(only)] if only else gwids

    try:
        job.connect()
        print('connected to %s' % cfg['broker'], flush=True)

        if args.mode == 'full':
            job.run_gateway_phase(keep([g for g, st in gateway_rows(store)]), attempts, True,
                                  'phase 1, every gateway')
            job.run_gateway_phase(keep([g for g, st in gateway_rows(store, ('online',))
                                        if store.one('SELECT count(*) FROM meters WHERE gwid=?',
                                                     (g,))[0] == 0]),
                                  attempts, True, 'phase 2, online gateways with no meter list')
            job.run_meter_phase(meters_of(store, only), 1, 'phase 3, every meter, one read each')
        else:
            # nightly, in the fixed order: offline modems, their meters as problems,
            # the day's new meters, then three retries on what is left. Never every meter.
            offline_before = [g for g, st in gateway_rows(store, ('offline',))]
            job.run_gateway_phase(keep(offline_before), attempts, True,
                                  'phase 1, offline modems')
            still_off = [g for g, st in gateway_rows(store, ('offline',))]
            job.mark_offline_gateway_meters(keep(still_off), run_id)

            new = read_new_items(cfg.get('new_items_file'))
            if only:
                new = [x for x in new if x[0] in set(only)]
            if new:
                print('phase 2, %d new meters/modems added today' % len(new), flush=True)
                store.many('INSERT OR IGNORE INTO gateways (gwid, status) VALUES (?,?)',
                           [(g, 'unknown') for g in {x[0] for x in new}])
                job.run_gateway_phase([g for g in {x[0] for x in new if x[1] is None}], attempts,
                                      True, 'phase 2a, new modems, meter list')
                job.run_meter_phase([x for x in new if x[1] is not None], 1,
                                    'phase 2b, new meters, one read each')
            else:
                print('phase 2 skipped: no %s with new meters today'
                      % cfg.get('new_items_file'), flush=True)

        full = args.mode == 'full'
        # every meter in problem state is retried, handshake failures included.
        label = 'phase 4, problem meters, handshake included' if full \
            else 'phase 3, problem meters, three retries'
        job.run_meter_phase(problem_meters(store, only, include_handshake=True,
                                           include_never_read=full), attempts, label)

        if job.abort_reason:
            print('stopped early: %s' % job.abort_reason, flush=True)
            store.ex('UPDATE runs SET ended_ms=?, status=? WHERE id=?', (now_ms(), 'aborted', run_id))
        else:
            store.ex('UPDATE runs SET ended_ms=?, status=? WHERE id=?', (now_ms(), 'done', run_id))
    finally:
        try:
            job.client.loop_stop()
            job.client.disconnect()
        except Exception:
            pass

    print('\npublished %d messages, %d failed, %d disconnects, %.1f minutes'
          % (job.pub_ok, job.pub_fail, job.disconnects, (time.time() - started) / 60.0), flush=True)
    print_readout(readout(store, cfg), args.report)
    return 0


if __name__ == '__main__':
    sys.exit(main())
