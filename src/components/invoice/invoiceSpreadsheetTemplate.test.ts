import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import type { CompanySettings, InvoiceDesign } from '@/types';
import type { NormalizedInvoice } from './invoiceModel';
import { normalizeInvoice } from './invoiceModel';
import { buildInvoicePrintHtml } from './invoicePrint';
import { createInvoiceSpreadsheetFromPdfText, createInvoiceSpreadsheetTemplate, importInvoicePdfTemplate, importInvoiceSpreadsheetTemplate, mapInvoiceItemRange, parseAiInvoiceSpreadsheetTemplate, resolveInvoiceSpreadsheetTemplate } from './invoiceSpreadsheetTemplate';

const invoice: NormalizedInvoice = {
  invoiceNumber: 'INV-00001', partyName: 'Test customer', createdBy: 'Cashier', createdAt: '2026-07-26T10:00:00.000Z',
  items: [{ itemId: 'P-1', itemName: 'Product', quantity: 2, unitPrice: 50, total: 100 }],
  subtotal: 100, discount: 0, extraCharges: [], total: 100, paid: 50, previousBalance: 25, downPayment: 50, netAmount: 75,
};
const company: CompanySettings = { name: 'Easy Store', nameAr: 'إيزي ستور', address: 'Cairo', phone: '0100', email: 'test@example.com', commercialRegistration: '', currency: 'EGP', currencySymbol: 'ج.م', fiscalYearStart: '2026-01-01', vatRate: 0.14, pricesIncludeVat: false };
const design: InvoiceDesign = { templateId: 'standard', accentColor: '#4A86E8', logo: 'data:image/png;base64,abc', showLogo: true, showManagement: true, managementName: 'Management', showSalesPerson: true, showPreviousBalance: true, customField1: { labelEn: '', labelAr: '', value: '' }, customField2: { labelEn: '', labelAr: '', value: '' }, footerTextEn: '', footerTextAr: '', thankYouEn: '', thankYouAr: '', labels: {}, spreadsheet: createInvoiceSpreadsheetTemplate() };

describe('Excel invoice template', () => {
  it('preserves the workbook header merge, item area, totals, and footer', () => {
    const sheet = createInvoiceSpreadsheetTemplate();
    expect(sheet.columnWidths).toHaveLength(5);
    expect(sheet.rowHeights).toHaveLength(35);
    expect(sheet.cells.find(cell => cell.value === '{{company.name}}')).toMatchObject({ row: 2, column: 0, columnSpan: 4, rowSpan: 3 });
    expect(sheet.cells.find(cell => cell.value === '{{company.logo}}')).toMatchObject({ row: 2, column: 4, rowSpan: 3 });
    expect(sheet.cells.find(cell => cell.value === '{{company.taxId}}')).toBeDefined();
    expect(sheet.cells.find(cell => cell.value === '{{invoice.tax}}')).toBeDefined();
    expect(sheet.cells.find(cell => cell.value === '{{company.phone}}' && cell.row === 33)?.columnSpan).toBeGreaterThanOrEqual(2);
    // Individual item cells: first item row at row 12
    expect(sheet.cells.find(cell => cell.value === '{{item.0.code}}')).toMatchObject({ row: 12, column: 0 });
    expect(sheet.cells.find(cell => cell.value === '{{item.0.name}}')).toMatchObject({ row: 12, column: 1 });
    expect(sheet.cells.find(cell => cell.value === '{{item.14.total}}')).toMatchObject({ row: 26, column: 4 });
    expect(sheet.cells.find(cell => cell.value === '{{invoice.total}}')).toMatchObject({ row: 27 });
  });

  it('keeps logo and colours in the PDF print document', () => {
    const html = buildInvoicePrintHtml(invoice, company, design, 'sale', true);
    expect(html).toContain('data:image/png;base64,abc');
    expect(html).toContain('background-color:#4A86E8');
    expect(html).toContain('print-color-adjust:exact');
    expect(html).toContain('-webkit-print-color-adjust:exact');
  });

  it('keeps vertical alignment and border weight/style in the print document', () => {
    const spreadsheet = createInvoiceSpreadsheetTemplate();
    const styledDesign: InvoiceDesign = {
      ...design,
      spreadsheet: {
        ...spreadsheet,
        cells: spreadsheet.cells.map(cell => cell.value === '{{company.name}}'
          ? { ...cell, style: { ...cell.style, verticalAlign: 'middle', border: true, borderWidth: 3, borderStyle: 'dashed' } }
          : cell),
      },
    };
    const html = buildInvoicePrintHtml(invoice, company, styledDesign, 'sale', true);
    expect(html).toContain('align-items:center');
    expect(html).toContain('border:3px dashed #000000');
  });

  it('keeps a user-inserted cell image in the printable invoice', () => {
    const spreadsheet = createInvoiceSpreadsheetTemplate();
    const imageDesign: InvoiceDesign = {
      ...design,
      spreadsheet: {
        ...spreadsheet,
        cells: spreadsheet.cells.map(cell => cell.value === '{{company.logo}}'
          ? { ...cell, value: '', imageData: 'data:image/png;base64,abc', imageAlt: 'Store seal' }
          : cell),
      },
    };
    const html = buildInvoicePrintHtml(invoice, company, imageDesign, 'sale', true);
    expect(html).toContain('class="invoice-cell-image"');
    expect(html).toContain('alt="Store seal"');
    expect(html).toContain('.invoice-cell-image');
  });

  it('does not print an unsafe image source embedded in a saved template', () => {
    const spreadsheet = createInvoiceSpreadsheetTemplate();
    const unsafeDesign: InvoiceDesign = {
      ...design,
      spreadsheet: {
        ...spreadsheet,
        cells: spreadsheet.cells.map(cell => cell.value === '{{company.logo}}'
          ? { ...cell, value: 'ختم', imageData: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', imageAlt: 'unsafe' }
          : cell),
      },
    };
    const html = buildInvoicePrintHtml(invoice, company, unsafeDesign, 'sale', true);
    expect(html).not.toContain('alt="unsafe"');
    expect(html).toContain('>ختم</div>');
  });

  it('prints every item across additional pages without repeating the invoice summary', () => {
    const longInvoice: NormalizedInvoice = {
      ...invoice,
      total: 1600,
      netAmount: 1600,
      items: Array.from({ length: 16 }, (_, index) => ({
        itemId: `P-${index + 1}`,
        itemName: `Product ${index + 1}`,
        quantity: 1,
        unitPrice: 100,
        total: 100,
      })),
    };
    const html = buildInvoicePrintHtml(longInvoice, company, design, 'sale', true);
    expect(html.match(/<section class="page">/g)).toHaveLength(2);
    expect(html).toContain('P-16');
    expect(html.match(/1,600\.00/g)).toHaveLength(2);
  });

  it('upgrades the old short spreadsheet layout to the workbook layout', () => {
    const upgraded = resolveInvoiceSpreadsheetTemplate({ columnWidths: [80, 80, 80, 80, 80], rowHeights: Array(31).fill(24), cells: [] });
    expect(upgraded.rowHeights).toHaveLength(35);
    expect(upgraded.cells.find(cell => cell.value === '{{company.logo}}')?.rowSpan).toBe(3);

    const legacy33 = {
      columnWidths: [108, 122, 34, 128, 108],
      rowHeights: Array(33).fill(22),
      cells: [
        { id: '2:4', row: 2, column: 4, value: '{{company.logo}}', imageData: 'data:image/png;base64,customlogo', imageAlt: 'Logo', rowSpan: 3 },
        { id: '32:2', row: 32, column: 2, value: '{{company.phone}}' },
      ],
    };
    const upgraded33 = resolveInvoiceSpreadsheetTemplate(legacy33);
    expect(upgraded33.rowHeights).toHaveLength(35);
    expect(upgraded33.cells.find(c => c.value === '{{company.taxId}}')).toBeDefined();
    expect(upgraded33.cells.find(c => c.value === '{{invoice.tax}}')).toBeDefined();
    expect(upgraded33.cells.find(c => c.row === 2 && c.column === 4)?.imageData).toBe('data:image/png;base64,customlogo');
  });

  it('imports an Excel worksheet with dimensions, merging, and visible text', () => {
    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.aoa_to_sheet([['فاتورة', '', ''], ['العميل', '{{customer.name}}', 'الإجمالي']]);
    worksheet['!ref'] = 'A1:C2';
    worksheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }];
    worksheet['!cols'] = [{ wpx: 160 }, { wpx: 110 }, { wpx: 140 }];
    worksheet['!rows'] = [{ hpx: 36 }, { hpx: 28 }];
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Invoice');

    const imported = importInvoiceSpreadsheetTemplate(XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }));
    expect(imported.columnWidths).toEqual([160, 110, 140]);
    expect(imported.rowHeights).toEqual([36, 28]);
    expect(imported.cells.find(cell => cell.value === 'فاتورة')).toMatchObject({ row: 0, column: 0, columnSpan: 3, rowSpan: 1 });
    expect(imported.cells.find(cell => cell.value === '{{customer.name}}')).toMatchObject({ row: 1, column: 1 });
    expect(resolveInvoiceSpreadsheetTemplate(imported)).toEqual(imported);
  });

  it('maps only the chosen imported rows to item placeholders and preserves the surrounding template', () => {
    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.aoa_to_sheet([
      ['كود', 'اسم', 'كمية', 'سعر', 'إجمالي'],
      ['A-1', 'صنف أول', 2, 10, 20],
      ['A-2', 'صنف ثان', 1, 15, 15],
      ['الإجمالي', '', '', '', 35],
    ]);
    worksheet['!ref'] = 'A1:E4';
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Invoice');
    const imported = importInvoiceSpreadsheetTemplate(XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }));

    const mapped = mapInvoiceItemRange(imported, { startRow: 2, endRow: 1, startColumn: 0, endColumn: 4 });
    expect(mapped.cells.find(cell => cell.row === 0 && cell.column === 0)?.value).toBe('كود');
    expect(mapped.cells.find(cell => cell.row === 3 && cell.column === 0)?.value).toBe('الإجمالي');
    expect(mapped.cells.filter(cell => cell.row === 1).map(cell => cell.value)).toEqual(['{{item.0.code}}', '{{item.0.name}}', '{{item.0.qty}}', '{{item.0.price}}', '{{item.0.total}}']);
    expect(mapped.cells.filter(cell => cell.row === 2).map(cell => cell.value)).toEqual(['{{item.1.code}}', '{{item.1.name}}', '{{item.1.qty}}', '{{item.1.price}}', '{{item.1.total}}']);
  });

  it('turns positioned PDF text into an editable local layout', () => {
    const imported = createInvoiceSpreadsheetFromPdfText([
      { text: 'فاتورة مبيعات', x: 70, y: 760, height: 18 },
      { text: 'رقم الفاتورة', x: 70, y: 700, height: 12 },
      { text: '{{invoice.number}}', x: 260, y: 700, height: 12 },
      { text: 'الإجمالي', x: 70, y: 640, height: 12 },
      { text: '{{invoice.total}}', x: 260, y: 640, height: 12 },
    ], 595, 842);
    expect(imported.rowHeights).toHaveLength(3);
    expect(imported.columnWidths.length).toBeGreaterThanOrEqual(2);
    expect(imported.cells.map(cell => cell.value).join(' ')).toContain('{{invoice.number}}');
    expect(imported.cells.map(cell => cell.value).join(' ')).toContain('الإجمالي');
  });

  it('reads a real text PDF locally without an AI or network request', async () => {
    const pdf = new jsPDF();
    pdf.text('Invoice INV-42', 20, 20);
    pdf.text('Total 250', 20, 35);
    const imported = await importInvoicePdfTemplate(pdf.output('arraybuffer'));
    expect(imported.cells.map(cell => cell.value).join(' ')).toContain('Invoice INV-42');
    expect(imported.rowHeights.length).toBeGreaterThanOrEqual(2);
  });

  it('rejects an oversized Excel template before parsing it', () => {
    expect(() => importInvoiceSpreadsheetTemplate(new ArrayBuffer(10 * 1024 * 1024 + 1))).toThrow('10 ميجابايت');
  });

  it('accepts only bounded, editable JSON from the opt-in AI invoice analysis', () => {
    const imported = parseAiInvoiceSpreadsheetTemplate('```json\n{"columnWidths":[160,120],"rowHeights":[36,28],"cells":[{"row":0,"column":0,"value":"فاتورة","columnSpan":2,"style":{"bold":true,"align":"right","verticalAlign":"middle","border":true,"borderWidth":3,"borderStyle":"dashed","color":"#112233"}},{"row":1,"column":1,"value":"{{invoice.total}}"}]}\n```');
    expect(imported.columnWidths).toEqual([160, 120]);
    expect(imported.cells[0]).toMatchObject({ value: 'فاتورة', columnSpan: 2, style: { verticalAlign: 'middle', borderWidth: 3, borderStyle: 'dashed', color: '#112233' } });
    expect(imported.cells[1].value).toBe('{{invoice.total}}');
  });

  it('rejects AI output without a usable editable cell', () => {
    expect(() => parseAiInvoiceSpreadsheetTemplate('{"columnWidths":[120],"rowHeights":[24],"cells":[{"row":7,"column":0,"value":"خارج الحدود"}]}')).toThrow('خلية قابلة للتحرير');
  });

  it('falls back to paid when downPayment is omitted on purchase or sale invoices', () => {
    const purchase = normalizeInvoice({
      id: 'pur-1', invoiceNumber: 'PO-1', supplierId: 'sup-1', supplierName: 'Supplier',
      items: [{ itemId: 'p1', itemName: 'Widget', quantity: 2, unitPrice: 100, discount: 0, total: 200 }],
      subtotal: 200, discount: 0, shippingCost: 0, total: 200, paid: 80, remaining: 120,
      paymentStatus: 'partial', notes: '', extraCharges: [], createdAt: '2026-04-01T00:00:00.000Z', createdBy: 'Admin',
    }, undefined, 50);
    expect(purchase.downPayment).toBe(80);
    expect(purchase.netAmount).toBe(170);
  });

  it('reduces netAmount and renders linked exchange adjustments in print HTML', () => {
    const normalized = normalizeInvoice(
      {
        id: 'sale-ex-1',
        invoiceNumber: 'INV-500',
        customerId: 'cust-1',
        customerName: 'Ahmed',
        items: [{ itemId: 'p1', itemName: 'Widget A', quantity: 1, unitPrice: 5000, discount: 0, total: 5000 }],
        subtotal: 5000,
        discount: 0,
        extraCharges: [],
        total: 5000,
        paid: 0,
        remaining: 5000,
        paymentMethod: 'credit',
        paymentStatus: 'unpaid',
        notes: '',
        createdAt: '2026-12-07T10:00:00.000Z',
        createdBy: 'Cashier',
      },
      undefined,
      0,
      undefined,
      undefined,
      {
        exchanges: [{
          id: 'ex-1',
          exchangeNumber: 'EXC-001',
          originalInvoiceId: 'sale-ex-1',
          originalInvoiceNumber: 'INV-500',
          customerId: 'cust-1',
          customerName: 'Ahmed',
          returnedItems: [{ itemId: 'p1', itemName: 'Widget A', quantity: 1, unitPrice: 5000, discount: 0, total: 5000 }],
          newItems: [{ itemId: 'p2', itemName: 'Widget B', quantity: 1, unitPrice: 3933, discount: 0, total: 3933 }],
          returnedTotal: 5000,
          newTotal: 3933,
          priceDifference: -1067,
          paid: 0,
          notes: '',
          createdAt: '2026-12-07T11:00:00.000Z',
          createdBy: 'Cashier',
        }],
      },
    );
    expect(normalized.adjustmentsCredit).toBe(1067);
    expect(normalized.netAmount).toBe(3933);
    expect(normalized.adjustmentLines).toHaveLength(1);
    const html = buildInvoicePrintHtml(normalized, company, design, 'sale', true);
    expect(html).toContain('EXC-001');
    expect(html).toContain('3,933.00');
  });
});
