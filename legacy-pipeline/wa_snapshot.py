#!/usr/bin/env python3
"""Turn the listener's spool into the pull file append_pull.py reads (replaces the browser pull).

Refuses (exit 6) when the listener is not alive: no heartbeat, a heartbeat older than 10 minutes, not
connected, or its group not found. A dead listener must never look like "no new messages".
One line per message id: the original time and sender, the latest text (an edit wins), a deleted
message becomes the placeholder text append_pull skips. Edits or deletes of a message older than
the window (or from before the listener started) are dropped: their original time is unknown.
"""
import config as C
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

SPOOL = os.path.join(C.TMP, "wa_spool.jsonl")
HB = os.path.join(C.TMP, "wa_listener.heartbeat")
DAYS = float(os.environ.get("WA_SNAPSHOT_DAYS", "3"))
DELETED = "تم حذف هذه الرسالة"
MAX_HB_AGE = 600

try:
    hb = json.load(open(HB, encoding="utf-8"))
except Exception:
    print("listener heartbeat missing: the listener is not running"); sys.exit(6)
age = time.time() - hb.get("at", 0) / 1000.0
if age > MAX_HB_AGE:
    print("listener heartbeat is %d minutes old: the listener is down" % (age // 60)); sys.exit(6)
if not hb.get("connected"):
    print("listener is not connected to WhatsApp"); sys.exit(6)
if not hb.get("group_ok"):
    print("listener could not find its group"); sys.exit(6)

recs = []
if os.path.exists(SPOOL):
    for ln in open(SPOOL, encoding="utf-8"):
        ln = ln.strip()
        if ln:
            try:
                recs.append(json.loads(ln))
            except ValueError:
                pass            # a half-written last line: ignored, it is complete in the next snapshot

orig, last = {}, {}
for r in recs:
    if r.get("kind") == "msg":
        orig.setdefault(r["id"], r)
    last[r["id"]] = r
cut = time.time() - DAYS * 86400
out, dropped = [], 0
for i, o in orig.items():
    if o["ts"] < cut:
        continue
    l = last[i]
    txt = DELETED if l["kind"] == "revoke" else (l["txt"] if l["kind"] in ("edit", "msg") else o["txt"])
    out.append({"id": i, "pre": o["pre"], "txt": txt, "_ts": o["ts"]})
dropped = len([i for i in last if i not in orig])
out.sort(key=lambda x: x["_ts"], reverse=True)
with open(C.PULL_JSONL + ".tmp", "w", encoding="utf-8") as f:
    for x in out:
        x.pop("_ts")
        f.write(json.dumps(x, ensure_ascii=False) + "\n")
os.replace(C.PULL_JSONL + ".tmp", C.PULL_JSONL)
print("snapshot: %d messages from the last %g days (%d edit/delete events without a known original dropped)" % (len(out), DAYS, dropped))
