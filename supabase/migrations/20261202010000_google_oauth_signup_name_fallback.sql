-- Allow Google OAuth and other social providers that supply `full_name`
-- instead of `name` in `raw_user_meta_data` to create a proper owner workspace name.

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  new_team_id uuid;
  user_name text;
  invitation public.team_invitations%rowtype;
  invite_token uuid;
begin
  user_name := coalesce(
    nullif(btrim(new.raw_user_meta_data->>'name'), ''),
    nullif(btrim(new.raw_user_meta_data->>'full_name'), ''),
    split_part(new.email, '@', 1)
  );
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
$function$;
