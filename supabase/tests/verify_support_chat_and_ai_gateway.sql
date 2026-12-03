-- Transactional read-only verification for Support Chat, Platform Admin, and AI Gateway.
begin;

do $$
declare
  required_fn text;
  public_rpc text;
begin
  if not exists (
    select 1
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'support_messages' and c.relrowsecurity
  ) then
    raise exception 'RLS is not enabled on public.support_messages';
  end if;

  if has_table_privilege('authenticated', 'public.support_tickets', 'UPDATE')
     or has_table_privilege('authenticated', 'public.support_tickets', 'DELETE') then
    raise exception 'public.support_tickets must remain append-only for authenticated';
  end if;

  if has_table_privilege('authenticated', 'public.support_messages', 'UPDATE')
     or has_table_privilege('authenticated', 'public.support_messages', 'DELETE')
     or has_table_privilege('anon', 'public.support_messages', 'SELECT') then
    raise exception 'public.support_messages must be append-only for authenticated and hidden from anon';
  end if;

  if has_table_privilege('authenticated', 'private.ai_provider_secrets', 'SELECT')
     or has_table_privilege('authenticated', 'private.ai_gateway_config', 'SELECT')
     or has_table_privilege('authenticated', 'private.platform_admins', 'SELECT') then
    raise exception 'private tables must never be readable by authenticated';
  end if;

  foreach required_fn in array array[
    'is_platform_admin',
    'enforce_support_ticket_scope',
    'enforce_support_message_guard',
    'sync_ticket_on_support_message',
    'seed_first_support_message'
  ] loop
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

  foreach public_rpc in array array[
    'get_my_platform_admin_status',
    'mark_support_ticket_read',
    'admin_update_support_ticket_status',
    'get_my_support_usage',
    'admin_get_ai_gateway_config',
    'admin_save_ai_gateway_config',
    'admin_set_ai_provider_secret',
    'get_ai_assistant_status'
  ] loop
    if not exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = public_rpc
        and p.prosecdef
        and coalesce(array_to_string(p.proconfig, ','), '') like '%search_path=pg_catalog, public%'
    ) then
      raise exception 'Public RPC public.% missing or unsafe search_path', public_rpc;
    end if;

    if exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = public_rpc
        and exists (
          select 1
          from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
          where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
        )
    ) then
      raise exception 'public.% must not be executable by PUBLIC', public_rpc;
    end if;
  end loop;

  if exists (
    select 1 from pg_policy
    where polrelid = 'public.support_messages'::regclass
      and polcmd in ('a', 'w') and polwithcheck is null
  ) then
    raise exception 'support_messages INSERT/UPDATE policy missing WITH CHECK';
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
