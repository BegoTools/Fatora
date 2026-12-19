import { describe, it, expect, vi } from 'vitest';
import * as XLSX from 'xlsx';
import {
  previewImport,
  buildItemsFromPreview,
  buildCustomersFromPreview,
  buildSuppliersFromPreview,
  exportItemsToBuffer,
  exportCustomersToBuffer,
  readWorkbook,
  readCsvText,
  readSpreadsheetInput,
  sanitizeWorkbookRows,
  validateInventoryImportRows,
  buildInventoryImportTemplateExcel,
  buildInventoryImportTemplateCsv,
  MAX_IMPORT_ROWS,
  buildEmptyTemplateBuffer,
  type ExcelEntity,
} from './excel';
import { exportInventoryToExcel } from './exportInventory';
import { saveFile } from './saveFile';
import { getItemWarehouseQuantity } from './warehouse';
import { appReducer } from '@/context/appReducer';
import { createPhase00CompanyState } from '@/test-utils/phase00BaselineHarness';
import type { Item, Customer, Category } from '@/types';

vi.mock('./saveFile', () => ({ saveFile: vi.fn(async () => true) }));

// ============================================================
// مساعد: بناء ArrayBuffer من صفوف للاختبار
// ============================================================
function rowsToBuffer(rows: Record<string, unknown>[]): ArrayBuffer {
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

const categories: Category[] = [
  { id: 'cat-1', name: 'Electronics', nameAr: 'إلكترونيات', parentId: null, color: '', createdAt: '' },
];

describe('excel: items import/export', () => {
  it('imports items with arabic headers and resolves category by name', () => {
    const rows = [
      { 'الاسم': 'Mouse', 'الاسم العربي': 'ماوس', 'الباركود': '501234567890', 'الفئة': 'إلكترونيات', 'سعر البيع': 150, 'الكمية': 10 },
      { 'الاسم': 'Keyboard', 'الباركود': '501234567891', 'سعر البيع': 250, 'الكمية': 5 },
    ];
    const buf = rowsToBuffer(rows);
    const parsed = readWorkbook(buf);
    const preview = previewImport('items', parsed, categories);

    expect(preview.errors).toHaveLength(0);
    expect(preview.rows).toHaveLength(2);

    const items = buildItemsFromPreview(preview);
    expect(items).toHaveLength(2);
    expect(items[0].name).toBe('Mouse');
    expect(items[0].nameAr).toBe('ماوس');
    expect(items[0].categoryId).toBe('cat-1');
    expect(items[0].salePrice).toBe(150);
    expect(items[0].barcodes).toEqual(['501234567890']);
    expect(items[1].nameAr).toBe('Keyboard');
  });

  it('reports missing required column', () => {
    const rows = [{ 'الباركود': '123', 'سعر البيع': 50 }];
    const buf = rowsToBuffer(rows);
    const parsed = readWorkbook(buf);
    const preview = previewImport('items', parsed);
    expect(preview.errors.length).toBeGreaterThan(0);
    expect(preview.errors[0]).toContain('مفقود');
  });

  it('exports items to a valid xlsx buffer and re-imports', () => {
    const items: Item[] = [
      {
        id: 'item-1', barcode: 'AAA', barcodes: ['AAA'], name: 'Pen', nameAr: 'قلم',
        categoryId: '', unit: 'piece', subUnits: [], purchasePrice: 1, salePrice: 3,
        wholesalePrice: 2, stockQuantity: 100, minStockLevel: 5, description: '',
        isActive: true, createdAt: new Date().toISOString(), taxable: true,
      },
    ];
    const buf = exportItemsToBuffer(items);
    expect(buf.byteLength).toBeGreaterThan(0);
    const parsed = readWorkbook(buf);
    expect(parsed).toHaveLength(1);
    expect(String(parsed[0]['name'])).toBe('Pen');
  });

  it('empty template buffer is parseable', () => {
    const buf = buildEmptyTemplateBuffer('items');
    const parsed = readWorkbook(buf);
    expect(parsed.length).toBeGreaterThanOrEqual(1);
  });
});

describe('excel: customers/suppliers', () => {
  it('imports customers with mixed headers', () => {
    const rows = [
      { name: 'Ahmed', phone: '0100', balance: 500, creditLimit: 1000 },
      { name: 'Sara', 'الرصيد': '250' },
    ];
    const buf = rowsToBuffer(rows);
    const parsed = readWorkbook(buf);
    const preview = previewImport('customers', parsed);
    expect(preview.errors).toHaveLength(0);
    const customers = buildCustomersFromPreview(preview);
    expect(customers).toHaveLength(2);
    expect(customers[0].balance).toBe(500);
    expect(customers[0].creditLimit).toBe(1000);
    expect(customers[1].balance).toBe(250);
  });

  it('exports and re-imports customers', () => {
    const customers: Customer[] = [
      {
        id: 'cus-1', name: 'Ahmed', nameAr: 'أحمد', phone: '0100', email: '', address: '',
        balance: 500, creditLimit: 1000, notes: '', isActive: true, createdAt: '',
      },
    ];
    const buf = exportCustomersToBuffer(customers);
    const parsed = readWorkbook(buf);
    const preview = previewImport('customers', parsed);
    const out = buildCustomersFromPreview(preview);
    expect(out[0].name).toBe('Ahmed');
    expect(out[0].balance).toBe(500);
  });

  it('imports suppliers', () => {
    const rows = [{ name: 'Supplier Co', phone: '020', balance: 1000 }];
    const buf = rowsToBuffer(rows);
    const parsed = readWorkbook(buf);
    const preview = previewImport('suppliers', parsed);
    expect(preview.errors).toHaveLength(0);
    const suppliers = buildSuppliersFromPreview(preview);
    expect(suppliers[0].name).toBe('Supplier Co');
    expect(suppliers[0].balance).toBe(1000);
  });
});

describe('excel: empty input', () => {
  it('reports empty file error', () => {
    const preview = previewImport('items' as ExcelEntity, []);
    expect(preview.rows).toHaveLength(0);
    expect(preview.errors.length).toBeGreaterThan(0);
  });

  it('rejects oversized workbooks before handing them to the parser', () => {
    expect(() => readWorkbook(new ArrayBuffer(10 * 1024 * 1024 + 1))).toThrow('10 ميجابايت');
  });

  it('strips prototype-pollution keys and rejects row floods above MAX_IMPORT_ROWS', () => {
    const dirty = JSON.parse('[{"name":"Widget","__proto__":{"polluted":true},"constructor":"bad","prototype":"bad"}]') as Record<string, unknown>[];
    const clean = sanitizeWorkbookRows(dirty);
    expect(clean[0]).toEqual({ name: 'Widget' });
    expect(Object.prototype.hasOwnProperty.call(clean[0], '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(clean[0], 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(clean[0], 'prototype')).toBe(false);

    const flood = Array.from({ length: MAX_IMPORT_ROWS + 1 }, () => ({ name: 'Row' }));
    expect(() => sanitizeWorkbookRows(flood)).toThrow(`${MAX_IMPORT_ROWS}`);
  });
});

describe('F9 & F10 regression: CSV/Excel inventory import stock mapping, unmapped warnings & lossless round-trip', () => {
  const stockHeaderVariants = [
    'Current Stock',
    'Opening Stock',
    'Stock',
    'Quantity',
    'Qty',
    'Initial Stock',
    'المخزون',
    'المخزون الحالي',
    'المخزون الافتتاحي',
    'الرصيد الافتتاحي',
    'الكمية',
    'الكمية / Qty',
  ];

  for (const stockHeader of stockHeaderVariants) {
    it(`F9: recognizes "${stockHeader}" in CSV import and computes opening stock value`, () => {
      const csv = `\uFEFFName,Category,Barcode,Sale Price,Purchase Price,${stockHeader}\nUSB Cable,Electronics,8800112233,120,75,20\n`;
      const rows = readSpreadsheetInput(csv, 'products.csv');
      const result = validateInventoryImportRows(rows, {
        existingItems: [],
        categories,
        isRTL: false,
      });

      expect(result.unmappedHeaders).toEqual([]);
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0].valid).toBe(true);
      expect(result.rows[0].data.stockQuantity).toBe(20);
      expect(result.rows[0].data.purchasePrice).toBe(75);
      expect(result.rows[0].data.salePrice).toBe(120);
      expect(result.rows[0].data.categoryId).toBe('cat-1');
      const openingValue = (result.rows[0].data.purchasePrice || 0) * (result.rows[0].data.stockQuantity || 0);
      expect(openingValue).toBe(1500);
    });
  }

  it('F9: parses semicolon-delimited CSV, strips BOM, ignores trailing blank rows, and warns on unrecognized columns', () => {
    const csv = '\uFEFFName;Barcode;Sale Price;Purchase Price;Stok;Custom Note\nCable;990011;100;50;15;hello\n;;;;;\n';
    const rows = readCsvText(csv);
    const result = validateInventoryImportRows(rows, {
      existingItems: [],
      categories,
      isRTL: false,
    });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].valid).toBe(true);
    expect(result.unmappedHeaders).toEqual(['Stok', 'Custom Note']);
  });

  it('F9: applies imported opening stock to product, active warehouse stock, and opening journal entry', () => {
    const csv = 'Name,Category,Barcode,Sale Price,Purchase Price,Opening Stock\nRouter,Electronics,77001122,400,250,12\n';
    const rows = readSpreadsheetInput(csv, 'opening.csv');
    const preview = previewImport('items', rows, categories);
    expect(preview.errors).toEqual([]);
    expect(preview.unmappedHeaders).toEqual([]);

    const built = buildItemsFromPreview(preview, 'wh-branch');
    expect(built).toHaveLength(1);
    expect(built[0].stockQuantity).toBe(12);
    expect(built[0].averageCost).toBe(250);
    expect(getItemWarehouseQuantity(built[0], 'wh-branch')).toBe(12);
    expect(getItemWarehouseQuantity(built[0], 'wh-main')).toBe(0);

    const baseState = createPhase00CompanyState({ companyId: 'company-a' });
    const next = appReducer(
      { data: baseState, ui: { currentModule: 'inventory', sidebarOpen: true, isLoading: false, toast: null } },
      { type: 'ADD_ITEM', payload: built[0] },
    ).data;
    const added = next.items.find(i => i.id === built[0].id)!;
    expect(added.stockQuantity).toBe(12);
    expect(getItemWarehouseQuantity(added, 'wh-branch')).toBe(12);
    const openingJournal = (next.journalEntries || []).find(j => j.sourceId === `open-item:${built[0].id}`);
    expect(openingJournal).toBeDefined();
    expect(openingJournal?.totalDebit).toBe(3000);
    expect(openingJournal?.totalCredit).toBe(3000);
  });

  it('F10: supports lossless .xlsx round-trip from exportInventoryToExcel with zero unmapped header warnings', async () => {
    vi.mocked(saveFile).mockClear();
    const exportedItems: Item[] = [
      {
        id: 'item-rt-1',
        barcode: '00991122',
        barcodes: ['00991122'],
        name: 'Thermal Paper Roll',
        nameAr: 'بكر ورق حراري',
        categoryId: 'cat-1',
        unit: 'box',
        subUnits: [],
        purchasePrice: 45.5,
        salePrice: 70,
        wholesalePrice: 60,
        stockQuantity: 35,
        minStockLevel: 5,
        batchNumber: 'B-2026-09',
        expiryDate: '2027-12-31',
        description: '',
        isActive: true,
        taxable: true,
        createdAt: '2026-12-01T10:00:00.000Z',
      },
    ];

    await exportInventoryToExcel({
      items: exportedItems,
      categories,
      currencySymbol: 'ج.م',
      isRTL: true,
      includeCost: true,
    });

    const [blob, fileName] = vi.mocked(saveFile).mock.calls[0];
    expect(fileName).toMatch(/\.xlsx$/);
    const parsed = readSpreadsheetInput(await blob.arrayBuffer(), fileName);
    const validated = validateInventoryImportRows(parsed, {
      existingItems: [],
      categories,
      isRTL: true,
    });

    expect(validated.unmappedHeaders).toEqual([]);
    expect(validated.rows).toHaveLength(1);
    expect(validated.rows[0].valid).toBe(true);
    expect(validated.rows[0].data).toMatchObject({
      barcode: '00991122',
      name: 'Thermal Paper Roll',
      nameAr: 'بكر ورق حراري',
      categoryId: 'cat-1',
      unit: 'box',
      stockQuantity: 35,
      minStockLevel: 5,
      purchasePrice: 45.5,
      salePrice: 70,
      wholesalePrice: 60,
      batchNumber: 'B-2026-09',
      expiryDate: '2027-12-31',
      isActive: true,
    });
  });

  it('F10: Excel and CSV import templates parse cleanly in both EN and AR with zero unmapped headers', () => {
    for (const isRTL of [false, true]) {
      const xlsxBuf = buildInventoryImportTemplateExcel(isRTL);
      const xlsxRows = readSpreadsheetInput(xlsxBuf, 'inventory_import_template.xlsx');
      const xlsxRes = validateInventoryImportRows(xlsxRows, { existingItems: [], categories, isRTL });
      expect(xlsxRes.unmappedHeaders).toEqual([]);
      expect(xlsxRes.rows).toHaveLength(1);
      expect(xlsxRes.rows[0].valid).toBe(true);
      expect(xlsxRes.rows[0].data.stockQuantity).toBe(10);

      const csvText = buildInventoryImportTemplateCsv(isRTL);
      const csvRows = readSpreadsheetInput(csvText, 'inventory_import_template.csv');
      const csvRes = validateInventoryImportRows(csvRows, { existingItems: [], categories, isRTL });
      expect(csvRes.unmappedHeaders).toEqual([]);
      expect(csvRes.rows).toHaveLength(1);
      expect(csvRes.rows[0].valid).toBe(true);
      expect(csvRes.rows[0].data.stockQuantity).toBe(10);
    }
  });
});
