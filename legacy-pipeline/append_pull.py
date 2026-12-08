"""Append newly pulled WhatsApp messages (raw JSON lines) to the export file.

Input:  wa_pull.jsonl inside $PIPELINE_TMP (default /tmp/wa_pull.jsonl), one {id, pre, txt} per line, newest first
Output: appends normalised entries to the export, updates the last-ids side file.

Usage:  python3 append_pull.py [--dry-run]

Safety rules (a batch that breaks one of them writes NOTHING and exits with code 2):
  * a message time in the future (Cairo clock): the browser timezone is not Africa/Cairo
  * messages already in the export show up again with a constant time offset: same cause
  * a `pre` line in a format the parser does not know
Things that are reported but never written:
  * a known message id whose text changed (an edit): see EDITED_FILE
  * deleted-message placeholders
Duplicates are decided by message id first, then by (time, sender, full text), never by the first line only.
"""
import config as C
import json, re, sys, os, hashlib, datetime as dt
from zoneinfo import ZoneInfo

DRY = "--dry-run" in sys.argv
CAIRO = ZoneInfo("Africa/Cairo")
SRC = C.EXPORT_FILE
IDS = C.LAST_IDS
EDITED_FILE = os.path.join(os.path.dirname(IDS) or ".", "legacy-modem-edited.jsonl")
CHANGES = os.path.join(os.path.dirname(IDS) or ".", "legacy-modem-changes.jsonl")
LOOKBACK = dt.timedelta(hours=int(os.environ.get("WA_LOOKBACK_HOURS", "3")))
FUTURE_SLACK = dt.timedelta(minutes=10)

AR = "٠١٢٣٤٥٦٧٨٩"
MARKS = re.compile("[\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c]")
DELETED = ("تم حذف هذه الرسالة", "تم حذف هذه الرساله", "This message was deleted", "You deleted this message", "🚫")


def digits(s):
    return s.translate(str.maketrans(AR, "0123456789"))


def clean(s):
    return MARKS.sub("", s).replace("\u00a0", " ")


def norm(s):
    return re.sub(r"\s+", " ", digits(clean(s))).strip()


def body_hash(lines):
    return hashlib.sha1(norm("\n".join(lines)).encode("utf-8")).hexdigest()[:16]


MODEM_RE = re.compile(r'\u0645\u0648\u062f\u0645\s*[#:]?\s*(\d{1,4})')
SER_RE = re.compile(r'(?<!\d)(\d{7,8})(?!\d)')


def names(lines):
    t = "\n".join(lines)
    mo = MODEM_RE.search(t)
    return (mo.group(1) if mo else None), sorted(set(SER_RE.findall(t)))


PRE_EN = re.compile(r"^\[(\d{1,2})/(\d{1,2})/(\d{4}),\s*(\d{1,2}):(\d{2})\s*(AM|PM)\]\s*(.*?):\s*$")
PRE_AR = re.compile(r"^\[(\d{1,2}):(\d{2})\s*([\u0645\u0635])\s*[\u060c,]\s*(\d{4})/(\d{1,2})/(\d{1,2})\]\s*(.*?):\s*$")
HDR = re.compile(r"^\[(\d{1,2})/(\d{1,2})/(\d{4}), (\d{1,2}):(\d{2}) (AM|PM)\] ([^:]{1,40}?): ?(.*)$")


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


def fmt(r):
    hh = r["when"].hour % 12 or 12
    ap = "PM" if r["when"].hour >= 12 else "AM"
    head = "[%d/%d/%d, %d:%02d %s] %s: " % (
        r["when"].month, r["when"].day, r["when"].year, hh, r["when"].minute, ap, r["who"])
    return head + "\n".join(r["lines"])


def die(msg):
    print("REFUSED (nothing written): " + msg, flush=True)
    sys.exit(2)


# ---------- read the pull ----------
rows, unparsed = [], []
for ln in open(C.PULL_JSONL, encoding="utf-8"):
    ln = ln.strip()
    if not ln:
        continue
    r = json.loads(ln)
    when, who = parse_pre(r.get("pre") or "")
    if not when:
        unparsed.append((r.get("pre") or "")[:60])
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
if unparsed:
    die("%d message headers in a format the parser does not know, e.g. %r" % (len(unparsed), unparsed[0]))

# the same id can come twice in one pull (overlapping scroll steps): keep the first
byid = {}
for r in rows:
    byid.setdefault(r["id"], r)
rows = sorted(byid.values(), key=lambda x: x["when"])

# ---------- the export as it is now ----------
existing = open(SRC, encoding="utf-8").read()
ex_msgs, cur = [], None
for ln in existing.split("\n"):
    m = HDR.match(ln)
    if m:
        if cur:
            ex_msgs.append(cur)
        mo, da, yr, hh, mi, ap, who, first = m.groups()
        h = int(hh) % 12 + (12 if ap == "PM" else 0)
        cur = {"when": dt.datetime(int(yr), int(mo), int(da), h, int(mi)), "who": who.strip(),
               "hdr": ln, "lines": [first]}
    elif cur is not None:
        cur["lines"].append(ln)
if cur:
    ex_msgs.append(cur)
last_export = max((x["when"] for x in ex_msgs), default=dt.datetime(1970, 1, 1))
ex_full = {(x["when"], x["who"], norm("\n".join(x["lines"]))) for x in ex_msgs}
ex_by_text = {}
for x in ex_msgs:
    ex_by_text.setdefault((x["who"], norm("\n".join(x["lines"]))), []).append(x["when"])

# ---------- timezone guards ----------
now_cairo = dt.datetime.now(CAIRO).replace(tzinfo=None)
future = [r for r in rows if r["when"] > now_cairo + FUTURE_SLACK]
if future:
    die("%d messages are dated in the future (newest %s, Cairo now %s): the browser timezone is not Africa/Cairo"
        % (len(future), max(r["when"] for r in future), now_cairo.strftime("%Y-%m-%d %H:%M")))
deltas = []
for r in rows:
    seen_at = ex_by_text.get((r["who"], norm("\n".join(r["lines"]))))
    if seen_at and r["when"] not in seen_at:
        deltas.append(min((r["when"] - w for w in seen_at), key=abs))
if len(deltas) >= 2 and len(set(deltas)) == 1 and deltas[0] != dt.timedelta(0):
    die("%d messages already in the export come back shifted by %s: the browser clock/timezone is off"
        % (len(deltas), deltas[0]))

# ---------- decide what is new ----------
known = json.load(open(IDS, encoding="utf-8"))
known.setdefault("ids", {})
known.setdefault("hashes", {})
known_ids = set(known["ids"])
window_start = last_export - LOOKBACK

new, edited, deleted, gaps = [], [], [], []
for r in rows:
    h = body_hash(r["lines"])
    text = "\n".join(r["lines"])
    if any(text.strip().startswith(d) for d in DELETED) and len(r["lines"]) <= 2:
        deleted.append(r)
        continue
    if r["id"] in known_ids:
        old = known["hashes"].get(r["id"])
        if old and old != h:
            edited.append(r)
        continue
    if r["when"] < window_start:
        continue                       # older than the export's tail: handled when the export was built
    if (r["when"], r["who"], norm(text)) in ex_full:
        continue                       # already in the export, same minute, same sender, same full text
    new.append(r)
    if r["when"] <= last_export:
        gaps.append(r)

chunks = [fmt(r) for r in new]

# ---------- report ----------
print("collected %d  new %d  edited %d  deleted-placeholders %d  (export tail %s, window from %s)"
      % (len(rows), len(new), len(edited), len(deleted), last_export.strftime("%Y-%m-%d %H:%M"),
         window_start.strftime("%Y-%m-%d %H:%M")), flush=True)
if gaps:
    print("NOTE: %d new messages are older than the export's last message (late arrivals); they are appended."
          % len(gaps), flush=True)
for r in edited:
    print("EDITED after it was first pulled (not appended, see %s): %s | %s"
          % (os.path.basename(EDITED_FILE), r["when"].strftime("%m-%d %H:%M"), " / ".join(r["lines"])[:100]), flush=True)
if new:
    print("first", fmt(new[0])[:120].replace("\n", " / "))
    print("last ", fmt(new[-1])[:200].replace("\n", " / "))
if DRY:
    for c in chunks:
        print("WOULD APPEND:", c.replace("\n", " / ")[:160])
    print("dry run: nothing written", flush=True)
    sys.exit(0)

# ---------- write: the main export is the single current truth ----------
# an edited message replaces its own block, same place, same time, same sender: the day is rebuilt from
# this file, so the corrected reading is what reaches the sheets. The old text goes to the change log.
changes = []
if edited:
    for r in edited:
        old_hash = known["hashes"].get(r["id"])
        old_text = (known.get("texts") or {}).get(r["id"])
        want = [x for x in ex_msgs
                if x["when"] == r["when"] and x["who"] == r["who"] and body_hash(x["lines"]) == old_hash]
        if not want and old_text is not None:
            want = [x for x in ex_msgs
                    if x["when"] == r["when"] and x["who"] == r["who"]
                    and norm("\n".join(x["lines"])) == norm(old_text)]
        if not want:
            print("EDITED but the stored block was not found, left alone: %s | %s"
                  % (r["when"].strftime("%m-%d %H:%M"), " / ".join(r["lines"])[:100]), flush=True)
            continue
        b = want[0]
        was = list(b["lines"])
        was_m, was_s = names(was)
        now_m, now_s = names(r["lines"])
        b["lines"] = list(r["lines"])
        changes.append({"id": r["id"], "when": r["when"].isoformat(), "who": r["who"],
                        "modem": now_m or was_m, "modem_before": was_m,
                        "was": "\n".join(was), "now": "\n".join(r["lines"]),
                        "meters_before": was_s, "meters_after": now_s,
                        "meters_added": [x for x in now_s if x not in was_s],
                        "meters_removed": [x for x in was_s if x not in now_s],
                        "seen_at": dt.datetime.now(CAIRO).isoformat()})
        print("EDITED and rewritten in the main export (same place, same id): %s | %s -> %s"
              % (r["when"].strftime("%m-%d %H:%M"), " / ".join(was)[:80], " / ".join(r["lines"])[:80]),
              flush=True)
body = []
for b in ex_msgs:
    body.append(b["hdr"])          # the header already carries the message's first text line
    body.extend(b["lines"][1:])
head = "\n".join(body)
if chunks:
    with open(SRC + ".bak", "w", encoding="utf-8") as f:
        f.write(existing)
    out = head + ("" if head.endswith("\n") else "\n") + "".join(c + "\n" for c in chunks)
    with open(SRC, "w", encoding="utf-8") as f:
        f.write(out)
elif changes:
    with open(SRC + ".bak", "w", encoding="utf-8") as f:
        f.write(existing)
    with open(SRC, "w", encoding="utf-8") as f:
        f.write(head)
if changes:
    with open(CHANGES, "a", encoding="utf-8") as f:
        for c in changes:
            f.write(json.dumps(c, ensure_ascii=False) + "\n")

known.setdefault("texts", {})
for r in rows:
    known_ids.add(r["id"])
    known["ids"][r["id"]] = "%s %s" % (r["when"].strftime("%-I:%M %p %-m/%-d/%Y"), (r["lines"][0] if r["lines"] else "")[:40])
    known["texts"][r["id"]] = "\n".join(r["lines"])
    # the first text is the reference; after an edit is logged and the export is corrected, the new text
    # becomes the reference, so one edit produces one change record and not one per pull
    if r["id"] not in known["hashes"] or any(c["id"] == r["id"] for c in changes):
        known["hashes"][r["id"]] = body_hash(r["lines"])
known["edited_messages"] = len(changes)
newest = rows[-1] if rows else None
known["last_id"] = newest["id"] if newest else known.get("last_id")
known["pulled_at"] = dt.datetime.now(CAIRO).strftime("%Y-%m-%dT%H:%M%z")
known["appended_messages"] = len(chunks)
known["note"] = "read-only pull %s; appended %d" % (dt.datetime.now(CAIRO).strftime("%Y-%m-%d %H:%M"), len(chunks))
tmp = IDS + ".tmp"
json.dump(known, open(tmp, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
os.replace(tmp, IDS)
print("appended %d  rewritten-in-place %d" % (len(chunks), len(changes)), flush=True)
