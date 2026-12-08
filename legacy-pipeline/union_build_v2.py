#!/usr/bin/env python3
"""Build "الكل" = union of Mustafa's Excel file + the whole WhatsApp chat.

Rule (his decision):
  - one row per (modem, meter) pair seen in either source
  - Meter Last Update = the later of the two dates (the chat is newer in every
    conflict we measured, so this is also "the chat wins")
  - Building Number from the Meter sheet by Meter ID (his file / chat value only
    as a fallback when the meter is absent from the Meter sheet)
  - every other attribute from the Meter sheet, exactly like the per-date files
"""
import config as C
import sys, json, datetime as dt, csv, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import by_date_v2 as B  # runs the per-date build; gives enr / pub_all
import openpyxl
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.utils import get_column_letter

HIS = C.HIS_XLSX
OUT = C.ALL_DIR
PLACEHOLDERS = {"", "غير مذكور", "غير محدد", "nan", "None"}

os.makedirs(OUT, exist_ok=True)

# ---------- chat pairs ----------
pairs = {}          # (modem, serial) -> date
src = {}
chat_bld = {}       # (modem, serial) -> building text from the chat block
for b in B.blocks:
    d = B.dk(b["date"])
    for s in b["serials"]:
        k = (str(b["modem"]).strip(), s.strip())
        chat_bld.setdefault(k, str(b.get("building") or "").strip())
        if k not in pairs or d < pairs[k]:
            pairs[k] = d
            src[k] = "chat"
chat_only_pairs = len(pairs)
# ---------- his file ----------
wb = openpyxl.load_workbook(HIS, read_only=True, data_only=True)
ws = wb.active
it = ws.iter_rows(values_only=True)
next(it)
his = {}
for r in it:
    if not r or r[3] is None:
        continue
    gw, mod, bld, mid, upd = r[0], r[1], r[2], r[3], r[4]
    key = (str(int(mod)) if isinstance(mod, (int, float)) else str(mod).strip(), str(int(mid)) if isinstance(mid, (int, float)) else str(mid).strip())
    d = upd.date() if isinstance(upd, dt.datetime) else None
    his[key] = {"date": d, "building": "" if bld is None else str(bld).strip(), "gateway": "" if gw is None else str(gw).strip()}
wb.close()

file_only = [k for k in his if k not in pairs]
conflicts = 0
for k, v in his.items():
    if k in pairs and v["date"] and v["date"] != pairs[k]:
        conflicts += 1
    if k in pairs and v["date"] and v["date"] > pairs[k]:
        pairs[k] = v["date"]
        src[k] = "file"
    elif k not in pairs:
        pairs[k] = v["date"]
        src[k] = "file"

# ---------- rows ----------
MD_COLS = B.MD_COLS
rows, cust_rows_out = [], []
empty_building = 0
nomatch = 0
for (modem, serial), d in sorted(pairs.items(), key=lambda kv: (kv[1] or dt.date(1970, 1, 1), kv[0][0], kv[0][1])):
    last = d.strftime("%d/%m/%Y") if d else ""
    if serial in B.enr.index:
        r = B.enr.loc[serial]
        row = [r[c] for c in MD_COLS]
        if not str(row[10]).strip():
            empty_building += 1
            fb = his.get((modem, serial), {}).get("building", "")
            if fb not in PLACEHOLDERS:
                row[10] = fb
        prow = B.pub_all.loc[serial] if serial in B.pub_all.index else None
        cust_rows_out.append([serial, "" if prow is None else prow["Customer Name"], "" if prow is None else prow["ID"]])
    else:
        nomatch += 1
        fb = his.get((modem, serial), {}).get("building", "")
        if fb in PLACEHOLDERS:
            fb = chat_bld.get((modem, serial), "")
        row = [serial, serial] + [""] * 8 + [fb] + [""] * 14
        cust_rows_out.append([serial, "", ""])
    rows.append(row + [modem, last])

HEAD = MD_COLS + ["Modem No", "Meter Last Update"]

with open(os.path.join(OUT, "meter_all.csv"), "w", newline="", encoding="utf-8") as fh:
    w = csv.writer(fh)
    w.writerow(HEAD)
    w.writerows(rows)
with open(os.path.join(OUT, "customer_all.csv"), "w", newline="", encoding="utf-8") as fh:
    w = csv.writer(fh)
    w.writerow(["Meter NO", "Customer Name", "ID"])
    w.writerows(cust_rows_out)

wbk = Workbook()
w1 = wbk.active
w1.title = "Meter Details"
w1.append(HEAD)
for r in rows:
    w1.append(r)
w2 = wbk.create_sheet("customer PUBLISH")
w2.append(["Meter NO", "Customer Name", "ID"])
for r in cust_rows_out:
    w2.append(r)
for sheet, n in ((w1, len(HEAD)), (w2, 3)):
    for i in range(1, n + 1):
        sheet.column_dimensions[get_column_letter(i)].width = 18
    for c in sheet[1]:
        c.font = Font(bold=True)
wbk.save(os.path.join(OUT, "workbook_all.xlsx"))

modems = {k[0] for k in pairs}
print(json.dumps({
    "rows": len(rows),
    "distinct_modems": len(modems),
    "distinct_meters": len({k[1] for k in pairs}),
    "from_chat_pairs": chat_only_pairs,
    "from_file_pairs": len(his),
    "only_in_file": len(file_only),
    "only_in_chat": len([k for k in pairs if k not in his]),
    "in_both": len([k for k in pairs if k in his]),
    "date_conflicts": conflicts,
    "meters_not_in_meter_sheet": nomatch,
    "empty_building_after_fallback": empty_building,
    "date_min": min((d for d in pairs.values() if d), default=None).strftime("%d/%m/%Y") if any(pairs.values()) else "",
    "date_max": max((d for d in pairs.values() if d), default=None).strftime("%d/%m/%Y") if any(pairs.values()) else "",
}, ensure_ascii=False, default=str))
