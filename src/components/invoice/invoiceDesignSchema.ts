// ============================================================
// Fatora ERP - مخطط التحقق وقواعد مصمم الفاتورة الشامل
// ------------------------------------------------------------
// يوفر القائمة المسموحة للحقول الديناميكية وأعمدة الجدول والخطوط،
// والتحقق الصارم من القيم والصور والنصوص قبل الحفظ والطباعة،
// وإدارة سجل الرجوع الداخلي لنفس القالب وبيانات المعاينة التجريبية.
// ============================================================

import type {
  CompanySettings,
  InvoiceDesign,
  InvoiceDesignRevision,
  InvoiceSectionId,
  InvoiceType,
  UniversalBlockKind,
  UniversalBlockZone,
  UniversalCustomBlock,
  UniversalDisplayRule,
  UniversalFieldConfig,
  UniversalFieldId,
  UniversalInvoiceTemplateConfig,
  UniversalStyleProps,
  UniversalTableColumnConfig,
  UniversalTableColumnField,
} from '@/types';
import {
  formatInvoiceDateTime,
  formatMoney,
  hashLogoAsset,
  isSafeInvoiceImageData,
  type NormalizedInvoice,
} from './invoiceModel';

export const INVOICE_DESIGN_SCHEMA_VERSION = 2;
export const MAX_DESIGN_HISTORY = 8;
export const MAX_DESIGN_ASSETS = 16;
export const MAX_CUSTOM_BLOCKS = 24;
export const MAX_TABLE_COLUMNS = 11;
export const MAX_CUSTOM_FIELDS = 20;

export const ALLOWED_INVOICE_FONTS = [
  { id: '"IBM Plex Sans Arabic", Arial, sans-serif', labelAr: 'IBM Plex Sans Arabic (الافتراضي)', labelEn: 'IBM Plex Sans Arabic (Default)' },
  { id: '"Cairo", "IBM Plex Sans Arabic", sans-serif', labelAr: 'Cairo (عناوين)', labelEn: 'Cairo (Display)' },
  { id: '"IBM Plex Mono", "Courier New", monospace', labelAr: 'IBM Plex Mono (أكواد)', labelEn: 'IBM Plex Mono (Monospace)' },
  { id: 'Arial, sans-serif', labelAr: 'Arial', labelEn: 'Arial' },
  { id: 'Tahoma, sans-serif', labelAr: 'Tahoma', labelEn: 'Tahoma' },
] as const;

const ALLOWED_FONT_SET = new Set<string>(ALLOWED_INVOICE_FONTS.map(f => f.id));

export const ALL_INVOICE_SECTIONS: InvoiceSectionId[] = ['header', 'details', 'items', 'totals', 'footer'];

export interface DynamicFieldDefinition {
  key: string;
  labelAr: string;
  labelEn: string;
  sourceAr: string;
  sourceEn: string;
  mono?: boolean;
}

/** Curated read-only allowlist of dynamic fields that can be bound inside custom blocks. */
export const SAFE_DYNAMIC_FIELDS: readonly DynamicFieldDefinition[] = [
  { key: 'company.name', labelAr: 'اسم المنشأة', labelEn: 'Company Name', sourceAr: 'بيانات المنشأة', sourceEn: 'Company Profile' },
  { key: 'company.address', labelAr: 'عنوان المنشأة', labelEn: 'Company Address', sourceAr: 'بيانات المنشأة', sourceEn: 'Company Profile' },
  { key: 'company.phone', labelAr: 'هاتف المنشأة', labelEn: 'Company Phone', sourceAr: 'بيانات المنشأة', sourceEn: 'Company Profile', mono: true },
  { key: 'company.email', labelAr: 'بريد المنشأة', labelEn: 'Company Email', sourceAr: 'بيانات المنشأة', sourceEn: 'Company Profile', mono: true },
  { key: 'company.cr', labelAr: 'السجل التجاري', labelEn: 'Commercial Registration', sourceAr: 'بيانات المنشأة', sourceEn: 'Company Profile', mono: true },
  { key: 'company.taxId', labelAr: 'الرقم الضريبي للمنشأة', labelEn: 'Company Tax / VAT No.', sourceAr: 'بيانات المنشأة', sourceEn: 'Company Profile', mono: true },
  { key: 'invoice.number', labelAr: 'رقم المستند', labelEn: 'Document Number', sourceAr: 'المستند المعتمد', sourceEn: 'Posted Document', mono: true },
  { key: 'invoice.dateTime', labelAr: 'تاريخ ووقت الإصدار', labelEn: 'Issue Date & Time', sourceAr: 'المستند المعتمد', sourceEn: 'Posted Document', mono: true },
  { key: 'invoice.dueDate', labelAr: 'تاريخ الاستحقاق', labelEn: 'Due Date', sourceAr: 'المستند المعتمد', sourceEn: 'Posted Document', mono: true },
  { key: 'invoice.branch', labelAr: 'الفرع', labelEn: 'Branch', sourceAr: 'نطاق الفرع', sourceEn: 'Branch Scope' },
  { key: 'invoice.warehouse', labelAr: 'المخزن', labelEn: 'Warehouse', sourceAr: 'نطاق المخزن', sourceEn: 'Warehouse Scope' },
  { key: 'invoice.seller', labelAr: 'الموظف / البائع', labelEn: 'Salesperson / Staff', sourceAr: 'المستند المعتمد', sourceEn: 'Posted Document' },
  { key: 'invoice.management', labelAr: 'الإدارة', labelEn: 'Management', sourceAr: 'إعدادات القالب', sourceEn: 'Template Settings' },
  { key: 'invoice.originalNumber', labelAr: 'رقم الفاتورة الأصلية', labelEn: 'Original Invoice Ref', sourceAr: 'المستند الأصلي', sourceEn: 'Source Document', mono: true },
  { key: 'party.name', labelAr: 'اسم العميل / المورد', labelEn: 'Customer / Supplier Name', sourceAr: 'بيانات الطرف', sourceEn: 'Party Record' },
  { key: 'party.code', labelAr: 'كود الطرف', labelEn: 'Party Code', sourceAr: 'بيانات الطرف', sourceEn: 'Party Record', mono: true },
  { key: 'party.phone', labelAr: 'هاتف الطرف', labelEn: 'Party Phone', sourceAr: 'بيانات الطرف', sourceEn: 'Party Record', mono: true },
  { key: 'party.address', labelAr: 'عنوان الطرف', labelEn: 'Party Address', sourceAr: 'بيانات الطرف', sourceEn: 'Party Record' },
  { key: 'party.taxId', labelAr: 'الرقم الضريبي للطرف', labelEn: 'Party VAT / Tax No.', sourceAr: 'بيانات الطرف', sourceEn: 'Party Record', mono: true },
  { key: 'totals.subtotal', labelAr: 'الإجمالي قبل الخصم والضريبة', labelEn: 'Subtotal (Gross)', sourceAr: 'دفتر المستند (للقراءة فقط)', sourceEn: 'Document Ledger (Read-only)', mono: true },
  { key: 'totals.discount', labelAr: 'إجمالي الخصومات', labelEn: 'Total Discounts', sourceAr: 'دفتر المستند (للقراءة فقط)', sourceEn: 'Document Ledger (Read-only)', mono: true },
  { key: 'totals.shipping', labelAr: 'تكلفة الشحن', labelEn: 'Shipping Cost', sourceAr: 'دفتر المستند (للقراءة فقط)', sourceEn: 'Document Ledger (Read-only)', mono: true },
  { key: 'totals.taxAmount', labelAr: 'قيمة الضريبة', labelEn: 'VAT / Tax Amount', sourceAr: 'دفتر المستند (للقراءة فقط)', sourceEn: 'Document Ledger (Read-only)', mono: true },
  { key: 'totals.netTotal', labelAr: 'صافي الفاتورة', labelEn: 'Net Invoice Total', sourceAr: 'دفتر المستند (للقراءة فقط)', sourceEn: 'Document Ledger (Read-only)', mono: true },
  { key: 'payments.paidAtIssue', labelAr: 'المدفوع عند الإصدار', labelEn: 'Paid Upon Issue', sourceAr: 'دفتر السداد (للقراءة فقط)', sourceEn: 'Payment Ledger (Read-only)', mono: true },
  { key: 'payments.invoiceRemaining', labelAr: 'متبقي الفاتورة', labelEn: 'Invoice Remaining', sourceAr: 'دفتر السداد (للقراءة فقط)', sourceEn: 'Payment Ledger (Read-only)', mono: true },
  { key: 'payments.previousBalance', labelAr: 'الرصيد السابق للطرف', labelEn: 'Previous Party Balance', sourceAr: 'لقطة الرصيد وقت الإصدار', sourceEn: 'Issue Balance Snapshot', mono: true },
  { key: 'payments.totalBalanceDue', labelAr: 'الإجمالي النهائي المستحق', labelEn: 'Final Balance Due', sourceAr: 'دفتر الطرف (للقراءة فقط)', sourceEn: 'Party Ledger (Read-only)', mono: true },
  { key: 'invoice.notes', labelAr: 'ملاحظات المستند', labelEn: 'Document Notes', sourceAr: 'المستند المعتمد', sourceEn: 'Posted Document' },
  { key: 'invoice.publicLink', labelAr: 'رابط نسخة PDF للفاتورة', labelEn: 'Invoice Public PDF Link', sourceAr: 'خدمة مشاركة QR (07.3)', sourceEn: 'QR Share Link (07.3)', mono: true },
] as const;

export const SAFE_DYNAMIC_FIELD_KEYS = new Set<string>(SAFE_DYNAMIC_FIELDS.map(f => f.key));

export interface TableColumnCatalogItem {
  field: UniversalTableColumnField;
  defaultLabelAr: string;
  defaultLabelEn: string;
  defaultWidthPct: number;
  defaultAlign: 'start' | 'center' | 'end';
  defaultVisible: boolean;
  defaultBold?: boolean;
  sourceAr: string;
  sourceEn: string;
}

export const SAFE_TABLE_COLUMN_CATALOG: readonly TableColumnCatalogItem[] = [
  { field: 'index', defaultLabelAr: '#', defaultLabelEn: '#', defaultWidthPct: 5, defaultAlign: 'center', defaultVisible: true, sourceAr: 'تسلسل البند', sourceEn: 'Line Sequence' },
  { field: 'code', defaultLabelAr: 'كود الصنف', defaultLabelEn: 'Item Code', defaultWidthPct: 13, defaultAlign: 'start', defaultVisible: true, sourceAr: 'كود / باركود الصنف', sourceEn: 'Item SKU / Barcode' },
  { field: 'description', defaultLabelAr: 'اسم المنتج / الصنف', defaultLabelEn: 'Item / Service Description', defaultWidthPct: 34, defaultAlign: 'start', defaultVisible: true, sourceAr: 'وصف الصنف والوحدة', sourceEn: 'Item Description & Unit' },
  { field: 'unit', defaultLabelAr: 'الوحدة', defaultLabelEn: 'Unit', defaultWidthPct: 9, defaultAlign: 'center', defaultVisible: false, sourceAr: 'وحدة القياس', sourceEn: 'Measurement Unit' },
  { field: 'qty', defaultLabelAr: 'الكمية', defaultLabelEn: 'Qty', defaultWidthPct: 8, defaultAlign: 'center', defaultVisible: true, sourceAr: 'الكمية المباعة', sourceEn: 'Line Quantity' },
  { field: 'unitPrice', defaultLabelAr: 'سعر الوحدة', defaultLabelEn: 'Unit Price', defaultWidthPct: 13, defaultAlign: 'start', defaultVisible: true, sourceAr: 'سعر الوحدة', sourceEn: 'Unit Price' },
  { field: 'discount', defaultLabelAr: 'الخصم', defaultLabelEn: 'Discount', defaultWidthPct: 12, defaultAlign: 'start', defaultVisible: true, sourceAr: 'خصم السطر', sourceEn: 'Line Discount' },
  { field: 'taxRate', defaultLabelAr: 'نسبة الضريبة', defaultLabelEn: 'VAT %', defaultWidthPct: 8, defaultAlign: 'center', defaultVisible: false, sourceAr: 'نسبة ضريبة الصنف', sourceEn: 'Item Tax Rate' },
  { field: 'taxAmount', defaultLabelAr: 'قيمة الضريبة', defaultLabelEn: 'VAT Amt', defaultWidthPct: 10, defaultAlign: 'start', defaultVisible: false, sourceAr: 'ضريبة السطر', sourceEn: 'Line Tax Amount' },
  { field: 'batchExpiry', defaultLabelAr: 'التشغيلة / الصلاحية', defaultLabelEn: 'Batch / Expiry', defaultWidthPct: 14, defaultAlign: 'start', defaultVisible: false, sourceAr: 'بيانات التشغيلة والصلاحية', sourceEn: 'Batch & Expiry Info' },
  { field: 'total', defaultLabelAr: 'الإجمالي', defaultLabelEn: 'Total', defaultWidthPct: 15, defaultAlign: 'start', defaultVisible: true, defaultBold: true, sourceAr: 'صافي السطر (للقراءة فقط)', sourceEn: 'Line Total (Read-only)' },
] as const;

const SAFE_COLUMN_FIELD_SET = new Set<string>(SAFE_TABLE_COLUMN_CATALOG.map(c => c.field));

/** Critical identification/accounting fields that trigger a restore warning when hidden. */
export const CRITICAL_FIELD_IDS: readonly UniversalFieldId[] = [
  'storeName',
  'docNumber',
  'dateTime',
  'netInvoice',
  'finalBar',
  'storeTaxId',
];

export interface DesignerFieldMeta {
  id: UniversalFieldId;
  section: InvoiceSectionId;
  labelAr: string;
  labelEn: string;
  sourceAr: string;
  sourceEn: string;
  critical?: boolean;
  supportsLabelOverride?: boolean;
}

export const DESIGNER_FIELD_META: readonly DesignerFieldMeta[] = [
  // Header
  { id: 'storeLogo', section: 'header', labelAr: 'شعار المنشأة', labelEn: 'Company Logo', sourceAr: 'إعدادات الشعار', sourceEn: 'Brand Logo Settings' },
  { id: 'storeName', section: 'header', labelAr: 'اسم المنشأة', labelEn: 'Company Name', sourceAr: 'بيانات المنشأة', sourceEn: 'Company Profile', critical: true },
  { id: 'storeAddressPhone', section: 'header', labelAr: 'العنوان والهاتف', labelEn: 'Address & Phone', sourceAr: 'بيانات المنشأة', sourceEn: 'Company Profile' },
  { id: 'storeCr', section: 'header', labelAr: 'السجل التجاري', labelEn: 'Commercial Reg.', sourceAr: 'بيانات المنشأة', sourceEn: 'Company Profile', supportsLabelOverride: true },
  { id: 'storeTaxId', section: 'header', labelAr: 'الرقم الضريبي للمنشأة', labelEn: 'Company VAT / Tax No.', sourceAr: 'بيانات المنشأة', sourceEn: 'Company Profile', critical: true, supportsLabelOverride: true },
  { id: 'docBadge', section: 'header', labelAr: 'شارة نوع المستند', labelEn: 'Document Type Badge', sourceAr: 'نوع المستند النشط', sourceEn: 'Active Document Type', supportsLabelOverride: true },
  { id: 'docNumber', section: 'header', labelAr: 'رقم المستند', labelEn: 'Document Number', sourceAr: 'الترقيم الرسمي', sourceEn: 'Official Numbering', critical: true },
  { id: 'paymentSummary', section: 'header', labelAr: 'وصف طريقة السداد والحالة', labelEn: 'Payment Summary & Status', sourceAr: 'حالة سداد الفاتورة', sourceEn: 'Invoice Payment Status' },
  { id: 'qrCode', section: 'header', labelAr: 'رمز QR لفتح PDF الفاتورة', labelEn: 'Invoice PDF QR Code', sourceAr: 'مشاركة نسخة العميل', sourceEn: 'Customer PDF Share' },
  // Details
  { id: 'partyBox', section: 'details', labelAr: 'بطاقة العميل / المورد', labelEn: 'Customer / Supplier Box', sourceAr: 'سجل الطرف', sourceEn: 'Party Record', supportsLabelOverride: true },
  { id: 'partyCode', section: 'details', labelAr: 'كود الطرف', labelEn: 'Party Code', sourceAr: 'سجل الطرف', sourceEn: 'Party Record' },
  { id: 'partyAddressPhone', section: 'details', labelAr: 'عنوان وهاتف الطرف', labelEn: 'Party Address & Phone', sourceAr: 'سجل الطرف', sourceEn: 'Party Record' },
  { id: 'partyTaxId', section: 'details', labelAr: 'الرقم الضريبي للطرف', labelEn: 'Party Tax / VAT No.', sourceAr: 'سجل الطرف', sourceEn: 'Party Record', supportsLabelOverride: true },
  { id: 'issueBox', section: 'details', labelAr: 'بطاقة تفاصيل الإصدار', labelEn: 'Issue Details Box', sourceAr: 'بيانات الإصدار', sourceEn: 'Issue Metadata', supportsLabelOverride: true },
  { id: 'branch', section: 'details', labelAr: 'اسم الفرع', labelEn: 'Branch Name', sourceAr: 'الفرع النشط', sourceEn: 'Active Branch' },
  { id: 'dateTime', section: 'details', labelAr: 'تاريخ ووقت الإصدار', labelEn: 'Issue Date & Time', sourceAr: 'تاريخ عمل الفرع واللحظة', sourceEn: 'Branch Business Date & Time', critical: true, supportsLabelOverride: true },
  { id: 'dueDate', section: 'details', labelAr: 'تاريخ الاستحقاق', labelEn: 'Due Date', sourceAr: 'استحقاق الفاتورة', sourceEn: 'Invoice Due Date', supportsLabelOverride: true },
  { id: 'originalInvoice', section: 'details', labelAr: 'مرجع الفاتورة الأصلية', labelEn: 'Original Invoice Ref', sourceAr: 'ربط المرتجع/الاستبدال', sourceEn: 'Return/Exchange Link', supportsLabelOverride: true },
  { id: 'warehouse', section: 'details', labelAr: 'المخزن', labelEn: 'Warehouse', sourceAr: 'مخزن الفاتورة', sourceEn: 'Invoice Warehouse', supportsLabelOverride: true },
  { id: 'salesPerson', section: 'details', labelAr: 'اسم الموظف / البائع', labelEn: 'Salesperson', sourceAr: 'مُصدر الفاتورة', sourceEn: 'Document Creator', supportsLabelOverride: true },
  { id: 'management', section: 'details', labelAr: 'الإدارة / المسؤول', labelEn: 'Management', sourceAr: 'إعدادات القالب', sourceEn: 'Template Settings', supportsLabelOverride: true },
  // Totals
  { id: 'subtotal', section: 'totals', labelAr: 'الإجمالي قبل الخصم والضريبة', labelEn: 'Subtotal (Gross)', sourceAr: 'مجموع البنود (للقراءة فقط)', sourceEn: 'Line Items Sum (Read-only)', supportsLabelOverride: true },
  { id: 'discount', section: 'totals', labelAr: 'إجمالي الخصومات', labelEn: 'Total Discounts', sourceAr: 'خصومات البنود والفاتورة', sourceEn: 'Line & Invoice Discounts', supportsLabelOverride: true },
  { id: 'shipping', section: 'totals', labelAr: 'تكلفة الشحن والتوصيل', labelEn: 'Shipping Cost', sourceAr: 'شحن المستند', sourceEn: 'Document Shipping', supportsLabelOverride: true },
  { id: 'extraCharges', section: 'totals', labelAr: 'الرسوم الإضافية', labelEn: 'Extra Charges', sourceAr: 'رسوم السلة المعتمدة', sourceEn: 'Posted Extra Charges' },
  { id: 'vat', section: 'totals', labelAr: 'ضريبة القيمة المضافة', labelEn: 'VAT / Tax', sourceAr: 'حساب الضريبة المعتمد', sourceEn: 'Posted Tax Calculation', supportsLabelOverride: true },
  { id: 'netInvoice', section: 'totals', labelAr: 'صافي الفاتورة', labelEn: 'Net Invoice Total', sourceAr: 'صافي المستند المعتمد', sourceEn: 'Posted Net Total', critical: true, supportsLabelOverride: true },
  { id: 'paidAtIssue', section: 'totals', labelAr: 'المدفوع عند الإصدار', labelEn: 'Paid Upon Issue', sourceAr: 'دفعة الإصدار', sourceEn: 'Issue Payment', supportsLabelOverride: true },
  { id: 'advanceApplied', section: 'totals', labelAr: 'المدفوع مقدمًا / تحت الحساب', labelEn: 'Advance / On Account', sourceAr: 'دفعات مقدمة مخصّصة', sourceEn: 'Applied Advance', supportsLabelOverride: true },
  { id: 'invoiceRemaining', section: 'totals', labelAr: 'متبقي الفاتورة', labelEn: 'Invoice Remaining', sourceAr: 'المتبقي على هذه الفاتورة', sourceEn: 'This Invoice Remaining', supportsLabelOverride: true },
  { id: 'previousBalance', section: 'totals', labelAr: 'الرصيد السابق للطرف', labelEn: 'Previous Party Balance', sourceAr: 'لقطة دفتر الطرف', sourceEn: 'Party Ledger Snapshot', supportsLabelOverride: true },
  { id: 'finalBar', section: 'totals', labelAr: 'شريط الإجمالي النهائي المستحق', labelEn: 'Final Balance Highlight Bar', sourceAr: 'المستحق الإجمالي (للقراءة فقط)', sourceEn: 'Total Balance Due (Read-only)', critical: true, supportsLabelOverride: true },
  { id: 'tendersCard', section: 'totals', labelAr: 'بطاقة تفاصيل السداد والفكّة', labelEn: 'Payment Tenders & Change Card', sourceAr: 'توزيع وسائل الدفع', sourceEn: 'Tender Allocations', supportsLabelOverride: true },
  { id: 'notesCard', section: 'totals', labelAr: 'بطاقة الملاحظات والشروط', labelEn: 'Notes & Terms Card', sourceAr: 'ملاحظات المستند والقالب', sourceEn: 'Document & Template Notes', supportsLabelOverride: true },
  // Footer
  { id: 'thankYou', section: 'footer', labelAr: 'رسالة الشكر', labelEn: 'Thank-You Message', sourceAr: 'نصوص التذييل', sourceEn: 'Footer Texts' },
  { id: 'pageNumbers', section: 'footer', labelAr: 'ترقيم الصفحات', labelEn: 'Page Numbers', sourceAr: 'محرك الترقيم الحتمي', sourceEn: 'Pagination Engine' },
  { id: 'fatoraBrand', section: 'footer', labelAr: 'هوية Fatora ERP', labelEn: 'Fatora ERP Brand Mark', sourceAr: 'هوية النظام الرسمية', sourceEn: 'Official System Brand' },
] as const;

export function createDefaultTableColumns(): UniversalTableColumnConfig[] {
  return SAFE_TABLE_COLUMN_CATALOG
    .filter(c => c.defaultVisible)
    .map(c => ({
      id: `col-${c.field}`,
      field: c.field,
      visible: true,
      labelAr: c.defaultLabelAr,
      labelEn: c.defaultLabelEn,
      widthPct: c.defaultWidthPct,
      align: c.defaultAlign,
      bold: c.defaultBold,
    }));
}

export function createDefaultUniversalConfig(design?: Partial<InvoiceDesign>): UniversalInvoiceTemplateConfig {
  const accent = isValidHexColor(design?.accentColor) && design!.accentColor!.toUpperCase() !== '#4A86E8' && design!.accentColor!.toUpperCase() !== '#00355F'
    ? design!.accentColor!
    : '#00377D';

  return {
    typography: {
      headingFont: '"Cairo", "IBM Plex Sans Arabic", sans-serif',
      bodyFont: '"IBM Plex Sans Arabic", Arial, sans-serif',
      monoFont: '"IBM Plex Mono", "Courier New", monospace',
      baseFontSize: 13.5,
      tableFontSize: 13,
    },
    colors: {
      accentColor: accent,
      partyBoxBg: '#F3F3FB',
      summaryMidBg: '#F3F3FB',
      borderColor: '#C3C6D4',
      textColor: '#191B21',
      mutedColor: '#434752',
    },
    page: {
      paddingPx: 24,
      sectionGapPx: 18,
      logoSizePx: 56,
      qrSizePx: 80,
    },
    sectionOrder: ['header', 'details', 'items', 'totals', 'footer'],
    sections: {
      header: { visible: true, pageVisibility: 'every' },
      details: { visible: true, pageVisibility: 'first' },
      items: { visible: true, pageVisibility: 'every' },
      totals: { visible: true, pageVisibility: 'last' },
      footer: { visible: design?.layout?.showFooter ?? true, pageVisibility: 'every' },
    },
    fields: {
      storeLogo: { visible: design?.showLogo ?? true },
      storeName: { visible: true },
      storeAddressPhone: { visible: true },
      storeCr: { visible: true, rules: { hideWhenEmpty: true } },
      storeTaxId: { visible: true, rules: { hideWhenEmpty: true } },
      docBadge: { visible: true },
      docNumber: { visible: true },
      paymentSummary: { visible: true },
      qrCode: { visible: design?.showQr ?? true },
      partyBox: { visible: true },
      partyCode: { visible: true, rules: { hideWhenEmpty: true } },
      partyAddressPhone: { visible: true, rules: { hideWhenEmpty: true } },
      partyTaxId: { visible: true, rules: { hideWhenEmpty: true } },
      issueBox: { visible: true },
      branch: { visible: true, rules: { hideWhenEmpty: true } },
      dateTime: { visible: true },
      dueDate: { visible: true, rules: { hideWhenEmpty: true } },
      originalInvoice: { visible: true, rules: { hideWhenEmpty: true } },
      warehouse: { visible: true, rules: { hideWhenEmpty: true } },
      salesPerson: { visible: design?.showSalesPerson ?? true, rules: { hideWhenEmpty: true } },
      management: { visible: design?.showManagement ?? true, rules: { hideWhenEmpty: true } },
      subtotal: { visible: true },
      discount: { visible: true, rules: { hideWhenEmpty: true } },
      shipping: { visible: true, rules: { hideWhenEmpty: true } },
      extraCharges: { visible: true, rules: { hideWhenEmpty: true } },
      vat: { visible: true, rules: { hideWhenEmpty: true } },
      netInvoice: { visible: true },
      paidAtIssue: { visible: true },
      advanceApplied: { visible: true, rules: { hideWhenEmpty: true } },
      invoiceRemaining: { visible: true },
      previousBalance: { visible: design?.showPreviousBalance ?? true, rules: { hideWhenEmpty: true } },
      finalBar: { visible: true },
      tendersCard: { visible: true, rules: { hideWhenEmpty: true } },
      notesCard: { visible: true, rules: { hideWhenEmpty: true } },
      thankYou: { visible: true },
      pageNumbers: { visible: true },
      fatoraBrand: { visible: true },
    },
    table: {
      wrapDescription: true,
      showUnitInSubline: true,
      repeatHeaderOnPages: true,
      stripedRows: false,
      headerBg: '#F3F3FB',
      headerText: '#191B21',
      borderColor: '#737783',
      columns: createDefaultTableColumns(),
    },
    blocks: [],
  };
}

export function isValidHexColor(value?: string): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim());
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  return Number.isFinite(num) ? Math.min(max, Math.max(min, num)) : fallback;
}

/** Strips unsafe HTML tags and script/event payloads from template text fields. */
export function sanitizeTemplateText(value: unknown, maxLen = 400): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/javascript:/gi, '')
    .replace(/on\w+\s*=/gi, '')
    .slice(0, maxLen);
}

function sanitizeFont(value: unknown, fallback: string): string {
  if (typeof value === 'string' && ALLOWED_FONT_SET.has(value)) return value;
  return fallback;
}

function sanitizeColor(value: unknown, fallback: string): string {
  if (typeof value === 'string' && isValidHexColor(value)) return value.trim();
  return fallback;
}

function sanitizeOptionalColor(value: unknown): string | undefined {
  if (typeof value === 'string' && isValidHexColor(value)) return value.trim();
  return undefined;
}

function sanitizeDisplayRule(rule?: UniversalDisplayRule): UniversalDisplayRule | undefined {
  if (!rule || typeof rule !== 'object') return undefined;
  const validDocTypes: InvoiceType[] = ['sale', 'purchase', 'return', 'exchange'];
  const docTypes = Array.isArray(rule.documentTypes)
    ? rule.documentTypes.filter((d): d is InvoiceType => validDocTypes.includes(d))
    : undefined;
  const languages = rule.languages === 'ar' || rule.languages === 'en' || rule.languages === 'all'
    ? rule.languages
    : undefined;
  const pageVisibility = rule.pageVisibility === 'first' || rule.pageVisibility === 'last' || rule.pageVisibility === 'every'
    ? rule.pageVisibility
    : undefined;
  const clean: UniversalDisplayRule = {
    ...(rule.hideWhenEmpty !== undefined ? { hideWhenEmpty: Boolean(rule.hideWhenEmpty) } : {}),
    ...(docTypes && docTypes.length > 0 && docTypes.length < 4 ? { documentTypes: docTypes } : {}),
    ...(languages && languages !== 'all' ? { languages } : {}),
    ...(pageVisibility ? { pageVisibility } : {}),
  };
  return Object.keys(clean).length > 0 ? clean : undefined;
}

function sanitizeStyleProps(style?: UniversalStyleProps): UniversalStyleProps | undefined {
  if (!style || typeof style !== 'object') return undefined;
  const align = style.align === 'start' || style.align === 'center' || style.align === 'end' ? style.align : undefined;
  const verticalAlign = style.verticalAlign === 'top' || style.verticalAlign === 'middle' || style.verticalAlign === 'bottom' ? style.verticalAlign : undefined;
  const fontWeight = style.fontWeight === 400 || style.fontWeight === 500 || style.fontWeight === 600 || style.fontWeight === 700 ? style.fontWeight : undefined;
  const borderStyle = style.borderStyle === 'solid' || style.borderStyle === 'dashed' || style.borderStyle === 'dotted' || style.borderStyle === 'none'
    ? style.borderStyle
    : undefined;
  const clean: UniversalStyleProps = {
    ...(align ? { align } : {}),
    ...(verticalAlign ? { verticalAlign } : {}),
    ...(style.fontFamily && ALLOWED_FONT_SET.has(style.fontFamily) ? { fontFamily: style.fontFamily } : {}),
    ...(style.fontSize !== undefined ? { fontSize: clampNumber(style.fontSize, 9, 32, 13) } : {}),
    ...(fontWeight ? { fontWeight } : {}),
    ...(sanitizeOptionalColor(style.color) ? { color: sanitizeOptionalColor(style.color) } : {}),
    ...(sanitizeOptionalColor(style.backgroundColor) ? { backgroundColor: sanitizeOptionalColor(style.backgroundColor) } : {}),
    ...(sanitizeOptionalColor(style.borderColor) ? { borderColor: sanitizeOptionalColor(style.borderColor) } : {}),
    ...(style.borderWidth !== undefined ? { borderWidth: clampNumber(style.borderWidth, 0, 4, 1) } : {}),
    ...(borderStyle ? { borderStyle } : {}),
    ...(style.paddingPx !== undefined ? { paddingPx: clampNumber(style.paddingPx, 0, 32, 8) } : {}),
    ...(style.marginTopPx !== undefined ? { marginTopPx: clampNumber(style.marginTopPx, 0, 32, 0) } : {}),
  };
  return Object.keys(clean).length > 0 ? clean : undefined;
}

/** Resolves a complete, safe UniversalInvoiceTemplateConfig merged with legacy top-level toggles. */
export function resolveUniversalConfig(design?: InvoiceDesign): UniversalInvoiceTemplateConfig {
  const defaults = createDefaultUniversalConfig(design);
  const src = design?.universal;
  if (!src) return defaults;

  const validOrder = Array.isArray(src.sectionOrder)
    ? [
        ...src.sectionOrder.filter((s): s is InvoiceSectionId => ALL_INVOICE_SECTIONS.includes(s)),
        ...ALL_INVOICE_SECTIONS.filter(s => !src.sectionOrder.includes(s)),
      ]
    : defaults.sectionOrder;

  const sections = { ...defaults.sections };
  for (const sec of ALL_INVOICE_SECTIONS) {
    const incoming = src.sections?.[sec];
    if (incoming) {
      sections[sec] = {
        visible: incoming.visible !== false,
        backgroundColor: sanitizeOptionalColor(incoming.backgroundColor),
        textColor: sanitizeOptionalColor(incoming.textColor),
        borderColor: sanitizeOptionalColor(incoming.borderColor),
        paddingPx: incoming.paddingPx !== undefined ? clampNumber(incoming.paddingPx, 0, 32, 0) : undefined,
        align: incoming.align === 'start' || incoming.align === 'center' || incoming.align === 'end' ? incoming.align : undefined,
        pageVisibility: incoming.pageVisibility === 'first' || incoming.pageVisibility === 'last' || incoming.pageVisibility === 'every'
          ? incoming.pageVisibility
          : defaults.sections[sec].pageVisibility,
      };
    }
  }

  const fields: Partial<Record<UniversalFieldId, UniversalFieldConfig>> = { ...defaults.fields };
  if (src.fields && typeof src.fields === 'object') {
    for (const meta of DESIGNER_FIELD_META) {
      const f = src.fields[meta.id];
      if (!f) continue;
      fields[meta.id] = {
        visible: f.visible !== false,
        ...(f.labelAr !== undefined ? { labelAr: sanitizeTemplateText(f.labelAr, 120) } : {}),
        ...(f.labelEn !== undefined ? { labelEn: sanitizeTemplateText(f.labelEn, 120) } : {}),
        ...(sanitizeDisplayRule(f.rules) ? { rules: sanitizeDisplayRule(f.rules) } : {}),
        ...(sanitizeStyleProps(f.style) ? { style: sanitizeStyleProps(f.style) } : {}),
      };
    }
  }
  // Keep top-level legacy flags synchronized if universal doesn't explicitly disagree
  if (design && src.fields?.storeLogo === undefined) {
    fields.storeLogo = { ...fields.storeLogo, visible: design.showLogo };
  }
  if (design && src.fields?.qrCode === undefined && design.showQr !== undefined) {
    fields.qrCode = { ...fields.qrCode, visible: Boolean(design.showQr) };
  }
  if (design && src.fields?.salesPerson === undefined) {
    fields.salesPerson = { ...fields.salesPerson, visible: design.showSalesPerson };
  }
  if (design && src.fields?.management === undefined) {
    fields.management = { ...fields.management, visible: design.showManagement };
  }
  if (design && src.fields?.previousBalance === undefined) {
    fields.previousBalance = { ...fields.previousBalance, visible: design.showPreviousBalance };
  }

  const rawCols = Array.isArray(src.table?.columns) ? src.table.columns : defaults.table.columns;
  const seenColIds = new Set<string>();
  const columns: UniversalTableColumnConfig[] = [];
  for (const col of rawCols.slice(0, MAX_TABLE_COLUMNS)) {
    if (!col || typeof col !== 'object' || !SAFE_COLUMN_FIELD_SET.has(col.field)) continue;
    const cat = SAFE_TABLE_COLUMN_CATALOG.find(c => c.field === col.field)!;
    const colId = (typeof col.id === 'string' && col.id.trim()) ? col.id.trim().slice(0, 40) : `col-${col.field}`;
    if (seenColIds.has(colId)) continue;
    seenColIds.add(colId);
    columns.push({
      id: colId,
      field: col.field,
      visible: col.visible !== false,
      labelAr: sanitizeTemplateText(col.labelAr, 60) || cat.defaultLabelAr,
      labelEn: sanitizeTemplateText(col.labelEn, 60) || cat.defaultLabelEn,
      widthPct: clampNumber(col.widthPct, 4, 60, cat.defaultWidthPct),
      align: col.align === 'start' || col.align === 'center' || col.align === 'end' ? col.align : cat.defaultAlign,
      bold: col.bold ?? cat.defaultBold,
    });
  }
  if (columns.length === 0) {
    columns.push(...createDefaultTableColumns());
  }

  const validZones = new Set<UniversalBlockZone>(['header', 'details', 'before_items', 'side_column', 'after_summary', 'footer']);
  const validKinds = new Set<UniversalBlockKind>(['text', 'field', 'image', 'divider', 'notice', 'static_qr']);
  const seenBlockIds = new Set<string>();
  const blocks: UniversalCustomBlock[] = [];
  for (const blk of (Array.isArray(src.blocks) ? src.blocks : []).slice(0, MAX_CUSTOM_BLOCKS)) {
    if (!blk || typeof blk !== 'object') continue;
    if (!validKinds.has(blk.kind) || !validZones.has(blk.zone)) continue;
    const bid = typeof blk.id === 'string' && blk.id.trim() ? blk.id.trim().slice(0, 48) : `blk-${blocks.length + 1}`;
    if (seenBlockIds.has(bid)) continue;
    seenBlockIds.add(bid);
    const safeFieldKey = blk.kind === 'field' && typeof blk.fieldKey === 'string' && SAFE_DYNAMIC_FIELD_KEYS.has(blk.fieldKey)
      ? blk.fieldKey
      : blk.kind === 'field'
        ? 'invoice.notes'
        : undefined;
    const safeImageData = blk.imageData && isSafeInvoiceImageData(blk.imageData) ? blk.imageData : undefined;
    const safeQrData = blk.qrImageData && isSafeInvoiceImageData(blk.qrImageData) ? blk.qrImageData : undefined;
    blocks.push({
      id: bid,
      kind: blk.kind,
      zone: blk.zone,
      visible: blk.visible !== false,
      width: blk.width === 'half' ? 'half' : 'full',
      labelAr: sanitizeTemplateText(blk.labelAr, 80) || 'عنصر مخصّص',
      labelEn: sanitizeTemplateText(blk.labelEn, 80) || 'Custom Element',
      ...(blk.textAr !== undefined ? { textAr: sanitizeTemplateText(blk.textAr, 600) } : {}),
      ...(blk.textEn !== undefined ? { textEn: sanitizeTemplateText(blk.textEn, 600) } : {}),
      ...(safeFieldKey ? { fieldKey: safeFieldKey } : {}),
      ...(safeImageData ? { imageData: safeImageData } : {}),
      ...(typeof blk.imageRef === 'string' && blk.imageRef.startsWith('logo:') ? { imageRef: blk.imageRef.slice(0, 32) } : {}),
      ...(blk.imageAlt !== undefined ? { imageAlt: sanitizeTemplateText(blk.imageAlt, 120) } : {}),
      ...(blk.imageWidthPx !== undefined ? { imageWidthPx: clampNumber(blk.imageWidthPx, 24, 340, 110) } : {}),
      ...(blk.imageHeightPx !== undefined ? { imageHeightPx: clampNumber(blk.imageHeightPx, 20, 220, 72) } : {}),
      ...(blk.qrValue !== undefined ? { qrValue: sanitizeTemplateText(blk.qrValue, 512) } : {}),
      ...(safeQrData ? { qrImageData: safeQrData } : {}),
      ...(sanitizeStyleProps(blk.style) ? { style: sanitizeStyleProps(blk.style) } : {}),
      ...(sanitizeDisplayRule(blk.rules) ? { rules: sanitizeDisplayRule(blk.rules) } : {}),
    });
  }

  return {
    typography: {
      headingFont: sanitizeFont(src.typography?.headingFont, defaults.typography.headingFont),
      bodyFont: sanitizeFont(src.typography?.bodyFont, defaults.typography.bodyFont),
      monoFont: sanitizeFont(src.typography?.monoFont, defaults.typography.monoFont),
      baseFontSize: clampNumber(src.typography?.baseFontSize, 10, 18, defaults.typography.baseFontSize),
      tableFontSize: clampNumber(src.typography?.tableFontSize, 10, 17, defaults.typography.tableFontSize),
    },
    colors: {
      accentColor: sanitizeColor(src.colors?.accentColor ?? design?.accentColor, defaults.colors.accentColor),
      partyBoxBg: sanitizeColor(src.colors?.partyBoxBg, defaults.colors.partyBoxBg),
      summaryMidBg: sanitizeColor(src.colors?.summaryMidBg, defaults.colors.summaryMidBg),
      borderColor: sanitizeColor(src.colors?.borderColor, defaults.colors.borderColor),
      textColor: sanitizeColor(src.colors?.textColor, defaults.colors.textColor),
      mutedColor: sanitizeColor(src.colors?.mutedColor, defaults.colors.mutedColor),
    },
    page: {
      paddingPx: clampNumber(src.page?.paddingPx, 12, 40, defaults.page.paddingPx),
      sectionGapPx: clampNumber(src.page?.sectionGapPx, 8, 32, defaults.page.sectionGapPx),
      logoSizePx: clampNumber(src.page?.logoSizePx, 36, 120, defaults.page.logoSizePx),
      qrSizePx: clampNumber(src.page?.qrSizePx, 56, 120, defaults.page.qrSizePx),
    },
    sectionOrder: validOrder,
    sections,
    fields,
    table: {
      wrapDescription: src.table?.wrapDescription !== false,
      showUnitInSubline: src.table?.showUnitInSubline !== false,
      repeatHeaderOnPages: src.table?.repeatHeaderOnPages !== false,
      stripedRows: Boolean(src.table?.stripedRows),
      headerBg: sanitizeColor(src.table?.headerBg, defaults.table.headerBg),
      headerText: sanitizeColor(src.table?.headerText, defaults.table.headerText),
      borderColor: sanitizeColor(src.table?.borderColor, defaults.table.borderColor),
      columns,
    },
    blocks,
  };
}

export interface DesignValidationResult {
  valid: boolean;
  design: InvoiceDesign;
  errors: string[];
  warnings: string[];
}

/**
 * Validates and sanitizes an InvoiceDesign before persistence or rendering.
 * Blocks unsafe image payloads, unknown bound field tokens, script/HTML injection,
 * and excessive column widths or asset sizes.
 */
export function validateAndSanitizeInvoiceDesign(raw: InvoiceDesign): DesignValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!raw || typeof raw !== 'object') {
    return { valid: false, design: raw, errors: ['بيانات تصميم الفاتورة غير صالحة.'], warnings };
  }

  // Reject unsafe image data explicitly before stripping
  if (raw.logo && raw.logo.trim() !== '' && !isSafeInvoiceImageData(raw.logo)) {
    errors.push('صورة الشعار غير صالحة أو تتجاوز الحد المسموح (1 ميجابايت، PNG/JPG/WebP فقط).');
  }
  if (raw.universal?.blocks) {
    for (const blk of raw.universal.blocks) {
      if (blk.imageData && !isSafeInvoiceImageData(blk.imageData)) {
        errors.push(`صورة العنصر «${blk.labelAr || blk.id}» غير صالحة أو تتجاوز الحد المسموح.`);
      }
      if (blk.kind === 'field' && blk.fieldKey && !SAFE_DYNAMIC_FIELD_KEYS.has(blk.fieldKey)) {
        errors.push(`الحقل الديناميكي «${blk.fieldKey}» غير مسموح به في القالب.`);
      }
    }
  }

  const universal = resolveUniversalConfig(raw);

  // Deduplicate assets cleanly into logoAssets
  const nextAssets: Record<string, string> = {};
  if (raw.logoAssets && typeof raw.logoAssets === 'object') {
    for (const [k, v] of Object.entries(raw.logoAssets)) {
      if (isSafeInvoiceImageData(v)) nextAssets[k] = v;
    }
  }
  if (raw.logo && isSafeInvoiceImageData(raw.logo)) {
    const key = hashLogoAsset(raw.logo);
    if (key) nextAssets[key] = raw.logo;
  }
  for (const blk of universal.blocks) {
    if (blk.imageData && isSafeInvoiceImageData(blk.imageData)) {
      const key = hashLogoAsset(blk.imageData);
      if (key) {
        nextAssets[key] = blk.imageData;
        blk.imageRef = key;
      }
    }
  }
  // Cap asset store size while keeping actively referenced assets
  const referencedKeys = new Set<string>();
  if (raw.logo && isSafeInvoiceImageData(raw.logo)) {
    const k = hashLogoAsset(raw.logo);
    if (k) referencedKeys.add(k);
  }
  universal.blocks.forEach(b => { if (b.imageRef) referencedKeys.add(b.imageRef); });
  const allAssetKeys = Object.keys(nextAssets);
  while (allAssetKeys.length > MAX_DESIGN_ASSETS) {
    const removableIdx = allAssetKeys.findIndex(k => !referencedKeys.has(k));
    const idx = removableIdx >= 0 ? removableIdx : 0;
    const [removed] = allAssetKeys.splice(idx, 1);
    if (removed) delete nextAssets[removed];
  }

  // Warn on table width overflow > 100%
  const visibleColumns = universal.table.columns.filter(c => c.visible);
  if (visibleColumns.length === 0) {
    errors.push('يجب إبقاء عمود واحد على الأقل ظاهرًا في جدول الأصناف.');
  }
  const widthSum = visibleColumns.reduce((sum, c) => sum + c.widthPct, 0);
  if (widthSum > 102) {
    warnings.push(`مجموع عروض أعمدة جدول الأصناف (${Math.round(widthSum)}%) يتجاوز عرض الورقة (100%) وسيتم تكييفه تلقائيًا.`);
  }

  // Warn if critical identification fields are hidden
  const hiddenCritical = CRITICAL_FIELD_IDS.filter(fid => universal.fields[fid]?.visible === false);
  if (hiddenCritical.length > 0) {
    warnings.push(`تم إخفاء ${hiddenCritical.length} من بيانات التمييز الأساسية في الفاتورة.`);
  }

  const sanitizedLabels: InvoiceDesign['labels'] = {};
  if (raw.labels && typeof raw.labels === 'object') {
    for (const [k, v] of Object.entries(raw.labels)) {
      if (typeof v === 'string') {
        (sanitizedLabels as Record<string, string>)[k] = sanitizeTemplateText(v, 120);
      }
    }
  }

  const sanitizedCustomFields = (raw.customFields || []).slice(0, MAX_CUSTOM_FIELDS).map(cf => ({
    labelAr: sanitizeTemplateText(cf?.labelAr, 80),
    labelEn: sanitizeTemplateText(cf?.labelEn, 80),
    value: sanitizeTemplateText(cf?.value, 240),
  }));

  const sanitizedDesign: InvoiceDesign = {
    ...raw,
    templateId: 'standard',
    schemaVersion: INVOICE_DESIGN_SCHEMA_VERSION,
    renderer: raw.renderer === 'spreadsheet' ? 'spreadsheet' : 'universal',
    accentColor: universal.colors.accentColor,
    logo: raw.logo && isSafeInvoiceImageData(raw.logo) ? raw.logo : '',
    showLogo: universal.fields.storeLogo?.visible !== false,
    showQr: universal.fields.qrCode?.visible === true,
    showSalesPerson: universal.fields.salesPerson?.visible !== false,
    showManagement: universal.fields.management?.visible !== false,
    showPreviousBalance: universal.fields.previousBalance?.visible !== false,
    managementName: sanitizeTemplateText(raw.managementName, 120),
    customField1: {
      labelAr: sanitizeTemplateText(raw.customField1?.labelAr, 80),
      labelEn: sanitizeTemplateText(raw.customField1?.labelEn, 80),
      value: sanitizeTemplateText(raw.customField1?.value, 240),
    },
    customField2: {
      labelAr: sanitizeTemplateText(raw.customField2?.labelAr, 80),
      labelEn: sanitizeTemplateText(raw.customField2?.labelEn, 80),
      value: sanitizeTemplateText(raw.customField2?.value, 240),
    },
    customFields: sanitizedCustomFields,
    footerTextAr: sanitizeTemplateText(raw.footerTextAr, 500),
    footerTextEn: sanitizeTemplateText(raw.footerTextEn, 500),
    thankYouAr: sanitizeTemplateText(raw.thankYouAr, 240),
    thankYouEn: sanitizeTemplateText(raw.thankYouEn, 240),
    labels: sanitizedLabels,
    universal,
    ...(Object.keys(nextAssets).length > 0 ? { logoAssets: nextAssets } : {}),
  };

  return {
    valid: errors.length === 0,
    design: sanitizedDesign,
    errors,
    warnings,
  };
}

/** Creates a lightweight rollback revision entry (deduplicating inline images via imageRef). */
export function createDesignRevision(
  design: InvoiceDesign,
  savedBy?: string,
  note?: string,
): InvoiceDesignRevision {
  const { history: _h, logoAssets: _a, legacyBackup: _b, ...rest } = design;
  void _h; void _a; void _b;
  const compactUniversal = rest.universal
    ? {
        ...rest.universal,
        blocks: rest.universal.blocks.map(b =>
          b.imageRef ? { ...b, imageData: undefined } : b,
        ),
      }
    : undefined;
  return {
    version: design.version || 1,
    savedAt: design.updatedAt || new Date().toISOString(),
    savedBy: design.updatedBy || savedBy,
    renderer: design.renderer === 'spreadsheet' ? 'spreadsheet' : 'universal',
    ...(note ? { note } : {}),
    snapshot: structuredClone({
      ...rest,
      ...(compactUniversal ? { universal: compactUniversal } : {}),
    }),
  };
}

/** Restores a revision into an editable draft while rehydrating image assets from logoAssets. */
export function restoreRevisionIntoDraft(
  currentDesign: InvoiceDesign,
  revision: InvoiceDesignRevision,
): InvoiceDesign {
  const assets = currentDesign.logoAssets || {};
  const snap = structuredClone(revision.snapshot);
  if (snap.universal?.blocks) {
    snap.universal.blocks = snap.universal.blocks.map(b => ({
      ...b,
      imageData: b.imageData || (b.imageRef ? assets[b.imageRef] : undefined),
    }));
  }
  return {
    ...snap,
    version: currentDesign.version,
    logoAssets: currentDesign.logoAssets,
    history: currentDesign.history,
    legacyBackup: currentDesign.legacyBackup,
  };
}

/** Computes concise bilingual human-readable diff lines between two designs. */
export function buildDesignDiffSummary(before: InvoiceDesign, after: InvoiceDesign, isRTL: boolean): string[] {
  const diffs: string[] = [];
  const u1 = resolveUniversalConfig(before);
  const u2 = resolveUniversalConfig(after);

  if ((before.renderer || 'universal') !== (after.renderer || 'universal')) {
    diffs.push(
      isRTL
        ? `نمط القالب: ${before.renderer === 'spreadsheet' ? 'توافق جدولي' : 'موحد A4'} ← ${after.renderer === 'spreadsheet' ? 'توافق جدولي' : 'موحد A4'}`
        : `Template mode: ${before.renderer || 'universal'} -> ${after.renderer || 'universal'}`,
    );
  }
  if (u1.colors.accentColor !== u2.colors.accentColor) {
    diffs.push(
      isRTL
        ? `اللون الأساسي: ${u1.colors.accentColor} ← ${u2.colors.accentColor}`
        : `Accent color: ${u1.colors.accentColor} -> ${u2.colors.accentColor}`,
    );
  }
  if ((before.logo || '') !== (after.logo || '')) {
    diffs.push(isRTL ? 'تم تعديل شعار المنشأة' : 'Company logo updated');
  }
  if (u1.sectionOrder.join(',') !== u2.sectionOrder.join(',')) {
    diffs.push(isRTL ? 'تم تغيير ترتيب أقسام الفاتورة' : 'Invoice section order changed');
  }
  const hiddenSecDiff = ALL_INVOICE_SECTIONS.filter(s => u1.sections[s].visible !== u2.sections[s].visible);
  if (hiddenSecDiff.length > 0) {
    diffs.push(
      isRTL
        ? `إظهار/إخفاء الأقسام: ${hiddenSecDiff.join('، ')}`
        : `Section visibility changed: ${hiddenSecDiff.join(', ')}`,
    );
  }
  // Field visibility or label differences
  const fieldChanges: string[] = [];
  for (const meta of DESIGNER_FIELD_META) {
    const f1 = u1.fields[meta.id];
    const f2 = u2.fields[meta.id];
    if ((f1?.visible !== false) !== (f2?.visible !== false) || (f1?.labelAr || '') !== (f2?.labelAr || '') || (f1?.labelEn || '') !== (f2?.labelEn || '')) {
      fieldChanges.push(isRTL ? meta.labelAr : meta.labelEn);
    }
  }
  if (fieldChanges.length > 0) {
    diffs.push(
      isRTL
        ? `تعديلات الحقول (${fieldChanges.length}): ${fieldChanges.slice(0, 4).join('، ')}${fieldChanges.length > 4 ? '…' : ''}`
        : `Field edits (${fieldChanges.length}): ${fieldChanges.slice(0, 4).join(', ')}${fieldChanges.length > 4 ? '…' : ''}`,
    );
  }
  // Column diffs
  if (JSON.stringify(u1.table.columns) !== JSON.stringify(u2.table.columns)) {
    const vis1 = u1.table.columns.filter(c => c.visible).length;
    const vis2 = u2.table.columns.filter(c => c.visible).length;
    diffs.push(
      isRTL
        ? `جدول الأصناف: تم تعديل الأعمدة (${vis1} ← ${vis2} أعمدة ظاهرة)`
        : `Items table columns changed (${vis1} -> ${vis2} visible)`,
    );
  }
  // Custom blocks diffs
  if (JSON.stringify(u1.blocks) !== JSON.stringify(u2.blocks)) {
    diffs.push(
      isRTL
        ? `العناصر المخصّصة (صور/نصوص/حقول/ختم): ${u1.blocks.length} ← ${u2.blocks.length}`
        : `Custom elements (images/text/fields/stamps): ${u1.blocks.length} -> ${u2.blocks.length}`,
    );
  }
  if ((before.thankYouAr || '') !== (after.thankYouAr || '') || (before.thankYouEn || '') !== (after.thankYouEn || '')) {
    diffs.push(isRTL ? 'تم تعديل رسالة الشكر' : 'Thank-you message updated');
  }
  if ((before.footerTextAr || '') !== (after.footerTextAr || '') || (before.footerTextEn || '') !== (after.footerTextEn || '')) {
    diffs.push(isRTL ? 'تم تعديل نص التذييل / الشروط' : 'Footer / terms text updated');
  }
  if (JSON.stringify(before.labels || {}) !== JSON.stringify(after.labels || {})) {
    diffs.push(isRTL ? 'تم تعديل مسميات الحقول المترجمة' : 'Localized label overrides changed');
  }
  if (JSON.stringify(before.spreadsheet || null) !== JSON.stringify(after.spreadsheet || null)) {
    diffs.push(isRTL ? 'تم تعديل ورقة وضع التوافق الجدولي' : 'Compatibility spreadsheet layout modified');
  }
  return diffs;
}

/** Evaluates safe conditional display rules for a field or custom block. */
export function matchesDisplayRule(
  rules: UniversalDisplayRule | undefined,
  type: InvoiceType,
  isRTL: boolean,
  pageInfo?: { isFirstPage: boolean; isLastPage: boolean },
): boolean {
  if (!rules) return true;
  if (rules.languages === 'ar' && !isRTL) return false;
  if (rules.languages === 'en' && isRTL) return false;
  if (rules.documentTypes && rules.documentTypes.length > 0 && !rules.documentTypes.includes(type)) {
    return false;
  }
  if (pageInfo && rules.pageVisibility) {
    if (rules.pageVisibility === 'first' && !pageInfo.isFirstPage) return false;
    if (rules.pageVisibility === 'last' && !pageInfo.isLastPage) return false;
  }
  return true;
}

/** Resolves a read-only allowlisted dynamic field key into its formatted display string. */
export function resolveDynamicFieldValue(
  fieldKey: string,
  invoice: NormalizedInvoice,
  company: CompanySettings,
  design: InvoiceDesign,
  isRTL: boolean,
): string {
  if (!SAFE_DYNAMIC_FIELD_KEYS.has(fieldKey)) return '';
  const snapCompany = invoice.companySnapshot;
  const currency = snapCompany?.currencySymbol ?? company.currencySymbol ?? '';
  const money = (v: number) => formatMoney(v, currency);
  const party = invoice.party;
  const totals = invoice.totals;
  const payments = invoice.payments;

  switch (fieldKey) {
    case 'company.name':
      return isRTL
        ? (snapCompany?.nameAr || snapCompany?.name || company.nameAr || company.name || '')
        : (snapCompany?.name || snapCompany?.nameAr || company.name || company.nameAr || '');
    case 'company.address':
      return snapCompany?.address ?? company.address ?? '';
    case 'company.phone':
      return snapCompany?.phone ?? company.phone ?? '';
    case 'company.email':
      return snapCompany?.email ?? company.email ?? '';
    case 'company.cr':
      return snapCompany?.commercialRegistration ?? company.commercialRegistration ?? '';
    case 'company.taxId':
      return snapCompany?.taxId ?? company.taxId ?? '';
    case 'invoice.number':
      return invoice.invoiceNumber || '';
    case 'invoice.dateTime':
      return formatInvoiceDateTime(invoice, isRTL);
    case 'invoice.dueDate':
      return invoice.dueDate ? invoice.dueDate.replace(/-/g, '/') : '';
    case 'invoice.branch':
      return isRTL
        ? (invoice.branchNameAr || invoice.branchName || '')
        : (invoice.branchName || invoice.branchNameAr || '');
    case 'invoice.warehouse':
      return isRTL
        ? (invoice.warehouseNameAr || invoice.warehouseName || '')
        : (invoice.warehouseName || invoice.warehouseNameAr || '');
    case 'invoice.seller':
      return invoice.createdBy || '';
    case 'invoice.management':
      return design.managementName || '';
    case 'invoice.originalNumber':
      return invoice.originalInvoiceNumber || '';
    case 'party.name':
      return isRTL
        ? (party?.nameAr || party?.name || invoice.partyName || '')
        : (party?.name || party?.nameAr || invoice.partyName || '');
    case 'party.code':
      return party?.code || '';
    case 'party.phone':
      return party?.phone || '';
    case 'party.address':
      return party?.address || '';
    case 'party.taxId':
      return party?.taxId || '';
    case 'totals.subtotal':
      return money(totals?.grossSubtotal ?? invoice.subtotal);
    case 'totals.discount':
      return money(totals?.totalDiscount ?? invoice.discount);
    case 'totals.shipping':
      return money(totals?.shippingCost ?? 0);
    case 'totals.taxAmount':
      return money(totals?.taxAmount ?? invoice.taxAmount ?? 0);
    case 'totals.netTotal':
      return money(totals?.total ?? invoice.total);
    case 'payments.paidAtIssue':
      return money(payments?.paidAtIssue ?? invoice.paid);
    case 'payments.invoiceRemaining':
      return money(payments?.invoiceRemaining ?? invoice.effectiveRemaining ?? 0);
    case 'payments.previousBalance':
      return payments?.previousBalanceKnown && payments.previousBalance !== null
        ? money(payments.previousBalance)
        : '';
    case 'payments.totalBalanceDue':
      return money(payments?.totalBalanceDue ?? invoice.netAmount ?? invoice.total);
    case 'invoice.notes':
      return invoice.notes || '';
    case 'invoice.publicLink':
      return `https://fatora.app/i/${invoice.invoiceNumber || 'PREVIEW'}`;
    default:
      return '';
  }
}

export type DesignerSamplePreset = 'reference' | 'walkin' | 'credit_favor' | 'long';

/** Builds rich offline sample NormalizedInvoice data for live designer preview & watermarked PDF testing. */
export function createDesignerSampleInvoice(
  company: CompanySettings,
  type: InvoiceType,
  preset: DesignerSamplePreset,
  isRTL: boolean,
  qrImageData?: string,
): NormalizedInvoice {
  const companySnapshot = {
    name: company.name || 'Al-Madar Modern Trading Co.',
    nameAr: company.nameAr || 'شركة المدار للتجارة الحديثة',
    address: company.address || (isRTL ? 'الرياض — حي العليا، طريق الملك فهد' : 'Riyadh — Al-Olaya, King Fahd Rd'),
    phone: company.phone || '0114829000',
    email: company.email || 'info@company.local',
    commercialRegistration: company.commercialRegistration || '1010482910',
    taxId: company.taxId || '310482910400003',
    currency: company.currency || 'SAR',
    currencySymbol: company.currencySymbol || (isRTL ? 'ر.س' : 'SAR'),
  };

  const baseItems: NormalizedInvoice['items'] = [
    {
      itemId: 'item-1',
      code: 'PRD-1042',
      barcode: 'PRD-1042',
      itemName: 'All-in-One Touchscreen POS Terminal',
      itemNameAr: 'جهاز نقطة بيع متكامل بشاشة لمس',
      unit: isRTL ? 'جهاز' : 'Device',
      unitDetail: isRTL ? 'ضمان سنتين' : '2-Year Warranty',
      quantity: 2,
      unitPrice: 3200,
      discount: 400,
      taxRate: 0.15,
      taxAmount: 900,
      total: 6000,
      batchNumber: 'B-2612',
      expiryDate: '2028-12-31',
    },
    {
      itemId: 'item-2',
      code: 'PRD-2085',
      barcode: 'PRD-2085',
      itemName: 'High-Speed Thermal Receipt Printer (80mm)',
      itemNameAr: 'طابعة فواتير حرارية سريعة (80 مم)',
      unit: isRTL ? 'قطعة' : 'Pcs',
      unitDetail: 'USB + LAN',
      quantity: 3,
      unitPrice: 650,
      discount: 0,
      taxRate: 0.15,
      taxAmount: 292.5,
      total: 1950,
    },
    {
      itemId: 'item-3',
      code: 'SUP-0410',
      barcode: 'SUP-0410',
      itemName: 'Thermal Paper Rolls (Box of 50)',
      itemNameAr: 'رول ورق حراري للفواتير (كرتون 50 حبة)',
      unit: isRTL ? 'كرتون' : 'Box',
      quantity: 10,
      unitPrice: 120,
      discount: 100,
      taxRate: 0.15,
      taxAmount: 165,
      total: 1100,
    },
    {
      itemId: 'item-4',
      code: 'SRV-9001',
      barcode: 'SRV-9001',
      itemName: 'Installation, Setup & Staff Training',
      itemNameAr: 'خدمة التركيب والربط وتدريب فريق العمل',
      unit: isRTL ? 'خدمة' : 'Service',
      quantity: 1,
      unitPrice: 950,
      discount: 0,
      taxRate: 0.15,
      taxAmount: 142.5,
      total: 950,
    },
  ];

  const items = preset === 'long'
    ? Array.from({ length: 18 }, (_, i) => {
        const src = baseItems[i % baseItems.length];
        return {
          ...src,
          itemId: `item-${i + 1}`,
          code: `PRD-${1001 + i}`,
          itemName: `${src.itemName} #${i + 1}`,
          itemNameAr: `${src.itemNameAr} #${i + 1}`,
          quantity: (i % 3) + 1,
          unitPrice: 250 + (i % 4) * 50,
          discount: i % 3 === 0 ? 25 : 0,
          total: ((i % 3) + 1) * (250 + (i % 4) * 50) - (i % 3 === 0 ? 25 : 0),
        };
      })
    : baseItems;

  const grossSubtotal = preset === 'long'
    ? items.reduce((s, it) => s + it.quantity * it.unitPrice, 0)
    : 10500;
  const totalDiscount = preset === 'long'
    ? items.reduce((s, it) => s + (it.discount || 0), 0)
    : 500;
  const taxableAmount = grossSubtotal - totalDiscount;
  const taxRate = 0.15;
  const taxAmount = Math.round(taxableAmount * taxRate * 100) / 100;
  const total = Math.round((taxableAmount + taxAmount) * 100) / 100;

  const isPurchase = type === 'purchase';
  const isReturn = type === 'return';
  const isExchange = type === 'exchange';
  const isWalkIn = preset === 'walkin' && !isPurchase;

  const paidAtIssue = isWalkIn ? total : isReturn ? 0 : 5000;
  const advanceApplied = !isWalkIn && !isReturn && !isExchange && preset === 'reference' ? 1500 : 0;
  const invoiceRemaining = Math.max(0, Math.round((total - paidAtIssue - advanceApplied) * 100) / 100);
  const previousBalance = isWalkIn ? null : preset === 'credit_favor' ? -12000 : 2300;
  const totalBalanceDue = previousBalance === null
    ? invoiceRemaining
    : Math.round((invoiceRemaining + previousBalance) * 100) / 100;

  const docNumber = isPurchase
    ? 'PUR-2026-0102'
    : isReturn
      ? 'RET-2026-0018'
      : isExchange
        ? 'EXC-2026-0009'
        : 'INV-2026-0418';

  return {
    id: `preview-${type}-${preset}`,
    type,
    mode: 'original',
    lifecycleStatus: 'posted',
    invoiceNumber: docNumber,
    originalInvoiceNumber: isReturn || isExchange ? 'INV-2026-0418' : undefined,
    partyName: isPurchase
      ? (isRTL ? 'شركة الخليج لتوريد الإلكترونيات' : 'Gulf Electronics Supply Co.')
      : isWalkIn
        ? (isRTL ? 'عميل نقدي' : 'Walk-in Customer')
        : (isRTL ? 'مؤسسة الأفق للخدمات والتجهيزات' : 'Al-Ufuq Services & Supplies Est.'),
    createdBy: isRTL ? 'خالد السبيعي' : 'Khaled Al-Subaie',
    createdAt: '2026-12-14T10:30:00.000Z',
    businessDate: '2026-12-14',
    dueDate: isWalkIn || isReturn ? undefined : '2027-01-13',
    branchName: 'Main Branch',
    branchNameAr: 'الفرع الرئيسي',
    warehouseName: 'Main Warehouse',
    warehouseNameAr: 'المخزن الرئيسي',
    companySnapshot,
    party: isPurchase
      ? {
          kind: 'supplier',
          id: 'sup-preview',
          code: 'SUP-301',
          name: 'Gulf Electronics Supply Co.',
          nameAr: 'شركة الخليج لتوريد الإلكترونيات',
          phone: '0112233445',
          address: isRTL ? 'الدمام — المنطقة الصناعية الثانية' : 'Dammam — 2nd Industrial City',
          taxId: '310998877600003',
        }
      : isWalkIn
        ? {
            kind: 'walk_in',
            id: null,
            name: isRTL ? 'عميل نقدي' : 'Walk-in Customer',
          }
        : {
            kind: 'customer',
            id: 'cust-preview',
            code: 'CUST-1042',
            name: 'Al-Ufuq Services & Supplies Est.',
            nameAr: 'مؤسسة الأفق للخدمات والتجهيزات',
            phone: '0554128900',
            address: isRTL ? 'جدة — حي الروضة، شارع الأمير سلطان' : 'Jeddah — Al-Rawdah, Prince Sultan St',
            taxId: '300194827100003',
          },
    items,
    subtotal: grossSubtotal,
    discount: totalDiscount,
    taxRate,
    taxAmount,
    pricesIncludeVat: false,
    extraCharges: [],
    total,
    paid: paidAtIssue,
    downPayment: paidAtIssue,
    previousBalance: previousBalance ?? 0,
    effectiveRemaining: invoiceRemaining,
    netAmount: totalBalanceDue,
    notes: isRTL ? 'البضاعة المباعة تُرد وتُستبدل خلال 14 يومًا بأصل الفاتورة.' : 'Goods can be returned or exchanged within 14 days with original invoice.',
    qrImageData,
    totals: {
      grossSubtotal,
      lineDiscount: totalDiscount,
      invoiceDiscount: 0,
      totalDiscount,
      taxableAmount,
      taxRate,
      taxAmount,
      pricesIncludeVat: false,
      extraCharges: [],
      shippingCost: isPurchase ? 250 : 0,
      total: isPurchase ? total + 250 : total,
    },
    payments: {
      paymentMethod: isWalkIn ? 'cash' : 'credit',
      paymentStatus: invoiceRemaining <= 0.005 ? 'paid' : paidAtIssue > 0 ? 'partial' : 'credit',
      tenderedAmount: isWalkIn ? total + 100 : paidAtIssue,
      changeAmount: isWalkIn ? 100 : 0,
      paidAtIssue,
      advanceApplied,
      advanceIncludedInPreviousBalance: false,
      subsequentDirectCollections: 0,
      voucherAllocated: 0,
      totalPaidAll: paidAtIssue + advanceApplied,
      adjustmentsCredit: 0,
      invoiceRemaining,
      previousBalance,
      previousBalanceKnown: previousBalance !== null,
      previousBalanceDirection: previousBalance === null ? 'zero' : previousBalance > 0.005 ? 'debit' : previousBalance < -0.005 ? 'credit' : 'zero',
      totalBalanceDue,
      totalBalanceDirection: totalBalanceDue > 0.005 ? 'debit' : totalBalanceDue < -0.005 ? 'credit' : 'zero',
      tendersAtIssue: paidAtIssue > 0
        ? [{ id: 'tnd-1', kind: 'issue', method: 'cash', accountName: isRTL ? 'الخزينة الرئيسية' : 'Main Safe', amount: paidAtIssue, date: '2026-12-14T10:30:00.000Z' }]
        : [],
      subsequentPayments: [],
    },
    ...(isReturn
      ? {
          returnDetails: {
            refundedCash: 1000,
            creditedToAccount: Math.max(0, total - 1000),
            originalInvoiceNumber: 'INV-2026-0418',
          },
        }
      : {}),
    ...(isExchange
      ? {
          exchangeDetails: {
            returnedItems: [baseItems[1]],
            replacementItems: [baseItems[0]],
            returnedTotal: 1950,
            replacementTotal: 6000,
            returnedTaxAmount: 292.5,
            replacementTaxAmount: 900,
            priceDifference: 4050,
            paidOrRefunded: 2050,
            returnWarehouseName: isRTL ? 'المخزن الرئيسي' : 'Main Warehouse',
            replacementWarehouseName: isRTL ? 'المخزن الرئيسي' : 'Main Warehouse',
          },
        }
      : {}),
  };
}
