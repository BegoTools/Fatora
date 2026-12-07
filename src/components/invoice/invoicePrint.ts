import type { CompanySettings, InvoiceDesign, InvoiceType } from '@/types';
import { printDocument } from '@/services/printDocument';
import type { NormalizedInvoice } from './invoiceModel';
import { formatMoney } from './invoiceModel';
import { getInvoiceItemsPerPage, isInvoiceSummaryCell, resolveInvoiceSpreadsheetTemplate } from './invoiceSpreadsheetTemplate';

const escapeHtml = (value: string | number) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const safeFontFamily = (value?: string) => (value || 'Arial, Tahoma, sans-serif').replace(/[^a-zA-Z0-9 ,_-]/g, '').slice(0, 100) || 'Arial, Tahoma, sans-serif';
const isSafeCellImage = (value?: string) => !!value && value.length <= 1_500_000 && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\r\n]+$/i.test(value);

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

/** Builds the print document from the exact same saved sheet as the on-screen preview. */
export function buildInvoicePrintHtml(invoice: NormalizedInvoice, company: CompanySettings, design: InvoiceDesign, _type: InvoiceType, isRTL: boolean): string {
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
      '{{invoice.dateTime}}': new Date(invoice.createdAt).toLocaleString(isRTL ? 'ar-EG' : 'en-US'),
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

    // The same template is rendered once for each chunk of item placeholders.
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

    // Identify trailing empty item rows on this page so receipts don't render blank boxes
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
        // Omit empty owner placeholder text cleanly when no ownerName is set
        const isOwnerPlaceholderLabel =
          (cell.row === 8 && !invoice.ownerName1 && cell.column === 0 && cell.value === 'اسم يحدده المالك') ||
          (cell.row === 9 && !invoice.ownerName2 && cell.column === 0 && cell.value === 'اسم يحدده المالك');
        const resolvedRaw = isOwnerPlaceholderLabel
          ? ''
          : values[cell.value] !== undefined
            ? values[cell.value]
            : (!isRTL && EN_WORKBOOK_LABELS[cell.value]) || cell.value;

        const value = isSafeCellImage(cell.imageData)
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
    return `<section class="page"><div class="sheet" style="grid-template-rows:${rowTemplateCss}">${cells}</div>${adjustmentsHtml}</section>`;
  }).join('');
  return `<!doctype html><html dir="${isRTL ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title>${escapeHtml(invoice.invoiceNumber)}</title><style>
    *{box-sizing:border-box;-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}html,body{margin:0;background:#fff;font-family:Arial,Tahoma,sans-serif}.page{break-after:page}.page:last-child{break-after:auto}.sheet{display:grid;grid-template-columns:${sheet.columnWidths.map(width => `${width}px`).join(' ')};padding:18px;align-content:start}.cell{overflow-wrap:anywhere;word-break:break-word;white-space:normal;padding:4px}.company-logo,.invoice-cell-image{display:block;width:100%;height:100%;object-fit:contain}.adj-box{margin:0 18px 18px;padding:10px 12px;border:1px solid #000;font-size:12px;background:#f8fafc}.adj-title{font-weight:700;margin-bottom:6px;border-bottom:1px solid #cbd5e1;padding-bottom:4px}.adj-row{display:flex;justify-content:space-between;gap:12px;padding:2px 0}.adj-total{display:flex;justify-content:space-between;font-weight:700;margin-top:6px;padding-top:6px;border-top:1px solid #94a3b8}@page{size:A4;margin:8mm}@media print{.sheet{padding:0}.adj-box{margin:8px 0 0}.cell{break-inside:avoid}}
  </style></head><body>${pages}</body></html>`;
}

export function printInvoice(html: string): void {
  printDocument(html);
}
