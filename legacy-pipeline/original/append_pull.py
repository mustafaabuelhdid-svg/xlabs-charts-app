"""Append newly pulled WhatsApp messages (raw JSON lines) to the export file.

Input:  /tmp/wa_pull.jsonl  (one {id, pre, txt} per line, newest first)
Output: appends normalised entries to the export, updates the last-ids side file.
"""
import config as C
import json, re, sys, datetime as dt

SRC = C.EXPORT_FILE
IDS = C.LAST_IDS

AR = "٠١٢٣٤٥٦٧٨٩"
MARKS = re.compile("[\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c]")


def digits(s):
    return s.translate(str.maketrans(AR, "0123456789"))


def clean(s):
    return MARKS.sub("", s).replace("\u00a0", " ")


PRE_EN = re.compile(r"^\[(\d{1,2})/(\d{1,2})/(\d{4}),\s*(\d{1,2}):(\d{2})\s*(AM|PM)\]\s*(.*?):\s*$")
PRE_AR = re.compile(r"^\[(\d{1,2}):(\d{2})\s*([\u0645\u0635])\s*[\u060c,]\s*(\d{4})/(\d{1,2})/(\d{1,2})\]\s*(.*?):\s*$")


def parse_pre(pre):
    pre = clean(digits(pre)).strip()
    m = PRE_EN.match(pre)
    if m:
        mo, da, yr, hh, mi, ap, who = m.groups()
        hh = int(hh) % 12 + (12 if ap == "PM" else 0)
        return dt.datetime(int(yr), int(mo), int(da), hh, int(mi)), who.strip()
    m = PRE_AR.match(pre)
    if m:
        hh, mi, half, yr, mo, da, who = m.groups()
        hh = int(hh) % 12 + (12 if half == "م" else 0)
        return dt.datetime(int(yr), int(mo), int(da), hh, int(mi)), who.strip()
    return None, None


rows = []
for ln in open(C.PULL_JSONL, encoding="utf-8"):
    ln = ln.strip()
    if not ln:
        continue
    r = json.loads(ln)
    when, who = parse_pre(r.get("pre") or "")
    if not when:
        print("SKIP unparsed pre:", (r.get("pre") or "")[:60])
        continue
    body = clean(r.get("txt") or "").strip("\n")
    lines = [x.rstrip() for x in body.split("\n")]
    while lines and not lines[-1].strip():
        lines.pop()
    if lines and re.fullmatch(r"\d{1,2}:\d{2}\s*[\u0645\u0635]?", lines[-1].strip()):
        lines.pop()
    while lines and lines[0].strip() == who:
        lines.pop(0)
    rows.append({"id": r.get("id"), "when": when, "who": who, "lines": lines})

rows.sort(key=lambda x: x["when"])

known = json.load(open(IDS, encoding="utf-8"))
known_ids = set(known.get("ids", {}))

existing = open(SRC, encoding="utf-8").read()
cutoff = dt.datetime(2026, 12, 6, 19, 39)

new = [r for r in rows if r["id"] not in known_ids and r["when"] > cutoff]
new.sort(key=lambda x: x["when"])

# dedupe by (when, who, first body line) against the file tail to avoid double-appends
seen = set()
final = []
for r in new:
    key = (r["when"], r["who"], r["lines"][0] if r["lines"] else "")
    if key in seen:
        continue
    seen.add(key)
    final.append(r)

def fmt(r):
    hh = r["when"].hour % 12 or 12
    ap = "PM" if r["when"].hour >= 12 else "AM"
    head = "[%d/%d/%d, %d:%02d %s] %s: " % (
        r["when"].month, r["when"].day, r["when"].year, hh, r["when"].minute, ap, r["who"])
    return head + "\n".join(r["lines"])

chunks = []
for r in final:
    text = fmt(r)
    if text in existing:
        continue
    chunks.append(text)

if chunks:
    with open(SRC, "a", encoding="utf-8") as f:
        if not existing.endswith("\n"):
            f.write("\n")
        for c in chunks:
            f.write(c + "\n")

for r in rows:
    known_ids.add(r["id"])
    known["ids"][r["id"]] = "%s %s" % (r["when"].strftime("%-I:%M %p %-m/%-d/%Y"), (r["lines"][0] if r["lines"] else "")[:40])

newest = rows[-1] if rows else None
known["last_id"] = newest["id"] if newest else known.get("last_id")
known["pulled_at"] = dt.datetime.now().astimezone().strftime("%Y-%m-%dT%H:%M%z")
known["appended_messages"] = len(chunks)
known["note"] = "read-only pull %s; appended %d" % (dt.datetime.now().strftime("%Y-%m-%d %H:%M"), len(chunks))
json.dump(known, open(IDS, "w", encoding="utf-8"), ensure_ascii=False, indent=1)

print("collected", len(rows), "new", len(final), "appended", len(chunks))
if final:
    print("first", fmt(final[0])[:120].replace("\n", " / "))
    print("last ", fmt(final[-1])[:200].replace("\n", " / "))
