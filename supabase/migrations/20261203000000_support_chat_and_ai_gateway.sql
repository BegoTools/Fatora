-- Fatora ERP — Two-Way Support Chat, Platform Admin & Multi-Provider AI Gateway
-- Safe, idempotent migration matching enterprise RLS & private-schema helper conventions.

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

-- 1. Platform Admins registry (strictly in private schema)
create table if not exists private.platform_admins (
  email text primary key,
  created_at timestamptz not null default timezone('utc', now())
);

revoke all on table private.platform_admins from public, anon, authenticated;

insert into private.platform_admins (email)
values ('ahmed.mabrouk.dev@gmail.com')
on conflict do nothing;

create or replace function private.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists (
    select 1
    from auth.users u
    join private.platform_admins pa on lower(u.email) = lower(pa.email)
    where u.id = auth.uid()
  );
$$;

revoke all on function private.is_platform_admin() from public, anon, authenticated;

create or replace function public.get_my_platform_admin_status()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select private.is_platform_admin();
$$;

revoke all on function public.get_my_platform_admin_status() from public, anon;
grant execute on function public.get_my_platform_admin_status() to authenticated;

-- 2. Extend public.support_tickets (remains append-only for authenticated)
alter table public.support_tickets
  add column if not exists last_message_at timestamptz not null default timezone('utc', now()),
  add column if not exists unread_by_user integer not null default 0,
  add column if not exists email_thread_id text,
  add column if not exists email_delivery_status text not null default 'pending',
  add column if not exists email_delivery_error text;

alter table public.support_tickets
  drop constraint if exists support_tickets_email_delivery_status_check;

alter table public.support_tickets
  add constraint support_tickets_email_delivery_status_check
  check (email_delivery_status in ('pending', 'sent', 'not_configured', 'failed', 'rate_limited'));

create index if not exists support_tickets_last_message_idx
  on public.support_tickets (last_message_at desc);

create or replace function private.enforce_support_ticket_scope()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  caller_uid uuid;
  caller_team uuid;
  daily_tickets integer;
begin
  caller_uid := auth.uid();
  if caller_uid is null then
    raise exception 'Authentication required to submit support ticket' using errcode = '42501';
  end if;

  if not private.is_platform_admin() then
    select count(*)
    into daily_tickets
    from public.support_tickets st
    where st.reporter_user_id = caller_uid
      and st.created_at >= (timezone('utc', now()) - interval '24 hours');

    if daily_tickets >= 5 then
      raise exception 'support_ticket_rate_limited' using errcode = 'P0001';
    end if;
  end if;

  new.reporter_user_id := caller_uid;
  new.status := 'open';
  new.unread_by_user := 0;
  new.last_message_at := timezone('utc', now());
  new.email_thread_id := null;
  new.email_delivery_status := 'pending';
  new.email_delivery_error := null;

  if new.team_id is not null then
    caller_team := private.get_my_team_id();
    if caller_team is null or new.team_id is distinct from caller_team then
      raise exception 'Support ticket team must match authenticated member team' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_support_ticket_scope() from public, anon, authenticated;

drop policy if exists "Reporters or team admins read support tickets" on public.support_tickets;
create policy "Reporters or team admins read support tickets"
  on public.support_tickets for select to authenticated
  using (
    reporter_user_id = (select auth.uid())
    or (team_id is not null and (select private.is_team_administrator(team_id)))
    or (select private.is_platform_admin())
  );

-- 3. Two-way Support Chat Messages
create table if not exists public.support_messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.support_tickets(id) on delete cascade,
  ticket_ref text not null,
  sender_type text not null check (sender_type in ('user', 'support')),
  sender_user_id uuid,
  sender_name text,
  body text not null check (char_length(btrim(body)) between 1 and 2000),
  email_message_id text unique,
  delivered_via text not null default 'in_app' check (delivered_via in ('in_app', 'gmail_reply', 'email_sync')),
  created_at timestamptz not null default timezone('utc', now())
);

create index if not exists support_messages_ticket_created_idx
  on public.support_messages (ticket_id, created_at asc);

create index if not exists support_messages_ref_created_idx
  on public.support_messages (ticket_ref, created_at asc);

create index if not exists support_messages_sender_created_idx
  on public.support_messages (sender_user_id, created_at desc);

-- Backfill existing tickets with their initial user message if none exists
insert into public.support_messages (
  ticket_id,
  ticket_ref,
  sender_type,
  sender_user_id,
  sender_name,
  body,
  delivered_via,
  created_at
)
select
  st.id,
  st.ticket_ref,
  'user',
  st.reporter_user_id,
  null,
  st.description,
  'in_app',
  st.created_at
from public.support_tickets st
where not exists (
  select 1 from public.support_messages sm where sm.ticket_id = st.id
);

create or replace function private.enforce_support_message_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  parent_ticket record;
  caller_uid uuid;
  is_admin boolean;
  ticket_msg_count integer;
  hourly_msg_count integer;
  daily_msg_count integer;
begin
  select id, ticket_ref, reporter_user_id, status
  into parent_ticket
  from public.support_tickets
  where id = new.ticket_id;

  if not found then
    raise exception 'support_ticket_not_found' using errcode = '23503';
  end if;

  new.ticket_ref := parent_ticket.ticket_ref;
  new.body := btrim(new.body);

  -- Inbound webhook / Edge Function running with service_role
  if coalesce(auth.role(), '') = 'service_role' or current_user = 'service_role' then
    if new.sender_type not in ('user', 'support') then
      new.sender_type := 'support';
    end if;
    return new;
  end if;

  caller_uid := auth.uid();
  if caller_uid is null then
    raise exception 'Authentication required to send support message' using errcode = '42501';
  end if;

  is_admin := private.is_platform_admin();

  if is_admin then
    if new.sender_type not in ('user', 'support') then
      new.sender_type := 'support';
    end if;
    new.sender_user_id := caller_uid;
    if new.delivered_via is null then
      new.delivered_via := 'in_app';
    end if;
    return new;
  end if;

  -- Regular user checks
  if parent_ticket.reporter_user_id is distinct from caller_uid then
    raise exception 'Forbidden: cannot post to another user ticket' using errcode = '42501';
  end if;

  if parent_ticket.status = 'closed' then
    raise exception 'support_ticket_closed' using errcode = 'P0001';
  end if;

  select count(*) into ticket_msg_count
  from public.support_messages sm
  where sm.ticket_id = parent_ticket.id;

  if ticket_msg_count >= 100 then
    raise exception 'support_ticket_message_limit' using errcode = 'P0001';
  end if;

  select count(*) into hourly_msg_count
  from public.support_messages sm
  where sm.sender_user_id = caller_uid
    and sm.sender_type = 'user'
    and sm.created_at >= (timezone('utc', now()) - interval '1 hour');

  if hourly_msg_count >= 30 then
    raise exception 'support_message_hourly_limit' using errcode = 'P0001';
  end if;

  select count(*) into daily_msg_count
  from public.support_messages sm
  where sm.sender_user_id = caller_uid
    and sm.sender_type = 'user'
    and sm.created_at >= (timezone('utc', now()) - interval '24 hours');

  if daily_msg_count >= 100 then
    raise exception 'support_message_daily_limit' using errcode = 'P0001';
  end if;

  new.sender_type := 'user';
  new.sender_user_id := caller_uid;
  new.delivered_via := 'in_app';
  return new;
end;
$$;

create or replace function private.sync_ticket_on_support_message()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if new.sender_type = 'support' then
    update public.support_tickets
    set last_message_at = new.created_at,
        unread_by_user = unread_by_user + 1,
        status = case when status = 'open' then 'in_progress' else status end
    where id = new.ticket_id;
  else
    update public.support_tickets
    set last_message_at = new.created_at,
        status = case when status = 'resolved' then 'open' else status end
    where id = new.ticket_id;
  end if;
  return new;
end;
$$;

create or replace function private.seed_first_support_message()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if not exists (select 1 from public.support_messages where ticket_id = new.id) then
    insert into public.support_messages (
      ticket_id,
      ticket_ref,
      sender_type,
      sender_user_id,
      sender_name,
      body,
      delivered_via,
      created_at
    ) values (
      new.id,
      new.ticket_ref,
      'user',
      new.reporter_user_id,
      null,
      new.description,
      'in_app',
      new.created_at
    );
  end if;
  return new;
end;
$$;

drop trigger if exists support_messages_guard on public.support_messages;
create trigger support_messages_guard
  before insert on public.support_messages
  for each row execute function private.enforce_support_message_guard();

drop trigger if exists support_messages_sync_ticket on public.support_messages;
create trigger support_messages_sync_ticket
  after insert on public.support_messages
  for each row execute function private.sync_ticket_on_support_message();

drop trigger if exists support_tickets_seed_first_message on public.support_tickets;
create trigger support_tickets_seed_first_message
  after insert on public.support_tickets
  for each row execute function private.seed_first_support_message();

revoke all on function private.enforce_support_message_guard() from public, anon, authenticated;
revoke all on function private.sync_ticket_on_support_message() from public, anon, authenticated;
revoke all on function private.seed_first_support_message() from public, anon, authenticated;

alter table public.support_messages enable row level security;
revoke all on table public.support_messages from anon, public, authenticated;
grant select, insert on table public.support_messages to authenticated;

drop policy if exists "Users or platform admins read support messages" on public.support_messages;
drop policy if exists "Users or platform admins insert support messages" on public.support_messages;

create policy "Users or platform admins read support messages"
  on public.support_messages for select to authenticated
  using (
    exists (
      select 1 from public.support_tickets st
      where st.id = ticket_id
        and (
          st.reporter_user_id = (select auth.uid())
          or (select private.is_platform_admin())
        )
    )
  );

create policy "Users or platform admins insert support messages"
  on public.support_messages for insert to authenticated
  with check (
    sender_user_id = (select auth.uid())
    and exists (
      select 1 from public.support_tickets st
      where st.id = ticket_id
        and (
          st.reporter_user_id = (select auth.uid())
          or (select private.is_platform_admin())
        )
    )
  );

-- Safe RPCs for support chat
create or replace function public.mark_support_ticket_read(p_ticket_ref text)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  caller_uid uuid;
begin
  caller_uid := auth.uid();
  if caller_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  update public.support_tickets
  set unread_by_user = 0
  where ticket_ref = p_ticket_ref
    and reporter_user_id = caller_uid;
end;
$$;

create or replace function public.admin_update_support_ticket_status(p_ticket_ref text, p_status text)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_status not in ('open', 'in_progress', 'resolved', 'closed') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;

  update public.support_tickets
  set status = p_status
  where ticket_ref = p_ticket_ref;
end;
$$;

create or replace function public.get_my_support_usage()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  caller_uid uuid;
  tickets_today integer;
  messages_hour integer;
  messages_today integer;
begin
  caller_uid := auth.uid();
  if caller_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select count(*) into tickets_today
  from public.support_tickets st
  where st.reporter_user_id = caller_uid
    and st.created_at >= (timezone('utc', now()) - interval '24 hours');

  select count(*) into messages_hour
  from public.support_messages sm
  where sm.sender_user_id = caller_uid
    and sm.sender_type = 'user'
    and sm.created_at >= (timezone('utc', now()) - interval '1 hour');

  select count(*) into messages_today
  from public.support_messages sm
  where sm.sender_user_id = caller_uid
    and sm.sender_type = 'user'
    and sm.created_at >= (timezone('utc', now()) - interval '24 hours');

  return jsonb_build_object(
    'ticketsToday', coalesce(tickets_today, 0),
    'maxTicketsPerDay', 5,
    'messagesLastHour', coalesce(messages_hour, 0),
    'maxMessagesPerHour', 30,
    'messagesToday', coalesce(messages_today, 0),
    'maxMessagesPerDay', 100
  );
end;
$$;

revoke all on function public.mark_support_ticket_read(text) from public, anon;
revoke all on function public.admin_update_support_ticket_status(text, text) from public, anon;
revoke all on function public.get_my_support_usage() from public, anon;

grant execute on function public.mark_support_ticket_read(text) to authenticated;
grant execute on function public.admin_update_support_ticket_status(text, text) to authenticated;
grant execute on function public.get_my_support_usage() to authenticated;

-- Enable Realtime safely for support_messages & support_tickets
do $$
begin
  alter publication supabase_realtime add table public.support_messages;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.support_tickets;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;

-- 4. Multi-Provider AI Gateway (private tables + Platform Admin RPCs)
create table if not exists private.ai_gateway_config (
  id text primary key default 'default',
  active_provider text not null default 'auto',
  active_model text not null default 'auto',
  vision_provider text not null default 'auto',
  fallback_order jsonb not null default '["gemini","groq","openrouter","mistral","cerebras","github_models","cohere","cloudflare","huggingface","sambanova","nvidia","together","custom"]'::jsonb,
  provider_configs jsonb not null default '{}'::jsonb,
  max_requests_per_hour integer not null default 40 check (max_requests_per_hour between 1 and 5000),
  max_requests_per_day integer not null default 200 check (max_requests_per_day between 1 and 50000),
  updated_at timestamptz not null default timezone('utc', now()),
  updated_by uuid
);

insert into private.ai_gateway_config (id)
values ('default')
on conflict (id) do nothing;

create table if not exists private.ai_provider_secrets (
  provider_id text primary key,
  api_key text not null,
  updated_at timestamptz not null default timezone('utc', now()),
  updated_by uuid
);

create table if not exists private.ai_usage_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  provider_id text not null,
  model text not null,
  has_image boolean not null default false,
  status text not null,
  created_at timestamptz not null default timezone('utc', now())
);

create index if not exists ai_usage_logs_user_created_idx
  on private.ai_usage_logs (user_id, created_at desc);

revoke all on table private.ai_gateway_config from public, anon, authenticated;
revoke all on table private.ai_provider_secrets from public, anon, authenticated;
revoke all on table private.ai_usage_logs from public, anon, authenticated;

create or replace function public.admin_get_ai_gateway_config()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  cfg record;
  secrets_map jsonb;
begin
  if not private.is_platform_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select * into cfg
  from private.ai_gateway_config
  where id = 'default';

  select coalesce(
    jsonb_object_agg(
      s.provider_id,
      jsonb_build_object(
        'hasKey', true,
        'maskedHint', case
          when char_length(s.api_key) >= 4 then '••••' || right(s.api_key, 4)
          else '••••'
        end,
        'updatedAt', s.updated_at
      )
    ),
    '{}'::jsonb
  )
  into secrets_map
  from private.ai_provider_secrets s
  where char_length(btrim(s.api_key)) > 0;

  return jsonb_build_object(
    'activeProvider', coalesce(cfg.active_provider, 'auto'),
    'activeModel', coalesce(cfg.active_model, 'auto'),
    'visionProvider', coalesce(cfg.vision_provider, 'auto'),
    'fallbackOrder', coalesce(cfg.fallback_order, '["gemini","groq","openrouter","mistral","cerebras","github_models","cohere","cloudflare","huggingface","sambanova","nvidia","together","custom"]'::jsonb),
    'providerConfigs', coalesce(cfg.provider_configs, '{}'::jsonb),
    'maxRequestsPerHour', coalesce(cfg.max_requests_per_hour, 40),
    'maxRequestsPerDay', coalesce(cfg.max_requests_per_day, 200),
    'secrets', secrets_map,
    'updatedAt', cfg.updated_at
  );
end;
$$;

create or replace function public.admin_save_ai_gateway_config(
  p_active_provider text,
  p_active_model text,
  p_vision_provider text,
  p_fallback_order jsonb,
  p_provider_configs jsonb,
  p_max_per_hour integer,
  p_max_per_day integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  insert into private.ai_gateway_config (
    id,
    active_provider,
    active_model,
    vision_provider,
    fallback_order,
    provider_configs,
    max_requests_per_hour,
    max_requests_per_day,
    updated_at,
    updated_by
  )
  values (
    'default',
    coalesce(nullif(btrim(p_active_provider), ''), 'auto'),
    coalesce(nullif(btrim(p_active_model), ''), 'auto'),
    coalesce(nullif(btrim(p_vision_provider), ''), 'auto'),
    coalesce(p_fallback_order, '[]'::jsonb),
    coalesce(p_provider_configs, '{}'::jsonb),
    greatest(1, least(coalesce(p_max_per_hour, 40), 5000)),
    greatest(1, least(coalesce(p_max_per_day, 200), 50000)),
    timezone('utc', now()),
    auth.uid()
  )
  on conflict (id) do update set
    active_provider = excluded.active_provider,
    active_model = excluded.active_model,
    vision_provider = excluded.vision_provider,
    fallback_order = excluded.fallback_order,
    provider_configs = excluded.provider_configs,
    max_requests_per_hour = excluded.max_requests_per_hour,
    max_requests_per_day = excluded.max_requests_per_day,
    updated_at = excluded.updated_at,
    updated_by = excluded.updated_by;

  return public.admin_get_ai_gateway_config();
end;
$$;

create or replace function public.admin_set_ai_provider_secret(
  p_provider_id text,
  p_api_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  cleaned_id text;
  cleaned_key text;
begin
  if not private.is_platform_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  cleaned_id := btrim(coalesce(p_provider_id, ''));
  if cleaned_id not in (
    'gemini','groq','openrouter','mistral','cerebras','github_models',
    'cohere','cloudflare','huggingface','sambanova','nvidia','together','custom'
  ) then
    raise exception 'invalid_provider_id' using errcode = '22023';
  end if;

  cleaned_key := btrim(coalesce(p_api_key, ''));
  if cleaned_key = '' then
    delete from private.ai_provider_secrets where provider_id = cleaned_id;
    return jsonb_build_object('providerId', cleaned_id, 'hasKey', false);
  end if;

  insert into private.ai_provider_secrets (provider_id, api_key, updated_at, updated_by)
  values (cleaned_id, cleaned_key, timezone('utc', now()), auth.uid())
  on conflict (provider_id) do update set
    api_key = excluded.api_key,
    updated_at = excluded.updated_at,
    updated_by = excluded.updated_by;

  return jsonb_build_object(
    'providerId', cleaned_id,
    'hasKey', true,
    'maskedHint', case when char_length(cleaned_key) >= 4 then '••••' || right(cleaned_key, 4) else '••••' end
  );
end;
$$;

create or replace function public.get_ai_assistant_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  cfg record;
  has_any_secret boolean := false;
  has_vision_secret boolean := false;
  pid text;
  pconf jsonb;
  is_enabled boolean;
begin
  if auth.uid() is null then
    return jsonb_build_object('available', false, 'visionAvailable', false);
  end if;

  select * into cfg
  from private.ai_gateway_config
  where id = 'default';

  for pid in
    select s.provider_id
    from private.ai_provider_secrets s
    where char_length(btrim(s.api_key)) > 0
  loop
    pconf := coalesce(cfg.provider_configs -> pid, '{}'::jsonb);
    is_enabled := coalesce((pconf ->> 'enabled')::boolean, true);
    if is_enabled then
      has_any_secret := true;
      if pid in ('gemini', 'openrouter', 'mistral', 'cohere', 'github_models', 'cloudflare', 'huggingface', 'nvidia', 'together', 'custom') then
        has_vision_secret := true;
      end if;
    end if;
  end loop;

  return jsonb_build_object(
    'available', has_any_secret,
    'visionAvailable', has_vision_secret
  );
end;
$$;

revoke all on function public.admin_get_ai_gateway_config() from public, anon;
revoke all on function public.admin_save_ai_gateway_config(text, text, text, jsonb, jsonb, integer, integer) from public, anon;
revoke all on function public.admin_set_ai_provider_secret(text, text) from public, anon;
revoke all on function public.get_ai_assistant_status() from public, anon;

grant execute on function public.admin_get_ai_gateway_config() to authenticated;
grant execute on function public.admin_save_ai_gateway_config(text, text, text, jsonb, jsonb, integer, integer) to authenticated;
grant execute on function public.admin_set_ai_provider_secret(text, text) to authenticated;
grant execute on function public.get_ai_assistant_status() to authenticated;


-- Service-role-only runtime RPCs for Edge Functions (PostgREST does not expose private schema directly)
create or replace function public.internal_get_ai_gateway_runtime(
  p_user_id uuid,
  p_user_email text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  cfg record;
  secrets_map jsonb;
  is_admin boolean := false;
  usage_hour integer := 0;
  usage_day integer := 0;
begin
  select * into cfg
  from private.ai_gateway_config
  where id = 'default';

  select coalesce(
    jsonb_object_agg(s.provider_id, s.api_key),
    '{}'::jsonb
  )
  into secrets_map
  from private.ai_provider_secrets s
  where char_length(btrim(s.api_key)) > 0;

  if coalesce(btrim(p_user_email), '') <> '' then
    select exists (
      select 1 from private.platform_admins pa
      where lower(pa.email) = lower(btrim(p_user_email))
    ) into is_admin;
  end if;

  if p_user_id is not null then
    select count(*) into usage_hour
    from private.ai_usage_logs l
    where l.user_id = p_user_id
      and l.created_at >= (timezone('utc', now()) - interval '1 hour');

    select count(*) into usage_day
    from private.ai_usage_logs l
    where l.user_id = p_user_id
      and l.created_at >= (timezone('utc', now()) - interval '24 hours');
  end if;

  return jsonb_build_object(
    'config', jsonb_build_object(
      'active_provider', coalesce(cfg.active_provider, 'auto'),
      'active_model', coalesce(cfg.active_model, 'auto'),
      'vision_provider', coalesce(cfg.vision_provider, 'auto'),
      'fallback_order', coalesce(cfg.fallback_order, '[]'::jsonb),
      'provider_configs', coalesce(cfg.provider_configs, '{}'::jsonb),
      'max_requests_per_hour', coalesce(cfg.max_requests_per_hour, 40),
      'max_requests_per_day', coalesce(cfg.max_requests_per_day, 200)
    ),
    'secrets', secrets_map,
    'isPlatformAdmin', is_admin,
    'usageLastHour', coalesce(usage_hour, 0),
    'usageLastDay', coalesce(usage_day, 0)
  );
end;
$$;

create or replace function public.internal_log_ai_usage(
  p_user_id uuid,
  p_provider_id text,
  p_model text,
  p_has_image boolean,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  insert into private.ai_usage_logs (user_id, provider_id, model, has_image, status)
  values (p_user_id, p_provider_id, p_model, coalesce(p_has_image, false), p_status);
end;
$$;

revoke all on function public.internal_get_ai_gateway_runtime(uuid, text) from public, anon, authenticated;
revoke all on function public.internal_log_ai_usage(uuid, text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.internal_get_ai_gateway_runtime(uuid, text) to service_role;
grant execute on function public.internal_log_ai_usage(uuid, text, text, boolean, text) to service_role;
