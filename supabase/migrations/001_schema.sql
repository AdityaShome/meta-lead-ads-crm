-- Lead CRM schema. Every write by the system goes through edge functions.
-- Browser users only get what the policies at the bottom allow.

create table public.leads (
  id                 bigint generated always as identity primary key,
  leadgen_id         text not null unique,           -- Meta's ID. This is what blocks duplicates.
  page_id            text,
  form_id            text,
  form_name          text not null,
  full_name          text,
  phone              text check (phone ~ '^\+[1-9][0-9]{7,14}$'),  -- null when the number is unusable
  phone_raw          text,                            -- exactly what the person typed
  email              text,
  budget             text,
  preferred_location text,
  answers            jsonb not null default '{}',     -- every form answer
  submitted_at       timestamptz not null,
  submitted_at_ist   timestamp generated always as (submitted_at at time zone 'Asia/Kolkata') stored,
  stage              text not null default 'New'
                     check (stage in ('New','Contacted','Site visit','Won','Lost')),
  is_repeat_contact  boolean not null default false,  -- same phone enquired before; kept, not dropped
  source             text not null default 'webhook' check (source in ('webhook','reconcile')),
  created_at         timestamptz not null default now()
);
create index leads_phone_idx on public.leads (phone);
create index leads_submitted_idx on public.leads (submitted_at desc);

-- Work queue. A signal is saved here before Meta gets its 200.
create table public.jobs (
  id          bigint generated always as identity primary key,
  kind        text not null check (kind in ('fetch_lead','alert_lead')),
  key         text not null,                          -- the leadgen_id
  payload     jsonb not null default '{}',
  status      text not null default 'pending' check (status in ('pending','processing','done','dead')),
  attempts    int not null default 0,
  next_run_at timestamptz not null default now(),
  locked_at   timestamptz,
  last_error  text,
  created_at  timestamptz not null default now(),
  finished_at timestamptz,
  unique (kind, key)
);
create index jobs_due_idx on public.jobs (next_run_at) where status in ('pending','processing');

-- One row for every failed attempt.
create table public.job_failures (
  id         bigint generated always as identity primary key,
  job_id     bigint not null references public.jobs(id) on delete cascade,
  kind       text not null,
  key        text not null,
  attempt    int not null,
  error      text not null,
  failed_at  timestamptz not null default now()
);

create table public.messages (
  id            uuid primary key,                     -- made in the browser, so a double click sends once
  phone         text not null,
  lead_id       bigint references public.leads(id) on delete set null,
  direction     text not null check (direction in ('in','out')),
  kind          text not null default 'text' check (kind in ('text','template')),
  body          text not null,
  wa_message_id text unique,
  status        text not null check (status in ('sending','sent','delivered','read','failed','received')),
  error         text,
  sent_by       uuid,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index messages_phone_idx on public.messages (phone, created_at);

create table public.reconcile_runs (
  id            bigint generated always as identity primary key,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  forms_checked int not null default 0,
  leads_seen    int not null default 0,
  missing_found int not null default 0,
  error         text
);

-- Only people listed here can see leads, even if someone else creates a login.
create table public.staff (
  user_id uuid primary key,
  name    text not null
);

create function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as
$$ select exists (select 1 from public.staff where user_id = auth.uid()) $$;

create function public.retry_job(p_job_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'not allowed'; end if;
  update public.jobs set status = 'pending', attempts = 0, next_run_at = now()
   where id = p_job_id and status in ('dead','pending');
end $$;

alter table public.leads          enable row level security;
alter table public.jobs           enable row level security;
alter table public.job_failures   enable row level security;
alter table public.messages       enable row level security;
alter table public.reconcile_runs enable row level security;
alter table public.staff          enable row level security;

revoke all on public.leads, public.jobs, public.job_failures, public.messages,
              public.reconcile_runs, public.staff from anon, authenticated;
grant select on public.leads, public.jobs, public.job_failures, public.messages,
                public.reconcile_runs to authenticated;
grant update (stage) on public.leads to authenticated;

create policy staff_read   on public.leads          for select to authenticated using (public.is_staff());
create policy staff_stage  on public.leads          for update to authenticated using (public.is_staff()) with check (public.is_staff());
create policy staff_read   on public.jobs           for select to authenticated using (public.is_staff());
create policy staff_read   on public.job_failures   for select to authenticated using (public.is_staff());
create policy staff_read   on public.messages       for select to authenticated using (public.is_staff());
create policy staff_read   on public.reconcile_runs for select to authenticated using (public.is_staff());

revoke execute on function public.is_staff(), public.retry_job(bigint) from public, anon;
grant  execute on function public.is_staff(), public.retry_job(bigint) to authenticated;
