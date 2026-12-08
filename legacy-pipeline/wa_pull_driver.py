#!/usr/bin/env python3
"""Read-only WhatsApp Web pull: runs the unchanged pull_whatsapp.js and saves what it returns.

First time only, to link the account (scan the QR code with the owner's phone):
    python3 wa_pull_driver.py --login
Every scheduled run after that uses the saved browser profile, headless:
    python3 wa_pull_driver.py

It never types, sends, replies, reacts or deletes: it only clicks the chat row, scrolls and reads the page.
The browser is started with timezone Africa/Cairo, so the message times match the chat as the team sees it.
Opening the chat marks it as read on the owner's phone, and WhatsApp can ban accounts that are automated:
that risk belongs to the account owner.

Needs:  pip install playwright && playwright install chromium
Env:    WA_PROFILE_DIR (default ~/.wa-profile), WA_CHAT_NAME (default "Legacy Modem")
Stops at the first message id that is already in LAST_IDS, or at the top of the chat.
"""
import config as C
import json, os, sys, time
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
PROFILE = os.environ.get("WA_PROFILE_DIR", os.path.expanduser("~/.wa-profile"))
CHAT = os.environ.get("WA_CHAT_NAME", "Legacy Modem")
LOGIN = "--login" in sys.argv
MAX_STEPS = 400
JS = open(os.path.join(HERE, "pull_whatsapp.js"), encoding="utf-8").read()

try:
    known = set(json.load(open(C.LAST_IDS, encoding="utf-8")).get("ids", {}))
except Exception:
    known = set()

with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(
        PROFILE, headless=not LOGIN, timezone_id="Africa/Cairo", locale="en-US",
        viewport={"width": 1400, "height": 2000})
    page = ctx.pages[0] if ctx.pages else ctx.new_page()
    page.goto("https://web.whatsapp.com/", wait_until="domcontentloaded")
    if LOGIN:
        print("Scan the QR code with the phone, wait until the chat list shows, then close the window.")
        page.wait_for_selector("#pane-side", timeout=0)
        time.sleep(5)
        ctx.close()
        sys.exit(0)
    try:
        page.wait_for_selector("#pane-side", timeout=90000)
    except Exception:
        print("the chat list never appeared: the session is probably logged out, run with --login")
        ctx.close()
        sys.exit(4)
    page.keyboard.press("Escape")             # closes the "what's new" window if it is up
    rows = page.query_selector_all('[data-testid="cell-frame-container"]')
    target = next((r for r in rows if CHAT in (r.inner_text() or "")), None)
    if not target:
        print("chat %r not found in the list" % CHAT)
        ctx.close()
        sys.exit(5)
    box = target.bounding_box()
    page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.wait_for_selector("#main [data-pre-plain-text]", timeout=60000)

    got, order, hit_known = {}, [], False
    out_path = C.PULL_JSONL
    open(out_path, "w").close()
    for step in range(MAX_STEPS):
        batch = page.evaluate(JS)              # the unchanged script: reads the page and scrolls up
        added = 0
        for m in batch:
            if m["id"] in got:
                continue
            got[m["id"]] = m
            order.append(m["id"])
            added += 1
            if m["id"] in known:
                hit_known = True
        with open(out_path, "w", encoding="utf-8") as f:   # saved every step: a reload loses nothing
            for i in order:
                f.write(json.dumps(got[i], ensure_ascii=False) + "\n")
        if hit_known:
            print("reached a message that is already known after %d steps" % (step + 1))
            break
        if added == 0:
            print("top of the chat reached after %d steps" % (step + 1))
            break
    ctx.close()
print("pulled %d messages -> %s" % (len(got), out_path))
