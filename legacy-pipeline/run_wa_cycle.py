#!/usr/bin/env python3
"""One WhatsApp cycle, run at 17:30 and 20:30 Cairo (see crontab.example).

    1. pull      wa_snapshot.py (listener, default) or wa_pull_driver.py (WA_SOURCE=browser) -> $PIPELINE_TMP/wa_pull.jsonl
    2. append    append_pull.py      only genuinely new messages go into the export (refuses on doubtful data)
    3. build     parse2, sim_v2, union_build_v2, api_sheet_v2 --with-modified
    4. upload    upload_v2.py

Every step must exit 0 before the next one starts, so a bad pull can never reach the dashboard.
When nothing new was appended, steps 3 and 4 are skipped. Only one cycle runs at a time (lock file).
Flags: --skip-pull (use the jsonl already on disk), --dry-run (pull + append preview, write and upload nothing).
"""
import config as C
import fcntl, json, os, subprocess, sys, time, datetime as dt
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
CAIRO = ZoneInfo("Africa/Cairo")
LOG_DIR = os.environ.get("WA_LOG_DIR", os.path.join(C.TMP, "wa-logs"))
os.makedirs(LOG_DIR, exist_ok=True)
LOG = os.path.join(LOG_DIR, "cycle-" + dt.datetime.now(CAIRO).strftime("%Y-%m-%d_%H%M") + ".log")
DRY = "--dry-run" in sys.argv
SKIP_PULL = "--skip-pull" in sys.argv


def say(msg):
    line = "[%s] %s" % (dt.datetime.now(CAIRO).strftime("%H:%M:%S"), msg)
    print(line, flush=True)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(line + "\n")


def step(name, args, timeout):
    say("START " + name)
    p = subprocess.run([sys.executable] + args, cwd=HERE, capture_output=True, text=True, timeout=timeout)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(p.stdout + p.stderr)
    tail = (p.stdout.strip().splitlines() or [""])[-1][:160]
    if p.returncode != 0:
        say("STOP  %s failed (exit %d). Nothing after it ran. %s" % (name, p.returncode, (p.stdout + p.stderr).strip()[-300:]))
        sys.exit(p.returncode or 1)
    say("OK    %s  %s" % (name, tail))


lock = open(os.path.join(C.TMP, "wa_cycle.lock"), "w")
try:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError:
    print("another cycle is running; this one does nothing")
    sys.exit(0)

say("cycle start (Cairo)%s" % (" [dry run]" if DRY else ""))
# WA_SOURCE=listener (default): the always-on linked-device listener, read through wa_snapshot.py
# WA_SOURCE=browser: the browser pull (wa_pull_driver.py)
SOURCE = os.environ.get("WA_SOURCE", "listener")
if not SKIP_PULL:
    if SOURCE == "browser":
        step("pull", ["wa_pull_driver.py"], 20 * 60)
    else:
        step("snapshot", ["wa_snapshot.py"], 120)
age = time.time() - os.path.getmtime(C.PULL_JSONL) if os.path.exists(C.PULL_JSONL) else None
if age is None or age > 45 * 60 or os.path.getsize(C.PULL_JSONL) == 0:
    say("STOP  the pull file is missing, empty or older than 45 minutes; nothing was appended")
    sys.exit(3)

step("append", ["append_pull.py"] + (["--dry-run"] if DRY else []), 120)
if DRY:
    say("dry run finished, nothing written")
    sys.exit(0)
_ids = json.load(open(C.LAST_IDS, encoding="utf-8"))
appended = int(_ids.get("appended_messages", 0))
edited = int(_ids.get("edited_messages", 0))
if appended == 0 and edited == 0:
    say("nothing new and nothing edited in the chat: build and upload skipped")
    sys.exit(0)
say("%d new messages appended, %d edited messages rewritten in the export" % (appended, edited))
step("parse", ["parse2.py"], 600)
step("sim", ["sim_v2.py"], 600)
step("build", ["union_build_v2.py"], 1800)
step("api_sheet", ["api_sheet_v2.py", "--with-modified"], 600)
step("upload", ["upload_v2.py"], 1800)
say("cycle done")
