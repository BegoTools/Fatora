// Local PostgreSQL only. No external connection.
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const { PGlite } = createRequire(resolve(process.argv[2] || '.', 'package.json'))('@electric-sql/pglite');
const db = new PGlite();
const sql = async (query, args = []) => (await db.query(query, args)).rows[0]?.v;
const read = () => sql('select state_json as v from public.get_scoped_team_data()');
const write = (state, version) => sql('select public.save_scoped_team_data($1::jsonb,$2) as v',[state,version]);
const actor = role => sql("select set_config('test.actor',$1,false) as v", [role]);
try {
  await db.exec(`
    create schema auth; create schema private; create role anon; create role authenticated;
    grant usage on schema private to authenticated;
    create table team_members(id uuid default gen_random_uuid(), team_id uuid default md5('team')::uuid, user_id uuid, role text, status text);
    create table permissions(team_member_id uuid, module text, can_view bool, can_create bool, can_edit bool, can_delete bool);
    create table team_data(team_id uuid, state_json jsonb, version bigint, updated_at timestamptz);
    create function auth.uid() returns uuid language sql as $$select md5(current_setting('test.actor'))::uuid$$;
    create function private.get_my_team_id() returns uuid language sql as $$select md5('team')::uuid$$;
    create function private.is_team_administrator(uuid) returns bool language sql as $$select false$$;
    insert into team_members(user_id,role,status)
      select md5(r)::uuid,r,'active' from unnest(array['owner','admin','accountant','cashier','reader','empty']) as r;
    insert into permissions select id,'sales',true,role='cashier',false,false from team_members where role in ('reader','cashier','accountant');
    insert into permissions select id,'returns',true,true,false,false from team_members where role='cashier';
    insert into permissions select id,'reports',true,false,false,false from team_members where role='accountant';
    insert into team_data values(md5('team')::uuid,'{"items":[{"id":"i","averageCost":60,"purchasePrice":75,"stockQuantity":10}],"salesInvoices":[],"journalEntries":[]}',1,now());
  `);
  for (const file of ['20261207000000_h1_team_data_rbac_and_rpcs.sql','20261213193916_phase04_scoped_costs.sql']) {
    await db.exec((await readFile('supabase/migrations/' + file,'utf8')).replaceAll('\r',''));
  }
  const writerHash = () => sql("select md5(replace(prosrc,chr(13),'')) as v from pg_proc where oid='public.save_scoped_team_data(jsonb,bigint)'::regprocedure");
  console.log('Phase 04 writer', await writerHash());
  await db.exec((await readFile('supabase/migrations/20261214030900_phase09_warehouse_scope.sql','utf8')).replaceAll('\r',''));
  await db.exec('set role authenticated');
  await actor('cashier');
  const local = await read();
  assert.equal(local.items[0].costRedacted, true);
  assert.equal(local.items[0].averageCost, 0);
  local.items[0].stockQuantity--;
  local.salesInvoices.push({ id:'s', lifecycleStatus:'posted', costPending:true, total:100, items:[{itemId:'i', quantity:1, unitCost:999}] });
  await assert.rejects(write(local,1), /Missing required POS journal/);
  assert.equal((await read()).items[0].stockQuantity,10);
  local.journalEntries.push({ id:'j', sourceType:'sale', sourceId:'s', costPending:true, lines:[
    {accountId:'cash',debit:70,credit:0},{accountId:'acc-receivable',debit:30,credit:0},{accountId:'acc-sales-revenue',debit:0,credit:100},
  ] });
  assert.equal((await write(local,1)).status,'ok');
  assert.equal((await write(local,1)).status,'conflict');
  const masked = await read();
  assert.equal(masked.salesInvoices[0].items[0].unitCost,undefined);
  assert.equal(masked.salesInvoices[0].costPending,true);
  assert.equal(masked.journalEntries.length,0);
  assert.equal((await write(masked,2)).status,'ok');
  for (const role of ['owner','admin','accountant']) {
    await actor(role);
    const trusted = await read();
    assert.equal(trusted.salesInvoices[0].items[0].unitCost,60);
    assert.equal(trusted.salesInvoices[0].costPending,false);
    assert.equal(trusted.journalEntries.length,1);
    const j = trusted.journalEntries[0];
    assert.deepEqual([j.totalDebit,j.totalCredit],[160,160]);
    assert.equal(j.lines.find(l => l.accountId==='acc-cogs').debit,60);
    assert.equal(j.lines.find(l => l.accountId==='acc-inventory').credit,60);
    console.log('PASS',role,'unit cost 60, debit/credit 160, margin 40');
  }
  for (const role of ['reader','empty']) {
    await actor(role);
    const limited = await read();
    assert.equal(limited.journalEntries.length,0);
    assert.equal(limited.salesInvoices[0]?.items[0].unitCost,undefined);
    if (role==='empty') assert.equal(limited.salesInvoices.length,0);
    await assert.rejects(write(limited,3), /Forbidden|permission/i);
    console.log('PASS',role,'limited read, write refused');
  }
  await actor('owner');
  const changed = await read();
  changed.items[0].averageCost = 85;
  assert.equal((await write(changed,3)).status,'ok');
  await actor('cashier');
  const refund = await read();
  refund.items[0].stockQuantity++;
  refund.returns = [{id:'ret',originalInvoiceId:'s',items:[{itemId:'i',quantity:1}]}];
  refund.journalEntries = [{ id:'jr',sourceType:'return',sourceId:'ret',lines:[
    { accountId:'acc-sales-returns',debit:100,credit:0 },{accountId:'cash',debit:0,credit:100},
  ] }];
  assert.equal((await write(refund,4)).status,'ok');
  assert.equal((await read()).returns[0].items[0].unitCost,undefined);
  await actor('owner');
  const settled = await read();
  assert.equal(settled.returns[0].items[0].unitCost,60);
  assert.equal(settled.journalEntries.find(j=>j.id==='jr').lines.find(l=>l.accountId==='acc-cogs').credit,60);
  assert.equal(settled.items[0].averageCost,82.50, '9 units at 85 plus a return at 60');
  console.log('PASS return at original cost 60 after a price change to 85');
  await actor('cashier');
  const visible = await read();
  assert.equal((await sql("select has_function_privilege('authenticated','private.settle_pos_costs(jsonb,jsonb)','execute') as v")),false);
  assert.equal(visible.journalEntries.length,0);
  console.log('PASS cashier masked, fault rolled back, CAS retry, protected snapshot and journal');
  await db.exec(`
    reset role;
    insert into team_members(user_id,role,status) values(md5('manager')::uuid,'manager','active');
    insert into permissions select id,'inventory',true,true,true,false from team_members where role='manager';
    set role authenticated;
  `);
  await actor('owner');
  const store = await read();
  store.warehouses = [{id:'wh-main',isActive:true}, {id:'branch',isActive:true,branchId:'B'}];
  const uid = role => sql("select md5($1)::uuid as v",[role]);
  store.warehouseMemberships = [
    {warehouseId:'branch',userId:await uid('manager'),isActive:true},
    {warehouseId:'wh-main',userId:await uid('cashier'),isActive:true}
  ];
  store.branchMemberships = [{branchId:'B',userId:await uid('manager'),isActive:true}];
  store.items[0].stockByWarehouse = [{warehouseId:'wh-main',quantity:6},{warehouseId:'branch',quantity:4}];
  store.stockCounts = [];
  assert.equal((await write(store,5)).status,'ok');
  await actor('manager');
  const count = await read();
  count.stockCounts.push({id:'C1',warehouseId:'branch',branchId:'B',status:'draft',lines:[{itemId:'i',expectedQuantity:4,countedQuantity:3}]});
  assert.equal((await write(count,6)).status,'ok');
  assert.deepEqual((await read()).stockCounts,count.stockCounts,'Stock count missing after successful RPC');
  const posted = await read();
  posted.stockCounts[0].status='posted';
  posted.items[0].stockByWarehouse[1].quantity--;
  posted.items[0].stockQuantity--;
  await assert.rejects(write(posted,7), /Missing stock count journal/);
  posted.journalEntries = [{id:'j-count',sourceType:'adjustment',sourceId:'stock-count:C1',lines:[
    {accountId:'acc-inventory-adjustment',debit:82.5,credit:0},{accountId:'acc-inventory',debit:0,credit:82.5}
  ]}];
  const invalid = structuredClone(posted);
  invalid.journalEntries[0].lines[1].credit = 85;
  await assert.rejects(write(invalid,7), /Invalid stock count journal/);
  assert.equal((await write(posted,7)).status,'ok');
  await actor('owner');
  const checked = await read();
  assert.equal(checked.stockCounts[0].status,'posted');
  assert.equal(checked.journalEntries.filter(j=>j.id==='j-count').length,1);
  assert.equal(checked.items[0].stockQuantity,9);
  await actor('cashier');
  const restricted = await read();
  const forbidden = structuredClone(restricted);
  forbidden.items[0].stockByWarehouse[1].quantity--;
  forbidden.items[0].stockQuantity--;
  await assert.rejects(write(forbidden,8), /warehouse access/i);
  await assert.rejects(write({...restricted,warehouseMemberships:[]},8), /membership/i);
  await actor('manager');
  const manager = await read();
  const wrongBranch = structuredClone(manager);
  wrongBranch.stockCounts.push({id:'C2',warehouseId:'branch',branchId:'wrong',status:'draft'});
  await assert.rejects(write(wrongBranch,8), /warehouse access/i);
  manager.warehouses.push({id:'new',isActive:true});
  assert.equal((await write(manager,8)).status,'ok');
  assert.equal((await read()).warehouses.length,3);
  assert.equal((await write(manager,8)).status,'conflict');
  await actor('owner');
  assert.deepEqual((await read()).warehouseMemberships,store.warehouseMemberships);
  const legacy = await read();
  delete legacy.warehouseMemberships;
  await assert.rejects(write(legacy,9), /Incompatible snapshot/);
  await assert.rejects(write(legacy,null), /Expected version required/);
  assert.deepEqual((await read()).warehouseMemberships,store.warehouseMemberships);
  console.log('PASS scoped counts, journal, warehouse creation, branch isolation, memberships and version lock');
} catch (err) {
  console.error(err.message,err.where,err.stack?.slice(0,500));
  process.exitCode=1;
} finally {
  await db.close();
}
