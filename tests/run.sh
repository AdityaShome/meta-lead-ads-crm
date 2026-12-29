#!/usr/bin/env bash
# Needs deno and a throwaway Postgres database: DB=postgres://user:pass@host/db tests/run.sh [test file]
# To run the files side by side, give each its own database.
set -euo pipefail
cd "$(dirname "$0")/.."
psql "$DB" -qv ON_ERROR_STOP=1 <<'SQL'
drop schema public cascade; create schema public;
drop schema if exists auth cascade; create schema auth;
do $$ begin create role anon; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
grant usage on schema public, auth to anon, authenticated;
create function auth.uid() returns uuid language sql stable as $$ select current_setting('test.uid', true)::uuid $$;
SQL
psql "$DB" -qv ON_ERROR_STOP=1 -f supabase/migrations/001_schema.sql -f supabase/migrations/003_channels.sql
export SUPABASE_DB_URL="$DB" SUPABASE_URL=http://auth GRAPH_VERSION=v27.0 META_APP_SECRET=appsecret \
  META_VERIFY_TOKEN=verify META_PAGE_ID=PAGE META_PAGE_TOKEN=t TELEGRAM_BOT_TOKEN=alerts TELEGRAM_CHAT_ID=1 \
  WA_PHONE_NUMBER_ID=WAPHONE WA_TOKEN=t WA_TEMPLATE_NAME=hello_world WA_TEMPLATE_LANG=en_US CRON_SECRET=cron \
  TELEGRAM_LEADS_BOT_TOKEN=leads TELEGRAM_LEADS_WEBHOOK_SECRET=tgsecret IG_ACCOUNT_ID=IGACCOUNT IG_TOKEN=t
deno test --allow-env --allow-net --allow-read --allow-sys "${@:-tests/}"
