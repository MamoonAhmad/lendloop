#!/usr/bin/env bash
# Imports the LendLoop HMAC credential and the workflows into the running n8n
# container, then publishes them. Safe to re-run: imports overwrite by id.
#
#   ./scripts/n8n-bootstrap.sh
#
# Reads LENDLOOP_HMAC_SECRET from .env.n8n. The secret is written to a temp file
# inside the container only for the import, then deleted.
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env.n8n ] || { echo "Missing .env.n8n (copy .env.n8n.example)"; exit 1; }
SECRET=$(grep -E '^LENDLOOP_HMAC_SECRET=' .env.n8n | cut -d= -f2-)
[ -n "$SECRET" ] || { echo "LENDLOOP_HMAC_SECRET is empty in .env.n8n"; exit 1; }

# Overridable so the same workflows work against a deployed Convex.
CONVEX_SITE_URL=${CONVEX_SITE_URL:-http://host.docker.internal:3211}

compose() { docker compose "$@"; }

echo "Importing credential..."
compose exec -T n8n sh -c 'umask 077; cat > /tmp/lendloop-cred.json && n8n import:credentials --input=/tmp/lendloop-cred.json; rm -f /tmp/lendloop-cred.json' <<JSON
[{"id":"LendLoopHmacCred","name":"LendLoop HMAC","type":"crypto","data":{"hmacSecret":"$SECRET"}}]
JSON

echo "Importing workflows (Convex at $CONVEX_SITE_URL)..."
for wf in n8n/workflows/*.json; do
  name=$(basename "$wf")
  # The Convex URL is configuration, not a secret: substituted at import time.
  sed "s#__CONVEX_SITE_URL__#$CONVEX_SITE_URL#g" "$wf" \
    | compose exec -T n8n sh -c "cat > /tmp/$name && n8n import:workflow --input=/tmp/$name; rm -f /tmp/$name"
done

echo "Publishing workflows..."
for id in LendLoopErrorWf1 LendLoopNotifyWf LendLoopRemindWf; do
  compose exec -T n8n n8n publish:workflow --id="$id"
done

echo "Restarting n8n so published workflows are live..."
compose restart n8n
echo "Done. Webhook: http://localhost:5678/webhook/lendloop-loan-events"
