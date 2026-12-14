import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';

// Separate, empty browser context: never reads a user's real application data.
// Only the test server supplies these providers. The app, reducer, UI,
// IndexedDB and receipt flow are the same modules used by the desktop app.
const fixtures = {
  AuthContext: `
    export const AuthProvider = ({children}) => children;
    const role = new URLSearchParams(location.search).get('role') || 'owner';
    const user = { id: 'test', name: 'Demo', email: 'demo@example.invalid', isActive: true, role };
    export const useAuth = () => ({ user, isOwner: role === 'owner',
      can: (module, action) => role === 'owner' || (role === 'reader' && ['sales','dashboard'].includes(module) && action === 'view') });
  `,
  LicenseContext: 'export const LicenseProvider = ({children}) => children; export const useLicense = () => ({});',
  UpdateContext: 'export const UpdateProvider = ({children}) => children; export const useUpdates = () => ({status:"idle", recoveryState:{status:"idle"}});',
};
const server = await createServer({
  plugins: [{
    name: 'isolated-ui-fixtures', enforce: 'pre',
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
    },
  }],
  server: { host: '127.0.0.1', port: 0, open: false }, logLevel: 'error' });
let browser, page;
try {
  await server.listen();
  const address = server.httpServer.address();
  const base = `http://127.0.0.1:${address.port}`;
  let executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  if (!executablePath && process.platform === 'win32') {
    for (const candidate of ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']) {
      try { await access(candidate); executablePath = candidate; break; } catch { /* try next browser */ }
    }
  }
  browser = await puppeteer.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const context = await browser.createBrowserContext();
  page = await context.newPage();
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = request.url();
    if (url.startsWith(`${base}/`) || url.startsWith('data:')) void request.continue();
    else void request.abort();
  });
  await page.goto(`${base}/e2e/recovery-harness.html`);
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  page.setDefaultTimeout(12000);
  await page.setViewport({ width: 1280, height: 800 });
  await page.evaluate(async () => {
    const { getDefaultState } = await import('/src/db/index.ts');
    const { idbSet } = await import('/src/db/idb.ts');
    const { toLocalDateKey } = await import('/src/services/reporting.ts');
    const data = getDefaultState();
    const now = new Date();
    data.company.nameAr = 'متجر التجربة';
    data.company.vatRate = 0;
    data.categories = [{id: 'cat', name: 'Coffee', nameAr: 'قهوة'}];
    data.items = [{ id: 'sku', name: 'Demo Blend', nameAr: 'قهوة تجريبية', barcode: '', barcodes: [], subUnits: [], unit: 'piece', categoryId: 'cat', stockQuantity: 12, minStockLevel: 2, purchasePrice: 15, salePrice: 30, isActive: true, createdAt: now.toISOString() }];
    data.salesInvoices = Array.from({ length: 7 }, (_, i) => {
      const date = new Date(now);
      date.setDate(date.getDate() - 6 + i);
      const quantity = [2, 6, 3, 9, 5, 4, 8][i];
      const total = 30 * quantity;
      return { id: 'demo' + i, invoiceNumber: 'DEMO-' + i, items: [{ itemId: 'sku', itemName: 'Demo Blend', quantity, total, unitPrice: 30, discount: 0 }], total, subtotal: total, paid: total, remaining: 0, customerName: 'Demo', paymentMethod: 'cash', paymentStatus: 'paid', createdAt: toLocalDateKey(date), createdById: 'test', createdBy: 'Demo' };
    });
    localStorage.setItem('i18nextLng', 'ar');
    localStorage.setItem('theme', 'dark');
    await idbSet('state:local', data, true);
  });
  const click = async (text, selector = 'main button') => {
    const button = await page.waitForFunction((text, selector) => [...document.querySelectorAll(selector)].find(el => el.innerText.includes(text) && !el.disabled), {}, text, selector);
    await button.asElement().click();
  };
  await page.goto(base);
  await page.waitForSelector('main select[aria-label]');
  await page.select('main select[aria-label]', 'year');
  await page.select('main select[aria-label]', 'week');
  await page.waitForNetworkIdle();
  assert.equal(await page.evaluate(() => document.documentElement.dir), 'rtl');
  if (process.env.UI_CAPTURE) await page.screenshot({ path: process.env.UI_CAPTURE });
  await page.setViewport({ width: 1024, height: 680 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  if (process.env.UI_CAPTURE) await page.screenshot({ path: process.env.UI_CAPTURE.replace('.png', '-small.png') });
  await click('عرض الكل');
  await page.waitForSelector('main table thead th:nth-child(7)');
  await page.evaluate(() => {
    localStorage.setItem('i18nextLng', 'en');
    localStorage.setItem('theme', 'light');
  });
  await page.goto(base + '/?role=reader');
  await page.waitForSelector('main table');
  assert.equal(await page.evaluate(() => document.documentElement.dir), 'ltr');
  assert.equal(await page.evaluate(() => document.body.innerText.includes('New Sale')), false);
  await page.goto(base);
  await page.setViewport({ width: 1280, height: 800 });
  if (process.env.UI_CAPTURE) {
    await page.waitForSelector('main select[aria-label]');
    await page.waitForNetworkIdle();
    await page.screenshot({ path: process.env.UI_CAPTURE.replace('.png', '-light.png') });
  }
  await click('New Sale', 'aside button');
  await click('Demo Blend');
  await click('Post & Checkout');
  await page.waitForFunction(async () => {
    const { idbGet } = await import('/src/db/idb.ts');
    const state = await idbGet('state:local', true);
    return state.salesInvoices.length === 8 && state.items[0].stockQuantity === 11;
  });
  await page.goto(base + '/?role=empty');
  await page.waitForFunction(() => document.querySelector('header')?.innerText.includes('Support'));
  assert.equal(await page.evaluate(() => document.body.innerText.includes('DEMO-')), false);
  await page.goto(base + '/e2e/recovery-harness.html');
  await page.evaluate(async () => {
    const { createElement, createRoot } = await import('/ui-react.js');
    await import('/src/i18n.ts');
    const { CloseBackupModal } = await import('/src/components/backup/CloseBackupModal.tsx');
    const close = () => { throw Error('Unexpected closure'); };
    const root = document.createElement('div');
    document.body.append(root);
    createRoot(root).render(createElement(CloseBackupModal, { isOpen: true, allowExport: true, saveFailed: true, saving: false, onBackupAndClose: close, onDeclineAndClose: close, onCancelStay: () => root.remove() }));
  });
  await page.waitForSelector('[role=dialog] [role=alert]');
  await click('Stay in', '[role=dialog] button');
  assert.deepEqual(errors, []);
  console.log('UI passed: Arabic dashboard, invoice link, read-only role, POS persistence, empty role and close error.');
} catch (error) {
  console.error(await page?.evaluate(() => document.body.innerText.slice(0, 1000)).catch(() => ''));
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server.close();
}
