# Connecting the shipments system to the dashboard

The dashboard keeps its own database (SQLite file `/data/app.db` on Railway). The shipments system sends data to it over HTTPS. No Excel is involved.

All calls: `POST`, header `Authorization: Bearer <INGEST KEY>`, header `Content-Type: application/json`. The key is created by the admin in the dashboard (Users tab, "مفتاح الرفع"). Re-creating it cancels the old one.

## 1) Meters (one row per meter): `POST /api/ingest-visits`

Send a meter every time its status, resolution or reason changes. It updates by `serial`, so sending it again is safe (no duplicates).

| Field | Meaning | Required |
|---|---|---|
| `serial` | meter number | yes |
| `shipments` | number of shipments for this meter (if omitted, counted from the shipment rows below) | no |
| `status` | the problem / status, e.g. `timed out` | no |
| `resolved` | `true` = solved, `false` = not solved, `null` = unknown | no |
| `reason` | solved by what (free text, e.g. "تعديل السلك") | no |
| `visited` | technician visit date `YYYY-MM-DD` | no |

Example:
```
curl -X POST https://<APP-URL>/api/ingest-visits \
  -H "Authorization: Bearer <INGEST KEY>" -H "Content-Type: application/json" \
  -d '{"rows":[{"serial":"20013584","shipments":17,"status":"timed out","resolved":true,"reason":"تعديل السلك","visited":"2026-11-29"}]}'
```
Answer: `{"ok":true,"rows":1,"total":<all meters>}`. Up to 20,000 rows per call.

## 2) Shipments (one row per shipment): `POST /api/ingest-details`

Body: `{"date":"YYYY-MM-DD","rows":[{"id","amount","serial","unit","problem","sdate"}]}`. Send the full day (it replaces that day). `problem` empty or `N-A` = no status yet ("جاري العمل عليها"). The four top numbers, the summary table and the problem meters list are all calculated from these rows.

## 3) Daily totals: `POST /api/ingest`
Uses the environment key `INGEST_TOKEN`. Body = the daily report JSON (see `seed/*.json`).

## What appears where
- Field Water tab: from (2) and (3).
- Problem Meters: from (2).
- Technician Visits and Success Water (table + pie by `reason`): from (1).

## Rules
Rows older than 30 days are removed for shipments and reports. Meters in (1) are kept. Back up the `/data` volume.
