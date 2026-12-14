import { sha256 } from 'js-sha256';
import type { AppState, InvoiceShare, SaleInvoice } from '@/types';
import { idbGet, idbSetMany, idbDelete, idbKeysWithPrefix } from '@/db/idb';
import { supabase } from '@/services/supabase';
import { buildUnifiedInvoiceModel, resolveInvoiceRenderer } from './invoiceModel';
import { matchesDisplayRule, resolveUniversalConfig } from './invoiceDesignSchema';
import { createInvoiceQrImage } from './invoiceQr';

const endpoint =
  (import.meta.env.VITE_SUPABASE_URL || (import.meta.env.MODE === 'test' ? 'https://example.invalid' : '')) +
  '/functions/v1/invoice-pdf';
const key = (team: string, url: string) => 'invoice-pdf:' + team + ':' + url;
export const notice = (ar: boolean) => (ar ? 'يتاح الرابط بعد المزامنة' : 'Available after sync');
export const waiting = (ar: boolean) =>
  ar
    ? 'سيفتح رابط الفاتورة بعد عودة الإنترنت واكتمال المزامنة والرفع.'
    : 'The link will open after reconnection, sync and upload.';
export function shareEnabled(design: AppState['invoiceDesign'], ar: boolean) {
  if (
    design.sharePostedSales !== true ||
    design.showQr === false ||
    resolveInvoiceRenderer(design) !== 'universal'
  )
    return false;
  const u = resolveUniversalConfig(design);
  const field = u.fields.qrCode;
  return u.sections.header.visible && field?.visible === true && matchesDisplayRule(field.rules, 'sale', ar);
}

export function newShareUrl() {
  if (!/^https:\/\/[\w.-]+\/functions\/v1\/invoice-pdf$/.test(endpoint)) throw Error('Missing share endpoint');
  const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
  return endpoint + '/' + token;
}

interface LocalCopy {
  bytes: Uint8Array;
}
const pending = (team: string) => 'pending-pdf:' + team + ':';

export function trustedShare(share?: InvoiceShare): share is InvoiceShare {
  return (
    share?.version === 1 &&
    typeof share.url === 'string' &&
    share.url.startsWith(endpoint + '/') &&
    /^[a-f0-9]{64}$/.test(share.url.slice(endpoint.length + 1)) &&
    /^[a-f0-9]{64}$/.test(share.sha256)
  );
}
export async function prepareShare(data: AppState, sale: SaleInvoice, team: string, ar: boolean) {
  if (sale.lifecycleStatus !== 'posted' || !sale.issueSnapshot || !shareEnabled(data.invoiceDesign, ar)) return;
  const url = newShareUrl();
  const model = buildUnifiedInvoiceModel(data, sale, 'sale', {
    mode: 'original',
    isRTL: ar,
    qrImageData: await createInvoiceQrImage(url, true),
    qrPendingNotice: notice(ar),
  });
  model.publicLink = url;
  const { generateInvoicePdf } = await import('./invoicePdf');
  const pdf = await generateInvoicePdf(model, data.company, data.invoiceDesign, 'sale', ar);
  if (pdf.renderer !== 'canvas-a4' || !model.qrImageData || pdf.bytes.length > 20 * 1024 * 1024)
    throw Error('Cannot share PDF');
  await idbSetMany(
    [
      [key(team, url), { bytes: pdf.bytes }],
      [pending(team) + url, true],
    ],
    true,
  );
  return { version: 1, url, number: sale.invoiceNumber, isRTL: ar, sha256: pdf.sha256 } satisfies InvoiceShare;
}

export async function sendCopy(
  share: InvoiceShare,
  copy: LocalCopy,
  upload: (bytes: Uint8Array) => Promise<Response>,
) {
  if (sha256(copy.bytes) !== share.sha256) throw Error('Local PDF mismatch');
  const response = await upload(copy.bytes);
  if (!response.ok || (await response.text()) !== share.sha256) throw Error('Unconfirmed upload');
}

export async function requestShare(share: InvoiceShare, team: string, id: string, body: Blob | string) {
  if (!trustedShare(share)) throw Error('Invalid URL');
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw Error('Offline');
  return fetch(share.url, {
    method: typeof body === 'string' ? 'DELETE' : 'POST',
    headers: {
      Authorization: 'Bearer ' + data.session.access_token,
      'x-team': team,
      'x-sale': encodeURIComponent(id),
    },
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(45000),
  });
}

export async function publishPending(sales: SaleInvoice[], team: string, valid: () => boolean) {
  const queued = new Set(await idbKeysWithPrefix(pending(team)));
  if (!queued.size) return;
  for (const sale of sales) {
    if (!valid()) return;
    const share = sale.pdfShare;
    if (!trustedShare(share) || !queued.has(pending(team) + share.url) || sale.lifecycleStatus !== 'posted')
      continue;
    const storageKey = key(team, share.url);
    const copy = await idbGet<LocalCopy>(storageKey);
    if (!copy || !valid()) continue;
    try {
      await sendCopy(share, copy, (bytes) =>
        requestShare(share, team, sale.id, new Blob([new Uint8Array(bytes)], { type: 'application/pdf' })),
      );
      if (!valid()) return;
      await idbDelete(pending(team) + share.url);
      window.dispatchEvent(new Event('invoice-published'));
    } catch {
      // Keep the exact bytes for the next sync or restart.
    }
  }
}

export async function originalPdf(team: string, share: InvoiceShare) {
  if (!trustedShare(share)) throw Error('Invalid URL');
  const local = await idbGet<LocalCopy>(key(team, share.url));
  const bytes =
    local?.bytes ??
    new Uint8Array(await (await fetch(share.url + '?original=1', { credentials: 'omit' })).arrayBuffer());
  if (sha256(bytes) !== share.sha256) throw Error('PDF unavailable');
  return new Blob([new Uint8Array(bytes)], { type: 'application/pdf' });
}

/** Render the verified original, even on a second device with different templates. */
export async function loadPaper(team: string, share: InvoiceShare) {
  const blob = await originalPdf(team, share);
  const pdf = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdf.GlobalWorkerOptions.workerSrc ||= new URL(
    'pdfjs-dist/legacy/build/pdf.worker.mjs',
    import.meta.url,
  ).toString();
  const doc = await pdf.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false })
    .promise;
  const pages: string[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const viewport = page.getViewport({ scale: 3 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise;
      pages.push(canvas.toDataURL('image/png'));
      canvas.width = canvas.height = 0;
      page.cleanup();
    }
    return pages;
  } finally {
    await doc.destroy();
  }
}

export function originalPrintHtml(pages: string[]) {
  return (
    '<style>@page{size:A4;margin:0}.original{display:block;width:100%;max-width:210mm;margin:auto;break-after:page}.original:last-child{break-after:auto}</style>' +
    pages.map((src) => '<img class="original" src="' + src + '" />').join('')
  );
}
