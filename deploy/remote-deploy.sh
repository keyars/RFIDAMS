#!/usr/bin/env bash
# Runs on the server after the files are uploaded.
set -euo pipefail
ROOT=/var/www/rfidams
APP=$ROOT/app

ln -sf $ROOT/shared/.env $APP/apps/api/.env
ln -sf $ROOT/shared/.env $APP/db/.env

(cd $APP/apps/api && npm ci --no-audit --no-fund)
(cd $APP/db && npm ci --no-audit --no-fund && npm run migrate)

cd $APP
pm2 startOrReload ecosystem.config.cjs --only rfidams-api --update-env
pm2 save

# Health check
for i in $(seq 1 15); do
  if curl -fsS -o /dev/null http://127.0.0.1:4510/api/health 2>/dev/null || curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4510/ | grep -qE '^[1-4]'; then
    echo "API is up"; exit 0
  fi
  sleep 2
done
echo "API did not come up"; pm2 logs rfidams-api --lines 40 --nostream; exit 1
