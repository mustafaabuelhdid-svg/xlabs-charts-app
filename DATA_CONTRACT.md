# Data contract (for moving the source from Excel to the company system)

The dashboard reads only from its own database (SQLite, `/data/app.db`). Nothing needs Excel. Three feeds, all JSON over HTTPS.

| Feed | Endpoint | Auth | Body |
|---|---|---|---|
| Daily numbers | `POST /api/ingest` | `Authorization: Bearer $INGEST_TOKEN` (env var) | the report JSON (`date`, `totals`, `types`, `buildings`, `hours`) |
| Shipment rows (one row per shipment) | `POST /api/ingest-details` | `Authorization: Bearer <ingest key>` (admin creates it in Users) | `{ "date": "YYYY-MM-DD", "rows": [ {"id","amount","serial","unit","problem","sdate"} ] }`. `problem` is empty or `N-A` when the meter has no status yet. |
| Technician visits (cumulative) | `POST /api/ingest-visits` | same ingest key | `{ "rows": [ {"serial": "20013584", "resolved": true, "visited": "2026-11-28", "problem": "optional", "note": "optional"} ] }`. Upsert by `serial`. `resolved`: true / false / null (unknown). |

How the screens are computed from the rows (so the company can reproduce them in SQL):
- Total shipments = rows. Total meters = distinct `serial`.
- Problem meters = distinct `serial` where `problem` is not empty / `N-A`; their shipments = rows of those meters. A meter appears once (no duplicates).
- "جاري العمل عليها" = distinct `serial` with no status, and their rows. A meter is never counted in both groups.
- Technician visits keep their own table (`visits`), never purged. Shipments per visited meter come from the latest shipment rows.

Shipment rows and reports older than 30 days are purged; `visits` are kept.
