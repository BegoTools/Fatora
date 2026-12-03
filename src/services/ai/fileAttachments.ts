import type { AIFileAttachment, AIImageAttachment } from '@/types/ai';
import { prepareAIImageAttachment } from '@/services/ai/reportExport';

export const MAX_AI_FILE_BYTES = 15 * 1024 * 1024;
export const MAX_EXTRACTED_CHARS = 18000;
export const MAX_SHEETS = 5;
export const MAX_ROWS_PER_SHEET = 200;
export const MAX_PDF_PAGES = 15;
export const MAX_AI_ATTACHMENTS = 3;

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;
const SPREADSHEET_EXT_RE = /\.(xlsx|xls|csv|tsv|ods)$/i;
const PDF_EXT_RE = /\.pdf$/i;
const ARCHIVE_DOC_EXT_RE = /\.(docx|odt|zip)$/i;
const TEXT_EXT_RE = /\.(txt|md|markdown|json|xml|html?|ya?ml|sql|log|ini|conf|cfg|rtf|js|mjs|cjs|ts|tsx|jsx|py|css|scss|env|sh|bat|ps1)$/i;

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function makeAttachmentId(name: string): string {
  try {
    return `att-${crypto.randomUUID()}`;
  } catch {
    return `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${name.slice(0, 8)}`;
  }
}

function truncateText(raw: string, maxChars = MAX_EXTRACTED_CHARS): string {
  const cleaned = raw.replace(/\r\n/g, '\n').trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars)}\n... [truncated, ${cleaned.length - maxChars} more chars]`;
}

function stripRtf(rtfText: string): string {
  return rtfText
    .replace(/\\par[d]?/g, '\n')
    .replace(/\\tab/g, '\t')
    .replace(/\\'[0-9a-fA-F]{2}/g, ' ')
    .replace(/\\[a-z]+-?\d* ?/gi, '')
    .replace(/[{}]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractXmlText(xml: string, paragraphTag: string): string {
  const withBreaks = xml
    .replace(new RegExp(`</${paragraphTag}>`, 'gi'), '\n')
    .replace(/<\/w:tc>/gi, ' | ')
    .replace(/<\/w:tr>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return withBreaks
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function readFileAsArrayBuffer(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') {
    return file.arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('FILE_READ_FAILED'));
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(file);
  });
}

async function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  const buf = await readFileAsArrayBuffer(file);
  return new TextDecoder('utf-8', { fatal: false }).decode(buf);
}

async function parseSpreadsheetAttachment(file: File, id: string): Promise<AIFileAttachment> {
  const XLSX = await import('xlsx');
  const lower = file.name.toLowerCase();
  const isTextDelimited = lower.endsWith('.csv') || lower.endsWith('.tsv') || file.type === 'text/csv';

  const workbook = isTextDelimited
    ? XLSX.read(await readFileAsText(file), { type: 'string' })
    : XLSX.read(await readFileAsArrayBuffer(file), { type: 'array' });

  const sheetNames = (workbook.SheetNames || []).slice(0, MAX_SHEETS);
  let totalRows = 0;
  const sections: string[] = [];

  for (const sheetName of sheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
    const nonEmptyRows = rows.filter((r) => Array.isArray(r) && r.some((cell) => String(cell ?? '').trim() !== ''));
    const limited = nonEmptyRows.slice(0, MAX_ROWS_PER_SHEET);
    totalRows += nonEmptyRows.length;

    const lines = limited.map((row) =>
      row.map((cell) => String(cell ?? '').replace(/\s+/g, ' ').trim()).join(' | '),
    );
    if (nonEmptyRows.length > MAX_ROWS_PER_SHEET) {
      lines.push(`... (${nonEmptyRows.length - MAX_ROWS_PER_SHEET} more rows omitted)`);
    }
    sections.push(`### Sheet: ${sheetName} (${nonEmptyRows.length} rows)\n${lines.join('\n')}`);
  }

  if ((workbook.SheetNames || []).length > MAX_SHEETS) {
    sections.push(`... (${workbook.SheetNames.length - MAX_SHEETS} additional sheets omitted)`);
  }

  const extractedText = truncateText(
    sections.join('\n\n') || '(Empty spreadsheet — no rows detected)',
  );

  return {
    id,
    name: file.name,
    mimeType: file.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    sizeBytes: file.size,
    kind: 'spreadsheet',
    extractedText,
    metaLabel: `${sheetNames.length} sheet(s) • ${totalRows} rows`,
  };
}

async function parsePdfAttachment(file: File, id: string): Promise<AIFileAttachment> {
  const data = await readFileAsArrayBuffer(file);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc ||= new URL(
    'pdfjs-dist/legacy/build/pdf.worker.mjs',
    import.meta.url,
  ).toString();

  const pdfDoc = await pdfjs.getDocument({ data: new Uint8Array(data), useSystemFonts: true }).promise;
  try {
    const numPages = pdfDoc.numPages || 0;
    const maxPages = Math.min(numPages, MAX_PDF_PAGES);
    const pageTexts: string[] = [];

    for (let p = 1; p <= maxPages; p += 1) {
      const page = await pdfDoc.getPage(p);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => {
          const cand = item as { str?: unknown; hasEOL?: unknown };
          const str = typeof cand.str === 'string' ? cand.str : '';
          return cand.hasEOL ? `${str}\n` : `${str} `;
        })
        .join('')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
      if (text) {
        pageTexts.push(`[Page ${p}]\n${text}`);
      }
    }

    if (numPages > MAX_PDF_PAGES) {
      pageTexts.push(`... (${numPages - MAX_PDF_PAGES} additional pages omitted)`);
    }

    const combinedText = pageTexts.join('\n\n').trim();
    let scannedImage: AIImageAttachment | undefined;

    // Scanned PDF fallback: render page 1 to JPEG for vision analysis when text is nearly empty
    if (combinedText.length < 25 && numPages >= 1 && typeof document !== 'undefined') {
      try {
        const page1 = await pdfDoc.getPage(1);
        const baseViewport = page1.getViewport({ scale: 1 });
        const scale = Math.min(2, 1280 / Math.max(baseViewport.width, baseViewport.height, 1));
        const viewport = page1.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d');
        if (ctx) {
          await page1.render({ canvasContext: ctx, viewport }).promise;
          const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
          scannedImage = {
            base64: dataUrl.slice(dataUrl.indexOf(',') + 1),
            mimeType: 'image/jpeg',
            previewUrl: dataUrl,
            name: `${file.name} (Page 1)`,
          };
        }
      } catch {
        /* ignore canvas render fallback errors in headless tests */
      }
    }

    return {
      id,
      name: file.name,
      mimeType: file.type || 'application/pdf',
      sizeBytes: file.size,
      kind: 'pdf',
      image: scannedImage,
      extractedText: truncateText(
        combinedText ||
          (scannedImage
            ? '[Scanned PDF: text layer empty; page 1 rendered as image for visual reading.]'
            : '[PDF contains no extractable text.]'),
      ),
      metaLabel: `${numPages} page(s) • ${formatFileSize(file.size)}`,
    };
  } finally {
    await pdfDoc.destroy();
  }
}

async function parseZipOrDocAttachment(file: File, id: string): Promise<AIFileAttachment> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(await readFileAsArrayBuffer(file));
  const lower = file.name.toLowerCase();

  if (lower.endsWith('.docx') && zip.file('word/document.xml')) {
    const xml = await zip.file('word/document.xml')!.async('string');
    const text = extractXmlText(xml, 'w:p');
    return {
      id,
      name: file.name,
      mimeType: file.type || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: file.size,
      kind: 'document',
      extractedText: truncateText(text || '(Empty Word document)'),
      metaLabel: `Word DOCX • ${formatFileSize(file.size)}`,
    };
  }

  if (lower.endsWith('.odt') && zip.file('content.xml')) {
    const xml = await zip.file('content.xml')!.async('string');
    const text = extractXmlText(xml, 'text:p');
    return {
      id,
      name: file.name,
      mimeType: file.type || 'application/vnd.oasis.opendocument.text',
      sizeBytes: file.size,
      kind: 'document',
      extractedText: truncateText(text || '(Empty ODT document)'),
      metaLabel: `ODT • ${formatFileSize(file.size)}`,
    };
  }

  // Generic ZIP archive: list entries and include small UTF-8 text snippets
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  const listing = entries.slice(0, 80).map((f) => `- ${f.name}`).join('\n');
  const snippets: string[] = [`Archive files (${entries.length}):\n${listing}`];
  let budget = 6000;
  for (const entry of entries) {
    if (budget <= 0) break;
    if (!TEXT_EXT_RE.test(entry.name)) continue;
    const txt = await entry.async('string');
    const slice = txt.slice(0, Math.min(2000, budget));
    snippets.push(`### ${entry.name}\n${slice}`);
    budget -= slice.length;
  }

  return {
    id,
    name: file.name,
    mimeType: file.type || 'application/zip',
    sizeBytes: file.size,
    kind: 'document',
    extractedText: truncateText(snippets.join('\n\n')),
    metaLabel: `ZIP • ${entries.length} file(s)`,
  };
}

function looksLikeUtf8Text(buf: ArrayBuffer): boolean {
  const sample = new Uint8Array(buf, 0, Math.min(4096, buf.byteLength));
  if (sample.length === 0) return true;
  let controlCount = 0;
  for (let i = 0; i < sample.length; i += 1) {
    const b = sample[i];
    if (b === 0) return false; // binary NUL byte
    if (b < 32 && b !== 9 && b !== 10 && b !== 13) controlCount += 1;
  }
  return controlCount / sample.length < 0.08;
}

export async function prepareAIFileAttachment(file: File): Promise<AIFileAttachment> {
  if (!file || file.size <= 0) {
    throw new Error('EMPTY_FILE');
  }
  if (file.size > MAX_AI_FILE_BYTES) {
    throw new Error('FILE_TOO_LARGE');
  }

  const id = makeAttachmentId(file.name);
  const lower = file.name.toLowerCase();
  const mime = (file.type || '').toLowerCase();

  // 1. Images
  if (mime.startsWith('image/') || IMAGE_EXT_RE.test(lower)) {
    const img = await prepareAIImageAttachment(file);
    return {
      id,
      name: file.name,
      mimeType: img.mimeType,
      sizeBytes: file.size,
      kind: 'image',
      image: img,
      metaLabel: formatFileSize(file.size),
    };
  }

  // 2. Spreadsheets (Excel / CSV / TSV / ODS)
  if (
    SPREADSHEET_EXT_RE.test(lower) ||
    mime.includes('spreadsheet') ||
    mime.includes('excel') ||
    mime === 'text/csv'
  ) {
    return parseSpreadsheetAttachment(file, id);
  }

  // 3. PDF
  if (PDF_EXT_RE.test(lower) || mime === 'application/pdf') {
    return parsePdfAttachment(file, id);
  }

  // 4. Word DOCX / ODT / ZIP
  if (
    ARCHIVE_DOC_EXT_RE.test(lower) ||
    mime.includes('wordprocessingml') ||
    mime === 'application/zip' ||
    mime === 'application/x-zip-compressed'
  ) {
    return parseZipOrDocAttachment(file, id);
  }

  // 5. Text / Code / JSON / XML / Sniffed UTF-8 text
  if (mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml' || TEXT_EXT_RE.test(lower)) {
    let text = await readFileAsText(file);
    if (lower.endsWith('.rtf')) text = stripRtf(text);
    return {
      id,
      name: file.name,
      mimeType: file.type || 'text/plain',
      sizeBytes: file.size,
      kind: 'text',
      extractedText: truncateText(text || '(Empty text file)'),
      metaLabel: formatFileSize(file.size),
    };
  }

  // Sniff unknown extension to see if it's actually readable UTF-8 text
  const rawBuf = await readFileAsArrayBuffer(file);
  if (looksLikeUtf8Text(rawBuf)) {
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(rawBuf);
    return {
      id,
      name: file.name,
      mimeType: file.type || 'text/plain',
      sizeBytes: file.size,
      kind: 'text',
      extractedText: truncateText(decoded),
      metaLabel: formatFileSize(file.size),
    };
  }

  // 6. Any other binary file
  return {
    id,
    name: file.name,
    mimeType: file.type || 'application/octet-stream',
    sizeBytes: file.size,
    kind: 'binary',
    extractedText: `[Binary file attached: ${file.name}, type=${file.type || 'unknown'}, size=${formatFileSize(file.size)}. Direct text extraction is not available for this binary format.]`,
    metaLabel: formatFileSize(file.size),
  };
}

export function formatAttachmentsForPrompt(attachments: AIFileAttachment[]): {
  textBlock: string;
  primaryImage?: AIImageAttachment;
} {
  let primaryImage: AIImageAttachment | undefined;
  const blocks: string[] = [];

  for (const att of attachments) {
    if (!primaryImage && att.image) {
      primaryImage = att.image;
    }
    const header = `--- Attached File: ${att.name} (${att.kind}${att.metaLabel ? `, ${att.metaLabel}` : ''}) ---`;
    if (att.extractedText) {
      blocks.push(`${header}\n${att.extractedText}`);
    } else if (att.image) {
      blocks.push(`${header}\n[Image attached for visual analysis]`);
    }
  }

  return {
    textBlock: blocks.join('\n\n'),
    primaryImage,
  };
}
