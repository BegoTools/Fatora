import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';

// Separate, empty browser context: never reads a user's real application data.
const server = await createServer({ server: { host: '127.0.0.1', port: 0, open: false }, logLevel: 'error' });
let browser;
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
  const page = await context.newPage();
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = request.url();
    if (url.startsWith(`${base}/`) || url.startsWith('data:')) void request.continue();
    else void request.abort();
  });
  await page.goto(`${base}/e2e/recovery-harness.html`);
  const first = await page.evaluate(async () => {
    const { createSyncEngine } = await import('/src/services/syncOperations.ts');
    const { getDefaultState } = await import('/src/db/index.ts');
    const { idbSet, idbGet } = await import('/src/db/idb.ts');
    const { createSignedBackup } = await import('/src/db/backup.ts');
    const { appReducer } = await import('/src/context/AppContext.tsx');
    const now = new Date().toISOString();
    const data = getDefaultState();
    data.items = [{ id: 'synthetic-item', name: 'Synthetic', nameAr: 'تجريبي', barcode: '', barcodes: [], subUnits: [], categoryId: '', unit: 'piece', purchasePrice: 10, salePrice: 30, wholesalePrice: 0, stockQuantity: 10, minStockLevel: 0, isActive: true, createdAt: now }];
    data.customers = [{ id: 'synthetic-customer', name: 'Synthetic', nameAr: 'تجريبي', phone: '', email: '', address: '', creditLimit: 1000, balance: 0, isActive: true, createdAt: now }];
    const invoice = { id: 'synthetic-sale', invoiceNumber: 'SYN-1', customerId: 'synthetic-customer', customerName: 'Synthetic', items: [{ itemId: 'synthetic-item', itemName: 'Synthetic', quantity: 2, unitPrice: 30, discount: 0, total: 60 }], subtotal: 60, discount: 0, total: 60, paid: 40, remaining: 20, paymentMethod: 'cash', paymentStatus: 'partial', notes: '', extraCharges: [], createdAt: now, createdBy: 'Synthetic' };
    const posted = appReducer({ data, ui: { currentModule: 'sales', sidebarOpen: false, isLoading: false, toast: null } }, { type: 'ADD_SALE', payload: invoice });
    const state = posted.data;
    await idbSet('recovery-source', state, true);
    await idbSet('recovery-backup', await createSignedBackup(state), true);
    const engine = createSyncEngine(localStorage, { read: async () => { throw new Error('Simulated unavailable cloud'); }, write: async () => { throw new Error('Cloud must remain unavailable'); } }, { deviceId: 'isolated-browser' });
    engine.enqueueSnapshot(state);
    const result = await engine.flush();
    return { result: result.kind, pending: engine.getState().queue.length, persisted: (await idbGet('recovery-source', true)).salesInvoices.length, stock: state.items[0].stockQuantity, cash: state.treasuryAccounts[0].balance, points: state.customers[0].loyalty.points };
  });
  assert.deepEqual(first, { result: 'offline', pending: 1, persisted: 1, stock: 8, cash: 40, points: 6 });
  await page.reload({ waitUntil: 'networkidle0' });
  const second = await page.evaluate(async () => {
    const { createSyncEngine } = await import('/src/services/syncOperations.ts');
    const { idbGet, idbSet } = await import('/src/db/idb.ts');
    const { restoreSignedBackup } = await import('/src/db/backup.ts');
    const source = await idbGet('recovery-source', true);
    const restored = await restoreSignedBackup(await idbGet('recovery-backup', true));
    if (!restored.ok) throw new Error('Backup restore failed');
    await idbSet('isolated-restore-target', restored.state, true);
    let writes = 0;
    let envelope = null;
    const transport = { read: async () => ({ envelope, etag: null, isLegacy: false }), write: async value => { writes += 1; envelope = value; } };
    const engine = createSyncEngine(localStorage, transport, { deviceId: 'isolated-browser' });
    await engine.ready();
    const persistedQueue = engine.getState().queue.length;
    const firstFlush = await engine.flush();
    engine.enqueueSnapshot(source);
    await engine.flush();
    const target = await idbGet('isolated-restore-target', true);
    return { persistedQueue, firstFlush: firstFlush.kind, writes, equal: JSON.stringify(target) === JSON.stringify(source), remoteEqual: JSON.stringify(envelope.state) === JSON.stringify(source), pending: engine.getState().queue.length };
  });
  assert.deepEqual(second, { persistedQueue: 1, firstFlush: 'synced', writes: 1, equal: true, remoteEqual: true, pending: 0 });
  await context.close();
  console.log('Browser recovery passed: real IndexedDB, page restart, isolated backup restore, one reconnect write, synthetic posted sale preserved.');
} finally {
  await browser?.close();
  await server.close();
}
