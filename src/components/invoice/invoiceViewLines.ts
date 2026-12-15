// ============================================================
// Fatora ERP - طبقة عرض الفاتورة الموحّدة (Invoice Presentation Model)
// ------------------------------------------------------------
// تحوّل NormalizedInvoice إلى نصوص وسطور موحّدة تُستهلك مباشرة من:
//   1) InvoiceUniversalDocument (معاينة الشاشة)
//   2) invoicePrint (طباعة HTML / A4)
//   3) invoicePdf (ملف PDF المحلي بدون إنترنت)
// يضمن التطابق الحرفي والرقمي 100% بين الشاشة والورق وPDF.
// ============================================================

import type {
  CompanySettings,
  InvoiceDesign,
  InvoiceSectionId,
  InvoiceType,
  PaymentMethod,
  UniversalBlockKind,
  UniversalBlockZone,
  UniversalDisplayRule,
  UniversalFieldId,
  UniversalInvoiceTemplateConfig,
  UniversalStyleProps,
  UniversalTableColumnField,
} from '@/types';
import {
  describeInvoicePaymentSummary,
  ensureUnifiedInvoice,
  formatAmountNumber,
  formatInvoiceDateTime,
  formatMoney,
  invoiceLabel,
  invoiceTitle,
  isSafeInvoiceImageData,
  type NormalizedInvoice,
} from './invoiceModel';
import { paginateInvoiceDocument, type InvoicePaginationResult, type PaginatedInvoiceRow } from './invoicePagination';
import {
  matchesDisplayRule,
  resolveDynamicFieldValue,
  resolveUniversalConfig,
} from './invoiceDesignSchema';

export interface SummaryRowVM {
  id: string;
  fieldId?: UniversalFieldId;
  label: string;
  value: string;
  tone?: 'default' | 'muted' | 'success' | 'primary' | 'danger';
  bold?: boolean;
  dividerBefore?: boolean;
}

export interface InvoiceBannerVM {
  kind: 'statement' | 'reversed' | 'draft' | 'legacy';
  title: string;
  detail?: string;
}

export interface ResolvedTableColumnVM {
  id: string;
  field: UniversalTableColumnField;
  label: string;
  widthPct: number;
  normalizedWidthPct: number;
  align: 'start' | 'center' | 'end';
  bold?: boolean;
}

export interface ResolvedCustomBlockVM {
  id: string;
  kind: UniversalBlockKind;
  zone: UniversalBlockZone;
  width: 'full' | 'half';
  label: string;
  text: string;
  fieldKey?: string;
  imageData?: string;
  imageAlt?: string;
  imageWidthPx: number;
  imageHeightPx: number;
  qrImageData?: string;
  qrValue?: string;
  style?: UniversalStyleProps;
  rules?: UniversalDisplayRule;
}

export interface BuildInvoiceViewModelOptions {
  watermarkText?: string;
}

export interface InvoiceViewModel {
  isRTL: boolean;
  dir: 'rtl' | 'ltr';
  accentColor: string;
  currencySymbol: string;
  watermarkText?: string;
  universal: UniversalInvoiceTemplateConfig;
  sectionOrder: InvoiceSectionId[];
  fieldVisible: Record<UniversalFieldId, boolean>;
  activeColumns: ResolvedTableColumnVM[];
  customBlocksByZone: Record<UniversalBlockZone, ResolvedCustomBlockVM[]>;
  titleBadge: string;
  invoiceNumber: string;
  paymentSummaryLine: string;
  company: {
    name: string;
    addressPhoneLine: string;
    crLabel?: string;
    crValue?: string;
    taxLabel?: string;
    taxValue?: string;
    logo?: string;
  };
  qrImageData?: string;
  qrPendingNotice?: string;
  banners: InvoiceBannerVM[];
  partyBox: {
    heading: string;
    code?: string;
    name: string;
    addressPhoneLine?: string;
    taxLineLabel?: string;
    taxLineValue?: string;
  };
  issueBox: {
    heading: string;
    branchLabel?: string;
    rows: Array<{ fieldId?: UniversalFieldId; label: string; value: string; mono?: boolean }>;
  };
  tableHeaders: {
    index: string;
    code: string;
    description: string;
    qty: string;
    unitPrice: string;
    discount: string;
    total: string;
  };
  exchangeReturnedSection?: {
    heading: string;
    warehouseLabel?: string;
    rows: Array<{ index: number; code: string; name: string; qty: string; unitPrice: string; total: string }>;
    subtotalLabel: string;
    subtotalValue: string;
  };
  replacementTableHeading?: string;
  pagination: InvoicePaginationResult;
  summaryTopRows: SummaryRowVM[];
  netInvoiceRow: { label: string; value: string };
  summaryMiddleRows: SummaryRowVM[];
  finalBar: {
    title: string;
    subtitle: string;
    value: string;
    isCreditInPartyFavor: boolean;
  };
  tendersCard?: {
    heading: string;
    rows: Array<{ label: string; value: string }>;
    tenderedLine?: { label: string; value: string };
    changeLine?: { label: string; value: string };
  };
  subsequentPaymentsCard?: {
    heading: string;
    rows: Array<{ label: string; date: string; value: string }>;
  };
  adjustmentsCard?: {
    heading: string;
    rows: Array<{ title: string; detail: string; value: string }>;
  };
  notesCard?: {
    heading: string;
    lines: string[];
  };
  footer: {
    thankYou: string;
    issuedByFatora: string;
    pageLabel: (pageNumber: number, totalPages: number) => string;
  };
}

/** Shared formatter for any allowlisted item table column across Screen, Print HTML, and Offline PDF. */
export function resolveItemColumnCell(
  col: ResolvedTableColumnVM,
  row: PaginatedInvoiceRow,
  isRTL: boolean,
): { text: string; subline?: string; mono?: boolean; forceLtr?: boolean; muted?: boolean; bold?: boolean } {
  const item = row.item;
  switch (col.field) {
    case 'index':
      return { text: String(row.index), forceLtr: true, muted: true };
    case 'code':
      return { text: item.code || item.itemId || '', mono: true, forceLtr: true };
    case 'description':
      return {
        text: isRTL ? (item.itemNameAr || item.itemName) : item.itemName,
        subline: row.subline || undefined,
      };
    case 'unit':
      return { text: item.unit || '—' };
    case 'qty':
      return { text: String(item.quantity), forceLtr: true };
    case 'unitPrice':
      return { text: formatAmountNumber(item.unitPrice), forceLtr: true };
    case 'discount':
      return { text: formatAmountNumber(item.discount || 0), forceLtr: true, muted: true };
    case 'taxRate': {
      const rate = typeof item.taxRate === 'number' ? Math.round(item.taxRate * 10000) / 100 : 0;
      return { text: `${rate}%`, forceLtr: true, muted: true };
    }
    case 'taxAmount':
      return { text: formatAmountNumber(item.taxAmount || 0), forceLtr: true };
    case 'batchExpiry': {
      const parts = [item.batchNumber, item.expiryDate].filter(Boolean);
      return { text: parts.length > 0 ? parts.join(' / ') : '—', mono: true, forceLtr: true, muted: parts.length === 0 };
    }
    case 'total':
      return { text: formatAmountNumber(item.total), forceLtr: true, bold: col.bold !== false };
    default:
      return { text: '' };
  }
}

const METHOD_NAMES: Record<PaymentMethod, { ar: string; en: string }> = {
  cash: { ar: 'نقدي', en: 'Cash' },
  card: { ar: 'بطاقة', en: 'Card' },
  wallet: { ar: 'محفظة إلكترونية', en: 'Wallet' },
  credit: { ar: 'آجل', en: 'Credit' },
  installment: { ar: 'تقسيط', en: 'Installment' },
};

function resolveAccentColor(design: InvoiceDesign): string {
  const raw = (design.accentColor || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(raw) && raw.toUpperCase() !== '#4A86E8' && raw.toUpperCase() !== '#00355F') {
    return raw;
  }
  return '#00377D';
}

export function buildInvoiceViewModel(
  rawInvoice: NormalizedInvoice,
  company: CompanySettings,
  design: InvoiceDesign,
  type: InvoiceType,
  isRTL: boolean,
  options?: BuildInvoiceViewModelOptions,
): InvoiceViewModel {
  const invoice = ensureUnifiedInvoice(rawInvoice, type);
  const universal = resolveUniversalConfig(design);
  const snapCompany = invoice.companySnapshot;
  const currencySymbol = snapCompany?.currencySymbol ?? company.currencySymbol ?? '';
  const money = (v: number) => formatMoney(v, currencySymbol);
  const absMoney = (v: number) => formatMoney(Math.abs(v), currencySymbol);
  const accentColor = universal.colors.accentColor || resolveAccentColor(design);

  const isFieldEnabled = (fid: UniversalFieldId): boolean => {
    const cfg = universal.fields[fid];
    if (cfg && cfg.visible === false) return false;
    return matchesDisplayRule(cfg?.rules, type, isRTL);
  };

  const fieldLabel = (fid: UniversalFieldId, fallback: string): string => {
    const cfg = universal.fields[fid];
    const custom = isRTL ? cfg?.labelAr?.trim() : cfg?.labelEn?.trim();
    return custom || fallback;
  };

  const fieldVisible: Record<UniversalFieldId, boolean> = {
    storeLogo: isFieldEnabled('storeLogo') && design.showLogo !== false,
    storeName: isFieldEnabled('storeName'),
    storeAddressPhone: isFieldEnabled('storeAddressPhone'),
    storeCr: isFieldEnabled('storeCr'),
    storeTaxId: isFieldEnabled('storeTaxId'),
    docBadge: isFieldEnabled('docBadge'),
    docNumber: isFieldEnabled('docNumber'),
    paymentSummary: isFieldEnabled('paymentSummary'),
    qrCode: isFieldEnabled('qrCode') && design.showQr !== false,
    partyBox: isFieldEnabled('partyBox'),
    partyCode: isFieldEnabled('partyCode'),
    partyAddressPhone: isFieldEnabled('partyAddressPhone'),
    partyTaxId: isFieldEnabled('partyTaxId'),
    issueBox: isFieldEnabled('issueBox'),
    branch: isFieldEnabled('branch'),
    dateTime: isFieldEnabled('dateTime'),
    dueDate: isFieldEnabled('dueDate'),
    originalInvoice: isFieldEnabled('originalInvoice'),
    warehouse: isFieldEnabled('warehouse'),
    salesPerson: isFieldEnabled('salesPerson') && design.showSalesPerson !== false,
    management: isFieldEnabled('management') && design.showManagement !== false,
    subtotal: isFieldEnabled('subtotal'),
    discount: isFieldEnabled('discount'),
    shipping: isFieldEnabled('shipping'),
    extraCharges: isFieldEnabled('extraCharges'),
    vat: isFieldEnabled('vat'),
    netInvoice: isFieldEnabled('netInvoice'),
    paidAtIssue: isFieldEnabled('paidAtIssue'),
    advanceApplied: isFieldEnabled('advanceApplied'),
    invoiceRemaining: isFieldEnabled('invoiceRemaining'),
    previousBalance: isFieldEnabled('previousBalance') && design.showPreviousBalance !== false,
    finalBar: isFieldEnabled('finalBar'),
    tendersCard: isFieldEnabled('tendersCard'),
    notesCard: isFieldEnabled('notesCard'),
    thankYou: isFieldEnabled('thankYou'),
    pageNumbers: isFieldEnabled('pageNumbers'),
    fatoraBrand: true, // Protected Fatora brand attribution (§2 & §8)
  };

  const compName = isRTL
    ? (snapCompany?.nameAr || snapCompany?.name || company.nameAr || company.name || '')
    : (snapCompany?.name || snapCompany?.nameAr || company.name || company.nameAr || '');
  const compAddress = snapCompany?.address ?? company.address ?? '';
  const compPhone = snapCompany?.phone ?? company.phone ?? '';
  const compCr = snapCompany?.commercialRegistration ?? company.commercialRegistration ?? '';
  const compTax = snapCompany?.taxId ?? company.taxId ?? '';
  const compLogo = fieldVisible.storeLogo
    ? (isSafeInvoiceImageData(snapCompany?.logo)
        ? snapCompany?.logo
        : isSafeInvoiceImageData(design.logo)
          ? design.logo
          : isSafeInvoiceImageData(company.logo)
            ? company.logo
            : undefined)
    : undefined;

  const addressPhoneParts: string[] = [];
  if (compAddress.trim()) addressPhoneParts.push(compAddress.trim());
  if (compPhone.trim()) addressPhoneParts.push(isRTL ? `هاتف: ${compPhone.trim()}` : `Tel: ${compPhone.trim()}`);

  // Banners
  const banners: InvoiceBannerVM[] = [];
  if (invoice.mode === 'statement') {
    const genStr = invoice.statementGeneratedAt
      ? formatInvoiceDateTime({ createdAt: invoice.statementGeneratedAt, businessDate: invoice.statementGeneratedAt.slice(0, 10) }, isRTL)
      : '';
    banners.push({
      kind: 'statement',
      title: isRTL ? 'بيان محدّث للمستند — Updated Statement' : 'Updated Document Statement',
      detail: isRTL
        ? `تاريخ الاستخراج: ${genStr} • يعرض التحصيلات والمرتجعات والتسويات اللاحقة (نسخة الإصدار الأصلية محفوظة دون تعديل)`
        : `Extracted: ${genStr} • Reflects subsequent collections, returns, and settlements (original issue copy preserved)`,
    });
  }
  if (invoice.lifecycleStatus === 'reversed') {
    const revDate = invoice.reversal?.reversedAt
      ? formatInvoiceDateTime({ createdAt: invoice.reversal.reversedAt }, isRTL)
      : '';
    banners.push({
      kind: 'reversed',
      title: isRTL ? 'مستند معكوس (ملغى محاسبياً)' : 'Reversed Document',
      detail: isRTL
        ? `تاريخ العكس: ${revDate}${invoice.reversal?.reversedBy ? ` • بواسطة: ${invoice.reversal.reversedBy}` : ''}${invoice.reversal?.reversalReason ? ` • السبب: ${invoice.reversal.reversalReason}` : ''}`
        : `Reversed: ${revDate}${invoice.reversal?.reversedBy ? ` • By: ${invoice.reversal.reversedBy}` : ''}${invoice.reversal?.reversalReason ? ` • Reason: ${invoice.reversal.reversalReason}` : ''}`,
    });
  } else if (invoice.lifecycleStatus === 'draft' || invoice.lifecycleStatus === 'approved') {
    banners.push({
      kind: 'draft',
      title: invoice.lifecycleStatus === 'approved'
        ? (isRTL ? 'مستند معتمد — بانتظار الترحيل النهائي' : 'Approved Document — Pending Posting')
        : (isRTL ? 'مسودة غير مُرحّلة — لا أثر مالي أو مخزني' : 'Non-Posted Draft — No Financial or Stock Impact'),
    });
  }
  if (invoice.isReconstructedLegacy && invoice.party.kind !== 'walk_in' && !invoice.payments.previousBalanceKnown && invoice.type === 'sale') {
    banners.push({
      kind: 'legacy',
      title: isRTL ? 'نسخة معاد تكوينها من السجل السابق' : 'Reconstructed Historical Copy',
      detail: isRTL
        ? 'لم يُسجّل الرصيد السابق للعميل كلقطة وقت إصدار هذه الفاتورة القديمة؛ يُعرض حساب الفاتورة فقط.'
        : 'Historical customer previous balance was not recorded at issue for this legacy invoice; invoice balance only is shown.',
    });
  }

  // Party Box (strictly Customer on sale/return/exchange, Supplier on purchase)
  const isPurchase = type === 'purchase';
  const partyHeading = fieldLabel(
    'partyBox',
    isPurchase ? invoiceLabel(design, isRTL, 'supplier') : invoiceLabel(design, isRTL, 'customer'),
  );
  const partyDisplayName = invoice.party.kind === 'walk_in'
    ? (invoice.party.name || (isRTL ? 'عميل نقدي' : 'Walk-in Customer'))
    : isRTL
      ? (invoice.party.nameAr || invoice.party.name || invoice.partyName)
      : (invoice.party.name || invoice.party.nameAr || invoice.partyName);

  const partyAddrParts: string[] = [];
  if (fieldVisible.partyAddressPhone) {
    if (invoice.party.address?.trim()) {
      partyAddrParts.push(isRTL ? `العنوان: ${invoice.party.address.trim()}` : `Address: ${invoice.party.address.trim()}`);
    }
    if (invoice.party.phone?.trim()) {
      partyAddrParts.push(isRTL ? `جوال: ${invoice.party.phone.trim()}` : `Mobile: ${invoice.party.phone.trim()}`);
    }
  }

  // Issue Metadata Box
  const issueRows: Array<{ fieldId?: UniversalFieldId; label: string; value: string; mono?: boolean }> = [];
  if (fieldVisible.dateTime) {
    issueRows.push({
      fieldId: 'dateTime',
      label: `${fieldLabel('dateTime', invoiceLabel(design, isRTL, 'dateTime'))}:`,
      value: formatInvoiceDateTime(invoice, isRTL),
      mono: true,
    });
  }
  if (fieldVisible.dueDate && invoice.dueDate) {
    issueRows.push({
      fieldId: 'dueDate',
      label: `${fieldLabel('dueDate', isRTL ? 'تاريخ الاستحقاق' : 'Due Date')}:`,
      value: invoice.dueDate.replace(/-/g, '/'),
      mono: true,
    });
  }
  if (fieldVisible.originalInvoice && invoice.originalInvoiceNumber) {
    issueRows.push({
      fieldId: 'originalInvoice',
      label: `${fieldLabel('originalInvoice', isRTL ? 'الفاتورة الأصلية' : 'Original Invoice')}:`,
      value: invoice.originalInvoiceNumber,
      mono: true,
    });
  }
  const warehouseDisplay = isRTL
    ? (invoice.warehouseNameAr || invoice.warehouseName)
    : (invoice.warehouseName || invoice.warehouseNameAr);
  if (fieldVisible.warehouse && warehouseDisplay) {
    issueRows.push({
      fieldId: 'warehouse',
      label: `${fieldLabel('warehouse', isRTL ? 'المخزن' : 'Warehouse')}:`,
      value: warehouseDisplay,
    });
  }
  if (fieldVisible.salesPerson && invoice.createdBy) {
    issueRows.push({
      fieldId: 'salesPerson',
      label: `${fieldLabel('salesPerson', invoiceLabel(design, isRTL, 'seller'))}:`,
      value: invoice.createdBy,
    });
  }
  if (fieldVisible.management && design.managementName?.trim()) {
    issueRows.push({
      fieldId: 'management',
      label: `${fieldLabel('management', invoiceLabel(design, isRTL, 'management'))}:`,
      value: design.managementName.trim(),
    });
  }

  const branchLabel = fieldVisible.branch
    ? (isRTL
        ? (invoice.branchNameAr || invoice.branchName || 'الفرع الرئيسي')
        : (invoice.branchName || invoice.branchNameAr || 'Main Branch'))
    : undefined;

  // Table headers & dynamic visible columns (normalized cleanly to 100%)
  const tableHeaders = {
    index: '#',
    code: invoiceLabel(design, isRTL, 'code'),
    description: invoiceLabel(design, isRTL, 'product'),
    qty: invoiceLabel(design, isRTL, 'qty'),
    unitPrice: invoiceLabel(design, isRTL, 'price'),
    discount: isRTL ? 'الخصم' : 'Discount',
    total: invoiceLabel(design, isRTL, 'total'),
  };

  const visibleRawCols = universal.table.columns.filter(c => c.visible);
  const effectiveCols = visibleRawCols.length > 0 ? visibleRawCols : universal.table.columns.slice(0, 1);
  const rawWidthSum = effectiveCols.reduce((s, c) => s + c.widthPct, 0) || 100;
  const activeColumns: ResolvedTableColumnVM[] = effectiveCols.map(c => {
    const fallbackLabel =
      c.field === 'code' ? tableHeaders.code
        : c.field === 'description' ? tableHeaders.description
          : c.field === 'qty' ? tableHeaders.qty
            : c.field === 'unitPrice' ? tableHeaders.unitPrice
              : c.field === 'discount' ? tableHeaders.discount
                : c.field === 'total' ? tableHeaders.total
                  : (isRTL ? c.labelAr : c.labelEn);
    const customColLabel = isRTL ? c.labelAr?.trim() : c.labelEn?.trim();
    const labelKeyMap: Partial<Record<UniversalTableColumnField, keyof InvoiceDesign['labels']>> = {
      code: isRTL ? 'codeAr' : 'codeEn',
      description: isRTL ? 'productAr' : 'productEn',
      qty: isRTL ? 'qtyAr' : 'qtyEn',
      unitPrice: isRTL ? 'priceAr' : 'priceEn',
      discount: isRTL ? 'discountAr' : 'discountEn',
      total: isRTL ? 'totalAr' : 'totalEn',
    };
    const legacyOverrideKey = labelKeyMap[c.field];
    const legacyOverride = legacyOverrideKey ? design.labels?.[legacyOverrideKey]?.trim() : undefined;
    return {
      id: c.id,
      field: c.field,
      label: legacyOverride || customColLabel || fallbackLabel,
      widthPct: c.widthPct,
      normalizedWidthPct: Math.round((c.widthPct / rawWidthSum) * 10000) / 100,
      align: c.align,
      bold: c.bold,
    };
  });

  // Resolve custom blocks grouped by zone (applying display rules + hideWhenEmpty + safe asset resolution)
  const customBlocksByZone: Record<UniversalBlockZone, ResolvedCustomBlockVM[]> = {
    header: [],
    details: [],
    before_items: [],
    side_column: [],
    after_summary: [],
    footer: [],
  };
  const assetsMap = design.logoAssets || {};
  for (const blk of universal.blocks) {
    if (!blk.visible) continue;
    if (!matchesDisplayRule(blk.rules, type, isRTL)) continue;
    const label = (isRTL ? blk.labelAr : blk.labelEn) || blk.labelAr || blk.labelEn || '';
    let text = '';
    if (blk.kind === 'field' && blk.fieldKey) {
      text = resolveDynamicFieldValue(blk.fieldKey, invoice, company, design, isRTL);
      if (blk.rules?.hideWhenEmpty && !text.trim()) continue;
    } else if (blk.kind === 'text' || blk.kind === 'notice') {
      text = (isRTL ? blk.textAr : blk.textEn) ?? blk.textAr ?? blk.textEn ?? '';
      if (blk.rules?.hideWhenEmpty && !text.trim()) continue;
    }
    const resolvedImg = blk.imageData && isSafeInvoiceImageData(blk.imageData)
      ? blk.imageData
      : (blk.imageRef && isSafeInvoiceImageData(assetsMap[blk.imageRef]) ? assetsMap[blk.imageRef] : undefined);
    if (blk.kind === 'image' && blk.rules?.hideWhenEmpty && !resolvedImg) continue;
    const resolvedQr = blk.qrImageData && isSafeInvoiceImageData(blk.qrImageData) ? blk.qrImageData : undefined;
    if (blk.kind === 'static_qr' && blk.rules?.hideWhenEmpty && !resolvedQr) continue;

    customBlocksByZone[blk.zone].push({
      id: blk.id,
      kind: blk.kind,
      zone: blk.zone,
      width: blk.width,
      label,
      text,
      fieldKey: blk.fieldKey,
      imageData: resolvedImg,
      imageAlt: blk.imageAlt || label,
      imageWidthPx: blk.imageWidthPx || 110,
      imageHeightPx: blk.imageHeightPx || 72,
      qrImageData: resolvedQr,
      qrValue: blk.qrValue,
      style: blk.style,
      rules: blk.rules,
    });
  }

  // Exchange returned items block (when type === 'exchange')
  const exchangeReturnedSection = type === 'exchange' && invoice.exchangeDetails
    ? {
        heading: isRTL ? 'الأصناف المرتجعة من العميل' : 'Returned Items',
        warehouseLabel: invoice.exchangeDetails.returnWarehouseName
          ? (isRTL ? `مخزن الاستلام: ${invoice.exchangeDetails.returnWarehouseName}` : `Return Warehouse: ${invoice.exchangeDetails.returnWarehouseName}`)
          : undefined,
        rows: invoice.exchangeDetails.returnedItems.map((it, idx) => ({
          index: idx + 1,
          code: it.code || it.itemId,
          name: isRTL ? (it.itemNameAr || it.itemName) : it.itemName,
          qty: String(it.quantity),
          unitPrice: formatAmountNumber(it.unitPrice),
          total: formatAmountNumber(it.total),
        })),
        subtotalLabel: isRTL ? 'إجمالي المرتجع' : 'Returned Total',
        subtotalValue: money(invoice.exchangeDetails.returnedTotal),
      }
    : undefined;

  const replacementTableHeading = type === 'exchange'
    ? (isRTL ? 'الأصناف البديلة المُسلَّمة' : 'Replacement Items')
    : undefined;

  // Pagination (aware of visible custom blocks & description column width)
  const descCol = activeColumns.find(c => c.field === 'description');
  const estimateBlocksH = (list: ResolvedCustomBlockVM[]) =>
    list.reduce((sum, b) => sum + (b.kind === 'image' || b.kind === 'static_qr' ? b.imageHeightPx + 24 : b.kind === 'divider' ? 14 : 42), 0);
  const pagination = paginateInvoiceDocument(invoice, isRTL, {
    showUnitInSubline: universal.table.showUnitInSubline,
    descriptionWidthRatio: descCol ? descCol.normalizedWidthPct / 100 : 0.34,
    extraFirstPageHeightPx: estimateBlocksH(customBlocksByZone.header) + estimateBlocksH(customBlocksByZone.details) + estimateBlocksH(customBlocksByZone.before_items),
    extraSummaryHeightPx: estimateBlocksH(customBlocksByZone.after_summary),
  });

  // Summary Top Rows (Invoice Calculation)
  const summaryTopRows: SummaryRowVM[] = [];
  if (type === 'exchange' && invoice.exchangeDetails) {
    summaryTopRows.push(
      {
        id: 'ex-returned',
        label: isRTL ? 'قيمة الأصناف المرتجعة' : 'Returned Items Value',
        value: money(invoice.exchangeDetails.returnedTotal),
        tone: 'muted',
      },
      {
        id: 'ex-new',
        label: isRTL ? 'قيمة الأصناف البديلة' : 'Replacement Items Value',
        value: money(invoice.exchangeDetails.replacementTotal),
      },
    );
  } else {
    if (fieldVisible.subtotal) {
      summaryTopRows.push({
        id: 'subtotal',
        fieldId: 'subtotal',
        label: fieldLabel('subtotal', invoiceLabel(design, isRTL, 'subtotal')),
        value: money(invoice.totals.grossSubtotal),
      });
    }
    if (fieldVisible.discount && (invoice.totals.totalDiscount > 0 || universal.fields.discount?.rules?.hideWhenEmpty === false)) {
      summaryTopRows.push({
        id: 'discount',
        fieldId: 'discount',
        label: fieldLabel('discount', invoiceLabel(design, isRTL, 'discount')),
        value: `- ${money(invoice.totals.totalDiscount)}`,
      });
    }
    if (fieldVisible.shipping && (invoice.totals.shippingCost > 0 || universal.fields.shipping?.rules?.hideWhenEmpty === false)) {
      summaryTopRows.push({
        id: 'shipping',
        fieldId: 'shipping',
        label: fieldLabel('shipping', isRTL ? 'تكلفة الشحن والتوصيل' : 'Shipping Cost'),
        value: money(invoice.totals.shippingCost),
      });
    }
    if (fieldVisible.extraCharges) {
      invoice.totals.extraCharges.forEach((charge, idx) => {
        summaryTopRows.push({
          id: `charge-${idx}`,
          fieldId: 'extraCharges',
          label: charge.description || (isRTL ? 'رسوم إضافية' : 'Extra Charge'),
          value: money(charge.amount),
        });
      });
    }
    if (fieldVisible.vat && (invoice.totals.taxAmount > 0 || invoice.totals.taxRate > 0 || universal.fields.vat?.rules?.hideWhenEmpty === false)) {
      const pct = Math.round(invoice.totals.taxRate * 10000) / 100;
      const defaultVatLabel = invoice.totals.pricesIncludeVat
        ? (isRTL ? `ضريبة القيمة المضافة (${pct}% — مشمولة)` : `VAT (${pct}% — Included)`)
        : pct > 0
          ? (isRTL ? `ضريبة القيمة المضافة (${pct}%)` : `VAT (${pct}%)`)
          : (isRTL ? 'ضريبة القيمة المضافة' : 'VAT');
      summaryTopRows.push({
        id: 'vat',
        fieldId: 'vat',
        label: fieldLabel('vat', defaultVatLabel),
        value: money(invoice.totals.taxAmount),
      });
    }
  }

  const netInvoiceRow = {
    label: fieldLabel(
      'netInvoice',
      type === 'exchange'
        ? (isRTL ? 'فارق السعر (البديل - المرتجع)' : 'Price Difference (New - Returned)')
        : type === 'return'
          ? (isRTL ? 'إجمالي المرتجع' : 'Return Total')
          : isRTL
            ? `${invoiceLabel(design, isRTL, 'net')} (Net)`
            : invoiceLabel(design, isRTL, 'net'),
    ),
    value: money(invoice.totals.total),
  };

  // Summary Middle Rows (Payments & Customer/Supplier Account)
  const summaryMiddleRows: SummaryRowVM[] = [];
  if (type === 'return' && invoice.returnDetails) {
    summaryMiddleRows.push(
      {
        id: 'ret-refund',
        label: isRTL ? 'المبلغ المسترد نقداً للعميل' : 'Cash Refunded to Customer',
        value: money(invoice.returnDetails.refundedCash),
        tone: 'success',
        bold: true,
      },
      {
        id: 'ret-credit',
        label: isRTL ? 'المضاف كرصيد / تسوية لحساب العميل' : 'Credited to Customer Account',
        value: money(invoice.returnDetails.creditedToAccount),
        bold: true,
      },
    );
  } else if (type === 'exchange' && invoice.exchangeDetails) {
    const diff = invoice.exchangeDetails.priceDifference;
    const paid = invoice.exchangeDetails.paidOrRefunded;
    summaryMiddleRows.push({
      id: 'ex-settled',
      label: diff >= 0
        ? (isRTL ? 'المحصّل من العميل عند الاستبدال' : 'Collected from Customer')
        : (isRTL ? 'المسترد للعميل عند الاستبدال' : 'Refunded to Customer'),
      value: absMoney(paid),
      tone: 'success',
      bold: true,
    });
  } else {
    if (fieldVisible.paidAtIssue) {
      summaryMiddleRows.push({
        id: 'paid-issue',
        fieldId: 'paidAtIssue',
        label: fieldLabel('paidAtIssue', invoiceLabel(design, isRTL, 'paid')),
        value: invoice.payments.paidAtIssue > 0 ? `- ${money(invoice.payments.paidAtIssue)}` : money(0),
        tone: invoice.payments.paidAtIssue > 0 ? 'success' : 'default',
        bold: true,
      });
    }

    if (fieldVisible.advanceApplied && invoice.payments.advanceApplied > 0) {
      summaryMiddleRows.push({
        id: 'advance-applied',
        fieldId: 'advanceApplied',
        label: invoice.payments.advanceIncludedInPreviousBalance
          ? (isRTL ? 'مدفوع مقدماً (مُحتسب ضمن الرصيد السابق)' : 'Advance Paid (Reflected in Prior Balance)')
          : fieldLabel('advanceApplied', invoiceLabel(design, isRTL, 'underAccount')),
        value: invoice.payments.advanceIncludedInPreviousBalance
          ? money(invoice.payments.advanceApplied)
          : `- ${money(invoice.payments.advanceApplied)}`,
        tone: invoice.payments.advanceIncludedInPreviousBalance ? 'muted' : 'success',
        bold: !invoice.payments.advanceIncludedInPreviousBalance,
      });
    }

    if (invoice.mode === 'statement') {
      const laterPaid = invoice.payments.subsequentDirectCollections + invoice.payments.voucherAllocated;
      if (laterPaid > 0) {
        summaryMiddleRows.push({
          id: 'later-paid',
          label: isRTL ? 'تحصيلات وسندات لاحقة مخصّصة للفاتورة' : 'Subsequent Collections & Vouchers',
          value: `- ${money(laterPaid)}`,
          tone: 'success',
          bold: true,
        });
      }
      if (invoice.payments.adjustmentsCredit > 0) {
        summaryMiddleRows.push({
          id: 'adj-credit',
          label: isRTL ? 'تسويات المرتجعات والاستبدال والإشعارات' : 'Returns, Exchanges & Credit Notes',
          value: `- ${money(invoice.payments.adjustmentsCredit)}`,
          tone: 'success',
          bold: true,
        });
      }
    }

    // Explicit Invoice Remaining line (§2 decision: both invoice remaining and total customer balance are distinct rows)
    if (fieldVisible.invoiceRemaining) {
      summaryMiddleRows.push({
        id: 'invoice-remaining',
        fieldId: 'invoiceRemaining',
        label: fieldLabel('invoiceRemaining', invoiceLabel(design, isRTL, 'remaining')),
        value: money(invoice.payments.invoiceRemaining),
        bold: true,
        dividerBefore: true,
      });
    }

    // Previous balance line ONLY for registered party (never for walk-in customers!)
    if (fieldVisible.previousBalance && invoice.party.kind !== 'walk_in') {
      if (invoice.payments.previousBalanceKnown && invoice.payments.previousBalance !== null) {
        const prev = invoice.payments.previousBalance;
        const isCreditFavor = prev < -0.005;
        const prevLabel = isPurchase
          ? (isCreditFavor
              ? (isRTL ? 'رصيد سابق لصالحنا لدى المورد' : 'Previous Credit with Supplier')
              : (isRTL ? 'رصيد / حساب سابق للمورد' : 'Previous Supplier Balance'))
          : isCreditFavor
            ? (isRTL ? 'رصيد سابق لصالح العميل' : 'Previous Credit in Customer Favor')
            : fieldLabel('previousBalance', invoiceLabel(design, isRTL, 'previousBalance'));
        summaryMiddleRows.push({
          id: 'previous-balance',
          fieldId: 'previousBalance',
          label: prevLabel,
          value: isCreditFavor ? `- ${absMoney(prev)}` : `+ ${money(prev)}`,
          tone: isCreditFavor ? 'success' : 'default',
          bold: true,
        });
      } else if (invoice.mode === 'statement' && typeof invoice.payments.livePartyBalance === 'number') {
        const live = invoice.payments.livePartyBalance;
        summaryMiddleRows.push({
          id: 'live-party-balance',
          fieldId: 'previousBalance',
          label: isPurchase
            ? (isRTL ? 'إجمالي رصيد المورد الحالي بالدفتر' : 'Current Supplier Ledger Balance')
            : (isRTL ? 'إجمالي رصيد العميل الحالي بالدفتر' : 'Current Customer Ledger Balance'),
          value: live < -0.005 ? `- ${absMoney(live)}` : money(live),
          tone: live < -0.005 ? 'success' : 'default',
          bold: true,
        });
      }
    }
  }

  // Final Royal Blue Highlight Bar
  const isCreditFavor = invoice.payments.totalBalanceDirection === 'credit';
  let finalTitle = invoiceLabel(design, isRTL, 'totalDue');
  let finalSubtitle = isRTL ? 'صافي الفاتورة + الرصيد السابق - المدفوعات' : 'Net Invoice + Previous Balance - Payments';
  let finalValue = money(invoice.payments.totalBalanceDue);

  if (type === 'return' && invoice.returnDetails) {
    finalTitle = invoice.returnDetails.creditedToAccount > 0
      ? (isRTL ? 'صافي الرصيد المضاف لصالح العميل' : 'Net Credit Added to Customer')
      : (isRTL ? 'تم رد قيمة المرتجع بالكامل' : 'Return Fully Refunded');
    finalSubtitle = isRTL ? 'إجمالي المرتجع - المبلغ المسترد نقداً' : 'Return Total - Cash Refunded';
    finalValue = money(invoice.returnDetails.creditedToAccount);
  } else if (type === 'exchange' && invoice.exchangeDetails) {
    const rem = invoice.payments.invoiceRemaining;
    finalTitle = rem < -0.005
      ? (isRTL ? 'متبقي لصالح العميل من الاستبدال' : 'Balance in Customer Favor')
      : (isRTL ? 'المتبقي على الفارق بعد السداد' : 'Remaining Exchange Difference');
    finalSubtitle = isRTL ? 'فارق الاستبدال - المدفوع / المسترد' : 'Exchange Difference - Settled';
    finalValue = absMoney(rem);
  } else if (invoice.party.kind === 'walk_in' || (!invoice.payments.previousBalanceKnown && invoice.mode === 'original')) {
    finalTitle = isPurchase
      ? (isRTL ? 'المتبقي على فاتورة الشراء' : 'Purchase Invoice Balance Due')
      : (isRTL ? 'المتبقي على الفاتورة' : 'Invoice Balance Due');
    finalSubtitle = isRTL ? 'صافي الفاتورة - المدفوع عند الإصدار' : 'Net Invoice - Paid Upon Issue';
    finalValue = money(invoice.payments.invoiceRemaining);
  } else if (isCreditFavor) {
    finalTitle = isPurchase
      ? (isRTL ? 'رصيد لصالح المنشأة لدى المورد' : 'Credit Balance with Supplier')
      : (isRTL ? 'رصيد لصالح العميل' : 'Credit in Customer Favor');
    finalSubtitle = isRTL ? 'فائض مدفوعات / تسويات لصالح الطرف' : 'Net credit balance in party favor';
    finalValue = absMoney(invoice.payments.totalBalanceDue);
  } else if (isPurchase) {
    finalTitle = isRTL ? 'المتبقي النهائي للمورد' : 'Final Balance Due to Supplier';
    finalSubtitle = invoice.mode === 'statement'
      ? (isRTL ? 'حسب كشف المورد المحدّث حتى تاريخ الاستخراج' : 'Per updated supplier ledger as of extraction')
      : (isRTL ? 'صافي الفاتورة + الرصيد السابق - المدفوع' : 'Net Invoice + Previous Balance - Paid');
  } else if (invoice.mode === 'statement') {
    finalTitle = isRTL ? 'إجمالي الرصيد النهائي على العميل' : 'Updated Final Customer Balance';
    finalSubtitle = isRTL ? 'مطابق لدفتر العميل بعد التحصيلات والمرتجعات والتسويات' : 'Reconciled with customer ledger after collections & adjustments';
  }

  // Left Column Cards (5 cols): Tenders, Subsequent Payments, Adjustments, Notes
  const tendersCard = fieldVisible.tendersCard && (invoice.payments.tendersAtIssue.length > 0 || invoice.payments.changeAmount > 0)
    ? {
        heading: fieldLabel('tendersCard', isRTL ? 'تفاصيل السداد عند الإصدار' : 'Payment Details at Issue'),
        rows: invoice.payments.tendersAtIssue.map(t => {
          const mLabel = t.method ? (isRTL ? METHOD_NAMES[t.method].ar : METHOD_NAMES[t.method].en) : (isRTL ? 'سداد' : 'Payment');
          const acct = t.accountName ? ` (${t.accountName})` : '';
          return { label: `${mLabel}${acct}`, value: money(t.amount) };
        }),
        ...(invoice.payments.changeAmount > 0
          ? {
              tenderedLine: {
                label: isRTL ? 'المبلغ المُسلَّم من العميل' : 'Amount Tendered',
                value: money(invoice.payments.tenderedAmount),
              },
              changeLine: {
                label: isRTL ? 'المتبقي للعميل (فكّة)' : 'Change Returned',
                value: money(invoice.payments.changeAmount),
              },
            }
          : {}),
      }
    : undefined;

  const subsequentPaymentsCard = invoice.mode === 'statement' && invoice.payments.subsequentPayments.length > 0
    ? {
        heading: isRTL ? 'التحصيلات والسندات اللاحقة' : 'Subsequent Collections & Vouchers',
        rows: invoice.payments.subsequentPayments.map(p => ({
          label: p.kind === 'voucher'
            ? (isRTL ? `سند قبض #${p.ref || ''}` : `Receipt Voucher #${p.ref || ''}`)
            : (isRTL
                ? `تحصيل ${p.method ? METHOD_NAMES[p.method].ar : ''}`
                : `Collection ${p.method ? METHOD_NAMES[p.method].en : ''}`),
          date: p.date.slice(0, 10),
          value: money(p.amount),
        })),
      }
    : undefined;

  const adjustmentsCard = invoice.mode === 'statement' && invoice.adjustmentLines && invoice.adjustmentLines.length > 0
    ? {
        heading: isRTL ? 'المرتجعات والاستبدالات والإشعارات المرتبطة' : 'Linked Returns, Exchanges & Notes',
        rows: invoice.adjustmentLines.map(adj => {
          const kindLabel = adj.kind === 'exchange'
            ? (isRTL ? 'استبدال' : 'Exchange')
            : adj.kind === 'return'
              ? (isRTL ? 'مرتجع' : 'Return')
              : adj.kind === 'credit_note'
                ? (isRTL ? 'إشعار دائن' : 'Credit Note')
                : (isRTL ? 'إشعار مدين' : 'Debit Note');
          const detail = adj.replacementSummary
            ? `${adj.returnedSummary} ← ${adj.replacementSummary}`
            : adj.returnedSummary;
          return {
            title: `${kindLabel} #${adj.ref}${adj.date ? ` (${adj.date.slice(0, 10)})` : ''}`,
            detail,
            value: money(adj.netDelta),
          };
        }),
      }
    : undefined;

  const noteLines: string[] = [];
  if (invoice.notes?.trim()) noteLines.push(invoice.notes.trim());
  const customFooter = isRTL ? design.footerTextAr?.trim() : design.footerTextEn?.trim();
  if (customFooter) noteLines.push(customFooter);
  [design.customField1, design.customField2, ...(design.customFields || [])].forEach(cf => {
    const lbl = isRTL ? cf?.labelAr?.trim() : cf?.labelEn?.trim();
    const val = cf?.value?.trim();
    if (lbl && val) noteLines.push(`${lbl}: ${val}`);
  });
  const notesCard = fieldVisible.notesCard && noteLines.length > 0
    ? {
        heading: fieldLabel('notesCard', isRTL ? 'ملاحظات وشروط' : 'Notes & Terms'),
        lines: noteLines,
      }
    : undefined;

  const thankYou = isRTL
    ? (design.thankYouAr?.trim() || 'شكراً لتعاملكم معنا • تسعدنا خدمتكم دائماً')
    : (design.thankYouEn?.trim() || 'Thank you for your business • We are always glad to serve you');

  return {
    isRTL,
    dir: isRTL ? 'rtl' : 'ltr',
    accentColor,
    currencySymbol,
    watermarkText: options?.watermarkText || invoice.sampleWatermark,
    universal,
    sectionOrder: universal.sectionOrder,
    fieldVisible,
    activeColumns,
    customBlocksByZone,
    titleBadge: fieldLabel('docBadge', invoiceTitle(design, isRTL, type)),
    invoiceNumber: invoice.invoiceNumber,
    paymentSummaryLine: describeInvoicePaymentSummary(invoice, isRTL),
    company: {
      name: compName,
      addressPhoneLine: fieldVisible.storeAddressPhone ? addressPhoneParts.join(' | ') : '',
      crLabel: fieldVisible.storeCr && compCr ? `${fieldLabel('storeCr', isRTL ? 'السجل التجاري' : 'CR No')}:` : undefined,
      crValue: fieldVisible.storeCr && compCr ? compCr : undefined,
      taxLabel: fieldVisible.storeTaxId && compTax ? `${fieldLabel('storeTaxId', isRTL ? 'الرقم الضريبي' : 'VAT No')}:` : undefined,
      taxValue: fieldVisible.storeTaxId && compTax ? compTax : undefined,
      logo: compLogo,
    },
    qrImageData: fieldVisible.qrCode ? invoice.qrImageData : undefined,
    qrPendingNotice: invoice.qrPendingNotice,
    banners,
    partyBox: {
      heading: partyHeading,
      code: fieldVisible.partyCode ? invoice.party.code : undefined,
      name: partyDisplayName,
      addressPhoneLine: partyAddrParts.length > 0 ? partyAddrParts.join(' | ') : undefined,
      taxLineLabel: fieldVisible.partyTaxId && invoice.party.taxId
        ? `${fieldLabel(
            'partyTaxId',
            isPurchase
              ? (isRTL ? 'الرقم الضريبي للمورد' : 'Supplier VAT No')
              : (isRTL ? 'الرقم الضريبي للعميل' : 'Customer VAT No'),
          )}:`
        : undefined,
      taxLineValue: fieldVisible.partyTaxId ? invoice.party.taxId : undefined,
    },
    issueBox: {
      heading: fieldLabel('issueBox', isRTL ? 'تفاصيل الإصدار' : 'Issue Details'),
      branchLabel,
      rows: issueRows,
    },
    tableHeaders,
    exchangeReturnedSection,
    replacementTableHeading,
    pagination,
    summaryTopRows,
    netInvoiceRow,
    summaryMiddleRows,
    finalBar: {
      title: fieldLabel('finalBar', finalTitle),
      subtitle: finalSubtitle,
      value: finalValue,
      isCreditInPartyFavor: isCreditFavor,
    },
    tendersCard,
    subsequentPaymentsCard,
    adjustmentsCard,
    notesCard,
    footer: {
      thankYou: fieldVisible.thankYou ? thankYou : '',
      issuedByFatora: isRTL ? 'صادر عن نظام فاتورة ERP' : 'Issued via Fatora ERP',
      pageLabel: (pageNumber, totalPages) =>
        isRTL
          ? `صفحة ${pageNumber} من ${totalPages} • ${invoice.invoiceNumber}`
          : `Page ${pageNumber} of ${totalPages} • ${invoice.invoiceNumber}`,
    },
  };
}
