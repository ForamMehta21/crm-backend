#!/usr/bin/env bash
# Deploys one commit on the EC2 server. Run as the app user (ubuntu), not root.
#   bash scripts/deploy.sh <commit-sha>        (GitHub Actions calls this through AWS SSM)
#   bash scripts/deploy.sh origin/main         (manual deploy of the latest main)
#
# Steps: fetch -> checkout -> npm ci -> prisma migrate deploy -> pm2 reload -> health check.
# If anything fails, the previous commit is restored and restarted.
# Database migrations are NOT rolled back (they are additive; the old code keeps working).
set -Eeuo pipefail

TARGET="${1:-origin/main}"
APP_DIR="${APP_DIR:-$HOME/crm-backend}"
APP_NAME="${APP_NAME:-crm-api}"
PORT="${PORT:-5000}"
HEALTH_URL="http://127.0.0.1:${PORT}/api/health"

log() { echo "[deploy $(date -u +%H:%M:%S)] $*"; }

# Only one deploy at a time
exec 9>/tmp/crm-deploy.lock
flock -n 9 || { log "Another deploy is running. Aborting."; exit 1; }

cd "$APP_DIR"
PREV=$(git rev-parse HEAD)

log "Fetching ${TARGET}"
git fetch --prune --quiet origin
git checkout --force --quiet --detach "$TARGET"
NEW=$(git rev-parse HEAD)
log "Current: ${PREV:0:7}  ->  New: ${NEW:0:7}"

install() {
  log "Installing dependencies"
  npm ci --omit=dev --no-audit --no-fund --loglevel=error
}

restart() {
  export GIT_COMMIT
  GIT_COMMIT=$(git rev-parse --short HEAD)
  if pm2 describe "$APP_NAME" >/dev/null 2>&1; then
    pm2 reload "$APP_NAME" --update-env >/dev/null
  else
    pm2 start server.js --name "$APP_NAME" >/dev/null
  fi
  pm2 save >/dev/null
}

healthy() {
  for _ in $(seq 1 45); do
    if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

rollback() {
  trap - ERR; set +e
  log "FAILED. Rolling back to ${PREV:0:7}"
  git checkout --force --quiet --detach "$PREV"
  install
  restart
  if healthy; then log "Rolled back; ${PREV:0:7} is running."; else log "Rollback is NOT healthy. Check: pm2 logs ${APP_NAME}"; fi
  exit 1
}
trap rollback ERR

# The server's Node major version must match .nvmrc (see "Upgrading Node" in DEPLOY-AWS.md)
WANT_NODE=$(tr -dc '0-9' < .nvmrc 2>/dev/null || true)
HAVE_NODE=$(node -p 'process.versions.node.split(".")[0]')
if [ -n "$WANT_NODE" ] && [ "$HAVE_NODE" != "$WANT_NODE" ]; then
  log "Server runs Node ${HAVE_NODE}, this commit needs Node ${WANT_NODE}. Upgrade Node on the server first."
  false   # triggers rollback
fi

install

log "Applying database migrations"
npm run --silent db:migrate

log "Restarting ${APP_NAME}"
restart

log "Waiting for ${HEALTH_URL}"
if ! healthy; then
  pm2 logs "$APP_NAME" --lines 40 --nostream || true
  false   # triggers rollback
fi

trap - ERR
log "Deployed ${NEW:0:7}. $(curl -fsS "$HEALTH_URL")"
