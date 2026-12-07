# Deployment

Push to `operations-live` -> GitHub Actions builds, uploads over SSH (port 2321) and runs `deploy/remote-deploy.sh`.

Server layout (`/var/www/rfidams`): `app/` (api, db, scripts), `web/` (built site), `shared/.env` (production secrets, never in git), `shared/files/`.

## One-time database setup (already done on the server)
Run as the Postgres superuser. RLS is forced on tables, so the migrating user needs BYPASSRLS:

    CREATE ROLE rfidams_app LOGIN CREATEROLE BYPASSRLS PASSWORD '...';
    CREATE DATABASE rfidams OWNER rfidams_app;

## Operations
- Logs: `pm2 logs rfidams-api`
- Restart: `pm2 restart rfidams-api`
- Config change: edit `/var/www/rfidams/shared/.env`, then restart.
