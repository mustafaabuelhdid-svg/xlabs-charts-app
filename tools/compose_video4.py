#!/usr/bin/env python3
"""Compose video 4: one idea per card, Arabic caption, verbatim device text underneath.

Every device reply here was captured from the live broker today through the app's own admin probe route. The
parsed side is produced by running the real classify_meter() on those exact replies. A card that has nothing real
to show says so on the card.
"""
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone

sys.path.insert(0, '/tmp/newrepo/nightjob')
sys.path.insert(0, '/tmp/newrepo/tools')
import broker_read as B
import render_cards as R

OUT = '/downloads/xlabs-video4-cards-2026-12-08'
WORK = '/tmp/cap5'
os.makedirs(OUT, exist_ok=True)
os.makedirs(WORK, exist_ok=True)


def now():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def out_lines(path, key):
    d = json.load(open(path, encoding='utf-8'))
    node = d['structured']['result'][key]
    node = node.get('json', node)      # two response shapes: {ok,out} and {gw,status,json:{ok,out}}
    return node['out']


def raw_of(lines, prefix):
    for line in lines:
        if line.startswith(prefix):
            v = line[len(prefix):].strip()
            if v == 'NO REPLY':
                return None
            got = json.loads(v)
            return json.loads(got) if isinstance(got, str) else got   # the probe prints the reply as a string
    return None


def line_of(lines, prefix):
    for line in lines:
        if line.startswith(prefix):
            return line
    return ''


p4_a = out_lines('/tmp/probe4.json', 'a')     # XL00002, own list + one meter read
p4_b = out_lines('/tmp/probe4.json', 'b')     # XL00008, own list
p4_c = out_lines('/tmp/probe4.json', 'c')     # XL00265, no reply
p5_a = out_lines('/tmp/probe5.json', 'a')     # XL00191, own list + meter 20671214
p5_b = out_lines('/tmp/probe5.json', 'b')     # XL00191, meter 20671292
p6 = json.load(open('/tmp/probe6.json', encoding='utf-8'))['structured'].get('result') or {}
p7 = json.load(open('/tmp/probe7.json', encoding='utf-8'))['structured']['out']   # XL00290, no reply
p6_a = (p6.get('a') or {}).get('out') or []
p6_b = (p6.get('b') or {}).get('out') or []

list_191 = raw_of(p5_a, 'raw: ')
meter_ok = raw_of(p5_a, 'raw meter: ')
meter_ok2 = raw_of(p5_b, 'raw meter: ')
silent_lines = None
silent_serial = None
for lines, serial in ((p6_a, '20671217'), (p6_b, '20671218')):
    if lines and any('NO REPLY' in l for l in lines):
        silent_lines, silent_serial = lines, serial
        break
if silent_lines is None and p6_a:
    silent_serial = '20671217'
    silent_lines = p6_a

cls_ok = B.classify_meter(json.dumps(meter_ok)) if meter_ok else None
cls_ok2 = B.classify_meter(json.dumps(meter_ok2)) if meter_ok2 else None
cls_silent = B.classify_meter(None)


def trim(obj, keys):
    return {k: obj.get(k) for k in keys if k in obj}


md = (meter_ok or {}).get('md') or {}
raw_short = json.dumps(meter_ok, ensure_ascii=False) if meter_ok else ''
# the reply, shortened only by cutting the middle of the register list, and labelled as an excerpt
if len(raw_short) > 520:
    raw_excerpt = raw_short[:300] + '  ...  ' + raw_short[-200:]
else:
    raw_excerpt = raw_short

meters_191 = [str(m.get('serial')) for m in ((list_191 or {}).get('config', {}).get('meters') or [])]

cards = []

# ---- card 1: the modem names its own meters
cards.append(dict(
    n=1,
    title_ar='المودم بيقول عدّاداته بنفسه',
    caption_ar='طلبنا من المودم قائمة عدّاداته، مردّش بقائمة من عندنا: رد بقائمة مكتوبة فيه.',
    blocks=[('رد المودم على طلب قائمة عدّاداته', 
             json.dumps(trim(list_191 or {}, ['gwid', 'cmd', 'ts', 'st']), ensure_ascii=False) + '\n'
             + json.dumps((list_191 or {}).get('config', {}), ensure_ascii=False), R.FG),
            ('العدّادات اللي قال إنها بتاعته', ', '.join(meters_191), R.ACCENT)],
    note='read/config with an empty meter list: a read, never a configuration write'))

# ---- card 2: a meter that answers
cards.append(dict(
    n=2,
    title_ar='عداد بيجاوب: الرد زي ما جه',
    caption_ar='قرأنا عدّاد واحد على نفس المودم، والرد جه كامل بالأرقام.',
    blocks=[('سطر البروب نفسه', line_of(p5_a, 'meter read '), R.DIM),
            ('الرد زي ما جه', raw_excerpt, R.FG),
            ('القرار من الرد ده لوحده', json.dumps(cls_ok, ensure_ascii=False, indent=1), R.ACCENT)],
    note='this meter model sends no MTR_ST field at all: the decision rests on st=ok plus numbers that can be read'))

# ---- card 3: a meter that does not answer
if silent_lines is not None and any('NO REPLY' in l for l in silent_lines):
    cards.append(dict(
        n=3,
        title_ar='عداد مابيجاوبش: اللي رجع فعلًا',
        caption_ar='نفس المودم شغال، والعداد ده مردّش خالص: ده عيب العداد نفسه، مش عيب المودم.',
        blocks=[('سطر البروب على العدّاد الساكت', '\n'.join(silent_lines[2:5]), R.FG),
                ('القرار من الرد ده لوحده', json.dumps(cls_silent, ensure_ascii=False, indent=1), R.WARN)],
        note='the probe waits 15s and asks once; the daily runner asks up to 3 times, 30s each'))
else:
    waits = [l for l in (line_of(p5_a, 'meter read '), line_of(p5_b, 'meter read '),
                         line_of(p6_a, 'meter read '), line_of(p6_b, 'meter read ')) if l]
    cards.append(dict(
        n=3,
        title_ar='عداد مابيجاوبش: مفيش حالة منها في القراءة دي',
        caption_ar='جربنا العدّادات الأربعة على المودم ده، كلهم ردّوا. فمفيش عداد ساكت نعرضه، ومش هنخترع واحد.',
        blocks=[('الأربعة، زي ما رجعوا', '\n'.join(waits), R.FG),
                ('لو عداد مردّش', 'the reason recorded would be: timeout  (the wait ran out, nothing came back)',
                 R.WARN),
                ('ومش بيتحسب على المودم', 'a meter fault is only ever that meter\'s own reply', R.DIM)],
        note='the probe waits 15s and asks once; the daily runner asks up to 3 times, 30s each'))

# ---- card 4: raw to parsed, side by side
cards.append(dict(
    n=4,
    title_ar='من الرد للقرار',
    caption_ar='نفس الرد بيدخل الدالة زي ما هو، وهي بتطلع يا متصل يا عيب، وسبب العيب بكلام الجهاز.',
    blocks=[('عداد رد', json.dumps({'serial': (meter_ok or {}).get('msr'),
                                    'st': (meter_ok or {}).get('st'),
                                    'md keys': len(md)}, ensure_ascii=False), R.FG),
            ('القرار', json.dumps({'online': cls_ok['online'], 'fault': cls_ok['fault'],
                                     'why': cls_ok['why']}, ensure_ascii=False), R.ACCENT),
            ('عداد مردّش', 'no reply before the wait ran out', R.FG),
            ('القرار', json.dumps({'online': cls_silent['online'], 'fault': cls_silent['fault'],
                                     'why': cls_silent['why']}, ensure_ascii=False), R.WARN),
            ('مفيش حاجة بتتحسب على المودم', 'a meter fault is only ever that meter\'s own reply', R.DIM)],
    note='no local meter registry, no join to a local table: the reply is the only source'))

# ---- card 5: the modem that says nothing
cards.append(dict(
    n=5,
    title_ar='المودم اللي ماردّش: عيب مودم، ومفيش عدّاد بيتحسب عليه',
    caption_ar='المودم الساكت بيتحسب مودم، وعداداته مش بتتسأل أصلًا فمفيش أي حكم عليها.',
    blocks=[('المودم الساكت، زي ما جه', '\n'.join(p7[2:5]), R.FG),
            ('مودم تاني عنده عدّاد في السجل المحلي والجهاز مردّش',
             line_of(p4_c, 'probe XL00265') + '\n' + line_of(p4_c, 'device_meters: '), R.FG),
            ('النتيجة', 'modem fault. its meters were never asked, so they are in no meter count and in no '
                        'meter fault list.', R.WARN)],
    note='probe XL00290_4GR4: NO REPLY after the 15s wait (24.6s for the whole probe, connect included)'))

# ---- card 6: what still needs the server
cards.append(dict(
    n=6,
    title_ar='اللي لسه محتاج السيرفر',
    caption_ar='الردود هنا حقيقية من البروكر، لكن قراءة الأسطول كله بالكود الجديد لسه محتاجة تنشر على السيرفر.',
    blocks=[('', 'the device replies on cards 1-5 are real: three probes of the live broker through the app\'s '
                  'own admin probe route, 07:38-07:41 UTC today.', R.FG),
            ('', 'the classification is the real classify_meter() run on those exact replies.', R.FG),
            ('', 'a full pipeline run against the broker needs the new files on the server: a deploy he has not '
                  'approved.', R.FG),
            ('', 'no real meter fault was produced on this modem, so the faults list is shown as a format and '
                  'through tests.', R.FG),
            ('', 'the night readout still carries the old gateway-side / meter-side split: it is code on the '
                  'server and changes with the next deploy.', R.FG)],
    note='no deploy, no push, no scheduler change'))

made = []
for c in cards:
    png = os.path.join(OUT, 'card-%02d.png' % c['n'])
    txt = os.path.join(OUT, 'card-%02d.txt' % c['n'])
    path, size, y = R.render_card(png, c['n'], c['title_ar'], c['caption_ar'], c['blocks'], note=c.get('note'))
    with open(txt, 'w', encoding='utf-8') as f:
        f.write('card %02d - %s\ncaptured %s\n\n%s\n\n' % (c['n'], c['title_ar'], now(), c['caption_ar']))
        for label, text, _colour in c['blocks']:
            f.write('--- %s ---\n%s\n\n' % (label, text))
        if c.get('note'):
            f.write('note: %s\n' % c['note'])
    made.append((c['n'], path, size, y))

for n, path, size, y in made:
    print('card %02d: %s  font=%s  bottom_y=%s' % (n, path or 'TOO TALL', size, y))
print('\nserials seen on XL00191_4GR4: %s' % ', '.join(meters_191))
print('meter read on 20671214: %s' % line_of(p5_a, 'meter read '))
print('meter read on 20671292: %s' % line_of(p5_b, 'meter read '))
print('silent meter used on card 3: %s' % silent_serial)
