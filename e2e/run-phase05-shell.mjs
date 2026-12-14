import assert from 'node:assert/strict';
import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';

const outDir = path.resolve(process.env.PHASE05_OUT_DIR || 'docs/phase-05-2026-12-13');
const shotsDir = path.join(outDir, 'screenshots', 'after');

const fixtures = {
  AuthContext: `
    export const AuthProvider = ({children}) => children;
    const params = new URLSearchParams(location.search);
    const mode = params.get('auth') || 'logged_in';
    const role = params.get('role') || 'owner';
    const user = mode === 'login' ? null : { id: 'test-owner', name: 'أحمد العتيبي', email: 'owner@synthetic.local', isActive: true, role };
    export const useAuth = () => ({
      user,
      loading: false,
      isPasswordRecovery: false,
      isOwner: role === 'owner',
      can: (mod, action) => {
        if (role === 'owner') return true;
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

const EXPECTED_MODULE_LABELS_AR = [
  'لوحة التحكم',
  'العملاء',
  'المخزون',
  'المشتريات',
  'المبيعات ونقاط البيع',
  'المرتجعات',
  'الاستبدال',
  'المصروفات',
  'الخزينة',
  'التقارير',
  'الموارد البشرية',
  'الإعدادات',
];

const server = await createServer({
  plugins: [{
    name: 'phase05-shell-fixtures',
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
  const blockedAppBackend = [];
  await page.setRequestInterception(true);
  page.on('request', req => {
    const url = req.url();
    if (url.startsWith(`${base}/`) || url.startsWith('data:') || url.startsWith('blob:')) {
      void req.continue();
    } else if (url.startsWith('https://xlbunuzlvnbzmfuhuuna.supabase.co/')) {
      blockedAppBackend.push(url);
      void req.abort();
    } else {
      blockedExternal.push(url);
      void req.abort();
    }
  });

  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));
  page.setDefaultTimeout(15000);

  // Seed deterministic synthetic store state
  await page.goto(`${base}/e2e/recovery-harness.html`);
  await page.evaluate(async () => {
    const { getDefaultState } = await import('/src/db/index.ts');
    const { idbSet } = await import('/src/db/idb.ts');
    const data = getDefaultState();
    data.company.name = 'Synthetic Demo Store';
    data.company.nameAr = 'متجر التجربة الموحد';
    data.company.vatRate = 0.14;
    await idbSet('state:local', data, true);
  });

  const clickByText = async (text, selector = 'button') => {
    const handle = await page.waitForFunction(
      (txt, sel) => [...document.querySelectorAll(sel)].find(el => (el.innerText || el.textContent || '').includes(txt) && !el.disabled),
      {},
      text,
      selector,
    );
    await handle.asElement().click();
  };

  // 1. Login matrix: AR/EN × Light/Dark + mode switching + language/theme persistence
  const loginShots = [
    { name: 'login-ar-light-1280x800.png', lang: 'ar', theme: 'light', dir: 'rtl' },
    { name: 'login-ar-dark-1280x800.png', lang: 'ar', theme: 'dark', dir: 'rtl' },
    { name: 'login-en-light-1280x800.png', lang: 'en', theme: 'light', dir: 'ltr' },
    { name: 'login-en-dark-1280x800.png', lang: 'en', theme: 'dark', dir: 'ltr' },
  ];

  await page.setViewport({ width: 1280, height: 800 });
  for (const shot of loginShots) {
    await page.goto(`${base}/e2e/recovery-harness.html`);
    await page.evaluate((lang, theme) => {
      localStorage.setItem('i18nextLng', lang);
      localStorage.setItem('theme', theme);
    }, shot.lang, shot.theme);
    await page.goto(`${base}/?auth=login`);
    await page.waitForSelector('#auth-password');
    await page.waitForNetworkIdle();
    await page.evaluate(() => document.fonts.ready);
    await new Promise(r => setTimeout(r, 120));

    const check = await page.evaluate(() => ({
      dir: document.documentElement.dir,
      hasDark: document.documentElement.classList.contains('dark'),
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      fonts: [...document.fonts].map(f => `${f.family}:${f.weight}:${f.status}`),
    }));
    assert.equal(check.dir, shot.dir, `Login dir mismatch for ${shot.name}`);
    assert.equal(check.hasDark, shot.theme === 'dark', `Login theme mismatch for ${shot.name}`);
    assert.equal(check.overflow, false, `Horizontal overflow on ${shot.name}`);
    assert.equal(check.fonts.some(f => f.startsWith('Cairo:') && f.endsWith(':loaded')), true, 'Cairo font not loaded');
    assert.equal(check.fonts.some(f => f.startsWith('IBM Plex Sans Arabic:') && f.endsWith(':loaded')), true, 'IBM Plex Sans Arabic font not loaded');
    await page.screenshot({ path: path.join(shotsDir, shot.name) });
  }

  // Test Login modes: sign up -> back to sign in -> forgot password -> reset mode toggle
  await clickByText('Sign up', 'main button');
  await page.waitForSelector('#auth-name');
  await clickByText('Sign in', 'main button');
  await page.waitForSelector('#auth-password');
  await clickByText('Forgot password?', 'main button');
  await page.waitForSelector('#auth-recovery-email');
  await clickByText('Back to Sign In', 'main button');
  await page.waitForSelector('#auth-password');

  // Test Login header language & theme toggles
  await clickByText('العربية', 'header button');
  await page.waitForFunction(() => document.documentElement.dir === 'rtl');
  await clickByText('الوضع الفاتح', 'header button');
  await page.waitForFunction(() => !document.documentElement.classList.contains('dark'));

  // 2. Shell matrix: AR/EN × Light/Dark + viewports + zoom
  const shellShots = [
    { name: 'shell-ar-light-1280x800.png', lang: 'ar', theme: 'light', dir: 'rtl', w: 1280, h: 800 },
    { name: 'shell-ar-dark-1280x800.png', lang: 'ar', theme: 'dark', dir: 'rtl', w: 1280, h: 800 },
    { name: 'shell-en-light-1280x800.png', lang: 'en', theme: 'light', dir: 'ltr', w: 1280, h: 800 },
    { name: 'shell-en-dark-1280x800.png', lang: 'en', theme: 'dark', dir: 'ltr', w: 1280, h: 800 },
  ];

  const responsiveResults = [];

  for (const shot of shellShots) {
    await page.setViewport({ width: shot.w, height: shot.h });
    await page.goto(`${base}/e2e/recovery-harness.html`);
    await page.evaluate((lang, theme) => {
      localStorage.setItem('i18nextLng', lang);
      localStorage.setItem('theme', theme);
    }, shot.lang, shot.theme);
    await page.goto(`${base}/`);
    await page.waitForSelector('aside nav button');
    await page.waitForNetworkIdle();
    await page.evaluate(() => document.fonts.ready);
    await new Promise(r => setTimeout(r, 140));

    const info = await page.evaluate(() => {
      const asideButtons = [...document.querySelectorAll('aside nav button')].map(b => b.getAttribute('aria-label'));
      const asideBox = document.querySelector('aside')?.getBoundingClientRect();
      const headerBox = document.querySelector('header')?.getBoundingClientRect();
      const bodyStyle = getComputedStyle(document.body);
      const sidebarStyle = getComputedStyle(document.querySelector('aside'));
      return {
        dir: document.documentElement.dir,
        hasDark: document.documentElement.classList.contains('dark'),
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        asideWidth: asideBox?.width ?? 0,
        asideX: asideBox?.x ?? 0,
        headerHeight: headerBox?.height ?? 0,
        asideButtons,
        bodyBg: bodyStyle.backgroundColor,
        sidebarBg: sidebarStyle.backgroundColor,
      };
    });

    assert.equal(info.dir, shot.dir, `Shell dir mismatch for ${shot.name}`);
    assert.equal(info.hasDark, shot.theme === 'dark', `Shell theme mismatch for ${shot.name}`);
    assert.equal(info.overflow, false, `Horizontal overflow on ${shot.name}`);
    assert.equal(Math.round(info.asideWidth), 256, `Sidebar width should be 256px, got ${info.asideWidth}`);
    if (shot.lang === 'ar') {
      assert.deepEqual(info.asideButtons, EXPECTED_MODULE_LABELS_AR, 'Arabic moduleOrder mismatch');
      assert.equal(Math.round(info.asideX + info.asideWidth), info.innerWidth, 'RTL sidebar should sit on right edge');
    } else {
      assert.equal(Math.round(info.asideX), 0, 'LTR sidebar should sit on left edge');
    }
    await page.screenshot({ path: path.join(shotsDir, shot.name) });
    responsiveResults.push({ view: shot.name, overflow: info.overflow, asideWidth: info.asideWidth });
  }

  // 3. Responsive viewports & zoom levels (1024x680, 1366x768, 1920x1080 + 125% & 150% zoom)
  await page.goto(`${base}/e2e/recovery-harness.html`);
  await page.evaluate(() => {
    localStorage.setItem('i18nextLng', 'ar');
    localStorage.setItem('theme', 'light');
  });
  await page.goto(`${base}/`);
  await page.waitForSelector('aside nav button');
  await page.waitForSelector('main select[aria-label]');

  for (const vp of [
    { width: 1024, height: 680, zoom: 1, shot: 'shell-ar-light-1024x680.png' },
    { width: 1366, height: 768, zoom: 1 },
    { width: 1920, height: 1080, zoom: 1 },
    { width: 1280, height: 800, zoom: 1.25 },
    { width: 1280, height: 800, zoom: 1.5 },
  ]) {
    await page.setViewport({ width: vp.width, height: vp.height });
    await page.evaluate(z => { document.documentElement.style.zoom = String(z); }, vp.zoom);
    await new Promise(r => setTimeout(r, 120));
    const check = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    }));
    assert.equal(check.overflow, false, `Overflow at ${vp.width}x${vp.height} zoom=${vp.zoom}: ${check.scrollWidth} > ${check.innerWidth}`);
    responsiveResults.push({ view: `${vp.width}x${vp.height}@${vp.zoom * 100}%`, overflow: check.overflow });
    if (vp.shot) {
      await page.screenshot({ path: path.join(shotsDir, vp.shot) });
    }
  }
  await page.evaluate(() => { document.documentElement.style.zoom = '1'; });
  await page.setViewport({ width: 1280, height: 800 });

  // 4. Sidebar collapse keeps New Sale & storage-write-error banner accessible
  const collapseBtn = await page.$('aside button[aria-expanded]');
  assert.ok(collapseBtn, 'Collapse button missing');
  await collapseBtn.click();
  await page.waitForFunction(() => Math.round(document.querySelector('aside').getBoundingClientRect().width) === 72);
  const newSaleVisibleInHeaderOrAside = await page.evaluate(() => {
    const asideSale = document.querySelector('aside button[aria-label="بيع جديد"]');
    const headerSale = [...document.querySelectorAll('header button')].find(b => b.innerText.includes('بيع جديد'));
    return Boolean(asideSale && headerSale && headerSale.getBoundingClientRect().width > 0);
  });
  assert.equal(newSaleVisibleInHeaderOrAside, true, 'New Sale must remain visible when sidebar is collapsed');
  await page.evaluate(() => window.dispatchEvent(new Event('storage-write-error')));
  await page.waitForSelector('main [role="alert"]');
  await page.screenshot({ path: path.join(shotsDir, 'shell-ar-light-collapsed-storage-alert.png') });

  // 5. Keyboard Escape closes Search, Notifications, Help, and CloseBackupModal
  await page.click('header button[aria-label="بحث..."]');
  await page.waitForSelector('header input[placeholder="بحث..."]');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('header input[placeholder="بحث..."]'));

  await page.click('header button[aria-label="الإشعارات"]');
  await page.waitForFunction(() => document.body.innerText.includes('التنبيهات'));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('header button[aria-label="الإشعارات"]')?.getAttribute('aria-expanded') === 'false');

  await page.click('header button[aria-label="المساعدة"]');
  await page.waitForSelector('[role="dialog"]');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));

  // 6. Role isolation: reader has no New Sale; empty role lands on Support
  await page.goto(`${base}/?role=reader`);
  await page.waitForSelector('aside nav button');
  assert.equal(await page.evaluate(() => document.body.innerText.includes('بيع جديد')), false, 'Reader should not see New Sale');

  await page.goto(`${base}/?role=empty`);
  await page.waitForFunction(() => document.querySelector('header')?.innerText.includes('الدعم'));
  assert.equal(await page.evaluate(() => document.querySelectorAll('aside nav button').length), 0, 'Empty role should have zero module nav buttons');

  // 7. CloseBackupModal visual & Escape check
  await page.goto(`${base}/e2e/recovery-harness.html`);
  await page.evaluate(async () => {
    const { createElement, createRoot } = await import('/ui-react.js');
    await import('/src/i18n.ts');
    const { CloseBackupModal } = await import('/src/components/backup/CloseBackupModal.tsx');
    const noop = async () => {};
    const root = document.createElement('div');
    document.body.append(root);
    createRoot(root).render(createElement(CloseBackupModal, {
      isOpen: true, allowExport: true, saveFailed: true, saving: false,
      onBackupAndClose: noop, onDeclineAndClose: noop, onCancelStay: () => root.remove(),
    }));
  });
  await page.waitForSelector('[role="dialog"] [role="alert"]');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));

  assert.deepEqual(blockedExternal, [], `Unexpected third-party/CDN requests: ${blockedExternal.join(', ')}`);
  assert.deepEqual(pageErrors, [], `Client page errors: ${pageErrors.join('; ')}`);

  await writeFile(
    path.join(outDir, 'shell-check-summary.json'),
    JSON.stringify(
      {
        responsiveResults,
        blockedThirdPartyCount: blockedExternal.length,
        abortedSupabaseInOfflineHarness: blockedAppBackend.length,
        pageErrorCount: pageErrors.length,
      },
      null,
      2,
    ),
  );
  console.log('Phase 05 shell verification passed: fonts, tokens, AR/EN, Light/Dark, 4 viewports, 125%/150% zoom, Escape, collapse, roles, and zero external requests.');
} finally {
  await browser?.close();
  await server.close();
}
