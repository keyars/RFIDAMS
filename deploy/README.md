# Deployment

Push to `operations-live` -> GitHub Actions builds, uploads over SSH (port 2321) and runs `deploy/remote-deploy.sh`.

Server layout (`/var/www/rfidams`): `app/` (api, db, scripts), `web/` (built site), `shared/.env` (production secrets, never in git), `shared/files/`.

## One-time database setup (already done on the server)
Run as the Postgres superuser. RLS is forced on tables, so the migrating user needs BYPASSRLS:

    CREATE ROLE rfidams_app LOGIN CREATEROLE BYPASSRLS PASSWORD '...';
    CREATE DATABASE rfidams OWNER rfidams_app;

The API runs `SET ROLE app_api` on each request, so after the migrations create the `app_*` roles, grant them back to the login user (Postgres 16 only gives the creator admin rights, not SET):

    GRANT app_api, app_worker, app_readonly, app_migrator TO rfidams_app WITH SET TRUE, INHERIT FALSE;

## Operations
- Logs: `pm2 logs rfidams-api`
- Restart: `pm2 restart rfidams-api`
- Config change: edit `/var/www/rfidams/shared/.env`, then restart.

## Apache
- `ams.coreninesolutions.com`: serves `/var/www/rfidams/web` (single-page app) and proxies `/api` to `127.0.0.1:4510`. The web app calls `/api/...` as a relative URL, so this proxy is required.
- `api.ams.coreninesolutions.com`: proxies everything to `127.0.0.1:4510` (used by the handheld app).
- Config files: `/etc/apache2/sites-available/*ams.coreninesolutions.com*.conf` (not in this repo); TLS by certbot.

## Demo environment
The API runs with `NODE_ENV=development`, and the web build sets `VITE_SHOW_DEMO_LOGINS=true`. `AUTH_ENCRYPTION_KEY` must match the key the database was created with, or stored two-step secrets can't be read.
