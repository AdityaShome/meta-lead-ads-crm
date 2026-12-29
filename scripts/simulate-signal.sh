#!/usr/bin/env bash
# Sends a correctly signed lead signal, the same way Meta does.
# Uses: re-send a real leadgen_id to show duplicates are blocked, or test the flow if Meta blocks the account.
#   scripts/simulate-signal.sh <leadgen_id> <form_id>
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a
: "${WEBHOOK_URL:?Run: export WEBHOOK_URL=https://YOUR-PROJECT.supabase.co/functions/v1/meta-webhook}"
body=$(printf '{"object":"page","entry":[{"id":"%s","time":%s,"changes":[{"field":"leadgen","value":{"leadgen_id":"%s","form_id":"%s","page_id":"%s","created_time":%s}}]}]}' \
  "$META_PAGE_ID" "$(date +%s)" "$1" "$2" "$META_PAGE_ID" "$(date +%s)")
signature=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$META_APP_SECRET" | sed 's/^.* //')
curl -sS -w '\nHTTP %{http_code}\n' "$WEBHOOK_URL" -H 'Content-Type: application/json' \
  -H "X-Hub-Signature-256: sha256=$signature" --data-raw "$body"
