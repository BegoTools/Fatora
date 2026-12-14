import assert from 'node:assert/strict';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';

const mode = process.env.PHASE06_MODE === 'after' ? 'after' : 'before';
const outDir = path.resolve(process.env.PHASE06_OUT_DIR || 'docs/phase-06-2026-12-13');
const shotsDir = path.join(outDir, 'screenshots', mode);

const fixtures = {
  AuthContext: `
    export const AuthProvider = ({children}) => children;
    const params = new URLSearchParams(location.search);
    const role = params.get('role') || 'owner';
    const actorMap = {
      owner: { id: 'user-owner', name: 'أحمد العتيبي', email: 'owner@synthetic.local', isActive: true, role: 'owner' },
      cashier: { id: 'user-cashier', name: 'سارة الكاشير', email: 'cashier@synthetic.local', isActive: true, role: 'cashier' },
      reader: { id: 'user-reader', name: 'قارئ التقارير', email: 'reader@synthetic.local', isActive: true, role: 'reader' },
    };
    const user = actorMap[role] || actorMap.owner;
    export const useAuth = () => ({
      user,
      loading: false,
      isPasswordRecovery: false,
      isOwner: role === 'owner',
      currentRole: null,
      can: (mod, action) => {
        if (role === 'owner') return true;
        if (role === 'cashier') return (mod === 'dashboard' && action === 'view')
          || (mod === 'sales' && ['view', 'create'].includes(action));
        if (role === 'reader') return ['dashboard', 'sales'].includes(mod) && action === 'view';
        return false;
      },
      login: async () => ({ ok: false, error: 'invalid_credentials' }),
      loginWithGoogle: async () => ({ ok: false, error: 'oauth_cancelled' }),
      register: async () => ({ ok: false, error: 'invalid_input' }),
      logout: async () => {},
      beginPasswordRecovery: () => {},
      completePasswordReset: async () => ({ ok: true }),
      cancelPasswordRecovery: async () => {},
    });
  `,
  LicenseContext: 'export const LicenseProvider = ({children}) => children; export const useLicense = () => ({});',
  UpdateContext: 'export const UpdateProvider = ({children}) => children; export const useUpdates = () => ({status:"idle", recoveryState:{status:"idle"}});',
};

const server = await createServer({
  plugins: [{
    name: 'phase06-isolated',
    enforce: 'pre',
    resolveId(id) {
      if (id === '/ui-react.js') return id;
    },
    load(id) {
      if (id === '/ui-react.js') return "import {createElement} from 'react'; import {createRoot} from 'react-dom/client'; export {createRoot, createElement};";
    },
    transform(code, id) {
      for (const [name, source] of Object.entries(fixtures)) {
        if (id.endsWith('/context/' + name + '.tsx')) return { code: source, map: null };
      }
      if (id.endsWith('/services/auth.ts')) {
        return {
          code: code
            .replace(/export async function getCurrentUser\([\s\S]*?\n\}/, 'export async function getCurrentUser(){const r=new URLSearchParams(location.search).get("role")||"owner";return {id:"user-"+r,name:r,email:r+"@synthetic.local",role:r,isActive:true}}')
            .replace(/export async function listAccounts\([\s\S]*?\n\}/, 'export async function listAccounts(){return []}')
            .replace(/export async function verifyManagerOverride\([\s\S]*?\n\}/, 'export async function verifyManagerOverride(){return {ok:true,approverName:"Manager fixture"}}'),
          map: null,
        };
      }
    },
  }],
  server: { host: '127.0.0.1', port: 0, open: false },
  logLevel: 'error',
});

let browser;
try {
  await mkdir(shotsDir, { recursive: true });
  await server.listen();
  const base = `http://127.0.0.1:${server.httpServer.address().port}`;

  let executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  if (!executablePath && process.platform === 'win32') {
    for (const candidate of [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    ]) {
      try { await access(candidate); executablePath = candidate; break; } catch { /* next */ }
    }
  }

  browser = await puppeteer.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const context = await browser.createBrowserContext();
  const page = await context.newPage();

  const blockedExternal = [];
  await page.setRequestInterception(true);
  page.on('request', req => {
    const url = req.url();
    if (url.startsWith(`${base}/`) || url.startsWith('data:') || url.startsWith('blob:')) {
      void req.continue();
    } else if (url.startsWith('https://xlbunuzlvnbzmfuhuuna.supabase.co/')) {
      void req.abort();
    } else {
      blockedExternal.push(url);
      void req.abort();
    }
  });

  const pageErrors = [];
  page.on('pageerror', err => { pageErrors.push(err.message); console.error('PAGEERROR:', err.message); });
  page.setDefaultTimeout(15000);

  const clickByText = async (text, selector = 'button') => {
    const handle = await page.waitForFunction(
      (txt, sel) => [...document.querySelectorAll(sel)].find(el => (el.innerText || el.textContent || '').includes(txt) && !el.disabled),
      {},
      text,
      selector,
    );
    await handle.asElement().click();
  };

  const setInput = (selector, value) => page.$eval(selector, (el, val) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(val));
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);

  const seedState = async (scenario = 'standard') => {
    await page.goto(`${base}/e2e/recovery-harness.html`);
    await page.evaluate(async (scen) => {
      const harness = await import('/src/test-utils/phase00BaselineHarness.ts');
      const { idbSet } = await import('/src/db/idb.ts');
      const { toLocalDateKey } = await import('/src/services/reporting.ts');
      const data = harness.createPhase00CompanyState({ companyId: 'company-a' });
      const now = new Date();
      const todayKey = toLocalDateKey(now);
      const yest = new Date(now);
      yest.setDate(now.getDate() - 1);
      const yestKey = toLocalDateKey(yest);
      const expDate = new Date(now);
      expDate.setDate(now.getDate() + 12);
      const expKey = toLocalDateKey(expDate);

      data.company.name = 'Al-Fajr Trading Co.';
      data.company.nameAr = 'شركة الفجر للتجارة';
      data.company.vatRate = 0.15;
      data.company.currencySymbol = 'ر.س';
      data.categories = [
        { id: 'cat-a', name: 'Electronics', nameAr: 'إلكترونيات' },
        { id: 'cat-b', name: 'Accessories', nameAr: 'إكسسوارات' },
      ];
      data.items[0].categoryId = 'cat-a';
      data.items[0].stockQuantity = 18;
      data.items[0].minStockLevel = 5;
      data.items[0].stockByWarehouse = [
        { warehouseId: 'wh-main', quantity: 10 },
        { warehouseId: 'wh-branch', quantity: 8 },
      ];
      data.items[1].categoryId = 'cat-b';
      data.items[1].stockQuantity = 3;
      data.items[1].minStockLevel = 4;
      data.items[1].expiryDate = expKey;
      data.items[1].batchNumber = 'B-2026-12';
      data.items[1].stockByWarehouse = [
        { warehouseId: 'wh-main', quantity: 2 },
        { warehouseId: 'wh-branch', quantity: 1 },
      ];
      data.items.push({
        id: 'item-low-a',
        barcode: '3000011',
        barcodes: ['3000011'],
        name: 'USB-C Hub',
        nameAr: 'موزع USB-C احترافي',
        categoryId: 'cat-b',
        unit: 'piece',
        subUnits: [],
        purchasePrice: 80,
        averageCost: 80,
        salePrice: 150,
        wholesalePrice: 125,
        stockQuantity: 0,
        minStockLevel: 3,
        description: 'Out of stock test item',
        isActive: true,
        createdAt: now.toISOString(),
        stockByWarehouse: [
          { warehouseId: 'wh-main', quantity: 0 },
          { warehouseId: 'wh-branch', quantity: 0 },
        ],
      });
      data.employees = [
        { id: 'emp-1', userId: 'user-owner', name: 'أحمد العتيبي', role: 'owner', salary: 8000, isActive: true, createdAt: now.toISOString() },
        { id: 'emp-2', userId: 'user-cashier', name: 'سارة الكاشير', role: 'cashier', salary: 4200, isActive: true, createdAt: now.toISOString() },
        { id: 'emp-3', name: 'خالد المراجع', role: 'accountant', salary: 5000, isActive: false, createdAt: now.toISOString() },
      ];
      data.notifications = [
        {
          id: 'notif-1',
          type: 'warning',
          title: 'Low stock alert',
          titleAr: 'تنبيه انخفاض المخزون',
          message: 'USB-C Hub reached zero in Main Warehouse',
          messageAr: 'صنف موزع USB-C وصل إلى صفر في المخزن الرئيسي',
          isRead: false,
          createdAt: now.toISOString(),
        },
      ];

      if (scen === 'zero_sales') {
        data.salesInvoices = [];
        data.returns = [];
      } else if (scen === 'negative_net_today') {
        data.salesInvoices = [
          {
            id: 'inv-neg-1',
            invoiceNumber: 'INV-2026-0901',
            warehouseId: 'wh-main',
            branchId: 'branch-main',
            customerId: null,
            customerName: 'عميل نقدي',
            items: [{ itemId: 'item-standard-a', itemName: 'صنف عادي تجريبي', quantity: 2, unitPrice: 100, discount: 0, total: 200 }],
            subtotal: 200, discount: 0, taxRate: 0.15, taxAmount: 30, total: 230,
            paid: 230, remaining: 0, paymentMethod: 'cash', paymentStatus: 'paid', lifecycleStatus: 'posted',
            businessDate: todayKey, createdAt: `${todayKey}T10:00:00Z`, createdBy: 'أحمد العتيبي', createdById: 'user-owner', extraCharges: [],
          },
        ];
        data.returns = [
          {
            id: 'ret-neg-1',
            returnNumber: 'RET-001',
            originalInvoiceId: 'inv-neg-1',
            branchId: 'branch-main',
            warehouseId: 'wh-main',
            items: [{ itemId: 'item-standard-a', itemName: 'صنف عادي تجريبي', quantity: 5, unitPrice: 100, total: 500 }],
            subtotal: 500, taxAmount: 75, total: 575, refund: 575, refundMethod: 'cash',
            businessDate: todayKey, createdAt: `${todayKey}T11:00:00Z`, createdBy: 'أحمد العتيبي', createdById: 'user-owner',
          },
        ];
      } else if (scen === 'large_balance') {
        data.salesInvoices = [
          {
            id: 'inv-big-1',
            invoiceNumber: 'INV-2026-9999',
            warehouseId: 'wh-main',
            branchId: 'branch-main',
            customerId: 'cust-credit-a',
            customerName: 'عميل آجل تجريبي',
            items: [{ itemId: 'item-standard-a', itemName: 'صنف عادي تجريبي', quantity: 100, unitPrice: 123456.789, discount: 0, total: 12345678.90 }],
            subtotal: 12345678.90, discount: 0, taxRate: 0, taxAmount: 0, total: 12345678.90,
            paid: 12345678.90, remaining: 0, paymentMethod: 'card', paymentStatus: 'paid', lifecycleStatus: 'posted',
            businessDate: todayKey, createdAt: `${todayKey}T09:00:00Z`, createdBy: 'أحمد العتيبي', createdById: 'user-owner', extraCharges: [],
          },
        ];
      } else {
        // Standard deterministic multi-day dataset (6 posted invoices across days + mixed methods & statuses)
        data.salesInvoices = [
          {
            id: 'inv-01', invoiceNumber: 'INV-2026-0415', warehouseId: 'wh-main', branchId: 'branch-main',
            customerId: 'cust-credit-a', customerName: 'عميل آجل تجريبي',
            items: [{ itemId: 'item-standard-a', itemName: 'صنف عادي تجريبي', quantity: 4, unitPrice: 100, discount: 0, total: 400 }],
            subtotal: 400, discount: 0, taxRate: 0.15, taxAmount: 60, total: 460, paid: 0, remaining: 460,
            paymentMethod: 'credit', paymentStatus: 'credit', lifecycleStatus: 'posted',
            businessDate: yestKey, createdAt: `${yestKey}T09:30:00Z`, createdBy: 'أحمد العتيبي', createdById: 'user-owner', extraCharges: [],
          },
          {
            id: 'inv-02', invoiceNumber: 'INV-2026-0416', warehouseId: 'wh-main', branchId: 'branch-main',
            customerId: null, customerName: 'عميل نقدي',
            items: [{ itemId: 'item-weight-a', itemName: 'صنف بالوزن تجريبي', quantity: 6, unitPrice: 75, discount: 0, total: 450 }],
            subtotal: 450, discount: 0, taxRate: 0.15, taxAmount: 67.5, total: 517.5, paid: 517.5, remaining: 0,
            paymentMethod: 'cash', paymentStatus: 'paid', lifecycleStatus: 'posted',
            businessDate: yestKey, createdAt: `${yestKey}T14:10:00Z`, createdBy: 'سارة الكاشير', createdById: 'user-cashier', extraCharges: [],
          },
          {
            id: 'inv-03', invoiceNumber: 'INV-2026-0417', warehouseId: 'wh-main', branchId: 'branch-main',
            customerId: 'cust-credit-a', customerName: 'عميل آجل تجريبي',
            items: [{ itemId: 'item-standard-a', itemName: 'صنف عادي تجريبي', quantity: 5, unitPrice: 100, discount: 0, total: 500 }],
            subtotal: 500, discount: 0, taxRate: 0.15, taxAmount: 75, total: 575, paid: 300, remaining: 275,
            paymentMethod: 'card', paymentStatus: 'partial', lifecycleStatus: 'posted',
            businessDate: todayKey, createdAt: `${todayKey}T08:15:00Z`, createdBy: 'أحمد العتيبي', createdById: 'user-owner', extraCharges: [],
          },
          {
            id: 'inv-04', invoiceNumber: 'INV-2026-0418', warehouseId: 'wh-main', branchId: 'branch-main',
            customerId: null, customerName: 'عميل نقدي',
            items: [
              { itemId: 'item-standard-a', itemName: 'صنف عادي تجريبي', quantity: 3, unitPrice: 100, discount: 0, total: 300 },
              { itemId: 'item-weight-a', itemName: 'صنف بالوزن تجريبي', quantity: 2, unitPrice: 75, discount: 0, total: 150 },
            ],
            subtotal: 450, discount: 0, taxRate: 0.15, taxAmount: 67.5, total: 517.5, paid: 517.5, remaining: 0,
            paymentMethod: 'wallet', paymentStatus: 'paid', lifecycleStatus: 'posted',
            businessDate: todayKey, createdAt: `${todayKey}T10:45:00Z`, createdBy: 'سارة الكاشير', createdById: 'user-cashier', extraCharges: [],
          },
          {
            id: 'inv-05', invoiceNumber: 'INV-2026-0419', warehouseId: 'wh-branch', branchId: 'branch-main',
            customerId: null, customerName: 'عميل نقدي',
            items: [{ itemId: 'item-standard-a', itemName: 'صنف عادي تجريبي', quantity: 7, unitPrice: 100, discount: 0, total: 700 }],
            subtotal: 700, discount: 0, taxRate: 0.15, taxAmount: 105, total: 805, paid: 805, remaining: 0,
            paymentMethod: 'cash', paymentStatus: 'paid', lifecycleStatus: 'posted',
            businessDate: todayKey, createdAt: `${todayKey}T12:20:00Z`, createdBy: 'سارة الكاشير', createdById: 'user-cashier', extraCharges: [],
          },
        ];
      }
      await idbSet('state:local', data, true);
    }, scenario);
  };

  const extractDashboardKpis = async (lang, role = 'owner') => {
    await page.goto(`${base}/e2e/recovery-harness.html`);
    await page.evaluate((l) => {
      localStorage.setItem('i18nextLng', l);
      localStorage.setItem('theme', 'light');
    }, lang);
    await page.goto(`${base}/?role=${role}`);
    await page.waitForSelector('aside nav button', { timeout: 15000 }).catch(async (err) => {
      const diag = await page.evaluate(() => ({
        href: location.href,
        html: document.body.innerHTML.slice(0, 600),
      }));
      throw new Error(`${err.message} | diag=${JSON.stringify(diag)}`);
    });
    await page.waitForSelector('main');
    await page.waitForNetworkIdle();
    await page.evaluate(() => document.fonts.ready);
    await new Promise(r => setTimeout(r, 150));

    return page.evaluate(() => {
      const normalizeText = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const kpiEls = [...document.querySelectorAll('main button')].filter(b => b.closest('.grid'));
      const kpis = kpiEls.map(b => {
        const lines = (b.innerText || '').split('\n').map(l => l.trim()).filter(Boolean);
        return { text: lines.join(' | ') };
      });
      const periodSelect = document.querySelector('main select[aria-label]');
      const periods = periodSelect ? [...periodSelect.options].map(o => o.value) : [];
      const tableRows = [...document.querySelectorAll('main table tbody tr')].map(tr =>
        [...tr.cells].map(td => normalizeText(td.innerText)),
      );
      const alertsBadge = document.querySelector('main')?.innerText.match(/\d+\s+(معلّق|معلق|Pending)/i)?.[0] || null;
      const hasOperatorBanner = document.body.innerText.includes('عرض الوردية الشخصية') || document.body.innerText.includes('Operator view');
      return {
        dir: document.documentElement.dir,
        kpis,
        periods,
        tableRows,
        alertsBadge,
        hasOperatorBanner,
      };
    });
  };

  const kpiSnapshot = {};

  // 1. Capture Dashboard KPI Parity across all 6 scenarios
  await page.setViewport({ width: 1280, height: 800 });
  await seedState('standard');
  kpiSnapshot.standard_owner_ar = await extractDashboardKpis('ar', 'owner');
  kpiSnapshot.standard_owner_en = await extractDashboardKpis('en', 'owner');
  kpiSnapshot.operator_cashier_ar = await extractDashboardKpis('ar', 'cashier');
  kpiSnapshot.reader_limited_en = await extractDashboardKpis('en', 'reader');

  await seedState('zero_sales');
  kpiSnapshot.zero_sales_ar = await extractDashboardKpis('ar', 'owner');

  await seedState('negative_net_today');
  kpiSnapshot.negative_net_today_ar = await extractDashboardKpis('ar', 'owner');

  await seedState('large_balance');
  kpiSnapshot.large_balance_en = await extractDashboardKpis('en', 'owner');

  // Re-seed standard dataset for screenshots & interactive POS checks
  await seedState('standard');

  const dashShots = [
    { name: 'dashboard-ar-light-1280x800.png', lang: 'ar', theme: 'light', w: 1280, h: 800 },
    { name: 'dashboard-ar-dark-1280x800.png', lang: 'ar', theme: 'dark', w: 1280, h: 800 },
    { name: 'dashboard-en-light-1280x800.png', lang: 'en', theme: 'light', w: 1280, h: 800 },
    { name: 'dashboard-en-dark-1280x800.png', lang: 'en', theme: 'dark', w: 1280, h: 800 },
    { name: 'dashboard-ar-light-1024x680.png', lang: 'ar', theme: 'light', w: 1024, h: 680 },
  ];

  const responsiveResults = [];

  for (const shot of dashShots) {
    await page.setViewport({ width: shot.w, height: shot.h });
    await page.goto(`${base}/e2e/recovery-harness.html`);
    await page.evaluate((l, th) => {
      localStorage.setItem('i18nextLng', l);
      localStorage.setItem('theme', th);
    }, shot.lang, shot.theme);
    await page.goto(`${base}/`);
    await page.waitForSelector('main select[aria-label]');
    await page.waitForNetworkIdle();
    await page.evaluate(() => document.fonts.ready);
    await new Promise(r => setTimeout(r, 150));

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, `Dashboard overflow on ${shot.name}`);
    responsiveResults.push({ view: shot.name, overflow });
    await page.screenshot({ path: path.join(shotsDir, shot.name) });
  }

  // Additional viewport & zoom checks on Dashboard (1366x768, 1920x1080, 125%, 150%)
  if (mode === 'after') {
    for (const vp of [
      { width: 1366, height: 768, zoom: 1 },
      { width: 1920, height: 1080, zoom: 1 },
      { width: 1280, height: 800, zoom: 1.25 },
      { width: 1280, height: 800, zoom: 1.5 },
    ]) {
      await page.setViewport({ width: vp.width, height: vp.height });
      await page.evaluate(z => { document.documentElement.style.zoom = String(z); }, vp.zoom);
      await new Promise(r => setTimeout(r, 120));
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert.equal(overflow, false, `Dashboard overflow at ${vp.width}x${vp.height}@${vp.zoom * 100}%`);
      responsiveResults.push({ view: `dashboard-${vp.width}x${vp.height}@${vp.zoom * 100}%`, overflow });
    }
    await page.evaluate(() => { document.documentElement.style.zoom = '1'; });
  }

  // 2. POS Terminal & Invoices Screenshots
  const posShots = [
    { name: 'pos-ar-light-1280x800.png', lang: 'ar', theme: 'light', w: 1280, h: 800 },
    { name: 'pos-ar-dark-1280x800.png', lang: 'ar', theme: 'dark', w: 1280, h: 800 },
    { name: 'pos-en-light-1280x800.png', lang: 'en', theme: 'light', w: 1280, h: 800 },
    { name: 'pos-en-dark-1280x800.png', lang: 'en', theme: 'dark', w: 1280, h: 800 },
    { name: 'pos-ar-light-1024x680.png', lang: 'ar', theme: 'light', w: 1024, h: 680 },
  ];

  for (const shot of posShots) {
    await page.setViewport({ width: shot.w, height: shot.h });
    await page.goto(`${base}/e2e/recovery-harness.html`);
    await page.evaluate((l, th) => {
      localStorage.setItem('i18nextLng', l);
      localStorage.setItem('theme', th);
    }, shot.lang, shot.theme);
    await page.goto(`${base}/`);
    await clickByText(shot.lang === 'ar' ? 'بيع جديد' : 'New Sale', 'aside button');
    await page.waitForSelector('#pos-search-input');
    await page.click('[data-testid="pos-product-item-standard-a"]');
    await page.click('[data-testid="pos-product-item-weight-a"]');
    await page.waitForSelector('[aria-label="cash split amount"]');
    await page.evaluate(() => document.fonts.ready);
    await new Promise(r => setTimeout(r, 150));

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, `POS overflow on ${shot.name}`);
    responsiveResults.push({ view: shot.name, overflow });
    await page.screenshot({ path: path.join(shotsDir, shot.name) });

    if (shot.name === 'pos-ar-light-1280x800.png') {
      await clickByText('الفواتير', 'main button');
      await page.waitForSelector('main table thead th:nth-child(7)');
      await new Promise(r => setTimeout(r, 120));
      await page.screenshot({ path: path.join(shotsDir, 'sales-invoices-ar-light-1280x800.png') });
    }
  }

  // Additional viewport & zoom checks on POS Terminal + full POS functional walkthrough in after mode
  if (mode === 'after') {
    await page.goto(`${base}/`);
    await clickByText('بيع جديد', 'aside button');
    await page.waitForSelector('#pos-search-input');
    await page.click('[data-testid="pos-product-item-standard-a"]');
    for (const vp of [
      { width: 1366, height: 768, zoom: 1 },
      { width: 1920, height: 1080, zoom: 1 },
      { width: 1280, height: 800, zoom: 1.25 },
      { width: 1280, height: 800, zoom: 1.5 },
    ]) {
      await page.setViewport({ width: vp.width, height: vp.height });
      await page.evaluate(z => { document.documentElement.style.zoom = String(z); }, vp.zoom);
      await new Promise(r => setTimeout(r, 120));
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert.equal(overflow, false, `POS overflow at ${vp.width}x${vp.height}@${vp.zoom * 100}%`);
      responsiveResults.push({ view: `pos-${vp.width}x${vp.height}@${vp.zoom * 100}%`, overflow });
    }
    await page.evaluate(() => { document.documentElement.style.zoom = '1'; });
    await page.setViewport({ width: 1280, height: 800 });

    // Verify F2/F4 focus, barcode Enter, F8 suspend & resume, F9 checkout, Escape close
    await page.keyboard.press('F2');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'pos-search-input');
    await page.keyboard.press('F4');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'pos-amount-paid-input');

    // Barcode Enter adds 2nd unit
    await setInput('#pos-search-input', '1000011');
    await page.focus('#pos-search-input');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => Number(document.querySelector('main input.w-14')?.value) === 2);

    // Split tender + F8 suspend + resume
    await setInput('[aria-label="cash split amount"]', 100);
    await setInput('[aria-label="card split amount"]', 130);
    await page.keyboard.press('F8');
    await page.waitForFunction(() => document.body.innerText.includes('استئناف'));
    await clickByText('استئناف', 'main button');
    await page.waitForSelector('[aria-label^="إزالة من السلة"]');

    // F9 checkout -> receipt -> Escape closes -> appears in Invoices
    await page.keyboard.press('F9');
    await page.waitForSelector('main [role="dialog"][data-sale-id]');
    const newInvNum = await page.$eval('main [role="dialog"]', el => el.innerText.match(/INV-[A-Z0-9-]+/)?.[0] || '');
    assert.ok(newInvNum, 'Expected generated invoice number on receipt');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('main [role="dialog"]'));
    await clickByText('الفواتير', 'main button');
    await page.waitForFunction((num) => document.querySelector('main table')?.innerText.includes(num), {}, newInvNum);
  }

  // Save & compare KPI snapshots
  const kpiFile = path.join(outDir, `kpi-${mode}.json`);
  await writeFile(kpiFile, JSON.stringify(kpiSnapshot, null, 2));

  if (mode === 'after') {
    const beforeSnapshot = JSON.parse(await readFile(path.join(outDir, 'kpi-before.json'), 'utf8'));
    assert.deepEqual(kpiSnapshot, beforeSnapshot, 'T21 KPI parity mismatch between before and after!');
    await writeFile(
      path.join(outDir, 'phase06-check-summary.json'),
      JSON.stringify(
        {
          kpiParityVerified: true,
          scenariosVerified: Object.keys(kpiSnapshot),
          responsiveResults,
          blockedThirdPartyCount: blockedExternal.length,
          pageErrorCount: pageErrors.length,
        },
        null,
        2,
      ),
    );
  }

  assert.deepEqual(blockedExternal, [], `Unexpected external requests: ${blockedExternal.join(', ')}`);
  assert.deepEqual(pageErrors, [], `Page errors detected: ${pageErrors.join('; ')}`);
  console.log(`Phase 06 (${mode}) check passed. Scenarios=${Object.keys(kpiSnapshot).length}, Screenshots=${dashShots.length + posShots.length + 1}, PageErrors=${pageErrors.length}`);
} finally {
  await browser?.close();
  await server.close();
}
