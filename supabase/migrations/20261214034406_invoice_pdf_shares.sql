insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('invoice-pdfs','invoice-pdfs',false,20971520,array['application/pdf']);

create table private.invoice_shares (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  team_id uuid not null,
  sale_id text not null,
  digest text not null check (digest ~ '^[0-9a-f]{64}$'),
  issued_number text not null,
  reserved_by uuid not null,
  reserved_at timestamptz not null default now(),
  published_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid,
  reason text,
  unique(team_id,sale_id)
);
alter table private.invoice_shares enable row level security;
revoke all on private.invoice_shares from public,anon,authenticated;

-- Only the Edge Function may call this routine. The actor comes from Auth.getUser.
create function public.invoice_pdf_access(p_hash text, p_url text, p_action text,
  p_actor uuid, p_team uuid, p_sale text, p_digest text, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r private.invoice_shares;
  doc jsonb;
  team uuid;
  sale text;
  enabled boolean;
begin
  select * into r from private.invoice_shares where token_hash=p_hash;
  if p_action='read' then
    if r.revoked_at is not null then return '{"revoked":true}'::jsonb; end if;
    if r.published_at is null then return null; end if;
    team := r.team_id;
    sale := r.sale_id;
  else
    if p_actor is null or p_action not in ('reserve','publish','revoke') then return null; end if;
    team := p_team;
    sale := p_sale;
    if not exists (
      select 1 from public.team_members m join public.teams t on t.id=m.team_id
      where m.team_id=team and m.user_id=p_actor and coalesce(m.status,'active')='active'
        and (t.owner_id=p_actor or (p_action <> 'revoke' and private.has_module_permission(m.id,m.role,'sales','create')))
    ) then return null; end if;
  end if;

  select item, d.state_json #>> '{invoiceDesign,sharePostedSales}' = 'true'
    into strict doc,enabled from public.team_data d,
      lateral jsonb_array_elements(d.state_json->'salesInvoices') item
    where d.team_id=team and item->>'id'=sale;
  if doc #>> '{pdfShare,url}' is distinct from p_url or
     doc #>> '{pdfShare,version}' is distinct from '1' or
     doc->>'lifecycleStatus' not in ('posted','reversed') or
     doc->>'lifecycleStatus' is null then return null; end if;

  if p_action in ('reserve','publish') and (
    doc->>'lifecycleStatus' <> 'posted' or enabled is not true or
    p_digest is distinct from doc #>> '{pdfShare,sha256}'
  ) then return null; end if;

  if p_action in ('reserve','revoke') then
    insert into private.invoice_shares(token_hash,team_id,sale_id,digest,issued_number,reserved_by)
      values(p_hash,team,sale,doc #>> '{pdfShare,sha256}',doc #>> '{pdfShare,number}',p_actor)
      on conflict do nothing;
    select * into r from private.invoice_shares where token_hash=p_hash;
  end if;
  if r.team_id is distinct from team or r.sale_id is distinct from sale or
     r.digest is distinct from doc #>> '{pdfShare,sha256}' then return null; end if;
  if p_action='revoke' then
    if nullif(trim(p_reason),'') is null then return null; end if;
    update private.invoice_shares set revoked_by=p_actor, revoked_at=now(), reason=left(trim(p_reason),300)
      where token_hash=p_hash and revoked_at is null;
    return '{"revoked":true}'::jsonb;
  end if;
  if r.revoked_at is not null then return null; end if;
  if p_action='publish' then
    update private.invoice_shares set published_at=coalesce(published_at,now())
      where token_hash=p_hash and revoked_at is null;
    if not found then return null; end if;
  end if;
  return jsonb_build_object('digest',r.digest,'reversed',doc->>'lifecycleStatus'='reversed',
    'corrected',r.issued_number is distinct from doc->>'invoiceNumber');
exception when no_data_found or too_many_rows then return null;
end
$$;
revoke all on function public.invoice_pdf_access(text,text,text,uuid,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.invoice_pdf_access(text,text,text,uuid,uuid,text,text,text) to service_role;
