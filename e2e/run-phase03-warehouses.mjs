import assert from 'node:assert/strict';
import { access, mkdir } from 'node:fs/promises';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';

process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.VITE_SUPABASE_ANON_KEY = 'isolated-test';

const fixtures = {
  'context/AuthContext.tsx': `
    export const AuthProvider = ({children}) => children;
    const can = (module, action) => window.actor.role === 'owner' || module === 'dashboard' || (module === 'sales' && ['view','create'].includes(action));
    export const useAuth = () => ({ user: window.actor, isOwner: window.actor.role === 'owner', can });
  `,
  'context/LicenseContext.tsx': 'export const LicenseProvider = ({children}) => children; export const useLicense = () => ({});',
  'context/UpdateContext.tsx': 'export const UpdateProvider = ({children}) => children; export const useUpdates = () => ({status:"idle", recoveryState:{status:"idle"}});',
  'services/supabase.ts': `
    export const supabase = {
      channel: () => ({ on() { return this; }, subscribe() { return this; }, send() {} }),
      removeChannel() {},
      rpc: async (name, args) => {
        if (!navigator.onLine) throw Error('Simulated offline');
        return await window.rpc(name, args);
      },
    };
    export const authSupabase = supabase;
  `,
};

const server = await createServer({
  plugins: [{
    name: 'phase03-isolated',
    enforce: 'pre',
    transform(code, id) {
      for (const [path, source] of Object.entries(fixtures)) {
        if (id.endsWith('/src/' + path)) return { code: source, map: null };
      }
      if (id.endsWith('/services/auth.ts')) {
        return {
          code: code
            .replace(/export async function getCurrentUser\([\s\S]*?\n\}/, 'export async function getCurrentUser(){return window.actor}')
            .replace(/export async function verifyManagerOverride\([\s\S]*?\n\}/, 'export async function verifyManagerOverride(){return {ok:true,approverName:"Manager fixture"}}'),
          map: null,
        };
      }
    },
  }],
  server: { host: '127.0.0.1', port: 0, open: false },
  logLevel: 'error',
});

let browser, base, remote, version;
const captures = process.env.PHASE03_CAPTURE;
const errors = [];
const clients = [];

const clickText = async (page, text, selector = 'main button') => {
  const el = await page.waitForFunction(
    (sel, txt) => [...document.querySelectorAll(sel)].find(b => !b.disabled && b.innerText.includes(txt)),
    {},
    selector,
    text,
  );
  await el.asElement().click();
};

const setInput = (page, selector, value) => page.$eval(selector, (el, val) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(val));
  el.dispatchEvent(new Event('input', { bubbles: true }));
}, value);

const read = page => page.evaluate(async () => (await import('/src/db/idb.ts')).idbGet('state:team-p3', true));

async function capture(page, name) {
  if (!captures) return;
  await new Promise(resolve => setTimeout(resolve, 400));
  await page.screenshot({ path: `${captures}/${name}.png` });
}

async function buildSeed(customizer) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setRequestInterception(true);
  page.on('request', r => r.url().startsWith(base + '/') || r.url().startsWith('data:') ? void r.continue() : void r.abort());
  await page.goto(base + '/e2e/recovery-harness.html');
  const data = await page.evaluate(async () => {
    const harness = await import('/src/test-utils/phase00BaselineHarness.ts');
    const state = harness.createPhase00CompanyState({ companyId: 'company-a' });
    state.company.vatRate = 0;
    return state;
  });
  await ctx.close();
  if (customizer) customizer(data);
  return data;
}

async function openDevice(name, lang = 'en', role = 'owner', startModule = 'New Sale') {
  const ctx = await browser.createBrowserContext();
  clients.push(ctx);
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', err => { errors.push(err.message); console.error('PAGEERROR:', err.message); });
  await page.setViewport({ width: 1280, height: 820 });
  await page.setRequestInterception(true);
  page.on('request', r => r.url().startsWith(base + '/') || r.url().startsWith('data:') ? void r.continue() : void r.abort());
  await page.exposeFunction('rpc', (method, args) => {
    if (method === 'get_team_data_version') return { data: version };
    if (method === 'get_scoped_team_data') return { data: { version, state_json: remote } };
    if (method === 'save_scoped_team_data') {
      if (args.p_expected_version !== version) return { data: { status: 'conflict', current_version: version } };
      remote = args.p_state;
      return { data: { status: 'ok', version: ++version } };
    }
    throw Error('Unhandled rpc ' + method);
  });
  await page.evaluateOnNewDocument((actorName, actorLang, actorRole) => {
    window.actor = { id: 'user-' + actorRole, role: actorRole, name: actorName, teamId: 'team-p3', isActive: true };
    localStorage.setItem('i18nextLng', actorLang);
    localStorage.setItem('theme', 'light');
    Object.defineProperty(navigator, 'onLine', { get: () => !window.offline });
  }, name, lang, role);
  await page.goto(base);
  if (startModule) {
    await clickText(page, startModule, 'aside button');
  }
  return page;
}

const cases = {
  async posWarehouseVisibilityAndSale() {
    remote = await buildSeed(data => {
      data.items[0].stockQuantity = 5;
      data.items[0].stockByWarehouse = [
        { warehouseId: 'wh-main', quantity: 1 },
        { warehouseId: 'wh-branch', quantity: 4 },
      ];
      data.items[1].stockQuantity = 2.5;
      data.items[1].stockByWarehouse = [
        { warehouseId: 'wh-main', quantity: 0 },
        { warehouseId: 'wh-branch', quantity: 2.5 },
      ];
      data.sectorProfile.allowNegativeStock = false;
    });
    version = 1;

    const page = await openDevice('Owner', 'en', 'owner', 'New Sale');
    await page.waitForSelector('#pos-warehouse-select');

    // On wh-main: item-standard-a (1) visible, item-weight-a (0) hidden
    assert.ok(await page.$('[data-testid="pos-product-item-standard-a"]'));
    assert.equal(await page.$('[data-testid="pos-product-item-weight-a"]'), null);

    // Scanning barcode of item-weight-a in wh-main does NOT add it to cart
    await setInput(page, '#pos-search-input', '2000011');
    await page.focus('#pos-search-input');
    await page.keyboard.press('Enter');
    await new Promise(r => setTimeout(r, 250));
    assert.equal(await page.$$eval('[aria-label^="Remove from cart"]', els => els.length), 0);
    await setInput(page, '#pos-search-input', '');

    // Switch to wh-branch: both products visible with branch quantities
    await page.select('#pos-warehouse-select', 'wh-branch');
    await page.waitForSelector('[data-testid="pos-product-item-weight-a"]');
    const branchCardText = await page.$eval('[data-testid="pos-product-item-standard-a"]', el => el.innerText);
    assert.ok(branchCardText.includes('4'), 'Expected branch stock 4 on card, got: ' + branchCardText);
    await capture(page, '01-pos-warehouse-switch');

    // Add 2 of item-standard-a in wh-branch, then switch to wh-main -> shortfall banner + checkout blocked, cart preserved
    await page.click('[data-testid="pos-product-item-standard-a"]');
    await page.click('[data-testid="pos-product-item-standard-a"]');
    await page.select('#pos-warehouse-select', 'wh-main');
    await page.waitForSelector('[data-testid="pos-cart-shortfall-banner"]');
    assert.equal(await page.$$eval('[aria-label^="Remove from cart"]', els => els.length), 1);
    await clickText(page, 'Post & Checkout');
    await page.waitForFunction(() => document.body.innerText.includes('requested 2, available 1'));
    assert.equal(await page.$('main [role=dialog]'), null, 'Checkout must be blocked while cart has shortfall');
    assert.equal((await read(page)).salesInvoices.length, 0);
    await capture(page, '02-pos-warehouse-shortfall');

    // Switch back to wh-branch and post sale
    await page.select('#pos-warehouse-select', 'wh-branch');
    await page.waitForFunction(() => !document.querySelector('[data-testid="pos-cart-shortfall-banner"]'));
    await clickText(page, 'Post & Checkout');
    await page.waitForSelector('main [role=dialog]');
    const saved = await read(page);
    assert.equal(saved.salesInvoices.length, 1);
    assert.equal(saved.salesInvoices[0].warehouseId, 'wh-branch');
    const item = saved.items.find(i => i.id === 'item-standard-a');
    assert.equal(item.stockQuantity, 3);
    assert.equal(item.stockByWarehouse.find(w => w.warehouseId === 'wh-main')?.quantity, 1);
    assert.equal(item.stockByWarehouse.find(w => w.warehouseId === 'wh-branch')?.quantity, 2);

    // Verify allowNegativeStock = true makes 0-stock item visible & sellable in wh-main
    remote = await buildSeed(data => {
      data.items[1].stockQuantity = 2.5;
      data.items[1].stockByWarehouse = [
        { warehouseId: 'wh-main', quantity: 0 },
        { warehouseId: 'wh-branch', quantity: 2.5 },
      ];
      data.sectorProfile.allowNegativeStock = true;
    });
    version = 1;
    const pageNeg = await openDevice('OwnerNeg', 'en', 'owner', 'New Sale');
    await pageNeg.waitForSelector('#pos-warehouse-select');
    await pageNeg.waitForSelector('[data-testid="pos-product-item-weight-a"]');
  },

  async partialTransferAndConservation() {
    remote = await buildSeed(data => {
      data.items[0].stockQuantity = 10;
      data.items[0].stockByWarehouse = [
        { warehouseId: 'wh-main', quantity: 10 },
        { warehouseId: 'wh-branch', quantity: 0 },
      ];
    });
    version = 1;

    const page = await openDevice('Owner', 'en', 'owner', 'Inventory');
    await clickText(page, 'Transfers');

    // Select destination wh-branch, select item-standard-a, qty 10
    await page.evaluate(() => {
      const selects = [...document.querySelectorAll('main select')];
      const setSelect = (el, val) => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, val);
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setSelect(selects[1], 'wh-branch');
      setSelect(selects[2], 'item-standard-a');
    });
    await setInput(page, 'main input[type="number"]', 10);
    await clickText(page, '+ Add Line');
    await clickText(page, 'Create Transfer');

    await page.waitForSelector('[data-testid^="approve-transfer-"]');
    await page.click('[data-testid^="approve-transfer-"]');
    await page.waitForSelector('[data-testid^="dispatch-transfer-"]');
    await page.click('[data-testid^="dispatch-transfer-"]');
    await page.waitForSelector('[data-testid^="receive-transfer-"]');

    // Verify in-transit conservation before any receipt
    let st = await read(page);
    assert.equal(st.stockTransfers[0].status, 'in_transit');
    assert.equal(st.items[0].stockQuantity, 10);
    assert.equal(st.items[0].stockByWarehouse.find(w => w.warehouseId === 'wh-main')?.quantity, 0);

    // Partial receive 4 of 10
    await page.click('[data-testid^="receive-transfer-"]');
    await page.waitForSelector('[data-testid="receive-transfer-modal"]');
    await setInput(page, '[data-testid="receive-qty-item-standard-a"]', 4);
    await page.click('[data-testid="confirm-receive-transfer"]');
    await page.waitForFunction(() => document.body.innerText.includes('partially_received'));
    await capture(page, '03-transfer-partial-receipt');

    st = await read(page);
    assert.equal(st.stockTransfers[0].status, 'partially_received');
    assert.equal(st.items[0].stockQuantity, 10);
    assert.equal(st.items[0].stockByWarehouse.find(w => w.warehouseId === 'wh-branch')?.quantity, 4);

    // Final receive remaining 6
    await page.click('[data-testid^="receive-transfer-"]');
    await page.waitForSelector('[data-testid="receive-transfer-modal"]');
    await page.click('[data-testid="confirm-receive-transfer"]');
    await page.waitForFunction(() => !document.querySelector('[data-testid^="receive-transfer-"]'));

    st = await read(page);
    assert.equal(st.stockTransfers[0].status, 'posted');
    assert.equal(st.items[0].stockQuantity, 10);
    assert.equal(st.items[0].stockByWarehouse.find(w => w.warehouseId === 'wh-main')?.quantity, 0);
    assert.equal(st.items[0].stockByWarehouse.find(w => w.warehouseId === 'wh-branch')?.quantity, 10);
  },

  async stockCountDriftHaltAndRecount() {
    remote = await buildSeed(data => {
      data.items[0].stockQuantity = 10;
      data.items[0].stockByWarehouse = [
        { warehouseId: 'wh-main', quantity: 10 },
        { warehouseId: 'wh-branch', quantity: 0 },
      ];
    });
    version = 1;

    const page = await openDevice('Owner', 'en', 'owner', 'Inventory');
    await clickText(page, 'Stock Counts');

    // Create stock count on wh-main for item-standard-a counted 10
    await page.evaluate(() => {
      const selects = [...document.querySelectorAll('main select')];
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(selects[1], 'item-standard-a');
      selects[1].dispatchEvent(new Event('change', { bubbles: true }));
    });
    await setInput(page, 'main input[type="number"]', 10);
    await clickText(page, '+ Add Line');
    await clickText(page, 'Save Count');
    await page.waitForSelector('[data-testid^="approve-count-"]');
    await page.click('[data-testid^="approve-count-"]');
    await page.waitForSelector('[data-testid^="post-count-"]');

    // Perform a sale of 1 unit from wh-main before posting the count
    await clickText(page, 'New Sale', 'aside button');
    await page.waitForSelector('[data-testid="pos-product-item-standard-a"]');
    await page.click('[data-testid="pos-product-item-standard-a"]');
    await clickText(page, 'Post & Checkout');
    await page.waitForSelector('main [role=dialog]');
    await clickText(page, 'Close', 'main [role=dialog] button');

    // Return to Inventory -> Stock Counts: drift warning must appear and Post button must be disabled
    await clickText(page, 'Inventory', 'aside button');
    await clickText(page, 'Stock Counts');
    await page.waitForSelector('[data-testid^="count-drift-warning-"]');
    const isPostDisabled = await page.$eval('[data-testid^="post-count-"]', el => el.disabled);
    assert.equal(isPostDisabled, true, 'Post Adjustments must be disabled when drift is detected');
    await capture(page, '04-count-drift-blocked');

    // Recount with genuine count 8 (against current balance 9 => -1 deficit)
    await page.click('[data-testid^="recount-count-"]');
    await page.waitForSelector('[data-testid="recount-modal"]');
    await setInput(page, '[data-testid="recount-qty-item-standard-a"]', 8);
    await page.click('[data-testid="confirm-recount-btn"]');
    await page.waitForFunction(() => !document.querySelector('[data-testid="recount-modal"]'));

    // Approve & Post the new recount draft
    await page.waitForSelector('[data-testid^="approve-count-"]');
    await page.click('[data-testid^="approve-count-"]');
    await page.waitForFunction(() => {
      const btns = [...document.querySelectorAll('[data-testid^="post-count-"]')];
      return btns.some(b => !b.disabled);
    });
    const enabledPost = await page.waitForFunction(() => [...document.querySelectorAll('[data-testid^="post-count-"]')].find(b => !b.disabled));
    await enabledPost.asElement().click();
    await page.waitForFunction(() => ![...document.querySelectorAll('[data-testid^="post-count-"]')].some(b => !b.disabled));
    await capture(page, '05-count-recount-posted');

    const st = await read(page);
    assert.equal(st.stockCounts.length, 2);
    assert.equal(st.stockCounts[0].status, 'cancelled');
    assert.equal(st.stockCounts[1].status, 'posted');
    assert.equal(st.items[0].stockQuantity, 8);
    assert.equal(st.items[0].stockByWarehouse.find(w => w.warehouseId === 'wh-main')?.quantity, 8);
    const countJournals = st.journalEntries.filter(j => j.sourceId === `stock-count:${st.stockCounts[1].id}`);
    assert.equal(countJournals.length, 1);
    assert.equal(countJournals[0].totalDebit, countJournals[0].totalCredit);
  },

  async multiWarehouseOfflineSyncMerge() {
    remote = await buildSeed(data => {
      data.items[0].stockQuantity = 9;
      data.items[0].stockByWarehouse = [
        { warehouseId: 'wh-main', quantity: 5 },
        { warehouseId: 'wh-branch', quantity: 4 },
      ];
    });
    version = 1;

    // Device A and Device B both start at version 1
    const a = await openDevice('DeviceA', 'en', 'owner', 'New Sale');
    const b = await openDevice('DeviceB', 'en', 'owner', 'New Sale');
    await a.waitForSelector('#pos-warehouse-select');
    await b.waitForSelector('#pos-warehouse-select');

    // Device B goes offline
    await b.evaluate(() => { window.offline = true; });

    // Device A sells 3 from wh-main and syncs to cloud (version -> 2)
    await a.click('[data-testid="pos-product-item-standard-a"]');
    await a.click('[data-testid="pos-product-item-standard-a"]');
    await a.click('[data-testid="pos-product-item-standard-a"]');
    await clickText(a, 'Post & Checkout');
    await a.waitForSelector('main [role=dialog]');
    await a.waitForFunction(() => document.querySelector('main [role=status]')?.innerText.includes('synced'));
    assert.equal(version, 2);

    // Device B (offline) switches to wh-branch and sells 3 from wh-branch
    await b.select('#pos-warehouse-select', 'wh-branch');
    await b.click('[data-testid="pos-product-item-standard-a"]');
    await b.click('[data-testid="pos-product-item-standard-a"]');
    await b.click('[data-testid="pos-product-item-standard-a"]');
    await clickText(b, 'Post & Checkout');
    await b.waitForSelector('main [role=dialog]');
    await clickText(b, 'Close', 'main [role=dialog] button');

    // Device B comes online and triggers sync -> optimistic-lock conflict -> review dialog offers merge!
    await b.evaluate(() => {
      window.offline = false;
      window.dispatchEvent(new Event('online'));
    });
    await b.waitForFunction(async () => (await import('/src/db/fileStore.ts')).hasSyncConflict());
    await b.click('button[aria-label="Notifications"]');
    await b.waitForSelector('[data-sync-alert]');
    await b.click('[data-sync-alert]');
    await b.waitForSelector('[data-sync-choice="merge_local_sales"]');
    const modalText = await b.$eval('[role="dialog"]', el => el.innerText);
    assert.ok(modalText.includes('Branch Warehouse') || modalText.includes('Main'), 'Expected warehouse name in conflict modal: ' + modalText);
    await capture(b, '06-multi-warehouse-sync-merge');

    // Enter decision reason and approve merge
    await setInput(b, '[role="dialog"] input[placeholder*="Reason"]', 'Both warehouses independent');
    await b.click('[data-sync-choice="merge_local_sales"]');
    await b.waitForFunction(() => !document.querySelector('[data-sync-choice="merge_local_sales"]'));

    assert.equal(version, 3);
    assert.equal(remote.salesInvoices.length, 2);
    const mergedItem = remote.items.find(i => i.id === 'item-standard-a');
    assert.equal(mergedItem.stockQuantity, 3);
    assert.equal(mergedItem.stockByWarehouse.find(w => w.warehouseId === 'wh-main')?.quantity, 2);
    assert.equal(mergedItem.stockByWarehouse.find(w => w.warehouseId === 'wh-branch')?.quantity, 1);
  },
};

try {
  if (captures) await mkdir(captures, { recursive: true });
  await server.listen();
  base = 'http://127.0.0.1:' + server.httpServer.address().port;
  let executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  if (!executablePath && process.platform === 'win32') {
    for (const candidate of [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    ]) {
      try { await access(candidate); executablePath = candidate; break; } catch { /* try next */ }
    }
  }
  browser = await puppeteer.launch({ headless: true, executablePath });

  for (const [name, runCase] of Object.entries(cases)) {
    if (process.argv.length > 2 && !process.argv.slice(2).includes(name)) continue;
    try {
      await runCase();
      console.log('PASS', name);
    } catch (error) {
      console.error('FAIL', name, error.message);
      for (const ctx of clients) {
        for (const p of await ctx.pages()) {
          console.error('PAGE TEXT:', await p.evaluate(() => document.body.innerText.slice(-500)).catch(() => ''));
        }
      }
      process.exitCode = 1;
    } finally {
      for (const ctx of clients.splice(0)) await ctx.close();
    }
  }
  assert.deepEqual(errors, []);
  console.log('Page errors:', errors.length);
} finally {
  await browser?.close();
  await server.close();
}
