#!/usr/bin/env bash
# For the failure demo: gives the live system a wrong Meta token, then puts the real one back from .env.
#   scripts/demo-token.sh break
#   scripts/demo-token.sh restore
set -euo pipefail
cd "$(dirname "$0")/.."
project=hydpvxuftnmgwdqurtye
umask 077
file=$(mktemp); trap 'rm -f "$file"' EXIT
case "${1:-}" in
  break) echo 'META_PAGE_TOKEN=wrong' > "$file" ;;
  restore) grep '^META_PAGE_TOKEN=.' .env > "$file" ;;
  *) echo "Usage: scripts/demo-token.sh break|restore"; exit 1 ;;
esac
npx --yes supabase secrets set --env-file "$file" "--remote=$project" --yes < /dev/null > /dev/null
echo "Done: $1. Wait 10 seconds before the next step."
