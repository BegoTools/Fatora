// ============================================================
// Fatora ERP - مولّد ملف PDF المحلي للفاتورة (Offline A4 PDF)
// ------------------------------------------------------------
// يولّد ملف PDF فعلي بمقاس A4 (210×297 مم) محليًا بالكامل بدون
// إنترنت أو نافذة طباعة النظام، بنفس التخطيط الموحد والخطوط
// المحلية (Cairo / IBM Plex Sans Arabic / IBM Plex Mono) مع
// تشكيل عربي حقيقي وعزل BiDi وترقيم صفحات وبصمة SHA-256.
// ============================================================

import { jsPDF } from 'jspdf';
import { sha256 } from 'js-sha256';
import fatoraLogoUrl from '@/assets/logo.png';
import type { CompanySettings, InvoiceDesign, InvoiceType, UniversalBlockZone } from '@/types';
import { saveFile } from '@/services/saveFile';
import { ensureUnifiedInvoice, formatAmountNumber, isSafeInvoiceImageData, type NormalizedInvoice } from './invoiceModel';
import { A4_HEIGHT_PX, A4_PADDING_X_PX, A4_PADDING_Y_PX, A4_WIDTH_PX, type PaginatedInvoiceRow } from './invoicePagination';
import {
  buildInvoiceViewModel,
  resolveItemColumnCell,
  type InvoiceBannerVM,
  type InvoiceViewModel,
  type ResolvedCustomBlockVM,
  type SummaryRowVM,
} from './invoiceViewLines';

export interface GenerateInvoicePdfOptions {
  watermarkText?: string;
  fileNameSuffix?: string;
}

export interface GeneratedInvoicePdf {
  blob: Blob;
  bytes: Uint8Array;
  fileName: string;
  pageCount: number;
  sha256: string;
  renderer: 'canvas-a4' | 'vector-fallback';
}

const PDF_SCALE = 2.25;
const CONTENT_W = A4_WIDTH_PX - A4_PADDING_X_PX * 2; // 738px
const FOOTER_TOP_Y = A4_HEIGHT_PX - A4_PADDING_Y_PX - 38; // 1057px
const SAFE_BOTTOM_Y = FOOTER_TOP_Y - 14; // 1043px

function sanitizeFileName(raw: string): string {
  return (raw || 'invoice').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80) || 'invoice';
}

function loadLocalImage(src?: string): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  const isAllowed = isSafeInvoiceImageData(src)
    || src.startsWith('blob:')
    || src.startsWith('/')
    || (typeof location !== 'undefined' && src.startsWith(location.origin));
  if (!isAllowed) return Promise.resolve(null);
  return new Promise(resolve => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill?: string,
  stroke?: string,
  lineWidth = 1,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }
}

function drawImageContain(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  pixelated = false,
) {
  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  const scale = Math.min(boxW / iw, boxH / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  const dx = boxX + (boxW - dw) / 2;
  const dy = boxY + (boxH - dh) / 2;
  const prevSmooth = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = !pixelated;
  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.imageSmoothingEnabled = prevSmooth;
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const clean = String(text ?? '').trim();
  if (!clean) return [''];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  const pushWordHard = (word: string) => {
    let chunk = '';
    for (const ch of word) {
      const test = chunk + ch;
      if (chunk && ctx.measureText(test).width > maxWidth) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk = test;
      }
    }
    return chunk;
  };

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else if (!current) {
      current = pushWordHard(word);
    } else {
      lines.push(current);
      if (ctx.measureText(word).width <= maxWidth) {
        current = word;
      } else {
        current = pushWordHard(word);
      }
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [''];
}

function bannerPalette(kind: InvoiceBannerVM['kind']) {
  if (kind === 'reversed') return { bg: '#FFDAD6', border: '#BA1A1A', title: '#93000A', detail: '#690005' };
  if (kind === 'draft') return { bg: '#FEF3C7', border: '#D97706', title: '#92400E', detail: '#78350F' };
  if (kind === 'statement') return { bg: '#E8F0FE', border: '#00377D', title: '#00377D', detail: '#1E3A5F' };
  return { bg: '#F3F3FB', border: '#737783', title: '#191B21', detail: '#434752' };
}

function summaryColor(tone?: SummaryRowVM['tone']): string {
  if (tone === 'success') return '#006C47';
  if (tone === 'primary') return '#00377D';
  if (tone === 'danger') return '#BA1A1A';
  if (tone === 'muted') return '#434752';
  return '#191B21';
}

function createCanvasPage(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(A4_WIDTH_PX * PDF_SCALE);
  canvas.height = Math.round(A4_HEIGHT_PX * PDF_SCALE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(PDF_SCALE, PDF_SCALE);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, A4_WIDTH_PX, A4_HEIGHT_PX);
  ctx.textBaseline = 'top';
  return { canvas, ctx };
}

/** Draws a single complete A4 invoice PDF using browser native font shaping on high-DPI Canvas 2D. */
async function renderCanvasA4Pages(
  vm: InvoiceViewModel,
): Promise<HTMLCanvasElement[] | null> {
  const probe = createCanvasPage();
  if (!probe) return null;

  if (typeof document !== 'undefined' && document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // Proceed with fallback system fonts if font readiness rejects
    }
  }

  const allBlocks: ResolvedCustomBlockVM[] = [
    ...vm.customBlocksByZone.header,
    ...vm.customBlocksByZone.details,
    ...vm.customBlocksByZone.before_items,
    ...vm.customBlocksByZone.side_column,
    ...vm.customBlocksByZone.after_summary,
    ...vm.customBlocksByZone.footer,
  ];
  const blockImages = new Map<string, HTMLImageElement>();
  const [storeLogoImg, fatoraLogoImg, qrImg] = await Promise.all([
    loadLocalImage(vm.company.logo),
    loadLocalImage(fatoraLogoUrl),
    loadLocalImage(vm.qrImageData).then(image => {
      if (vm.qrImageData && !image) throw new Error('QR image unavailable');
      return image;
    }),
    ...allBlocks.map(async blk => {
      const src = blk.kind === 'image' ? blk.imageData : blk.kind === 'static_qr' ? blk.qrImageData : undefined;
      const loaded = await loadLocalImage(src);
      if (loaded) blockImages.set(blk.id, loaded);
    }),
  ]);

  const u = vm.universal;
  const isRTL = vm.isRTL;
  const FONT_HEAD = u.typography.headingFont || '"Cairo", "IBM Plex Sans Arabic", Arial, sans-serif';
  const FONT_BODY = u.typography.bodyFont || '"IBM Plex Sans Arabic", Arial, Tahoma, sans-serif';
  const FONT_MONO = u.typography.monoFont || '"IBM Plex Mono", "Courier New", monospace';

  // Logical horizontal helpers (mirror cleanly between RTL and LTR)
  const rectX = (startOffset: number, w: number) =>
    isRTL ? A4_WIDTH_PX - A4_PADDING_X_PX - startOffset - w : A4_PADDING_X_PX + startOffset;

  const drawTextStart = (
    ctx: CanvasRenderingContext2D,
    text: string,
    startOffset: number,
    y: number,
    font: string,
    color: string,
    forceLtr = false,
  ) => {
    ctx.save();
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.direction = forceLtr ? 'ltr' : (isRTL ? 'rtl' : 'ltr');
    ctx.textAlign = isRTL ? 'right' : 'left';
    const x = isRTL ? A4_WIDTH_PX - A4_PADDING_X_PX - startOffset : A4_PADDING_X_PX + startOffset;
    ctx.fillText(text, x, y);
    ctx.restore();
  };

  const drawTextEnd = (
    ctx: CanvasRenderingContext2D,
    text: string,
    endOffset: number,
    y: number,
    font: string,
    color: string,
    forceLtr = false,
  ) => {
    ctx.save();
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.direction = forceLtr ? 'ltr' : (isRTL ? 'rtl' : 'ltr');
    ctx.textAlign = isRTL ? 'left' : 'right';
    const x = isRTL ? A4_PADDING_X_PX + endOffset : A4_WIDTH_PX - A4_PADDING_X_PX - endOffset;
    ctx.fillText(text, x, y);
    ctx.restore();
  };

  const drawTextCenter = (
    ctx: CanvasRenderingContext2D,
    text: string,
    centerX: number,
    y: number,
    font: string,
    color: string,
    forceLtr = false,
  ) => {
    ctx.save();
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.direction = forceLtr ? 'ltr' : (isRTL ? 'rtl' : 'ltr');
    ctx.textAlign = 'center';
    ctx.fillText(text, centerX, y);
    ctx.restore();
  };

  // Dynamic column widths summing exactly to CONTENT_W (738px)
  const rawWidths = vm.activeColumns.map(c => Math.max(28, Math.round((c.normalizedWidthPct / 100) * CONTENT_W)));
  const widthDiff = CONTENT_W - rawWidths.reduce((s, w) => s + w, 0);
  if (rawWidths.length > 0) {
    const descIdx = vm.activeColumns.findIndex(c => c.field === 'description');
    rawWidths[descIdx >= 0 ? descIdx : rawWidths.length - 1] += widthDiff;
  }
  const COLS = vm.activeColumns.map((col, idx) => ({
    col,
    w: rawWidths[idx],
    align: col.align,
  }));

  const colStartOffset = (colIdx: number) => COLS.slice(0, colIdx).reduce((s, c) => s + c.w, 0);

  const drawCustomZone = (
    ctx: CanvasRenderingContext2D,
    zone: UniversalBlockZone,
    yStart: number,
    startOff = 0,
    zoneWidth = CONTENT_W,
    pageInfo: { isFirstPage: boolean; isLastPage: boolean } = { isFirstPage: true, isLastPage: true },
  ): number => {
    const blocks = vm.customBlocksByZone[zone].filter(blk => {
      const pv = blk.rules?.pageVisibility;
      if (!pv || pv === 'every') return true;
      return pv === 'first' ? pageInfo.isFirstPage : pageInfo.isLastPage;
    });
    if (blocks.length === 0) return yStart;
    let y = yStart;
    for (const blk of blocks) {
      const st = blk.style || {};
      const boxW = blk.width === 'half' && zone !== 'side_column' ? Math.round((zoneWidth - 10) / 2) : zoneWidth;
      const boxX = rectX(startOff, boxW);
      if (blk.kind === 'divider') {
        ctx.beginPath();
        ctx.moveTo(boxX, y + 6);
        ctx.lineTo(boxX + boxW, y + 6);
        ctx.strokeStyle = st.borderColor || u.colors.borderColor;
        ctx.lineWidth = Math.max(1, st.borderWidth || 1);
        ctx.stroke();
        y += 14;
        continue;
      }
      if (blk.kind === 'image' || blk.kind === 'static_qr') {
        const img = blockImages.get(blk.id);
        const w = Math.min(boxW - 12, blk.imageWidthPx || 110);
        const h = blk.imageHeightPx || 72;
        const alignOffset = st.align === 'center' ? (boxW - w) / 2 : st.align === 'end' ? boxW - w : 0;
        const imgX = isRTL ? boxX + boxW - alignOffset - w : boxX + alignOffset;
        if (img) {
          drawImageContain(ctx, img, imgX, y + 4, w, h, blk.kind === 'static_qr');
        } else {
          drawRoundedRect(ctx, imgX, y + 4, w, h, 4, '#F3F3FB', '#737783', 1);
        }
        if (blk.label) {
          drawTextStart(ctx, blk.label, startOff + 4, y + h + 8, `500 10.5px ${FONT_BODY}`, u.colors.mutedColor);
        }
        y += h + (blk.label ? 24 : 10);
        continue;
      }
      const textContent = blk.kind === 'field' ? `${blk.label}: ${blk.text || '—'}` : (blk.text || blk.label);
      ctx.font = `${st.fontWeight || 400} ${st.fontSize || 11.5}px ${FONT_BODY}`;
      const lines = wrapText(ctx, textContent, boxW - 16);
      const headerExtra = blk.kind === 'notice' && blk.label ? 16 : 0;
      const boxH = Math.max(24, headerExtra + lines.length * 16 + 10);
      if (blk.kind === 'notice' || st.backgroundColor || (st.borderWidth && st.borderWidth > 0)) {
        drawRoundedRect(
          ctx,
          boxX,
          y,
          boxW,
          boxH,
          6,
          st.backgroundColor || (blk.kind === 'notice' ? '#F3F3FB' : undefined),
          st.borderColor || (blk.kind === 'notice' ? u.colors.borderColor : undefined),
          st.borderWidth || (blk.kind === 'notice' ? 1 : 0),
        );
      }
      let ty = y + 6;
      if (blk.kind === 'notice' && blk.label) {
        drawTextStart(ctx, blk.label, startOff + 8, ty, `600 11.5px ${FONT_BODY}`, st.color || u.colors.textColor);
        ty += 16;
      }
      lines.forEach(line => {
        drawTextStart(ctx, line, startOff + 8, ty, `${st.fontWeight || 400} ${st.fontSize || 11.5}px ${FONT_BODY}`, st.color || u.colors.textColor);
        ty += 16;
      });
      y += boxH + 8;
    }
    return y;
  };

  const drawFullHeader = (ctx: CanvasRenderingContext2D): number => {
    const y0 = A4_PADDING_Y_PX;
    // Store logo box (56x56)
    const logoBoxX = rectX(0, 56);
    drawRoundedRect(ctx, logoBoxX, y0, 56, 56, 8, '#F3F3FB', '#737783', 1);
    if (storeLogoImg) {
      drawImageContain(ctx, storeLogoImg, logoBoxX + 3, y0 + 3, 50, 50);
    } else {
      // Crisp storefront emblem fallback
      ctx.save();
      ctx.strokeStyle = vm.accentColor;
      ctx.lineWidth = 1.8;
      ctx.strokeRect(logoBoxX + 16, y0 + 24, 24, 18);
      ctx.beginPath();
      ctx.moveTo(logoBoxX + 13, y0 + 24);
      ctx.lineTo(logoBoxX + 17, y0 + 15);
      ctx.lineTo(logoBoxX + 39, y0 + 15);
      ctx.lineTo(logoBoxX + 43, y0 + 24);
      ctx.stroke();
      ctx.restore();
    }

    // Store text
    let storeY = y0;
    const storeMaxW = qrImg ? 355 : 440;
    ctx.font = `700 17px ${FONT_HEAD}`;
    const nameLines = wrapText(ctx, vm.company.name, storeMaxW).slice(0, 2);
    nameLines.forEach(line => {
      drawTextStart(ctx, line, 66, storeY, `700 17px ${FONT_HEAD}`, '#191B21');
      storeY += 23;
    });

    if (vm.company.addressPhoneLine) {
      ctx.font = `400 11.5px ${FONT_BODY}`;
      const addrLines = wrapText(ctx, vm.company.addressPhoneLine, storeMaxW).slice(0, 2);
      addrLines.forEach(line => {
        drawTextStart(ctx, line, 66, storeY + 1, `400 11.5px ${FONT_BODY}`, '#434752');
        storeY += 17;
      });
    }

    if (vm.company.crValue || vm.company.taxValue) {
      const regParts: string[] = [];
      if (vm.company.crValue) regParts.push(`${vm.company.crLabel} \u2066${vm.company.crValue}\u2069`);
      if (vm.company.taxValue) regParts.push(`${vm.company.taxLabel} \u2066${vm.company.taxValue}\u2069`);
      drawTextStart(ctx, regParts.join('   '), 66, storeY + 2, `500 11.5px ${FONT_BODY}`, '#191B21');
      storeY += 18;
    }

    // Document badge, invoice number, payment type & optional QR on end side
    let endInset = 0;
    if (qrImg) {
      const qrBoxX = rectX(CONTENT_W - 80, 80);
      drawRoundedRect(ctx, qrBoxX, y0, 80, 80, 6, '#FFFFFF', '#737783', 1);
      drawImageContain(ctx, qrImg, qrBoxX + 2, y0 + 2, 76, 76, true);
      endInset = 90;
    }

    ctx.font = `700 14.5px ${FONT_HEAD}`;
    const badgeW = Math.max(118, Math.min(200, Math.ceil(ctx.measureText(vm.titleBadge).width) + 28));
    const badgeH = 30;
    const badgeX = rectX(CONTENT_W - endInset - badgeW, badgeW);
    drawRoundedRect(ctx, badgeX, y0, badgeW, badgeH, 6, vm.accentColor, vm.accentColor, 1);
    drawTextCenter(ctx, vm.titleBadge, badgeX + badgeW / 2, y0 + 6, `700 14.5px ${FONT_HEAD}`, '#FFFFFF');

    drawTextEnd(ctx, vm.invoiceNumber, endInset, y0 + 36, `600 13px ${FONT_MONO}`, '#191B21', true);
    drawTextEnd(ctx, vm.paymentSummaryLine, endInset, y0 + 55, `400 11.5px ${FONT_BODY}`, '#434752');

    if (qrImg && vm.qrPendingNotice) drawTextEnd(ctx, vm.qrPendingNotice, endInset, y0 + 70, `400 9px ${FONT_BODY}`, '#434752');
    const headerBottom = Math.max(y0 + 78, storeY + 8, qrImg ? y0 + 84 : 0);
    ctx.beginPath();
    ctx.moveTo(A4_PADDING_X_PX, headerBottom);
    ctx.lineTo(A4_WIDTH_PX - A4_PADDING_X_PX, headerBottom);
    ctx.strokeStyle = '#191B21';
    ctx.lineWidth = 2;
    ctx.stroke();
    return headerBottom + 14;
  };

  const drawContinuationHeader = (ctx: CanvasRenderingContext2D): number => {
    const y0 = A4_PADDING_Y_PX;
    drawTextStart(ctx, `${vm.company.name} — ${vm.partyBox.name}`, 0, y0 + 4, `700 13.5px ${FONT_HEAD}`, '#191B21');
    drawTextEnd(ctx, vm.invoiceNumber, 0, y0 + 5, `600 12.5px ${FONT_MONO}`, '#191B21', true);
    ctx.font = `600 12.5px ${FONT_MONO}`;
    const numW = ctx.measureText(vm.invoiceNumber).width;
    ctx.font = `700 11.5px ${FONT_HEAD}`;
    const bW = Math.ceil(ctx.measureText(vm.titleBadge).width) + 18;
    const bX = rectX(CONTENT_W - numW - 10 - bW, bW);
    drawRoundedRect(ctx, bX, y0 + 2, bW, 22, 4, vm.accentColor);
    drawTextCenter(ctx, vm.titleBadge, bX + bW / 2, y0 + 5, `700 11.5px ${FONT_HEAD}`, '#FFFFFF');

    const lineY = y0 + 32;
    ctx.beginPath();
    ctx.moveTo(A4_PADDING_X_PX, lineY);
    ctx.lineTo(A4_WIDTH_PX - A4_PADDING_X_PX, lineY);
    ctx.strokeStyle = '#191B21';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    return lineY + 12;
  };

  const drawBanners = (ctx: CanvasRenderingContext2D, yStart: number): number => {
    let y = yStart;
    for (const banner of vm.banners) {
      const p = bannerPalette(banner.kind);
      ctx.font = `400 11px ${FONT_BODY}`;
      const detailLines = banner.detail ? wrapText(ctx, banner.detail, CONTENT_W - 24) : [];
      const h = 24 + (detailLines.length > 0 ? detailLines.length * 15 + 6 : 4);
      drawRoundedRect(ctx, A4_PADDING_X_PX, y, CONTENT_W, h, 6, p.bg, p.border, 1);
      drawTextStart(ctx, banner.title, 12, y + 6, `700 11.5px ${FONT_BODY}`, p.title);
      detailLines.forEach((line, idx) => {
        drawTextStart(ctx, line, 12, y + 23 + idx * 15, `400 10.5px ${FONT_BODY}`, p.detail);
      });
      y += h + 8;
    }
    return y;
  };

  const drawPartyAndIssueGrid = (ctx: CanvasRenderingContext2D, yStart: number): number => {
    const gap = 14;
    const partyW = Math.round((CONTENT_W - gap) * (7 / 12)); // 422px
    const issueW = CONTENT_W - gap - partyW; // 302px

    // Measure required box height
    ctx.font = `400 11.5px ${FONT_BODY}`;
    const partyAddrLines = vm.partyBox.addressPhoneLine ? wrapText(ctx, vm.partyBox.addressPhoneLine, partyW - 24) : [];
    const partyNeedH = 56 + partyAddrLines.length * 16 + (vm.partyBox.taxLineValue ? 20 : 0) + 12;
    const issueNeedH = 38 + vm.issueBox.rows.length * 19 + 12;
    const boxH = Math.max(108, partyNeedH, issueNeedH);

    // Party Box (7 cols, tonal #F3F3FB)
    const partyX = rectX(0, partyW);
    drawRoundedRect(ctx, partyX, yStart, partyW, boxH, 6, '#F3F3FB', '#C3C6D4', 1);
    drawTextStart(ctx, vm.partyBox.heading, 12, yStart + 9, `500 11.5px ${FONT_BODY}`, '#434752');
    if (vm.partyBox.code) {
      drawTextEnd(ctx, vm.partyBox.code, CONTENT_W - partyW + 12, yStart + 9, `600 11.5px ${FONT_MONO}`, '#191B21', true);
    }
    ctx.beginPath();
    ctx.moveTo(partyX + 12, yStart + 30);
    ctx.lineTo(partyX + partyW - 12, yStart + 30);
    ctx.strokeStyle = '#C3C6D4';
    ctx.lineWidth = 1;
    ctx.stroke();

    let py = yStart + 38;
    drawTextStart(ctx, vm.partyBox.name, 12, py, `600 14.5px ${FONT_BODY}`, '#191B21');
    py += 22;
    partyAddrLines.forEach(line => {
      drawTextStart(ctx, line, 12, py, `400 11.5px ${FONT_BODY}`, '#434752');
      py += 16;
    });
    if (vm.partyBox.taxLineValue) {
      drawTextStart(
        ctx,
        `${vm.partyBox.taxLineLabel} \u2066${vm.partyBox.taxLineValue}\u2069`,
        12,
        py + 2,
        `500 11.5px ${FONT_BODY}`,
        '#191B21',
      );
    }

    // Issue Details Box (5 cols, white)
    const issueStartOff = partyW + gap;
    const issueX = rectX(issueStartOff, issueW);
    drawRoundedRect(ctx, issueX, yStart, issueW, boxH, 6, '#FFFFFF', '#C3C6D4', 1);
    drawTextStart(ctx, vm.issueBox.heading, issueStartOff + 12, yStart + 9, `500 11.5px ${FONT_BODY}`, '#434752');
    if (vm.issueBox.branchLabel) {
      drawTextEnd(ctx, vm.issueBox.branchLabel, 12, yStart + 9, `600 11.5px ${FONT_BODY}`, '#191B21');
    }
    ctx.beginPath();
    ctx.moveTo(issueX + 12, yStart + 30);
    ctx.lineTo(issueX + issueW - 12, yStart + 30);
    ctx.strokeStyle = '#C3C6D4';
    ctx.lineWidth = 1;
    ctx.stroke();

    let iy = yStart + 38;
    for (const row of vm.issueBox.rows) {
      drawTextStart(ctx, row.label, issueStartOff + 12, iy, `400 11.5px ${FONT_BODY}`, '#434752');
      drawTextEnd(
        ctx,
        row.value,
        12,
        iy,
        row.mono ? `500 11.5px ${FONT_MONO}` : `500 11.5px ${FONT_BODY}`,
        '#191B21',
        Boolean(row.mono),
      );
      iy += 19;
    }

    return yStart + boxH + 16;
  };

  const drawItemsTableHeader = (ctx: CanvasRenderingContext2D, y: number): number => {
    const h = 34;
    ctx.fillStyle = u.table.headerBg;
    ctx.fillRect(A4_PADDING_X_PX, y, CONTENT_W, h);
    ctx.strokeStyle = u.table.borderColor;
    ctx.lineWidth = 1;
    ctx.strokeRect(A4_PADDING_X_PX, y, CONTENT_W, h);

    COLS.forEach((entry, i) => {
      const startOff = colStartOffset(i);
      const cx = rectX(startOff, entry.w);
      if (i > 0) {
        ctx.beginPath();
        const borderX = isRTL ? cx + entry.w : cx;
        ctx.moveTo(borderX, y);
        ctx.lineTo(borderX, y + h);
        ctx.strokeStyle = u.colors.borderColor;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      if (entry.align === 'center') {
        drawTextCenter(ctx, entry.col.label, cx + entry.w / 2, y + 10, `600 11.5px ${FONT_BODY}`, u.table.headerText);
      } else if (entry.align === 'end') {
        drawTextEnd(ctx, entry.col.label, CONTENT_W - startOff - entry.w + 8, y + 10, `600 11.5px ${FONT_BODY}`, u.table.headerText);
      } else {
        drawTextStart(ctx, entry.col.label, startOff + 8, y + 10, `600 11.5px ${FONT_BODY}`, u.table.headerText);
      }
    });

    // Strong bottom border under thead
    ctx.beginPath();
    ctx.moveTo(A4_PADDING_X_PX, y + h);
    ctx.lineTo(A4_WIDTH_PX - A4_PADDING_X_PX, y + h);
    ctx.strokeStyle = u.table.borderColor;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    return y + h;
  };

  const measureAndDrawItemRow = (
    ctx: CanvasRenderingContext2D,
    row: PaginatedInvoiceRow,
    y: number,
    dryRun: boolean,
    rowVisualIndex = 0,
  ): number => {
    const descEntry = COLS.find(c => c.col.field === 'description');
    const codeEntry = COLS.find(c => c.col.field === 'code');
    const itemName = isRTL ? (row.item.itemNameAr || row.item.itemName) : row.item.itemName;
    ctx.font = `400 12.5px ${FONT_BODY}`;
    const nameLines = descEntry
      ? (u.table.wrapDescription ? wrapText(ctx, itemName, Math.max(40, descEntry.w - 16)) : [itemName.slice(0, 42)])
      : [''];
    ctx.font = `400 10.5px ${FONT_BODY}`;
    const subLines = descEntry && row.subline ? wrapText(ctx, row.subline, Math.max(40, descEntry.w - 16)) : [];
    ctx.font = `500 11.5px ${FONT_MONO}`;
    const codeLines = codeEntry ? wrapText(ctx, row.item.code || row.item.itemId, Math.max(30, codeEntry.w - 12)) : [''];

    const descHeight = nameLines.length * 18 + (subLines.length > 0 ? subLines.length * 15 + 3 : 0);
    const codeHeight = codeLines.length * 16;
    const rowH = Math.max(36, Math.max(descHeight, codeHeight) + 16);
    if (dryRun) return rowH;

    if (u.table.stripedRows && rowVisualIndex % 2 === 1) {
      ctx.fillStyle = '#FAF9FF';
      ctx.fillRect(A4_PADDING_X_PX, y, CONTENT_W, rowH);
    }

    // Outer row border
    ctx.strokeStyle = u.colors.borderColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(A4_PADDING_X_PX, y + rowH);
    ctx.lineTo(A4_WIDTH_PX - A4_PADDING_X_PX, y + rowH);
    ctx.stroke();
    ctx.strokeStyle = u.table.borderColor;
    ctx.beginPath();
    ctx.moveTo(A4_PADDING_X_PX, y);
    ctx.lineTo(A4_PADDING_X_PX, y + rowH);
    ctx.moveTo(A4_WIDTH_PX - A4_PADDING_X_PX, y);
    ctx.lineTo(A4_WIDTH_PX - A4_PADDING_X_PX, y + rowH);
    ctx.stroke();

    // Vertical column dividers + dynamic cell content
    COLS.forEach((entry, i) => {
      const startOff = colStartOffset(i);
      const cx = rectX(startOff, entry.w);
      if (i > 0) {
        const borderX = isRTL ? cx + entry.w : cx;
        ctx.beginPath();
        ctx.moveTo(borderX, y);
        ctx.lineTo(borderX, y + rowH);
        ctx.strokeStyle = u.colors.borderColor;
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      if (entry.col.field === 'description') {
        let textY = y + 8;
        nameLines.forEach(nl => {
          drawTextStart(ctx, nl, startOff + 8, textY, `400 12.5px ${FONT_BODY}`, u.colors.textColor);
          textY += 18;
        });
        subLines.forEach(sl => {
          drawTextStart(ctx, sl, startOff + 8, textY + 1, `400 10.5px ${FONT_BODY}`, u.colors.mutedColor);
          textY += 15;
        });
        return;
      }

      if (entry.col.field === 'code') {
        codeLines.forEach((cl, li) => {
          drawTextStart(ctx, cl, startOff + 6, y + 9 + li * 15, `500 11.5px ${FONT_MONO}`, u.colors.textColor, true);
        });
        return;
      }

      const cell = resolveItemColumnCell(entry.col, row, isRTL);
      const cellFont = `${cell.bold ? 600 : 400} ${entry.col.field === 'index' ? '11.5px' : '12.5px'} ${cell.mono ? FONT_MONO : FONT_BODY}`;
      const cellColor = cell.muted ? u.colors.mutedColor : u.colors.textColor;
      if (entry.align === 'center') {
        drawTextCenter(ctx, cell.text, cx + entry.w / 2, y + 9, cellFont, cellColor, Boolean(cell.forceLtr));
      } else if (entry.align === 'end') {
        drawTextEnd(ctx, cell.text, CONTENT_W - startOff - entry.w + 8, y + 9, cellFont, cellColor, Boolean(cell.forceLtr));
      } else {
        drawTextStart(ctx, cell.text, startOff + 8, y + 9, cellFont, cellColor, Boolean(cell.forceLtr));
      }
    });

    return rowH;
  };

  const measureSummaryHeight = (ctx: CanvasRenderingContext2D): number => {
    const topH = 14 + vm.summaryTopRows.length * 22 + 34;
    const midH = 16 + vm.summaryMiddleRows.length * 23 + 12;
    const botH = 58;
    const rightH = topH + midH + botH;

    const gap = 14;
    const leftW = Math.round((CONTENT_W - gap) * (5 / 12));
    let leftH = 0;
    if (vm.tendersCard) {
      leftH += 34 + vm.tendersCard.rows.length * 18 + (vm.tendersCard.tenderedLine ? 38 : 0) + 10;
    }
    if (vm.subsequentPaymentsCard) {
      leftH += 34 + vm.subsequentPaymentsCard.rows.length * 18 + 10;
    }
    if (vm.adjustmentsCard) {
      ctx.font = `400 10.5px ${FONT_BODY}`;
      const adjRowsH = vm.adjustmentsCard.rows.reduce(
        (sum, r) => sum + 20 + wrapText(ctx, r.detail, leftW - 24).length * 14 + 6,
        0,
      );
      leftH += 34 + adjRowsH + 10;
    }
    if (vm.notesCard) {
      ctx.font = `400 11px ${FONT_BODY}`;
      const noteH = vm.notesCard.lines.reduce((s, l) => s + wrapText(ctx, l, leftW - 24).length * 15, 0);
      leftH += 34 + noteH + 10;
    }
    return Math.max(rightH, leftH) + 8;
  };

  const drawSummarySection = (ctx: CanvasRenderingContext2D, yStart: number) => {
    const gap = 14;
    const leftW = Math.round((CONTENT_W - gap) * (5 / 12)); // 302px
    const rightW = CONTENT_W - gap - leftW; // 422px
    const rightStartOff = leftW + gap;
    const rightX = rectX(rightStartOff, rightW);

    // 1. Side Column (5 cols)
    let sy = yStart;
    const drawSideCard = (
      title: string,
      titleColor: string,
      bg: string,
      bodyH: number,
      drawBody: (cardX: number, innerY: number) => void,
    ) => {
      const cardX = rectX(0, leftW);
      const totalH = 32 + bodyH + 8;
      drawRoundedRect(ctx, cardX, sy, leftW, totalH, 6, bg, '#C3C6D4', 1);
      drawTextStart(ctx, title, 10, sy + 8, `600 11.5px ${FONT_BODY}`, titleColor);
      ctx.beginPath();
      ctx.moveTo(cardX + 10, sy + 27);
      ctx.lineTo(cardX + leftW - 10, sy + 27);
      ctx.strokeStyle = '#C3C6D4';
      ctx.lineWidth = 1;
      ctx.stroke();
      drawBody(cardX, sy + 33);
      sy += totalH + 10;
    };

    if (vm.tendersCard) {
      const rows = vm.tendersCard.rows;
      const extraH = vm.tendersCard.tenderedLine ? 38 : 0;
      drawSideCard(vm.tendersCard.heading, '#191B21', '#FFFFFF', rows.length * 18 + extraH, (cardX, iy) => {
        let cy = iy;
        rows.forEach(r => {
          drawTextStart(ctx, r.label, 10, cy, `400 11px ${FONT_BODY}`, '#434752');
          drawTextEnd(ctx, r.value, CONTENT_W - leftW + 10, cy, `600 11px ${FONT_BODY}`, '#191B21', true);
          cy += 18;
        });
        if (vm.tendersCard?.tenderedLine) {
          ctx.beginPath();
          ctx.moveTo(cardX + 10, cy + 1);
          ctx.lineTo(cardX + leftW - 10, cy + 1);
          ctx.strokeStyle = '#C3C6D4';
          ctx.stroke();
          cy += 5;
          drawTextStart(ctx, vm.tendersCard.tenderedLine.label, 10, cy, `400 11px ${FONT_BODY}`, '#434752');
          drawTextEnd(ctx, vm.tendersCard.tenderedLine.value, CONTENT_W - leftW + 10, cy, `600 11px ${FONT_BODY}`, '#191B21', true);
          cy += 17;
        }
        if (vm.tendersCard?.changeLine) {
          drawTextStart(ctx, vm.tendersCard.changeLine.label, 10, cy, `400 11px ${FONT_BODY}`, '#434752');
          drawTextEnd(ctx, vm.tendersCard.changeLine.value, CONTENT_W - leftW + 10, cy, `600 11px ${FONT_BODY}`, '#006C47', true);
        }
      });
    }

    if (vm.subsequentPaymentsCard) {
      const rows = vm.subsequentPaymentsCard.rows;
      drawSideCard(vm.subsequentPaymentsCard.heading, '#00377D', '#F3F3FB', rows.length * 18, (_cardX, iy) => {
        let cy = iy;
        rows.forEach(r => {
          drawTextStart(ctx, `${r.label} (${r.date})`, 10, cy, `400 10.5px ${FONT_BODY}`, '#191B21');
          drawTextEnd(ctx, r.value, CONTENT_W - leftW + 10, cy, `600 10.5px ${FONT_BODY}`, '#006C47', true);
          cy += 18;
        });
      });
    }

    if (vm.adjustmentsCard) {
      ctx.font = `400 10.5px ${FONT_BODY}`;
      const prepared = vm.adjustmentsCard.rows.map(r => ({
        ...r,
        detailLines: wrapText(ctx, r.detail, leftW - 22),
      }));
      const bodyH = prepared.reduce((s, r) => s + 18 + r.detailLines.length * 14 + 5, 0);
      drawSideCard(vm.adjustmentsCard.heading, '#191B21', '#F3F3FB', bodyH, (_cardX, iy) => {
        let cy = iy;
        prepared.forEach(r => {
          drawTextStart(ctx, r.title, 10, cy, `600 10.5px ${FONT_BODY}`, '#191B21');
          drawTextEnd(ctx, r.value, CONTENT_W - leftW + 10, cy, `600 10.5px ${FONT_MONO}`, '#191B21', true);
          cy += 16;
          r.detailLines.forEach(dl => {
            drawTextStart(ctx, dl, 10, cy, `400 10px ${FONT_BODY}`, '#434752');
            cy += 14;
          });
          cy += 5;
        });
      });
    }

    if (vm.notesCard) {
      ctx.font = `400 11px ${FONT_BODY}`;
      const allLines = vm.notesCard.lines.flatMap(l => wrapText(ctx, l, leftW - 22));
      drawSideCard(vm.notesCard.heading, '#191B21', '#FFFFFF', allLines.length * 15, (_cardX, iy) => {
        allLines.forEach((line, idx) => {
          drawTextStart(ctx, line, 10, iy + idx * 15, `400 11px ${FONT_BODY}`, '#434752');
        });
      });
    }
    sy = drawCustomZone(ctx, 'side_column', sy, 0, leftW, { isFirstPage: false, isLastPage: true });

    // 2. Main Financial Summary Box (7 cols)
    const topH = 14 + vm.summaryTopRows.length * 22 + 34;
    const midH = 14 + vm.summaryMiddleRows.length * 23 + 12;
    const botH = 58;
    const totalBoxH = topH + midH + botH;
    const finalBarColor = vm.finalBar.isCreditInPartyFavor ? '#006C47' : vm.accentColor;

    // White top block
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(rightX, yStart, rightW, topH);
    let ry = yStart + 12;
    for (const r of vm.summaryTopRows) {
      drawTextStart(ctx, r.label, rightStartOff + 14, ry, `400 12.5px ${FONT_BODY}`, '#434752');
      drawTextEnd(ctx, r.value, 14, ry, `400 12.5px ${FONT_BODY}`, '#191B21', true);
      ry += 22;
    }

    // Net invoice divider & highlight row
    ctx.beginPath();
    ctx.moveTo(rightX + 14, ry + 2);
    ctx.lineTo(rightX + rightW - 14, ry + 2);
    ctx.strokeStyle = '#737783';
    ctx.lineWidth = 1;
    ctx.stroke();
    ry += 10;
    drawTextStart(ctx, vm.netInvoiceRow.label, rightStartOff + 14, ry, `700 14.5px ${FONT_HEAD}`, vm.accentColor);
    drawTextEnd(ctx, vm.netInvoiceRow.value, 14, ry - 1, `700 16.5px ${FONT_HEAD}`, vm.accentColor, true);

    // Tonal middle block (#F3F3FB)
    const midY = yStart + topH;
    ctx.fillStyle = '#F3F3FB';
    ctx.fillRect(rightX, midY, rightW, midH);
    ctx.beginPath();
    ctx.moveTo(rightX, midY);
    ctx.lineTo(rightX + rightW, midY);
    ctx.strokeStyle = '#737783';
    ctx.lineWidth = 1;
    ctx.stroke();

    let my = midY + 12;
    for (const r of vm.summaryMiddleRows) {
      if (r.dividerBefore) {
        ctx.beginPath();
        ctx.moveTo(rightX + 14, my - 3);
        ctx.lineTo(rightX + rightW - 14, my - 3);
        ctx.strokeStyle = '#C3C6D4';
        ctx.lineWidth = 1;
        ctx.stroke();
        my += 3;
      }
      drawTextStart(ctx, r.label, rightStartOff + 14, my, `400 12.5px ${FONT_BODY}`, '#191B21');
      drawTextEnd(
        ctx,
        r.value,
        14,
        my,
        `${r.bold ? 600 : 500} 12.5px ${FONT_BODY}`,
        summaryColor(r.tone),
        true,
      );
      my += 22;
    }

    // Royal Blue Final Balance Bar
    const botY = midY + midH;
    ctx.fillStyle = finalBarColor;
    ctx.fillRect(rightX, botY, rightW, botH);
    ctx.beginPath();
    ctx.moveTo(rightX, botY);
    ctx.lineTo(rightX + rightW, botY);
    ctx.strokeStyle = '#191B21';
    ctx.lineWidth = 2;
    ctx.stroke();

    drawTextStart(ctx, vm.finalBar.title, rightStartOff + 14, botY + 10, `700 14px ${FONT_HEAD}`, '#FFFFFF');
    drawTextStart(ctx, vm.finalBar.subtitle, rightStartOff + 14, botY + 32, `400 10.5px ${FONT_BODY}`, '#E2E8F0');
    drawTextEnd(ctx, vm.finalBar.value, 14, botY + 16, `700 19px ${FONT_HEAD}`, '#FFFFFF', true);

    // Outer 2px frame
    drawRoundedRect(ctx, rightX, yStart, rightW, totalBoxH, 6, undefined, '#191B21', 2);
  };

  const drawFooter = (ctx: CanvasRenderingContext2D, pageNumber: number, totalPages: number) => {
    ctx.beginPath();
    ctx.moveTo(A4_PADDING_X_PX, FOOTER_TOP_Y);
    ctx.lineTo(A4_WIDTH_PX - A4_PADDING_X_PX, FOOTER_TOP_Y);
    ctx.strokeStyle = '#C3C6D4';
    ctx.lineWidth = 1;
    ctx.stroke();

    const textY = FOOTER_TOP_Y + 12;
    drawTextStart(ctx, vm.footer.thankYou, 0, textY, `400 11px ${FONT_BODY}`, '#434752');

    if (totalPages > 1) {
      drawTextCenter(
        ctx,
        vm.footer.pageLabel(pageNumber, totalPages),
        A4_WIDTH_PX / 2,
        textY,
        `500 11px ${FONT_MONO}`,
        '#191B21',
      );
    }

    // Fatora ERP brand mark + text at end side (logo upright, never flipped)
    ctx.font = `400 11px ${FONT_BODY}`;
    const brandTextW = ctx.measureText(vm.footer.issuedByFatora).width;
    drawTextEnd(ctx, vm.footer.issuedByFatora, 0, textY, `400 11px ${FONT_BODY}`, '#434752');
    if (fatoraLogoImg) {
      const markX = isRTL
        ? A4_PADDING_X_PX + brandTextW + 6
        : A4_WIDTH_PX - A4_PADDING_X_PX - brandTextW - 26;
      drawImageContain(ctx, fatoraLogoImg, markX, textY - 3, 18, 18);
    }
  };

  // Render pages following vm.pagination.pages while guarding dynamically against actual font wrap overflow
  const canvases: HTMLCanvasElement[] = [];

  // Re-flow safely across pages using real measured canvas heights so NO row or summary ever collides with the footer
  type BuiltPage = { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; y: number };
  const startNewPage = (isFirst: boolean): BuiltPage => {
    const p = createCanvasPage()!;
    let y = isFirst ? drawFullHeader(p.ctx) : drawContinuationHeader(p.ctx);
    if (isFirst) {
      y = drawCustomZone(p.ctx, 'header', y, 0, CONTENT_W, { isFirstPage: true, isLastPage: false });
      if (vm.banners.length > 0) y = drawBanners(p.ctx, y);
      if (u.sections.details.visible) {
        y = drawPartyAndIssueGrid(p.ctx, y);
        y = drawCustomZone(p.ctx, 'details', y, 0, CONTENT_W, { isFirstPage: true, isLastPage: false });
      }
      y = drawCustomZone(p.ctx, 'before_items', y, 0, CONTENT_W, { isFirstPage: true, isLastPage: false });
      // Optional exchange returned-items compact section
      if (vm.exchangeReturnedSection) {
        drawTextStart(p.ctx, vm.exchangeReturnedSection.heading, 0, y, `600 12px ${FONT_BODY}`, '#191B21');
        if (vm.exchangeReturnedSection.warehouseLabel) {
          drawTextEnd(p.ctx, vm.exchangeReturnedSection.warehouseLabel, 0, y, `400 11px ${FONT_BODY}`, '#434752');
        }
        y += 20;
        for (const rr of vm.exchangeReturnedSection.rows) {
          drawTextStart(p.ctx, `${rr.index}. [${rr.code}] ${rr.name} × ${rr.qty}`, 6, y, `400 11.5px ${FONT_BODY}`, '#191B21');
          drawTextEnd(p.ctx, rr.total, 6, y, `600 11.5px ${FONT_BODY}`, '#191B21', true);
          y += 18;
        }
        y += 10;
      }
      if (vm.replacementTableHeading) {
        drawTextStart(p.ctx, vm.replacementTableHeading, 0, y, `600 12px ${FONT_BODY}`, '#191B21');
        y += 20;
      }
    }
    return { canvas: p.canvas, ctx: p.ctx, y };
  };

  const allPreparedRows = vm.pagination.pages.flatMap(p => p.rows);
  let activePage = startNewPage(true);
  canvases.push(activePage.canvas);

  if (allPreparedRows.length === 0) {
    activePage.y = drawItemsTableHeader(activePage.ctx, activePage.y);
    drawRoundedRect(activePage.ctx, A4_PADDING_X_PX, activePage.y, CONTENT_W, 36, 0, '#FFFFFF', '#737783', 1);
    drawTextCenter(
      activePage.ctx,
      isRTL ? 'لا توجد بنود في هذا المستند' : 'No line items in this document',
      A4_WIDTH_PX / 2,
      activePage.y + 11,
      `400 12px ${FONT_BODY}`,
      '#434752',
    );
    activePage.y += 50;
  } else {
    activePage.y = drawItemsTableHeader(activePage.ctx, activePage.y);
    let tableStartY = activePage.y;
    let pageRowIdx = 0;

    for (const row of allPreparedRows) {
      const rowH = measureAndDrawItemRow(activePage.ctx, row, activePage.y, true, pageRowIdx);
      if (activePage.y > tableStartY && activePage.y + rowH > SAFE_BOTTOM_Y) {
        // Close table bottom border cleanly before breaking page
        activePage.ctx.beginPath();
        activePage.ctx.moveTo(A4_PADDING_X_PX, activePage.y);
        activePage.ctx.lineTo(A4_WIDTH_PX - A4_PADDING_X_PX, activePage.y);
        activePage.ctx.strokeStyle = '#737783';
        activePage.ctx.lineWidth = 1;
        activePage.ctx.stroke();

        activePage = startNewPage(false);
        canvases.push(activePage.canvas);
        if (u.table.repeatHeaderOnPages) {
          activePage.y = drawItemsTableHeader(activePage.ctx, activePage.y);
        }
        tableStartY = activePage.y;
        pageRowIdx = 0;
      }
      const drawnH = measureAndDrawItemRow(activePage.ctx, row, activePage.y, false, pageRowIdx);
      activePage.y += drawnH;
      pageRowIdx += 1;
    }

    // Close final table bottom border cleanly
    activePage.ctx.beginPath();
    activePage.ctx.moveTo(A4_PADDING_X_PX, activePage.y);
    activePage.ctx.lineTo(A4_WIDTH_PX - A4_PADDING_X_PX, activePage.y);
    activePage.ctx.strokeStyle = '#737783';
    activePage.ctx.lineWidth = 1;
    activePage.ctx.stroke();
    activePage.y += 18;
  }

  // Draw summary ONCE on final page (push cleanly to next page if insufficient room)
  const summaryH = measureSummaryHeight(activePage.ctx);
  if (activePage.y + summaryH > SAFE_BOTTOM_Y) {
    activePage = startNewPage(false);
    canvases.push(activePage.canvas);
  }
  if (u.sections.totals.visible) {
    drawSummarySection(activePage.ctx, activePage.y);
    const afterY = activePage.y + summaryH + 6;
    if (vm.customBlocksByZone.after_summary.length > 0) {
      if (afterY + 90 > SAFE_BOTTOM_Y) {
        activePage = startNewPage(false);
        canvases.push(activePage.canvas);
        drawCustomZone(activePage.ctx, 'after_summary', activePage.y, 0, CONTENT_W, { isFirstPage: false, isLastPage: true });
      } else {
        drawCustomZone(activePage.ctx, 'after_summary', afterY, 0, CONTENT_W, { isFirstPage: false, isLastPage: true });
      }
    }
  }

  // Stamp consistent footers + optional sample watermark across all canvases
  const totalPages = canvases.length;
  canvases.forEach((canvas, idx) => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (u.sections.footer.visible) {
      drawFooter(ctx, idx + 1, totalPages);
    }
    if (vm.watermarkText) {
      ctx.save();
      ctx.translate(A4_WIDTH_PX / 2, A4_HEIGHT_PX / 2);
      ctx.rotate(-0.42);
      ctx.globalAlpha = 0.14;
      ctx.font = `700 34px ${FONT_HEAD}`;
      ctx.fillStyle = vm.accentColor;
      ctx.strokeStyle = vm.accentColor;
      ctx.lineWidth = 3;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const tw = ctx.measureText(vm.watermarkText).width + 44;
      drawRoundedRect(ctx, -tw / 2, -28, tw, 56, 10, undefined, vm.accentColor, 3);
      ctx.fillText(vm.watermarkText, 0, 2);
      ctx.restore();
    }
  });

  // Dispose unused probe reference
  probe.canvas.width = 0;
  probe.canvas.height = 0;

  return canvases;
}

/**
 * Generates an authentic offline A4 PDF binary + SHA-256 fingerprint for an invoice.
 * Uses high-DPI Canvas 2D with native browser HarfBuzz Arabic shaping in Browser/Tauri,
 * and falls back cleanly to structured multi-page jsPDF in headless Node test environments.
 */
export async function generateInvoicePdf(
  rawInvoice: NormalizedInvoice,
  company: CompanySettings,
  design: InvoiceDesign,
  type: InvoiceType,
  isRTL: boolean,
  options?: GenerateInvoicePdfOptions,
): Promise<GeneratedInvoicePdf> {
  const invoice = ensureUnifiedInvoice(rawInvoice, type);
  const vm = buildInvoiceViewModel(invoice, company, design, type, isRTL, { watermarkText: options?.watermarkText });
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  doc.setProperties({
    title: vm.invoiceNumber,
    subject: `${vm.titleBadge} — ${vm.invoiceNumber}`,
    creator: 'Fatora ERP',
    keywords: `fatora-erp,${type},${invoice.mode},${isRTL ? 'ar' : 'en'}${options?.watermarkText ? ',sample' : ''}`,
  });

  const canvases = await renderCanvasA4Pages(vm);
  let pageCount = 1;
  let renderer: GeneratedInvoicePdf['renderer'] = 'vector-fallback';

  if (canvases && canvases.length > 0) {
    renderer = 'canvas-a4';
    pageCount = canvases.length;
    canvases.forEach((canvas, index) => {
      if (index > 0) doc.addPage('a4', 'portrait');
      const dataUrl = canvas.toDataURL('image/png');
      doc.addImage(dataUrl, 'PNG', 0, 0, 210, 297, undefined, 'FAST');
      // Release canvas backing memory immediately
      canvas.width = 0;
      canvas.height = 0;
    });
  } else {
    // Headless Node/Vitest deterministic fallback matching vm.pagination.pages
    pageCount = vm.pagination.totalPages;
    vm.pagination.pages.forEach((page, index) => {
      if (index > 0) doc.addPage('a4', 'portrait');
      doc.setFontSize(14);
      doc.text(`${vm.invoiceNumber} (${type.toUpperCase()})`, 14, 18);
      if (vm.watermarkText) {
        doc.setFontSize(11);
        doc.text(`[${vm.watermarkText}]`, 14, 24);
      }
      doc.setFontSize(10);
      doc.text(`Mode: ${invoice.mode} | Page ${page.pageNumber}/${page.totalPages}`, 14, 30);
      let y = 40;
      page.rows.forEach(row => {
        doc.text(`${row.index}. ${row.item.code} x${row.item.quantity} = ${formatAmountNumber(row.item.total)}`, 14, y);
        y += 6;
      });
      if (page.showSummary) {
        y += 4;
        doc.text(`Net Total: ${formatAmountNumber(invoice.totals.total)} | Remaining: ${formatAmountNumber(invoice.payments.invoiceRemaining)} | Balance Due: ${formatAmountNumber(invoice.payments.totalBalanceDue)}`, 14, Math.min(278, y));
      }
      doc.text(`Fatora ERP — ${vm.invoiceNumber} (${page.pageNumber}/${page.totalPages})`, 14, 288);
    });
  }

  const arrayBuffer = doc.output('arraybuffer');
  const bytes = new Uint8Array(arrayBuffer);
  const hash = sha256(bytes);
  const suffix = options?.fileNameSuffix ?? (invoice.mode === 'statement' ? '_statement' : '');
  const fileName = `${sanitizeFileName(invoice.invoiceNumber)}${suffix}.pdf`;
  const blob = new Blob([bytes], { type: 'application/pdf' });

  return {
    blob,
    bytes,
    fileName,
    pageCount,
    sha256: hash,
    renderer,
  };
}

/** Generates and saves the local A4 PDF using browser download or Tauri native save dialog. */
export async function downloadInvoicePdf(
  invoice: NormalizedInvoice,
  company: CompanySettings,
  design: InvoiceDesign,
  type: InvoiceType,
  isRTL: boolean,
  options?: GenerateInvoicePdfOptions,
): Promise<{ saved: boolean; pdf?: GeneratedInvoicePdf }> {
  const pdf = await generateInvoicePdf(invoice, company, design, type, isRTL, options);
  const saved = await saveFile(pdf.blob, pdf.fileName);
  return { saved, pdf };
}
