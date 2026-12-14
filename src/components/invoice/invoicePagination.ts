// ============================================================
// Fatora ERP - محرك ترقيم وتوزيع صفحات A4 الموحّد
// ------------------------------------------------------------
// يُستخدم بنفس الخوارزمية الحتمية في:
//  1) معاينة الشاشة (InvoiceUniversalDocument)
//  2) طباعة HTML (invoicePrint)
//  3) توليد ملف PDF المحلي (invoicePdf)
// يضمن عدم قص أي سطر، وتكرار رأس الجدول في كل صفحة، وظهور
// الملخص المالي مرة واحدة في النهاية، وعدم توليد صفحات فارغة.
// ============================================================

import { ensureUnifiedInvoice, type NormalizedInvoice, type NormalizedInvoiceItem, type UnifiedNormalizedInvoice } from './invoiceModel';

export const A4_WIDTH_PX = 794;
export const A4_HEIGHT_PX = 1123;
export const A4_PADDING_X_PX = 28;
export const A4_PADDING_Y_PX = 28;
export const A4_CONTENT_WIDTH_PX = A4_WIDTH_PX - A4_PADDING_X_PX * 2; // 738px
/** Conservative usable height inside 10mm A4 print margins so printers never spill blank pages. */
export const A4_SAFE_BODY_HEIGHT_PX = 1020;

export interface PaginatedInvoiceRow {
  index: number; // 1-based global row number
  item: NormalizedInvoiceItem;
  estimatedHeight: number;
  subline: string;
}

export interface InvoicePagePlan {
  pageNumber: number;
  totalPages: number;
  isFirstPage: boolean;
  isLastPage: boolean;
  rows: PaginatedInvoiceRow[];
  showSummary: boolean;
  estimatedUsedHeight: number;
}

export interface InvoicePaginationResult {
  pages: InvoicePagePlan[];
  totalPages: number;
  totalItems: number;
  summaryEstimatedHeight: number;
}

export interface PaginationLayoutHints {
  showUnitInSubline?: boolean;
  descriptionWidthRatio?: number;
  extraFirstPageHeightPx?: number;
  extraSummaryHeightPx?: number;
}

export function buildItemSubline(item: NormalizedInvoiceItem, isRTL: boolean, showUnit = true): string {
  const parts: string[] = [];
  if (showUnit && item.unit) {
    parts.push(isRTL ? `الوحدة: ${item.unit}` : `Unit: ${item.unit}`);
  }
  if (item.unitDetail) {
    parts.push(item.unitDetail);
  }
  if (item.batchNumber) {
    parts.push(isRTL ? `تشغيلة: ${item.batchNumber}` : `Batch: ${item.batchNumber}`);
  }
  if (item.expiryDate) {
    parts.push(isRTL ? `صلاحية: ${item.expiryDate}` : `Exp: ${item.expiryDate}`);
  }
  return parts.join(' | ');
}

/** Calibrated line-wrap height estimate matching real A4 table rendering. */
export function estimateItemRowHeight(
  item: NormalizedInvoiceItem,
  isRTL: boolean,
  hints?: PaginationLayoutHints,
): { height: number; subline: string } {
  const name = (isRTL ? (item.itemNameAr || item.itemName) : item.itemName) || item.itemId || '';
  const subline = buildItemSubline(item, isRTL, hints?.showUnitInSubline !== false);
  const widthFactor = hints?.descriptionWidthRatio ? Math.max(0.55, Math.min(1.6, hints.descriptionWidthRatio / 0.34)) : 1;
  const charsPerLine = Math.max(18, Math.round((isRTL ? 38 : 42) * widthFactor));
  const nameLines = Math.max(1, Math.ceil(name.length / charsPerLine));
  const subLines = subline ? Math.max(1, Math.ceil(subline.length / (charsPerLine + 8))) : 0;
  const codeLines = item.code && item.code.length > 14 ? Math.ceil(item.code.length / 13) : 1;
  const effectiveMainLines = Math.max(nameLines, codeLines);
  const height = 16 + effectiveMainLines * 19 + (subLines > 0 ? subLines * 16 + 2 : 0);
  return { height: Math.max(38, height), subline };
}

/** Estimates total height of the financial summary + notes + statement adjustments section. */
export function estimateSummaryBlockHeight(rawInvoice: NormalizedInvoice): number {
  const invoice: UnifiedNormalizedInvoice = ensureUnifiedInvoice(rawInvoice);
  let rightRows = 3; // subtotal, net invoice, paid at issue
  if (invoice.totals.totalDiscount > 0) rightRows += 1;
  if (invoice.totals.taxAmount > 0 || invoice.totals.taxRate > 0) rightRows += 1;
  rightRows += invoice.totals.extraCharges.length;
  if (invoice.totals.shippingCost > 0) rightRows += 1;
  if (invoice.payments.advanceApplied > 0) rightRows += 1;
  if (invoice.mode === 'statement' && (invoice.payments.subsequentDirectCollections > 0 || invoice.payments.voucherAllocated > 0)) {
    rightRows += 1;
  }
  if (invoice.mode === 'statement' && invoice.payments.adjustmentsCredit > 0) {
    rightRows += 1;
  }
  // Invoice remaining + previous balance (for non-walk-in)
  rightRows += invoice.party.kind !== 'walk_in' ? 2 : 1;
  const rightHeight = 32 + rightRows * 23 + 64; // top/middle paddings + royal blue bottom bar

  let leftHeight = 0;
  if (invoice.payments.tendersAtIssue.length > 0 || invoice.payments.changeAmount > 0) {
    leftHeight += 36 + invoice.payments.tendersAtIssue.length * 20 + (invoice.payments.changeAmount > 0 ? 36 : 0);
  }
  if (invoice.mode === 'statement' && invoice.payments.subsequentPayments.length > 0) {
    leftHeight += 38 + invoice.payments.subsequentPayments.length * 20;
  }
  if (invoice.mode === 'statement' && invoice.adjustmentLines && invoice.adjustmentLines.length > 0) {
    leftHeight += 38 + invoice.adjustmentLines.length * 28;
  }
  if (invoice.notes && invoice.notes.trim()) {
    const noteLines = Math.max(1, Math.ceil(invoice.notes.trim().length / 36));
    leftHeight += 34 + noteLines * 17;
  }

  return Math.max(rightHeight, leftHeight) + 12;
}

function estimateFirstPageChromeHeight(invoice: NormalizedInvoice): number {
  let height = 98; // Header (logo + store details + badge/invoice#/QR)
  // Banners (statement / reversed / draft / legacy note)
  if (invoice.mode === 'statement') height += 44;
  if (invoice.lifecycleStatus === 'reversed') height += 48;
  else if (invoice.lifecycleStatus === 'draft' || invoice.lifecycleStatus === 'approved') height += 40;
  if (invoice.type === 'exchange' && invoice.exchangeDetails) {
    // Returned items compact section on Page 1
    const retCount = Math.max(1, invoice.exchangeDetails.returnedItems.length);
    height += 58 + retCount * 36;
  }
  height += 120; // Party (7 cols) + Issue Details (5 cols)
  height += 20;  // Section spacing
  return height;
}

const CONTINUATION_HEADER_HEIGHT_PX = 52;
const TABLE_HEADER_HEIGHT_PX = 40;
const FOOTER_HEIGHT_PX = 48;
const SECTION_GAP_PX = 18;

/**
 * Splits invoice items cleanly across A4 pages so:
 * - No item row is ever split across a page break.
 * - The table header repeats on every page containing items.
 * - The financial summary appears once on the final page (moving cleanly to a
 *   continuation page if it does not fit beneath the last item).
 * - Never creates an empty trailing page.
 */
export function paginateInvoiceDocument(
  rawInvoice: NormalizedInvoice,
  isRTL: boolean,
  hints?: PaginationLayoutHints,
): InvoicePaginationResult {
  const invoice = ensureUnifiedInvoice(rawInvoice);
  const preparedRows: PaginatedInvoiceRow[] = invoice.items.map((item, idx) => {
    const est = estimateItemRowHeight(item, isRTL, hints);
    return {
      index: idx + 1,
      item,
      estimatedHeight: est.height,
      subline: est.subline,
    };
  });

  const firstPageChrome = estimateFirstPageChromeHeight(invoice) + (hints?.extraFirstPageHeightPx || 0);
  const summaryHeight = estimateSummaryBlockHeight(invoice) + (hints?.extraSummaryHeightPx || 0);
  const firstPageBudget = A4_SAFE_BODY_HEIGHT_PX - FOOTER_HEIGHT_PX;
  const contPageBudget = A4_SAFE_BODY_HEIGHT_PX - FOOTER_HEIGHT_PX;

  const rawPages: Array<{
    isFirstPage: boolean;
    rows: PaginatedInvoiceRow[];
    usedHeight: number;
    showSummary: boolean;
  }> = [];

  if (preparedRows.length === 0) {
    rawPages.push({
      isFirstPage: true,
      rows: [],
      usedHeight: firstPageChrome + TABLE_HEADER_HEIGHT_PX + 44 + SECTION_GAP_PX + summaryHeight,
      showSummary: true,
    });
  } else {
    let cursor = 0;
    let isFirst = true;

    while (cursor < preparedRows.length) {
      const chromeHeight = isFirst ? firstPageChrome : CONTINUATION_HEADER_HEIGHT_PX;
      const budget = isFirst ? firstPageBudget : contPageBudget;
      let used = chromeHeight + TABLE_HEADER_HEIGHT_PX;
      const pageRows: PaginatedInvoiceRow[] = [];

      while (cursor < preparedRows.length) {
        const nextRow = preparedRows[cursor];
        // Always admit at least 1 row per page so an extra-tall description never causes an infinite loop
        if (pageRows.length > 0 && used + nextRow.estimatedHeight > budget) {
          break;
        }
        pageRows.push(nextRow);
        used += nextRow.estimatedHeight;
        cursor += 1;
      }

      rawPages.push({
        isFirstPage: isFirst,
        rows: pageRows,
        usedHeight: used,
        showSummary: false,
      });
      isFirst = false;
    }

    // Place summary on the last items page if it fits; otherwise cleanly add a final summary page
    const lastPage = rawPages[rawPages.length - 1];
    const lastBudget = lastPage.isFirstPage ? firstPageBudget : contPageBudget;
    if (lastPage.usedHeight + SECTION_GAP_PX + summaryHeight <= lastBudget) {
      lastPage.showSummary = true;
      lastPage.usedHeight += SECTION_GAP_PX + summaryHeight;
    } else {
      rawPages.push({
        isFirstPage: false,
        rows: [],
        usedHeight: CONTINUATION_HEADER_HEIGHT_PX + SECTION_GAP_PX + summaryHeight,
        showSummary: true,
      });
    }
  }

  const totalPages = rawPages.length;
  const pages: InvoicePagePlan[] = rawPages.map((p, idx) => ({
    pageNumber: idx + 1,
    totalPages,
    isFirstPage: p.isFirstPage,
    isLastPage: idx === totalPages - 1,
    rows: p.rows,
    showSummary: p.showSummary,
    estimatedUsedHeight: p.usedHeight,
  }));

  return {
    pages,
    totalPages,
    totalItems: preparedRows.length,
    summaryEstimatedHeight: summaryHeight,
  };
}
