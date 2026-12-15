import assert from 'node:assert/strict';
import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';

const mode = process.env.PHASE07_1_MODE === 'after' ? 'after' : 'before';
const outDir = path.resolve(process.env.PHASE07_1_OUT_DIR || 'docs/phase-07.1-2026-12-13');
const shotsDir = path.join(outDir, 'screenshots', mode);

const fixtures = {
  AuthContext: `
    export const AuthProvider = ({children}) => children;
    const params = new URLSearchParams(location.search);
    const role = params.get('role') || 'owner';
    const actorMap = {
      owner: { id: 'user-owner', name: 'خالد السبيعي', email: 'owner@synthetic.local', isActive: true, role: 'owner' },
      cashier: { id: 'user-cashier', name: 'سارة الكاشير', email: 'cashier@synthetic.local', isActive: true, role: 'cashier' },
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
        if (role === 'cashier') return ['dashboard', 'sales', 'customers', 'returns'].includes(mod) && ['view', 'create'].includes(action);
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
    name: 'phase07-1-isolated',
    enforce: 'pre',
    transform(code, id) {
      for (const [name, source] of Object.entries(fixtures)) {
        if (id.endsWith('/context/' + name + '.tsx')) return { code: source, map: null };
      }
      if (id.endsWith('/services/auth.ts')) {
        return {
          code: code
            .replace(/export async function getCurrentUser\([\s\S]*?\n\}/, 'export async function getCurrentUser(){return {id:"user-owner",name:"خالد السبيعي",email:"owner@synthetic.local",role:"owner",isActive:true}}')
            .replace(/export async function listAccounts\([\s\S]*?\n\}/, 'export async function listAccounts(){return []}')
            .replace(/export async function verifyManagerOverride\([\s\S]*?\n\}/, 'export async function verifyManagerOverride(){return {ok:true,approverName:"Manager"}}'),
          map: null,
        };
      }
    },
  }],
  optimizeDeps: {
    include: ['jspdf', 'js-sha256', 'qrcode'],
  },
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
  page.setDefaultTimeout(25000);

  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(`${base}/e2e/recovery-harness.html`);
  await page.evaluate(async () => {
    const harness = await import('/src/test-utils/phase00BaselineHarness.ts');
    const { idbSet } = await import('/src/db/idb.ts');
    const { getDefaultInvoiceDesign } = await import('/src/db/index.ts');
    const data = harness.createPhase00CompanyState({ companyId: 'company-a' });
    data.invoiceDesign = getDefaultInvoiceDesign();
    data.company.name = 'Al-Madar Modern Trading Co.';
    data.company.nameAr = 'شركة المدار للتجارة الحديثة';
    data.company.address = 'الرياض — حي العليا، طريق الملك فهد';
    data.company.phone = '0114829000';
    data.company.commercialRegistration = '1010482910';
    data.company.taxId = '310482910400003';
    data.company.vatRate = 0.15;
    data.company.currency = 'SAR';
    data.company.currencySymbol = 'ر.س';

    data.customers[0].name = 'Al-Ufuq Services & Supplies Est.';
    data.customers[0].nameAr = 'مؤسسة الأفق للخدمات والتجهيزات';
    data.customers[0].phone = '0554128900';
    data.customers[0].address = 'جدة — حي الروضة، شارع الأمير سلطان';
    data.customers[0].taxId = '300194827100003';
    data.customers[0].code = 'CUST-1042';
    data.customers[0].balance = 7300;

    data.items[0].barcode = 'PRD-1042';
    data.items[0].name = 'All-in-One Touchscreen POS Terminal';
    data.items[0].nameAr = 'جهاز نقطة بيع متكامل بشاشة لمس';
    data.items[0].unit = 'جهاز';
    data.items[1].barcode = 'PRD-2085';
    data.items[1].name = 'High-Speed Thermal Receipt Printer (80mm)';
    data.items[1].nameAr = 'طابعة فواتير حرارية سريعة (80 مم)';
    data.items[1].unit = 'قطعة';

    data.salesInvoices = [
      {
        id: 'sale-ref-1',
        invoiceNumber: 'INV-2026-0418',
        warehouseId: 'wh-main',
        branchId: 'branch-main',
        customerId: data.customers[0].id,
        customerName: 'مؤسسة الأفق للخدمات والتجهيزات',
        items: [
          { itemId: 'item-standard-a', itemName: 'All-in-One Touchscreen POS Terminal', barcode: 'PRD-1042', unit: 'جهاز', unitDetail: 'ضمان سنتين', quantity: 2, unitPrice: 3200, discount: 400, total: 6000 },
          { itemId: 'item-weight-a', itemName: 'High-Speed Thermal Receipt Printer (80mm)', barcode: 'PRD-2085', unit: 'قطعة', unitDetail: 'USB + شبكة', quantity: 3, unitPrice: 650, discount: 0, total: 1950 },
          { itemId: 'item-roll-a', itemName: 'Thermal Paper Rolls (Box of 50)', barcode: 'SUP-0410', unit: 'كرتون', quantity: 10, unitPrice: 120, discount: 100, total: 1100 },
          { itemId: 'item-srv-a', itemName: 'Installation, Setup & Staff Training', barcode: 'SRV-9001', unit: 'خدمة شاملة', quantity: 1, unitPrice: 950, discount: 0, total: 950 },
        ],
        subtotal: 10500,
        discount: 500,
        taxRate: 0.15,
        taxableAmount: 10000,
        taxAmount: 1500,
        pricesIncludeVat: false,
        total: 11500,
        paid: 5000,
        paidAtIssue: 5000,
        remaining: 6500,
        previousBalance: 2300,
        advanceApplied: 1500,
        downPayment: 5000,
        netAmount: 7300,
        paymentMethod: 'cash',
        paymentStatus: 'partial',
        lifecycleStatus: 'posted',
        dueDate: '2027-01-11',
        businessDate: '2026-12-12',
        createdAt: '2026-12-12T12:45:00.000Z',
        postedAt: '2026-12-12T12:45:00.000Z',
        createdBy: 'خالد السبيعي',
        createdById: 'user-owner',
        extraCharges: [],
        notes: '',
        tenders: [
          { id: 'tnd-issue-1', accountId: 'acc-safe', accountName: 'Main Safe', method: 'cash', amount: 5000, createdAt: '2026-12-12T12:45:00.000Z', createdBy: 'خالد السبيعي' },
        ],
      },
      {
        id: 'sale-draft-newer',
        invoiceNumber: 'INV-2026-0419-DRAFT',
        warehouseId: 'wh-main',
        branchId: 'branch-main',
        customerId: data.customers[0].id,
        customerName: 'مؤسسة الأفق للخدمات والتجهيزات',
        items: [
          { itemId: 'item-standard-a', itemName: 'مسودة أحدث يجب ألا تُختار لطباعة آخر فاتورة', quantity: 1, unitPrice: 100, discount: 0, total: 100 },
        ],
        subtotal: 100, discount: 0, taxRate: 0, taxAmount: 0, total: 100,
        paid: 0, remaining: 100, previousBalance: 7300, paymentMethod: 'credit', paymentStatus: 'credit',
        lifecycleStatus: 'draft', businessDate: '2026-12-13', createdAt: '2026-12-13T10:00:00.000Z',
        createdBy: 'خالد السبيعي', createdById: 'user-owner', extraCharges: [], notes: '',
      },
    ];
    data.items.push(
      { ...data.items[0], id: 'item-roll-a', barcode: 'SUP-0410', name: 'Thermal Paper Rolls (Box of 50)', nameAr: 'رول ورق حراري للفواتير (كرتون 50 حبة)', unit: 'كرتون' },
      { ...data.items[0], id: 'item-srv-a', barcode: 'SRV-9001', name: 'Installation, Setup & Staff Training', nameAr: 'خدمة التركيب والربط وتدريب فريق العمل', unit: 'خدمة شاملة' },
    );

    data.paymentAllocations = [
      {
        id: 'alloc-ref-1',
        voucherRef: 'RV-2026-088',
        partyType: 'customer',
        partyId: data.customers[0].id,
        invoiceId: 'sale-ref-1',
        amount: 1000,
        createdAt: '2026-12-13T09:00:00.000Z',
        createdBy: 'خالد السبيعي',
      },
    ];

    data.returns = [
      {
        id: 'ret-ref-1',
        returnNumber: 'RET-2026-001',
        originalInvoiceId: 'sale-ref-1',
        originalInvoiceNumber: 'INV-2026-0418',
        customerId: data.customers[0].id,
        customerName: 'مؤسسة الأفق للخدمات والتجهيزات',
        warehouseId: 'wh-main',
        branchId: 'branch-main',
        items: [
          { itemId: 'item-weight-a', itemName: 'طابعة فواتير حرارية سريعة (80 مم)', quantity: 1, unitPrice: 650, discount: 0, total: 650 },
        ],
        total: 650,
        taxAmount: 0,
        refund: 0,
        notes: 'مرتجع وحدة واحدة للعميل',
        businessDate: '2026-12-13',
        createdAt: '2026-12-13T09:30:00.000Z',
        createdBy: 'خالد السبيعي',
      },
    ];

    data.suppliers = [
      {
        id: 'sup-ref-1',
        code: 'SUP-301',
        name: 'Gulf Electronics Supply Co.',
        nameAr: 'شركة الخليج لتوريد الإلكترونيات',
        phone: '0112233445',
        email: 'supply@gulf.local',
        address: 'الدمام — المنطقة الصناعية الثانية',
        taxId: '310998877600003',
        balance: 4200,
        isActive: true,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    data.purchaseInvoices = [
      {
        id: 'pur-ref-1',
        invoiceNumber: 'PUR-2026-0102',
        supplierId: 'sup-ref-1',
        supplierName: 'شركة الخليج لتوريد الإلكترونيات',
        warehouseId: 'wh-main',
        branchId: 'branch-main',
        items: [
          { itemId: 'item-standard-a', itemName: 'جهاز نقطة بيع متكامل بشاشة لمس', quantity: 5, unitPrice: 2000, discount: 0, total: 10000 },
        ],
        subtotal: 10000,
        discount: 0,
        shippingCost: 250,
        taxRate: 0.15,
        taxableAmount: 10000,
        taxAmount: 1500,
        pricesIncludeVat: false,
        total: 11750,
        paid: 7550,
        paidAtIssue: 7550,
        remaining: 4200,
        previousBalance: 1500,
        paymentStatus: 'partial',
        lifecycleStatus: 'posted',
        businessDate: '2026-12-11',
        createdAt: '2026-12-11T08:30:00.000Z',
        createdBy: 'خالد السبيعي',
        extraCharges: [],
        notes: 'توريد دفعة ديسمبر',
      },
    ];

    await idbSet('state:local', data, true);
  });

  const openApp = async (lang, theme, w = 1280, h = 800) => {
    await page.setViewport({ width: w, height: h });
    await page.goto(`${base}/e2e/recovery-harness.html`);
    await page.evaluate(({ l, th }) => {
      localStorage.setItem('i18nextLng', l);
      localStorage.setItem('theme', th);
    }, { l: lang, th: theme });
    await page.goto(`${base}/`, { waitUntil: 'networkidle0' });
    await page.waitForSelector('aside nav button');
  };

  const clickNav = async (arText, enText, isAr) => {
    await page.evaluate((txt) => {
      const btn = [...document.querySelectorAll('aside button')].find(b => (b.textContent || '').includes(txt));
      if (!btn) throw new Error('Nav button not found: ' + txt);
      btn.click();
    }, isAr ? arText : enText);
  };

  const openSaleInvoiceModal = async (lang, theme, w = 1280, h = 800) => {
    await openApp(lang, theme, w, h);
    await clickNav('المبيعات', 'Sales', lang === 'ar');
    await page.waitForSelector('#pos-search-input');
    await page.evaluate(isAr => {
      const btn = [...document.querySelectorAll('main button')].find(b => (b.textContent || '').includes(isAr ? 'الفواتير' : 'Invoices'));
      if (btn) btn.click();
    }, lang === 'ar');
    await page.waitForFunction(() => document.body.innerText.includes('INV-2026-0418'));
    await page.evaluate(() => {
      const rows = [...document.querySelectorAll('tbody tr')];
      const targetRow = rows.find(r => (r.textContent || '').includes('INV-2026-0418'));
      const btn = targetRow?.querySelector('button[aria-label="الفاتورة"], button[aria-label="Invoice"]');
      if (btn) btn.click();
    });
    await page.waitForSelector('[role="dialog"] .invoice-sheet');
    await page.evaluate(() => document.fonts.ready);
    await new Promise(r => setTimeout(r, 250));
  };

  // 1. Capture 4 core AR/EN x Light/Dark screenshots
  for (const shot of [
    { lang: 'ar', theme: 'light', file: 'invoice-view-ar-light-1280x800.png' },
    { lang: 'ar', theme: 'dark', file: 'invoice-view-ar-dark-1280x800.png' },
    { lang: 'en', theme: 'light', file: 'invoice-view-en-light-1280x800.png' },
    { lang: 'en', theme: 'dark', file: 'invoice-view-en-dark-1280x800.png' },
  ]) {
    await openSaleInvoiceModal(shot.lang, shot.theme);
    const checks = await page.evaluate(() => {
      const sheet = document.querySelector('[role="dialog"] .invoice-sheet');
      const bg = sheet ? getComputedStyle(sheet).backgroundColor : '';
      const overflow = document.documentElement.scrollWidth > window.innerWidth;
      const finalBal = document.querySelector('[data-testid="invoice-final-balance"]')?.textContent?.trim() || '';
      return { bg, overflow, finalBal };
    });
    assert.equal(checks.overflow, false, `Overflow on ${shot.file}`);
    if (mode === 'after') {
      assert.equal(checks.bg, 'rgb(255, 255, 255)', `Paper must remain pure white even in dark mode (${shot.file})`);
      assert.ok(checks.finalBal.includes('7,300.00'), `Expected 7,300.00 final balance on ${shot.file}, got ${checks.finalBal}`);
    }
    await page.screenshot({ path: path.join(shotsDir, shot.file), fullPage: false });
  }

  const summary = {
    mode,
    checks: {},
    pdfMetrics: {},
    blockedExternal: 0,
    pageErrors: 0,
  };

  if (mode === 'after') {
    // 2. Minimum viewport 1024x680 check
    await openSaleInvoiceModal('ar', 'light', 1024, 680);
    const overflow1024 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow1024, false, 'No horizontal overflow at 1024x680');
    await page.screenshot({ path: path.join(shotsDir, 'invoice-view-ar-light-1024x680.png'), fullPage: false });

    // 3. Original Copy vs Updated Statement toggle + T28 Print Error & Escape Focus Restore
    await openSaleInvoiceModal('ar', 'light', 1280, 800);
    const origFromSalesTab = await page.evaluate(() => document.querySelector('[data-testid="invoice-final-balance"]')?.textContent?.trim() || '');
    await page.click('[data-testid="invoice-mode-statement"]');
    await page.waitForSelector('[data-testid="invoice-banner-statement"]');
    await new Promise(r => setTimeout(r, 200));
    const stmtText = await page.evaluate(() => document.querySelector('[data-testid="universal-invoice-document"]')?.textContent || '');
    assert.ok(stmtText.includes('RV-2026-088'), 'Updated statement must list linked receipt voucher RV-2026-088');
    assert.ok(stmtText.includes('RET-2026-001'), 'Updated statement must list linked return RET-2026-001');
    await page.screenshot({ path: path.join(shotsDir, 'invoice-statement-ar-light-1280x800.png'), fullPage: false });

    // Switch back to Original Copy and test T28: printer throws error -> recoverable, no duplicate invoice, Escape restores focus
    await page.click('[data-testid="invoice-mode-original"]');
    await page.evaluate(() => {
      // Tauri assigns a nonce to the initial stylesheet in a packaged build.
      const style = document.createElement('style');
      style.setAttribute('nonce', 'print-test');
      document.head.appendChild(style);
      const csp = document.createElement('meta');
      csp.httpEquiv = 'Content-Security-Policy';
      csp.content = "style-src 'self' 'unsafe-inline' 'nonce-print-test'";
      document.head.appendChild(csp);
      window.__printCalls = 0;
      window.print = () => {
        window.__printCalls += 1;
        throw new Error('Simulated printer offline');
      };
    });
    await page.click('[data-testid="invoice-print-btn"]');
    await page.waitForSelector('#document-print-preview');
    const previewVisible = await page.evaluate(() => {
      const host = document.getElementById('document-print-preview');
      const close = host.shadowRoot.querySelector('[data-action=close]').getBoundingClientRect();
      return {
        position: getComputedStyle(host).position,
        onTop: document.elementFromPoint(close.x + close.width / 2, close.y + close.height / 2) === host,
        layout: getComputedStyle(host.shadowRoot.querySelector('.invoice-page')).display,
        inset: getComputedStyle(host.shadowRoot.querySelector('.invoice-page')).paddingTop,
      };
    });
    assert.deepEqual(previewVisible, { position: 'fixed', onTop: true, layout: 'flex', inset: '24px' });
    const previewDiag = await page.evaluate(async () => {
      const host = document.getElementById('document-print-preview');
      const sr = host?.shadowRoot;
      const printBtn = sr?.querySelector('button[data-action="print"]');
      const savePdfBtn = sr?.querySelector('button[data-action="save-pdf"]');
      if (printBtn) printBtn.click();
      await new Promise(r => setTimeout(r, 120));
      const hintText = sr?.querySelector('.hint')?.textContent || '';
      const stillEnabled = printBtn ? !printBtn.disabled : false;
      const paperText = sr?.querySelector('.paper')?.textContent || '';
      return {
        hasSavePdfBtn: Boolean(savePdfBtn),
        printCalls: window.__printCalls,
        hintText,
        stillEnabled,
        has7300: paperText.includes('7,300.00'),
      };
    });
    assert.equal(previewDiag.hasSavePdfBtn, true, 'Print preview must expose direct Save PDF button');
    assert.equal(previewDiag.printCalls, 1, 'Print button invoked printer once');
    assert.equal(previewDiag.stillEnabled, true, 'Print button re-enables after printer error for retry');
    assert.ok(previewDiag.hintText.includes('تعذر'), `Expected Arabic error hint, got: ${previewDiag.hintText}`);
    assert.equal(previewDiag.has7300, true, 'Print preview HTML matches 7,300.00');

    // Escape closes print preview cleanly and returns focus to InvoiceView print button
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('document-print-preview'));
    assert.equal(await page.evaluate(() => document.getElementById('root').inert), false);
    const focusAfterPrintClose = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
    assert.equal(focusAfterPrintClose, 'invoice-print-btn', 'Escape from print preview restores focus to trigger button');

    // Open again and hit-test the real close button with the mouse.
    await page.click('[data-testid="invoice-print-btn"]');
    const closePoint = await page.evaluate(() => {
      const close = document.querySelector('#document-print-preview').shadowRoot.querySelector('[data-action=close]');
      const box = close.getBoundingClientRect();
      return [box.x + box.width / 2, box.y + box.height / 2];
    });
    await page.mouse.click(...closePoint);
    assert.equal(await page.evaluate(() => !document.querySelector('#document-print-preview') && !document.getElementById('root').inert), true);

    // Escape closes InvoiceView cleanly
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="invoice-view-modal"]'));
    summary.checks.t28PrintErrorAndFocus = true;

    // 4. Verify "Print Last Invoice" picks POSTED INV-2026-0418 (ignoring newer DRAFT) and matches exact totals
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('main button')].find(b => (b.textContent || '').includes('طباعة آخر فاتورة'));
      if (!btn) throw new Error('Print Last Invoice button missing');
      btn.click();
    });
    await page.waitForSelector('#document-print-preview');
    const lastInvPreviewText = await page.evaluate(() => document.getElementById('document-print-preview')?.shadowRoot?.querySelector('.paper')?.textContent || '');
    assert.ok(lastInvPreviewText.includes('INV-2026-0418'), 'Print Last Invoice must pick newest POSTED invoice INV-2026-0418');
    assert.ok(!lastInvPreviewText.includes('INV-2026-0419-DRAFT'), 'Print Last Invoice must exclude drafts');
    assert.ok(lastInvPreviewText.includes('7,300.00'), 'Print Last Invoice total must match InvoiceView');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('document-print-preview'));
    summary.checks.printLastInvoiceExcludesDraft = true;

    // 5. Verify 3rd entry path: Customer Account Statement -> InvoiceView produces IDENTICAL 7,300.00
    await clickNav('العملاء', 'Customers', true);
    await page.waitForFunction(() => document.body.innerText.includes('مؤسسة الأفق') || document.body.innerText.includes('Al-Ufuq'));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('main button')].find(b => {
        const label = (b.getAttribute('aria-label') || '') + (b.getAttribute('title') || '') + (b.textContent || '');
        return label.includes('كشف') || label.includes('الحساب') || label.includes('Statement');
      });
      if (btn) btn.click();
    });
    await page.waitForFunction(() => document.body.innerText.includes('INV-2026-0418'));
    await page.evaluate(() => {
      const btn = document.querySelector('button[aria-label="عرض الفاتورة"], button[aria-label="View invoice"]');
      if (btn) btn.click();
    });
    await page.waitForSelector('[data-testid="invoice-final-balance"]');
    const origFromCustomerStmt = await page.evaluate(() => document.querySelector('[data-testid="invoice-final-balance"]')?.textContent?.trim() || '');
    assert.equal(origFromCustomerStmt, origFromSalesTab, 'Customer Statement path and Sales Invoices path must produce identical Original Copy total');
    await page.keyboard.press('Escape');
    summary.checks.threePathsParity = true;

    // 6. Verify Purchase Invoice & Return Invoice via UI (T26)
    await clickNav('المشتريات', 'Purchases', true);
    await page.waitForFunction(() => document.body.innerText.includes('PUR-2026-0102'));
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('tbody tr')].find(r => (r.textContent || '').includes('PUR-2026-0102'));
      const btn = row?.querySelector('button[aria-label="عرض الفاتورة"], button[aria-label="View invoice"]');
      if (!btn) throw new Error('Purchase View Invoice button not found');
      btn.click();
    });
    await page.waitForSelector('[data-testid="universal-invoice-document"]');
    const purText = await page.evaluate(() => document.querySelector('[data-testid="universal-invoice-document"]')?.textContent || '');
    assert.ok(purText.includes('بيانات المورد'), 'Purchase invoice must display Supplier section');
    assert.ok(!purText.includes('بيانات العميل'), 'Purchase invoice must NEVER display Customer label');
    // Clear any transient error toast from the simulated printer check before capturing clean Purchase/Return shots
    await page.evaluate(() => {
      document.querySelectorAll('[data-sonner-toast] button').forEach(b => b.click());
    });
    await new Promise(r => setTimeout(r, 200));
    await page.screenshot({ path: path.join(shotsDir, 'invoice-purchase-ar-light-1280x800.png'), fullPage: false });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="invoice-view-modal"]'));

    await clickNav('المرتجعات', 'Returns', true);
    await page.waitForFunction(() => document.body.innerText.includes('RET-2026-001'));
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('tbody tr')].find(r => (r.textContent || '').includes('RET-2026-001'));
      const btn = row?.querySelector('button[aria-label="الفاتورة"], button[aria-label="Invoice"]');
      if (btn) btn.click();
    });
    await page.waitForSelector('[data-testid="universal-invoice-document"]');
    const retText = await page.evaluate(() => document.querySelector('[data-testid="universal-invoice-document"]')?.textContent || '');
    assert.ok(retText.includes('فاتورة مرتجع') && retText.includes('INV-2026-0418'), 'Return invoice must show return title & original invoice ref');
    await page.screenshot({ path: path.join(shotsDir, 'invoice-return-ar-light-1280x800.png'), fullPage: false });
    await page.keyboard.press('Escape');
    summary.checks.purchaseAndReturnUi = true;

    // 7. Real Browser Offline PDF Generation + pdfjs-dist Visual Rendering Verification (AR, EN, 16-item + QR, 100-item perf)
    const pdfResults = await page.evaluate(async () => {
      const { idbGet } = await import('/src/db/idb.ts');
      const { buildUnifiedInvoiceModel } = await import('/src/components/invoice/invoiceModel.ts');
      const { generateInvoicePdf } = await import('/src/components/invoice/invoicePdf.ts');
      const { createInvoiceQrImage } = await import('/src/components/invoice/invoiceQr.ts');
      const pdfjs = await import('/node_modules/pdfjs-dist/legacy/build/pdf.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = `${location.origin}/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs`;

      const data = await idbGet('state:local');
      const refSale = data.salesInvoices[0];
      const qrData = await createInvoiceQrImage('https://fatora.example.invalid/inv/demo-phase07-1');

      const renderPdfPageToPng = async (bytes, pageNum) => {
        const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
        try {
          const p = await doc.getPage(pageNum);
          const vp = p.getViewport({ scale: 1.5 });
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(vp.width);
          canvas.height = Math.round(vp.height);
          const ctx = canvas.getContext('2d');
          await p.render({ canvasContext: ctx, viewport: vp }).promise;
          const png = canvas.toDataURL('image/png');
          canvas.width = 0;
          canvas.height = 0;
          return { png, numPages: doc.numPages };
        } finally {
          await doc.destroy();
        }
      };

      // AR 4-item reference invoice with real QR
      const arModel = buildUnifiedInvoiceModel(data, refSale, 'sale', { mode: 'original', isRTL: true, qrImageData: qrData });
      const tAr0 = performance.now();
      const arPdf = await generateInvoicePdf(arModel, data.company, data.invoiceDesign, 'sale', true);
      const arMs = Math.round(performance.now() - tAr0);
      const arPage1 = await renderPdfPageToPng(arPdf.bytes, 1);

      // EN 4-item reference invoice with real QR
      const enModel = buildUnifiedInvoiceModel(data, refSale, 'sale', { mode: 'original', isRTL: false, qrImageData: qrData });
      const enPdf = await generateInvoicePdf(enModel, data.company, data.invoiceDesign, 'sale', false);
      const enPage1 = await renderPdfPageToPng(enPdf.bytes, 1);

      // 16-item multi-page AR invoice with very long product name & multiple charges
      const items16 = Array.from({ length: 16 }, (_, i) => ({
        itemId: `IT-${i + 1}`,
        barcode: `SKU-${String(i + 1).padStart(4, '0')}`,
        unit: 'قطعة',
        itemName: i === 0
          ? 'جهاز نقطة بيع متكامل بشاشة لمس مزدوجة عالية الدقة مع قارئ باركود مدمج وضمان شامل لمدة ثلاث سنوات شاملة الصيانة والتدريب الميداني'
          : `منتج تجريبي متعدد الصفحات رقم ${i + 1}`,
        quantity: i + 1,
        unitPrice: 125,
        discount: i % 2 === 0 ? 15 : 0,
        total: (i + 1) * 125 - (i % 2 === 0 ? 15 : 0),
      }));
      const sale16 = {
        ...refSale,
        id: 'sale-16',
        invoiceNumber: 'INV-2026-MULTI-16',
        items: items16,
        subtotal: items16.reduce((s, it) => s + it.unitPrice * it.quantity, 0),
        discount: items16.reduce((s, it) => s + it.discount, 0),
        extraCharges: [
          { id: 'c1', description: 'شحن سريع', amount: 120 },
          { id: 'c2', description: 'تركيب وتهيئة', amount: 250 },
        ],
        taxAmount: 2400,
        total: 19500,
        paid: 5000,
        paidAtIssue: 5000,
        advanceApplied: 0,
      };
      const m16 = buildUnifiedInvoiceModel(data, sale16, 'sale', { mode: 'original', isRTL: true, qrImageData: qrData });
      const pdf16 = await generateInvoicePdf(m16, data.company, data.invoiceDesign, 'sale', true);
      const p16First = await renderPdfPageToPng(pdf16.bytes, 1);
      const p16Last = await renderPdfPageToPng(pdf16.bytes, pdf16.pageCount);

      // 100-item stress timing test
      const items100 = Array.from({ length: 100 }, (_, i) => ({
        itemId: `BULK-${i + 1}`,
        barcode: `B-${String(i + 1).padStart(4, '0')}`,
        unit: 'حبة',
        itemName: `صنف جملة قياسي رقم ${i + 1}`,
        quantity: 2,
        unitPrice: 50,
        discount: 0,
        total: 100,
      }));
      const sale100 = { ...refSale, id: 'sale-100', invoiceNumber: 'INV-2026-BULK-100', items: items100, subtotal: 10000, discount: 0, taxAmount: 1500, total: 11500, paid: 11500, paidAtIssue: 11500, advanceApplied: 0 };
      const m100 = buildUnifiedInvoiceModel(data, sale100, 'sale', { mode: 'original', isRTL: true });
      const t100 = performance.now();
      const pdf100 = await generateInvoicePdf(m100, data.company, data.invoiceDesign, 'sale', true);
      const ms100 = Math.round(performance.now() - t100);

      // Also build print HTML for printBackground=false test
      const { buildInvoicePrintHtml } = await import('/src/components/invoice/invoicePrint.ts');
      const printHtmlAr = buildInvoicePrintHtml(arModel, data.company, data.invoiceDesign, 'sale', true);

      return {
        ar: { renderer: arPdf.renderer, pageCount: arPdf.pageCount, byteLength: arPdf.bytes.length, sha256: arPdf.sha256, ms: arMs, png: arPage1.png, pdfjsPages: arPage1.numPages },
        en: { renderer: enPdf.renderer, pageCount: enPdf.pageCount, byteLength: enPdf.bytes.length, sha256: enPdf.sha256, png: enPage1.png, pdfjsPages: enPage1.numPages },
        multi16: { renderer: pdf16.renderer, pageCount: pdf16.pageCount, byteLength: pdf16.bytes.length, firstPng: p16First.png, lastPng: p16Last.png, pdfjsPages: p16First.numPages },
        bulk100: { renderer: pdf100.renderer, pageCount: pdf100.pageCount, byteLength: pdf100.bytes.length, ms: ms100 },
        printHtmlAr,
      };
    });

    assert.equal(pdfResults.ar.renderer, 'canvas-a4', 'Browser must use high-DPI canvas-a4 PDF renderer');
    assert.equal(pdfResults.ar.pageCount, 1);
    assert.equal(pdfResults.ar.pdfjsPages, 1);
    assert.equal(pdfResults.en.pageCount, 1);
    assert.ok(pdfResults.multi16.pageCount >= 2, `16-item invoice should span >= 2 pages, got ${pdfResults.multi16.pageCount}`);
    assert.equal(pdfResults.multi16.pageCount, pdfResults.multi16.pdfjsPages);
    assert.ok(pdfResults.bulk100.pageCount >= 5, `100-item invoice should paginate cleanly across >= 5 pages, got ${pdfResults.bulk100.pageCount}`);

    const saveDataUrl = async (dataUrl, fileName) => {
      const b64 = dataUrl.replace(/^data:image\/png;base64,/, '');
      await writeFile(path.join(shotsDir, fileName), Buffer.from(b64, 'base64'));
    };
    await saveDataUrl(pdfResults.ar.png, 'pdf-ar-reference-p1.png');
    await saveDataUrl(pdfResults.en.png, 'pdf-en-reference-p1.png');
    await saveDataUrl(pdfResults.multi16.firstPng, 'pdf-ar-16items-p1.png');
    await saveDataUrl(pdfResults.multi16.lastPng, 'pdf-ar-16items-last.png');

    // 8. Verify HTML Print with printBackground: false (§8.1 item 6 — white text must NOT vanish!)
    const printPage = await context.newPage();
    await printPage.setContent(pdfResults.printHtmlAr, { waitUntil: 'networkidle0' });
    const noBgPdfBytes = await printPage.pdf({ format: 'A4', printBackground: false });
    await printPage.close();
    const noBgMeta = await page.evaluate(async (bytesArr) => {
      const pdfjs = await import('/node_modules/pdfjs-dist/legacy/build/pdf.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = `${location.origin}/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs`;
      const doc = await pdfjs.getDocument({ data: new Uint8Array(bytesArr) }).promise;
      try {
        const p = await doc.getPage(1);
        const vp = p.getViewport({ scale: 1.5 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        await p.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
        return { png: canvas.toDataURL('image/png'), numPages: doc.numPages };
      } finally {
        await doc.destroy();
      }
    }, Array.from(noBgPdfBytes));
    assert.equal(noBgMeta.numPages, 1, `4-item reference print HTML must fit cleanly on 1 A4 page (got ${noBgMeta.numPages})`);
    await saveDataUrl(noBgMeta.png, 'print-nobg-ar-p1.png');

    // Exercise the real shadow-root print overlay, including the desktop style policy.
    const plannedPages = await page.evaluate(async () => {
      const { createDesignerSampleInvoice } = await import('/src/components/invoice/invoiceDesignSchema.ts');
      const { buildInvoicePrintHtml, printInvoice } = await import('/src/components/invoice/invoicePrint.ts');
      const { getDefaultInvoiceDesign, getDefaultState } = await import('/src/db/index.ts');
      const company = getDefaultState().company;
      const sample = createDesignerSampleInvoice(company, 'sale', 'long', true);
      printInvoice(buildInvoicePrintHtml(sample, company, getDefaultInvoiceDesign(), 'sale', true));
      await document.fonts.ready;
      const preview = document.getElementById('document-print-preview').shadowRoot;
      return {
        pages: preview.querySelectorAll('.invoice-page').length,
        rows: preview.querySelectorAll('.items-table tbody tr').length,
        marks: preview.querySelectorAll('.sample-watermark').length,
      };
    });
    assert.equal(plannedPages.rows, 18);
    assert.equal(plannedPages.marks, plannedPages.pages);
    const longPrint = await page.pdf({ format: 'A4', preferCSSPageSize: true, printBackground: true });
    const printedPages = await page.evaluate(async bytes => {
      const pdfjs = await import('/node_modules/pdfjs-dist/legacy/build/pdf.mjs');
      const pdf = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
      try {
        return pdf.numPages;
      } finally {
        await pdf.destroy();
      }
    }, Array.from(longPrint));
    assert.equal(printedPages, plannedPages.pages, 'The footer must not spill onto its own sheet');
    await page.keyboard.press('Escape');

    summary.pdfMetrics = {
      multi18Print: { pages: printedPages, bytes: longPrint.length },
      arRef: { pages: pdfResults.ar.pageCount, bytes: pdfResults.ar.byteLength, ms: pdfResults.ar.ms, sha256: pdfResults.ar.sha256 },
      enRef: { pages: pdfResults.en.pageCount, bytes: pdfResults.en.byteLength, sha256: pdfResults.en.sha256 },
      multi16: { pages: pdfResults.multi16.pageCount, bytes: pdfResults.multi16.byteLength },
      bulk100: { pages: pdfResults.bulk100.pageCount, bytes: pdfResults.bulk100.byteLength, ms: pdfResults.bulk100.ms },
      printNoBgPdfBytes: noBgPdfBytes.length,
    };
  }

  assert.equal(blockedExternal.length, 0, `Blocked external requests: ${blockedExternal.join(', ')}`);
  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join(' | ')}`);
  summary.blockedExternal = blockedExternal.length;
  summary.pageErrors = pageErrors.length;

  await writeFile(
    path.join(outDir, `phase07-1-${mode}-summary.json`),
    JSON.stringify(summary, null, 2),
  );
  console.log(`Phase 07.1 (${mode}) verification passed cleanly.`, JSON.stringify(summary.pdfMetrics || {}));
} finally {
  if (browser) await browser.close();
  await server.close();
}
