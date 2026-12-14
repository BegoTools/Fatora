import assert from 'node:assert/strict';
import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { jsPDF } from 'jspdf';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

const mode = process.env.PHASE07_2_MODE === 'after' ? 'after' : 'before';
const outDir = path.resolve(process.env.PHASE07_2_OUT_DIR || 'docs/phase-07.2-2026-12-14');
const shotsDir = path.join(outDir, 'screenshots', mode);
const tmpFilesDir = path.resolve('.tmp/phase07-2-fixtures');

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAGklEQVR42mNgYGBg+M+ABzAyMjIyIakYBgAAf2sBAX4E9qAAAAAASUVORK5CYII=';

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
      roles: [],
      reloadRoles: async () => {},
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

async function createTestUploadFiles() {
  await mkdir(tmpFilesDir, { recursive: true });
  const pngBytes = Buffer.from(TINY_PNG_BASE64, 'base64');
  const stampPngPath = path.join(tmpFilesDir, 'store-stamp.png');
  await writeFile(stampPngPath, pngBytes);

  // Build real .xlsx with merged cells + embedded PNG image
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['شركة المدار — قالب Excel مستورد', '', '', '', ''],
    ['كود الصنف', 'اسم المنتج', 'الكمية', 'السعر', 'الإجمالي'],
    ['P-101', 'جهاز نقطة بيع', 2, 3200, 6400],
    ['الإجمالي النهائي', '', '', '', 6400],
  ]);
  ws['!ref'] = 'A1:E4';
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 3 } },
    { s: { r: 3, c: 0 }, e: { r: 3, c: 3 } },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Invoice');
  const rawXlsx = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  const zip = await JSZip.loadAsync(rawXlsx);
  zip.file('xl/media/image1.png', pngBytes);
  zip.file(
    'xl/drawings/drawing1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
    <xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <xdr:twoCellAnchor>
        <xdr:from><xdr:col>4</xdr:col><xdr:row>0</xdr:row></xdr:from>
        <xdr:to><xdr:col>4</xdr:col><xdr:row>0</xdr:row></xdr:to>
        <xdr:pic><xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill></xdr:pic>
      </xdr:twoCellAnchor>
    </xdr:wsDr>`,
  );
  zip.file(
    'xl/drawings/_rels/drawing1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
    </Relationships>`,
  );
  const excelWithImagesPath = path.join(tmpFilesDir, 'template-merged-image.xlsx');
  await writeFile(excelWithImagesPath, Buffer.from(await zip.generateAsync({ type: 'uint8array' })));

  // Real local text PDF
  const doc = new jsPDF();
  doc.text('AL-MADAR TRADING INVOICE', 20, 22);
  doc.text('Invoice No: INV-2026-900', 20, 36);
  doc.text('Total Amount: 11,500 SAR', 20, 50);
  const textPdfPath = path.join(tmpFilesDir, 'sample-text-template.pdf');
  await writeFile(textPdfPath, Buffer.from(doc.output('arraybuffer')));

  // Invalid file
  const invalidTxtPath = path.join(tmpFilesDir, 'not-a-template.txt');
  await writeFile(invalidTxtPath, 'invalid payload', 'utf8');

  return { stampPngPath, excelWithImagesPath, textPdfPath, invalidTxtPath };
}

const server = await createServer({
  plugins: [{
    name: 'phase07-2-isolated',
    enforce: 'pre',
    transform(code, id) {
      for (const [name, source] of Object.entries(fixtures)) {
        if (id.endsWith('/context/' + name + '.tsx')) return { code: source, map: null };
      }
      if (id.endsWith('/services/auth.ts')) {
        return {
          code: code
            .replace(
              /export async function getCurrentUser\([\s\S]*?\n\}/,
              'export async function getCurrentUser(){const r=new URLSearchParams(location.search).get("role")||"owner";return r==="cashier"?{id:"user-cashier",name:"سارة الكاشير",email:"cashier@synthetic.local",role:"cashier",isActive:true}:{id:"user-owner",name:"خالد السبيعي",email:"owner@synthetic.local",role:"owner",isActive:true}}',
            )
            .replace(/export async function listAccounts\([\s\S]*?\n\}/, 'export async function listAccounts(){return []}')
            .replace(/export async function verifyManagerOverride\([\s\S]*?\n\}/, 'export async function verifyManagerOverride(){return {ok:true,approverName:"Manager"}}'),
          map: null,
        };
      }
    },
  }],
  optimizeDeps: {
    include: ['jspdf', 'js-sha256', 'qrcode', 'jszip', 'xlsx'],
  },
  server: { host: '127.0.0.1', port: 0, open: false },
  logLevel: 'error',
});

let browser;
try {
  await mkdir(shotsDir, { recursive: true });
  const uploadFiles = mode === 'after' ? await createTestUploadFiles() : null;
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
    data.customers[0].name = 'Al-Ufuq Services Est.';
    data.customers[0].nameAr = 'مؤسسة الأفق للخدمات والتجهيزات';
    data.customers[0].balance = 6200;
    data.salesInvoices = [
      {
        id: 'sale-072-1',
        invoiceNumber: 'INV-2026-0721',
        warehouseId: 'wh-main',
        branchId: 'branch-main',
        customerId: data.customers[0].id,
        customerName: 'مؤسسة الأفق للخدمات والتجهيزات',
        items: [
          { itemId: 'item-standard-a', itemName: 'جهاز نقطة بيع متكامل', barcode: 'PRD-1042', unit: 'جهاز', quantity: 2, unitPrice: 3200, discount: 400, total: 6000 },
        ],
        subtotal: 6400,
        discount: 400,
        taxRate: 0.15,
        taxableAmount: 6000,
        taxAmount: 900,
        pricesIncludeVat: false,
        total: 6900,
        paid: 3000,
        paidAtIssue: 3000,
        remaining: 3900,
        previousBalance: 2300,
        paymentMethod: 'cash',
        paymentStatus: 'partial',
        lifecycleStatus: 'posted',
        businessDate: '2026-12-14',
        createdAt: '2026-12-14T09:00:00.000Z',
        createdBy: 'خالد السبيعي',
        createdById: 'user-owner',
        extraCharges: [],
        notes: '',
      },
    ];
    await idbSet('state:local', data, true);
  });

  const openInvoiceDesigner = async (lang, theme, w = 1280, h = 800, role = 'owner', expectGrid = false) => {
    await page.setViewport({ width: w, height: h });
    await page.goto(`${base}/e2e/recovery-harness.html`);
    await page.evaluate(({ l, th }) => {
      localStorage.setItem('i18nextLng', l);
      localStorage.setItem('theme', th);
    }, { l: lang, th: theme });
    await page.goto(`${base}/?role=${role}`, { waitUntil: 'networkidle0' });
    await page.waitForSelector('aside nav button');
    if (role !== 'owner') return;
    await page.evaluate(txt => {
      const btn = [...document.querySelectorAll('aside button')].find(b => (b.textContent || '').includes(txt));
      if (!btn) throw new Error('Settings nav button not found: ' + txt);
      btn.click();
    }, lang === 'ar' ? 'الإعدادات' : 'Settings');
    await page.waitForFunction(txt => document.body.innerText.includes(txt), {}, lang === 'ar' ? 'تصميم الفواتير' : 'Invoice Designer');
    await page.evaluate(txt => {
      const btn = [...document.querySelectorAll('main button')].find(b => (b.textContent || '').includes(txt));
      if (!btn) throw new Error('Invoice designer tab not found: ' + txt);
      btn.click();
    }, lang === 'ar' ? 'تصميم الفواتير' : 'Invoice Designer');
    if (mode === 'after') {
      await page.waitForSelector('[data-testid="invoice-designer-workspace"]');
      await page.waitForSelector(expectGrid ? '[data-testid="designer-compatibility-pane"]' : '[data-testid="universal-invoice-document"]');
    }
    await page.evaluate(() => document.fonts.ready);
    await new Promise(r => setTimeout(r, 300));
  };

  const results = { mode, screenshots: [], assertions: {}, pageErrors: [], blockedExternal: [] };

  // 1. Visual Matrix Capture (AR/EN x Light/Dark + 1024x680)
  for (const shot of [
    { lang: 'ar', theme: 'light', w: 1280, h: 800, file: 'designer-ar-light-1280x800.png' },
    { lang: 'ar', theme: 'dark', w: 1280, h: 800, file: 'designer-ar-dark-1280x800.png' },
    { lang: 'en', theme: 'light', w: 1280, h: 800, file: 'designer-en-light-1280x800.png' },
    { lang: 'en', theme: 'dark', w: 1280, h: 800, file: 'designer-en-dark-1280x800.png' },
    { lang: 'ar', theme: 'light', w: 1024, h: 680, file: 'designer-ar-light-1024x680.png' },
  ]) {
    await openInvoiceDesigner(shot.lang, shot.theme, shot.w, shot.h);
    if (mode === 'after') {
      const layoutCheck = await page.evaluate(() => {
        const ws = document.querySelector('[data-testid="invoice-designer-workspace"]');
        const draggableCount = ws ? ws.querySelectorAll('[draggable="true"]').length : -1;
        const sheet = document.querySelector('[data-testid="universal-invoice-document"] .invoice-sheet');
        const bg = sheet ? getComputedStyle(sheet).backgroundColor : '';
        const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
        return { draggableCount, bg, overflow };
      });
      assert.equal(layoutCheck.draggableCount, 0, `Zero drag-and-drop violated on ${shot.file}`);
      assert.equal(layoutCheck.bg, 'rgb(255, 255, 255)', `A4 paper must stay white on ${shot.file}`);
      assert.equal(layoutCheck.overflow, false, `Horizontal overflow detected on ${shot.file}`);
    }
    await page.screenshot({ path: path.join(shotsDir, shot.file), fullPage: false });
    results.screenshots.push(shot.file);
  }

  if (mode === 'after' && uploadFiles) {
    // 2. T23 Full Interactive Click-Only Editing, Undo/Redo, Unsaved Guard, Confirmed Save, Reload Persistence, Rollback History, Sample Print/PDF
    await openInvoiceDesigner('ar', 'light', 1280, 800);

    // 2a. Click Discount column directly on A4 paper -> hide column
    await page.click('[data-testid="invoice-col-header-discount"]');
    await page.waitForSelector('[data-testid="inspector-column-discount"]');
    await page.click('[data-testid="inspector-col-visible-discount"]');
    const discountGone = await page.evaluate(() => !document.querySelector('[data-testid="invoice-col-header-discount"]'));
    assert.equal(discountGone, true, 'T23: Discount column should hide live immediately');

    // 2b. Click Document Badge on paper -> customize bilingual AR/EN titles
    await page.click('[data-testid="invoice-field-docBadge"]');
    await page.waitForSelector('[data-testid="inspector-field-docBadge"]');
    await page.evaluate(() => {
      const setVal = (sel, val) => {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal('[data-testid="inspector-field-labelAr-docBadge"]', 'فاتورة ضريبية معتمدة');
      setVal('[data-testid="inspector-field-labelEn-docBadge"]', 'Certified Tax Invoice');
    });
    const arBadgeText = await page.$eval('[data-testid="invoice-field-docBadge"]', el => el.textContent?.trim());
    assert.equal(arBadgeText, 'فاتورة ضريبية معتمدة', 'T23: Live AR label update failed');

    // Switch preview language to EN and verify EN label live
    await page.click('[data-testid="designer-lang-en"]');
    const enBadgeText = await page.$eval('[data-testid="invoice-field-docBadge"]', el => el.textContent?.trim());
    assert.equal(enBadgeText, 'Certified Tax Invoice', 'T23: Single template EN preview adaptation failed');
    await page.click('[data-testid="designer-lang-ar"]');

    // 2c. Add Stamp Image custom block + upload real PNG + test Undo & Redo
    await page.click('[data-testid="outline-add-element-btn"]');
    await page.click('[data-testid="add-block-image"]');
    const stampInput = await page.waitForSelector('[data-testid="inspector-block-image-input"]');
    await stampInput.uploadFile(uploadFiles.stampPngPath);
    await page.waitForFunction(() => Boolean(document.querySelector('[data-testid="invoice-zone-after_summary"] img')));

    // Undo removes the uploaded image -> Redo restores it
    // The image picker scrolls the toolbar behind the sticky app header.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.click('[data-testid="designer-undo-btn"]');
    const imgAfterUndo = await page.evaluate(() => Boolean(document.querySelector('[data-testid="invoice-zone-after_summary"] img')));
    assert.equal(imgAfterUndo, false, 'T23: Undo should revert stamp image upload');
    await page.click('[data-testid="designer-redo-btn"]');
    await page.waitForFunction(() => Boolean(document.querySelector('[data-testid="invoice-zone-after_summary"] img')));

    // 2d. Verify Unsaved Changes Guard when switching Settings tabs while dirty
    await page.evaluate(() => {
      const companyTab = [...document.querySelectorAll('main button')].find(b => (b.textContent || '').includes('الشركة'));
      if (companyTab) companyTab.click();
    });
    await page.waitForSelector('[data-testid="designer-unsaved-leave-modal"]');
    // Stay in designer
    await page.evaluate(() => {
      const stayBtn = [...document.querySelectorAll('[data-testid="designer-unsaved-leave-modal"] button')][0];
      stayBtn.click();
    });

    // 2e. Capture financial baseline right before Confirmed Save (P02)
    const beforeSaveFinancials = await page.evaluate(async () => {
      const { idbGet } = await import('/src/db/idb.ts');
      const stored = await idbGet('state:local', true);
      return {
        saleTotal: stored?.salesInvoices?.[0]?.total,
        customerBalance: stored?.customers?.[0]?.balance,
      };
    });

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.click('[data-testid="designer-save-btn"]');
    await page.waitForFunction(() =>
      !document.querySelector('[data-testid="designer-dirty-indicator"]')
      && (document.querySelector('[data-testid="designer-sync-status"]')?.textContent || '').includes('محفوظ'),
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await new Promise(r => setTimeout(r, 200));
    await page.screenshot({ path: path.join(shotsDir, 'designer-t23-customized-ar-1280x800.png'), fullPage: false });
    results.screenshots.push('designer-t23-customized-ar-1280x800.png');

    await page.click('[data-testid="designer-lang-en"]');
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="invoice-field-docBadge"]')?.textContent || '').includes('Certified Tax Invoice'),
    );
    await new Promise(r => setTimeout(r, 200));
    await page.screenshot({ path: path.join(shotsDir, 'designer-t23-customized-en-1280x800.png'), fullPage: false });
    results.screenshots.push('designer-t23-customized-en-1280x800.png');
    await page.click('[data-testid="designer-lang-ar"]');

    // 2f. Sample Print Preview (watermarked) + Escape cleanly closes preview
    await page.click('[data-testid="designer-sample-print-btn"]');
    await page.waitForSelector('#document-print-preview');
    const watermarkInPrint = await page.evaluate(() => {
      const host = document.getElementById('document-print-preview');
      const docText = host?.shadowRoot?.textContent || '';
      return docText.includes('نموذج معاينة تجريبي') && docText.includes('فاتورة ضريبية معتمدة');
    });
    assert.equal(watermarkInPrint, true, 'T23: Sample print preview must show watermark and customized AR label');
    await page.screenshot({ path: path.join(shotsDir, 'designer-t23-sample-print-watermark.png'), fullPage: false });
    results.screenshots.push('designer-t23-sample-print-watermark.png');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('document-print-preview'));

    // 2g. Reload app completely -> verify persistence in Designer AND real Sale Invoice view (without changing financial totals!)
    await openInvoiceDesigner('ar', 'light', 1280, 800);
    const persistedCheck = await page.evaluate(async () => {
      const { idbGet } = await import('/src/db/idb.ts');
      const stored = await idbGet('state:local', true);
      const badge = document.querySelector('[data-testid="invoice-field-docBadge"]')?.textContent?.trim();
      const hasDiscountCol = Boolean(document.querySelector('[data-testid="invoice-col-header-discount"]'));
      const hasStampImg = Boolean(document.querySelector('[data-testid="invoice-zone-after_summary"] img'));
      return {
        version: stored?.invoiceDesign?.version,
        historyLen: stored?.invoiceDesign?.history?.length || 0,
        saleTotal: stored?.salesInvoices?.[0]?.total,
        customerBalance: stored?.customers?.[0]?.balance,
        badge,
        hasDiscountCol,
        hasStampImg,
      };
    });
    assert.equal(persistedCheck.version, 2, 'T23/P02: Confirmed save must persist version 2');
    assert.equal(persistedCheck.historyLen, 1, 'P02: Prior version v1 must be archived in rollback history');
    assert.equal(persistedCheck.badge, 'فاتورة ضريبية معتمدة', 'T23: Custom badge must persist after reload');
    assert.equal(persistedCheck.hasDiscountCol, false, 'T23: Hidden discount column must persist after reload');
    assert.equal(persistedCheck.hasStampImg, true, 'T23: Stamp image must persist after reload');
    assert.equal(persistedCheck.saleTotal, beforeSaveFinancials.saleTotal, 'P02: Template save must never alter sale invoice totals');
    assert.equal(persistedCheck.customerBalance, beforeSaveFinancials.customerBalance, 'P02: Template save must never alter customer balances');

    // 2h. Test Watermarked Sample PDF generation via generateInvoicePdf + pdfjs-dist verification in Node
    const samplePdfRaw = await page.evaluate(async () => {
      const { idbGet } = await import('/src/db/idb.ts');
      const { createDesignerSampleInvoice } = await import('/src/components/invoice/invoiceDesignSchema.ts');
      const { generateInvoicePdf } = await import('/src/components/invoice/invoicePdf.ts');
      const stored = await idbGet('state:local', true);
      const sample = createDesignerSampleInvoice(stored.company, 'sale', 'reference', true);
      const out = await generateInvoicePdf(sample, stored.company, stored.invoiceDesign, 'sale', true, {
        watermarkText: 'نموذج معاينة تجريبي • SAMPLE',
        fileNameSuffix: '_sample_preview',
      });
      return {
        rawBytes: Array.from(out.bytes),
        bytes: out.bytes.byteLength,
        renderer: out.renderer,
        fileName: out.fileName,
        sha256: out.sha256,
      };
    });
    const pdfDoc = await pdfjsLib.getDocument({ data: new Uint8Array(samplePdfRaw.rawBytes), useSystemFonts: true }).promise;
    const samplePdfCheck = {
      bytes: samplePdfRaw.bytes,
      numPages: pdfDoc.numPages,
      renderer: samplePdfRaw.renderer,
      fileName: samplePdfRaw.fileName,
      sha256: samplePdfRaw.sha256,
    };
    await pdfDoc.destroy();
    assert.equal(samplePdfCheck.renderer, 'canvas-a4', 'Sample PDF should render via canvas-a4');
    assert.ok(samplePdfCheck.numPages >= 1 && samplePdfCheck.bytes > 20_000, 'Sample PDF must be valid non-empty A4 PDF');

    // 2i. Rollback History: open History modal, preview v1, restore to draft
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.click('[data-testid="designer-history-btn"]');
    await page.waitForSelector('[data-testid="revision-history-modal"]');
    await page.waitForSelector('[data-testid="revision-item-v1"]');
    await page.click('[data-testid="restore-revision-btn"]');
    await page.waitForSelector('[data-testid="invoice-col-header-discount"]');
    // Cancel draft restore to keep v2 active for T24
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.click('[data-testid="designer-cancel-btn"]');

    results.assertions.t23 = {
      clickOnlyZeroDragDrop: true,
      liveColumnHideAndLabelBilingual: true,
      stampImageUndoRedo: true,
      unsavedLeaveGuard: true,
      confirmedSaveVersion: persistedCheck.version,
      reloadedPersistenceVerified: true,
      rollbackHistoryVerified: true,
      samplePrintWatermarkVerified: true,
      samplePdfVerified: samplePdfCheck,
    };

    // 3. T24 Safe Import: Invalid file -> Excel (merged + image) -> Cancel -> Text PDF -> Universal Conversion with legacyBackup
    await page.click('[data-testid="designer-import-btn"]');
    await page.waitForSelector('[data-testid="import-compatibility-modal"]');

    // 3a. Invalid file rejected cleanly without touching active/draft design
    const fileInput = await page.$('[data-testid="import-template-file-input"]');
    await fileInput.uploadFile(uploadFiles.invalidTxtPath);
    await page.waitForSelector('[data-testid="import-template-error"]');

    // 3b. Real Excel with merged cells + embedded PNG image
    await fileInput.uploadFile(uploadFiles.excelWithImagesPath);
    await page.waitForSelector('[data-testid="staged-import-preview"]');
    const excelMeta = await page.evaluate(() => ({
      name: document.querySelector('[data-testid="staged-file-name"]')?.textContent?.trim(),
      merged: Number(document.querySelector('[data-testid="staged-merged-count"]')?.textContent?.trim()),
      images: Number(document.querySelector('[data-testid="staged-images-count"]')?.textContent?.trim()),
      hasReport: Boolean(document.querySelector('[data-testid="compatibility-report"]')),
    }));
    assert.equal(excelMeta.merged, 2, 'T24: Excel import must preserve 2 merged cells');
    assert.equal(excelMeta.images, 1, 'T24: Excel import must extract 1 embedded PNG image');
    assert.equal(excelMeta.hasReport, true, 'T24: Compatibility report must be displayed');
    await page.screenshot({ path: path.join(shotsDir, 'designer-t24-excel-import-preview.png'), fullPage: false });
    results.screenshots.push('designer-t24-excel-import-preview.png');

    // 3c. Cancel import -> active & draft design untouched
    await page.click('[data-testid="cancel-import-btn"]');
    await page.waitForFunction(() => !document.querySelector('[data-testid="import-compatibility-modal"]'));
    const afterCancelDirty = await page.evaluate(() => Boolean(document.querySelector('[data-testid="designer-dirty-indicator"]')));
    assert.equal(afterCancelDirty, false, 'T24: Cancelling import must leave draft clean and untouched');

    // 3d. Text PDF local import (0 network requests)
    await page.click('[data-testid="designer-import-btn"]');
    await page.waitForSelector('[data-testid="import-compatibility-modal"]');
    const fileInput2 = await page.$('[data-testid="import-template-file-input"]');
    await fileInput2.uploadFile(uploadFiles.textPdfPath);
    await page.waitForSelector('[data-testid="staged-import-preview"]');
    const pdfTextFound = await page.evaluate(() =>
      (document.querySelector('[data-testid="staged-import-preview"]')?.textContent || '').includes('INV-2026-900'),
    );
    assert.equal(pdfTextFound, true, 'T24: Local text PDF extraction must preserve editable invoice text');

    // 3e. Excel Universal Conversion Preview + Apply with legacyBackup preservation + Confirmed Save
    await fileInput2.uploadFile(uploadFiles.excelWithImagesPath);
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="staged-file-name"]')?.textContent || '').includes('template-merged-image.xlsx'),
    );
    await page.click('[data-testid="preview-universal-conversion-tab"]');
    await new Promise(r => setTimeout(r, 250));
    await page.screenshot({ path: path.join(shotsDir, 'designer-t24-conversion-preview.png'), fullPage: false });
    results.screenshots.push('designer-t24-conversion-preview.png');

    await page.click('[data-testid="apply-universal-conversion-btn"]');
    await page.waitForFunction(() => !document.querySelector('[data-testid="import-compatibility-modal"]'));
    await page.click('[data-testid="designer-save-btn"]');
    await page.waitForFunction(() => !document.querySelector('[data-testid="designer-dirty-indicator"]'));

    const backupStored = await page.evaluate(async () => {
      const { idbGet } = await import('/src/db/idb.ts');
      const stored = await idbGet('state:local', true);
      return {
        version: stored?.invoiceDesign?.version,
        hasLegacyBackup: Boolean(stored?.invoiceDesign?.legacyBackup?.spreadsheet?.cells?.length),
        hasLogoExtracted: Boolean(stored?.invoiceDesign?.logo?.startsWith('data:image/png;base64,')),
      };
    });
    assert.equal(backupStored.version, 3, 'T24: Confirmed save after conversion increments to v3');
    assert.equal(backupStored.hasLegacyBackup, true, 'T24/P02: Raw legacy spreadsheet must be preserved in legacyBackup');
    assert.equal(backupStored.hasLogoExtracted, true, 'T24: Extracted Excel image preserved in Universal draft');

    // Existing installations can have an inferred v1 grid, even for a stock workbook.
    const seedGrid = async (custom) => page.evaluate(async resized => {
      const { idbGet, idbSet } = await import('/src/db/idb.ts');
      const { getDefaultInvoiceDesign } = await import('/src/db/index.ts');
      const data = await idbGet('state:local', true);
      const design = getDefaultInvoiceDesign();
      design.renderer = 'spreadsheet';
      if (resized) design.spreadsheet.columnWidths = [133, 161, 66, 151, 192];
      data.invoiceDesign = JSON.parse(JSON.stringify(design, (_, v) =>
        v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v));
      await idbSet('state:local', data, true);
      return data.invoiceDesign.spreadsheet;
    }, custom);
    const readGridState = () => page.evaluate(async () => {
      const { idbGet } = await import('/src/db/idb.ts');
      const { invoiceDesign, salesInvoices, customers } = await idbGet('state:local', true);
      return { invoiceDesign, saleTotal: salesInvoices[0].total, customerBalance: customers[0].balance };
    });
    await seedGrid(false);
    await openInvoiceDesigner('ar', 'light');
    assert.equal(await page.$('[data-testid="designer-upgrade-preview"]'), null);
    assert.equal(await page.$eval('[data-testid="designer-save-btn"]', el => el.disabled), true);

    const originalGrid = await seedGrid(true);
    await openInvoiceDesigner('ar', 'light', 1920, 1080);
    await page.waitForSelector('[data-testid="designer-upgrade-preview"]');
    assert.equal(await page.$('[data-testid="designer-dirty-indicator"]'), null);
    await page.screenshot({ path: path.join(shotsDir, 'designer-legacy-a4-ar.png') });
    results.screenshots.push('designer-legacy-a4-ar.png');
    await page.click('[data-testid="invoice-col-header-discount"]');
    await page.click('[data-testid="inspector-col-visible-discount"]');
    await page.waitForSelector('[data-testid="designer-dirty-indicator"]');
    await page.click('[data-testid="designer-cancel-btn"]');
    await page.waitForSelector('[data-testid="designer-upgrade-preview"]');
    await page.click('[data-testid="designer-open-compat-mode-btn"]');
    await page.waitForSelector('[data-testid="designer-compatibility-pane"]');
    const beforeApply = await readGridState();
    assert.equal(beforeApply.invoiceDesign.renderer, 'spreadsheet');
    assert.equal(beforeApply.invoiceDesign.version, 1);
    assert.deepEqual(beforeApply.invoiceDesign.spreadsheet, originalGrid);
    assert.equal(beforeApply.invoiceDesign.legacyBackup, undefined);

    await openInvoiceDesigner('en', 'dark');
    await page.waitForSelector('[data-testid="designer-upgrade-preview"]');
    await page.click('[data-testid="designer-save-btn"]');
    await page.waitForSelector('[data-testid="designer-sync-status"]');
    await openInvoiceDesigner('ar', 'light');
    const afterApply = await readGridState();
    assert.equal(afterApply.invoiceDesign.renderer, 'universal');
    assert.equal(afterApply.invoiceDesign.version, 2);
    assert.deepEqual(afterApply.invoiceDesign.legacyBackup.spreadsheet, originalGrid);
    assert.deepEqual(afterApply.invoiceDesign.history[0].snapshot.spreadsheet, originalGrid);
    assert.equal(afterApply.saleTotal, beforeApply.saleTotal);
    assert.equal(afterApply.customerBalance, beforeApply.customerBalance);
    assert.equal(await page.$('[data-testid="designer-upgrade-preview"]'), null);
    await page.click('[data-testid="designer-open-compat-mode-btn"]');
    await page.waitForSelector('[data-testid="designer-compatibility-pane"]');
    await page.click('[data-testid="designer-save-btn"]');
    await page.waitForSelector('[data-testid="designer-sync-status"]');
    await openInvoiceDesigner('ar', 'light', 1280, 800, 'owner', true);
    const restored = await readGridState();
    assert.equal(restored.invoiceDesign.version, 3);
    assert.deepEqual(restored.invoiceDesign.spreadsheet, originalGrid);
    results.assertions.legacyGrid = { syncedDefault: true, previewWithoutWrites: true, confirmedA4: true, restoredGrid: true };

    // 4. Restricted Role Check (Cashier cannot see/open Invoice Designer on synced workstation)
    await page.evaluate(async () => {
      const { idbSet } = await import('/src/db/idb.ts');
      await idbSet('hasPendingSync:local', false, true);
    });
    await openInvoiceDesigner('ar', 'light', 1280, 800, 'cashier');
    const cashierHasSettings = await page.evaluate(() =>
      [...document.querySelectorAll('aside button')].some(b => (b.textContent || '').includes('الإعدادات')),
    );
    assert.equal(cashierHasSettings, false, 'RBAC: Cashier must not have access to Settings / Invoice Designer');

    results.assertions.t24 = {
      invalidFileRejectedSafely: true,
      excelMergedAndImageExtracted: excelMeta,
      cancelLeavesActiveUntouched: true,
      localTextPdfExtracted: pdfTextFound,
      legacyBackupPreservedOnConversion: backupStored,
      cashierBlockedFromDesigner: !cashierHasSettings,
    };
  }

  results.pageErrors = pageErrors;
  results.blockedExternal = blockedExternal;
  await writeFile(path.join(outDir, `phase07-2-${mode}-summary.json`), JSON.stringify(results, null, 2), 'utf8');
  assert.equal(pageErrors.length, 0, 'Unexpected page errors: ' + pageErrors.join('; '));
  assert.equal(blockedExternal.length, 0, 'Unexpected external requests: ' + blockedExternal.join('; '));
  console.log(`PHASE 07.2 (${mode}) verification passed:`, results.screenshots.length, 'screenshots');
} finally {
  if (browser) await browser.close();
  await server.close();
  await rm(tmpFilesDir, { recursive: true, force: true }).catch(() => {});
}
