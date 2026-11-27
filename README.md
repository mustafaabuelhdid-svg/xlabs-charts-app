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
