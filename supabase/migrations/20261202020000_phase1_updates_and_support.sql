-- Easy Store ERP — Phase 1: Approved Release Registry, Update Incident Telemetry & Support Tickets
-- Safe, idempotent migration matching enterprise RLS & private-schema helper conventions.

-- 1. Release catalog mirror / server compatibility registry
create table if not exists public.app_releases (
  id uuid primary key default gen_random_uuid(),
  version text not null,
  commit_sha text not null,
  platform text not null check (platform in ('windows', 'android', 'ios')),
  arch text not null,
  channel text not null check (channel in ('stable', 'beta')),
  status text not null check (status in ('preparing', 'available', 'yanked')),
  update_type text not null check (update_type in ('normal', 'mandatory')),
  min_compatible_version text,
  deadline_utc timestamptz,
  notes_ar jsonb not null default '{}'::jsonb,
  notes_en jsonb not null default '{}'::jsonb,
  download_url text,
  signature text,
  sha256 text,
  size_bytes bigint,
  support_url text,
  support_contact text,
  published_at timestamptz not null default timezone('utc', now()),
  created_at timestamptz not null default timezone('utc', now()),
  unique (version, platform, arch, channel)
);

create index if not exists app_releases_lookup_idx
  on public.app_releases (platform, arch, channel, status, published_at desc);

-- 2. Sanitized update lifecycle & failure incidents (append-only, idempotent per incident_ref + stage)
create table if not exists public.update_incidents (
  id uuid primary key default gen_random_uuid(),
  incident_ref text not null,
  install_id text not null,
  team_id uuid references public.teams(id) on delete set null,
  reporter_user_id uuid not null,
  platform text not null,
  arch text not null,
  channel text not null,
  from_version text not null,
  target_version text,
  stage text not null check (
    stage in (
      'check',
      'precheck',
      'download',
      'verify',
      'install',
      'first_run_failed',
      'first_run_verified'
    )
  ),
  error_code text,
  occurred_at timestamptz not null default timezone('utc', now()),
  created_at timestamptz not null default timezone('utc', now()),
  unique (incident_ref, stage)
);

create index if not exists update_incidents_team_occurred_idx
  on public.update_incidents (team_id, occurred_at desc);

create index if not exists update_incidents_reporter_occurred_idx
  on public.update_incidents (reporter_user_id, occurred_at desc);

create index if not exists update_incidents_ref_idx
  on public.update_incidents (incident_ref);

-- 3. Dedicated Support tickets ("الدعم") from users to the app owner (append-only from client)
create table if not exists public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  ticket_ref text not null unique,
  install_id text not null,
  team_id uuid references public.teams(id) on delete set null,
  reporter_user_id uuid not null,
  category text not null check (category in ('update', 'crash', 'bug', 'question', 'other')),
  subject text not null check (char_length(btrim(subject)) between 3 and 160),
  description text not null check (char_length(btrim(description)) between 5 and 2000),
  app_version text not null,
  platform text not null,
  channel text not null,
  incident_ref text,
  diagnostics jsonb not null default '{}'::jsonb,
  status text not null default 'open' check (status in ('open', 'in_progress', 'resolved', 'closed')),
  created_at timestamptz not null default timezone('utc', now())
);

create index if not exists support_tickets_reporter_created_idx
  on public.support_tickets (reporter_user_id, created_at desc);

create index if not exists support_tickets_team_created_idx
  on public.support_tickets (team_id, created_at desc);

create index if not exists support_tickets_status_created_idx
  on public.support_tickets (status, created_at desc);

create index if not exists support_tickets_incident_ref_idx
  on public.support_tickets (incident_ref);

-- 4. Unexposed SECURITY DEFINER guards in `private` schema
create or replace function private.enforce_update_incident_scope()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  caller_uid uuid;
  caller_team uuid;
begin
  caller_uid := auth.uid();
  if caller_uid is null then
    raise exception 'Authentication required to record update incident' using errcode = '42501';
  end if;

  new.reporter_user_id := caller_uid;

  if new.team_id is not null then
    caller_team := private.get_my_team_id();
    if caller_team is null or new.team_id is distinct from caller_team then
      raise exception 'Update incident team must match authenticated member team' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

create or replace function private.enforce_support_ticket_scope()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  caller_uid uuid;
  caller_team uuid;
begin
  caller_uid := auth.uid();
  if caller_uid is null then
    raise exception 'Authentication required to submit support ticket' using errcode = '42501';
  end if;

  new.reporter_user_id := caller_uid;
  new.status := 'open';

  if new.team_id is not null then
    caller_team := private.get_my_team_id();
    if caller_team is null or new.team_id is distinct from caller_team then
      raise exception 'Support ticket team must match authenticated member team' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists update_incidents_scope_guard on public.update_incidents;
create trigger update_incidents_scope_guard
  before insert on public.update_incidents
  for each row execute function private.enforce_update_incident_scope();

drop trigger if exists support_tickets_scope_guard on public.support_tickets;
create trigger support_tickets_scope_guard
  before insert on public.support_tickets
  for each row execute function private.enforce_support_ticket_scope();

revoke all on function private.enforce_update_incident_scope() from public, anon, authenticated;
revoke all on function private.enforce_support_ticket_scope() from public, anon, authenticated;

-- 5. Enable RLS and lock down table privileges
alter table public.app_releases enable row level security;
alter table public.update_incidents enable row level security;
alter table public.support_tickets enable row level security;

revoke all on table public.app_releases from anon, public, authenticated;
revoke all on table public.update_incidents from anon, public, authenticated;
revoke all on table public.support_tickets from anon, public, authenticated;

grant select on table public.app_releases to anon, authenticated;
grant select, insert on table public.update_incidents to authenticated;
grant select, insert on table public.support_tickets to authenticated;

-- 6. Rebuild RLS policies cleanly
drop policy if exists "Anyone can read available releases" on public.app_releases;
create policy "Anyone can read available releases"
  on public.app_releases for select to anon, authenticated
  using (status = 'available');

drop policy if exists "Reporters or team admins read update incidents" on public.update_incidents;
drop policy if exists "Authenticated users append own update incidents" on public.update_incidents;

create policy "Reporters or team admins read update incidents"
  on public.update_incidents for select to authenticated
  using (
    reporter_user_id = (select auth.uid())
    or (team_id is not null and (select private.is_team_administrator(team_id)))
  );

create policy "Authenticated users append own update incidents"
  on public.update_incidents for insert to authenticated
  with check (
    reporter_user_id = (select auth.uid())
    and (team_id is null or team_id = (select private.get_my_team_id()))
  );

drop policy if exists "Reporters or team admins read support tickets" on public.support_tickets;
drop policy if exists "Authenticated users submit own support tickets" on public.support_tickets;

create policy "Reporters or team admins read support tickets"
  on public.support_tickets for select to authenticated
  using (
    reporter_user_id = (select auth.uid())
    or (team_id is not null and (select private.is_team_administrator(team_id)))
  );

create policy "Authenticated users submit own support tickets"
  on public.support_tickets for insert to authenticated
  with check (
    reporter_user_id = (select auth.uid())
    and status = 'open'
    and (team_id is null or team_id = (select private.get_my_team_id()))
  );
