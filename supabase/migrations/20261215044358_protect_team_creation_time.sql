-- The trial is anchored to the original company creation time, even after a restore.
create or replace function public.protect_team_creation_time()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
  else
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;

drop trigger if exists protect_team_creation_time on public.teams;
create trigger protect_team_creation_time
before insert or update of created_at on public.teams
for each row execute function public.protect_team_creation_time();
