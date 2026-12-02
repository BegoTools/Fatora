import puppeteer from 'puppeteer';
import fs from 'fs';

const ownerEmail = process.env.TEST_USER_EMAIL;
const ownerPassword = process.env.TEST_USER_PASSWORD;
const employeeEmail = process.env.TEST_EMPLOYEE_EMAIL || `employee_test_${Date.now()}@example.com`;
const employeePassword = process.env.TEST_EMPLOYEE_PASSWORD;
const appUrl = process.env.APP_URL || 'http://localhost:3001/';

if (!ownerEmail || !ownerPassword || !employeePassword) {
  console.error('Required env vars: TEST_USER_EMAIL, TEST_USER_PASSWORD, TEST_EMPLOYEE_PASSWORD');
  process.exit(1);
}

async function runTest() {
  let executablePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  if (!fs.existsSync(executablePath)) {
    executablePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  }

  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });

  try {
    if (!fs.existsSync('scratch')) fs.mkdirSync('scratch');
    await page.goto(appUrl, { waitUntil: 'networkidle2' });

    const emailInput = await page.$('input[type="email"]');
    if (emailInput) {
      await page.type('input[type="email"]', ownerEmail);
      await page.type('input[type="password"]', ownerPassword);
      const buttons = await page.$$('button');
      for (const btn of buttons) {
        const text = await page.evaluate(el => el.textContent, btn);
        if (text && (text.includes('تسجيل الدخول') || text.includes('Login') || text.includes('دخول'))) {
          await btn.click();
          break;
        }
      }
      await new Promise(r => setTimeout(r, 3000));
    }

    const tabs = await page.$$('button');
    for (const tab of tabs) {
      const text = await page.evaluate(el => el.textContent, tab);
      if (text && (text.includes('المستخدمين') || text.includes('Users'))) {
        await tab.click();
        await new Promise(r => setTimeout(r, 1500));
        break;
      }
    }

    const addButtons = await page.$$('button');
    for (const btn of addButtons) {
      const text = await page.evaluate(el => el.textContent, btn);
      if (text && (text.includes('إضافة حساب موظف') || text.includes('Add Employee Account'))) {
        await btn.click();
        await new Promise(r => setTimeout(r, 1500));
        const nameInput = await page.$('input[type="text"]');
        if (nameInput) await nameInput.type('Test Employee');
        const emailInputModal = await page.$('input[type="email"]');
        if (emailInputModal) await emailInputModal.type(employeeEmail);
        const passInputs = await page.$$('input[type="password"]');
        if (passInputs.length > 0) await passInputs[passInputs.length - 1].type(employeePassword);
        break;
      }
    }
  } finally {
    await browser.close();
  }
}

runTest();
