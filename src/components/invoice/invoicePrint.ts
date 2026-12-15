import { displayLocale } from '@/lib/displayLocale';
import fatoraLogoUrl from '@/assets/logo.png';
import type { CompanySettings, InvoiceDesign, InvoiceSectionId, InvoiceType, UniversalBlockZone } from '@/types';
import { printDocument, type PrintDocumentOptions } from '@/services/printDocument';
import {
  formatMoney,
  isSafeInvoiceImageData,
  resolveInvoiceRenderer,
  type NormalizedInvoice,
} from './invoiceModel';
import { A4_WIDTH_PX } from './invoicePagination';
import { matchesDisplayRule } from './invoiceDesignSchema';
import {
  buildInvoiceViewModel,
  resolveItemColumnCell,
  type InvoiceBannerVM,
  type ResolvedCustomBlockVM,
  type SummaryRowVM,
} from './invoiceViewLines';
import { getInvoiceItemsPerPage, isInvoiceSummaryCell, resolveInvoiceSpreadsheetTemplate } from './invoiceSpreadsheetTemplate';

const escapeHtml = (value: string | number) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const safeFontFamily = (value?: string) =>
  (value || 'Arial, Tahoma, sans-serif').replace(/[^a-zA-Z0-9 ,_-]/g, '').slice(0, 100) || 'Arial, Tahoma, sans-serif';

const EN_WORKBOOK_LABELS: Record<string, string> = {
  'رقم هاتف الشركة': 'Company Phone',
  'الرقم الضريبي': 'Tax ID',
  'التاريخ والوقت': 'Date & Time',
  'رقم الفاتورة': 'Invoice #',
  'رقم الفاتورة:': 'Invoice #:',
  'البائع:': 'Salesperson:',
  'الإدارة:': 'Management:',
  'اسم العميل': 'Customer Name',
  'العميل:': 'Customer:',
  'كود المنتج': 'Code',
  'اسم المنتج': 'Product Name',
  'الكمية': 'Qty',
  'السعر': 'Price',
  'الإجمالي': 'Total',
  'الإجمالي Total': 'Total',
  'ضريبة القيمة المضافة VAT': 'VAT',
  'حساب سابق': 'Previous Balance',
  'تحت الحساب': 'Paid / Deposit',
  'الصافي Net': 'Net Balance',
  'اسم يحدده المالك': 'Owner / Custom',
};

const STOREFRONT_SVG = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9l1-4h16l1 4"/><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/><path d="M5 12v8h14v-8"/><path d="M9 20v-5h6v5"/></svg>`;

function svgSolidFillBg(color: string): string {
  // Foreground SVG rect survives browsers' printBackground=false setting so white
  // text on royal-blue / emerald bars never disappears on B&W or background-off printouts.
  return `<svg class="solid-fill-bg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="100" fill="${escapeHtml(color)}"/></svg>`;
}

function bannerStyle(kind: InvoiceBannerVM['kind']): string {
  if (kind === 'reversed') return 'background:#FFDAD6;border-color:#BA1A1A;color:#93000A';
  if (kind === 'draft') return 'background:#FEF3C7;border-color:#D97706;color:#92400E';
  if (kind === 'statement') return 'background:#E8F0FE;border-color:#00377D;color:#00377D';
  return 'background:#F3F3FB;border-color:#737783;color:#191B21';
}

function toneHex(tone?: SummaryRowVM['tone']): string {
  if (tone === 'success') return '#006C47';
  if (tone === 'primary') return '#00377D';
  if (tone === 'danger') return '#BA1A1A';
  if (tone === 'muted') return '#434752';
  return '#191B21';
}

function resolveAbsoluteAssetUrl(url: string): string {
  if (!url || url.startsWith('data:') || url.startsWith('blob:') || /^https?:\/\//i.test(url)) return url;
  if (typeof location !== 'undefined' && location.origin && location.origin !== 'null') {
    return `${location.origin}${url.startsWith('/') ? url : `/${url}`}`;
  }
  return url;
}

export interface BuildInvoicePrintOptions {
  watermarkText?: string;
}

function alignToCss(align?: 'start' | 'center' | 'end', isRTL = false): string {
  if (align === 'center') return 'center';
  if (align === 'end') return isRTL ? 'left' : 'right';
  return isRTL ? 'right' : 'left';
}

function renderCustomBlocksHtml(
  blocks: ResolvedCustomBlockVM[],
  type: InvoiceType,
  isRTL: boolean,
  pageInfo: { isFirstPage: boolean; isLastPage: boolean },
  zone: UniversalBlockZone,
  defaultText: string,
  defaultMuted: string,
  defaultBorder: string,
  bodyFont: string,
): string {
  const list = blocks.filter(blk => matchesDisplayRule(blk.rules, type, isRTL, pageInfo));
  if (list.length === 0) return '';
  return `<div class="custom-zone">${list.map(blk => {
    const st = blk.style || {};
    const bw = st.borderWidth ?? (blk.kind === 'notice' ? 1 : 0);
    const bs = st.borderStyle || (bw > 0 ? 'solid' : 'none');
    const spanClass = blk.width === 'half' && zone !== 'side_column' ? 'cb-half' : 'cb-full';
    const css = [
      `text-align:${alignToCss(st.align, isRTL)}`,
      `font-family:${safeFontFamily(st.fontFamily || bodyFont)}`,
      `font-size:${st.fontSize || 12}px`,
      `font-weight:${st.fontWeight || 400}`,
      `color:${escapeHtml(st.color || defaultText)}`,
      st.backgroundColor || blk.kind === 'notice' ? `background:${escapeHtml(st.backgroundColor || '#F3F3FB')}` : '',
      bs !== 'none' && bw > 0 ? `border:${bw}px ${bs} ${escapeHtml(st.borderColor || defaultBorder)};border-radius:6px` : '',
      `padding:${st.paddingPx !== undefined ? `${st.paddingPx}px` : (blk.kind === 'notice' ? '8px 10px' : '2px 0')}`,
      st.marginTopPx ? `margin-top:${st.marginTopPx}px` : '',
    ].filter(Boolean).join(';');

    let inner = '';
    if (blk.kind === 'divider') {
      inner = `<hr style="border:0;border-top:${Math.max(1, st.borderWidth || 1)}px ${st.borderStyle && st.borderStyle !== 'none' ? st.borderStyle : 'solid'} ${escapeHtml(st.borderColor || defaultBorder)};margin:2px 0"/>`;
    } else if (blk.kind === 'text') {
      inner = `<div style="white-space:pre-wrap;word-break:break-word">${escapeHtml(blk.text || blk.label)}</div>`;
    } else if (blk.kind === 'notice') {
      inner = `${blk.label ? `<div style="font-weight:600;margin-bottom:2px">${escapeHtml(blk.label)}</div>` : ''}<div style="white-space:pre-wrap;word-break:break-word;font-size:11.5px">${escapeHtml(blk.text)}</div>`;
    } else if (blk.kind === 'field') {
      inner = `<div style="display:flex;justify-content:space-between;gap:8px;font-size:12px"><span style="color:${escapeHtml(defaultMuted)}">${escapeHtml(blk.label)}:</span><strong style="word-break:break-word">${escapeHtml(blk.text || '—')}</strong></div>`;
    } else if (blk.kind === 'image' && blk.imageData && isSafeInvoiceImageData(blk.imageData)) {
      const jc = st.align === 'center' ? 'center' : st.align === 'end' ? 'flex-end' : 'flex-start';
      inner = `<div style="display:flex;flex-direction:column;align-items:${jc};gap:3px"><img src="${escapeHtml(blk.imageData)}" alt="${escapeHtml(blk.imageAlt || blk.label)}" style="width:${blk.imageWidthPx}px;height:${blk.imageHeightPx}px;object-fit:contain;display:block"/>${blk.label ? `<span style="font-size:10.5px;color:${escapeHtml(defaultMuted)}">${escapeHtml(blk.label)}</span>` : ''}</div>`;
    } else if (blk.kind === 'static_qr' && blk.qrImageData && isSafeInvoiceImageData(blk.qrImageData)) {
      const jc = st.align === 'center' ? 'center' : st.align === 'end' ? 'flex-end' : 'flex-start';
      inner = `<div style="display:flex;align-items:center;justify-content:${jc};gap:8px"><img src="${escapeHtml(blk.qrImageData)}" alt="${escapeHtml(blk.label)}" style="width:${blk.imageWidthPx}px;height:${blk.imageHeightPx}px;object-fit:contain;border:1px solid #737783;border-radius:4px;padding:3px;background:#fff;image-rendering:pixelated"/>${blk.label ? `<div style="font-size:11px"><div style="font-weight:600">${escapeHtml(blk.label)}</div>${blk.qrValue ? `<div style="font-size:10px;color:${escapeHtml(defaultMuted)}"><bdi dir="ltr">${escapeHtml(blk.qrValue)}</bdi></div>` : ''}</div>` : ''}</div>`;
    }
    return `<div class="${spanClass}" style="${css}">${inner}</div>`;
  }).join('')}</div>`;
}

/** Builds the Fatora ERP Universal A4 printable HTML matching on-screen preview and PDF 1:1. */
export function buildUniversalInvoicePrintHtml(
  invoice: NormalizedInvoice,
  company: CompanySettings,
  design: InvoiceDesign,
  type: InvoiceType,
  isRTL: boolean,
  options?: BuildInvoicePrintOptions,
): string {
  const vm = buildInvoiceViewModel(invoice, company, design, type, isRTL, { watermarkText: options?.watermarkText });
  const u = vm.universal;
  const dividerSide = isRTL ? 'border-left' : 'border-right';
  const finalBarColor = vm.finalBar.isCreditInPartyFavor ? '#006C47' : vm.accentColor;

  const pagesHtml = vm.pagination.pages.map(page => {
    const pageInfo = { isFirstPage: page.isFirstPage, isLastPage: page.isLastPage };
    const blocksHtml = (zone: UniversalBlockZone) =>
      renderCustomBlocksHtml(
        vm.customBlocksByZone[zone],
        type,
        isRTL,
        pageInfo,
        zone,
        u.colors.textColor,
        u.colors.mutedColor,
        u.colors.borderColor,
        u.typography.bodyFont,
      );

    const headerSectionHtml = !u.sections.header.visible
      ? ''
      : `${page.isFirstPage
          ? `<header class="inv-header">
              <div class="store-block">
                ${vm.fieldVisible.storeLogo
                  ? `<div class="store-logo" style="width:${u.page.logoSizePx}px;height:${u.page.logoSizePx}px;color:${escapeHtml(vm.accentColor)}">
                      ${vm.company.logo
                        ? `<img src="${escapeHtml(vm.company.logo)}" alt="${escapeHtml(vm.company.name)}" class="store-logo-img"/>`
                        : STOREFRONT_SVG}
                    </div>`
                  : ''}
                <div class="store-meta">
                  ${vm.fieldVisible.storeName ? `<h1 class="store-name">${escapeHtml(vm.company.name)}</h1>` : ''}
                  ${vm.company.addressPhoneLine ? `<p class="store-line">${escapeHtml(vm.company.addressPhoneLine)}</p>` : ''}
                  ${(vm.company.crValue || vm.company.taxValue)
                    ? `<div class="store-reg">
                        ${vm.company.crValue ? `<span>${escapeHtml(vm.company.crLabel || '')} <strong class="mono"><bdi dir="ltr">${escapeHtml(vm.company.crValue)}</bdi></strong></span>` : ''}
                        ${vm.company.taxValue ? `<span>${escapeHtml(vm.company.taxLabel || '')} <strong class="mono"><bdi dir="ltr">${escapeHtml(vm.company.taxValue)}</bdi></strong></span>` : ''}
                      </div>`
                    : ''}
                </div>
              </div>
              <div class="doc-block">
                <div class="doc-meta">
                  ${vm.fieldVisible.docBadge ? `<span class="doc-badge" style="border-color:${escapeHtml(vm.accentColor)};background:${escapeHtml(vm.accentColor)}">${svgSolidFillBg(vm.accentColor)}<span class="fg-text">${escapeHtml(vm.titleBadge)}</span></span>` : ''}
                  ${vm.fieldVisible.docNumber ? `<span class="doc-number mono"><bdi dir="ltr">${escapeHtml(vm.invoiceNumber)}</bdi></span>` : ''}
                  ${vm.fieldVisible.paymentSummary ? `<span class="doc-pay-summary">${escapeHtml(vm.paymentSummaryLine)}</span>` : ''}
                </div>
                ${vm.qrImageData
                  ? `<div><div class="qr-box" style="width:${u.page.qrSizePx}px;height:${u.page.qrSizePx}px"><img src="${escapeHtml(vm.qrImageData)}" alt="QR" class="qr-img"/></div><small style="display:block;font-size:9px;max-width:110px">${escapeHtml(vm.qrPendingNotice || '')}</small></div>`
                  : ''}
              </div>
            </header>`
          : `<header class="inv-cont-header">
              <div class="cont-left">
                <strong class="cont-company">${escapeHtml(vm.company.name)}</strong>
                <span class="cont-party">— ${escapeHtml(vm.partyBox.name)}</span>
              </div>
              <div class="cont-right">
                ${vm.fieldVisible.docBadge ? `<span class="cont-badge" style="border-color:${escapeHtml(vm.accentColor)};background:${escapeHtml(vm.accentColor)}">${svgSolidFillBg(vm.accentColor)}<span class="fg-text">${escapeHtml(vm.titleBadge)}</span></span>` : ''}
                ${vm.fieldVisible.docNumber ? `<span class="mono cont-num"><bdi dir="ltr">${escapeHtml(vm.invoiceNumber)}</bdi></span>` : ''}
              </div>
            </header>`}${blocksHtml('header')}${page.isFirstPage && vm.banners.length > 0
          ? `<div class="banners">${vm.banners.map(b =>
              `<div class="banner" style="${bannerStyle(b.kind)}"><div class="banner-title">${escapeHtml(b.title)}</div>${b.detail ? `<div class="banner-detail">${escapeHtml(b.detail)}</div>` : ''}</div>`,
            ).join('')}</div>`
          : ''}`;

    const showDetails = u.sections.details.visible && matchesDisplayRule({ pageVisibility: u.sections.details.pageVisibility || 'first' }, type, isRTL, pageInfo);
    const detailsSectionHtml = !showDetails
      ? ''
      : `${(vm.fieldVisible.partyBox || vm.fieldVisible.issueBox)
          ? `<section class="meta-grid" style="grid-template-columns:${vm.fieldVisible.partyBox && vm.fieldVisible.issueBox ? '7fr 5fr' : '1fr'}">
              ${vm.fieldVisible.partyBox
                ? `<div class="party-box" style="background:${escapeHtml(u.colors.partyBoxBg)};border-color:${escapeHtml(u.colors.borderColor)}">
                    <div class="box-head">
                      <span class="box-label">${escapeHtml(vm.partyBox.heading)}</span>
                      ${vm.partyBox.code ? `<span class="mono box-code"><bdi dir="ltr">${escapeHtml(vm.partyBox.code)}</bdi></span>` : ''}
                    </div>
                    <p class="party-name">${escapeHtml(vm.partyBox.name)}</p>
                    ${vm.partyBox.addressPhoneLine ? `<p class="party-sub">${escapeHtml(vm.partyBox.addressPhoneLine)}</p>` : ''}
                    ${vm.partyBox.taxLineValue ? `<p class="party-tax">${escapeHtml(vm.partyBox.taxLineLabel || '')} <span class="mono"><bdi dir="ltr">${escapeHtml(vm.partyBox.taxLineValue)}</bdi></span></p>` : ''}
                  </div>`
                : ''}
              ${vm.fieldVisible.issueBox
                ? `<div class="issue-box" style="border-color:${escapeHtml(u.colors.borderColor)}">
                    <div class="box-head">
                      <span class="box-label">${escapeHtml(vm.issueBox.heading)}</span>
                      ${vm.issueBox.branchLabel ? `<span class="box-branch">${escapeHtml(vm.issueBox.branchLabel)}</span>` : ''}
                    </div>
                    <div class="issue-rows">
                      ${vm.issueBox.rows.map(r =>
                        `<div class="issue-row"><span class="issue-k">${escapeHtml(r.label)}</span><span class="issue-v ${r.mono ? 'mono' : ''}">${r.mono ? `<bdi dir="ltr">${escapeHtml(r.value)}</bdi>` : escapeHtml(r.value)}</span></div>`,
                      ).join('')}
                    </div>
                  </div>`
                : ''}
            </section>`
          : ''}${blocksHtml('details')}`;

    const exchangeReturnedHtml = page.isFirstPage && vm.exchangeReturnedSection
      ? `<section class="table-section">
          <div class="subtable-head">
            <span>${escapeHtml(vm.exchangeReturnedSection.heading)}</span>
            ${vm.exchangeReturnedSection.warehouseLabel ? `<span class="muted">${escapeHtml(vm.exchangeReturnedSection.warehouseLabel)}</span>` : ''}
          </div>
          <div class="table-wrap">
            <table class="items-table">
              <thead><tr>
                <th class="col-idx">#</th>
                <th class="col-code">${escapeHtml(vm.tableHeaders.code)}</th>
                <th class="col-desc">${escapeHtml(vm.tableHeaders.description)}</th>
                <th class="col-qty">${escapeHtml(vm.tableHeaders.qty)}</th>
                <th class="col-num">${escapeHtml(vm.tableHeaders.unitPrice)}</th>
                <th class="col-total">${escapeHtml(vm.tableHeaders.total)}</th>
              </tr></thead>
              <tbody>
                ${vm.exchangeReturnedSection.rows.map(r => `<tr>
                  <td class="col-idx">${r.index}</td>
                  <td class="col-code mono"><bdi dir="ltr">${escapeHtml(r.code)}</bdi></td>
                  <td class="col-desc">${escapeHtml(r.name)}</td>
                  <td class="col-qty"><bdi dir="ltr">${escapeHtml(r.qty)}</bdi></td>
                  <td class="col-num"><bdi dir="ltr">${escapeHtml(r.unitPrice)}</bdi></td>
                  <td class="col-total"><bdi dir="ltr">${escapeHtml(r.total)}</bdi></td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </section>`
      : '';

    const itemsSectionHtml = !u.sections.items.visible
      ? ''
      : `${blocksHtml('before_items')}${exchangeReturnedHtml}${(page.rows.length > 0 || (page.isFirstPage && invoice.items.length === 0))
          ? `<section class="table-section">
              ${page.isFirstPage && vm.replacementTableHeading ? `<div class="subtable-head"><span>${escapeHtml(vm.replacementTableHeading)}</span></div>` : ''}
              <div class="table-wrap" style="border-color:${escapeHtml(u.table.borderColor)}">
                <table class="items-table" style="table-layout:fixed;font-size:${u.typography.tableFontSize}px">
                  <colgroup>${vm.activeColumns.map(c => `<col style="width:${c.normalizedWidthPct}%"/>`).join('')}</colgroup>
                  ${(page.isFirstPage || u.table.repeatHeaderOnPages)
                    ? `<thead style="background:${escapeHtml(u.table.headerBg)};border-bottom:2px solid ${escapeHtml(u.table.borderColor)}"><tr>${vm.activeColumns.map(col =>
                        `<th style="text-align:${alignToCss(col.align, isRTL)};color:${escapeHtml(u.table.headerText)}">${escapeHtml(col.label)}</th>`,
                      ).join('')}</tr></thead>`
                    : ''}
                  <tbody>
                    ${page.rows.length === 0
                      ? `<tr><td colspan="${vm.activeColumns.length}" class="empty-row">${isRTL ? 'لا توجد بنود في هذا المستند' : 'No line items in this document'}</td></tr>`
                      : page.rows.map((row, rIdx) => `<tr${u.table.stripedRows && rIdx % 2 === 1 ? ' style="background:#FAF9FF"' : ''}>${vm.activeColumns.map(col => {
                          const cell = resolveItemColumnCell(col, row, isRTL);
                          const isDesc = col.field === 'description';
                          const cellCss = [
                            `text-align:${alignToCss(col.align, isRTL)}`,
                            cell.muted ? `color:${escapeHtml(u.colors.mutedColor)}` : `color:${escapeHtml(u.colors.textColor)}`,
                            cell.bold ? 'font-weight:600' : '',
                            cell.mono ? `font-family:${safeFontFamily(u.typography.monoFont)};font-size:12px` : '',
                            isDesc && !u.table.wrapDescription ? 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' : '',
                          ].filter(Boolean).join(';');
                          const inner = isDesc
                            ? `<div class="item-name">${escapeHtml(cell.text)}</div>${cell.subline ? `<div class="item-sub">${escapeHtml(cell.subline)}</div>` : ''}`
                            : cell.forceLtr
                              ? `<bdi dir="ltr">${escapeHtml(cell.text)}</bdi>`
                              : escapeHtml(cell.text);
                          return `<td style="${cellCss}">${inner}</td>`;
                        }).join('')}</tr>`).join('')}
                  </tbody>
                </table>
              </div>
            </section>`
          : ''}`;

    const totalsSectionHtml = !u.sections.totals.visible || !page.showSummary
      ? ''
      : `<section class="summary-grid">
          <div class="side-col">
            ${vm.tendersCard ? `<div class="side-card">
              <div class="side-head">${escapeHtml(vm.tendersCard.heading)}</div>
              ${vm.tendersCard.rows.map(r => `<div class="side-row"><span>${escapeHtml(r.label)}</span><strong class="num"><bdi dir="ltr">${escapeHtml(r.value)}</bdi></strong></div>`).join('')}
              ${vm.tendersCard.tenderedLine ? `<div class="side-row side-sep"><span>${escapeHtml(vm.tendersCard.tenderedLine.label)}</span><strong class="num"><bdi dir="ltr">${escapeHtml(vm.tendersCard.tenderedLine.value)}</bdi></strong></div>` : ''}
              ${vm.tendersCard.changeLine ? `<div class="side-row"><span>${escapeHtml(vm.tendersCard.changeLine.label)}</span><strong class="num" style="color:#006C47"><bdi dir="ltr">${escapeHtml(vm.tendersCard.changeLine.value)}</bdi></strong></div>` : ''}
            </div>` : ''}
            ${vm.subsequentPaymentsCard ? `<div class="side-card side-tonal">
              <div class="side-head" style="color:#00377D">${escapeHtml(vm.subsequentPaymentsCard.heading)}</div>
              ${vm.subsequentPaymentsCard.rows.map(r => `<div class="side-row"><span>${escapeHtml(r.label)} <span class="muted">(${escapeHtml(r.date)})</span></span><strong class="num" style="color:#006C47"><bdi dir="ltr">${escapeHtml(r.value)}</bdi></strong></div>`).join('')}
            </div>` : ''}
            ${vm.adjustmentsCard ? `<div class="side-card side-tonal">
              <div class="side-head">${escapeHtml(vm.adjustmentsCard.heading)}</div>
              ${vm.adjustmentsCard.rows.map(r => `<div class="adj-item"><div class="side-row"><strong>${escapeHtml(r.title)}</strong><strong class="mono"><bdi dir="ltr">${escapeHtml(r.value)}</bdi></strong></div><div class="adj-detail">${escapeHtml(r.detail)}</div></div>`).join('')}
            </div>` : ''}
            ${vm.notesCard ? `<div class="side-card">
              <div class="side-head">${escapeHtml(vm.notesCard.heading)}</div>
              ${vm.notesCard.lines.map(line => `<p class="note-line">${escapeHtml(line)}</p>`).join('')}
            </div>` : ''}
            ${blocksHtml('side_column')}
          </div>
          <div class="summary-card">
            <div class="sum-top">
              ${vm.summaryTopRows.map(r => `<div class="sum-row"><span class="sum-k">${escapeHtml(r.label)}</span><span class="sum-v"><bdi dir="ltr">${escapeHtml(r.value)}</bdi></span></div>`).join('')}
              ${vm.fieldVisible.netInvoice
                ? `<div class="sum-net" style="color:${escapeHtml(vm.accentColor)}">
                    <span class="sum-net-k">${escapeHtml(vm.netInvoiceRow.label)}</span>
                    <span class="sum-net-v"><bdi dir="ltr">${escapeHtml(vm.netInvoiceRow.value)}</bdi></span>
                  </div>`
                : ''}
            </div>
            ${vm.summaryMiddleRows.length > 0
              ? `<div class="sum-mid" style="background:${escapeHtml(u.colors.summaryMidBg)}">
                  ${vm.summaryMiddleRows.map(r => `<div class="sum-row ${r.dividerBefore ? 'sum-sep' : ''}"><span class="sum-mid-k">${escapeHtml(r.label)}</span><span class="sum-mid-v" style="color:${toneHex(r.tone)};font-weight:${r.bold ? 600 : 500}"><bdi dir="ltr">${escapeHtml(r.value)}</bdi></span></div>`).join('')}
                </div>`
              : ''}
            ${vm.fieldVisible.finalBar
              ? `<div class="sum-final" style="background:${escapeHtml(finalBarColor)}">
                  ${svgSolidFillBg(finalBarColor)}
                  <div class="fg-text sum-final-inner">
                    <div class="sum-final-labels">
                      <span class="sum-final-title">${escapeHtml(vm.finalBar.title)}</span>
                      <span class="sum-final-sub">${escapeHtml(vm.finalBar.subtitle)}</span>
                    </div>
                    <span class="sum-final-val"><bdi dir="ltr">${escapeHtml(vm.finalBar.value)}</bdi></span>
                  </div>
                </div>`
              : ''}
          </div>
        </section>${blocksHtml('after_summary')}`;

    const sectionMap: Record<InvoiceSectionId, string> = {
      header: headerSectionHtml,
      details: detailsSectionHtml,
      items: itemsSectionHtml,
      totals: totalsSectionHtml,
      footer: '',
    };
    const orderedBodyHtml = vm.sectionOrder.filter(s => s !== 'footer').map(s => sectionMap[s]).join('');

    const footerHtml = !u.sections.footer.visible
      ? ''
      : `${blocksHtml('footer')}<footer class="inv-footer">
          <span class="footer-thanks">${escapeHtml(vm.footer.thankYou)}</span>
          ${vm.fieldVisible.pageNumbers && vm.pagination.totalPages > 1 ? `<span class="footer-page mono">${escapeHtml(vm.footer.pageLabel(page.pageNumber, page.totalPages))}</span>` : ''}
          <div class="footer-brand">
            <img src="${escapeHtml(resolveAbsoluteAssetUrl(fatoraLogoUrl))}" alt="Fatora ERP" class="fatora-mark"/>
            <span>${escapeHtml(vm.footer.issuedByFatora)}</span>
          </div>
        </footer>`;

    const watermarkHtml = vm.watermarkText
      ? `<div class="sample-watermark" style="color:${escapeHtml(vm.accentColor)};border-color:${escapeHtml(vm.accentColor)}">${escapeHtml(vm.watermarkText)}</div>`
      : '';

    return `<section class="invoice-page" data-page="${page.pageNumber}" style="padding:${u.page.paddingPx}px">
      ${watermarkHtml}
      <div class="page-body" style="gap:${u.page.sectionGapPx}px">${orderedBodyHtml}</div>
      ${footerHtml}
    </section>`;
  }).join('');

  return `<!doctype html><html lang="${isRTL ? 'ar' : 'en'}" dir="${vm.dir}"><head><meta charset="utf-8"><title>${escapeHtml(vm.invoiceNumber)}</title><style>
    *{box-sizing:border-box;-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}
    html,body{margin:0;padding:0;background:#fff;color:#191B21;font-family:"IBM Plex Sans Arabic",Arial,Tahoma,sans-serif;font-size:13.5px;line-height:1.45}
    .mono{font-family:"IBM Plex Mono","Courier New",monospace;font-variant-numeric:tabular-nums}
    .num{font-variant-numeric:tabular-nums;white-space:nowrap}
    .muted{color:#434752}
    .invoice-page{position:relative;overflow:hidden;width:${A4_WIDTH_PX}px;max-width:100%;margin:0 auto 20px;padding:24px;background:#fff;color:${escapeHtml(u.colors.textColor)};border:1px solid #C3C6D4;display:flex;flex-direction:column;justify-content:space-between;break-after:page;page-break-after:always}
    .invoice-page:last-child{margin-bottom:0;break-after:auto;page-break-after:auto}
    .sample-watermark{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-24deg);font-family:"Cairo","IBM Plex Sans Arabic",sans-serif;font-size:34px;font-weight:800;letter-spacing:.08em;border:4px solid;border-radius:12px;padding:8px 24px;opacity:.14;pointer-events:none;white-space:nowrap;z-index:20}
    .custom-zone{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:10px}
    .cb-full{grid-column:span 12 / span 12;min-width:0}
    .cb-half{grid-column:span 6 / span 6;min-width:0}
    .page-body{display:flex;flex-direction:column;gap:18px}
    .inv-header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding-bottom:14px;border-bottom:2px solid #191B21}
    .store-block{display:flex;align-items:flex-start;gap:12px;min-width:0;flex:1}
    .store-logo{width:56px;height:56px;border-radius:8px;border:1px solid #737783;background:#F3F3FB;display:flex;align-items:center;justify-content:center;flex-shrink:0;overflow:hidden}
    .store-logo-img{width:100%;height:100%;object-fit:contain;padding:2px}
    .store-meta{display:flex;flex-direction:column;gap:4px;min-width:0}
    .store-name{margin:0;font-family:"Cairo","IBM Plex Sans Arabic",sans-serif;font-size:18px;line-height:26px;font-weight:700;color:#191B21}
    .store-line{margin:0;font-size:12px;line-height:18px;color:#434752}
    .store-reg{display:flex;flex-wrap:wrap;gap:4px 16px;font-size:12px;color:#191B21}
    .doc-block{display:flex;align-items:flex-start;gap:10px;flex-shrink:0}
    .doc-meta{display:flex;flex-direction:column;align-items:flex-end;gap:4px}
    .doc-badge,.cont-badge,.sum-final{position:relative;overflow:hidden}
    .solid-fill-bg{position:absolute;inset:0;width:100%;height:100%;z-index:0;pointer-events:none}
    .fg-text{position:relative;z-index:1}
    .doc-badge{display:inline-flex;align-items:center;padding:4px 16px;border-radius:6px;border:1.5px solid #00377D;color:#fff;font-family:"Cairo","IBM Plex Sans Arabic",sans-serif;font-size:15px;line-height:22px;font-weight:700;white-space:nowrap}
    .doc-number{font-size:13px;font-weight:600;color:#191B21;white-space:nowrap}
    .doc-pay-summary{font-size:12px;color:#434752;white-space:nowrap}
    .qr-box{width:80px;height:80px;padding:4px;border-radius:6px;border:1px solid #737783;background:#fff;flex-shrink:0;display:flex;align-items:center;justify-content:center}
    .qr-img{width:100%;height:100%;object-fit:contain;image-rendering:pixelated}
    .inv-cont-header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-bottom:10px;border-bottom:2px solid #191B21}
    .cont-left{display:flex;align-items:center;gap:8px;min-width:0}
    .cont-company{font-family:"Cairo","IBM Plex Sans Arabic",sans-serif;font-size:15px;font-weight:700}
    .cont-party{font-size:12px;color:#434752}
    .cont-right{display:flex;align-items:center;gap:8px;flex-shrink:0}
    .cont-badge{display:inline-flex;padding:2px 10px;border-radius:4px;border:1px solid #00377D;color:#fff;font-size:12px;font-weight:700}
    .cont-num{font-size:13px;font-weight:600}
    .banners{display:flex;flex-direction:column;gap:8px}
    .banner{border:1px solid;border-radius:6px;padding:8px 12px;font-size:12px}
    .banner-title{font-weight:700}
    .banner-detail{font-size:11px;margin-top:2px}
    .meta-grid{display:grid;grid-template-columns:7fr 5fr;gap:14px}
    .party-box,.issue-box{border:1px solid #C3C6D4;border-radius:6px;padding:12px 14px;display:flex;flex-direction:column;gap:6px}
    .party-box{background:#F3F3FB}
    .issue-box{background:#fff}
    .box-head{display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid #C3C6D4;padding-bottom:6px;font-size:12px}
    .box-label{font-weight:500;color:#434752}
    .box-code,.box-branch{font-weight:600;color:#191B21}
    .party-name{margin:2px 0 0;font-size:15px;font-weight:600;color:#191B21}
    .party-sub,.party-tax{margin:0;font-size:12px;color:#434752}
    .party-tax{color:#191B21}
    .issue-rows{display:flex;flex-direction:column;gap:4px}
    .issue-row{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px}
    .issue-k{color:#434752;flex-shrink:0}
    .issue-v{color:#191B21;font-weight:500;text-align:end}
    .subtable-head{display:flex;justify-content:space-between;font-size:12px;font-weight:600;margin-bottom:6px}
    .table-wrap{border:1px solid #737783;border-radius:6px;overflow:hidden}
    .items-table{width:100%;border-collapse:collapse;text-align:${isRTL ? 'right' : 'left'}}
    .items-table thead{background:#F3F3FB;border-bottom:2px solid #737783;display:table-header-group}
    .items-table th{padding:8px 8px;font-size:12px;font-weight:600;color:#191B21;${dividerSide}:1px solid #C3C6D4;white-space:nowrap}
    .items-table th:last-child,.items-table td:last-child{${dividerSide}:0}
    .items-table tbody tr{border-bottom:1px solid #C3C6D4;break-inside:avoid;page-break-inside:avoid}
    .items-table tbody tr:last-child{border-bottom:0}
    .items-table td{padding:8px 8px;font-size:13px;color:#191B21;vertical-align:top;${dividerSide}:1px solid #C3C6D4;font-variant-numeric:tabular-nums}
    .col-idx{width:36px;text-align:center!important;color:#434752!important;font-size:12px!important}
    .col-code{width:96px;font-size:12px!important;word-break:break-all}
    .col-desc{width:auto;padding-inline:12px!important}
    .item-name{font-size:13.5px;line-height:20px;color:#191B21;word-break:break-word}
    .item-sub{font-size:11.5px;line-height:17px;color:#434752;word-break:break-word}
    .col-qty{width:54px;text-align:center!important;white-space:nowrap}
    .col-num,.col-disc{width:86px;white-space:nowrap}
    .col-disc{color:#434752!important}
    .col-total{width:96px;padding-inline:12px!important;font-weight:600!important;white-space:nowrap}
    .empty-row{text-align:center!important;padding:18px!important;color:#434752!important}
    .summary-grid{display:grid;grid-template-columns:5fr 7fr;gap:14px;align-items:start;break-inside:avoid;page-break-inside:avoid}
    .side-col{display:flex;flex-direction:column;gap:10px}
    .side-card{border:1px solid #C3C6D4;border-radius:6px;padding:10px 12px;background:#fff;display:flex;flex-direction:column;gap:5px;font-size:12px}
    .side-tonal{background:#F3F3FB}
    .side-head{font-weight:600;border-bottom:1px solid #C3C6D4;padding-bottom:4px;margin-bottom:2px}
    .side-row{display:flex;justify-content:space-between;gap:8px;align-items:center}
    .side-sep{border-top:1px solid #C3C6D4;padding-top:4px;margin-top:2px}
    .adj-item{border-bottom:1px solid #C3C6D4;padding-bottom:4px;margin-bottom:2px}
    .adj-item:last-child{border-bottom:0;padding-bottom:0;margin-bottom:0}
    .adj-detail{font-size:11px;color:#434752;margin-top:2px;word-break:break-word}
    .note-line{margin:0;font-size:12px;color:#434752;word-break:break-word}
    .summary-card{border:2px solid #191B21;border-radius:6px;overflow:hidden;background:#fff}
    .sum-top{padding:12px 14px;display:flex;flex-direction:column;gap:7px;background:#fff}
    .sum-row{display:flex;justify-content:space-between;align-items:center;gap:12px;font-size:13.5px}
    .sum-k{color:#434752}
    .sum-v,.sum-mid-v{font-variant-numeric:tabular-nums;white-space:nowrap}
    .sum-net{display:flex;justify-content:space-between;align-items:center;gap:12px;padding-top:8px;margin-top:4px;border-top:1px solid #737783;font-family:"Cairo","IBM Plex Sans Arabic",sans-serif;font-weight:700}
    .sum-net-k{font-size:15px}
    .sum-net-v{font-size:18px;font-variant-numeric:tabular-nums;white-space:nowrap}
    .sum-mid{padding:12px 14px;background:#F3F3FB;border-top:1px solid #737783;display:flex;flex-direction:column;gap:7px}
    .sum-mid-k{color:#191B21}
    .sum-sep{border-top:1px solid #C3C6D4;padding-top:7px;margin-top:2px}
    .sum-final{border-top:2px solid #191B21;color:#fff}
    .sum-final-inner{padding:12px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px}
    .sum-final-labels{display:flex;flex-direction:column;min-width:0}
    .sum-final-title{font-family:"Cairo","IBM Plex Sans Arabic",sans-serif;font-size:15px;font-weight:700}
    .sum-final-sub{font-size:11.5px;opacity:.92}
    .sum-final-val{font-family:"Cairo","IBM Plex Sans Arabic",sans-serif;font-size:21px;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap}
    .inv-footer{margin-top:16px;padding-top:10px;border-top:1px solid #C3C6D4;display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:12px;color:#434752}
    .footer-thanks{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .footer-page{color:#191B21;font-size:11.5px;font-weight:500;white-space:nowrap}
    .footer-brand{display:flex;align-items:center;gap:6px;flex-shrink:0;white-space:nowrap}
    .fatora-mark{width:20px;height:20px;object-fit:contain;border-radius:3px}
    @page{size:A4;margin:10mm}
    @media print{
      html,body{background:#fff!important}
      /* The print dialog supplies the paper margins. Drop the preview's inline padding. */
      .invoice-page{width:100%;max-width:none;margin:0;padding:0!important;border:0;min-height:270mm}
      .items-table td{padding-block:6px}
    }
  </style></head><body>${pagesHtml}</body></html>`;
}

/** Builds the print document using the active template engine (Universal A4 or legacy customized spreadsheet). */
export function buildInvoicePrintHtml(
  invoice: NormalizedInvoice,
  company: CompanySettings,
  design: InvoiceDesign,
  type: InvoiceType,
  isRTL: boolean,
  options?: BuildInvoicePrintOptions,
): string {
  if (resolveInvoiceRenderer(design) === 'universal') {
    return buildUniversalInvoicePrintHtml(invoice, company, design, type, isRTL, options);
  }

  const sheet = resolveInvoiceSpreadsheetTemplate(design.spreadsheet);
  const currency = company.currencySymbol || '';
  const money = (amount: number) => formatMoney(amount, currency);
  const itemSlots = getInvoiceItemsPerPage(sheet);
  const pageCount = itemSlots > 0 ? Math.max(1, Math.ceil(invoice.items.length / itemSlots)) : 1;

  const itemSlotMatch = (value: string) => /^\{\{item\.(\d+)\.(?:code|name|qty|price|total|discount)\}\}$/.exec(value);

  const valuesForPage = (itemOffset: number): Record<string, string> => {
    const values: Record<string, string> = {
      '{{company.name}}': isRTL ? company.nameAr || company.name : company.name,
      '{{company.phone}}': company.phone || '—',
      '{{company.email}}': company.email || '—',
      '{{company.address}}': company.address || '—',
      '{{company.taxId}}': company.taxId || '—',
      '{{invoice.number}}': invoice.invoiceNumber,
      '{{invoice.dateTime}}': invoice.businessDate ? invoice.businessDate + ' ' + new Date(invoice.createdAt).toLocaleTimeString(displayLocale(isRTL)) : new Date(invoice.createdAt).toLocaleString(displayLocale(isRTL)),
      '{{customer.name}}': invoice.partyName || '—',
      '{{owner.name1}}': invoice.ownerName1 || '',
      '{{owner.name2}}': invoice.ownerName2 || '',
      '{{seller.name}}': invoice.createdBy || '—',
      '{{management.name}}': design.managementName || '—',
      '{{invoice.subtotal}}': money(invoice.subtotal || invoice.total),
      '{{invoice.discount}}': money(invoice.discount || 0),
      '{{invoice.tax}}': money(invoice.taxAmount || 0),
      '{{invoice.total}}': money(invoice.total),
      '{{invoice.adjustments}}': money(invoice.adjustmentsCredit || 0),
      '{{customer.balance}}': money(invoice.previousBalance || 0),
      '{{invoice.paid}}': money(invoice.downPayment || 0),
      '{{invoice.net}}': money(invoice.netAmount ?? invoice.total + (invoice.previousBalance || 0) - (invoice.downPayment || 0)),
    };

    for (let i = 0; i < itemSlots; i++) {
      const item = invoice.items[itemOffset + i];
      values[`{{item.${i}.code}}`] = item ? (item.barcode || item.itemId) : '';
      values[`{{item.${i}.name}}`] = item ? item.itemName : '';
      values[`{{item.${i}.qty}}`] = item ? String(item.quantity) : '';
      values[`{{item.${i}.price}}`] = item ? money(item.unitPrice) : '';
      values[`{{item.${i}.discount}}`] = item ? money(item.discount || 0) : '';
      values[`{{item.${i}.total}}`] = item ? money(item.total) : '';
    }
    return values;
  };

  const pages = Array.from({ length: pageCount }, (_, pageIndex) => {
    const itemOffset = pageIndex * itemSlots;
    const values = valuesForPage(itemOffset);

    const rowItemIndices = new Map<number, number[]>();
    sheet.cells.forEach(c => {
      const m = itemSlotMatch(c.value);
      if (m) {
        const list = rowItemIndices.get(c.row) || [];
        list.push(Number(m[1]));
        rowItemIndices.set(c.row, list);
      }
    });
    const collapsedRows = new Set<number>();
    rowItemIndices.forEach((slotIdxs, rowIdx) => {
      const allEmpty = slotIdxs.every(slotIdx => !invoice.items[itemOffset + slotIdx]);
      if (allEmpty && slotIdxs.some(slotIdx => slotIdx > 0 || invoice.items.length > 0)) {
        collapsedRows.add(rowIdx);
      }
    });

    const rowTemplateCss = sheet.rowHeights
      .map((height, rowIdx) => (collapsedRows.has(rowIdx) ? '0px' : `minmax(${height}px, auto)`))
      .join(' ');

    const cells = sheet.cells
      .filter(cell => !collapsedRows.has(cell.row))
      .filter(cell => pageIndex === pageCount - 1 || !isInvoiceSummaryCell(cell, sheet))
      .map(cell => {
        const style = cell.style || {};
        const isOwnerPlaceholderLabel =
          (cell.row === 8 && !invoice.ownerName1 && cell.column === 0 && cell.value === 'اسم يحدده المالك') ||
          (cell.row === 9 && !invoice.ownerName2 && cell.column === 0 && cell.value === 'اسم يحدده المالك');
        const resolvedRaw = isOwnerPlaceholderLabel
          ? ''
          : values[cell.value] !== undefined
            ? values[cell.value]
            : (!isRTL && EN_WORKBOOK_LABELS[cell.value]) || cell.value;

        const value = isSafeInvoiceImageData(cell.imageData)
          ? `<img class="invoice-cell-image" src="${escapeHtml(cell.imageData || '')}" alt="${escapeHtml(cell.imageAlt || 'Invoice image')}">`
          : cell.value === '{{company.logo}}'
          ? (design.showLogo && design.logo ? `<img class="company-logo" src="${escapeHtml(design.logo)}" alt="Logo">` : '')
          : escapeHtml(resolvedRaw);
        const phoneNoWrap = cell.value === '{{company.phone}}' ? ';white-space:nowrap' : '';
        return `<div class="cell" style="grid-row:${cell.row + 1}/span ${cell.rowSpan || 1};grid-column:${cell.column + 1}/span ${cell.columnSpan || 1};display:flex;align-items:${style.verticalAlign === 'middle' ? 'center' : style.verticalAlign === 'bottom' ? 'flex-end' : 'flex-start'};justify-content:${style.align === 'center' ? 'center' : style.align === 'right' ? 'flex-end' : 'flex-start'};font-weight:${style.bold ? 700 : 400};font-style:${style.italic ? 'italic' : 'normal'};font-family:${safeFontFamily(style.fontFamily)};font-size:${style.fontSize || 13}px;color:${style.color || '#000000'};background-color:${style.backgroundColor || '#ffffff'};text-align:${style.align || 'right'};border:${style.border ? `${style.borderWidth || 1}px ${style.borderStyle || 'solid'} #000000` : '0'}${phoneNoWrap}">${value}</div>`;
      }).join('');
    const adjustmentsHtml =
      pageIndex === pageCount - 1 && invoice.adjustmentLines && invoice.adjustmentLines.length > 0
        ? `<div class="adj-box">
            <div class="adj-title">${isRTL ? 'ملخص الاستبدالات والمرتجعات المرتبطة بالفاتورة' : 'Linked Exchanges & Returns'}</div>
            ${invoice.adjustmentLines.map(adj => {
              const label = adj.kind === 'exchange' ? (isRTL ? 'استبدال' : 'Exchange') : (isRTL ? 'مرتجع' : 'Return');
              const repl = adj.replacementSummary ? ` ← ${isRTL ? 'بديل:' : 'New:'} ${escapeHtml(adj.replacementSummary)}` : '';
              return `<div class="adj-row"><span><strong>${label} #${escapeHtml(adj.ref)}</strong>: ${isRTL ? 'مرتجع:' : 'Returned:'} ${escapeHtml(adj.returnedSummary)}${repl}</span><span dir="ltr">${money(adj.netDelta)}</span></div>`;
            }).join('')}
            <div class="adj-total"><span>${isRTL ? 'صافي الرصيد المستحق بعد التسوية' : 'Adjusted Balance Due'}</span><span>${money(invoice.effectiveRemaining ?? invoice.netAmount ?? invoice.total)}</span></div>
          </div>`
        : '';
    const watermark = options?.watermarkText || invoice.sampleWatermark;
    const sampleLabel = watermark
      ? `<div class="sample-watermark" style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-24deg);opacity:.2;z-index:20;font-size:32px;font-weight:bold;white-space:nowrap">${escapeHtml(watermark)}</div>`
      : '';
    return `<section class="page">${sampleLabel}<div class="sheet" style="grid-template-rows:${rowTemplateCss}">${cells}</div>${adjustmentsHtml}</section>`;
  }).join('');
  return `<!doctype html><html dir="${isRTL ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title>${escapeHtml(invoice.invoiceNumber)}</title><style>
    *{box-sizing:border-box;-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}html,body{margin:0;background:#fff;font-family:Arial,Tahoma,sans-serif}.page{position:relative;break-after:page}.page:last-child{break-after:auto}.sheet{display:grid;grid-template-columns:${sheet.columnWidths.map(width => `${width}px`).join(' ')};padding:18px;align-content:start}.cell{overflow-wrap:anywhere;word-break:break-word;white-space:normal;padding:4px}.company-logo,.invoice-cell-image{display:block;width:100%;height:100%;object-fit:contain}.adj-box{margin:0 18px 18px;padding:10px 12px;border:1px solid #000;font-size:12px;background:#f8fafc}.adj-title{font-weight:700;margin-bottom:6px;border-bottom:1px solid #cbd5e1;padding-bottom:4px}.adj-row{display:flex;justify-content:space-between;gap:12px;padding:2px 0}.adj-total{display:flex;justify-content:space-between;font-weight:700;margin-top:6px;padding-top:6px;border-top:1px solid #94a3b8}@page{size:A4;margin:8mm}@media print{.sheet{padding:0}.adj-box{margin:8px 0 0}.cell{break-inside:avoid}}
  </style></head><body>${pages}</body></html>`;
}

export function printInvoice(html: string, options?: PrintDocumentOptions): void {
  printDocument(html, 'A4', options);
}
