#!/usr/bin/env python3
"""Per-date API-request sheet: ID | Modem | Api Status for (create meter request end point).
ID = Meter NO (Meter Serial Number), Modem = Gateway Name (Modem) from the Meter sheet,
Api Status = 'Pending'. Population = the day's New list (+ optionally Modified).
Writes <date>/api_pending.csv and adds sheet 'Api Pending' to <date>/workbook.xlsx.
"""
import config as C
import csv, glob, os, sys
import pandas as pd
from openpyxl import load_workbook

# Meter sheet is the authority for the modem a meter belongs to (his decision).
_m = pd.read_pickle(C.M2_PKL)
MODEM_BY_SERIAL = {
    str(sn).strip(): str(mod).strip()
    for sn, mod in zip(_m["Meter Serial Number"], _m["Modem"])
    if str(sn).strip() and str(mod).strip() not in ("", "nan")
}

BASE = C.BY_DATE_DIR
HEADER = ["ID", "Modem", "Api Status for (create meter request end point)"]


USE_METER_MODEM = "--modem-from-meter" in sys.argv


def rows_for(date, include_modified=False):
    out, seen = [], set()
    files = ["new.csv"] + (["modified.csv"] if include_modified else [])
    for f in files:
        p = os.path.join(BASE, date, f)
        if not os.path.exists(p):
            continue
        with open(p, newline="", encoding="utf-8-sig") as fh:
            for r in csv.DictReader(fh):
                mid = (r.get("Meter ID") or r.get("Meter NO") or "").strip()
                if not mid or mid in seen:
                    continue
                seen.add(mid)
                gateway = (r.get("Gateway Name") or r.get("Gateway Name (Modem)") or "").strip()
                if USE_METER_MODEM:
                    gateway = MODEM_BY_SERIAL.get(mid, "") or gateway
                out.append([mid, gateway, "Pending"])
    return out


def main():
    include_modified = "--with-modified" in sys.argv
    dates = sorted(d for d in os.listdir(BASE) if os.path.isdir(os.path.join(BASE, d)))
    total = 0
    nomodem = 0
    for date in dates:
        rows = rows_for(date, include_modified)
        csvp = os.path.join(BASE, date, "api_pending.csv")
        with open(csvp, "w", newline="", encoding="utf-8-sig") as fh:
            w = csv.writer(fh)
            w.writerow(HEADER)
            w.writerows(rows)
        nomodem += sum(1 for r in rows if not r[1])
        total += len(rows)
        wbp = os.path.join(BASE, date, "workbook.xlsx")
        if os.path.exists(wbp):
            wb = load_workbook(wbp)
            if "Api Pending" in wb.sheetnames:
                del wb["Api Pending"]
            ws = wb.create_sheet("Api Pending")
            ws.append(HEADER)
            for r in rows:
                ws.append(r)
            wb.save(wbp)
        print(date, len(rows))
    print("TOTAL", total, "rows across", len(dates), "dates; rows with no modem:", nomodem)


if __name__ == "__main__":
    main()
