import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as XLSX from 'xlsx';
import assert from 'node:assert/strict';
import { access, mkdir, writeFile } from 'node:fs/promises';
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
    name: 'phase04-isolated',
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
const captures = process.env.PHASE04_CAPTURE;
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
    window.actor = { id: 'user-' + actorRole, role: actorRole, name: actorName, teamId: 'team-p4', isActive: true };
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

const cases = Object.fromEntries(['ar', 'en'].map(lang => [lang, async () => {
  remote = await buildSeed(data => {
    const date = new Date().getFullYear() + '-02-01';
    data.activeBranchId = 'branch-main';
    data.salesInvoices = [{
      id: 'legacy', invoiceNumber: 'OLD-1000', createdAt: date + 'T10:00:00Z', customerName: 'Sample', branchId: 'branch-main',
      items: [{ itemId: 'item-standard-a', quantity: 1, unitCost: 60, total: 1000, discount: 0, unitPrice: 1000 }],
      subtotal: 1000, total: 1000, discount: 0, paid: 0, remaining: 1000, paymentMethod: 'credit', extraCharges: [],
    }];
    data.journalEntries = ['branch-main', 'branch-other'].map((branchId, i) => ({
      id: 'j' + i, entryNumber: i ? 'OTHER-BRANCH' : 'JV-RENT', description: 'Rent', sourceId: 'rent' + i,
      sourceType: 'manual', date, createdAt: date + 'T11:00:00Z', branchId, totalDebit: 10, totalCredit: 10,
      lines: [{accountId:'acc-expense',accountName:'Rent',debit:10,credit:0},{accountId:'safe',accountName:'Cash',debit:0,credit:10}],
    }));
  });
  version = 1;
  const ar = lang === 'ar';
  const page = await openDevice('Owner', lang, 'owner', ar ? 'التقارير' : 'Reports');
  await clickText(page, ar ? 'التقارير المالية' : 'Financial Reports');
  await page.waitForSelector('[data-testid="coverage-summary"]');
  const body = await page.$eval('main', el => el.innerText);
  assert.ok(body.includes('1,000.00') && body.includes('930.00'), body);
  await capture(page, lang + '-pnl');
  await clickText(page, ar ? 'مطابقة المستندات' : 'Journal reconciliation');
  const table = await page.waitForSelector('[data-testid="reconciliation"]');
  const rows = await table.evaluate(el => [...el.tBodies[0].rows].map(r => [...r.cells].map(c => c.textContent)));
  assert.equal(rows.length, 2);
  assert.equal(rows[0][0], ar ? 'قيد ناقص' : 'Missing');
  assert.equal(rows[1][3], 'JV-RENT');
  await capture(page, lang + '-coverage');
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => { window.testWorkbook = blob; return create(blob); };
    HTMLAnchorElement.prototype.click = () => {};
  });
  await clickText(page, 'Excel');
  await page.waitForFunction(() => window.testWorkbook?.size > 0);
  const bytes = await page.evaluate(async () => Array.from(new Uint8Array(await window.testWorkbook.arrayBuffer())));
  if (captures) await writeFile(captures + '/' + lang + '-coverage.xlsx', Buffer.from(bytes));
  const sheet = XLSX.read(Buffer.from(bytes)).Sheets.Report;
  const exported = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' }).slice(3).map(row => row.map(String));
  assert.deepEqual(exported, rows);
  await clickText(page, 'PDF');
  await page.waitForSelector('#document-print-preview');
  const printed = await page.$eval('#document-print-preview', el =>
    [...el.shadowRoot.querySelectorAll('tbody tr')].map(r => [...r.cells].map(c => c.textContent)));
  assert.deepEqual(printed, rows);
  await capture(page, lang + '-print');
  const bytesPdf = await page.pdf({preferCSSPageSize: true, printBackground: true});
  if (captures) await writeFile(captures + '/' + lang + '-coverage.pdf', bytesPdf);
  const pdf = await getDocument({data: bytesPdf}).promise;
  const first = await pdf.getPage(1);
  const content = (await first.getTextContent()).items.map(i => i.str).join(' ');
  assert.ok(first.view[2] > first.view[3], 'Wide reports should use landscape A4');
  assert.ok(content.includes('OLD-1000') && content.includes('JV-RENT') && !content.includes('OTHER-BRANCH'), content);
  console.log('PASS', lang, 'Excel and PDF', first.view, 'OLD-1000, JV-RENT');
  await pdf.destroy();
  await page.keyboard.press('Escape');
  await clickText(page, ar ? 'دفتر اليومية' : 'Journal Ledger');
  await page.waitForFunction(() => document.querySelector('main').innerText.includes('JV-RENT'));
  assert.ok(!(await page.$eval('main', el => el.innerText)).includes('OTHER-BRANCH'));
}]));


cases.shiftReports = async () => {
  const seed = await buildSeed();
  const context = await browser.createBrowserContext();
  clients.push(context);
  const setup = await context.newPage();
  await setup.setRequestInterception(true);
  setup.on('request', r => r.url().startsWith(base + '/') || r.url().startsWith('data:') ? void r.continue() : void r.abort());
  await setup.goto(base + '/e2e/recovery-harness.html');
  const snapshots = await setup.evaluate(async data => {
    const { appReducer } = await import('/src/context/appReducer.ts');
    const { closeTreasuryShift, reopenTreasuryShift } = await import('/src/services/treasuryControls.ts');
    const payload = {
      id: 's04', invoiceNumber: 'INV-004', customerId: data.customers[0].id, customerName: data.customers[0].name,
      items: [{ itemId: data.items[0].id, itemName: 'Standard', quantity: 1, unitPrice: 100, total: 100, discount: 0 }],
      subtotal: 100, discount: 0, total: 100, paid: 70, remaining: 30, paymentMethod: 'cash', paymentStatus: 'partial',
      lifecycleStatus: 'posted', notes: '', extraCharges: [], createdAt: new Date().toISOString(), createdBy: 'Owner',
      createdById: 'user-owner', branchId: 'branch-main', warehouseId: 'wh-main',
    };
    const posted = appReducer({data, ui:{}}, {type:'ADD_SALE',payload}).data;
    const account = posted.treasuryAccounts[0];
    const closed = closeTreasuryShift(posted, {accountId:account.id,countedBalance:account.balance,createdBy:'Owner',referenceNumber:'C04'});
    const reopened = reopenTreasuryShift(closed, {accountId:account.id,authorized:true,reason:'Verify',createdBy:'Owner',referenceNumber:'R04'});
    return {posted,closed,reopened};
  }, seed);
  let before;
  for (const [stage, snapshot] of Object.entries(snapshots)) {
    version = 1;
    remote = snapshot;
    assert.equal(snapshot.journalEntries[0].totalDebit,160);
    const page = await openDevice('Owner','en','owner','Reports');
    await clickText(page,'Financial Reports');
    await page.waitForSelector('[data-testid="coverage-summary"]');
    const outputs = {};
    for (const tab of ['Income Statement','Trial Balance','Balance Sheet','Journal reconciliation']) {
      await clickText(page, tab);
      await clickText(page,'PDF');
      await page.waitForSelector('#document-print-preview');
      const bytes = await page.pdf({preferCSSPageSize: true, printBackground: true});
      if (captures && stage === 'closed') await writeFile(captures + '/closed-' + tab.replaceAll(' ', '-') + '.pdf', bytes);
      const pdf = await getDocument({data: bytes}).promise;
      outputs[tab] = (await (await pdf.getPage(1)).getTextContent()).items.map(i => i.str).join(' ');
      assert.ok(outputs[tab].includes(tab), outputs[tab]);
      await pdf.destroy();
      await page.keyboard.press('Escape');
      await page.waitForSelector('#document-print-preview',{hidden:true});
    }
    assert.match(outputs['Journal reconciliation'], /Matched/);
    assert.match(outputs['Income Statement'], /Net Income\s+40/i);
    if (before) assert.deepEqual(outputs, before);
    before = outputs;
    console.log('PASS', stage, 'four printed reports');
    await page.close();
  }
  if (captures) await writeFile(captures + '/shift-reports.json', JSON.stringify(before, null, 2));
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
