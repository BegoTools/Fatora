-- Apply after phase04_scoped_costs. All checks use the server snapshot under the H1 row lock.
create or replace function private.require_warehouse_access(s jsonb, actor uuid, wh text, branch text)
returns void language plpgsql immutable set search_path = pg_catalog as $$
declare w jsonb; scope text;
begin
  select x into w from jsonb_array_elements(s->'warehouses') x where x->>'id'=wh;
  if w is null and wh='wh-main' and coalesce(jsonb_array_length(s->'warehouses'),0)=0 then
    w := '{"isActive":true}';
  end if;
  scope := coalesce(w->>'branchId',branch);
  if w is null or w->>'isActive' is distinct from 'true'
    or (branch is not null and branch <> scope)
    or (jsonb_array_length(s->'branchMemberships')>0 and scope is not null and not exists (
      select 1 from jsonb_array_elements(s->'branchMemberships') m
      where m->>'userId'=actor::text and m->>'branchId'=scope and m->>'isActive'='true'))
    or (jsonb_array_length(s->'warehouseMemberships')>0 and not exists (
      select 1 from jsonb_array_elements(s->'warehouseMemberships') m
      where m->>'userId'=actor::text and m->>'warehouseId'=wh and m->>'isActive'='true'
        and (m->>'branchId' is null or m->>'branchId'=scope))) then
    raise exception 'Warehouse access denied' using errcode='42501';
  end if;
end;
$$;

create or replace function private.merge_warehouse_changes(
  base jsonb, incoming jsonb, merged jsonb, actor uuid, member_id uuid, member_role text
) returns jsonb language plpgsql stable set search_path = pg_catalog as $$
declare
  can_create boolean := private.has_module_permission(member_id,member_role,'inventory','create');
  can_edit boolean := private.has_module_permission(member_id,member_role,'inventory','edit');
  settings_edit boolean := private.has_module_permission(member_id,member_role,'settings','edit');
  section text; r record; line record; doc jsonb; wh text; leg text; branch text;
  adjustments jsonb; variance numeric; amount numeric;
  receipts jsonb := '{}'; units numeric; cost numeric; item_id text; item_row record; receipt jsonb;
  restricted_pos boolean := not (can_create or can_edit
    or private.has_module_permission(member_id,member_role,'purchases','view')
    or private.has_module_permission(member_id,member_role,'reports','view'));
begin
  if incoming ? 'warehouseMemberships' and incoming->'warehouseMemberships' <> coalesce(base->'warehouseMemberships','[]') then
    if not (settings_edit or private.has_module_permission(member_id,member_role,'users','edit')) then
      raise exception 'Warehouse membership change forbidden' using errcode='42501';
    end if;
    merged := jsonb_set(merged,'{warehouseMemberships}',incoming->'warehouseMemberships');
  end if;

  if incoming ? 'warehouses' and incoming->'warehouses' is distinct from base->'warehouses' then
    for r in select a as prev,b as next from jsonb_array_elements(base->'warehouses') a
      full join jsonb_array_elements(incoming->'warehouses') b on a->>'id'=b->>'id' where a is distinct from b
    loop
      if r.prev is null and not (can_create or private.has_module_permission(member_id,member_role,'settings','create')) then
        -- Old single-store profiles acquire their implicit main warehouse on migration.
        if base ? 'warehouses' or r.next->>'id' is distinct from 'wh-main' then raise exception 'Warehouse creation forbidden'; end if;
      elsif r.next is null then
        if r.prev->>'id'='wh-main' or not (private.has_module_permission(member_id,member_role,'inventory','delete')
          or private.has_module_permission(member_id,member_role,'settings','delete')) then raise exception 'Warehouse deletion forbidden'; end if;
      elsif r.prev is not null and not (can_edit or settings_edit) then
        raise exception 'Warehouse edit forbidden';
      end if;
      if r.prev is not null and not settings_edit then
        perform private.require_warehouse_access(base,actor,r.prev->>'id',r.prev->>'branchId');
      end if;
    end loop;
    if exists (select 1 from jsonb_array_elements(incoming->'warehouses') w group by w->>'id'
      having w->>'id' is null or count(*)>1) then raise exception 'Invalid warehouse identifier'; end if;
    merged := jsonb_set(merged,'{warehouses}',incoming->'warehouses');
  end if;

  if incoming ? 'stockCounts' and incoming->'stockCounts' <> coalesce(base->'stockCounts','[]') then
    if not (can_edit or can_create) then raise exception 'Stock count forbidden'; end if;
    merged := jsonb_set(merged,'{stockCounts}',incoming->'stockCounts');
  end if;

  -- Check both sides of edits, including changed source/destination, without
  -- requiring permission on untouched historical documents.
  foreach section in array array['salesInvoices','returns','exchanges','purchaseInvoices','stockTransfers','stockCounts','bundleAssemblies'] loop
    if base->section is not distinct from merged->section then continue; end if;
    if exists (select 1 from jsonb_array_elements(merged->section) d group by d->>'id'
      having d->>'id' is null or count(*)>1) then raise exception 'Invalid document identifier'; end if;
    for r in select a as prev,b as next from jsonb_array_elements(base->section) a
      full join jsonb_array_elements(merged->section) with ordinality x(b,ord)
        on a->>'id'=b->>'id' where a is distinct from b order by ord
    loop
      -- Phase 04 has already replaced these unit costs with the original sale costs.
      -- H1 merges only quantities for a cashier. Carry the returned value as well.
      if restricted_pos and ((section in ('returns','exchanges') and r.prev is null)
        or (section='salesInvoices' and r.next->>'lifecycleStatus'='reversed'
          and r.prev->>'lifecycleStatus' is distinct from 'reversed')) then
        for receipt in select * from jsonb_array_elements(r.next->(case when section='exchanges' then 'returnedItems' else 'items' end)) loop
          item_id := receipt->>'itemId';
          if receipt->>'unitCost' is null then raise exception 'Missing verified return cost'; end if;
          receipts := jsonb_set(receipts,array[item_id],coalesce(receipts->item_id,'[]') || jsonb_build_array(receipt));
        end loop;
      end if;
      foreach doc in array array[r.prev,r.next] loop
        if doc is null then continue; end if;
        branch := doc->>'branchId';
        foreach leg in array array['warehouseId','fromWarehouseId','toWarehouseId','returnWarehouseId','replacementWarehouseId'] loop
          wh := doc->>leg;
          if wh is null and leg='warehouseId' and section <> 'stockTransfers' then wh := 'wh-main'; end if;
          if wh is not null then perform private.require_warehouse_access(base,actor,wh,branch); end if;
        end loop;
      end loop;
      if section='stockCounts' then
        if r.next is null or r.prev->>'status'='posted' or
          (not can_edit and (r.prev is not null or r.next->>'status' is distinct from 'draft')) then
          raise exception 'Stock count edit forbidden';
        end if;
        if r.next->>'status'='posted' then
          select sum(((l->>'countedQuantity')::numeric-(l->>'expectedQuantity')::numeric)
            * coalesce(i->>'averageCost',i->>'purchasePrice','0')::numeric) into variance
            from jsonb_array_elements(r.next->'lines') l join jsonb_array_elements(base->'items') i on l->>'itemId'=i->>'id';
          select jsonb_agg(j) into adjustments from jsonb_array_elements(incoming->'journalEntries') j
            where j->>'sourceType'='adjustment' and j->>'sourceId'='stock-count:'||(r.next->>'id')
            and not exists (select 1 from jsonb_array_elements(base->'journalEntries') old where old->>'id'=j->>'id');
          if variance is null or (round(variance,2)<>0 and coalesce(jsonb_array_length(adjustments),0)<>1) then
            raise exception 'Missing stock count journal or lines';
          end if;
          if adjustments is not null then
            amount := abs(round(variance,2));
            if amount=0 or jsonb_array_length(adjustments)<>1
              or jsonb_array_length(adjustments->0->'lines') is distinct from 2
              or not (adjustments->0->'lines' @> jsonb_build_array(
                jsonb_build_object('accountId','acc-inventory','debit',case when variance>0 then amount else 0 end,'credit',case when variance<0 then amount else 0 end),
                jsonb_build_object('accountId','acc-inventory-adjustment','debit',case when variance<0 then amount else 0 end,'credit',case when variance>0 then amount else 0 end)
              )) then raise exception 'Invalid stock count journal'; end if;
            merged := jsonb_set(merged,'{journalEntries}',private.merge_jsonb_array_append_new(merged->'journalEntries',adjustments));
          end if;
        end if;
      end if;
    end loop;
  end loop;

  if receipts <> '{}'::jsonb then
    for item_row in select item,ord from jsonb_array_elements(merged->'items') with ordinality x(item,ord)
      where receipts ? (item->>'id')
    loop
      item_id := item_row.item->>'id';
      select (item_row.item->>'stockQuantity')::numeric - sum((v->>'quantity')::numeric)
        into units from jsonb_array_elements(receipts->item_id) v;
      cost := coalesce(item_row.item->>'averageCost',item_row.item->>'purchasePrice')::numeric;
      for receipt in select * from jsonb_array_elements(receipts->item_id) loop
        amount := (receipt->>'quantity')::numeric;
        cost := round((greatest(units,0)*cost + amount*(receipt->>'unitCost')::numeric)/(greatest(units,0)+amount),2);
        units := units + amount;
        if (receipt->>'unitCost')::numeric>0 then
          merged := jsonb_set(merged,array['items',(item_row.ord-1)::text,'purchasePrice'],receipt->'unitCost');
        end if;
      end loop;
      if cost is null then raise exception 'Unknown inventory value'; end if;
      merged := jsonb_set(merged,array['items',(item_row.ord-1)::text,'averageCost'],to_jsonb(cost));
      receipts := receipts - item_id;
    end loop;
    if receipts <> '{}'::jsonb then raise exception 'Missing return item'; end if;
  end if;

  -- A quantity edit can arrive without a document (manual adjustment).
  for r in select a as prev,b as next from jsonb_array_elements(base->'items') a
    full join jsonb_array_elements(merged->'items') b on a->>'id'=b->>'id'
    where a->'stockByWarehouse' is distinct from b->'stockByWarehouse' or a->'stockQuantity' is distinct from b->'stockQuantity'
  loop
    if r.prev->'stockByWarehouse' is not distinct from r.next->'stockByWarehouse' then
      perform private.require_warehouse_access(base,actor,'wh-main',null);
    end if;
    for line in select coalesce(x->>'warehouseId',y->>'warehouseId') as id
      from jsonb_array_elements(r.prev->'stockByWarehouse') x full join jsonb_array_elements(r.next->'stockByWarehouse') y
      on x->>'warehouseId'=y->>'warehouseId' where x->'quantity' is distinct from y->'quantity'
    loop
      perform private.require_warehouse_access(base,actor,line.id,null);
    end loop;
  end loop;
  return merged;
end;
$$;

revoke all on function private.require_warehouse_access(jsonb,uuid,text,text),
  private.merge_warehouse_changes(jsonb,jsonb,jsonb,uuid,uuid,text) from public, anon, authenticated;

do $migration$
declare
  writer regprocedure := 'public.save_scoped_team_data(jsonb,bigint)';
  body text;
begin
  if (select md5(replace(prosrc,chr(13),'')) from pg_proc where oid=writer) <> '4db889737758a40278b0c20a6f7c3a8b'
    then raise exception 'Phase 09 requires reviewed Phase 04 writer'; end if;
  body := replace(pg_get_functiondef(writer),chr(13),'');
  -- Older clients can omit whole sections when serializing a full snapshot.
  -- Reject a destructive replacement before the administrator fast path.
  body := replace(body,'  if v_member.role in (''owner'', ''admin'') then', $hook$  if p_expected_version is null then
    raise exception 'Expected version required';
  end if;
  if v_member.role in ('owner','admin') and (
    (jsonb_array_length(v_row.state_json->'warehouseMemberships')>0 and jsonb_typeof(p_state->'warehouseMemberships') is distinct from 'array')
    or (jsonb_array_length(v_row.state_json->'stockCounts')>0 and jsonb_typeof(p_state->'stockCounts') is distinct from 'array')
    or (v_row.state_json->'invoiceDesign' ? 'universal' and not coalesce(p_state->'invoiceDesign' ? 'universal',false))
  ) then raise exception 'Incompatible snapshot. Upgrade client before saving'; end if;
  if v_member.role in ('owner', 'admin') then$hook$);
  body := replace(body,'  if not v_has_any_write then', $hook$  v_has_any_write := v_has_any_write
    or private.has_module_permission(v_member.id,v_member.role,'users','edit')
    or private.has_module_permission(v_member.id,v_member.role,'settings','create')
    or private.has_module_permission(v_member.id,v_member.role,'settings','delete');
  if not v_has_any_write then$hook$);
  body := replace(body,'  update public.team_data
  set state_json = v_merged,', $hook$  v_merged := private.merge_warehouse_changes(v_row.state_json,p_state,v_merged,auth.uid(),v_member.id,v_member.role);
  update public.team_data
  set state_json = v_merged,$hook$);
  if position('private.merge_warehouse_changes' in body)=0 or position('Incompatible snapshot' in body)=0
    then raise exception 'Unexpected writer'; end if;
  execute body;
end;
$migration$;
