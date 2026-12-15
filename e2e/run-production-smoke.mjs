import { createServer } from 'node:net';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.resolve(root, process.env.E2E_DIST || 'dist');
const host = '127.0.0.1';
const configuredPort = Number(process.env.E2E_PORT ?? 4173);
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');

function fail(message) {
  throw new Error(`[production-smoke] ${message}`);
}

async function ensureAvailablePort(port) {
  await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', () => reject(new Error(`port ${port} is already in use; choose E2E_PORT before running the smoke test.`)));
    server.listen(port, host, () => server.close(resolve));
  });
}

async function waitForPreview(baseUrl, child) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) fail(`Vite preview exited early with code ${child.exitCode}.`);
    try {
      const response = await fetch(baseUrl, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
    } catch {
      // Preview is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  fail('Vite preview did not become ready within 20 seconds.');
}

function assetUrl(baseUrl, file) {
  return new URL(file.replace(/^\//, ''), `${baseUrl}/`).toString();
}

async function findBrowserExecutable() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return process.env.PUPPETEER_EXECUTABLE_PATH;
  const candidates = process.platform === 'win32'
    ? [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    ]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Keep looking: CI may instead provide PUPPETEER_EXECUTABLE_PATH.
    }
  }
  return undefined;
}

async function assertPublishedModuleChunks(baseUrl) {
  const manifest = JSON.parse(await readFile(path.join(dist, '.vite', 'manifest.json'), 'utf8'));
  const expectedSources = ['src/pages/Sales.tsx', 'src/pages/Treasury.tsx', 'src/pages/Reports.tsx'];
  for (const source of expectedSources) {
    const entry = manifest[source];
    if (!entry?.file) fail(`manifest does not publish ${source}.`);
    const response = await fetch(assetUrl(baseUrl, entry.file));
    if (!response.ok) fail(`${source} chunk returned HTTP ${response.status}.`);
  }
}

async function run() {
  if (!Number.isInteger(configuredPort) || configuredPort < 1 || configuredPort > 65_535) fail('E2E_PORT must be a valid TCP port.');
  await ensureAvailablePort(configuredPort);
  const baseUrl = `http://${host}:${configuredPort}`;
  const preview = spawn(process.execPath, [viteBin, 'preview', '--outDir', dist, '--host', host, '--port', String(configuredPort), '--strictPort'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  preview.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

  try {
    await waitForPreview(baseUrl, preview);
    await assertPublishedModuleChunks(baseUrl);
    for (const file of ['favicon.ico', 'favicon.png']) {
      const response = await fetch(assetUrl(baseUrl, file));
      const expected = await readFile(path.join(root, 'public', file));
      if (!response.ok || !expected.equals(Buffer.from(await response.arrayBuffer()))) {
        fail(`${file} is missing or does not match the bundled icon.`);
      }
    }

    const executablePath = await findBrowserExecutable();
    const browser = await puppeteer.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    try {
      const page = await browser.newPage();
      await page.setRequestInterception(true);
      page.on('request', request => {
        const url = request.url();
        if (url.startsWith(baseUrl + '/') || url.startsWith('data:')) void request.continue();
        else void request.abort();
      });
      const clientErrors = [];
      page.on('pageerror', (error) => clientErrors.push(error.message));
      const response = await page.goto(baseUrl, { waitUntil: 'networkidle0', timeout: 30_000 });
      if (!response?.ok()) fail(`application shell returned HTTP ${response?.status() ?? 'no response'}.`);
      await page.waitForSelector('#root input[type=password]', { timeout: 10_000 });
      const renderedText = await page.evaluate(() => document.body.innerText);
      if (!renderedText.trim()) fail('application shell rendered an empty document.');
      if (clientErrors.length) fail(`application shell raised: ${clientErrors.join('; ')}`);
    } finally {
      await browser.close();
    }
    console.log('Production smoke passed: shell loaded and cashier/manager/accountant module chunks are published.');
  } finally {
    if (preview.exitCode === null) {
      preview.kill();
      await new Promise((resolve) => preview.once('exit', resolve));
    }
    if (stderr.trim()) process.stderr.write(stderr);
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
