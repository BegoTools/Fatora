// ============================================================
// Fatora ERP - استيراد/تصدير Excel و CSV (Import/Export)
// ------------------------------------------------------------
// مستورد/مصدّر للأصناف/العملاء/الموردين عبر مكتبة xlsx (مثبّتة).
// الميزات:
//  - تصدير البيانات الحالية إلى ملف .xlsx مع قوالب جاهزة (.xlsx / .csv).
//  - استيراد من .xlsx و .xls و .csv مع تعيين أعمدة مرن (أسماء عربية/إنجليزية
//    ومطابقة كاملة لأعمدة التصدير من exportInventory.ts).
//  - كشف الأعمدة غير المعروفة لتحذير المستخدم قبل الاستيراد.
//  - معاينة قبل التطبيق (preview) + rollback عند الخطأ (atomic).
// كل العمليات محلية — لا سيرفر.
// ============================================================

import * as XLSX from 'xlsx';
import type { Item, Customer, Supplier, Category } from '@/types';
import { generateId } from '@/db';
import { parseStrictNumber } from '@/lib/validation';
import { roundStock } from '@/services/warehouse';

export const MAX_WORKBOOK_BYTES = 10 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 10_000;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function stripBom(text: string): string {
  return text.replace(/^\uFEFF/, '');
}

export function sanitizeWorkbookRows(rawRows: Record<string, unknown>[]): Record<string, unknown>[] {
  if (rawRows.length > MAX_IMPORT_ROWS) {
    throw new Error(`عدد الصفوف يتجاوز الحد الأقصى المسموح (${MAX_IMPORT_ROWS} صف).`);
  }
  return rawRows.map(row => {
    const clean: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [rawKey, value] of Object.entries(row)) {
      const key = stripBom(rawKey);
      if (!FORBIDDEN_KEYS.has(key)) clean[key] = value;
    }
    return { ...clean };
  });
}

export type ExcelEntity = 'items' | 'customers' | 'suppliers';

// ============================================================
// تعريف الأعمدة: المفتاح الداخلي + الأسماء البديلة المقبولة
// (عربية/إنجليزية + أعمدة exportInventory.ts) لتعيين الأعمدة تلقائيًا.
// ============================================================
interface ColumnSpec {
  key: string;
  aliases: string[];
  required?: boolean;
}

const ITEM_COLUMNS: ColumnSpec[] = [
  {
    key: 'barcode',
    aliases: [
      'barcode', 'الكود / Code', 'code', 'sku', 'itemcode', 'item_code', 'productcode', 'product_code',
      'الباركود', 'باركود', 'الكود', 'كود', 'كود الصنف', 'كود المنتج', 'رمز الصنف',
    ],
  },
  {
    key: 'name',
    aliases: [
      'name', 'Name (EN)', 'Item Name (EN)', 'Product Name (EN)', 'itemnameen', 'nameen', 'name_en',
      'englishname', 'itemname', 'productname', 'title',
      'الاسم', 'الاسم بالانجليزي', 'الاسم بالإنجليزي', 'الاسم الانجليزي', 'الاسم الإنجليزي',
      'اسم الصنف', 'اسم المنتج',
    ],
    required: true,
  },
  {
    key: 'nameAr',
    aliases: [
      'namear', 'name_ar', 'Name (AR)', 'Item Name (AR)', 'Product Name (AR)',
      'اسم الصنف (AR) / Item Name', 'اسم الصنف (AR)', 'itemnamear', 'arabicname',
      'الاسم العربي', 'الاسم بالعربي', 'الاسم بالعربية',
    ],
  },
  {
    key: 'categoryId',
    aliases: [
      'categoryid', 'category', 'الفئة / Category', 'categoryname', 'group',
      'الفئة', 'فئة', 'التصنيف', 'تصنيف',
    ],
  },
  {
    key: 'unit',
    aliases: ['unit', 'الوحدة / Unit', 'uom', 'unitofmeasure', 'الوحدة', 'وحدة', 'وحدة القياس'],
  },
  {
    key: 'purchasePrice',
    aliases: [
      'purchaseprice', 'purchase_price', 'Purchase Price', 'سعر الشراء / Purchase Price',
      'cost', 'costprice', 'cost_price', 'unitcost', 'unit_cost', 'buyingprice', 'buyprice',
      'سعر الشراء', 'التكلفة', 'سعر التكلفة',
    ],
  },
  {
    key: 'salePrice',
    aliases: [
      'saleprice', 'sale_price', 'Sale Price', 'سعر البيع / Sale Price',
      'sellingprice', 'selling_price', 'retailprice', 'retail_price', 'price', 'unitprice',
      'سعر البيع', 'السعر', 'سعر القطاعي',
    ],
  },
  {
    key: 'wholesalePrice',
    aliases: [
      'wholesaleprice', 'wholesale_price', 'Wholesale Price', 'سعر الجملة / Wholesale Price',
      'wholesale', 'سعر الجملة', 'الجملة',
    ],
  },
  {
    key: 'stockQuantity',
    aliases: [
      'stockquantity', 'stock_quantity', 'stock quantity', 'الكمية / Qty',
      'currentstock', 'current_stock', 'current stock',
      'openingstock', 'opening_stock', 'opening stock',
      'initialstock', 'initial_stock', 'initial stock',
      'openingquantity', 'opening_quantity', 'opening quantity',
      'openingqty', 'opening_qty', 'opening qty',
      'initialquantity', 'initial_quantity', 'initial quantity',
      'initialqty', 'initial_qty', 'initial qty',
      'stock', 'quantity', 'qty', 'onhand', 'on_hand', 'on hand',
      'stockonhand', 'stock_on_hand', 'stock on hand',
      'availablestock', 'available_stock', 'available stock',
      'availableqty', 'available_qty', 'available qty',
      'stockbalance', 'stock_balance', 'stock balance',
      'openingbalance', 'opening_balance', 'opening balance',
      'qtyonhand', 'inventory', 'count', 'balance',
      'الكمية', 'كمية', 'المخزون', 'مخزون',
      'المخزون الحالي', 'المخزون الافتتاحي', 'مخزون افتتاحي',
      'الرصيد الافتتاحي', 'رصيد افتتاحي', 'الرصيد الحالي', 'الرصيد',
      'الكمية الافتتاحية', 'الكمية الحالية', 'كمية المخزون', 'رصيد المخزون',
    ],
  },
  {
    key: 'minStockLevel',
    aliases: [
      'minstocklevel', 'min_stock_level', 'minstock', 'min_stock', 'Min Stock', 'الحد الأدنى / Min Stock',
      'minqty', 'min_qty', 'min', 'reorderlevel', 'reorder_level', 'reorderpoint', 'minimumstock',
      'حد الطلب', 'الحد الأدنى', 'الحد الأدنى للمخزون',
    ],
  },
  {
    key: 'profitMargin',
    aliases: ['profitmargin', 'profit_margin', 'margin', 'هامش الربح', 'الهامش'],
  },
  {
    key: 'size',
    aliases: ['size', 'المقاس', 'مقاس', 'الحجم'],
  },
  {
    key: 'color',
    aliases: ['color', 'colour', 'اللون', 'لون'],
  },
  {
    key: 'manufacturer',
    aliases: ['manufacturer', 'brand', 'الشركة المصنعة', 'المصنع', 'العلامة', 'العلامة التجارية', 'الماركة'],
  },
  {
    key: 'batchNumber',
    aliases: ['batchnumber', 'batch_number', 'batch', 'batchno', 'lot', 'lotnumber', 'التشغيلة / Batch #', 'التشغيلة', 'رقم التشغيلة'],
  },
  {
    key: 'expiryDate',
    aliases: ['expirydate', 'expiry_date', 'expiry', 'expirationdate', 'expdate', 'تاريخ الانتهاء / Expiry Date', 'تاريخ الانتهاء', 'تاريخ الصلاحية'],
  },
  {
    key: 'barcodes',
    aliases: ['barcodes', 'extrabarcodes', 'additionalbarcodes', 'باركودات إضافية', 'الباركودات الإضافية'],
  },
  {
    key: 'description',
    aliases: ['description', 'notes', 'الوصف', 'وصف', 'ملاحظات'],
  },
  {
    key: 'isActive',
    aliases: ['isactive', 'is_active', 'active', 'status', 'الحالة / Status', 'الحالة'],
  },
];

// أعمدة مشتقة/تعريفية يُصدرها exportInventory.ts ولا تُعد أعمدة مفقودة أو غير معروفة
const IGNORED_ITEM_EXPORT_HEADERS = new Set(
  [
    '#',
    'no',
    'row',
    'index',
    'قيمة المخزون / Stock Value',
    'قيمة المخزون',
    'stock value',
    'stockvalue',
    'تاريخ الإضافة / Created At',
    'تاريخ الإضافة',
    'created at',
    'createdat',
  ].map(normalizeHeader),
);

const CUSTOMER_COLUMNS: ColumnSpec[] = [
  { key: 'name', aliases: ['name', 'الاسم', 'الاسم بالانجليزي'], required: true },
  { key: 'nameAr', aliases: ['namear', 'الاسم العربي'] },
  { key: 'phone', aliases: ['phone', 'mobile', 'الهاتف', 'الجوال'] },
  { key: 'email', aliases: ['email', 'البريد', 'الايميل'] },
  { key: 'address', aliases: ['address', 'العنوان'] },
  { key: 'balance', aliases: ['balance', 'الرصيد', 'الرصيد الافتتاحي'] },
  { key: 'creditLimit', aliases: ['creditlimit', 'حد الائتمان'] },
];

const SUPPLIER_COLUMNS: ColumnSpec[] = [
  { key: 'name', aliases: ['name', 'الاسم', 'الاسم بالانجليزي'], required: true },
  { key: 'nameAr', aliases: ['namear', 'الاسم العربي'] },
  { key: 'phone', aliases: ['phone', 'mobile', 'الهاتف', 'الجوال'] },
  { key: 'email', aliases: ['email', 'البريد'] },
  { key: 'address', aliases: ['address', 'العنوان'] },
  { key: 'balance', aliases: ['balance', 'الرصيد'] },
];

function columnsFor(entity: ExcelEntity): ColumnSpec[] {
  switch (entity) {
    case 'items': return ITEM_COLUMNS;
    case 'customers': return CUSTOMER_COLUMNS;
    case 'suppliers': return SUPPLIER_COLUMNS;
  }
}

// ============================================================
// مطابقة اسم عمود (غير حساس للحالة/المسافات/العملة بين قوسين)
// ============================================================
export function normalizeHeader(h: string): string {
  return stripBom(h)
    .trim()
    .toLowerCase()
    // إزالة لاحقة العملة أو الوحدة بين قوسين مثل "(EGP)" أو "(ج.م)" أو "()"
    // مع الإبقاء على "(en)" و "(ar)" للتمييز بين الاسم الإنجليزي والعربي
    .replace(/\s*\((?!en\)|ar\))[^)]*\)\s*$/i, '')
    .replace(/[\s_/#:-]+/g, '');
}

interface HeaderMatchResult {
  headerMap: Map<string, string[]>;
  unmappedHeaders: string[];
}

function buildHeaderMatch(headers: string[], specs: ColumnSpec[], entity: ExcelEntity): HeaderMatchResult {
  const map = new Map<string, string[]>();
  const claimed = new Set<string>();
  const normalizedHeaders = headers.map(h => ({
    raw: h,
    norm: normalizeHeader(h),
    segments: h.includes('/') ? h.split('/').map(seg => normalizeHeader(seg)).filter(Boolean) : [],
  }));

  // المرحلة 1: مطابقة دقيقة كاملة للاسم المطبّع
  for (const spec of specs) {
    const matches: string[] = [];
    for (const alias of spec.aliases) {
      const na = normalizeHeader(alias);
      if (!na) continue;
      const hit = normalizedHeaders.find(hh => !claimed.has(hh.raw) && hh.norm === na && !matches.includes(hh.raw));
      if (hit) {
        matches.push(hit.raw);
        claimed.add(hit.raw);
      }
    }
    if (matches.length) map.set(spec.key, matches);
  }

  // المرحلة 2: مطابقة مقاطع الأعمدة ثنائية اللغة المفصولة بـ "/" للأعمدة غير المطابقة بعد
  for (const spec of specs) {
    const existing = map.get(spec.key) || [];
    for (const alias of spec.aliases) {
      const na = normalizeHeader(alias);
      if (!na) continue;
      const hit = normalizedHeaders.find(
        hh => !claimed.has(hh.raw) && hh.segments.includes(na) && !existing.includes(hh.raw),
      );
      if (hit) {
        existing.push(hit.raw);
        claimed.add(hit.raw);
      }
    }
    if (existing.length) map.set(spec.key, existing);
  }

  // تحديد الأعمدة غير المعترف بها مع استثناء أعمدة التصدير المشتقة والفارغة
  const unmappedHeaders: string[] = [];
  for (const hh of normalizedHeaders) {
    if (claimed.has(hh.raw)) continue;
    const trimmed = stripBom(hh.raw).trim();
    if (!trimmed || /^__empty/i.test(trimmed)) continue;
    if (entity === 'items') {
      if (trimmed === '#' || IGNORED_ITEM_EXPORT_HEADERS.has(hh.norm)) continue;
      if (hh.segments.length > 0 && hh.segments.every(seg => IGNORED_ITEM_EXPORT_HEADERS.has(seg))) continue;
    }
    unmappedHeaders.push(trimmed);
  }

  return { headerMap: map, unmappedHeaders };
}

function detectCsvDelimiter(csvText: string): ',' | ';' {
  const firstLine = csvText.split(/\r?\n/).find(line => line.trim().length > 0) || '';
  let inQuotes = false;
  let commas = 0;
  let semicolons = 0;
  for (let i = 0; i < firstLine.length; i += 1) {
    const ch = firstLine[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === ',') commas += 1;
    else if (!inQuotes && ch === ';') semicolons += 1;
  }
  return semicolons > 0 && commas === 0 ? ';' : ',';
}

// ============================================================
// قراءة ملف Excel (.xlsx/.xls) أو CSV إلى صفوف من الكائنات
// ============================================================
export function readCsvText(csvText: string): Record<string, unknown>[] {
  const byteSize = new TextEncoder().encode(csvText).byteLength;
  if (byteSize > MAX_WORKBOOK_BYTES) {
    throw new Error('ملف الاستيراد كبير جدًا. الحد الأقصى 10 ميجابايت.');
  }
  const cleaned = stripBom(csvText);
  if (!cleaned.trim()) return [];
  const delimiter = detectCsvDelimiter(cleaned);
  const wb = XLSX.read(cleaned, {
    type: 'string',
    raw: true,
    FS: delimiter,
    cellFormula: false,
    cellHTML: false,
    sheetRows: MAX_IMPORT_ROWS + 1,
  });
  const firstSheet = wb.SheetNames[0];
  if (!firstSheet) return [];
  const ws = wb.Sheets[firstSheet];
  return sanitizeWorkbookRows(XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { raw: true, defval: '' }));
}

export function readWorkbook(file: ArrayBuffer, fileName?: string): Record<string, unknown>[] {
  if (file.byteLength > MAX_WORKBOOK_BYTES) throw new Error('ملف Excel كبير جدًا. الحد الأقصى 10 ميجابايت.');
  if (fileName && fileName.toLowerCase().endsWith('.csv')) {
    return readCsvText(new TextDecoder('utf-8').decode(file));
  }
  const wb = XLSX.read(file, {
    type: 'array',
    raw: true,
    cellFormula: false,
    cellHTML: false,
    bookVBA: false,
    WTF: false,
    sheetRows: MAX_IMPORT_ROWS + 1,
  });
  const firstSheet = wb.SheetNames[0];
  if (!firstSheet) return [];
  const ws = wb.Sheets[firstSheet];
  return sanitizeWorkbookRows(XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { raw: true, defval: '' }));
}

export function readSpreadsheetInput(input: ArrayBuffer | string, fileName?: string): Record<string, unknown>[] {
  if (typeof input === 'string') return readCsvText(input);
  return readWorkbook(input, fileName);
}

// ============================================================
// بناء صفوف القالب الجاهزة (للتصدير/كقالب فارغ)
// ============================================================
export function buildTemplateRows(entity: ExcelEntity, count = 1): Record<string, unknown>[] {
  const specs = columnsFor(entity);
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < count; i++) {
    const row: Record<string, unknown> = {};
    for (const spec of specs) {
      row[spec.aliases[0]] = '';
    }
    rows.push(row);
  }
  return rows;
}

// ============================================================
// معاينة الاستيراد: تحويل صفوف Excel/CSV إلى كائنات مقترحة (بدون حفظ)
// ============================================================
export interface ImportPreviewRow {
  rowIndex: number;
  data: Partial<Item | Customer | Supplier>;
  errors: string[];
}

export interface ImportPreview {
  rows: ImportPreviewRow[];
  errors: string[];
  unmappedHeaders?: string[];
}

function asString(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

function asNumber(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const parsed = parseStrictNumber(v, { allowNegative: true, defaultWhenEmpty: 0 });
  if (parsed.ok) return parsed.value;
  const n = parseFloat(asString(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function parseActiveFlag(raw: unknown): boolean {
  const text = asString(raw).toLowerCase();
  if (!text) return true;
  if (text === 'false' || text === '0' || text === 'no' || text.includes('inactive') || text.includes('غير نشط') || text.includes('معطل')) {
    return false;
  }
  return true;
}

function collectRowHeaders(rows: Record<string, unknown>[]): string[] {
  const headerSet = new Set<string>();
  for (const r of rows) {
    for (const k of Object.keys(r)) headerSet.add(k);
  }
  return Array.from(headerSet);
}

function extractCellValue(row: Record<string, unknown>, matchedHeaders: string[] | undefined): unknown {
  if (!matchedHeaders) return '';
  for (const hdr of matchedHeaders) {
    const cellVal = row[hdr];
    if (cellVal !== undefined && cellVal !== null && asString(cellVal) !== '') {
      return cellVal;
    }
  }
  return '';
}

export function previewImport(
  entity: ExcelEntity,
  rows: Record<string, unknown>[],
  categories: Category[] = [],
): ImportPreview {
  const specs = columnsFor(entity);
  const errors: string[] = [];

  if (rows.length === 0) {
    return { rows: [], errors: ['الملف فارغ أو لا يحتوي على بيانات'], unmappedHeaders: [] };
  }

  const headers = collectRowHeaders(rows);
  const { headerMap, unmappedHeaders } = buildHeaderMatch(headers, specs, entity);

  // التحقق من الأعمدة المطلوبة (للأصناف يقبل الاسم الإنجليزي أو العربي)
  for (const spec of specs) {
    if (!spec.required) continue;
    if (entity === 'items' && spec.key === 'name') {
      if (!headerMap.has('name') && !headerMap.has('nameAr')) {
        errors.push(`العمود المطلوب مفقود: ${spec.aliases.slice(0, 6).join(' / ')}`);
      }
    } else if (!headerMap.has(spec.key)) {
      errors.push(`العمود المطلوب مفقود: ${spec.aliases.join(' / ')}`);
    }
  }
  if (errors.length) {
    return { rows: [], errors, unmappedHeaders };
  }

  // خريطة الفئات للاسم (لتحويل اسم الفئة → id)
  const categoryByName = new Map<string, Category>();
  for (const c of categories) {
    categoryByName.set(c.id.toLowerCase(), c);
    categoryByName.set(c.name.toLowerCase(), c);
    if (c.nameAr) categoryByName.set(c.nameAr.toLowerCase(), c);
  }

  const out: ImportPreviewRow[] = [];
  rows.forEach((row, idx) => {
    const rowErrors: string[] = [];
    const data: Record<string, unknown> = {};

    for (const spec of specs) {
      const matchedHeaders = headerMap.get(spec.key);
      if (!matchedHeaders) continue;
      data[spec.key] = extractCellValue(row, matchedHeaders);
    }

    if (entity === 'items') {
      const nameEn = asString(data['name']);
      const nameAr = asString(data['nameAr']);
      if (!nameEn && !nameAr) {
        rowErrors.push('الاسم مطلوب');
      } else {
        data['name'] = nameEn || nameAr;
        data['nameAr'] = nameAr || nameEn;
      }

      const catVal = asString(data['categoryId']);
      if (catVal) {
        const cat = categoryByName.get(catVal.toLowerCase());
        if (cat) data['categoryId'] = cat.id;
      }
      data['isActive'] = parseActiveFlag(data['isActive']);
      const primaryBarcode = asString(data['barcode']);
      const extraBarcodes = asString(data['barcodes'])
        ? asString(data['barcodes']).split(';').map(s => s.trim()).filter(Boolean)
        : [];
      data['barcodes'] = extraBarcodes.length > 0 ? extraBarcodes : (primaryBarcode ? [primaryBarcode] : []);
      data['subUnits'] = [];
      data['description'] = asString(data['description']);
      data['purchasePrice'] = asNumber(data['purchasePrice']);
      data['salePrice'] = asNumber(data['salePrice']);
      data['wholesalePrice'] = asNumber(data['wholesalePrice']);
      data['stockQuantity'] = roundStock(Math.max(0, asNumber(data['stockQuantity'])));
      data['minStockLevel'] = asNumber(data['minStockLevel']);
      data['profitMargin'] = asNumber(data['profitMargin']);
      if (!data['categoryId']) data['categoryId'] = '';
    } else {
      const nameVal = asString(data['name']);
      if (!nameVal) {
        rowErrors.push('الاسم مطلوب');
      }
      data['isActive'] = true;
      if (entity === 'customers') {
        data['creditLimit'] = asNumber(data['creditLimit']);
      }
    }

    if (rowErrors.length) {
      errors.push(`الصف ${idx + 2}: ${rowErrors.join('، ')}`);
    }
    out.push({ rowIndex: idx + 2, data: data as Partial<Item | Customer | Supplier>, errors: rowErrors });
  });

  return { rows: out, errors, unmappedHeaders };
}

// ============================================================
// استيراد الأصناف لواجهة المخزون (مع التحقق الصارم وكشف الأعمدة غير المعروفة)
// ============================================================
export interface InventoryImportValidatedRow {
  rowIndex: number;
  valid: boolean;
  errors: string[];
  data: Partial<Item> & { _categoryLabel?: string };
}

export interface InventoryImportValidationResult {
  rows: InventoryImportValidatedRow[];
  unmappedHeaders: string[];
  mappedFields: string[];
}

export interface InventoryImportValidationOptions {
  existingItems: Item[];
  categories: Category[];
  isRTL: boolean;
  getCategoryLabel?: (categoryId: string) => string;
}

export function validateInventoryImportRows(
  rawRows: Record<string, unknown>[],
  options: InventoryImportValidationOptions,
): InventoryImportValidationResult {
  const { existingItems, categories, isRTL, getCategoryLabel } = options;
  const rows = sanitizeWorkbookRows(rawRows).filter(r =>
    Object.values(r).some(v => v !== null && v !== undefined && String(v).trim() !== ''),
  );
  if (rows.length === 0) {
    return { rows: [], unmappedHeaders: [], mappedFields: [] };
  }

  const headers = collectRowHeaders(rows);
  const { headerMap, unmappedHeaders } = buildHeaderMatch(headers, ITEM_COLUMNS, 'items');
  const mappedFields = Array.from(headerMap.keys());

  const existingBarcodes = new Set(
    existingItems.flatMap(i => [i.barcode, ...(i.barcodes || [])]).map(b => (b || '').trim().toLowerCase()).filter(Boolean),
  );
  const fileBarcodes = new Set<string>();

  const validated: InventoryImportValidatedRow[] = rows.map((r, idx) => {
    const errors: string[] = [];
    const pick = (key: string): unknown => extractCellValue(r, headerMap.get(key));

    const nameEn = asString(pick('name'));
    const nameAr = asString(pick('nameAr')) || nameEn;
    const barcode = asString(pick('barcode'));
    const categoryLabel = asString(pick('categoryId'));
    const matchedCat = categories.find(c =>
      c.id === categoryLabel ||
      c.name.toLowerCase() === categoryLabel.toLowerCase() ||
      c.nameAr.toLowerCase() === categoryLabel.toLowerCase() ||
      (getCategoryLabel ? getCategoryLabel(c.id).toLowerCase() === categoryLabel.toLowerCase() : false),
    );

    if (!nameEn && !nameAr) errors.push(isRTL ? 'اسم الصنف مطلوب' : 'Name required');
    if (!barcode) {
      errors.push(isRTL ? 'الباركود مطلوب' : 'Barcode required');
    } else {
      const normBc = barcode.toLowerCase();
      if (existingBarcodes.has(normBc)) errors.push(isRTL ? 'الباركود موجود مسبقًا في المخزون' : 'Duplicate barcode (already exists)');
      else if (fileBarcodes.has(normBc)) errors.push(isRTL ? 'باركود مكرر داخل الملف' : 'Duplicate barcode in file');
      else fileBarcodes.add(normBc);
    }

    const parseField = (raw: unknown, labelAr: string, labelEn: string, max?: number) => {
      const res = parseStrictNumber(raw, { allowNegative: false, max, defaultWhenEmpty: 0 });
      if (!res.ok) {
        const reasonLabel = res.reason === 'negative'
          ? (isRTL ? 'سالب' : 'negative')
          : res.reason === 'exceeds_max'
            ? (isRTL ? `يتجاوز الحد (${max})` : `exceeds max (${max})`)
            : (isRTL ? 'قيمة رقمية غير صالحة' : 'invalid number');
        errors.push(`${isRTL ? labelAr : labelEn}: ${reasonLabel}`);
        return 0;
      }
      return res.value;
    };

    const purchasePrice = parseField(pick('purchasePrice'), 'سعر الشراء', 'Purchase price');
    const salePrice = parseField(pick('salePrice'), 'سعر البيع', 'Sale price');
    const wholesalePrice = parseField(pick('wholesalePrice'), 'سعر الجملة', 'Wholesale price');
    const stockQuantity = roundStock(parseField(pick('stockQuantity'), 'الكمية', 'Stock qty', 1_000_000));
    const minStockLevel = parseField(pick('minStockLevel'), 'الحد الأدنى', 'Min stock');
    const profitMargin = parseField(pick('profitMargin'), 'هامش الربح', 'Margin');

    const extraBarcodesRaw = asString(pick('barcodes'));
    const extraBarcodes = extraBarcodesRaw ? extraBarcodesRaw.split(';').map(s => s.trim()).filter(Boolean) : [];
    const statusRaw = pick('isActive');

    return {
      rowIndex: idx + 1,
      valid: errors.length === 0,
      errors,
      data: {
        barcode,
        name: nameEn || nameAr,
        nameAr: nameAr || nameEn,
        categoryId: matchedCat?.id || '',
        unit: asString(pick('unit')) || 'piece',
        purchasePrice,
        salePrice,
        wholesalePrice,
        stockQuantity,
        minStockLevel,
        size: asString(pick('size')),
        color: asString(pick('color')),
        manufacturer: asString(pick('manufacturer')),
        batchNumber: asString(pick('batchNumber')),
        expiryDate: asString(pick('expiryDate')),
        description: asString(pick('description')),
        profitMargin,
        isActive: parseActiveFlag(statusRaw),
        barcodes: extraBarcodes,
        subUnits: [],
        ...(categoryLabel ? { _categoryLabel: categoryLabel } : {}),
      },
    };
  });

  return { rows: validated, unmappedHeaders, mappedFields };
}

// ============================================================
// تحويل معاينة الأصناف إلى كائنات Item كاملة جاهزة للحفظ
// ============================================================
export function buildItemsFromPreview(preview: ImportPreview, warehouseId?: string): Item[] {
  const items: Item[] = [];
  for (const row of preview.rows) {
    if (row.errors.length) continue;
    const d = row.data as Partial<Item>;
    const stockQuantity = roundStock(Math.max(0, asNumber(d.stockQuantity)));
    const purchasePrice = asNumber(d.purchasePrice);
    items.push({
      id: generateId('item'),
      barcode: asString(d.barcode),
      barcodes: d.barcodes || [],
      name: asString(d.name),
      nameAr: asString(d.nameAr) || asString(d.name),
      categoryId: asString(d.categoryId),
      unit: asString(d.unit) || 'piece',
      subUnits: d.subUnits || [],
      purchasePrice,
      salePrice: asNumber(d.salePrice),
      wholesalePrice: asNumber(d.wholesalePrice),
      stockQuantity,
      ...(warehouseId ? { stockByWarehouse: [{ warehouseId, quantity: stockQuantity }] } : {}),
      ...(purchasePrice > 0 ? { averageCost: purchasePrice } : {}),
      minStockLevel: asNumber(d.minStockLevel),
      description: asString(d.description),
      manufacturer: d.manufacturer ? asString(d.manufacturer) : undefined,
      batchNumber: d.batchNumber ? asString(d.batchNumber) : undefined,
      expiryDate: d.expiryDate ? asString(d.expiryDate) : undefined,
      size: d.size ? asString(d.size) : undefined,
      color: d.color ? asString(d.color) : undefined,
      isActive: d.isActive !== false,
      taxable: true,
      createdAt: new Date().toISOString(),
    });
  }
  return items;
}

export function buildCustomersFromPreview(preview: ImportPreview): Customer[] {
  const customers: Customer[] = [];
  for (const row of preview.rows) {
    if (row.errors.length) continue;
    const d = row.data as Partial<Customer>;
    customers.push({
      id: generateId('cus'),
      name: asString(d.name),
      nameAr: asString(d.nameAr) || asString(d.name),
      phone: asString(d.phone),
      email: asString(d.email),
      address: asString(d.address),
      balance: asNumber(d.balance),
      creditLimit: asNumber(d.creditLimit),
      notes: '',
      isActive: true,
      createdAt: new Date().toISOString(),
    });
  }
  return customers;
}

export function buildSuppliersFromPreview(preview: ImportPreview): Supplier[] {
  const suppliers: Supplier[] = [];
  for (const row of preview.rows) {
    if (row.errors.length) continue;
    const d = row.data as Partial<Supplier>;
    suppliers.push({
      id: generateId('sup'),
      name: asString(d.name),
      nameAr: asString(d.nameAr) || asString(d.name),
      phone: asString(d.phone),
      email: asString(d.email),
      address: asString(d.address),
      balance: asNumber(d.balance),
      isActive: true,
      createdAt: new Date().toISOString(),
    });
  }
  return suppliers;
}

// ============================================================
// التصدير: تحويل كائنات إلى ملف .xlsx (ArrayBuffer) أو قالب CSV
// ============================================================
function toExportRows<T extends Record<string, unknown>>(
  entities: T[],
  specs: ColumnSpec[],
): Record<string, unknown>[] {
  return entities.map(e => {
    const row: Record<string, unknown> = {};
    for (const spec of specs) {
      row[spec.aliases[0]] = e[spec.key] ?? '';
    }
    return row;
  });
}

export function exportItemsToBuffer(items: Item[]): ArrayBuffer {
  const specs = columnsFor('items');
  const rows = toExportRows(items as unknown as Record<string, unknown>[], specs);
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Items');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

export function exportCustomersToBuffer(customers: Customer[]): ArrayBuffer {
  const specs = columnsFor('customers');
  const rows = toExportRows(customers as unknown as Record<string, unknown>[], specs);
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Customers');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

export function exportSuppliersToBuffer(suppliers: Supplier[]): ArrayBuffer {
  const specs = columnsFor('suppliers');
  const rows = toExportRows(suppliers as unknown as Record<string, unknown>[], specs);
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Suppliers');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

// قالب فارغ للتحميل (للمستخدم يملأه ويستورده)
export function buildEmptyTemplateBuffer(entity: ExcelEntity): ArrayBuffer {
  const specs = columnsFor(entity);
  const headerRow: Record<string, unknown> = {};
  for (const spec of specs) headerRow[spec.aliases[0]] = '';
  const ws = XLSX.utils.json_to_sheet([headerRow]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, entity);
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

/**
 * قوالب استيراد الأصناف الجاهزة (.xlsx أو .csv) بنفس الرؤوس المدعومة للتحويل ذهابًا وإيابًا بدون فقد.
 */
export function buildInventoryImportTemplateRows(isRTL = false): Record<string, string | number>[] {
  if (isRTL) {
    return [{
      'الكود / Code': '622000100001',
      'اسم الصنف (AR) / Item Name': 'مثال صنف',
      'Item Name (EN)': 'Sample Product',
      'الفئة / Category': '',
      'الوحدة / Unit': 'piece',
      'سعر الشراء / Purchase Price': 100,
      'سعر البيع / Sale Price': 150,
      'سعر الجملة / Wholesale Price': 130,
      'الكمية / Qty': 10,
      'الحد الأدنى / Min Stock': 2,
    }];
  }
  return [{
    Barcode: '622000100001',
    Name: 'Sample Product',
    'Name (AR)': 'مثال صنف',
    Category: '',
    Unit: 'piece',
    'Purchase Price': 100,
    'Sale Price': 150,
    'Wholesale Price': 130,
    'Opening Stock': 10,
    'Min Stock': 2,
  }];
}

export function buildInventoryImportTemplateExcel(isRTL = false): ArrayBuffer {
  const rows = buildInventoryImportTemplateRows(isRTL);
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, isRTL ? 'قالب الأصناف' : 'Inventory Template');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

export function buildInventoryImportTemplateCsv(isRTL = false): string {
  const rows = buildInventoryImportTemplateRows(isRTL);
  const ws = XLSX.utils.json_to_sheet(rows);
  return `\uFEFF${XLSX.utils.sheet_to_csv(ws)}`;
}
