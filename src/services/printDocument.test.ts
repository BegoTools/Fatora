import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { closePrintPreview, printDocument } from './printDocument';
import { printReport } from './reportPrint';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => undefined),
  isTauri: vi.fn(() => false),
}));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/i18n', () => ({
  default: { language: 'en' },
}));

class FakeElement {
  tagName: string;
  id = '';
  className = '';
  textContent = '';
  dir = '';
  type = '';
  disabled = false;
  inert = false;
  nonce = '';
  isConnected = true;
  complete = true;
  naturalWidth = 100;
  style: { cssText: string } = { cssText: '' };
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  attributes = new Map<string, string>();
  shadowRoot: FakeElement | null = null;
  onclick: (() => unknown) | null = null;
  focused = false;
  decodeImpl?: () => Promise<void>;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  get childNodes() {
    return this.children;
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'class') this.className = value;
    if (name === 'nonce') this.nonce = value;
  }

  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
  }

  appendChild<T extends FakeElement>(child: T): T {
    child.parent = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  append(...nodes: FakeElement[]) {
    nodes.forEach(n => this.appendChild(n));
  }

  remove() {
    if (this.parent) {
      this.parent.children = this.parent.children.filter(c => c !== this);
      this.parent = null;
    }
    this.isConnected = false;
  }

  attachShadow(_init: { mode: 'open' | 'closed' }) {
    this.shadowRoot = new FakeElement('shadow-root');
    return this.shadowRoot;
  }

  focus() {
    this.focused = true;
  }

  getClientRects() {
    return [{ width: 1280, height: 800 }];
  }

  decode() {
    if (this.decodeImpl) return this.decodeImpl();
    return Promise.resolve();
  }

  private walk(): FakeElement[] {
    const out: FakeElement[] = [];
    for (const child of this.children) {
      out.push(child, ...child.walk());
    }
    return out;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const all = this.walk();
    if (selector === '*') return all;
    if (selector === 'img') return all.filter(el => el.tagName === 'IMG');
    if (selector === 'style') return all.filter(el => el.tagName === 'STYLE');
    if (selector === 'style[nonce]') return all.filter(el => el.tagName === 'STYLE' && (Boolean(el.nonce) || el.attributes.has('nonce')));
    if (selector === '[style]') return all.filter(el => el.attributes.has('style'));
    if (selector.includes(',')) {
      const tags = new Set(selector.split(',').map(s => s.trim().toUpperCase()));
      return all.filter(el => tags.has(el.tagName));
    }
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      return all.filter(el => el.className.split(/\s+/).includes(cls));
    }
    const attrMatch = /^(?:([a-z0-9_-]+))?\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i.exec(selector);
    if (attrMatch) {
      const [, tag, attr, val] = attrMatch;
      return all.filter(el => {
        if (tag && el.tagName !== tag.toUpperCase()) return false;
        if (!el.attributes.has(attr)) return false;
        return val === undefined || el.attributes.get(attr) === val;
      });
    }
    return all.filter(el => el.tagName === selector.toUpperCase());
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function installFakeDom(options?: {
  fontsStatus?: 'loaded' | 'loading' | 'none';
  nonce?: string;
  bodyImgs?: Array<{ src?: string; complete?: boolean; naturalWidth?: number; decodeImpl?: () => Promise<void> }>;
}) {
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const root = new FakeElement('div');
  root.id = 'root';
  body.appendChild(root);

  if (options?.nonce) {
    const style = new FakeElement('style');
    style.setAttribute('nonce', options.nonce);
    head.appendChild(style);
  }

  const keyListeners = new Set<(event: unknown) => void>();
  const triggerBtn = new FakeElement('button');

  const fakeDocument: Record<string, unknown> = {
    title: 'Fatora ERP',
    head,
    body,
    activeElement: triggerBtn,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: (id: string) => {
      if (id === 'root') return root;
      return body.children.find(c => c.id === id) ?? null;
    },
  };

  if (options?.fontsStatus !== 'none') {
    fakeDocument.fonts = {
      status: options?.fontsStatus ?? 'loaded',
      ready: Promise.resolve(),
    };
  }

  const fakeWindow = {
    print: vi.fn(),
    addEventListener: (_type: string, fn: (event: unknown) => void) => keyListeners.add(fn),
    removeEventListener: (_type: string, fn: (event: unknown) => void) => keyListeners.delete(fn),
  };

  class FakeDOMParser {
    parseFromString(html: string) {
      const parsedHead = new FakeElement('head');
      const parsedBody = new FakeElement('body');
      const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(html);
      const dirMatch = /<html[^>]*dir="([^"]+)"/i.exec(html);
      const styleMatches = html.matchAll(/<style>([\s\S]*?)<\/style>/gi);
      for (const m of styleMatches) {
        const st = new FakeElement('style');
        st.textContent = m[1];
        parsedHead.appendChild(st);
      }
      const bodyMatch = /<body>([\s\S]*?)<\/body>/i.exec(html);
      const content = new FakeElement('div');
      content.textContent = bodyMatch ? bodyMatch[1] : html;
      parsedBody.appendChild(content);

      for (const imgSpec of options?.bodyImgs ?? []) {
        const img = new FakeElement('img');
        if (imgSpec.src) img.setAttribute('src', imgSpec.src);
        img.complete = imgSpec.complete ?? true;
        img.naturalWidth = imgSpec.naturalWidth ?? 100;
        img.decodeImpl = imgSpec.decodeImpl;
        parsedBody.appendChild(img);
      }

      return {
        title: titleMatch?.[1] ?? '',
        documentElement: { dir: dirMatch?.[1] ?? '' },
        head: parsedHead,
        body: parsedBody,
        querySelectorAll: () => [],
      };
    }
  }

  vi.stubGlobal('HTMLElement', FakeElement);
  vi.stubGlobal('DOMParser', FakeDOMParser);
  vi.stubGlobal('document', fakeDocument);
  vi.stubGlobal('window', fakeWindow);
  vi.stubGlobal('getComputedStyle', () => ({ position: 'fixed' }));

  return {
    head,
    body,
    root,
    triggerBtn,
    fakeDocument,
    fakeWindow,
    fireKeyDown: (key: string) => {
      const evt = {
        key,
        shiftKey: false,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        stopImmediatePropagation: vi.fn(),
      };
      keyListeners.forEach(fn => fn(evt));
      return evt;
    },
  };
}

describe('F11 regression: printDocument & printReport browser + Tauri print reliability', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isTauri).mockReturnValue(false);
    i18n.language = 'en';
  });

  afterEach(() => {
    closePrintPreview();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('calls window.print() synchronously in browser mode when fonts and images are already ready', () => {
    const { body, root, fakeDocument, fakeWindow } = installFakeDom({ fontsStatus: 'loaded' });

    printDocument('<!doctype html><html><head><title>INV-100</title></head><body><p>Invoice</p></body></html>', 'A4');

    const host = body.children.find(c => c.id === 'document-print-preview')!;
    expect(host).toBeDefined();
    expect(fakeDocument.title).toBe('INV-100');
    expect(root.inert).toBe(true);

    const printBtn = host.shadowRoot!.querySelector('button[data-action="print"]')!;
    const savePdfBtn = host.shadowRoot!.querySelector('button[data-action="save-pdf"]');
    const hint = host.shadowRoot!.querySelector('.hint')!;
    expect(savePdfBtn).toBeNull();
    expect(hint.textContent).toContain('Save as PDF');

    // Triggering click must invoke window.print() synchronously before returning
    void printBtn.onclick?.();
    expect(fakeWindow.print).toHaveBeenCalledTimes(1);
    expect(printBtn.disabled).toBe(false);
  });

  it('still reaches window.print() when document.fonts is undefined', async () => {
    const { body, fakeWindow } = installFakeDom({ fontsStatus: 'none' });

    printDocument('<html><head><title>Barcodes</title></head><body><div>Barcode</div></body></html>');
    const host = body.children.find(c => c.id === 'document-print-preview')!;
    const printBtn = host.shadowRoot!.querySelector('button[data-action="print"]')!;

    await printBtn.onclick?.();
    expect(fakeWindow.print).toHaveBeenCalledTimes(1);
  });

  it('bounds stalled image decoding with a timeout so window.print() is still reached', async () => {
    vi.useFakeTimers();
    const { body, fakeWindow } = installFakeDom({
      fontsStatus: 'loaded',
      bodyImgs: [
        {
          src: 'https://example.invalid/logo.png',
          complete: false,
          naturalWidth: 0,
          decodeImpl: () => new Promise<void>(() => { /* intentionally never resolves */ }),
        },
      ],
    });

    printDocument('<html><head><title>Slow Logo</title></head><body><img src="https://example.invalid/logo.png"/></body></html>');
    const host = body.children.find(c => c.id === 'document-print-preview')!;
    const printBtn = host.shadowRoot!.querySelector('button[data-action="print"]')!;

    const promise = printBtn.onclick?.() as Promise<void>;
    expect(fakeWindow.print).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1600);
    await promise;

    expect(fakeWindow.print).toHaveBeenCalledTimes(1);
    expect(printBtn.disabled).toBe(false);
  });

  it('surfaces browser print errors via onPrintError, error toast, and hint, then re-enables Print button', async () => {
    const { body, fakeWindow } = installFakeDom({ fontsStatus: 'loaded' });
    const onPrintError = vi.fn();
    fakeWindow.print.mockImplementationOnce(() => {
      throw new Error('Printer offline');
    });

    printDocument('<html><head><title>INV-ERR</title></head><body>Invoice</body></html>', 'A4', { onPrintError });
    const host = body.children.find(c => c.id === 'document-print-preview')!;
    const printBtn = host.shadowRoot!.querySelector('button[data-action="print"]')!;
    const hint = host.shadowRoot!.querySelector('.hint')!;

    await printBtn.onclick?.();

    expect(onPrintError).toHaveBeenCalledOnce();
    expect(toast.error).toHaveBeenCalledOnce();
    expect(hint.className).toContain('error');
    expect(printBtn.disabled).toBe(false);
  });

  it('routes desktop printing through Tauri print_document command and surfaces rejection clearly', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    const { body, fakeWindow } = installFakeDom({ fontsStatus: 'loaded', nonce: 'tauri-nonce-1' });
    const onPrintError = vi.fn();

    printDocument('<html><head><title>Desktop Doc</title><style>.x{color:red}</style></head><body>Desktop</body></html>', 'A4', {
      onPrintError,
    });
    const host = body.children.find(c => c.id === 'document-print-preview')!;
    const shadowStyles = host.shadowRoot!.querySelectorAll('style');
    expect(shadowStyles.every(st => st.nonce === 'tauri-nonce-1')).toBe(true);
    expect(shadowStyles.some(st => st.textContent.includes('visibility:visible!important'))).toBe(true);

    const printBtn = host.shadowRoot!.querySelector('button[data-action="print"]')!;
    await printBtn.onclick?.();
    expect(invoke).toHaveBeenCalledWith('print_document');
    expect(fakeWindow.print).not.toHaveBeenCalled();

    vi.mocked(invoke).mockRejectedValueOnce(new Error('WebView2 print error'));
    await printBtn.onclick?.();
    expect(onPrintError).toHaveBeenCalledOnce();
    expect(toast.error).toHaveBeenCalledOnce();
    expect(printBtn.disabled).toBe(false);
  });

  it('restores document.title, root.inert, and focus on Escape close', () => {
    const { body, root, triggerBtn, fakeDocument, fireKeyDown } = installFakeDom();
    const onClose = vi.fn();

    printDocument('<html><head><title>Report Title</title></head><body>Body</body></html>', 'A4', { onClose });
    expect(fakeDocument.title).toBe('Report Title');
    expect(root.inert).toBe(true);

    fireKeyDown('Escape');
    expect(body.children.find(c => c.id === 'document-print-preview')).toBeUndefined();
    expect(fakeDocument.title).toBe('Fatora ERP');
    expect(root.inert).toBe(false);
    expect(triggerBtn.focused).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('printReport localizes empty message for LTR/RTL and selects landscape A4 for wide reports', () => {
    const { head, body } = installFakeDom();

    printReport({
      title: 'Sales Report',
      columns: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'],
      rows: [],
      direction: 'ltr',
    });

    const host = body.children.find(c => c.id === 'document-print-preview')!;
    const paperText = host.shadowRoot!.querySelector('.paper')!.querySelector('div')!.textContent;
    expect(paperText).toContain('No data available for the selected period');
    expect(head.querySelectorAll('style').some(s => s.textContent.includes('A4 landscape'))).toBe(true);
  });
});
