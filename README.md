# لوحة شارتس (Charts dashboard)

Node 22 app, zero npm dependencies. Login, admin panel for users, animated dashboard.

## Run locally
    ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='at-least-8-chars' node server.js

## Deploy on Railway (Dockerfile build)
1. New service from the GitHub repo. Railway picks up `Dockerfile` / `railway.json`.
2. Add a Volume mounted at `/data` (holds the SQLite DB with users and sessions). Without it, users are lost on each deploy.
3. Variables: `ADMIN_EMAIL`, `ADMIN_PASSWORD` (creates the first admin only when there are no users; change the password in the panel afterwards), optional `INGEST_TOKEN` (random 32+ chars, enables `POST /api/ingest`), `DATA_DIR=/data` (already the Dockerfile default).
4. Generate a public domain. Health check: `/healthz`.

## Daily data
Each day a file `seed/YYYY-MM-DD.json` is added (by `gen_report.py`) and pushed to GitHub. On every boot the app imports any seed file whose date is not yet in the DB, so a push triggers a redeploy and the new day appears. Alternative without redeploy: `POST /api/ingest` with `Authorization: Bearer $INGEST_TOKEN` and the report JSON body.

## Security notes
Passwords: scrypt. Sessions: random token, HttpOnly + SameSite=Lax cookie (Secure behind HTTPS), 14 days. Login rate limit: 10 attempts per 15 min per IP. Users are created only by an admin; there is no public sign-up.

## Standing design rule for every project (set by the owner, 2026-11-30)
Any new project is built the same way as the existing ones:
- Tabs: Field / In Progress / Success.
- Status is registered per shipment, with a reason from the project's own reason lists (DB table `proj_reasons`, edited by the admin only). The meter state is derived: any problem shipment = Field, all solved = Success, otherwise In Progress.
- In Progress has the "Look up a meter or building" card at the top.
- A shipment that was in the previous pull and is missing from the new one is marked solved with reason "Modem offline" (add it to the project's solved list). Already-solved shipments are left alone. If it comes back in a later pull it returns to what it was (`proj_auto`).
- To add a project: add its key to `PROJ_KEYS`, `PROJECTS` (app.js), `ELEC_REASONS` / `ELEC_REASONS_V2` (server.js) with "Modem offline" in the solved list.
