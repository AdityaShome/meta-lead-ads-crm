-- Runs the retry worker every minute and the missed-lead check every 15 minutes.
-- Needs two Vault secrets, project_url and cron_secret (see SETUP.md, step 3).
create extension if not exists pg_cron;
create extension if not exists pg_net;

create function public.call_function(p_name text) returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url')
               || '/functions/v1/' || p_name,
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body    := '{}'::jsonb,
    timeout_milliseconds := 55000)
$$;
revoke execute on function public.call_function(text) from public, anon, authenticated;

select cron.schedule('process-jobs', '* * * * *',    $$select public.call_function('process-jobs')$$);
select cron.schedule('reconcile',    '*/15 * * * *', $$select public.call_function('reconcile')$$);
