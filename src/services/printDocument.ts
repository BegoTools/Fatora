import { invoke, isTauri } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import i18n from '@/i18n';

let closePreview: (() => void) | undefined;

/** Print the main webview: popup windows and hidden frame printing are unreliable on desktop. */
export function printDocument(html: string): void {
  closePreview?.();
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  parsed.querySelectorAll('script,iframe,object,embed,link,base,meta').forEach(node => node.remove());
  parsed.querySelectorAll('*').forEach(node => {
    Array.from(node.attributes).forEach(attribute => {
      if (attribute.name.startsWith('on') || /^(?:javascript|vbscript):/i.test(attribute.value.trim())) node.removeAttribute(attribute.name);
    });
  });
  const arabic = i18n.language.startsWith('ar');
  const previousTitle = document.title;
  const previousFocus = document.activeElement as HTMLElement | null;
  const host = document.createElement('div');
  host.id = 'document-print-preview';
  host.setAttribute('role', 'dialog');
  host.setAttribute('aria-modal', 'true');
  host.setAttribute('aria-label', arabic ? 'معاينة الطباعة' : 'Print preview');
  const shadow = host.attachShadow({ mode: 'open' });
  const layout = document.createElement('style');
  layout.textContent = `:host{position:fixed;inset:0;z-index:2147483647;display:block;background:#e8edf2;color:#172033;overflow:auto;font:14px Arial,sans-serif}
    .toolbar{position:sticky;top:0;background:white;padding:16px;display:flex;align-items:center;gap:14px;z-index:1;border-bottom:1px solid #ddd}
    button{padding:10px 18px;cursor:pointer;border:1px solid #00355f;border-radius:6px;background:#00355f;color:white;font:inherit}button:disabled{opacity:.5}
    .paper{background:white;margin:20px auto;padding:24px;max-width:1100px;min-height:70vh}
    @media print{:host{position:static!important;overflow:visible!important;background:white}.toolbar{display:none!important}.paper{margin:0;padding:0;max-width:none;min-height:0}}`;
  const toolbar = document.createElement('div');
  toolbar.className = 'toolbar';
  toolbar.dir = arabic ? 'rtl' : 'ltr';
  const print = document.createElement('button');
  print.textContent = arabic ? 'طباعة / حفظ PDF' : 'Print / Save PDF';
  const close = document.createElement('button');
  close.textContent = arabic ? 'إغلاق' : 'Close';
  const hint = document.createElement('span');
  hint.textContent = arabic ? 'لحفظ PDF، اختر Microsoft Print to PDF أو Save as PDF من نافذة الطباعة.' : 'To save a PDF, choose Microsoft Print to PDF or Save as PDF in the print dialog.';
  toolbar.append(print, close, hint);
  const paper = document.createElement('div');
  paper.className = 'paper';
  paper.dir = parsed.documentElement.dir || (arabic ? 'rtl' : 'ltr');
  // Shadow DOM keeps invoice/report styles separate from the live application.
  parsed.head.querySelectorAll('style').forEach(style => shadow.appendChild(style.cloneNode(true)));
  paper.append(...Array.from(parsed.body.childNodes));
  shadow.append(layout, toolbar, paper);
  const printStyle = document.createElement('style');
  printStyle.textContent = '@media print{html,body{height:auto!important;overflow:visible!important;background:white!important}body> :not(#document-print-preview){display:none!important}#document-print-preview{display:block!important}}';
  document.head.appendChild(printStyle);
  document.body.appendChild(host);
  document.title = parsed.title || previousTitle;
  const root = document.getElementById('root');
  const wasInert = root?.inert;
  if (root) root.inert = true;
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') cleanup();
    if (event.key === 'Tab') {
      event.preventDefault();
      (shadow.activeElement === print ? close : print).focus();
    }
  };
  const cleanup = () => {
    host.remove(); printStyle.remove(); document.title = previousTitle;
    if (root) root.inert = wasInert || false;
    document.removeEventListener('keydown', onKey);
    closePreview = undefined;
    previousFocus?.focus();
  };
  closePreview = cleanup;
  close.onclick = cleanup;
  document.addEventListener('keydown', onKey);
  print.onclick = async () => {
    print.disabled = true;
    try {
      await document.fonts.ready;
      await Promise.all(Array.from(paper.querySelectorAll('img')).map(img => img.decode().catch(() => undefined)));
      if (isTauri()) await invoke('print_document');
      else window.print();
    } catch {
      toast.error(arabic ? 'تعذر فتح الطباعة. أعد تشغيل النسخة المحدّثة من البرنامج وحاول مرة أخرى.' : 'Could not open printing. Restart the updated application and try again.');
      hint.textContent = arabic ? 'تعذر فتح نافذة الطباعة. أعد المحاولة بعد تشغيل النسخة المحدّثة.' : 'Could not open the print dialog. Retry using the updated application.';
    } finally { print.disabled = false; }
  };
  print.focus();
}
