"""
parse2.py — chat export -> modem blocks + meter corrections.

SPEC (the rules that matter; corrections.py carries the same logic standalone)
============================================================================
Corrections arrive in the chat in four shapes and all four must be handled:
  1. explicit wording: "يرجى تعديل رقم العداد X الى Y". Keyword (تعديل/تغيير/تصحيح) + two
     meter numbers joined by an arrow. Arrow spellings in the data: الى 32, الي 3, إلي 4.
  2. several corrections in one message: every pair is taken, not just the first
     (lines 2313, 13020, 13134 and 13367 hold 9 corrections between them).
  3. the corrected number glued to the trailing clock: "...104185944:16 م" is meter
     10418594 + 4:16 PM. fix_tail() cuts the clock and, when the boundary is ambiguous,
     keeps whichever reading exists in the Meter sheet. 10 of 34 corrections need this.
  4. a re-sent block with one number swapped. Deliberately NOT converted to a correction
     here: a re-sent list cannot say which number was wrong when the count also changes.
     It is left as a product decision.
A correction is applied even when the OLD number is not in the Meter sheet (15 of 34): the
old value is usually a typo. Requiring the old number to match loses those.
Modem attribution: (a) the modem block in the same message, (b) else the most recent
earlier block holding the old number, (c) else the gateway of the new number.

Input: the WhatsApp export text + /tmp/m2.pkl (for the serial -> gateway map).
Output: /tmp/parsed2.json -> {blocks: [...], corr: [...]}
"""
import config as C
import re, json, collections, datetime as dt
import pandas as pd

SRC = C.EXPORT_FILE
raw = open(SRC, encoding="utf-8").read().split("\n")
hdr = re.compile(r'^\[(\d{1,2}/\d{1,2}/\d{4}), (\d{1,2}:\d{2} [AP]M)\] ([^:]{1,40}?): ?(.*)$')
msgs = []
cur = None
for i, ln in enumerate(raw, 1):
    m = hdr.match(ln)
    if m:
        if cur:
            msgs.append(cur)
        cur = {'line': i, 'date': m.group(1), 'time': m.group(2), 'who': m.group(3).strip(), 'text': m.group(4)}
    elif cur is not None:
        cur['text'] += "\n" + ln
if cur:
    msgs.append(cur)

m = pd.read_pickle(C.M2_PKL)
ser2gate = dict(zip(m['Meter Serial Number'].astype(str).str.strip(), m['Modem'].astype(str).str.strip()))
METERS = set(ser2gate)

MODEM = re.compile(r'\u0645\u0648\u062f\u0645\s*[#:]?\s*(\d{1,4})')
SER = re.compile(r'(?<!\d)(\d{7,8})(?!\d)')
BUILD = re.compile(r'\u0639\u0645\u0627\u0631\u0647\s*[#:]?\s*([0-9]+[A-Za-z]?)|'
                   r'\u0639\u0645\u0627\u0631\u0629\s*[#:]?\s*([0-9]+[A-Za-z]?)|'
                   r'\u0641\u064a\u0644\u0627\s*([0-9]+[A-Za-z]?)')
CUT = re.compile(r'\u0645\u0648\u062f\u0645|\u0639\u062f\u0627\u062f|\u0639\u0645\u0627\u0631\u0647|\u0639\u0645\u0627\u0631\u0629')
TIME = re.compile(r'(?:0?[1-9]|1[0-2]):[0-5]\d\s*[\u0645\u0635]')
TAIL = re.compile(r'(0?[1-9]|1[0-2]):(\d{2})\s*[\u0645\u0635]\s*$')
RUN = re.compile(r'(\d+)$')
CORRKW = re.compile(r'\u062a\u0639\u062f\u064a\u0644|\u062a\u063a\u064a\u064a\u0631|\u062a\u0635\u062d\u064a\u062d')
ARROW = re.compile(r'(?<!\d)(\d{7,8})(?!\d)[^\d]{0,60}?(?:\u0627\u0644\u0649|\u0625\u0644\u0649|\u0627\u0644\u064a|\u0625\u0644\u064a)\s*(\d{7,8})(?!\d)')

def fix_tail(t):
    mm = TAIL.search(t)
    if not mm:
        return t
    prefix = t[:mm.start()]
    r = RUN.search(prefix)
    if not r:
        return t
    digits = r.group(1)
    hour = mm.group(1)
    cands = []
    if 7 <= len(digits) <= 8:
        cands.append(digits)
    if len(hour) == 2:
        alt = digits + hour[0]
        if 7 <= len(alt) <= 8:
            cands.append(alt)
    if not cands:
        return t
    pick = None
    for c in cands:
        if c in METERS:
            pick = c
            break
    if pick is None:
        pick = max(cands, key=len)
    return prefix[:r.start()] + pick + ' '

def clean(t):
    t = t.replace('\u200e', '').replace('\u200f', '')
    return TIME.sub(' ', fix_tail(t))

blocks = []
for x in msgs:
    t = clean(x['text'])
    mm = MODEM.search(t)
    if not mm:
        continue
    mod = int(mm.group(1))
    ss = [s for s in SER.findall(t) if s != mm.group(1)]
    tb = t
    c = CUT.search(t)
    if c and c.start() > 0:
        tb = t[c.start():]
    b = BUILD.search(tb)
    bld = (b.group(1) or b.group(2) or b.group(3)) if b else None
    blocks.append({'line': x['line'], 'date': x['date'], 'who': x['who'], 'modem': mod,
                   'building': bld, 'serials': ss})

corr = []
for x in msgs:
    t = clean(x['text'])
    if not CORRKW.search(t):
        continue
    for a, b in ARROW.findall(t):
        if len(a) == 8 and len(b) == 7:
            continue
        corr.append({'line': x['line'], 'date': x['date'], 'who': x['who'], 'old': a, 'new': b})

withser = [b for b in blocks if b['serials']]
print("messages:", len(msgs))
print("modem blocks:", len(blocks), "with serials:", len(withser))
print("distinct modems:", len({b['modem'] for b in blocks}))
allser = [s for b in withser for s in b['serials']]
print("serial mentions:", len(allser), "distinct:", len(set(allser)), "in Meter sheet:", len(set(allser) & METERS))
print("corrections:", len(corr), "distinct pairs:", len({(c['old'], c['new']) for c in corr}))
print("  old in meter:", sum(1 for c in corr if c['old'] in METERS), " new in meter:", sum(1 for c in corr if c['new'] in METERS))
json.dump({'blocks': blocks, 'corr': corr}, open(C.PARSED_JSON, "w"), ensure_ascii=False)
