-- Restricted POS sessions send quantities, never authoritative valuation.
-- H1 already holds the team row lock and checks the expected version.
create or replace function private.mask_pos_costs(s jsonb)
returns jsonb language plpgsql immutable set search_path = pg_catalog as $$
declare section text; field text; docs jsonb;
begin
  s := s || jsonb_build_object('journalEntries','[]'::jsonb, 'auditLogs','[]'::jsonb,
    'items',coalesce((select jsonb_agg(i || '{"averageCost":0,"purchasePrice":0,"costRedacted":true}'::jsonb order by n)
      from jsonb_array_elements(s->'items') with ordinality x(i,n)), '[]'::jsonb));
  foreach section in array array['salesInvoices','returns','exchanges'] loop
    if not s ? section then continue; end if;
    docs := s->section;
    foreach field in array array['items','returnedItems','newItems'] loop
      select coalesce(jsonb_agg(case when d ? field then
        jsonb_set(d || '{"costPending":true}'::jsonb, array[field], coalesce((
          select jsonb_agg(l - 'unitCost' order by k)
          from jsonb_array_elements(d->field) with ordinality y(l,k)), '[]'::jsonb))
        else d end order by n),'[]'::jsonb)
        into docs from jsonb_array_elements(docs) with ordinality x(d,n);
    end loop;
    s := jsonb_set(s,array[section],docs);
  end loop;
  return s;
end;
$$;

create or replace function private.settle_pos_costs(base jsonb, incoming jsonb)
returns jsonb language plpgsql immutable set search_path = pg_catalog as $$
declare
  catalog jsonb; originals jsonb; prior jsonb; doc jsonb; old_doc jsonb;
  section text; field text; docs jsonb; lines jsonb; line jsonb; unit numeric;
  value numeric; delta numeric; source text; kind text; journal jsonb; entry jsonb;
  effects jsonb := '{}'::jsonb; key text; idx integer; direction integer;
begin
  select jsonb_object_agg(i->>'id', coalesce(i->>'averageCost',i->>'purchasePrice')::numeric)
    into catalog from jsonb_array_elements(base->'items') i;
  foreach section in array array['salesInvoices','returns','exchanges'] loop
    if not incoming ? section then continue; end if;
    select jsonb_object_agg(d->>'id',d) into prior from jsonb_array_elements(base->section) d;
    docs := '[]';
    for doc in select * from jsonb_array_elements(incoming->section) loop
      old_doc := prior->(doc->>'id');
      kind := case when section = 'salesInvoices' then 'sale' else 'return' end;
      source := doc->>'id';
      if old_doc is not null and coalesce(old_doc->>'lifecycleStatus','posted') in ('posted','reversed') then
        -- Preserve historical costs, including unknown values. Only a new reversal needs a cost entry.
        foreach field in array array['items','returnedItems','newItems'] loop
          if old_doc ? field then
            if (select jsonb_agg(l - 'unitCost') from jsonb_array_elements(old_doc->field) l)
                is distinct from (select jsonb_agg(l - 'unitCost') from jsonb_array_elements(doc->field) l)
              then raise exception 'Posted document lines changed'; end if;
            doc := jsonb_set(doc,array[field],old_doc->field);
          end if;
        end loop;
        doc := doc - 'costPending';
        if old_doc ? 'costPending' then doc := doc || jsonb_build_object('costPending',old_doc->'costPending'); end if;
        if doc->>'lifecycleStatus' = 'reversed' and coalesce(old_doc->>'lifecycleStatus','posted') = 'posted' then
          if exists (select 1 from jsonb_array_elements(doc->'items') l where l->>'unitCost' is null)
            then raise exception 'Unknown original cost'; end if;
          select -round(sum((l->>'unitCost')::numeric * (l->>'quantity')::numeric),2)
            into delta from jsonb_array_elements(doc->'items') l;
          effects := effects || jsonb_build_object('sale:rev:' || source, delta);
        end if;
      elsif coalesce(doc->>'lifecycleStatus','posted') in ('posted','reversed') then
        delta := 0;
        foreach field in array array['items','returnedItems','newItems'] loop
          if not doc ? field then continue; end if;
          lines := '[]'; value := 0;
          direction := case when section='returns' or field='returnedItems' then -1 else 1 end;
          for line in select * from jsonb_array_elements(doc->field) loop
            if direction < 0 and nullif(doc->>'originalInvoiceId','') is not null then
              select (l->>'unitCost')::numeric into unit
                from jsonb_array_elements(originals->(doc->>'originalInvoiceId')->'items') l
                where l->>'itemId' = line->>'itemId' limit 1;
            else
              unit := round((catalog->>(line->>'itemId'))::numeric,2);
            end if;
            if unit is null or unit < 0 or coalesce((line->>'quantity')::numeric,0) <= 0
              then raise exception 'Unverified inventory cost or quantity'; end if;
            value := value + unit * (line->>'quantity')::numeric;
            lines := lines || jsonb_build_array(line || jsonb_build_object('unitCost',unit));
          end loop;
          doc := jsonb_set(doc,array[field],lines);
          delta := delta + direction * round(value,2);
        end loop;
        doc := doc || '{"costPending":false}'::jsonb;
        key := kind || ':' || source;
        if effects ? key then raise exception 'Duplicate document'; end if;
        effects := effects || jsonb_build_object(key,delta);
        if doc->>'lifecycleStatus' = 'reversed' then
          effects := effects || jsonb_build_object('sale:rev:' || source,-delta);
        end if;
      end if;
      docs := docs || jsonb_build_array(doc);
    end loop;
    if section = 'salesInvoices' then
      select jsonb_object_agg(d->>'id',d) into originals from jsonb_array_elements(docs) d;
      if exists (select 1 from jsonb_array_elements(base->section) d where
        coalesce(d->>'lifecycleStatus','posted') in ('posted','reversed') and not coalesce(originals ? (d->>'id'),false))
        then raise exception 'Missing original invoice'; end if;
    end if;
    incoming := jsonb_set(incoming,array[section],docs);
  end loop;

  -- Only new journal rows can change. Rebuild both valuation legs together.
  journal := incoming->'journalEntries';
  idx := 0;
  for entry in select * from jsonb_array_elements(journal) loop
    key := (entry->>'sourceType') || ':' || (entry->>'sourceId');
    if not exists (select 1 from jsonb_array_elements(base->'journalEntries') j where j->>'id'=entry->>'id')
       and entry->>'sourceType' in ('sale','return') then
      if not effects ? key then raise exception 'Unmatched POS journal'; end if;
      delta := (effects->>key)::numeric;
      effects := effects - key;
      select jsonb_agg(l order by n) into lines from jsonb_array_elements(entry->'lines') with ordinality x(l,n)
        where l->>'accountId' not in ('acc-cogs','acc-inventory');
      if lines is null or delta is null then raise exception 'Incomplete POS journal'; end if;
      if delta <> 0 then
        lines := lines || jsonb_build_array(
          jsonb_build_object('accountId','acc-cogs','accountName','Cost of Goods Sold','accountNameAr','تكلفة البضاعة المباعة','debit',greatest(delta,0),'credit',greatest(-delta,0)),
          jsonb_build_object('accountId','acc-inventory','accountName','Inventory Asset','accountNameAr','المخزون السلعي','debit',greatest(-delta,0),'credit',greatest(delta,0)));
      end if;
      select sum((l->>'debit')::numeric) into value from jsonb_array_elements(lines) l;
      if value is null or value <= 0 or value is distinct from (select sum((l->>'credit')::numeric) from jsonb_array_elements(lines) l)
        then raise exception 'Invalid POS journal balance'; end if;
      journal := jsonb_set(journal,array[idx::text], (entry - 'costPending') ||
        jsonb_build_object('lines',lines,'totalDebit',value,'totalCredit',value));
    end if;
    idx := idx + 1;
  end loop;
  if effects <> '{}'::jsonb then raise exception 'Missing required POS journal'; end if;
  if journal is not null then incoming := jsonb_set(incoming,'{journalEntries}',journal); end if;
  return incoming;
end;
$$;

revoke all on function private.mask_pos_costs(jsonb), private.settle_pos_costs(jsonb,jsonb) from public, anon, authenticated;

-- Preserve the deployed RPC signatures, grants, membership checks, version lock and H1 merge rules.
-- Fail closed on a different H1 body instead of overwriting unrelated server changes.
do $migration$
declare
  reader regprocedure := 'public.get_scoped_team_data()';
  writer regprocedure := 'public.save_scoped_team_data(jsonb,bigint)';
  body text;
begin
  if (select md5(replace(prosrc,chr(13),'')) from pg_proc where oid=reader) <> '6bf1f2cbfabcd13d2ad6aea5e5505830'
    or (select md5(replace(prosrc,chr(13),'')) from pg_proc where oid=writer) <> '99d575071f2985df5b359db423fdcf45'
    then raise exception 'Phase 04 requires reviewed H1 RPC definitions'; end if;
  body := replace(pg_get_functiondef(reader), chr(13), '');
  body := replace(body, '  return query select v_row.team_id, v_state, v_row.version, v_row.updated_at;
end;', $hook$  if not v_can_inventory_edit and not v_can_inventory_create and not v_can_purchases and not v_can_reports then
    v_state := private.mask_pos_costs(v_state);
  end if;
  return query select v_row.team_id, v_state, v_row.version, v_row.updated_at;
end;$hook$);
  if position('private.mask_pos_costs' in body)=0 then raise exception 'Unexpected reader'; end if;
  execute body;
  body := replace(pg_get_functiondef(writer), chr(13), '');
  body := replace(body, '  if v_can_sales_write then', $hook$  if (v_can_sales_write or v_can_returns_write or v_can_exchange_write)
      and not v_can_inventory_edit and not v_can_inventory_create
      and not private.has_module_permission(v_member.id,v_member.role,'purchases','view')
      and not private.has_module_permission(v_member.id,v_member.role,'reports','view') then
    p_state := private.settle_pos_costs(v_row.state_json,p_state);
  end if;
  if v_can_sales_write then$hook$);
  if position('private.settle_pos_costs' in body)=0 then raise exception 'Unexpected writer'; end if;
  execute body;
end;
$migration$;
