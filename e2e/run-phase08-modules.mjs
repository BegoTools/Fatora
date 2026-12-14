import assert from 'node:assert/strict';
import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';

const mode = process.env.PHASE08_MODE === 'after' ? 'after' : 'before';
const outDir = path.resolve(process.env.PHASE08_OUT_DIR || 'docs/phase-08-2026-12-14');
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
      inventory_viewer: { id: 'user-inv', name: 'عارض المخزون', email: 'inv@synthetic.local', isActive: true, role: 'warehouse' },
    };
    const user = actorMap[role] || actorMap.owner;
    const roles = [
      { id: 'owner', name: 'Owner', nameAr: 'المالك', isSystem: true, permissions: {} },
      { id: 'cashier', name: 'Cashier', nameAr: 'كاشير', isSystem: true, permissions: {} },
      { id: 'warehouse', name: 'Warehouse', nameAr: 'المخزن', isSystem: true, permissions: {} },
    ];
    export const useAuth = () => ({
      user,
      loading: false,
      isPasswordRecovery: false,
      isOwner: role === 'owner',
      currentRole: null,
      roles,
      reloadRoles: async () => {},
      can: (mod, action) => {
        if (role === 'owner') return true;
        if (role === 'cashier') {
          return (mod === 'dashboard' && action === 'view')
            || (mod === 'sales' && ['view', 'create'].includes(action))
            || (mod === 'returns' && ['view', 'create'].includes(action))
            || (mod === 'inventory' && action === 'view')
            || (mod === 'reports' && action === 'view');
        }
        if (role === 'inventory_viewer') {
          return ['dashboard', 'inventory', 'reports'].includes(mod) && action === 'view';
        }
        if (role === 'reader') {
          return ['dashboard', 'sales', 'customers', 'inventory', 'purchases', 'treasury', 'expenses', 'reports', 'hr', 'returns', 'exchange', 'settings'].includes(mod) && action === 'view';
        }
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
  LicenseContext: `
    export const LicenseProvider = ({children}) => children;
    const sampleInfo = {
      status: 'trial',
      isReadOnly: false,
      scope: 'device',
      isLifetime: false,
      expiryAt: '2026-12-28T00:00:00Z',
      customerName: 'Synthetic Demo Store',
      deviceFingerprint: 'FATORA-DEV-0088-9911-ABCD',
      keyCode: 'FTR-DEMO-0001-2026',
    };
    export const useLicense = () => ({
      info: sampleInfo,
      loading: false,
      teamId: 'team-synthetic-08',
      trialDaysLeft: 14,
      refresh: async () => {},
      activate: async (k) => k === 'FTR-VALID' ? { ok: true } : { ok: false, error: 'Invalid license key' },
      deactivate: () => {},
    });
  `,
  UpdateContext: `
    export const UpdateProvider = ({children}) => children;
    export const useUpdates = () => ({
      status: 'up_to_date',
      currentVersion: '1.0.11',
      platform: 'windows',
      arch: 'x64',
      channel: 'stable',
      installId: 'inst-synthetic-08',
      availableRelease: null,
      lastCheckedAt: '2026-12-14T02:00:00Z',
      lastErrorCode: null,
      activeIncidentRef: null,
      supportUrl: 'https://t.me/FatoraERP',
      supportContact: 'support@fatora-erp.local',
      pendingSupportIncidentRef: null,
      mandatoryBlocked: false,
      recoveryState: { status: 'idle' },
      checkForUpdates: async () => {},
      openWhatsNew: () => {},
      requestUpdateInstall: async () => {},
      clearPendingSupportIncidentRef: () => {},
    });
  `,
  'services/supportTickets': `
    export const SUPPORT_OUTBOX_KEY = 'fatora.support.tickets.outbox.v1';
    export function buildSanitizedSupportDiagnostics(input) {
      return {
        installId: input.installId || 'inst-synthetic-08',
        appVersion: input.appVersion || '1.0.11',
        platform: input.platform || 'windows-x64',
        channel: input.channel || 'stable',
      };
    }
    export async function listMySupportTickets() {
      return [
        {
          id: 'tkt-1',
          ticketRef: 'SUP-2026-0801',
          installId: 'inst-synthetic-08',
          teamId: 'team-synthetic-08',
          category: 'question',
          subject: 'استفسار حول ترحيل المخزون',
          description: 'اختبار تذكرة الدعم الفني المحلية',
          appVersion: '1.0.11',
          platform: 'windows-x64',
          channel: 'stable',
          incidentRef: null,
          diagnostics: {},
          status: 'open',
          createdAtUtc: '2026-12-14T01:00:00Z',
          lastMessageAt: '2026-12-14T01:10:00Z',
          unreadByUser: 0,
        },
      ];
    }
    export async function listAllSupportTicketsForAdmin() { return []; }
    export async function listSupportMessages() { return []; }
    export async function markSupportTicketRead() {}
    export async function getSupportUsageQuota() {
      return { ticketsToday: 1, maxTicketsPerDay: 10, messagesLastHour: 2, maxMessagesPerHour: 30, messagesToday: 2, maxMessagesPerDay: 100 };
    }
    export async function submitSupportTicket(input) {
      return {
        ok: true,
        delivered: true,
        ticket: {
          id: 'tkt-new',
          ticketRef: 'SUP-2026-0802',
          installId: 'inst-synthetic-08',
          teamId: null,
          category: input.category,
          subject: input.subject,
          description: input.description,
          appVersion: input.appVersion,
          platform: input.platform,
          channel: input.channel,
          incidentRef: null,
          diagnostics: {},
          status: 'open',
          createdAtUtc: '2026-12-14T02:00:00Z',
        },
      };
    }
    export async function sendSupportMessage(ticketRef, body) {
      return {
        ok: true,
        message: {
          id: 'msg-1',
          ticketId: ticketRef,
          ticketRef,
          senderType: 'user',
          senderUserId: 'user-owner',
          senderName: null,
          body,
          deliveredVia: 'in_app',
          createdAtUtc: '2026-12-14T02:05:00Z',
        },
      };
    }
    export async function adminUpdateSupportTicketStatus() { return true; }
    export function subscribeToSupportMessages() { return () => {}; }
  `,
};

const server = await createServer({
  plugins: [{
    name: 'phase08-isolated',
    enforce: 'pre',
    transform(code, id) {
      if (id.endsWith('/context/AuthContext.tsx')) return { code: fixtures.AuthContext, map: null };
      if (id.endsWith('/context/LicenseContext.tsx')) return { code: fixtures.LicenseContext, map: null };
      if (id.endsWith('/context/UpdateContext.tsx')) return { code: fixtures.UpdateContext, map: null };
      if (id.endsWith('/services/supportTickets.ts')) return { code: fixtures['services/supportTickets'], map: null };
      if (id.endsWith('/services/auth.ts')) {
        return {
          code: code
            .replace(/export async function getCurrentUser\([\s\S]*?\n\}/, 'export async function getCurrentUser(){const r=new URLSearchParams(location.search).get("role")||"owner";const m={owner:{id:"user-owner",name:"أحمد العتيبي",email:"owner@synthetic.local",isActive:true,role:"owner"},cashier:{id:"user-cashier",name:"سارة الكاشير",email:"cashier@synthetic.local",isActive:true,role:"cashier"},reader:{id:"user-reader",name:"قارئ التقارير",email:"reader@synthetic.local",isActive:true,role:"reader"},inventory_viewer:{id:"user-inv",name:"عارض المخزون",email:"inv@synthetic.local",isActive:true,role:"warehouse"}};return m[r]||m.owner}')
            .replace(/export async function listAccounts\([\s\S]*?\n\}/, 'export async function listAccounts(){return [{id:"user-owner",name:"أحمد العتيبي",email:"owner@synthetic.local",role:"owner",isActive:true},{id:"user-cashier",name:"سارة الكاشير",email:"cashier@synthetic.local",role:"cashier",isActive:true}]}')
            .replace(/export async function verifyManagerOverride\([\s\S]*?\n\}/, 'export async function verifyManagerOverride(){return {ok:true,approverName:"Manager fixture"}}'),
          map: null,
        };
      }
      if (id.endsWith('/services/ai/providers.ts')) {
        return {
          code: code
            .replace(/export async function getPlatformAdminStatus\([\s\S]*?\n\}/, 'export async function getPlatformAdminStatus(){return false}')
            .replace(/export async function refreshAIAssistantStatus\([\s\S]*?\n\}/, 'export async function refreshAIAssistantStatus(){return {available:false,visionAvailable:false}}'),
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
  page.setDefaultTimeout(20000);

  const seedState = async () => {
    await page.goto(`${base}/e2e/recovery-harness.html`);
    return await page.evaluate(async () => {
      const harness = await import('/src/test-utils/phase00BaselineHarness.ts');
      const { idbSet } = await import('/src/db/idb.ts');
      const { toLocalDateKey } = await import('/src/services/reporting.ts');
      const data = harness.createPhase00CompanyState({ companyId: 'company-a' });
      const now = new Date();
      const todayKey = toLocalDateKey(now);
      const yest = new Date(now);
      yest.setDate(now.getDate() - 1);
      const yestKey = toLocalDateKey(yest);
      const exp = new Date(now);
      exp.setDate(now.getDate() + 14);
      const expKey = toLocalDateKey(exp);

      data.company.name = 'Al-Madar Trading Co.';
      data.company.nameAr = 'شركة المدار للتجارة';
      data.company.vatRate = 0.15;
      data.company.currencySymbol = 'ر.س';
      data.company.address = 'الرياض — طريق الملك فهد';
      data.company.phone = '0114829000';
      data.company.email = 'info@almadar.local';

      data.categories = [
        { id: 'cat-a', name: 'Electronics', nameAr: 'إلكترونيات', parentId: null, color: '#00377D', createdAt: now.toISOString() },
        { id: 'cat-b', name: 'Accessories', nameAr: 'إكسسوارات', parentId: null, color: '#006C47', createdAt: now.toISOString() },
      ];
      data.items[0].categoryId = 'cat-a';
      data.items[0].stockQuantity = 18;
      data.items[0].minStockLevel = 5;
      data.items[0].stockByWarehouse = [
        { warehouseId: 'wh-main', quantity: 10 },
        { warehouseId: 'wh-branch', quantity: 8 },
      ];
      data.items[1].categoryId = 'cat-b';
      data.items[1].stockQuantity = 2;
      data.items[1].minStockLevel = 4;
      data.items[1].expiryDate = expKey;
      data.items[1].batchNumber = 'B-2026-12';
      data.items[1].stockByWarehouse = [
        { warehouseId: 'wh-main', quantity: 2 },
        { warehouseId: 'wh-branch', quantity: 0 },
      ];
      data.items.push({
        id: 'item-out-a',
        barcode: '3000011',
        barcodes: ['3000011'],
        name: 'Thermal Printer 80mm',
        nameAr: 'طابعة فواتير حرارية 80مم',
        categoryId: 'cat-b',
        unit: 'piece',
        subUnits: [],
        purchasePrice: 300,
        averageCost: 300,
        salePrice: 480,
        wholesalePrice: 420,
        stockQuantity: 0,
        minStockLevel: 2,
        description: 'Thermal receipt printer',
        isActive: true,
        createdAt: now.toISOString(),
        stockByWarehouse: [
          { warehouseId: 'wh-main', quantity: 0 },
          { warehouseId: 'wh-branch', quantity: 0 },
        ],
      });

      data.salesInvoices = [
        {
          id: 'inv-1',
          invoiceNumber: 'INV-2026-0801',
          customerId: 'cust-credit-a',
          customerName: 'عميل آجل تجريبي',
          items: [{ itemId: 'item-standard-a', itemName: 'صنف عادي تجريبي', quantity: 4, unitPrice: 100, discount: 0, total: 400 }],
          subtotal: 400, discount: 0, taxRate: 0.15, taxAmount: 60, total: 460,
          paid: 200, remaining: 260, paymentMethod: 'cash', paymentStatus: 'partial', lifecycleStatus: 'posted',
          branchId: 'branch-main', warehouseId: 'wh-main',
          businessDate: todayKey, createdAt: `${todayKey}T10:00:00Z`, createdBy: 'أحمد العتيبي', createdById: 'user-owner', extraCharges: [],
        },
        {
          id: 'inv-2',
          invoiceNumber: 'INV-2026-0802',
          customerId: null,
          customerName: 'عميل نقدي',
          items: [{ itemId: 'item-weight-a', itemName: 'صنف بالوزن تجريبي', quantity: 2, unitPrice: 75, discount: 0, total: 150 }],
          subtotal: 150, discount: 0, taxRate: 0.15, taxAmount: 22.5, total: 172.5,
          paid: 172.5, remaining: 0, paymentMethod: 'cash', paymentStatus: 'paid', lifecycleStatus: 'posted',
          branchId: 'branch-main', warehouseId: 'wh-main',
          businessDate: yestKey, createdAt: `${yestKey}T12:00:00Z`, createdBy: 'سارة الكاشير', createdById: 'user-cashier', extraCharges: [],
        },
      ];

      data.returns = [
        {
          id: 'ret-1',
          returnNumber: 'RET-2026-001',
          originalInvoiceId: 'inv-1',
          originalInvoiceNumber: 'INV-2026-0801',
          customerId: 'cust-credit-a',
          customerName: 'عميل آجل تجريبي',
          items: [{ itemId: 'item-standard-a', itemName: 'صنف عادي تجريبي', quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
          total: 115,
          refund: 50,
          warehouseId: 'wh-main',
          branchId: 'branch-main',
          notes: 'عيب مصنعي',
          createdAt: `${todayKey}T11:00:00Z`,
          createdBy: 'أحمد العتيبي',
        },
      ];

      data.exchanges = [
        {
          id: 'exc-1',
          exchangeNumber: 'EXC-2026-001',
          originalInvoiceId: 'inv-2',
          originalInvoiceNumber: 'INV-2026-0802',
          customerId: null,
          customerName: 'عميل نقدي',
          returnedItems: [{ itemId: 'item-weight-a', itemName: 'صنف بالوزن تجريبي', quantity: 1, unitPrice: 75, discount: 0, total: 75 }],
          newItems: [{ itemId: 'item-standard-a', itemName: 'صنف عادي تجريبي', quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
          returnedTotal: 86.25,
          newTotal: 115,
          returnedTaxAmount: 11.25,
          newTaxAmount: 15,
          priceDifference: 28.75,
          paid: 28.75,
          paymentMethod: 'cash',
          warehouseId: 'wh-main',
          returnWarehouseId: 'wh-main',
          replacementWarehouseId: 'wh-main',
          notes: 'ترقية لصنف قياسي',
          createdAt: `${todayKey}T13:00:00Z`,
          createdBy: 'سارة الكاشير',
        },
      ];

      data.suppliers = [
        { id: 'sup-1', name: 'Horizon Tech Supply', nameAr: 'شركة الأفق للتوريدات', phone: '0509182736', email: 'supply@horizon.local', address: 'جدة', balance: 2300, isActive: true, createdAt: now.toISOString() },
      ];
      data.purchaseInvoices = [
        {
          id: 'pur-1',
          invoiceNumber: 'PO-2026-011',
          supplierId: 'sup-1',
          supplierName: 'شركة الأفق للتوريدات',
          items: [{ itemId: 'item-standard-a', itemName: 'Standard Item', quantity: 20, unitPrice: 60, discount: 0, total: 1200 }],
          subtotal: 1200, discount: 0, extraCharges: [], shippingCost: 100, taxRate: 0.15, taxableAmount: 1200, taxAmount: 180, pricesIncludeVat: false,
          total: 1480, paid: 500, remaining: 980, paymentStatus: 'partial', lifecycleStatus: 'posted',
          branchId: 'branch-main', warehouseId: 'wh-main', tenders: [], notes: '',
          createdAt: `${todayKey}T08:00:00Z`, createdBy: 'أحمد العتيبي',
        },
      ];

      data.transactions = [
        {
          id: 'tr-exp-1',
          accountId: 'acc-safe',
          accountName: 'الخزينة الرئيسية',
          type: 'expense',
          amount: 250,
          description: 'فواتير كهرباء وإنترنت الفرع',
          referenceNumber: 'EXP-2026-01',
          category: 'utilities',
          date: todayKey,
          createdAt: `${todayKey}T09:00:00Z`,
          createdBy: 'أحمد العتيبي',
          branchId: 'branch-main',
        },
        {
          id: 'tr-inc-1',
          accountId: 'acc-bank',
          accountName: 'الحساب البنكي',
          type: 'income',
          amount: 1200,
          description: 'إيداع تحصيل مبيعات',
          referenceNumber: 'RV-2026-01',
          category: 'Sales',
          date: todayKey,
          createdAt: `${todayKey}T10:30:00Z`,
          createdBy: 'أحمد العتيبي',
          branchId: 'branch-main',
        },
      ];

      data.fixedAssets = [
        {
          id: 'asset-1',
          name: 'POS Counter Terminal',
          nameAr: 'جهاز كاشير رئيسي',
          category: 'Equipment',
          purchaseDate: yestKey,
          purchasePrice: 4500,
          salvageValue: 500,
          usefulLife: 4,
          depreciationMethod: 'straight_line',
          annualDepreciation: 1000,
          accumulatedDepreciation: 250,
          netBookValue: 4250,
          isActive: true,
        },
      ];

      data.employees = [
        { id: 'emp-1', employeeNumber: 'EMP-001', userId: 'user-owner', name: 'Ahmed Al-Otaibi', nameAr: 'أحمد العتيبي', phone: '0551112223', email: 'owner@synthetic.local', jobTitle: 'General Manager', department: 'Management', hireDate: '2025-01-10', salary: 8500, commissionRate: 0, isActive: true, createdAt: now.toISOString() },
        { id: 'emp-2', employeeNumber: 'EMP-002', userId: 'user-cashier', name: 'Sara Al-Harbi', nameAr: 'سارة الحربي', phone: '0554445556', email: 'cashier@synthetic.local', jobTitle: 'Cashier', department: 'Sales', hireDate: '2025-06-01', salary: 4200, commissionRate: 2, isActive: true, createdAt: now.toISOString() },
      ];
      data.attendanceRecords = [
        { id: 'att-1', employeeId: 'emp-1', employeeName: 'أحمد العتيبي', date: todayKey, checkIn: '08:55', checkOut: '', status: 'present', notes: '' },
      ];
      const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
      data.payrollRecords = [
        {
          id: 'pay-1',
          employeeId: 'emp-2',
          employeeName: 'سارة الحربي',
          month: monthNames[now.getMonth()],
          year: now.getFullYear(),
          baseSalary: 4200,
          commission: 120,
          bonus: 100,
          deductions: 0,
          advanceDeduction: 0,
          socialInsurance: 336,
          netSalary: 4084,
          status: 'approved',
          createdAt: now.toISOString(),
        },
      ];
      data.employeeAdvances = [
        {
          id: 'adv-1',
          employeeId: 'emp-2',
          employeeName: 'سارة الحربي',
          date: yestKey,
          amount: 500,
          repaidAmount: 200,
          reason: 'ظرف عائلي',
          status: 'partial',
          notes: '',
          createdAt: now.toISOString(),
        },
      ];
      data.maintenanceReceipts = [
        {
          id: 'mnt-1',
          receiptNumber: 'MNT-2026-01',
          customerName: 'عميل صيانة',
          customerPhone: '0507778889',
          deviceName: 'طابعة إيصالات EPSON',
          reportedFault: 'انقطاع تغذية الورق',
          expectedCost: 250,
          depositPaid: 100,
          technicianName: 'م. عمر الفني',
          technicianCommission: 50,
          expectedDeliveryDate: expKey,
          receivedDate: todayKey,
          status: 'under_inspection',
          createdAt: now.toISOString(),
        },
      ];

      await idbSet('state:local', data, true);
      return JSON.stringify(data);
    });
  };

  const clickNavModule = async (labelAr, labelEn, lang) => {
    const target = lang === 'ar' ? labelAr : labelEn;
    const handle = await page.waitForFunction(
      (txt) => [...document.querySelectorAll('aside nav button, aside button')].find(el => (el.innerText || el.textContent || '').trim().includes(txt) && !el.disabled),
      {},
      target,
    );
    await handle.asElement().click();
    await new Promise(r => setTimeout(r, 450));
  };

  const clickByText = async (text, selector = 'main button') => {
    const handle = await page.waitForFunction(
      (txt, sel) => [...document.querySelectorAll(sel)].find(el => (el.innerText || el.textContent || '').includes(txt) && !el.disabled),
      {},
      text,
      selector,
    );
    await handle.asElement().click();
  };

  const setLangTheme = async (lang, theme, role = 'owner') => {
    await page.evaluate((l, th) => {
      localStorage.setItem('i18nextLng', l);
      localStorage.setItem('theme', th);
    }, lang, theme);
    await page.goto(role === 'owner' ? base : `${base}/?role=${role}`);
    await page.waitForSelector('aside nav button');
    await new Promise(r => setTimeout(r, 350));
  };

  const checkOverflow = async (label) => {
    const res = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      dir: document.documentElement.dir,
    }));
    assert.equal(res.scrollW <= res.innerW, true, `Horizontal overflow at ${label}: scrollWidth=${res.scrollW} > innerWidth=${res.innerW}`);
  };

  await seedState();

  // Capture Matrix across all 11 modules
  const moduleSpecs = [
    { id: 'returns', ar: 'المرتجعات', en: 'Returns' },
    { id: 'exchange', ar: 'الاستبدال', en: 'Exchange' },
    { id: 'inventory', ar: 'المخزون', en: 'Inventory' },
    { id: 'purchases', ar: 'المشتريات', en: 'Purchases' },
    { id: 'customers', ar: 'العملاء', en: 'Customers' },
    { id: 'treasury', ar: 'الخزينة', en: 'Treasury' },
    { id: 'expenses', ar: 'المصروفات', en: 'Expenses' },
    { id: 'reports', ar: 'التقارير', en: 'Reports' },
    { id: 'hr', ar: 'الموارد البشرية', en: 'HR & Payroll' },
    { id: 'settings', ar: 'الإعدادات', en: 'Settings' },
    { id: 'support', ar: 'الدعم', en: 'Support' },
  ];

  const capturedShots = [];
  const captureShot = async (filename) => {
    await new Promise(r => setTimeout(r, 300));
    await page.screenshot({ path: path.join(shotsDir, filename) });
    capturedShots.push(filename);
  };

  // AR Light 1280x800 across all 11 modules
  await page.setViewport({ width: 1280, height: 800 });
  await setLangTheme('ar', 'light');
  for (const mod of moduleSpecs) {
    await clickNavModule(mod.ar, mod.en, 'ar');
    await checkOverflow(`${mod.id}-ar-light-1280`);
    await captureShot(`${mod.id}-ar-light-1280x800.png`);
  }

  // AR Dark 1280x800 across key representative modules + modals
  await setLangTheme('ar', 'dark');
  for (const mod of moduleSpecs) {
    await clickNavModule(mod.ar, mod.en, 'ar');
    await checkOverflow(`${mod.id}-ar-dark-1280`);
    await captureShot(`${mod.id}-ar-dark-1280x800.png`);
  }

  // EN Light 1280x800 across key modules
  await setLangTheme('en', 'light');
  for (const mod of moduleSpecs) {
    await clickNavModule(mod.ar, mod.en, 'en');
    await checkOverflow(`${mod.id}-en-light-1280`);
    await captureShot(`${mod.id}-en-light-1280x800.png`);
  }

  // EN Dark 1280x800 on key modules (Inventory, Reports, Settings, Support)
  await setLangTheme('en', 'dark');
  for (const mod of moduleSpecs.filter(m => ['inventory', 'reports', 'settings', 'support'].includes(m.id))) {
    await clickNavModule(mod.ar, mod.en, 'en');
    await checkOverflow(`${mod.id}-en-dark-1280`);
    await captureShot(`${mod.id}-en-dark-1280x800.png`);
  }

  // 1024x680 responsive check (AR Light) across key dense screens
  await page.setViewport({ width: 1024, height: 680 });
  await setLangTheme('ar', 'light');
  for (const mod of moduleSpecs.filter(m => ['inventory', 'purchases', 'treasury', 'reports', 'hr', 'settings'].includes(m.id))) {
    await clickNavModule(mod.ar, mod.en, 'ar');
    await checkOverflow(`${mod.id}-ar-light-1024`);
    await captureShot(`${mod.id}-ar-light-1024x680.png`);
  }

  if (mode === 'before') {
    await writeFile(
      path.join(outDir, 'phase08-before-summary.json'),
      JSON.stringify({ mode, capturedShots, blockedExternal, pageErrors }, null, 2),
      'utf8',
    );
    assert.deepEqual(blockedExternal, []);
    assert.deepEqual(pageErrors, []);
    console.log(`PASS Phase 08 BEFORE baseline: ${capturedShots.length} screenshots captured, 0 errors.`);
  } else {
    // AFTER mode: interactive assertions, T22 zoom/sizes, Escape + focus restore, FAB non-overlap, round-trip persistence, RBAC
    const interactiveResults = {};

    // 1. Settings sub-tabs & Danger Zone + LicenseSettings EN/AR + Modals Escape
    await page.setViewport({ width: 1280, height: 800 });
    await setLangTheme('ar', 'dark');
    await clickNavModule('الإعدادات', 'Settings', 'ar');
    await clickByText('نسخ احتياطي', 'main button');
    await page.waitForSelector('[data-testid="settings-danger-zone"]');
    await captureShot('settings-backup-danger-ar-dark-1280x800.png');
    await clickByText('فتح شاشة جرد الخزينة', 'main button');
    await page.waitForSelector('main [role=dialog]');
    await captureShot('modal-cash-audit-ar-dark-1280x800.png');
    await page.keyboard.press('Escape');
    await page.waitForSelector('main [role=dialog]', { hidden: true });

    await clickByText('الترخيص والتفعيل', 'main button');
    await new Promise(r => setTimeout(r, 200));
    await captureShot('settings-license-ar-dark-1280x800.png');
    interactiveResults.settingsDangerAndModals = true;

    // 2. Reports sub-tabs (Financial + Maintenance) in EN Dark
    await setLangTheme('en', 'dark');
    await clickNavModule('التقارير', 'Reports', 'en');
    await clickByText('Financial Reports', 'main button');
    await page.waitForSelector('[data-testid="coverage-summary"]');
    await captureShot('reports-financial-en-dark-1280x800.png');
    await clickByText('Maintenance', 'main button');
    await new Promise(r => setTimeout(r, 250));
    await captureShot('reports-maintenance-en-dark-1280x800.png');
    interactiveResults.reportsFinancialAndMaintenance = true;

    // 3. Nested Modal Escape test on Purchases (Order Modal -> Add Supplier Modal -> Escape closes Supplier first, then Order)
    await setLangTheme('en', 'light');
    await clickNavModule('المشتريات', 'Purchases', 'en');
    await clickByText('New Purchase Order', 'main button');
    await page.waitForFunction(() => document.querySelectorAll('main [role=dialog]').length === 1);
    await page.click('main [role=dialog] button[aria-label="Add supplier"]');
    await page.waitForFunction(() => document.querySelectorAll('main [role=dialog]').length === 2);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelectorAll('main [role=dialog]').length === 1);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelectorAll('main [role=dialog]').length === 0);
    interactiveResults.nestedModalEscape = true;

    // 4. AIChat open + Escape focus restoration + FAB non-overlap check on Expenses & Settings
    await clickNavModule('المصروفات', 'Expenses', 'en');
    await page.click('[data-testid="ai-chat-fab"]');
    await page.waitForFunction(() => Boolean(document.querySelector('input[placeholder*="Ask, command"]')));
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="ai-chat-fab"]');
    const activeAfterEsc = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
    assert.equal(activeAfterEsc, 'ai-chat-fab', 'Closing AIChat with Escape should restore focus to FAB');
    const fabOverlap = await page.evaluate(() => {
      const fab = document.querySelector('[data-testid="ai-chat-fab"]')?.getBoundingClientRect();
      const btns = [...document.querySelectorAll('main button')].map(b => b.getBoundingClientRect());
      if (!fab) return false;
      window.scrollTo(0, document.body.scrollHeight);
      const btnsAfterScroll = [...document.querySelectorAll('main button')].map(b => b.getBoundingClientRect());
      return btnsAfterScroll.some(r =>
        r.width > 0 && r.height > 0 &&
        !(r.right < fab.left || r.left > fab.right || r.bottom < fab.top || r.top > fab.bottom),
      );
    });
    assert.equal(fabOverlap, false, 'AIChat FAB must not cover bottom main action buttons when scrolled to bottom');
    interactiveResults.aiChatEscapeAndFabClearance = true;

    // 5. T22 Viewports 1366x768, 1920x1080 + Zoom 125% & 150%
    for (const vp of [{ width: 1366, height: 768 }, { width: 1920, height: 1080 }]) {
      await page.setViewport(vp);
      for (const mod of moduleSpecs.filter(m => ['inventory', 'purchases', 'treasury', 'reports', 'hr', 'settings'].includes(m.id))) {
        await clickNavModule(mod.ar, mod.en, 'en');
        await checkOverflow(`${mod.id}-${vp.width}x${vp.height}`);
      }
    }
    await page.setViewport({ width: 1280, height: 800 });
    for (const target of [
      { id: 'inventory', ar: 'المخزون', en: 'Inventory' },
      { id: 'settings', ar: 'الإعدادات', en: 'Settings' },
    ]) {
      await page.evaluate(() => { document.documentElement.style.zoom = ''; });
      await clickNavModule(target.ar, target.en, 'en');
      for (const zoom of [1.25, 1.5]) {
        await page.evaluate(z => { document.documentElement.style.zoom = String(z); }, zoom);
        await new Promise(r => setTimeout(r, 150));
        await checkOverflow(`${target.id}-zoom-${zoom}`);
      }
    }
    await page.evaluate(() => { document.documentElement.style.zoom = ''; });
    interactiveResults.t22ViewportsAndZoom = true;

    // 6. Round-trip navigation preserves IndexedDB business data byte-for-byte
    const beforeRoundTrip = await page.evaluate(async () => JSON.stringify(await (await import('/src/db/idb.ts')).idbGet('state:local', true)));
    for (const mod of moduleSpecs) {
      await clickNavModule(mod.ar, mod.en, 'en');
    }
    const afterRoundTrip = await page.evaluate(async () => JSON.stringify(await (await import('/src/db/idb.ts')).idbGet('state:local', true)));
    assert.equal(afterRoundTrip, beforeRoundTrip, 'Navigating across all Phase 08 modules must not mutate stored business state');
    interactiveResults.roundTripStateUnchanged = true;

    // 7. Limited-role isolation (inventory_viewer & reader)
    await setLangTheme('en', 'light', 'inventory_viewer');
    await clickNavModule('المخزون', 'Inventory', 'en');
    const invText = await page.$eval('main', el => el.innerText);
    assert.equal(invText.includes('Inventory Value'), false, 'Inventory cost valuation card must be hidden when lacking inventory:edit');
    await clickNavModule('التقارير', 'Reports', 'en');
    const repNavText = await page.$eval('main', el => el.innerText);
    assert.equal(repNavText.includes('HR'), false, 'HR report tab must be hidden when lacking hr:view');

    await setLangTheme('en', 'light', 'reader');
    await clickNavModule('الموارد البشرية', 'HR & Payroll', 'en');
    await clickByText('Payroll', 'main button');
    const hrBtns = await page.$$eval('main button', els => els.map(e => e.innerText));
    assert.equal(hrBtns.some(t => t.includes('Pay') && !t.includes('Payroll')), false, 'Read-only user must not see Pay button on payroll');
    await clickNavModule('الإعدادات', 'Settings', 'en');
    await clickByText('Backup & Restore', 'main button');
    assert.equal(await page.$('[data-testid="settings-danger-zone"]'), null, 'Non-owner must not see Danger Zone in Settings');
    interactiveResults.rbacIsolation = true;

    await writeFile(
      path.join(outDir, 'phase08-after-summary.json'),
      JSON.stringify({ mode, capturedShotsCount: capturedShots.length, capturedShots, interactiveResults, blockedExternal, pageErrors }, null, 2),
      'utf8',
    );
    assert.deepEqual(blockedExternal, []);
    assert.deepEqual(pageErrors, []);
    console.log(`PASS Phase 08 AFTER verification: ${capturedShots.length} screenshots, all interactive checks passed, 0 errors.`);
  }
} finally {
  await browser?.close();
  await server.close();
}
