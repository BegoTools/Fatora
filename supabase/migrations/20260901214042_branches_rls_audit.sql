-- Easy Store ERP — branches, branch-scoped access, and immutable audit events.
--
-- Prerequisite: the legacy team/team_members/team_data schema in the repository
-- must already be present.  This migration is deliberately local-only; do not
-- run `supabase db push` against a hosted project until it has passed the
-- verification script in supabase/tests.
--
-- This schema is exposed through the Data API.  New tables therefore receive
-- explicit grants and RLS policies rather than relying on legacy auto-exposure.

begin;

-- `status` appeared in a later legacy script.  Keep this migration compatible
-- with installations that only applied the original team schema.
alter table public.team_members
  add column if not exists status text not null default 'active';

create table if not exists public.branches (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  code text not null,
  name text not null,
  name_ar text,
  is_active boolean not null default true,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (team_id, code),
  constraint branches_code_not_blank check (length(btrim(code)) > 0),
  constraint branches_name_not_blank check (length(btrim(name)) > 0)
);

create table if not exists public.branch_members (
  branch_id uuid not null references public.branches(id) on delete cascade,
  team_member_id uuid not null references public.team_members(id) on delete cascade,
  created_at timestamptz not null default timezone('utc', now()),
  primary key (branch_id, team_member_id)
);

create index if not exists branch_members_team_member_id_idx
  on public.branch_members (team_member_id);

-- Every branch and audit policy resolves the caller through team_members.
-- Keep those SECURITY DEFINER lookups indexed as the team grows.
create index if not exists team_members_user_team_idx
  on public.team_members (user_id, team_id);

create table if not exists public.audit_events (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete restrict,
  actor_id uuid not null references auth.users(id) on delete restrict default auth.uid(),
  action text not null,
  entity_type text not null,
  entity_id text,
  before_data jsonb,
  after_data jsonb,
  metadata jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default timezone('utc', now()),
  constraint audit_events_action_not_blank check (length(btrim(action)) > 0),
  constraint audit_events_entity_type_not_blank check (length(btrim(entity_type)) > 0),
  constraint audit_events_metadata_object check (jsonb_typeof(metadata) = 'object')
);

create index if not exists audit_events_team_occurred_at_idx
  on public.audit_events (team_id, occurred_at desc);
create index if not exists audit_events_branch_occurred_at_idx
  on public.audit_events (branch_id, occurred_at desc)
  where branch_id is not null;
create index if not exists audit_events_actor_occurred_at_idx
  on public.audit_events (actor_id, occurred_at desc);

-- Definer helpers are necessary to avoid RLS recursion while reading the
-- membership table.  They expose boolean/identifier answers only, pin the
-- search path, and are callable by authenticated users only.
create or replace function public.get_my_team_id()
returns uuid
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select tm.team_id
  from public.team_members tm
  where tm.user_id = auth.uid()
    and coalesce(tm.status, 'active') = 'active'
  limit 1;
$$;

create or replace function public.get_my_role()
returns text
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select tm.role
  from public.team_members tm
  where tm.user_id = auth.uid()
    and coalesce(tm.status, 'active') = 'active'
  limit 1;
$$;

create or replace function public.is_team_administrator(target_team_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists (
    select 1
    from public.team_members tm
    where tm.user_id = auth.uid()
      and tm.team_id = target_team_id
      and coalesce(tm.status, 'active') = 'active'
      and tm.role in ('owner', 'admin')
  );
$$;

create or replace function public.is_branch_member(target_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists (
    select 1
    from public.branch_members bm
    join public.team_members tm on tm.id = bm.team_member_id
    where bm.branch_id = target_branch_id
      and tm.user_id = auth.uid()
      and coalesce(tm.status, 'active') = 'active'
  );
$$;

create or replace function public.enforce_branch_member_team()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if not exists (
    select 1
    from public.branches b
    join public.team_members tm on tm.id = new.team_member_id
    where b.id = new.branch_id and b.team_id = tm.team_id
  ) then
    raise exception 'Branch member must belong to the branch team'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function public.enforce_audit_event_scope()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if new.actor_id is distinct from auth.uid() then
    raise exception 'Audit actor must be the authenticated user' using errcode = '42501';
  end if;

  if new.branch_id is not null and not exists (
    select 1 from public.branches b where b.id = new.branch_id and b.team_id = new.team_id
  ) then
    raise exception 'Audit branch must belong to the audit team' using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function public.enforce_permission_team()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if not exists (
    select 1
    from public.team_members tm
    where tm.id = new.team_member_id and tm.team_id = new.team_id
  ) then
    raise exception 'Permission member must belong to the permission team'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists branch_members_team_guard on public.branch_members;
create trigger branch_members_team_guard
  before insert or update on public.branch_members
  for each row execute function public.enforce_branch_member_team();

drop trigger if exists audit_events_scope_guard on public.audit_events;
create trigger audit_events_scope_guard
  before insert on public.audit_events
  for each row execute function public.enforce_audit_event_scope();

revoke all on function public.get_my_team_id() from public;
revoke all on function public.get_my_role() from public;
revoke all on function public.is_team_administrator(uuid) from public;
revoke all on function public.is_branch_member(uuid) from public;
revoke all on function public.enforce_branch_member_team() from public;
revoke all on function public.enforce_audit_event_scope() from public;
revoke all on function public.enforce_permission_team() from public;
grant execute on function public.get_my_team_id() to authenticated;
grant execute on function public.get_my_role() to authenticated;
grant execute on function public.is_team_administrator(uuid) to authenticated;
grant execute on function public.is_branch_member(uuid) to authenticated;

alter table public.branches enable row level security;
alter table public.branch_members enable row level security;
alter table public.audit_events enable row level security;

revoke all on table public.branches from anon, public;
revoke all on table public.branch_members from anon, public;
revoke all on table public.audit_events from anon, public, authenticated;
grant select, insert, update, delete on public.branches to authenticated;
grant select, insert, update, delete on public.branch_members to authenticated;
grant select, insert on public.audit_events to authenticated;

create policy "branch members can read assigned branches"
  on public.branches for select to authenticated
  using (public.is_branch_member(id) or public.is_team_administrator(team_id));
create policy "team administrators manage branches"
  on public.branches for all to authenticated
  using (public.is_team_administrator(team_id))
  with check (public.is_team_administrator(team_id));

create policy "team users can read memberships for assigned branches"
  on public.branch_members for select to authenticated
  using (
    public.is_branch_member(branch_id)
    or exists (
      select 1 from public.branches b
      where b.id = branch_id and public.is_team_administrator(b.team_id)
    )
  );
create policy "team administrators manage branch memberships"
  on public.branch_members for all to authenticated
  using (
    exists (
      select 1 from public.branches b
      where b.id = branch_id and public.is_team_administrator(b.team_id)
    )
  )
  with check (
    exists (
      select 1 from public.branches b
      where b.id = branch_id and public.is_team_administrator(b.team_id)
    )
  );

create policy "team administrators read audit events"
  on public.audit_events for select to authenticated
  using (public.is_team_administrator(team_id));
create policy "actors can read their own audit events"
  on public.audit_events for select to authenticated
  using (actor_id = (select auth.uid()));
create policy "branch members append their own audit events"
  on public.audit_events for insert to authenticated
  with check (
    actor_id = (select auth.uid())
    and (
      (branch_id is null and team_id = public.get_my_team_id())
      or (
        branch_id is not null
        and (public.is_branch_member(branch_id) or public.is_team_administrator(team_id))
      )
    )
  );

-- Harden legacy mutable tables without changing their client-facing shape.
-- UPDATE policies need WITH CHECK, otherwise a permitted row could be moved to
-- another team or the permission record could be reassigned.
do $$
declare
  table_name text;
begin
  -- Defense in depth: every legacy public table known to this application is
  -- forced into RLS if it exists.  Tables without an applicable policy fail
  -- closed instead of being exposed through the Data API.
  foreach table_name in array array[
    'teams', 'team_members', 'team_data', 'team_invitations', 'permissions',
    'items', 'treasury_accounts', 'sales_invoices'
  ] loop
    if to_regclass('public.' || table_name) is not null then
      execute format('alter table public.%I enable row level security', table_name);
    end if;
  end loop;

  if to_regclass('public.team_data') is not null then
    alter table public.team_data enable row level security;
    drop policy if exists "Users can update their team data" on public.team_data;
    create policy "Users can update their team data" on public.team_data
      for update to authenticated
      using (team_id = public.get_my_team_id())
      with check (team_id = public.get_my_team_id());
  end if;

  if to_regclass('public.team_members') is not null then
    alter table public.team_members enable row level security;
    drop policy if exists "Owners and Admins can update team members" on public.team_members;
    create policy "Owners and Admins can update team members" on public.team_members
      for update to authenticated
      using (public.is_team_administrator(team_id) and role <> 'owner')
      with check (public.is_team_administrator(team_id) and role <> 'owner');
  end if;

  if to_regclass('public.permissions') is not null then
    alter table public.permissions
      add column if not exists team_id uuid references public.teams(id) on delete cascade;
    update public.permissions p
      set team_id = tm.team_id
      from public.team_members tm
      where p.team_member_id = tm.id and p.team_id is null;

    alter table public.permissions enable row level security;
    drop policy if exists "Owners and Admins can manage permissions" on public.permissions;
    create policy "Owners and Admins can manage permissions" on public.permissions
      for all to authenticated
      using (public.is_team_administrator(team_id))
      with check (public.is_team_administrator(team_id));

    drop trigger if exists permissions_team_guard on public.permissions;
    create trigger permissions_team_guard
      before insert or update on public.permissions
      for each row execute function public.enforce_permission_team();
  end if;
end;
$$;

commit;
