-- Fatora ERP — H1 Server-Side RBAC for team_data + Scoped Read/Write RPCs + Optimistic Locking
-- Restricts raw public.team_data table reads/writes to administrators (owner/admin)
-- and routes non-admin team members through role-scoped SECURITY DEFINER RPCs.

-- 1. Helper: check whether caller holds a permission flag for a module
create or replace function private.has_module_permission(
  target_team_member_id uuid,
  target_role text,
  target_module text,
  target_action text
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select case
    when target_role in ('owner', 'admin') then true
    else exists (
      select 1
      from public.permissions p
      where p.team_member_id = target_team_member_id
        and p.module = target_module
        and (
          (target_action = 'view' and p.can_view = true)
          or (target_action = 'create' and p.can_create = true)
          or (target_action = 'edit' and p.can_edit = true)
          or (target_action = 'delete' and p.can_delete = true)
        )
    )
  end;
$$;

-- 2. Helper: redact purchasePrice and averageCost inside items JSONB array
create or replace function private.redact_item_costs(items_json jsonb)
returns jsonb
language sql
immutable
set search_path = pg_catalog, public
as $$
  select case
    when items_json is null or jsonb_typeof(items_json) <> 'array' then '[]'::jsonb
    else coalesce(
      (
        select jsonb_agg(
          (elem - 'purchasePrice' - 'averageCost')
          || jsonb_build_object('purchasePrice', 0, 'averageCost', 0)
        )
        from jsonb_array_elements(items_json) as elem
      ),
      '[]'::jsonb
    )
  end;
$$;

-- 2b. Helper: non-destructive array merge (preserve existing server records and append new records by id)
create or replace function private.merge_jsonb_array_append_new(existing_arr jsonb, incoming_arr jsonb)
returns jsonb
language sql
immutable
set search_path = pg_catalog, public
as $$
  select coalesce(
    case when existing_arr is not null and jsonb_typeof(existing_arr) = 'array' then existing_arr else '[]'::jsonb end,
    '[]'::jsonb
  ) || coalesce(
    (
      select jsonb_agg(inc)
      from jsonb_array_elements(
        case when incoming_arr is not null and jsonb_typeof(incoming_arr) = 'array' then incoming_arr else '[]'::jsonb end
      ) as inc
      where not exists (
        select 1
        from jsonb_array_elements(
          case when existing_arr is not null and jsonb_typeof(existing_arr) = 'array' then existing_arr else '[]'::jsonb end
        ) as ex
        where ex->>'id' is not null and ex->>'id' = inc->>'id'
      )
    ),
    '[]'::jsonb
  );
$$;

-- 3. Restrict direct RLS access on public.team_data to administrators only.
-- All non-admin clients read and write via public.get_scoped_team_data() and public.save_scoped_team_data().
drop policy if exists "Users can view their team data" on public.team_data;
drop policy if exists "Owners can insert team data" on public.team_data;
drop policy if exists "Users can update their team data" on public.team_data;
drop policy if exists "Administrators can insert team data" on public.team_data;
drop policy if exists "Authorized team writers can update team data" on public.team_data;
drop policy if exists "Administrators can view raw team data" on public.team_data;
drop policy if exists "Administrators can insert raw team data" on public.team_data;
drop policy if exists "Administrators can update raw team data" on public.team_data;

create policy "Administrators can view raw team data"
  on public.team_data for select to authenticated
  using (
    team_id = (select private.get_my_team_id())
    and (select private.is_team_administrator(team_id))
  );

create policy "Administrators can insert raw team data"
  on public.team_data for insert to authenticated
  with check (
    team_id = (select private.get_my_team_id())
    and (select private.is_team_administrator(team_id))
  );

create policy "Administrators can update raw team data"
  on public.team_data for update to authenticated
  using (
    team_id = (select private.get_my_team_id())
    and (select private.is_team_administrator(team_id))
  )
  with check (
    team_id = (select private.get_my_team_id())
    and (select private.is_team_administrator(team_id))
  );

-- 4. RPC: public.get_scoped_team_data()
create or replace function public.get_scoped_team_data()
returns table (
  team_id uuid,
  state_json jsonb,
  version bigint,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_member record;
  v_row public.team_data%rowtype;
  v_state jsonb;
  v_can_hr boolean;
  v_can_purchases boolean;
  v_can_treasury boolean;
  v_can_reports boolean;
  v_can_settings boolean;
  v_can_sales boolean;
  v_can_returns boolean;
  v_can_exchange boolean;
  v_can_customers boolean;
  v_can_expenses boolean;
  v_can_inventory boolean;
  v_can_inventory_create boolean;
  v_can_inventory_edit boolean;
begin
  select tm.id, tm.team_id, tm.role
  into v_member
  from public.team_members tm
  where tm.user_id = auth.uid()
    and coalesce(tm.status, 'active') = 'active'
  limit 1;

  if not found then
    raise exception 'Unauthorized: no active team membership' using errcode = '42501';
  end if;

  select *
  into v_row
  from public.team_data td
  where td.team_id = v_member.team_id
  limit 1;

  if not found then
    return;
  end if;

  if v_member.role in ('owner', 'admin') then
    return query select v_row.team_id, v_row.state_json, v_row.version, v_row.updated_at;
    return;
  end if;

  v_state := coalesce(v_row.state_json, '{}'::jsonb);

  -- Never leak teamLicenseKey or raw users credentials to non-admins
  v_state := v_state - 'teamLicenseKey';

  -- Hard floor for employee role regardless of legacy per-member permission rows
  if v_member.role = 'employee' then
    v_state := v_state || jsonb_build_object(
      'employees', '[]'::jsonb,
      'payrollRecords', '[]'::jsonb,
      'employeeAdvances', '[]'::jsonb,
      'attendanceRecords', '[]'::jsonb,
      'purchaseInvoices', '[]'::jsonb,
      'suppliers', '[]'::jsonb,
      'salesInvoices', '[]'::jsonb,
      'returns', '[]'::jsonb,
      'exchanges', '[]'::jsonb,
      'customers', '[]'::jsonb,
      'customerTransactions', '[]'::jsonb,
      'customerAdjustments', '[]'::jsonb,
      'journalEntries', '[]'::jsonb,
      'fixedAssets', '[]'::jsonb,
      'transactions', '[]'::jsonb,
      'auditLogs', '[]'::jsonb,
      'items', '[]'::jsonb,
      'categories', '[]'::jsonb
    );
    return query select v_row.team_id, v_state, v_row.version, v_row.updated_at;
    return;
  end if;

  v_can_hr := private.has_module_permission(v_member.id, v_member.role, 'hr', 'view');
  v_can_purchases := private.has_module_permission(v_member.id, v_member.role, 'purchases', 'view');
  v_can_treasury := private.has_module_permission(v_member.id, v_member.role, 'treasury', 'view');
  v_can_reports := private.has_module_permission(v_member.id, v_member.role, 'reports', 'view');
  v_can_settings := private.has_module_permission(v_member.id, v_member.role, 'settings', 'view');
  v_can_sales := private.has_module_permission(v_member.id, v_member.role, 'sales', 'view');
  v_can_returns := private.has_module_permission(v_member.id, v_member.role, 'returns', 'view');
  v_can_exchange := private.has_module_permission(v_member.id, v_member.role, 'exchange', 'view');
  v_can_customers := private.has_module_permission(v_member.id, v_member.role, 'customers', 'view');
  v_can_expenses := private.has_module_permission(v_member.id, v_member.role, 'expenses', 'view');
  v_can_inventory := private.has_module_permission(v_member.id, v_member.role, 'inventory', 'view');
  v_can_inventory_create := private.has_module_permission(v_member.id, v_member.role, 'inventory', 'create');
  v_can_inventory_edit := private.has_module_permission(v_member.id, v_member.role, 'inventory', 'edit');

  if not v_can_hr then
    v_state := v_state
      || jsonb_build_object(
        'employees', '[]'::jsonb,
        'payrollRecords', '[]'::jsonb,
        'employeeAdvances', '[]'::jsonb,
        'attendanceRecords', '[]'::jsonb
      );
  end if;

  if not v_can_purchases then
    v_state := v_state
      || jsonb_build_object(
        'purchaseInvoices', '[]'::jsonb,
        'suppliers', '[]'::jsonb
      );
  end if;

  if not v_can_sales and not v_can_reports and not v_can_returns and not v_can_exchange then
    v_state := v_state || jsonb_build_object('salesInvoices', '[]'::jsonb);
  end if;

  if not v_can_returns and not v_can_reports then
    v_state := v_state || jsonb_build_object('returns', '[]'::jsonb);
  end if;

  if not v_can_exchange and not v_can_reports then
    v_state := v_state || jsonb_build_object('exchanges', '[]'::jsonb);
  end if;

  if not v_can_customers and not v_can_sales and not v_can_reports then
    v_state := v_state
      || jsonb_build_object(
        'customers', '[]'::jsonb,
        'customerTransactions', '[]'::jsonb,
        'customerAdjustments', '[]'::jsonb
      );
  end if;

  if not v_can_treasury and not v_can_reports then
    v_state := v_state
      || jsonb_build_object(
        'journalEntries', '[]'::jsonb,
        'fixedAssets', '[]'::jsonb
      );
    if not v_can_expenses and not v_can_sales and not v_can_returns and not v_can_exchange then
      v_state := v_state || jsonb_build_object('transactions', '[]'::jsonb);
    else
      v_state := v_state || jsonb_build_object(
        'transactions',
        coalesce((
          select jsonb_agg(tr)
          from jsonb_array_elements(coalesce(v_state->'transactions', '[]'::jsonb)) as tr
          where (v_can_sales and coalesce(tr->>'category', '') = 'Sales')
             or (v_can_returns and coalesce(tr->>'category', '') = 'Returns')
             or (v_can_expenses and coalesce(tr->>'type', '') = 'expense')
        ), '[]'::jsonb)
      );
    end if;
  end if;

  if not v_can_settings then
    v_state := v_state || jsonb_build_object('auditLogs', '[]'::jsonb);
  end if;

  if not v_can_inventory and not v_can_sales and not v_can_purchases and not v_can_reports then
    v_state := v_state || jsonb_build_object('items', '[]'::jsonb, 'categories', '[]'::jsonb);
  elsif not v_can_inventory_edit and not v_can_inventory_create and not v_can_purchases and not v_can_reports then
    v_state := v_state || jsonb_build_object(
      'items',
      private.redact_item_costs(v_state->'items')
    );
  end if;

  return query select v_row.team_id, v_state, v_row.version, v_row.updated_at;
end;
$$;

-- 5. RPC: public.get_team_data_version() (lightweight pre-save version check)
create or replace function public.get_team_data_version()
returns bigint
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_team_id uuid;
  v_version bigint;
begin
  v_team_id := private.get_my_team_id();
  if v_team_id is null then
    return null;
  end if;
  select td.version into v_version
  from public.team_data td
  where td.team_id = v_team_id
  limit 1;
  return v_version;
end;
$$;

-- 6. RPC: public.save_scoped_team_data(p_state jsonb, p_expected_version bigint)
create or replace function public.save_scoped_team_data(
  p_state jsonb,
  p_expected_version bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_member record;
  v_row public.team_data%rowtype;
  v_merged jsonb;
  v_has_any_write boolean;
  v_can_sales_write boolean;
  v_can_returns_write boolean;
  v_can_exchange_write boolean;
  v_can_customers_write boolean;
  v_can_inventory_edit boolean;
  v_can_inventory_create boolean;
  v_can_inventory_delete boolean;
  v_can_purchases_write boolean;
  v_can_expenses_write boolean;
  v_can_treasury_write boolean;
  v_can_hr_write boolean;
  v_can_settings_write boolean;
  v_next_version bigint;
begin
  select tm.id, tm.team_id, tm.role
  into v_member
  from public.team_members tm
  where tm.user_id = auth.uid()
    and coalesce(tm.status, 'active') = 'active'
  limit 1;

  if not found then
    raise exception 'Unauthorized: no active team membership' using errcode = '42501';
  end if;

  if v_member.role = 'employee' then
    raise exception 'Forbidden: employee role cannot modify team_data' using errcode = '42501';
  end if;

  select *
  into v_row
  from public.team_data td
  where td.team_id = v_member.team_id
  for update;

  if not found then
    raise exception 'team_data row not found' using errcode = 'P0002';
  end if;

  if p_expected_version is not null and v_row.version <> p_expected_version then
    return jsonb_build_object(
      'status', 'conflict',
      'current_version', v_row.version
    );
  end if;

  if v_member.role in ('owner', 'admin') then
    update public.team_data
    set state_json = p_state,
        updated_at = timezone('utc', now()),
        version = v_row.version + 1
    where team_id = v_member.team_id
    returning version into v_next_version;

    return jsonb_build_object('status', 'ok', 'version', v_next_version);
  end if;

  v_can_sales_write :=
    private.has_module_permission(v_member.id, v_member.role, 'sales', 'create')
    or private.has_module_permission(v_member.id, v_member.role, 'sales', 'edit')
    or private.has_module_permission(v_member.id, v_member.role, 'sales', 'delete');
  v_can_returns_write :=
    private.has_module_permission(v_member.id, v_member.role, 'returns', 'create')
    or private.has_module_permission(v_member.id, v_member.role, 'returns', 'edit')
    or private.has_module_permission(v_member.id, v_member.role, 'returns', 'delete');
  v_can_exchange_write :=
    private.has_module_permission(v_member.id, v_member.role, 'exchange', 'create')
    or private.has_module_permission(v_member.id, v_member.role, 'exchange', 'edit')
    or private.has_module_permission(v_member.id, v_member.role, 'exchange', 'delete');
  v_can_customers_write :=
    private.has_module_permission(v_member.id, v_member.role, 'customers', 'create')
    or private.has_module_permission(v_member.id, v_member.role, 'customers', 'edit')
    or private.has_module_permission(v_member.id, v_member.role, 'customers', 'delete');
  v_can_inventory_create := private.has_module_permission(v_member.id, v_member.role, 'inventory', 'create');
  v_can_inventory_edit := private.has_module_permission(v_member.id, v_member.role, 'inventory', 'edit');
  v_can_inventory_delete := private.has_module_permission(v_member.id, v_member.role, 'inventory', 'delete');
  v_can_purchases_write :=
    private.has_module_permission(v_member.id, v_member.role, 'purchases', 'create')
    or private.has_module_permission(v_member.id, v_member.role, 'purchases', 'edit')
    or private.has_module_permission(v_member.id, v_member.role, 'purchases', 'delete');
  v_can_expenses_write :=
    private.has_module_permission(v_member.id, v_member.role, 'expenses', 'create')
    or private.has_module_permission(v_member.id, v_member.role, 'expenses', 'edit')
    or private.has_module_permission(v_member.id, v_member.role, 'expenses', 'delete');
  v_can_treasury_write :=
    private.has_module_permission(v_member.id, v_member.role, 'treasury', 'create')
    or private.has_module_permission(v_member.id, v_member.role, 'treasury', 'edit')
    or private.has_module_permission(v_member.id, v_member.role, 'treasury', 'delete');
  v_can_hr_write :=
    private.has_module_permission(v_member.id, v_member.role, 'hr', 'create')
    or private.has_module_permission(v_member.id, v_member.role, 'hr', 'edit')
    or private.has_module_permission(v_member.id, v_member.role, 'hr', 'delete');
  v_can_settings_write :=
    private.has_module_permission(v_member.id, v_member.role, 'settings', 'edit');

  v_has_any_write := v_can_sales_write or v_can_returns_write or v_can_exchange_write
    or v_can_customers_write or v_can_inventory_create or v_can_inventory_edit or v_can_inventory_delete
    or v_can_purchases_write or v_can_expenses_write or v_can_treasury_write or v_can_hr_write
    or v_can_settings_write;

  if not v_has_any_write then
    raise exception 'Forbidden: caller has no write permissions' using errcode = '42501';
  end if;

  -- Start from existing server state so restricted keys (company, teamLicenseKey, customRoles, payroll, etc.)
  -- cannot be overwritten by unauthorized roles via DevTools.
  v_merged := coalesce(v_row.state_json, '{}'::jsonb);

  if v_can_sales_write then
    if p_state ? 'salesInvoices' then v_merged := jsonb_set(v_merged, '{salesInvoices}', p_state->'salesInvoices'); end if;
    if p_state ? 'installments' then v_merged := jsonb_set(v_merged, '{installments}', p_state->'installments'); end if;
  end if;

  if v_can_returns_write then
    if p_state ? 'returns' then v_merged := jsonb_set(v_merged, '{returns}', p_state->'returns'); end if;
    if p_state ? 'salesInvoices' then v_merged := jsonb_set(v_merged, '{salesInvoices}', p_state->'salesInvoices'); end if;
  end if;

  if v_can_exchange_write then
    if p_state ? 'exchanges' then v_merged := jsonb_set(v_merged, '{exchanges}', p_state->'exchanges'); end if;
    if p_state ? 'salesInvoices' then v_merged := jsonb_set(v_merged, '{salesInvoices}', p_state->'salesInvoices'); end if;
  end if;

  if v_can_customers_write or v_can_sales_write or v_can_returns_write or v_can_exchange_write then
    if p_state ? 'customers' then v_merged := jsonb_set(v_merged, '{customers}', p_state->'customers'); end if;
    if p_state ? 'customerTransactions' then v_merged := jsonb_set(v_merged, '{customerTransactions}', p_state->'customerTransactions'); end if;
    if p_state ? 'customerAdjustments' then v_merged := jsonb_set(v_merged, '{customerAdjustments}', p_state->'customerAdjustments'); end if;
    if p_state ? 'creditDebitNotes' then v_merged := jsonb_set(v_merged, '{creditDebitNotes}', p_state->'creditDebitNotes'); end if;
  end if;

  if v_can_purchases_write then
    if p_state ? 'purchaseInvoices' then v_merged := jsonb_set(v_merged, '{purchaseInvoices}', p_state->'purchaseInvoices'); end if;
    if p_state ? 'suppliers' then v_merged := jsonb_set(v_merged, '{suppliers}', p_state->'suppliers'); end if;
  end if;

  if v_can_inventory_create or v_can_inventory_edit or v_can_inventory_delete or v_can_purchases_write then
    if p_state ? 'items' then v_merged := jsonb_set(v_merged, '{items}', p_state->'items'); end if;
    if p_state ? 'categories' then v_merged := jsonb_set(v_merged, '{categories}', p_state->'categories'); end if;
    if p_state ? 'stockTransfers' then v_merged := jsonb_set(v_merged, '{stockTransfers}', p_state->'stockTransfers'); end if;
    if p_state ? 'bundleAssemblies' then v_merged := jsonb_set(v_merged, '{bundleAssemblies}', p_state->'bundleAssemblies'); end if;
  elsif (v_can_sales_write or v_can_returns_write or v_can_exchange_write) and (p_state ? 'items') then
    -- POS / cashier / sales roles may ONLY update stockQuantity & stockByWarehouse of existing items;
    -- prices, costs, names, and item creation/deletion remain locked to server values.
    v_merged := jsonb_set(
      v_merged,
      '{items}',
      coalesce((
        select jsonb_agg(
          case
            when incoming_item is not null then
              srv_item
              || jsonb_build_object(
                'stockQuantity', coalesce(incoming_item->'stockQuantity', srv_item->'stockQuantity')
              )
              || case
                when incoming_item ? 'stockByWarehouse'
                then jsonb_build_object('stockByWarehouse', incoming_item->'stockByWarehouse')
                else '{}'::jsonb
              end
            else srv_item
          end
        )
        from jsonb_array_elements(coalesce(v_merged->'items', '[]'::jsonb)) as srv_item
        left join jsonb_array_elements(coalesce(p_state->'items', '[]'::jsonb)) as incoming_item
          on incoming_item->>'id' = srv_item->>'id'
      ), '[]'::jsonb)
    );
  end if;

  if v_can_treasury_write or v_can_expenses_write or v_can_sales_write or v_can_returns_write or v_can_exchange_write or v_can_purchases_write or v_can_customers_write then
    if p_state ? 'treasuryAccounts' then v_merged := jsonb_set(v_merged, '{treasuryAccounts}', p_state->'treasuryAccounts'); end if;
    if p_state ? 'transactions' then
      if v_can_treasury_write then
        v_merged := jsonb_set(v_merged, '{transactions}', p_state->'transactions');
      elsif v_can_expenses_write then
        -- Preserve non-expense server rows (sales/returns/treasury), replace expenses from incoming expense rows, and append any new non-expense rows
        v_merged := jsonb_set(
          v_merged,
          '{transactions}',
          private.merge_jsonb_array_append_new(
            coalesce((
              select jsonb_agg(tr)
              from jsonb_array_elements(coalesce(v_merged->'transactions', '[]'::jsonb)) as tr
              where coalesce(tr->>'type', '') <> 'expense'
            ), '[]'::jsonb) || coalesce((
              select jsonb_agg(tr)
              from jsonb_array_elements(coalesce(p_state->'transactions', '[]'::jsonb)) as tr
              where coalesce(tr->>'type', '') = 'expense'
            ), '[]'::jsonb),
            p_state->'transactions'
          )
        );
      else
        -- Partial operational writers (e.g. Cashier) only append new transactions without wiping treasury/expense rows
        v_merged := jsonb_set(
          v_merged,
          '{transactions}',
          private.merge_jsonb_array_append_new(v_merged->'transactions', p_state->'transactions')
        );
      end if;
    end if;
    if p_state ? 'journalEntries' then
      -- Non-admins receive redacted/empty journals on read; always append new entries non-destructively
      v_merged := jsonb_set(
        v_merged,
        '{journalEntries}',
        private.merge_jsonb_array_append_new(v_merged->'journalEntries', p_state->'journalEntries')
      );
    end if;
    if p_state ? 'paymentAllocations' then
      if v_can_treasury_write then
        v_merged := jsonb_set(v_merged, '{paymentAllocations}', p_state->'paymentAllocations');
      else
        v_merged := jsonb_set(
          v_merged,
          '{paymentAllocations}',
          private.merge_jsonb_array_append_new(v_merged->'paymentAllocations', p_state->'paymentAllocations')
        );
      end if;
    end if;
  end if;

  if v_can_treasury_write then
    if p_state ? 'fixedAssets' then v_merged := jsonb_set(v_merged, '{fixedAssets}', p_state->'fixedAssets'); end if;
    if p_state ? 'lockedTreasuryAccounts' then v_merged := jsonb_set(v_merged, '{lockedTreasuryAccounts}', p_state->'lockedTreasuryAccounts'); end if;
  end if;

  if v_can_hr_write then
    if p_state ? 'employees' then v_merged := jsonb_set(v_merged, '{employees}', p_state->'employees'); end if;
    if p_state ? 'attendanceRecords' then v_merged := jsonb_set(v_merged, '{attendanceRecords}', p_state->'attendanceRecords'); end if;
    if p_state ? 'payrollRecords' then v_merged := jsonb_set(v_merged, '{payrollRecords}', p_state->'payrollRecords'); end if;
    if p_state ? 'employeeAdvances' then v_merged := jsonb_set(v_merged, '{employeeAdvances}', p_state->'employeeAdvances'); end if;
  end if;

  if v_can_settings_write then
    if p_state ? 'company' then v_merged := jsonb_set(v_merged, '{company}', p_state->'company'); end if;
    if p_state ? 'invoiceDesign' then v_merged := jsonb_set(v_merged, '{invoiceDesign}', p_state->'invoiceDesign'); end if;
    if p_state ? 'sectorProfile' then v_merged := jsonb_set(v_merged, '{sectorProfile}', p_state->'sectorProfile'); end if;
    if p_state ? 'warehouses' then v_merged := jsonb_set(v_merged, '{warehouses}', p_state->'warehouses'); end if;
  end if;

  if p_state ? 'auditLogs' then
    v_merged := jsonb_set(
      v_merged,
      '{auditLogs}',
      private.merge_jsonb_array_append_new(v_merged->'auditLogs', p_state->'auditLogs')
    );
  end if;
  if p_state ? 'notifications' then
    v_merged := jsonb_set(v_merged, '{notifications}', p_state->'notifications');
  end if;

  update public.team_data
  set state_json = v_merged,
      updated_at = timezone('utc', now()),
      version = v_row.version + 1
  where team_id = v_member.team_id
  returning version into v_next_version;

  return jsonb_build_object('status', 'ok', 'version', v_next_version);
end;
$$;

revoke all on function private.has_module_permission(uuid, text, text, text) from public, anon;
revoke all on function private.redact_item_costs(jsonb) from public, anon;
revoke all on function private.merge_jsonb_array_append_new(jsonb, jsonb) from public, anon;
revoke all on function public.get_scoped_team_data() from public, anon;
revoke all on function public.get_team_data_version() from public, anon;
revoke all on function public.save_scoped_team_data(jsonb, bigint) from public, anon;

grant execute on function private.has_module_permission(uuid, text, text, text) to authenticated;
grant execute on function public.get_scoped_team_data() to authenticated;
grant execute on function public.get_team_data_version() to authenticated;
grant execute on function public.save_scoped_team_data(jsonb, bigint) to authenticated;
