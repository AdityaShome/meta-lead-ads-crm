#!/usr/bin/env bash
# Creates a real test lead through Meta's test lead API, with your own values instead of dummy text.
# Meta refuses a second one from here until the first is deleted. The testing tool's Delete button may not remove it.
#   scripts/create-test-lead.sh <form_id>
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a
form="${1:?Usage: scripts/create-test-lead.sh <form_id>}"
read -rp "Name: " name
read -rp "Phone (for example 09876543210): " phone
read -rp "Budget: " budget
read -rp "Preferred location: " location
fields=$(python3 -c 'import json, sys
keys = ["full_name", "phone_number", "what_is_your_budget?", "what_is_your_preferred_location?"]
print(json.dumps([{"name": k, "values": [v]} for k, v in zip(keys, sys.argv[1:])]))' "$name" "$phone" "$budget" "$location")
# The token goes through stdin, so it never shows in the process list.
curl -sS -w '\nHTTP %{http_code}\n' "https://graph.facebook.com/$GRAPH_VERSION/$form/test_leads" \
  --data-urlencode "field_data=$fields" -H @- <<< "Authorization: Bearer $META_PAGE_TOKEN"
