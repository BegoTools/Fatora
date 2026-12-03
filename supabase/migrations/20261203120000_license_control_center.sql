-- Fatora ERP — Commercial License Control Center & Live Usage Telemetry
-- Safe, idempotent migration matching enterprise RLS & private-schema security rules.

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

-- 1. Admin desktop tool token hashes (strictly private, never exposed to clients)
create table if not exists private.license_admin_tokens (
  id uuid primary key default gen_random_uuid(),
  label text not null,
  token_hash text unique not null,
  created_at timestamptz not null default timezone('utc', now()),
  last_used_at timestamptz,
  revoked_at timestamptz
);

revoke all on table private.license_admin_tokens from public, anon, authenticated;

-- 2. Issued license keys registry
create table if not exists public.license_keys (
  id uuid primary key default gen_random_uuid(),
  key_code text unique not null,
  signed_token text,
  scope text not null check (scope in ('device', 'team', 'unbound')),
  status text not null default 'issued' check (status in ('issued', 'active', 'suspended', 'revoked', 'expired')),
  customer_label text not null,
  customer_phone text,
  notes text,
  is_lifetime boolean not null default true,
  expires_at timestamptz,
  max_devices integer not null default 1 check (max_devices >= 1),
  bound_device_fingerprint text,
  bound_team_id uuid,
  activated_at timestamptz,
  last_seen_at timestamptz,
  open_count integer not null default 0,
  last_ip text,
  last_country text,
  last_region text,
  last_city text,
  last_lat double precision,
  last_lon double precision,
  last_isp text,
  last_hostname text,
  last_os text,
  last_app_version text,
  last_user_email text,
  revoked_reason text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 3. License activation, app open, denial & remote admin control log
create table if not exists public.license_events (
  id uuid primary key default gen_random_uuid(),
  license_id uuid references public.license_keys(id) on delete cascade,
  key_code text not null,
  event_type text not null check (
    event_type in (
      'issued',
      'activated',
      'opened',
      'denied',
      'suspended',
      'reactivated',
      'revoked',
      'device_reset',
      'renamed',
      'extended'
    )
  ),
  device_fingerprint text,
  team_id uuid,
  user_email text,
  hostname text,
  os_info text,
  app_version text,
  ip_address text,
  country text,
  region text,
  city text,
  latitude double precision,
  longitude double precision,
  isp text,
  details text,
  created_at timestamptz not null default timezone('utc', now())
);

-- 4. Indexes for fast dashboard queries & lookups
create index if not exists license_keys_status_last_seen_idx
  on public.license_keys (status, last_seen_at desc);

create index if not exists license_keys_bound_team_idx
  on public.license_keys (bound_team_id)
  where bound_team_id is not null;

create index if not exists license_keys_bound_device_idx
  on public.license_keys (bound_device_fingerprint)
  where bound_device_fingerprint is not null;

create index if not exists license_events_license_created_idx
  on public.license_events (license_id, created_at desc);

create index if not exists license_events_created_idx
  on public.license_events (created_at desc);

-- 5. Safe updated_at trigger
create or replace function private.touch_license_keys_updated_at()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  new.updated_at := timezone('utc', now());
  return new;
end;
$$;

revoke all on function private.touch_license_keys_updated_at() from public, anon, authenticated;

drop trigger if exists trg_touch_license_keys_updated_at on public.license_keys;
create trigger trg_touch_license_keys_updated_at
  before update on public.license_keys
  for each row
  execute function private.touch_license_keys_updated_at();

-- 6. Strict RLS: only platform administrators (or service_role Edge Function) can access tables
alter table public.license_keys enable row level security;
alter table public.license_events enable row level security;

revoke all on table public.license_keys from public, anon, authenticated;
revoke all on table public.license_events from public, anon, authenticated;

grant select, insert, update, delete on table public.license_keys to authenticated;
grant select, insert on table public.license_events to authenticated;

drop policy if exists "Platform admins manage license keys" on public.license_keys;
create policy "Platform admins manage license keys"
  on public.license_keys
  for all
  to authenticated
  using ((select private.is_platform_admin()))
  with check ((select private.is_platform_admin()));

drop policy if exists "Platform admins read license events" on public.license_events;
create policy "Platform admins read license events"
  on public.license_events
  for select
  to authenticated
  using ((select private.is_platform_admin()));

drop policy if exists "Platform admins insert license events" on public.license_events;
create policy "Platform admins insert license events"
  on public.license_events
  for insert
  to authenticated
  with check ((select private.is_platform_admin()));

-- 7. Service-role-only RPCs so Edge Functions can validate/manage private.license_admin_tokens and private.platform_admins
create or replace function public.verify_license_admin_token(p_token_hash text)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  matched_id uuid;
  matched_label text;
begin
  select id, label
  into matched_id, matched_label
  from private.license_admin_tokens
  where token_hash = p_token_hash
    and revoked_at is null
  limit 1;

  if matched_id is null then
    return null;
  end if;

  update private.license_admin_tokens
  set last_used_at = timezone('utc', now())
  where id = matched_id;

  return matched_label;
end;
$$;

revoke all on function public.verify_license_admin_token(text) from public, anon, authenticated;
grant execute on function public.verify_license_admin_token(text) to service_role;

create or replace function public.is_email_platform_admin(p_email text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists (
    select 1
    from private.platform_admins pa
    where lower(pa.email) = lower(coalesce(p_email, ''))
  );
$$;

revoke all on function public.is_email_platform_admin(text) from public, anon, authenticated;
grant execute on function public.is_email_platform_admin(text) to service_role;
