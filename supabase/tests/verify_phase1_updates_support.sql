-- Transactional read-only verification for Phase 1 tables, triggers, indexes, and RLS policies.
begin;

do $$
declare
  required_table text;
  required_fn text;
begin
  foreach required_table in array array['app_releases', 'update_incidents', 'support_tickets'] loop
    if not exists (
      select 1
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = required_table and c.relrowsecurity
    ) then
      raise exception 'RLS is not enabled on public.%', required_table;
    end if;
  end loop;

  foreach required_fn in array array['enforce_update_incident_scope', 'enforce_support_ticket_scope'] loop
    if not exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'private'
        and p.proname = required_fn
        and p.prosecdef
        and coalesce(array_to_string(p.proconfig, ','), '') like '%search_path=pg_catalog, public%'
    ) then
      raise exception 'Hardened SECURITY DEFINER function private.% missing or unsafe search_path', required_fn;
    end if;

    if exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'private'
        and p.proname = required_fn
        and exists (
          select 1
          from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
          where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
        )
    ) then
      raise exception 'private.% must not be executable by PUBLIC', required_fn;
    end if;
  end loop;

  if has_table_privilege('authenticated', 'public.update_incidents', 'UPDATE')
     or has_table_privilege('authenticated', 'public.update_incidents', 'DELETE')
     or has_table_privilege('anon', 'public.update_incidents', 'SELECT') then
    raise exception 'update_incidents must be append-only for authenticated and hidden from anon';
  end if;

  if has_table_privilege('authenticated', 'public.support_tickets', 'UPDATE')
     or has_table_privilege('authenticated', 'public.support_tickets', 'DELETE')
     or has_table_privilege('anon', 'public.support_tickets', 'SELECT') then
    raise exception 'support_tickets must be append-only for authenticated and hidden from anon';
  end if;

  if exists (
    select 1 from pg_policy
    where polrelid in ('public.update_incidents'::regclass, 'public.support_tickets'::regclass)
      and polcmd in ('a', 'w') and polwithcheck is null
  ) then
    raise exception 'Phase 1 INSERT/UPDATE policy missing WITH CHECK';
  end if;

  if exists (
    select 1 from pg_policy
    where polqual::text ilike '%user_metadata%'
       or coalesce(polwithcheck::text, '') ilike '%user_metadata%'
  ) then
    raise exception 'RLS policy relies on user_metadata';
  end if;
end;
$$;

rollback;
