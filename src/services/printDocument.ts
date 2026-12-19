import { invoke, isTauri } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import i18n from '@/i18n';

export interface PrintDocumentOptions {
  /** Optional direct offline PDF export callback rendered as a toolbar button. */
  onSavePdf?: () => Promise<void>;
  /** Called after the print preview dialog closes and focus is restored. */
  onClose?: () => void;
  /** Called if the underlying printer / webview print call rejects or throws. */
  onPrintError?: (error: unknown) => void;
}

const PRINT_ASSET_TIMEOUT_MS = 1500;

let closePreview: (() => void) | undefined;

export function closePrintPreview() {
  closePreview?.();
}

async function waitForPrintAssets(
  needsFonts: boolean,
  pendingImgs: HTMLImageElement[],
  timeoutMs = PRINT_ASSET_TIMEOUT_MS,
): Promise<void> {
  const tasks: Promise<unknown>[] = [];
  if (needsFonts && document.fonts?.ready) {
    tasks.push(document.fonts.ready.catch(() => undefined));
  }
  for (const img of pendingImgs) {
    if (typeof img.decode === 'function') {
      tasks.push(img.decode().catch(() => undefined));
    } else {
      tasks.push(
        new Promise<void>(resolve => {
          img.addEventListener('load', () => resolve(), { once: true });
          img.addEventListener('error', () => resolve(), { once: true });
        }),
      );
    }
  }
  if (tasks.length === 0) return;

  let timerId: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all(tasks),
      new Promise<void>(resolve => {
        timerId = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timerId !== undefined) clearTimeout(timerId);
  }
}

/** Print the main webview: popup windows and hidden frame printing are unreliable on desktop. */
export function printDocument(
  html: string,
  pageSize?: 'A4' | 'A4 landscape',
  options?: PrintDocumentOptions,
): { close: () => void } {
  closePreview?.();
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  parsed.querySelectorAll('script,iframe,object,embed,link,base,meta').forEach(node => node.remove());
  parsed.querySelectorAll('*').forEach(node => {
    Array.from(node.attributes).forEach(attribute => {
      if (attribute.name.startsWith('on') || /^(?:javascript|vbscript):/i.test(attribute.value.trim())) {
        node.removeAttribute(attribute.name);
      }
    });
  });

  const arabic = i18n.language.startsWith('ar');
  const previousTitle = document.title;
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const host = document.createElement('div');
  host.id = 'document-print-preview';
  host.setAttribute('role', 'dialog');
  host.setAttribute('aria-modal', 'true');
  host.setAttribute('aria-label', arabic ? 'معاينة الطباعة' : 'Print preview');

  const shadow = host.attachShadow({ mode: 'open' });
  // Packaged Tauri adds a per-document style nonce. Without it WebView2
  // rejects the overlay CSS and leaves the preview behind the invoice.
  const nonceEl = document.head.querySelector<HTMLStyleElement>('style[nonce]');
  const nonce = nonceEl?.nonce || nonceEl?.getAttribute('nonce') || undefined;
  const layout = document.createElement('style');
  if (nonce) layout.nonce = nonce;
  layout.textContent = `:host{position:fixed;inset:0;z-index:2147483647;display:block;background:#eef1f6;color:#191B21;overflow:auto;font:14px "IBM Plex Sans Arabic",Arial,sans-serif}
    .toolbar{position:sticky;top:0;background:#ffffff;padding:12px 18px;display:flex;align-items:center;flex-wrap:wrap;gap:10px;z-index:2;border-bottom:1px solid #C3C6D4;box-shadow:0 1px 3px rgba(0,0,0,.06)}
    .preview-badge{font-size:12px;font-weight:700;color:#00377D;background:#E8F0FE;border:1px solid #C3C6D4;border-radius:6px;padding:4px 10px}
    button{padding:9px 16px;cursor:pointer;border:1px solid #00377D;border-radius:8px;background:#00377D;color:#ffffff;font:600 13px "IBM Plex Sans Arabic",Arial,sans-serif;transition:opacity 120ms ease}
    button:hover:not(:disabled){opacity:.92}
    button:focus-visible{outline:2px solid #0A4DA6;outline-offset:2px}
    button.secondary{background:#ffffff;color:#191B21;border-color:#C3C6D4}
    button.secondary:hover:not(:disabled){background:#F3F3FB;opacity:1}
    button:disabled{opacity:.5;cursor:not-allowed}
    .hint{color:#434752;font-size:12.5px}
    .hint.error{color:#BA1A1A;font-weight:600}
    .paper{background:transparent;margin:20px auto;padding:0 16px 24px;max-width:960px;min-height:70vh}
    @media print{:host{position:static!important;overflow:visible!important;background:#ffffff;visibility:visible!important}.toolbar{display:none!important}.paper,.paper *{visibility:visible!important}.paper{margin:0;padding:0;max-width:none;min-height:0}}`;

  const toolbar = document.createElement('div');
  toolbar.className = 'toolbar';
  toolbar.dir = arabic ? 'rtl' : 'ltr';

  const badge = document.createElement('span');
  badge.className = 'preview-badge';
  badge.textContent = arabic ? 'معاينة الطباعة' : 'Print Preview';

  const printBtn = document.createElement('button');
  printBtn.type = 'button';
  printBtn.setAttribute('data-action', 'print');
  printBtn.textContent = arabic ? 'طباعة' : 'Print';

  let savePdfBtn: HTMLButtonElement | null = null;
  if (options?.onSavePdf) {
    savePdfBtn = document.createElement('button');
    savePdfBtn.type = 'button';
    savePdfBtn.className = 'secondary';
    savePdfBtn.setAttribute('data-action', 'save-pdf');
    savePdfBtn.textContent = arabic ? 'حفظ PDF مباشرة' : 'Save PDF';
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'secondary';
  closeBtn.setAttribute('data-action', 'close');
  closeBtn.textContent = arabic ? 'إغلاق' : 'Close';

  const defaultHintText = savePdfBtn
    ? (arabic
        ? 'اختر الطابعة أو استخدم «حفظ PDF مباشرة» لحفظ نسخة A4 دون نافذة الطباعة.'
        : 'Choose your printer or use Save PDF for a direct A4 file.')
    : (arabic
        ? 'اضغط «طباعة» لاختيار الطابعة أو حفظ نسخة PDF من نافذة الطباعة.'
        : 'Click Print to choose your printer or select "Save as PDF" in the print dialog.');

  const hint = document.createElement('span');
  hint.className = 'hint';
  hint.setAttribute('role', 'status');
  hint.textContent = defaultHintText;

  if (savePdfBtn) toolbar.append(badge, printBtn, savePdfBtn, closeBtn, hint);
  else toolbar.append(badge, printBtn, closeBtn, hint);

  const paper = document.createElement('div');
  paper.className = 'paper';
  paper.dir = parsed.documentElement.dir || (arabic ? 'rtl' : 'ltr');

  // Shadow DOM keeps invoice/report styles isolated from the live application.
  parsed.head.querySelectorAll('style').forEach(style => {
    const sheet = document.createElement('style');
    if (nonce) sheet.nonce = nonce;
    sheet.textContent = style.textContent;
    shadow.appendChild(sheet);
  });
  paper.append(...Array.from(parsed.body.childNodes));
  // Apply template formatting through the CSSOM when style attributes are restricted.
  if (nonce) {
    paper.querySelectorAll<HTMLElement>('[style]').forEach(node => {
      const css = node.getAttribute('style') || '';
      node.removeAttribute('style');
      node.style.cssText = css;
    });
  }
  shadow.append(layout, toolbar, paper);

  const printStyle = document.createElement('style');
  if (nonce) printStyle.nonce = nonce;
  printStyle.textContent = `${pageSize ? `@page {size:${pageSize}; margin:10mm}` : ''}
    @media print{html,body{height:auto!important;overflow:visible!important;background:white!important}body> :not(#document-print-preview){display:none!important}#document-print-preview{display:block!important;visibility:visible!important}}`;
  document.head.appendChild(printStyle);
  document.body.appendChild(host);
  document.title = parsed.title || previousTitle;

  const root = document.getElementById('root');
  const wasInert = root?.inert;

  const focusableButtons = [printBtn, ...(savePdfBtn ? [savePdfBtn] : []), closeBtn];
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    host.remove();
    printStyle.remove();
    document.title = previousTitle;
    if (root) root.inert = wasInert || false;
    window.removeEventListener('keydown', onKey, true);
    closePreview = undefined;
    if (previousFocus && previousFocus.isConnected) {
      previousFocus.focus();
    }
    options?.onClose?.();
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      cleanup();
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      const idx = focusableButtons.indexOf(shadow.activeElement as HTMLButtonElement);
      const nextIdx = event.shiftKey
        ? (idx <= 0 ? focusableButtons.length - 1 : idx - 1)
        : (idx + 1) % focusableButtons.length;
      focusableButtons[nextIdx]?.focus();
    }
  };

  closePreview = cleanup;
  if (getComputedStyle(host).position !== 'fixed' || !host.getClientRects().length) {
    cleanup();
    toast.error(arabic ? 'تعذر فتح معاينة الطباعة. حاول مرة أخرى أو احفظ ملف PDF.' : 'Could not open print preview. Retry or save a PDF.');
    return { close: cleanup };
  }
  if (root) root.inert = true;
  closeBtn.onclick = cleanup;
  window.addEventListener('keydown', onKey, true);

  printBtn.onclick = async () => {
    if (printBtn.disabled) return;
    printBtn.disabled = true;
    hint.className = 'hint';
    hint.textContent = defaultHintText;
    try {
      const needsFonts = Boolean(document.fonts && document.fonts.status !== 'loaded' && document.fonts.ready);
      const pendingImgs = Array.from(paper.querySelectorAll('img')).filter(
        img => Boolean(img.getAttribute('src')) && (!img.complete || img.naturalWidth === 0),
      );
      // Only yield asynchronously when fonts or images still need decoding;
      // otherwise call window.print() synchronously inside the user gesture.
      if (needsFonts || pendingImgs.length > 0) {
        await waitForPrintAssets(needsFonts, pendingImgs);
      }
      if (closed) return;
      if (isTauri()) {
        await invoke('print_document');
      } else {
        if (typeof window.print !== 'function') {
          throw new Error('Browser print dialog is unavailable.');
        }
        window.print();
      }
    } catch (error) {
      options?.onPrintError?.(error);
      const msg = arabic
        ? 'تعذر فتح الطابعة أو أُلغيت الطباعة. يمكنك المحاولة مجددًا أو حفظ نسخة PDF.'
        : 'Could not open the printer. You can retry printing or save a PDF copy.';
      toast.error(msg);
      hint.className = 'hint error';
      hint.textContent = msg;
    } finally {
      printBtn.disabled = false;
      if (!closed) printBtn.focus();
    }
  };

  if (savePdfBtn && options?.onSavePdf) {
    savePdfBtn.onclick = async () => {
      if (!savePdfBtn || savePdfBtn.disabled) return;
      savePdfBtn.disabled = true;
      hint.className = 'hint';
      try {
        await options.onSavePdf!();
        hint.textContent = arabic ? 'تم تجهيز ملف PDF بنجاح.' : 'PDF file prepared successfully.';
      } catch (error) {
        options?.onPrintError?.(error);
        const msg = arabic
          ? 'تعذر إنشاء ملف PDF. حاول مرة أخرى.'
          : 'Could not generate PDF file. Please try again.';
        toast.error(msg);
        hint.className = 'hint error';
        hint.textContent = msg;
      } finally {
        savePdfBtn.disabled = false;
      }
    };
  }

  printBtn.focus();
  return { close: cleanup };
}
