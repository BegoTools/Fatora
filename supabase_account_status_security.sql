-- Easy Store ERP — account status enforcement
-- Run once in the Supabase SQL Editor before deploying the updated client.

alter table public.team_members
  add column if not exists status text not null default 'active';

update public.team_members
set status = 'active'
where status is null or status not in ('active', 'inactive');

alter table public.team_members
  drop constraint if exists team_members_status_check;

alter table public.team_members
  add constraint team_members_status_check check (status in ('active', 'inactive'));

-- An inactive employee retains an auth identity but has no workspace identity.
-- This protects API/RLS access even if an old client still holds a session.
create or replace function public.get_my_team_id()
returns uuid
language sql
security definer set search_path = public
as $$
  select team_id
  from public.team_members
  where user_id = auth.uid()
    and status = 'active'
  limit 1;
$$;

create or replace function public.get_my_role()
returns text
language sql
security definer set search_path = public
as $$
  select role
  from public.team_members
  where user_id = auth.uid()
    and status = 'active'
  limit 1;
$$;

create or replace function public.has_permission(req_module text, req_action text)
returns boolean
language sql
security definer set search_path = public
as $$
  select exists (
    select 1
    from public.team_members tm
    left join public.permissions p
      on p.team_member_id = tm.id and p.module = req_module
    where tm.user_id = auth.uid()
      and tm.status = 'active'
      and tm.team_id = public.get_my_team_id()
      and (
        tm.role = 'owner'
        or (req_action = 'view' and p.can_view = true)
        or (req_action = 'create' and p.can_create = true)
        or (req_action = 'edit' and p.can_edit = true)
        or (req_action = 'delete' and p.can_delete = true)
      )
  );
$$;
