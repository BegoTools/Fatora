import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';

const stress = process.argv.includes('--large');
const invoiceCount = stress ? 10000 : 7;
const outDir = path.resolve(process.env.PHASE_BASELINE_DIR || (stress ? '.tmp/phase09/large' : '.tmp/phase09/baseline'));
const profile = await mkdtemp(path.join(tmpdir(), 'fatora-release-'));
const appVersion = JSON.parse(await readFile('package.json','utf8')).version;
process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.VITE_SUPABASE_ANON_KEY = 'isolated-test';
const shotsDir = path.join(outDir, 'screenshots');

const fixtures = {
  AuthContext: `
    export const AuthProvider = ({children}) => children;
    const role = new URLSearchParams(location.search).get('role') || 'owner';
    const user = { id: 'test-owner', name: 'Owner Demo', email: 'owner@synthetic.local', isActive: true, role };
    export const useAuth = () => ({ user, isOwner: role === 'owner', can: () => role === 'owner' });
  `,
  LicenseContext: 'export const LicenseProvider = ({children}) => children; export const useLicense = () => ({});',
  UpdateContext: 'export const UpdateProvider = ({children}) => children; export const useUpdates = () => ({status:"idle", recoveryState:{status:"idle"}});',
};

const server = await createServer({
  plugins: [{
    name: 'phase00-baseline-fixtures',
    enforce: 'pre',
    transform(code, id) {
      for (const [name, source] of Object.entries(fixtures)) {
        if (id.endsWith('/context/' + name + '.tsx')) return { code: source, map: null };
      }
    },
  }],
  server: { host: '127.0.0.1', port: 0, open: false },
  logLevel: 'error',
});

let browser;
let page;

try {
  await mkdir(shotsDir, { recursive: true });
  await server.listen();
  const address = server.httpServer.address();
  const base = `http://127.0.0.1:${address.port}`;

  let executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  if (!executablePath && process.platform === 'win32') {
    for (const candidate of [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    ]) {
      try {
        await access(candidate);
        executablePath = candidate;
        break;
      } catch {
        // try next browser
      }
    }
  }

  const pageErrors = [];
  const launch = async () => {
    browser = await puppeteer.launch({ headless: true, userDataDir: profile, ...(executablePath ? { executablePath } : {}) });
    page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', request => {
      const url = request.url();
      if (url.startsWith(`${base}/`) || url.startsWith('data:') || url.startsWith('blob:')) void request.continue();
      else void request.abort();
    });
    page.on('pageerror', error => pageErrors.push(error.message));
    page.setDefaultTimeout(stress ? 60000 : 15000);
  };
  await launch();

  await page.goto(`${base}/e2e/recovery-harness.html`);
  await page.evaluate(async count => {
    const { getDefaultState } = await import('/src/db/index.ts');
    const { idbSet } = await import('/src/db/idb.ts');
    const data = getDefaultState();
    const fixedDates = [
      '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10',
      '2026-12-11', '2026-12-12', '2026-12-13',
    ];
    data.company.name = 'Synthetic Demo Store';
    data.company.nameAr = 'متجر التجربة الموحد';
    data.company.vatRate = 0.14;
    data.company.pricesIncludeVat = false;
    data.categories = [{ id: 'cat-1', name: 'Electronics', nameAr: 'إلكترونيات', parentId: null, color: '#00377D', createdAt: '2026-12-01T10:00:00.000Z' }];
    data.items = [
      {
        id: 'sku-1', name: 'Synthetic Item 1', nameAr: 'صنف تجريبي 1', barcode: '1001', barcodes: ['1001'], subUnits: [],
        unit: 'piece', categoryId: 'cat-1', stockQuantity: 10, minStockLevel: 2, purchasePrice: 60, averageCost: 60,
        salePrice: 100, wholesalePrice: 85, description: '', isActive: true, createdAt: '2026-12-01T10:00:00.000Z',
      },
      {
        id: 'sku-2', name: 'Synthetic Item 2', nameAr: 'صنف تجريبي 2', barcode: '1002', barcodes: ['1002'], subUnits: [],
        unit: 'piece', categoryId: 'cat-1', stockQuantity: 15, minStockLevel: 2, purchasePrice: 30, averageCost: 30,
        salePrice: 50, wholesalePrice: 42, description: '', isActive: true, createdAt: '2026-12-01T10:00:00.000Z',
      },
      {
        id: 'sku-3', name: 'Synthetic Item 3', nameAr: 'صنف تجريبي 3', barcode: '1003', barcodes: ['1003'], subUnits: [],
        unit: 'kg', categoryId: 'cat-1', stockQuantity: 20, minStockLevel: 2, purchasePrice: 40, averageCost: 40,
        salePrice: 75, wholesalePrice: 65, description: '', isActive: true, createdAt: '2026-12-01T10:00:00.000Z',
      },
    ];
    data.customers = [
      {
        id: 'cust-1', name: 'Baseline Customer', nameAr: 'عميل خط الأساس', phone: '01000000001', email: 'c1@synthetic.local',
        address: 'Cairo', creditLimit: 10000, balance: 0, isActive: true, createdAt: '2026-12-01T10:00:00.000Z',
      },
    ];
    data.salesInvoices = fixedDates.map((day, idx) => {
      const qty = [2, 4, 3, 5, 4, 6, 3][idx];
      const subtotal = qty * 100;
      return {
        id: `base-inv-${idx + 1}`,
        invoiceNumber: `INV-BASE-${idx + 1}`,
        customerId: null,
        customerName: 'عميل نقدي',
        items: [{ itemId: 'sku-1', itemName: 'صنف تجريبي 1', quantity: qty, unitPrice: 100, unitCost: 60, discount: 0, total: subtotal }],
        subtotal,
        discount: 0,
        total: subtotal,
        paid: subtotal,
        remaining: 0,
        paymentMethod: 'cash',
        paymentStatus: 'paid',
        notes: '',
        extraCharges: [],
        createdAt: `${day}T10:00:00.000Z`,
        createdBy: 'Owner Demo',
        createdById: 'test-owner',
      };
    });
    if (count > 7) {
      for (let i=4; i<=5000; i++) {
        data.items.push({ ...data.items[0], id: 'sku-'+i, barcode: 'p'+i, barcodes: ['p'+i], name: 'Extra '+i, nameAr: 'إضافي '+i });
      }
      const seed = data.salesInvoices;
      data.salesInvoices = Array.from({length: count}, (_,i) => ({
        ...structuredClone(seed[i%7]), id: 'bulk-'+i, invoiceNumber: 'BULK-'+i
      }));
    }
    data.invoiceDesign.customField1.labelEn = 'Phase 09';
    localStorage.setItem('i18nextLng', 'ar');
    localStorage.setItem('theme', 'dark');
    await idbSet('state:local', data, true);
  }, invoiceCount);

  const clickByText = async (text, selector = 'button') => {
    const handle = await page.waitForFunction(
      (txt, sel) => [...document.querySelectorAll(sel)].find(el => (el.innerText || el.textContent || '').includes(txt) && !el.disabled),
      {},
      text,
      selector,
    );
    await handle.asElement().click();
  };

  // 1. Arabic Dark Dashboard 1280x800
  await page.setViewport({ width: 1280, height: 800 });
  const tLoadStart = performance.now();
  await page.goto(base);
  await page.waitForSelector('main select[aria-label]');
  await page.waitForNetworkIdle();
  const initialLoadMs = Math.round(performance.now() - tLoadStart);
  assert.equal(await page.evaluate(() => document.documentElement.dir), 'rtl');
  await page.screenshot({ path: path.join(shotsDir, 'dashboard-ar-dark-1280x800.png') });

  // 2. Arabic Dark Dashboard 1024x680
  await page.setViewport({ width: 1024, height: 680 });
  await new Promise(r => setTimeout(r, 150));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: path.join(shotsDir, 'dashboard-ar-dark-1024x680.png') });

  // 3. POS Arabic Dark 1280x800 + 3-item sale timing
  await page.setViewport({ width: 1280, height: 800 });
  const posStart = performance.now();
  await clickByText('بيع جديد', 'aside button');
  await page.waitForFunction(() => document.body.innerText.includes('صنف تجريبي 1'));
  const posReadyMs = Math.round(performance.now() - posStart);
  await page.screenshot({ path: path.join(shotsDir, 'pos-ar-dark-1280x800.png') });

  const tSaleStart = performance.now();
  await clickByText('صنف تجريبي 1', 'main button');
  await clickByText('صنف تجريبي 2', 'main button');
  await clickByText('صنف تجريبي 3', 'main button');
  const tCommitStart = performance.now();
  await clickByText('ترحيل وعرض الإيصال', 'main button');
  await page.waitForFunction(async count => {
    const { idbGet } = await import('/src/db/idb.ts');
    const state = await idbGet('state:local', true);
    return state?.salesInvoices?.length === count + 1
      && state.items.find(i => i.id === 'sku-1')?.stockQuantity === 9
      && state.items.find(i => i.id === 'sku-2')?.stockQuantity === 14
      && state.items.find(i => i.id === 'sku-3')?.stockQuantity === 19;
  }, {}, invoiceCount);
  const tPersistEnd = performance.now();
  const saleUiFlowMs = Math.round(tPersistEnd - tSaleStart);
  const saleLocalPersistMs = Math.round(tPersistEnd - tCommitStart);

  // 4. Open Invoice View from receipt modal & screenshot
  const tInvStart = performance.now();
  await clickByText('طباعة الإيصال', 'button');
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length > 0 && document.body.innerText.includes('صنف تجريبي 1'));
  const openInvoiceMs = Math.round(performance.now() - tInvStart);
  await page.screenshot({ path: path.join(shotsDir, 'invoice-view-ar-dark-1280x800.png') });

  // Close InvoiceView modal (button with aria-label or Escape)
  await page.keyboard.press('Escape');
  const closeDialogBtn = await page.$('[role="dialog"] button[aria-label="إغلاق"], [role="dialog"] button[aria-label="Close"]');
  if (closeDialogBtn) await closeDialogBtn.click().catch(() => {});

  // 5. Return flow timing
  const tReturnStart = performance.now();
  await clickByText('المرتجعات', 'aside button');
  await clickByText('مرتجع جديد', 'main button');
  const selectHandle = await page.waitForSelector('[role="dialog"] select');
  assert.ok(await selectHandle.evaluate(sel => sel.options.length <= 101), 'Render at most 100 invoices per page');
  const targetOptionValue = await page.evaluate(sel => {
    const opts = [...sel.options];
    return opts[1]?.value || '';
  }, selectHandle);
  assert.ok(targetOptionValue, 'Expected newly created sale invoice option in return modal');
  await page.select('[role="dialog"] select', targetOptionValue);
  const qtyInput = await page.waitForSelector('[role="dialog"] input[type="number"]');
  await qtyInput.click({ clickCount: 3 });
  await qtyInput.type('1');
  await clickByText('حفظ', '[role="dialog"] button');
  await page.waitForFunction(async () => {
    const { idbGet } = await import('/src/db/idb.ts');
    const state = await idbGet('state:local', true);
    return state?.returns?.length === 1;
  });
  const returnFlowMs = Math.round(performance.now() - tReturnStart);
  if (stress) {
    await page.waitForSelector('[role="dialog"]', { hidden: true });
    await clickByText('مرتجع جديد', 'main button');
    const search = await page.waitForSelector('#return-sale-search');
    await search.type('BULK-0');
    await page.waitForSelector('#return-sale option[value="bulk-0"]');
    await page.select('#return-sale', 'bulk-0');
    await page.waitForSelector('[role="dialog"] input[type="number"]');
    await page.keyboard.press('Escape');
  }

  // 6. English Light Dashboard + POS screenshots
  await page.evaluate(() => {
    localStorage.setItem('i18nextLng', 'en');
    localStorage.setItem('theme', 'light');
  });
  await page.goto(base);
  await page.waitForSelector('main select[aria-label]');
  await page.waitForNetworkIdle();
  assert.equal(await page.evaluate(() => document.documentElement.dir), 'ltr');
  await page.screenshot({ path: path.join(shotsDir, 'dashboard-en-light-1280x800.png') });

  await clickByText('New Sale', 'aside button');
  await page.waitForFunction(() => document.body.innerText.includes('Synthetic Item 1'));
  await page.screenshot({ path: path.join(shotsDir, 'pos-en-light-1280x800.png') });

  const recovery = await page.evaluate(async () => {
    const { idbGet, idbSet } = await import('/src/db/idb.ts');
    const { createSignedBackup, restoreSignedBackup, isCompleteStoreBackup } = await import('/src/db/backup.ts');
    const state = await idbGet('state:local', true);
    const start = performance.now();
    const backup = await createSignedBackup(state);
    const restored = await restoreSignedBackup(backup);
    if (!restored.ok || !isCompleteStoreBackup(restored.state)
      || JSON.stringify(restored.state) !== JSON.stringify(state)) throw Error('Backup round trip changed the store');
    await idbSet('phase09:restored', restored.state, true);
    return { backupBytes: new Blob([backup]).size, backupAndRestoreMs: Math.round(performance.now()-start),
      items: state.items.length, invoices: state.salesInvoices.length, returns: state.returns.length,
      journalEntries: state.journalEntries.length, storageBytes: (await navigator.storage.estimate()).usage };
  });
  assert.equal(recovery.invoices, invoiceCount + 1);
  assert.equal(recovery.returns, 1);
  assert.equal(recovery.items, stress ? 5000 : 3);
  await browser.close();
  await launch();
  await page.goto(base);
  await page.waitForSelector('main select[aria-label]');
  assert.equal(await page.evaluate(async () => {
    const { idbGet } = await import('/src/db/idb.ts');
    const actual = await idbGet('state:local', true);
    const copy = await idbGet('phase09:restored', true);
    return actual?.invoiceDesign.customField1.labelEn === 'Phase 09'
      && document.documentElement.dir === 'ltr' && localStorage.getItem('theme') === 'light'
      && JSON.stringify(copy) === JSON.stringify(actual);
  }), true, 'Offline reopen changed data, language, design or theme');
  assert.deepEqual(pageErrors, []);

  const metrics = {
    capturedAt: new Date().toISOString(),
    appVersion, posReadyMs, recovery,
    environment: 'Isolated loopback Vite + Puppeteer + IndexedDB (no network)',
    initialLoadMs,
    sale3Items: {
      stepsCount: 4,
      uiFlowMs: saleUiFlowMs,
      localPersistMs: saleLocalPersistMs,
      networkWaitMs: 0,
      invoiceCreated: true,
      stockVerified: true,
    },
    openInvoiceView: {
      stepsCount: 1,
      durationMs: openInvoiceMs,
      invoiceVisible: true,
    },
    returnFlow: {
      stepsCount: 5,
      durationMs: returnFlowMs,
      returnPersisted: true,
    },
    screenshots: [
      path.relative(process.cwd(), shotsDir) + '/dashboard-ar-dark-1280x800.png',
      path.relative(process.cwd(), shotsDir) + '/dashboard-ar-dark-1024x680.png',
      path.relative(process.cwd(), shotsDir) + '/dashboard-en-light-1280x800.png',
      path.relative(process.cwd(), shotsDir) + '/pos-ar-dark-1280x800.png',
      path.relative(process.cwd(), shotsDir) + '/pos-en-light-1280x800.png',
      path.relative(process.cwd(), shotsDir) + '/invoice-view-ar-dark-1280x800.png',
    ],
    pageErrors,
  };

  await writeFile(path.join(outDir, 'metrics.json'), JSON.stringify(metrics, null, 2) + '\n', 'utf8');
  console.log('Phase 00 baseline UI capture & timing succeeded:', JSON.stringify(metrics));
} catch (error) {
  console.error(await page?.evaluate(() => document.body.innerText.slice(0, 1000)).catch(() => ''));
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
