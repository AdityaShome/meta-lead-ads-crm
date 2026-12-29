-- Telegram and Instagram chats with leads. WhatsApp keeps matching by phone number.

create table public.chats (
  id              bigint generated always as identity primary key,
  channel         text not null check (channel in ('telegram','instagram')),
  external_id     text not null,                      -- Telegram chat ID or Instagram-scoped user ID
  display_name    text,
  phone           text,                               -- Telegram only, once the person shares their own number
  lead_id         bigint references public.leads(id) on delete set null,  -- null = not linked yet
  last_message_at timestamptz,
  created_at      timestamptz not null default now(),
  unique (channel, external_id)
);
create index chats_lead_idx on public.chats (lead_id);
create index chats_phone_idx on public.chats (phone);

alter table public.messages add column channel text not null default 'whatsapp'
  check (channel in ('whatsapp','telegram','instagram'));
alter table public.messages add column chat_id bigint references public.chats(id) on delete cascade;
alter table public.messages alter column phone drop not null;
-- WhatsApp messages belong to a phone number, all others to a chat. The chat knows its lead.
alter table public.messages add constraint messages_owner_check
  check ((channel = 'whatsapp' and phone is not null and chat_id is null)
      or (channel <> 'whatsapp' and chat_id is not null));

-- IDs are only unique inside one channel.
alter table public.messages rename column wa_message_id to channel_message_id;
alter table public.messages drop constraint messages_wa_message_id_key;
alter table public.messages add constraint messages_channel_message_id_key unique (channel, channel_message_id);
create index messages_chat_idx on public.messages (chat_id, created_at);

-- Staff link a chat to a lead, or unlink it by passing null.
create function public.link_chat(p_chat_id bigint, p_lead_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'not allowed'; end if;
  update public.chats set lead_id = p_lead_id where id = p_chat_id;
  if not found then raise exception 'chat not found'; end if;
end $$;

alter table public.chats enable row level security;
revoke all on public.chats from anon, authenticated;
grant select on public.chats to authenticated;
create policy staff_read on public.chats for select to authenticated using (public.is_staff());

revoke execute on function public.link_chat(bigint, bigint) from public, anon;
grant  execute on function public.link_chat(bigint, bigint) to authenticated;
