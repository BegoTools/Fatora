-- Easy Store ERP — Enterprise RLS, Schema, Version Locking & Advisor Hardening
-- Safe, idempotent migration for both fresh and legacy installations.

-- 1. Schema hardening on core tables
alter table public.team_members
  add column if not exists status text not null default 'active';

update public.team_members
set status = 'active'
where status is null or status not in ('active', 'inactive');

alter table public.team_members
  drop constraint if exists team_members_status_check;

alter table public.team_members
  add constraint team_members_status_check check (status in ('active', 'inactive'));

alter table public.team_data
  add column if not exists version bigint not null default 1;

alter table public.team_invitations
  add column if not exists expires_at timestamptz not null default (timezone('utc', now()) + interval '7 days');

alter table public.team_invitations
  add column if not exists consumed_at timestamptz;

alter table public.team_invitations
  drop constraint if exists team_invitations_role_not_owner;

alter table public.team_invitations
  add constraint team_invitations_role_not_owner check (role <> 'owner');

alter table public.permissions
  add column if not exists team_id uuid references public.teams(id) on delete cascade;

update public.permissions p
set team_id = tm.team_id
from public.team_members tm
where p.team_member_id = tm.id
  and p.team_id is null;

-- 2. Covering indexes for foreign keys and RLS lookups
create index if not exists permissions_team_id_idx
  on public.permissions (team_id);

create index if not exists teams_owner_id_idx
  on public.teams (owner_id);

create index if not exists team_invitations_team_id_idx
  on public.team_invitations (team_id);

create index if not exists team_members_user_team_idx
  on public.team_members (user_id, team_id);

-- 3. Unexposed schema for SECURITY DEFINER helpers and triggers
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create or replace function private.get_my_team_id()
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

create or replace function private.get_my_role()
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

create or replace function private.is_my_team_owner(target_team_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists (
    select 1
    from public.teams t
    join public.team_members tm on tm.team_id = t.id
    where t.id = target_team_id
      and t.owner_id = auth.uid()
      and tm.user_id = auth.uid()
      and coalesce(tm.status, 'active') = 'active'
  );
$$;

create or replace function private.is_team_administrator(target_team_id uuid)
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

create or replace function private.is_branch_member(target_branch_id uuid)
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

create or replace function private.can_write_team_data(target_team_id uuid)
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
      and (
        tm.role in ('owner', 'admin')
        or exists (
          select 1
          from public.permissions p
          where p.team_member_id = tm.id
            and (p.can_create = true or p.can_edit = true or p.can_delete = true)
        )
      )
  );
$$;

create or replace function private.bump_team_data_version()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if new.version is not distinct from old.version or new.version <= old.version then
    new.version := coalesce(old.version, 1) + 1;
  end if;
  return new;
end;
$$;

drop trigger if exists team_data_version_bump on public.team_data;
create trigger team_data_version_bump
  before update on public.team_data
  for each row execute function private.bump_team_data_version();

create or replace function private.enforce_branch_member_team()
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

create or replace function private.enforce_audit_event_scope()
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

create or replace function private.enforce_permission_team()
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

create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  new_team_id uuid;
  user_name text;
  invitation public.team_invitations%rowtype;
  invite_token uuid;
begin
  user_name := coalesce(nullif(btrim(new.raw_user_meta_data->>'name'), ''), split_part(new.email, '@', 1));
  begin
    invite_token := nullif(new.raw_user_meta_data->>'invite_token', '')::uuid;
  exception when invalid_text_representation then
    invite_token := null;
  end;

  if invite_token is not null then
    select * into invitation
    from public.team_invitations
    where token = invite_token
      and lower(email) = lower(new.email)
      and role <> 'owner'
      and consumed_at is null
      and (expires_at is null or expires_at > timezone('utc', now()))
    for update;
  end if;

  if found then
    insert into public.team_members (team_id, user_id, role, email, name, status)
    values (invitation.team_id, new.id, invitation.role, new.email, invitation.name, 'active');

    update public.team_invitations
    set consumed_at = timezone('utc', now())
    where id = invitation.id;
  else
    insert into public.teams (name, owner_id)
    values (user_name || '''s Team', new.id)
    returning id into new_team_id;

    insert into public.team_members (team_id, user_id, role, email, name, status)
    values (new_team_id, new.id, 'owner', new.email, user_name, 'active');

    insert into public.team_data (team_id, state_json, version)
    values (new_team_id, '{}'::jsonb, 1);
  end if;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

drop trigger if exists branch_members_team_guard on public.branch_members;
create trigger branch_members_team_guard
  before insert or update on public.branch_members
  for each row execute function private.enforce_branch_member_team();

drop trigger if exists audit_events_scope_guard on public.audit_events;
create trigger audit_events_scope_guard
  before insert on public.audit_events
  for each row execute function private.enforce_audit_event_scope();

drop trigger if exists permissions_team_guard on public.permissions;
create trigger permissions_team_guard
  before insert or update on public.permissions
  for each row execute function private.enforce_permission_team();

revoke all on function private.get_my_team_id() from public, anon;
revoke all on function private.get_my_role() from public, anon;
revoke all on function private.is_my_team_owner(uuid) from public, anon;
revoke all on function private.is_team_administrator(uuid) from public, anon;
revoke all on function private.is_branch_member(uuid) from public, anon;
revoke all on function private.can_write_team_data(uuid) from public, anon;
revoke all on function private.bump_team_data_version() from public, anon, authenticated;
revoke all on function private.enforce_branch_member_team() from public, anon, authenticated;
revoke all on function private.enforce_audit_event_scope() from public, anon, authenticated;
revoke all on function private.enforce_permission_team() from public, anon, authenticated;
revoke all on function private.handle_new_user() from public, anon, authenticated;

grant execute on function private.get_my_team_id() to authenticated;
grant execute on function private.get_my_role() to authenticated;
grant execute on function private.is_my_team_owner(uuid) to authenticated;
grant execute on function private.is_team_administrator(uuid) to authenticated;
grant execute on function private.is_branch_member(uuid) to authenticated;
grant execute on function private.can_write_team_data(uuid) to authenticated;

-- 4. Enable RLS and lock down table privileges
alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.team_data enable row level security;
alter table public.team_invitations enable row level security;
alter table public.permissions enable row level security;
alter table public.branches enable row level security;
alter table public.branch_members enable row level security;
alter table public.audit_events enable row level security;

revoke all on table public.teams from anon, public;
revoke all on table public.team_members from anon, public;
revoke all on table public.team_data from anon, public;
revoke all on table public.team_invitations from anon, public;
revoke all on table public.permissions from anon, public;
revoke all on table public.branches from anon, public;
revoke all on table public.branch_members from anon, public;
revoke all on table public.audit_events from anon, public, authenticated;

grant select, insert, update on table public.teams to authenticated;
grant select, insert, update, delete on table public.team_members to authenticated;
grant select, insert, update on table public.team_data to authenticated;
grant select, insert, delete on table public.team_invitations to authenticated;
grant select, insert, update, delete on table public.permissions to authenticated;
grant select, insert, update, delete on table public.branches to authenticated;
grant select, insert, update, delete on table public.branch_members to authenticated;
grant select, insert on table public.audit_events to authenticated;

-- 5. Rebuild ALL RLS policies cleanly (TO authenticated, initplan-safe, no duplicate permissive policies)

-- teams
drop policy if exists "Users can view teams they belong to" on public.teams;
drop policy if exists "Owners can insert teams" on public.teams;
drop policy if exists "Owners can update their teams" on public.teams;

create policy "Users can view teams they belong to"
  on public.teams for select to authenticated
  using (id = (select private.get_my_team_id()));

create policy "Owners can insert teams"
  on public.teams for insert to authenticated
  with check ((select auth.uid()) = owner_id);

create policy "Owners can update their teams"
  on public.teams for update to authenticated
  using ((select private.is_my_team_owner(id)))
  with check ((select private.is_my_team_owner(id)) and owner_id = (select auth.uid()));

-- team_members (closes the legacy `OR user_id = auth.uid()` privilege escalation hole!)
drop policy if exists "Users can view members of their team" on public.team_members;
drop policy if exists "Owners can insert team members" on public.team_members;
drop policy if exists "Owners and Admins can update team members" on public.team_members;
drop policy if exists "Owners can delete team members" on public.team_members;

create policy "Users can view members of their team"
  on public.team_members for select to authenticated
  using ((user_id = (select auth.uid())) or (team_id = (select private.get_my_team_id())));

create policy "Administrators can insert non-owner team members"
  on public.team_members for insert to authenticated
  with check ((select private.is_team_administrator(team_id)) and role <> 'owner');

create policy "Owners and Admins can update team members"
  on public.team_members for update to authenticated
  using ((select private.is_team_administrator(team_id)) and role <> 'owner')
  with check ((select private.is_team_administrator(team_id)) and role <> 'owner');

create policy "Owners can delete team members"
  on public.team_members for delete to authenticated
  using ((select private.is_my_team_owner(team_id)) and role <> 'owner');

-- team_invitations
drop policy if exists "Team owners can view invitations" on public.team_invitations;
drop policy if exists "Team owners can create invitations" on public.team_invitations;
drop policy if exists "Team owners can delete invitations" on public.team_invitations;

create policy "Team administrators can view invitations"
  on public.team_invitations for select to authenticated
  using ((select private.is_team_administrator(team_id)));

create policy "Team administrators can create invitations"
  on public.team_invitations for insert to authenticated
  with check ((select private.is_team_administrator(team_id)) and role <> 'owner');

create policy "Team administrators can delete invitations"
  on public.team_invitations for delete to authenticated
  using ((select private.is_team_administrator(team_id)));

-- permissions (single SELECT policy + distinct write policies to avoid multiple_permissive_policies)
drop policy if exists "Users can view their own permissions" on public.permissions;
drop policy if exists "Owners and Admins can manage permissions" on public.permissions;
drop policy if exists "Team members can view team permissions" on public.permissions;
drop policy if exists "Administrators can insert permissions" on public.permissions;
drop policy if exists "Administrators can update permissions" on public.permissions;
drop policy if exists "Administrators can delete permissions" on public.permissions;

create policy "Team members can view team permissions"
  on public.permissions for select to authenticated
  using (team_id = (select private.get_my_team_id()));

create policy "Administrators can insert permissions"
  on public.permissions for insert to authenticated
  with check ((select private.is_team_administrator(team_id)));

create policy "Administrators can update permissions"
  on public.permissions for update to authenticated
  using ((select private.is_team_administrator(team_id)))
  with check ((select private.is_team_administrator(team_id)));

create policy "Administrators can delete permissions"
  on public.permissions for delete to authenticated
  using ((select private.is_team_administrator(team_id)));

-- team_data
drop policy if exists "Users can view their team data" on public.team_data;
drop policy if exists "Owners can insert team data" on public.team_data;
drop policy if exists "Users can update their team data" on public.team_data;

create policy "Users can view their team data"
  on public.team_data for select to authenticated
  using (team_id = (select private.get_my_team_id()));

create policy "Administrators can insert team data"
  on public.team_data for insert to authenticated
  with check (team_id = (select private.get_my_team_id()) and (select private.is_team_administrator(team_id)));

create policy "Authorized team writers can update team data"
  on public.team_data for update to authenticated
  using (team_id = (select private.get_my_team_id()) and (select private.can_write_team_data(team_id)))
  with check (team_id = (select private.get_my_team_id()) and (select private.can_write_team_data(team_id)));

-- branches (single SELECT + separate write policies)
drop policy if exists "branch members can read assigned branches" on public.branches;
drop policy if exists "team administrators manage branches" on public.branches;
drop policy if exists "branch members or admins read branches" on public.branches;
drop policy if exists "team administrators insert branches" on public.branches;
drop policy if exists "team administrators update branches" on public.branches;
drop policy if exists "team administrators delete branches" on public.branches;

create policy "branch members or admins read branches"
  on public.branches for select to authenticated
  using ((select private.is_branch_member(id)) or (select private.is_team_administrator(team_id)));

create policy "team administrators insert branches"
  on public.branches for insert to authenticated
  with check ((select private.is_team_administrator(team_id)));

create policy "team administrators update branches"
  on public.branches for update to authenticated
  using ((select private.is_team_administrator(team_id)))
  with check ((select private.is_team_administrator(team_id)));

create policy "team administrators delete branches"
  on public.branches for delete to authenticated
  using ((select private.is_team_administrator(team_id)));

-- branch_members (single SELECT + separate write policies)
drop policy if exists "team users can read memberships for assigned branches" on public.branch_members;
drop policy if exists "team administrators manage branch memberships" on public.branch_members;
drop policy if exists "branch members or admins read branch memberships" on public.branch_members;
drop policy if exists "team administrators insert branch memberships" on public.branch_members;
drop policy if exists "team administrators update branch memberships" on public.branch_members;
drop policy if exists "team administrators delete branch memberships" on public.branch_members;

create policy "branch members or admins read branch memberships"
  on public.branch_members for select to authenticated
  using (
    (select private.is_branch_member(branch_id))
    or exists (
      select 1 from public.branches b
      where b.id = branch_id and (select private.is_team_administrator(b.team_id))
    )
  );

create policy "team administrators insert branch memberships"
  on public.branch_members for insert to authenticated
  with check (
    exists (
      select 1 from public.branches b
      where b.id = branch_id and (select private.is_team_administrator(b.team_id))
    )
  );

create policy "team administrators update branch memberships"
  on public.branch_members for update to authenticated
  using (
    exists (
      select 1 from public.branches b
      where b.id = branch_id and (select private.is_team_administrator(b.team_id))
    )
  )
  with check (
    exists (
      select 1 from public.branches b
      where b.id = branch_id and (select private.is_team_administrator(b.team_id))
    )
  );

create policy "team administrators delete branch memberships"
  on public.branch_members for delete to authenticated
  using (
    exists (
      select 1 from public.branches b
      where b.id = branch_id and (select private.is_team_administrator(b.team_id))
    )
  );

-- audit_events (single SELECT + append-only INSERT)
drop policy if exists "team administrators read audit events" on public.audit_events;
drop policy if exists "actors can read their own audit events" on public.audit_events;
drop policy if exists "branch members append their own audit events" on public.audit_events;
drop policy if exists "actors or team admins read audit events" on public.audit_events;

create policy "actors or team admins read audit events"
  on public.audit_events for select to authenticated
  using (actor_id = (select auth.uid()) or (select private.is_team_administrator(team_id)));

create policy "branch members append their own audit events"
  on public.audit_events for insert to authenticated
  with check (
    actor_id = (select auth.uid())
    and (
      (branch_id is null and team_id = (select private.get_my_team_id()))
      or (
        branch_id is not null
        and ((select private.is_branch_member(branch_id)) or (select private.is_team_administrator(team_id)))
      )
    )
  );

-- 6. Remove legacy SECURITY DEFINER functions from exposed `public` schema
drop function if exists public.get_my_role();
drop function if exists public.get_my_team_id();
drop function if exists public.is_my_team_owner(uuid);
drop function if exists public.handle_new_user();
drop function if exists public.is_team_administrator(uuid);
drop function if exists public.is_branch_member(uuid);
drop function if exists public.enforce_branch_member_team();
drop function if exists public.enforce_audit_event_scope();
drop function if exists public.enforce_permission_team();
