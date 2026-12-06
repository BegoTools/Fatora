-- Transactional verification for H1 server-side team_data RBAC policies and RPCs.
begin;

do $$
declare
  required_fn text;
begin
  -- Verify direct team_data SELECT and UPDATE policies require administrator
  if not exists (
    select 1 from pg_policy
    where polrelid = 'public.team_data'::regclass
      and polcmd = 'r'
      and polqual::text ilike '%is_team_administrator%'
  ) then
    raise exception 'public.team_data SELECT policy must restrict direct reads to administrators';
  end if;

  if not exists (
    select 1 from pg_policy
    where polrelid = 'public.team_data'::regclass
      and polcmd = 'w'
      and polqual::text ilike '%is_team_administrator%'
      and coalesce(polwithcheck::text, '') ilike '%is_team_administrator%'
  ) then
    raise exception 'public.team_data UPDATE policy must restrict direct writes to administrators';
  end if;

  foreach required_fn in array array[
    'get_scoped_team_data',
    'get_team_data_version',
    'save_scoped_team_data'
  ] loop
    if not exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = required_fn
        and p.prosecdef
        and coalesce(array_to_string(p.proconfig, ','), '') like '%search_path=pg_catalog, public%'
    ) then
      raise exception 'SECURITY DEFINER RPC public.% missing or lacks hardened search_path', required_fn;
    end if;

    if exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = required_fn
        and exists (
          select 1
          from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
          where acl.grantee in (0, 'anon'::regrole::oid) and acl.privilege_type = 'EXECUTE'
        )
    ) then
      raise exception 'SECURITY DEFINER RPC public.% remains executable by PUBLIC or anon', required_fn;
    end if;
  end loop;
end;
$$;

rollback;
