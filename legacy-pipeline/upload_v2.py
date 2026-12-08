#!/usr/bin/env python3
"""Upload the v2 build: every date (workbook + 4 sheets + api_pending + meta) and the "all" files."""
import config as C
import sys, os, csv, json, datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import app_sync as A

ROOT = C.BY_DATE_DIR
ALL = C.ALL_DIR
KEY = A.read_key(os.environ['LEGACY_KEY_FILE'])
rows = {r['date']: r for r in csv.DictReader(open(os.path.join(ROOT, 'summary.csv')))}
dates = sorted(rows)
# HOLD (7 Dec 2026, main): the key 'workbook' is what the app stores as
# /data/legacy/<date>/legacy-modems.xlsx, the fleet sheet the field run reads.
# Uploading the day workbook there overwrites it, so the day workbook goes to
# 'day-workbook' instead until the separation is fixed. Never send 'workbook' here.
FILES = [('day-workbook', 'workbook.xlsx'), ('modified', 'modified.csv'), ('new', 'new.csv'),
         ('meter', 'meter.csv'), ('customer', 'customer.csv'), ('api_pending', 'api_pending.csv')]
# Guard: the app maps the 'workbook' key onto the fleet sheet the field run reads.
# Uploading the day workbook there breaks the run, so this script refuses that key.
BLOCKED_KEYS = {'workbook'}
for _k, _f in FILES:
    if _k in BLOCKED_KEYS:
        sys.exit('refusing to upload key %r: it overwrites the fleet sheet (legacy-modems.xlsx)' % _k)

SHEET = {'modified': 'Modified Modems', 'new': 'New Modems', 'meter': 'Meter Details', 'customer': 'customer PUBLISH'}
CNT = {'modified': 'modified_rows', 'new': 'new_rows', 'meter': 'meter_details_rows', 'customer': 'customer_rows'}
fails = []
for d in dates:
    folder = os.path.join(ROOT, d)
    s = rows[d]
    for k, f in FILES:
        body = open(os.path.join(folder, f), 'rb').read()
        st, txt = A.call('POST', '/api/legacy-upload?file=%s&date=%s' % (k, d), KEY,
                         data=body, ctype='application/octet-stream')
        print(d, k, st, txt[:220], flush=True)
        if st not in (200, 201):
            fails.append((d, k, st, txt[:300]))
    built = datetime.datetime.fromtimestamp(os.path.getmtime(os.path.join(folder, 'workbook.xlsx')), A.CAIRO)
    meta = {'date': d, 'built_at': built.strftime('%Y-%m-%dT%H:%M:%S'),
            'sheets': [{'key': k, 'name': SHEET[k], 'rows': int(s[CNT[k]])} for k in ['modified', 'new', 'meter', 'customer']]}
    st, txt = A.call('POST', '/api/legacy-meta', KEY, data=json.dumps(meta).encode('utf-8'),
                     ctype='application/json')
    print(d, 'meta', st, txt[:220], flush=True)
    if st not in (200, 201):
        fails.append((d, 'meta', st, txt[:300]))
for k, f in [('meter_all', 'meter_all.csv'), ('customer_all', 'customer_all.csv'), ('workbook_all', 'workbook_all.xlsx')]:
    body = open(os.path.join(ALL, f), 'rb').read()
    st, txt = A.call('POST', '/api/legacy-upload?file=%s&date=2026-12-06' % k, KEY,
                     data=body, ctype='application/octet-stream')
    print('all', k, st, txt[:220], flush=True)
    if st not in (200, 201):
        fails.append(('all', k, st, txt[:300]))
print('DONE dates', len(dates), 'fails', len(fails), flush=True)
for f in fails:
    print('  fail', f, flush=True)
