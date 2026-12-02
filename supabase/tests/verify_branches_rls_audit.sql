-- Run after applying local migrations, for example:
--   supabase db reset
--   psql "$env:SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/verify_branches_rls_audit.sql
--
-- This is intentionally read-only and rolls back. It proves that the security
-- primitives required by A4 are present without requiring remote credentials.

begin;

do $$
declare
  required_table text;
  required_function text;
begin
  foreach required_table in array array[
    'teams', 'team_members', 'team_data', 'team_invitations', 'permissions',
    'items', 'treasury_accounts', 'sales_invoices', 'branches', 'branch_members', 'audit_events'
  ] loop
    if not exists (
      select 1
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = required_table and c.relrowsecurity
    ) and to_regclass('public.' || required_table) is not null then
      raise exception 'RLS is not enabled on public.%', required_table;
    end if;
  end loop;

  foreach required_function in array array[
    'get_my_team_id', 'get_my_role', 'is_team_administrator', 'is_branch_member',
    'enforce_branch_member_team', 'enforce_audit_event_scope', 'enforce_permission_team'
  ] loop
    if not exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = required_function
        and p.prosecdef
        and coalesce(array_to_string(p.proconfig, ','), '') like '%search_path=pg_catalog, public%'
    ) then
      raise exception 'Expected hardened SECURITY DEFINER function public.% is absent or has an unsafe search_path', required_function;
    end if;
  end loop;

  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'get_my_team_id', 'get_my_role', 'is_team_administrator', 'is_branch_member',
        'enforce_branch_member_team', 'enforce_audit_event_scope', 'enforce_permission_team'
      )
      and exists (
        select 1
        from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
        where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
      )
  ) then
    raise exception 'A SECURITY DEFINER function remains executable by PUBLIC';
  end if;

  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public' and tablename = 'team_members'
      and indexdef ilike '%(user_id, team_id)%'
  ) then
    raise exception 'team_members lacks the index used by branch RLS helper lookups';
  end if;

  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public' and tablename = 'audit_events'
      and indexdef ilike '%(actor_id, occurred_at desc)%'
  ) then
    raise exception 'audit_events lacks the index used by the actor read policy';
  end if;

  if not exists (
    select 1 from pg_policy
    where polrelid = 'public.branches'::regclass
      and polcmd = 'r' and polroles @> array['authenticated'::regrole::oid]
  ) then
    raise exception 'branches has no authenticated SELECT policy';
  end if;

  if exists (
    select 1 from pg_policy
    where polrelid in ('public.branches'::regclass, 'public.branch_members'::regclass, 'public.team_data'::regclass, 'public.team_members'::regclass, 'public.permissions'::regclass)
      and polcmd in ('a', 'w') and polwithcheck is null
  ) then
    raise exception 'An INSERT or UPDATE policy is missing WITH CHECK';
  end if;

  if exists (
    select 1 from pg_policy
    where polqual::text ilike '%user_metadata%'
       or coalesce(polwithcheck::text, '') ilike '%user_metadata%'
  ) then
    raise exception 'RLS policy relies on user_metadata';
  end if;

  if has_table_privilege('authenticated', 'public.audit_events', 'UPDATE')
     or has_table_privilege('authenticated', 'public.audit_events', 'DELETE')
     or has_table_privilege('anon', 'public.audit_events', 'SELECT') then
    raise exception 'audit_events is not append-only and private from anon';
  end if;
end;
$$;

rollback;
