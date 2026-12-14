import assert from 'node:assert/strict';
import { access, mkdir } from 'node:fs/promises';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';

// Two isolated IndexedDB profiles share only this synthetic optimistic-lock server.
process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.VITE_SUPABASE_ANON_KEY = 'isolated-test';
const fixtures = {
  'context/AuthContext.tsx': `
    export const AuthProvider = ({children}) => children;
    const can=(module,action)=> window.actor.role==='owner' || module==='dashboard' || (module==='sales' && ['view','create'].includes(action) && !window.revoked); export const useAuth = () => ({ user:window.actor, isOwner:window.actor.role==='owner', can });
  `,
  'context/LicenseContext.tsx': 'export const LicenseProvider = ({children}) => children; export const useLicense = () => ({});',
  'context/UpdateContext.tsx': 'export const UpdateProvider = ({children}) => children; export const useUpdates = () => ({status:"idle", recoveryState:{status:"idle"}});',
  'services/supabase.ts': `
    export const supabase = {
      channel:()=>({ on(){return this}, subscribe(){return this}, send(){}, }), removeChannel(){},
      rpc: async (name,args) => {
        if (!navigator.onLine || window.failPull && name==='get_scoped_team_data' || window.failVersion && name==='get_team_data_version') throw Error('Simulated outage');
        if (name==='get_team_data_version' && window.hold) await new Promise(done=>window.release=done);
        if (name==='save_scoped_team_data' && window.holdUpload) await new Promise(done=>window.upload=done);
        if(name==='save_scoped_team_data'){
          window.postAttempts=(window.postAttempts??0)+1;
          if(window.failOnce){window.failOnce=false; throw Error('Temporary outage');}
        }
        const result=await window.rpc(name,args);
        if(name==='get_scoped_team_data' && window.redact && result.data.state_json){
          result.data.state_json.journalEntries=[];
          result.data.state_json.auditLogs=[];
          if(window.dropPrice)result.data.state_json.items[0].salePrice=999;
        }
        if(name==='save_scoped_team_data' && window.dropResponse) throw Error('Response lost');
        return result;
      }
    };
    export const authSupabase = supabase;
  `,
};
const server = await createServer({
  plugins: [{
    name: 'phase01-isolated', enforce: 'pre',
    transform(code, id) {
      for (const [path, source] of Object.entries(fixtures)) {
        if (id.endsWith('/src/' + path)) return { code: source, map: null };
      }
      if (id.endsWith('/services/auth.ts')) return {
        code: code.replace(/export async function getCurrentUser\([\s\S]*?\n\}/, 'export async function getCurrentUser(){return window.actor}')
          .replace(/export async function verifyManagerOverride\([\s\S]*?\n\}/, 'export async function verifyManagerOverride(){return {ok:true,approverName:"Manager fixture"}}'), map:null,
      };
    },
  }],
  server: { host: '127.0.0.1', port: 0, open: false }, logLevel: 'error',
});
let browser, base, remote, version, seed;
const captures = process.env.PHASE01_CAPTURE;
const errors = [];
const clients = [];
const click = async (page, text, selector = 'main button') => {
  const el = await page.waitForFunction((selector,text) => [...document.querySelectorAll(selector)].find(b=>!b.disabled && b.innerText.includes(text)), {}, selector,text);
  await el.asElement().click();
};
const input = (page,selector,value) => page.$eval(selector,(el,value) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el, String(value));
  el.dispatchEvent(new Event('input',{bubbles:true}));
},value);
const read = page => page.evaluate(async () => (await import('/src/db/idb.ts')).idbGet('state:team-alpha',true));
const pending = page => page.evaluate(async () => (await import('/src/db/idb.ts')).idbGet('hasPendingSync:team-alpha',true));
const receipt = async page => {
  await page.waitForSelector('main [role=dialog]');
  const state = await read(page);
  const sale = state.salesInvoices.at(-1);
  assert.ok(await page.$eval('main [role=dialog]', (el,num)=>el.innerText.includes(num),sale.invoiceNumber));
  assert.equal(await page.$$eval('main [role=dialog]',list=>list.length),1);
  assert.equal(await page.$eval('main [role=dialog]',el=>el.dataset.saleId),sale.id);
  return state;
};
async function capture(page,name) {
  if (!captures) return;
  // Let the toast enter the viewport before capturing the evidence.
  await new Promise(resolve=>setTimeout(resolve,450));
  await page.screenshot({path:captures+'/'+name+'.png'});
}
async function device(name,lang='en',role='owner') {
  const ctx = await browser.createBrowserContext();
  clients.push(ctx);
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror',err=>{errors.push(err.message); console.error(err.message);});
  await page.setViewport({width:1280,height:800});
  await page.setRequestInterception(true);
  page.on('request',r=>r.url().startsWith(base+'/') || r.url().startsWith('data:') ? void r.continue() : void r.abort());
  await page.exposeFunction('rpc', (method, args) => {
    if (method==='get_team_data_version') return {data:version};
    if (method==='get_scoped_team_data') return {data:{version,state_json:remote}};
    if (method==='save_scoped_team_data') {
      if (args.p_expected_version!==version) return {data:{status:'conflict',current_version:version}};
      remote=args.p_state;
      return {data:{status:'ok',version:++version}};
    }
    throw Error(method);
  });
  await page.evaluateOnNewDocument((name,lang,role)=>{
    window.actor={id:'user-'+role,role,name,teamId:'team-alpha',isActive:true};
    localStorage.setItem('i18nextLng',lang);
    localStorage.setItem('theme',lang==='ar'?'dark':'light');
    Object.defineProperty(navigator,'onLine',{get:()=>!window.offline});
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(value,key) {
      const result=put.call(this,value,key);
      if (String(key).startsWith('syncRecovery:') && window.abortArchive) this.transaction.abort();
      if (key==='state:team-alpha' && window.abortWrite && value.salesInvoices.length) {
        window.failedSnapshot=structuredClone(value);
        this.transaction.abort();
      }
      return result;
    };
  },name,lang,role);
  if (!seed) {
    await page.goto(base+'/e2e/recovery-harness.html');
    seed=await page.evaluate(async()=>{
      const harness=await import('/src/test-utils/phase00BaselineHarness.ts');
      const data=harness.createPhase00CompanyState({companyId:'company-a'});
      data.company.vatRate=0;
      data.items[0].stockQuantity=2;
      data.items[0].stockByWarehouse=[{warehouseId:'wh-main',quantity:2}];
      return data;
    });
    remote=structuredClone(seed);
  }
  await page.goto(base);
  await click(page,lang==='en'?'New Sale':'بيع جديد','aside button');
  await page.waitForSelector('#pos-search-input');
  return page;
}
const add=async (page,count=1,lang='en')=>{
  for (let i=0;i<count;i++) await click(page,lang==='en'?'Standard Item':'صنف عادي تجريبي');
  await page.waitForFunction(()=>Number(document.querySelector('#pos-amount-paid-input')?.value)>0);
};
const post=page=>click(page,'Post & Checkout');
const f9=page=>page.keyboard.press('F9');
const checkSingle=(state,qty=1,total=100*qty,tenders=1)=>{
  assert.equal(state.salesInvoices.length,1);
  const [sale]=state.salesInvoices;
  assert.equal(sale.total,total);
  assert.equal(sale.warehouseId,'wh-main');
  assert.equal(sale.branchId,'branch-main');
  assert.equal(sale.paid,total);
  assert.equal(sale.remaining,0);
  assert.equal(sale.items[0].quantity,qty);
  assert.equal(sale.items[0].unitCost,60);
  assert.equal(state.items[0].stockQuantity,2-qty);
  assert.equal(state.items[0].stockByWarehouse[0].quantity,2-qty);
  assert.equal(state.transactions.length,tenders);
  assert.deepEqual(state.transactions.map(t=>t.tenderId),sale.tenders.map(t=>t.id));
  assert.equal(state.transactions.reduce((sum,t)=>sum+t.amount,0),total);
  assert.equal(state.journalEntries.length,1);
  assert.equal(state.journalEntries[0].sourceId,sale.id);
  for(const side of ['debit','credit']) assert.equal(state.journalEntries[0].lines.reduce((sum,l)=>sum+l[side],0),total+60*qty);
  assert.equal(state.customers[0].balance,2300);
  assert.equal(state.customers[0].loyalty.points,50);
};
const noReceipt=async page=>assert.equal(await page.$('main [role=dialog]'),null);
const cartSize=page=>page.$$eval('[aria-label^="Remove from cart"]',els=>els.length);
async function duplicate(mode) {
  const a=await device('A');
  await add(a,2);
  await a.evaluate(mode=>{
    const paid = document.querySelector('#pos-amount-paid-input').value;
    if (Number(paid) !== 200) throw Error('Automatic payment is stale at checkout: ' + paid);
    window.hold=true;
    const button=[...document.querySelectorAll('main button')].find(el=>el.innerText.includes('Post & Checkout'));
    const key=()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'F9'}));
    if(mode==='click') { button.click(); button.click(); }
    if(mode==='key') { key(); key(); }
    if(mode==='mixed') { key(); button.click(); }
  },mode);
  await a.waitForFunction(()=>!!window.release);
  assert.equal(await a.$eval('#pos-search-input',el=>!!el.closest('[inert]')),true);
  await a.keyboard.press('F8');
  await noReceipt(a);
  assert.deepEqual(await read(a),remote);
  await a.evaluate(()=>window.release());
  checkSingle(await receipt(a),2);
  await a.waitForFunction(()=>document.querySelector('main [role=status]')?.innerText.includes('synced'));
  assert.equal(version,2);
  checkSingle(remote,2);
}

const cases={
  doubleClick:()=>duplicate('click'),
  doubleF9:()=>duplicate('key'),
  mixed:()=>duplicate('mixed'),
  async missing(){
    const a=await device('A');
    await add(a); await click(a,'Weighted Item');
    remote.items.pop(); version++;
    await post(a);
    await a.waitForFunction(()=>document.body.innerText.includes('Insufficient stock for Weighted Item'));
    assert.equal(await cartSize(a),2);
    await noReceipt(a);
    assert.deepEqual(await read(a),remote);
  },
  async eight(){
    const a=await device('A');
    remote.items[0].stockQuantity=8;
    remote.items[0].stockByWarehouse[0].quantity=8;
    version++;
    await a.evaluate(async()=> (await import('/src/db/fileStore.ts')).pullLatestFromCloud('team-alpha'));
    await add(a,8);
    remote=structuredClone(seed); version++;
    await post(a);
    await a.waitForFunction(()=>document.body.innerText.includes('requested 8, available 2'));
    assert.deepEqual(await read(a),remote);
    assert.equal(await a.$eval('main input.w-14',el=>el.value),'8');
    await noReceipt(a);
  },
  async negative(){
    const a=await device('A');
    await add(a,2);
    remote.sectorProfile.allowNegativeStock=true;
    remote.items[0].stockQuantity=1;
    remote.items[0].stockByWarehouse[0].quantity=1;
    version++;
    await post(a);
    const state=await receipt(a);
    assert.equal(state.items[0].stockQuantity,-1);
    assert.equal(state.items[0].stockByWarehouse[0].quantity,-1);
    assert.equal(state.salesInvoices[0].items[0].quantity,2);
  },
  async before(){
    const a=await device('A'), b=await device('B');
    await add(a,2); await add(b,2);
    await post(b); checkSingle(await receipt(b),2);
    await b.waitForFunction(()=>document.querySelector('main [role=status]')?.innerText.includes('synced'));
    await a.evaluate(async()=> (await import('/src/db/fileStore.ts')).pullLatestFromCloud('team-alpha'));
    await post(a);
    await a.waitForFunction(()=>document.body.innerText.includes('requested 2, available 0'));
    assert.deepEqual(await read(a),remote);
    assert.equal(await cartSize(a),1);
    await noReceipt(a);
  },
  async afterLocal(){
    const a=await device('A'), b=await device('B');
    await add(a,2); await add(b,2);
    await a.evaluate(()=>window.holdUpload=true);
    await post(a);
    const first=await receipt(a);
    checkSingle(first,2);
    await a.waitForFunction(()=>!!window.upload);
    assert.equal(await pending(a),true);
    await post(b); checkSingle(await receipt(b),2);
    await b.waitForFunction(()=>document.querySelector('main [role=status]')?.innerText.includes('synced'));
    await a.evaluate(()=>window.upload());
    await a.waitForFunction(()=>document.querySelector('main [role=status]')?.innerText.includes('conflict'));
    assert.deepEqual(await read(a),first);
    assert.equal(await pending(a),true);
    assert.notEqual(first.salesInvoices[0].id,remote.salesInvoices[0].id);
    await capture(a,'conflict');
  },
  async offline(){
    const a=await device('A','ar'), b=await device('B');
    await add(a,2,'ar'); await add(b,2);
    for (const page of [a,b]) await page.evaluate(()=>{window.offline=true; window.dispatchEvent(new Event('offline'));});
    await f9(a); await f9(b);
    const first=await receipt(a), second=await receipt(b);
    checkSingle(first,2); checkSingle(second,2);
    assert.notEqual(first.salesInvoices[0].id,second.salesInvoices[0].id);
    assert.equal(version,1);
    assert.equal(await pending(a),true); assert.equal(await pending(b),true);
    await a.waitForFunction(()=>document.querySelector('main [role=status]')?.innerText.includes('انتظار'));
    await capture(a,'offline-ar');
    const connect=page=>page.evaluate(()=>{window.offline=false;window.dispatchEvent(new Event('online'));});
    await connect(b);
    await b.waitForFunction(async()=>!(await (await import('/src/db/idb.ts')).idbGet('hasPendingSync:team-alpha')));
    await connect(a);
    await a.waitForFunction(async()=> (await import('/src/db/fileStore.ts')).hasSyncConflict());
    assert.equal(await pending(a),true);
    assert.deepEqual(await read(a),first);
    assert.deepEqual(remote,second);
    assert.equal(version,2);
    await a.waitForFunction(()=>document.querySelector('main [role=status]')?.innerText.includes('تعارض'));
    await b.waitForFunction(()=>document.querySelector('main [role=status]')?.innerText.includes('synced'));
    await capture(a,'reconnected-ar');
    await click(a,'إغلاق','main [role=dialog] button');
    await click(a,'صنف بالوزن تجريبي');
    await f9(a);
    await a.waitForFunction(()=>document.body.innerText.includes('يوجد تعارض مزامنة'));
    await noReceipt(a);
    assert.deepEqual(await read(a),first);
  },
  async review(){
    const a=await device('A','ar'), b=await device('B');
    await add(a,2,'ar'); await add(b,2);
    for(const page of [a,b]) await page.evaluate(()=>{window.offline=true;window.dispatchEvent(new Event('offline'));});
    await f9(a); await f9(b);
    const first=await receipt(a), second=await receipt(b);
    for(const page of [b,a]){
      await page.evaluate(()=>{window.offline=false;window.dispatchEvent(new Event('online'));});
      if(page===b) await b.waitForFunction(async()=>!(await (await import('/src/db/idb.ts')).idbGet('hasPendingSync:team-alpha')));
    }
    await a.waitForFunction(async()=> (await import('/src/db/fileStore.ts')).hasSyncConflict());
    await a.reload();
    await a.waitForSelector('button[aria-label="الإشعارات"]');
    await a.click('button[aria-label="الإشعارات"]');
    await a.waitForSelector('[data-sync-alert]');
    assert.equal(await a.$$eval('[data-sync-alert]',rows=>rows.length),1);
    await a.click('[data-sync-alert]');
    await a.waitForFunction(()=>document.querySelector('[role=dialog]')?.innerText.includes('الرصيد لا يكفي'));
    await capture(a,'stock-review-ar');
    assert.equal(await a.$('[data-sync-choice]'),null);
    assert.deepEqual(await read(a),first);
    assert.deepEqual(remote,second);
    // A separate authorized receipt replenishes the shared stock.
    remote.items[0].stockQuantity=2;
    remote.items[0].stockByWarehouse[0].quantity=2;
    version++;
    await click(a,'إعادة الفحص','[role=dialog] button');
    await a.waitForSelector('[data-sync-choice=merge_local_sales]');
    await input(a,'[role=dialog] input','تم استلام قطعتين ومراجعة الفاتورتين');
    await capture(a,'merge-preview-ar');
    await a.evaluate(()=>{window.abortArchive=true;});
    await a.click('[data-sync-choice=merge_local_sales]');
    await a.waitForFunction(()=>document.body.innerText.includes('لم يتم تأكيد'));
    assert.equal(version,3);
    assert.equal(await pending(a),true);
    assert.deepEqual(await read(a),first);
    await a.evaluate(()=>{window.abortArchive=false;});
    await a.waitForSelector('[data-sync-choice=merge_local_sales]');
    await input(a,'[role=dialog] input','تم استلام قطعتين ومراجعة الفاتورتين');
    await a.click('[data-sync-choice=merge_local_sales]');
    await a.waitForFunction(async()=>!(await (await import('/src/db/idb.ts')).idbGet('hasPendingSync:team-alpha')));
    assert.equal(version,4);
    assert.deepEqual(await read(a),remote);
    assert.equal(remote.items[0].stockQuantity,0);
    assert.equal(remote.treasuryAccounts[0].balance,1400);
    assert.equal(remote.journalEntries.length,2);
    assert.equal(remote.transactions.length,2);
    assert.deepEqual(remote.salesInvoices.map(s=>s.id),[second.salesInvoices[0].id,first.salesInvoices[0].id]);
    assert.equal(new Set(remote.salesInvoices.map(s=>s.invoiceNumber)).size,2);
    assert.deepEqual(remote.transactions.map(t=>t.referenceNumber),remote.salesInvoices.map(s=>s.invoiceNumber));
    await a.reload();
    await a.waitForSelector('aside');
    const {record,decisions}=await a.evaluate(async()=> (await import('/src/db/fileStore.ts')).readSyncRecovery());
    assert.deepEqual(record.local,first);
    assert.equal(record.cloud.salesInvoices[0].id,second.salesInvoices[0].id);
    assert.equal(record.outbox.operations[0].documentId,first.salesInvoices[0].id);
    assert.equal(decisions.at(-1).appliedVersion,4);
    assert.equal(decisions.at(-1).actor,'user-owner');
    assert.equal(decisions.at(-1).corrections.length,1);
    assert.equal(await pending(a),false);
    assert.equal(await a.evaluate(async()=> (await import('/src/db/fileStore.ts')).hasSyncConflict()),false);
  },
  async mixedChanges(){
    const a=await device('A');
    await add(a);
    await a.evaluate(()=>{window.offline=true;window.dispatchEvent(new Event('offline'));});
    await f9(a);
    await receipt(a);
    await click(a,'Close','main [role=dialog] button');
    await a.evaluate(async()=>{
      const store=await import('/src/db/fileStore.ts');
      const state=structuredClone(store.getFileCache());
      state.transactions.push({...state.transactions[0],id:'receipt-2',category:'Receipt',amount:25,referenceNumber:'REC-2',tenderId:undefined});
      state.treasuryAccounts[0].balance+=25;
      state.items[0].salePrice=112;
      state.invoiceDesign.footerTextEn='Local design';
      await store.saveToFile(state,'team-alpha');
    });
    const local=await read(a);
    remote.company.name='Updated remotely';version++;
    await a.evaluate(()=>{window.offline=false;window.dispatchEvent(new Event('online'));});
    await a.waitForFunction(async()=> (await import('/src/db/fileStore.ts')).hasSyncConflict());
    await a.click('button[aria-label="Notifications"]');
    await a.waitForSelector('[data-sync-alert]');
    await a.click('[data-sync-alert]');
    await a.waitForFunction(()=>document.querySelector('[role=dialog]')?.innerText.includes('Additional changes'));
    assert.equal(await a.$('[data-sync-choice=merge_local_sales]'),null);
    assert.equal(await a.$('[data-sync-choice=accept_cloud]'),null);
    await a.click('[role=dialog] summary');
    await capture(a,'mixed-en');
    const result=await a.evaluate(async()=>{
      const store=await import('/src/db/fileStore.ts');
      const summary=await store.inspectTenantSyncConflict();
      const attempt=await store.resolveTenantSyncConflict('merge_local_sales',summary,'Test partial merge');
      return {attempt,summary,archive:await store.readSyncRecovery()};
    });
    assert.equal(result.attempt.ok,false);
    for(const section of ['items','transactions','invoiceDesign','salesInvoices','company']){
      assert.ok(result.summary.differences.some(row=>row.section===section));
    }
    assert.deepEqual(result.archive.record.local,local);
    assert.deepEqual(result.archive.record.cloud,remote);
    assert.equal(await pending(a),true);
    assert.deepEqual(await read(a),local);
    assert.equal(version,2);
  },
  async retryTransport(){
    const a=await device('A');
    await add(a);
    await a.evaluate(()=>{window.failOnce=true;});
    await post(a);
    const saved=await receipt(a);
    await a.waitForFunction(async()=>!(await (await import('/src/db/idb.ts')).idbGet('hasPendingSync:team-alpha')));
    assert.equal(await a.evaluate(()=>window.postAttempts),2);
    assert.equal(version,2);
    assert.deepEqual(saved,remote);
  },
  async scoped(){
    const a=await device('Cashier','en','cashier');
    await a.evaluate(()=>{window.redact=true;});
    await add(a); await f9(a);
    const first=await receipt(a);
    await a.waitForFunction(async()=>!(await (await import('/src/db/idb.ts')).idbGet('hasPendingSync:team-alpha')));
    const proof=await a.evaluate(async()=> (await import('/src/db/idb.ts')).idbGet('syncUnverified:team-alpha'));
    assert.deepEqual(proof[first.journalEntries[0].id],first.journalEntries[0]);
    await click(a,'Close','main [role=dialog] button');
    await add(a);
    await a.evaluate(()=>{window.dropPrice=true;});
    await f9(a); await receipt(a);
    await a.waitForFunction(async()=> (await import('/src/db/fileStore.ts')).hasSyncConflict());
    assert.equal(await pending(a),true);
    assert.equal(await a.evaluate(async()=> (await import('/src/db/fileStore.ts')).inspectTenantSyncConflict()),null);
    assert.equal(await a.evaluate(async()=> (await import('/src/db/fileStore.ts')).canHandOffConflict('team-alpha')),true);
  },
  async lostResolution(){
    const a=await device('A');
    await add(a);
    await a.evaluate(()=>{window.offline=true;window.dispatchEvent(new Event('offline'));});
    await f9(a);
    const original=await receipt(a);
    remote.company.name='Updated remotely';version++;
    await a.evaluate(()=>{window.dropResponse=true;window.offline=false;window.dispatchEvent(new Event('online'));});
    await a.waitForFunction(async()=> (await import('/src/db/fileStore.ts')).hasSyncConflict());
    const result=await a.evaluate(async()=>{
      const store=await import('/src/db/fileStore.ts');
      const summary=await store.inspectTenantSyncConflict();
      return store.resolveTenantSyncConflict('merge_local_sales',summary,'Reviewed cloud change');
    });
    assert.equal(result.ok,false);
    assert.equal(await pending(a),true);
    assert.deepEqual(await read(a),original);
    assert.equal(version,3);
    await a.reload();
    await a.waitForSelector('aside');
    assert.equal(await pending(a),false);
    assert.deepEqual(await read(a),remote);
    checkSingle(remote);
    const recovered=await a.evaluate(async()=> (await import('/src/db/fileStore.ts')).readSyncRecovery());
    assert.equal(recovered.decisions.at(-1).appliedVersion,3);
    assert.equal(remote.company.name,'Updated remotely');
    assert.equal(version,3);
    const restored=await a.evaluate(async()=>{
      const {record}=await (await import('/src/db/fileStore.ts')).readSyncRecovery();
      const backup=await import('/src/db/backup.ts');
      return Promise.all([record.local,record.cloud].map(async copy=>backup.restoreSignedBackup(await backup.createSignedBackup(copy))));
    });
    assert.deepEqual(restored[0].state,original);
    assert.deepEqual(restored[1].state,recovered.record.cloud);
  },
  async lostResponse(){
    const a=await device('A');
    await add(a);
    await a.evaluate(()=>{window.dropResponse=true;});
    await post(a);
    const local=await receipt(a);
    await a.waitForFunction(async()=> (await import('/src/db/fileStore.ts')).getSyncStatus()==='error');
    assert.deepEqual(remote,local);
    assert.equal(await pending(a),true);
    await a.reload();
    await a.waitForSelector('aside');
    assert.equal(version,2);
    assert.deepEqual(await read(a),local);
    assert.equal(await pending(a),false);
    checkSingle(remote);
  },
  async newCustomer(){
    const a=await device('A');
    await add(a);
    await a.select('main select:has(option[value="cust-credit-a"])','cust-credit-a');
    await click(a,'Card');
    await post(a);
    const first=await receipt(a);
    assert.equal(first.salesInvoices[0].customerId,'cust-credit-a');
    assert.equal(first.salesInvoices[0].tenders[0].method,'card');
    await click(a,'Close','main [role=dialog] button');
    await add(a); await post(a);
    const state=await receipt(a);
    assert.equal(state.salesInvoices.length,2);
    assert.equal(state.salesInvoices[1].customerId,null);
    assert.equal(state.salesInvoices[1].tenders[0].method,'cash');
    assert.deepEqual(state.treasuryAccounts.map(t=>t.balance),[1100,5100,500]);
    assert.deepEqual(state.customers,first.customers);
  },
  async draft(){
    const a=await device('A');
    await add(a); await click(a,'Save as Draft');
    await a.waitForFunction(()=>document.body.innerText.includes('Draft saved'));
    await noReceipt(a);
    const saved=await read(a);
    assert.equal(saved.salesInvoices.length,1);
    assert.equal(saved.salesInvoices[0].lifecycleStatus,'draft');
    for(const field of ['transactions','treasuryAccounts','journalEntries','customers','items']) {
      assert.deepEqual(saved[field],(await a.evaluate(async data=>(await import('/src/db/index.ts')).migrate(data),seed))[field]);
    }
  },
  async update(){
    const a=await device('A');
    await add(a);
    await input(a,'[aria-label="cash split amount"]',60);
    await input(a,'[aria-label="card split amount"]',50);
    await a.$eval('input[placeholder="0"].w-20',el=>el.previousElementSibling.id='chargeDesc');
    await input(a,'#chargeDesc','Delivery');
    await input(a,'input[placeholder="0"].w-20',10);
    const outcome=await a.evaluate(async()=> (await import('/src/services/preUpdateGuard.ts')).defaultSaveWorkDrafts());
    assert.equal(outcome.ok,true);
    assert.equal(outcome.savedDraftIds.length,1);
    await a.reload(); await click(a,'New Sale','aside button');
    await a.waitForSelector('[aria-label^="Remove from cart"]');
    await f9(a);
    const state=await receipt(a);
    checkSingle(state,1,110,2);
    assert.deepEqual(state.salesInvoices[0].tenders.map(t=>t.amount),[60,50]);
    assert.equal(state.salesInvoices[0].extraCharges[0]?.description,'Delivery');
  },
  async restoredUnavailable(){
    const a=await device('A');
    await add(a); await click(a,'Weighted Item');
    await a.keyboard.press('F8');
    await a.waitForFunction(()=>document.body.innerText.includes('Resume'));
    remote.items.pop(); version++;
    await a.evaluate(async()=> (await import('/src/db/fileStore.ts')).pullLatestFromCloud('team-alpha'));
    await click(a,'Resume');
    await a.waitForFunction(()=>document.body.innerText.includes('Saved cart retained'));
    assert.equal(await cartSize(a),0);
    const saved=await a.evaluate(async()=> (await import('/src/components/pos/posSession.ts')).readSuspendedSales(localStorage,{teamId:window.actor.teamId,userId:window.actor.id}));
    assert.equal(saved[0].lines.length,2);
    assert.deepEqual(await read(a),remote);
  },
  async approvedDiscount(){
    const a=await device('A','en','cashier');
    remote.company.vatRate=0.14;
    version++;
    await a.evaluate(async()=> (await import('/src/db/fileStore.ts')).pullLatestFromCloud('team-alpha'));
    const approve=async()=>{
      await click(a,'Manager Override');
      await input(a,'main [role=dialog] input[type=email]','fixture@example.invalid');
      await input(a,'main [role=dialog] input[type=password]','synthetic');
      await click(a,'Confirm','main [role=dialog] button');
      await a.waitForSelector('main [role=dialog]',{hidden:true});
    };
    await add(a);
    await approve();
    await input(a,'input[title="Discount"]',20);
    await a.$eval('input[placeholder="0"].w-20',el=>el.previousElementSibling.id='chargeDesc');
    await input(a,'#chargeDesc','Delivery');
    await input(a,'input[placeholder="0"].w-20',10);
    await a.keyboard.press('F8');
    await click(a,'Resume');
    await f9(a);
    assert.equal(await cartSize(a), 1, 'Resumed cart must survive the refused checkout');
    await a.waitForFunction(()=>document.body.innerText.includes('Discount exceeds cashier limit'));
    await noReceipt(a);
    assert.deepEqual(await read(a),remote);
    await approve();
    await f9(a);
    const saved=await receipt(a);
    checkSingle(saved,1,101.2);
    assert.equal(saved.salesInvoices[0].taxAmount,11.2);
    assert.equal(saved.salesInvoices[0].managerApprovedBy,'Manager fixture');
    assert.equal(saved.salesInvoices[0].discount,20);
    assert.equal(saved.salesInvoices[0].extraCharges[0].amount,10);
    await capture(a,'approved-discount');
  },
  async revoked(){
    const a=await device('A','en','cashier');
    await add(a);
    await a.evaluate(()=>window.hold=true);
    await post(a);
    await a.waitForFunction(()=>!!window.release);
    await a.evaluate(()=>{window.revoked=true; window.release();});
    await a.waitForFunction(()=>document.body.innerText.includes('permissions changed'));
    assert.deepEqual(await read(a),remote);
    await noReceipt(a);
    assert.equal(await cartSize(a),1);
  },
  async sessionDuringCheck(){
    const a=await device('A');
    await add(a);
    await a.evaluate(()=>window.hold=true);
    await f9(a);
    await a.waitForFunction(()=>!!window.release);
    await a.evaluate(async()=>{(await import('/src/db/fileStore.ts')).resetFileStoreSession();window.release();});
    await a.waitForFunction(()=>!document.querySelector('main [aria-busy=true]'));
    assert.equal(await cartSize(a),1);
    assert.deepEqual(await read(a),remote);
    await noReceipt(a);
  },
  async unknown(){
    const a=await device('A');
    await add(a);
    await a.evaluate(()=>{window.failVersion=true;window.holdUpload=true;});
    await post(a);
    checkSingle(await receipt(a));
    await a.waitForFunction(()=>!!window.upload);
    assert.equal(await pending(a),true);
    assert.equal(await a.$eval('main [role=status]',el=>el.innerText.includes('Pending sync')),true);
    await a.evaluate(()=>window.upload());
    await a.waitForFunction(()=>document.querySelector('main [role=status]')?.innerText.includes('synced'));
  },
  async addedFee(){
    const a=await device('A');
    await add(a);
    await a.$eval('input[placeholder="0"].w-20',el=>el.previousElementSibling.id='chargeDesc');
    await input(a,'#chargeDesc','Delivery');
    await input(a,'input[placeholder="0"].w-20',10);
    await click(a,'Add New');
    await post(a);
    const state=await receipt(a);
    assert.deepEqual(state.salesInvoices[0].extraCharges.map(c=>[c.description,c.amount]),[['Delivery',10]]);
    checkSingle(state,1,110);
  },
  async suspendedFee(){
    const a=await device('A');
    await add(a);
    await a.$eval('input[placeholder="0"].w-20',el=>el.previousElementSibling.id='chargeDesc');
    await input(a,'#chargeDesc','Delivery');
    await input(a,'input[placeholder="0"].w-20',10);
    await a.keyboard.press('F8');
    await click(a,'Resume');
    await post(a);
    const state=await receipt(a);
    assert.deepEqual(state.salesInvoices[0].extraCharges.map(c=>[c.description,c.amount]),[['Delivery',10]]);
    checkSingle(state,1,110);
  },
  async latest(){
    const a=await device('A'), b=await device('B');
    await add(a,2); await add(b,2);
    await a.evaluate(()=>window.hold=true);
    await f9(a);
    await a.waitForFunction(()=>!!window.release);
    await post(b); checkSingle(await receipt(b),2);
    await b.waitForFunction(async()=>!(await (await import('/src/db/idb.ts')).idbGet('hasPendingSync:team-alpha')));
    await a.evaluate(()=>window.release());
    await a.waitForFunction(async()=> (await import('/src/db/fileStore.ts')).getKnownRemoteVersion()===2);
    await a.waitForFunction(()=>document.body.innerText.includes('requested 2, available 0'));
    assert.deepEqual(await read(a),remote);
    assert.equal(await cartSize(a),1);
    await noReceipt(a);
    await capture(a,'stock-rejection');
  },
  async stale(){
    const a=await device('A');
    await add(a,2);
    version++; remote.items[0].stockQuantity=0;
    await a.evaluate(()=>window.failPull=true);
    await f9(a);
    await a.waitForFunction(()=>document.body.innerText.includes('newer') || !!document.querySelector('main [role=dialog]'));
    assert.equal((await read(a)).salesInvoices.length,0,'A known newer version must block checkout if the pull failed');
    assert.equal(await cartSize(a),1);
    await noReceipt(a);
    await a.evaluate(()=>{window.failPull=false;window.offline=true;});
    await f9(a);
    await a.waitForFunction(()=>document.body.innerText.includes('newer'));
    assert.equal(await cartSize(a),1);
    await noReceipt(a);
  },
  async split(){
    const a=await device('A');
    await add(a);
    await input(a,'[aria-label="cash split amount"]',60);
    await input(a,'[aria-label="card split amount"]',40);
    await a.keyboard.press('F8');
    await a.waitForFunction(()=>document.body.innerText.includes('Resume'));
    assert.deepEqual(await read(a),remote);
    await a.reload(); await click(a,'New Sale','aside button');
    await click(a,'Resume');
    await a.waitForSelector('[aria-label^="Remove from cart"]');
    await post(a);
    const state=await receipt(a);
    assert.deepEqual(state.salesInvoices[0].tenders.map(t=>[t.method,t.amount]),[['cash',60],['card',40]]);
    checkSingle(state,1,100,2);
    assert.deepEqual(state.treasuryAccounts.map(t=>t.balance),[1060,5040,500]);
    const text=await a.$eval('main [role=dialog]',el=>el.innerText);
    assert.match(text,/Cash.*60/);
    assert.match(text,/Card.*40/);
    await capture(a,'split');
  },
  async fees(){
    const a=await device('A');
    await add(a);
    await input(a,'#pos-amount-paid-input',110);
    await input(a,'input[placeholder="0"].w-20',10);
    await a.$eval('input[placeholder="0"].w-20',el=>el.previousElementSibling.id='chargeDesc');
    await input(a,'#chargeDesc','Delivery');
    await f9(a);
    const state=await receipt(a);
    assert.equal(state.salesInvoices[0].extraCharges[0]?.description,'Delivery');
    assert.equal(await a.$eval('main [role=dialog]',el=>el.innerText.includes('Delivery')),true);
    checkSingle(state,1,110);
  },
  async failed(){
    const a=await device('A');
    await add(a);
    await a.evaluate(()=>window.abortWrite=true);
    await post(a);
    await a.waitForFunction(()=>document.body.innerText.includes('Retry save'));
    await noReceipt(a);
    assert.deepEqual(await read(a),remote);
    assert.equal(await pending(a),false);
    assert.equal(await a.$eval('[role=alertdialog]',el=>el.innerText.includes(window.failedSnapshot.salesInvoices[0].invoiceNumber)),true);
    const failed=await a.evaluate(()=>window.failedSnapshot);
    checkSingle(failed);
    await capture(a,'retry');
    await f9(a);
    assert.equal(await a.evaluate(async()=> (await import('/src/db/fileStore.ts')).canDiscardTenantCache('team-alpha')),false);
    assert.equal(await a.evaluate(async()=> (await (await import('/src/db/fileStore.ts')).pullLatestFromCloud('team-alpha')).status),'error');
    assert.equal(await a.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true);
    await click(a,'Retry save','button');
    await a.waitForSelector('[role=alertdialog]');
    await noReceipt(a);
    assert.deepEqual(await a.evaluate(()=>window.failedSnapshot),failed);
    await a.evaluate(()=>window.abortWrite=false);
    await click(a,'Retry save','button');
    const saved=await receipt(a);
    assert.deepEqual(saved,failed);
    await capture(a,'after-retry');
    await a.waitForFunction(async()=>!(await (await import('/src/db/idb.ts')).idbGet('hasPendingSync:team-alpha')));
    await a.reload(); await click(a,'New Sale','aside button');
    await click(a,'Invoices');
    await a.waitForFunction(num=>document.querySelector('main table')?.innerText.includes(num),{},saved.salesInvoices[0].invoiceNumber);
    assert.deepEqual(await read(a),saved);
  },
};
try {
  if(captures) await mkdir(captures,{recursive:true});
  await server.listen();
  base='http://127.0.0.1:'+server.httpServer.address().port;
  let executablePath=process.env.PUPPETEER_EXECUTABLE_PATH;
  if(!executablePath && process.platform==='win32') for(const candidate of ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']){
    try { await access(candidate); executablePath=candidate; break; } catch { /* Try next browser */ }
  }
  browser=await puppeteer.launch({headless:true,executablePath});
  for (const name of process.argv.slice(2)) assert.ok(Object.hasOwn(cases,name), 'Unknown checkout case '+name);
  for(const [name,test] of Object.entries(cases)){
    if(process.argv.length>2 && !process.argv.slice(2).includes(name)) continue;
    version=1;
    remote=structuredClone(seed);
    try { await test(); console.log('PASS',name); }
    catch(error){
      console.error('FAIL',name,error.message.slice(0,600),error.stack.split('\n').filter(x=>x.includes('run-phase01')).join('\n'));
      for(const ctx of clients) for(const p of await ctx.pages()) console.error(await p.evaluate(()=>document.body.innerText.slice(-500)).catch(()=>''));
      process.exitCode=1;
    } finally { for(const ctx of clients.splice(0)) await ctx.close(); }
  }
  assert.deepEqual(errors,[]);
  console.log('Page errors:',errors.length);
} finally {
  await browser?.close(); await server.close();
}
