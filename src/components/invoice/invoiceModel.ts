// ============================================================
// Fatora ERP - نموذج الفاتورة الموحّد (Unified Invoice Model)
// ------------------------------------------------------------
// مصدر حقيقة واحد لبيانات العرض والطباعة وتوليد PDF لجميع مسارات
// الإخراج (إيصال الكاشير، سجل المبيعات، حساب العميل، طباعة آخر
// فاتورة، المشتريات، المرتجعات، الاستبدال، المعاينة).
// يحفظ لقطة الإصدار الأصلية منفصلة عن البيان المحدّث دون تكرار خصم.
// ============================================================

import type {
  AppState,
  Branch,
  CompanySettings,
  CreditDebitNote,
  Customer,
  ExchangeInvoice,
  FinancialDocumentStatus,
  InvoiceDesign,
  InvoiceIssueSnapshot,
  InvoiceType,
  PaymentAllocation,
  PaymentMethod,
  PaymentStatus,
  PurchaseInvoice,
  ReturnInvoice,
  SaleInvoice,
  Supplier,
  Transaction,
} from '@/types';
import type { Warehouse } from '@/services/warehouse';
import { round2 } from '@/lib/money';
import { customerLedger } from '@/services/customerStatement';
import { getInvoiceEffectiveRemaining } from '@/services/treasuryControls';

export type InvoiceViewMode = 'original' | 'statement';

export interface NormalizedInvoiceItem {
  itemName: string;
  itemNameAr?: string;
  itemId: string;
  code?: string;
  barcode?: string;
  unit?: string;
  unitDetail?: string;
  quantity: number;
  unitPrice: number;
  discount?: number;
  taxRate?: number;
  taxAmount?: number;
  total: number;
  totalInclTax?: number;
  batchNumber?: string;
  expiryDate?: string;
}

export interface NormalizedInvoiceAdjustmentLine {
  ref: string;
  kind: 'return' | 'exchange' | 'credit_note' | 'debit_note';
  date?: string;
  returnedSummary: string;
  replacementSummary?: string;
  netDelta: number;
  paidDelta: number;
}

export interface NormalizedPaymentRecord {
  id: string;
  kind: 'issue' | 'collection' | 'voucher' | 'refund';
  ref?: string;
  method?: PaymentMethod;
  accountName?: string;
  amount: number;
  date: string;
  createdBy?: string;
}

export interface NormalizedInvoiceParty {
  kind: 'customer' | 'supplier' | 'walk_in';
  id: string | null;
  code?: string;
  name: string;
  nameAr?: string;
  phone?: string;
  address?: string;
  email?: string;
  taxId?: string;
}

export interface NormalizedInvoiceCompany {
  name: string;
  nameAr: string;
  address: string;
  phone: string;
  email: string;
  commercialRegistration?: string;
  taxId?: string;
  logo?: string;
  logoRef?: string;
  currency: string;
  currencySymbol: string;
  ownerName1?: string;
  ownerName2?: string;
}

export interface NormalizedInvoiceTotals {
  grossSubtotal: number;
  lineDiscount: number;
  invoiceDiscount: number;
  totalDiscount: number;
  taxableAmount: number;
  taxRate: number;
  taxAmount: number;
  pricesIncludeVat: boolean;
  extraCharges: Array<{ description: string; amount: number }>;
  shippingCost: number;
  total: number;
}

export interface NormalizedInvoicePayments {
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  tenderedAmount: number;
  changeAmount: number;
  paidAtIssue: number;
  advanceApplied: number;
  advanceIncludedInPreviousBalance: boolean;
  subsequentDirectCollections: number;
  voucherAllocated: number;
  totalPaidAll: number;
  adjustmentsCredit: number;
  invoiceRemaining: number;
  previousBalance: number | null;
  previousBalanceKnown: boolean;
  previousBalanceDirection: 'debit' | 'credit' | 'zero';
  livePartyBalance?: number;
  totalBalanceDue: number;
  totalBalanceDirection: 'debit' | 'credit' | 'zero';
  tendersAtIssue: NormalizedPaymentRecord[];
  subsequentPayments: NormalizedPaymentRecord[];
}

export interface NormalizedExchangeDetails {
  returnedItems: NormalizedInvoiceItem[];
  replacementItems: NormalizedInvoiceItem[];
  returnedTotal: number;
  replacementTotal: number;
  returnedTaxAmount: number;
  replacementTaxAmount: number;
  priceDifference: number;
  paidOrRefunded: number;
  returnWarehouseName?: string;
  replacementWarehouseName?: string;
}

export interface NormalizedInvoice {
  sampleWatermark?: string;
  // Core backwards-compatible fields (shared with legacy spreadsheet & existing tests)
  id?: string;
  type?: InvoiceType;
  mode?: InvoiceViewMode;
  lifecycleStatus?: FinancialDocumentStatus;
  invoiceNumber: string;
  partyName: string;
  createdBy: string;
  createdAt: string;
  businessDate?: string;
  dueDate?: string;
  originalInvoiceNumber?: string;
  notes?: string;
  items: NormalizedInvoiceItem[];
  subtotal: number;
  discount: number;
  taxAmount?: number;
  taxRate?: number;
  pricesIncludeVat?: boolean;
  extraCharges: { description: string; amount: number }[];
  shippingCost?: number;
  total: number;
  paid: number;
  tenderedAmount?: number;
  changeAmount?: number;
  remaining?: number;
  previousBalance: number;
  previousBalanceInvoiceRef?: string;
  downPayment?: number;
  netAmount?: number;
  adjustmentsCredit?: number;
  voucherAllocated?: number;
  effectiveRemaining?: number;
  adjustmentLines?: NormalizedInvoiceAdjustmentLine[];
  ownerName1?: string;
  ownerName2?: string;

  // Phase 07.1 unified provenance & A4 document fields
  statementGeneratedAt?: string;
  isHistoricalSnapshot?: boolean;
  isReconstructedLegacy?: boolean;
  templateVersion?: number;
  branchName?: string;
  branchNameAr?: string;
  warehouseName?: string;
  warehouseNameAr?: string;
  companySnapshot?: NormalizedInvoiceCompany;
  party?: NormalizedInvoiceParty;
  totals?: NormalizedInvoiceTotals;
  payments?: NormalizedInvoicePayments;
  reversal?: {
    reversedAt: string;
    reversedBy: string;
    reversalReason?: string;
  };
  returnDetails?: {
    refundedCash: number;
    creditedToAccount: number;
    originalInvoiceNumber: string;
  };
  exchangeDetails?: NormalizedExchangeDetails;
  publicLink?: string;
  qrImageData?: string;
  qrPendingNotice?: string;
}

/** Fully populated unified invoice model guaranteed by buildUnifiedInvoiceModel & ensureUnifiedInvoice. */
export type UnifiedNormalizedInvoice = NormalizedInvoice & {
  type: InvoiceType;
  mode: InvoiceViewMode;
  lifecycleStatus: FinancialDocumentStatus;
  isHistoricalSnapshot: boolean;
  isReconstructedLegacy: boolean;
  party: NormalizedInvoiceParty;
  totals: NormalizedInvoiceTotals;
  payments: NormalizedInvoicePayments;
};

// ------------------------------------------------------------
// Asset & Renderer Helpers
// ------------------------------------------------------------

export function isSafeInvoiceImageData(value?: string): boolean {
  return Boolean(
    value
    && value.length <= 1_500_000
    && /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\r\n]+$/i.test(value),
  );
}

/** Compact deterministic FNV-1a fingerprint so snapshots reference logos without duplicating base64. */
export function hashLogoAsset(dataUrl?: string): string | undefined {
  if (!isSafeInvoiceImageData(dataUrl)) return undefined;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const src = dataUrl!;
  for (let i = 0; i < src.length; i += 1) {
    const c = src.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `logo:${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function resolveSnapshotLogo(
  logoRef: string | undefined,
  company: CompanySettings,
  design: InvoiceDesign,
): string | undefined {
  if (!design.showLogo) return undefined;
  if (logoRef && design.logoAssets?.[logoRef] && isSafeInvoiceImageData(design.logoAssets[logoRef])) {
    return design.logoAssets[logoRef];
  }
  const activeLogo = isSafeInvoiceImageData(design.logo)
    ? design.logo
    : isSafeInvoiceImageData(company.logo)
      ? company.logo
      : undefined;
  if (!logoRef) return activeLogo;
  if (activeLogo && hashLogoAsset(activeLogo) === logoRef) return activeLogo;
  return activeLogo;
}

export function resolveInvoiceRenderer(design?: InvoiceDesign): 'universal' | 'spreadsheet' {
  if (!design) return 'universal';
  if (design.renderer === 'universal') return 'universal';
  if (design.renderer === 'spreadsheet') return 'spreadsheet';
  // Backwards compatibility: direct callers/tests constructing an InvoiceDesign with a
  // spreadsheet layout and no explicit renderer keep legacy spreadsheet rendering.
  if (design.spreadsheet && Array.isArray(design.spreadsheet.cells) && design.spreadsheet.cells.length > 0) {
    return 'spreadsheet';
  }
  return 'universal';
}

function directionOf(value: number): 'debit' | 'credit' | 'zero' {
  if (value > 0.005) return 'debit';
  if (value < -0.005) return 'credit';
  return 'zero';
}

function resolveBranchInfo(branches: Branch[] | undefined, branchId?: string) {
  if (!branchId || !branches?.length) return undefined;
  const branch = branches.find(b => b.id === branchId);
  return branch ? { id: branch.id, name: branch.name, nameAr: branch.nameAr } : undefined;
}

function resolveWarehouseInfo(warehouses: Warehouse[] | undefined, warehouseId?: string) {
  if (!warehouseId || !warehouses?.length) return undefined;
  const wh = warehouses.find(w => w.id === warehouseId);
  return wh ? { id: wh.id, name: wh.name, nameAr: wh.nameAr } : undefined;
}

function defaultPartyCode(kind: 'customer' | 'supplier', id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase() || '0001';
  return `${kind === 'customer' ? 'CUST' : 'SUP'}-${clean}`;
}

function inferPaidAtIssue(
  invoice: Pick<SaleInvoice | PurchaseInvoice, 'paid' | 'tenders' | 'businessDate' | 'postedAt' | 'createdAt'> & { paidAtIssue?: number },
  transactions?: Transaction[],
): { paidAtIssue: number; subsequentDirectCollections: number; issueTenders: NormalizedPaymentRecord[]; laterTenders: NormalizedPaymentRecord[] } {
  const totalPaid = round2(Math.max(0, Number(invoice.paid) || 0));
  const tenders = (invoice.tenders || []).filter(t => !t.reversesTenderId && t.amount > 0);
  const postDay = (invoice.businessDate || invoice.postedAt || invoice.createdAt || '').slice(0, 10);
  const tenderDays = new Map(
    (transactions || [])
      .filter(tx => tx.tenderId && !tx.category?.endsWith('reversal'))
      .map(tx => [tx.tenderId!, tx.date]),
  );

  if (typeof invoice.paidAtIssue === 'number' && Number.isFinite(invoice.paidAtIssue)) {
    const frozenIssuePaid = round2(Math.min(totalPaid, Math.max(0, invoice.paidAtIssue)));
    const issueTenders: NormalizedPaymentRecord[] = [];
    const laterTenders: NormalizedPaymentRecord[] = [];
    let running = 0;
    for (const t of tenders) {
      const txDay = (tenderDays.get(t.id) || t.createdAt || '').slice(0, 10);
      const belongsToIssue = running + t.amount <= frozenIssuePaid + 0.01 && (!postDay || txDay <= postDay);
      const rec: NormalizedPaymentRecord = {
        id: t.id,
        kind: belongsToIssue ? 'issue' : 'collection',
        method: t.method,
        accountName: t.accountName,
        amount: round2(t.amount),
        date: tenderDays.get(t.id) || t.createdAt,
        createdBy: t.createdBy,
      };
      if (belongsToIssue) {
        running = round2(running + t.amount);
        issueTenders.push(rec);
      } else {
        laterTenders.push(rec);
      }
    }
    return {
      paidAtIssue: frozenIssuePaid,
      subsequentDirectCollections: round2(Math.max(0, totalPaid - frozenIssuePaid)),
      issueTenders,
      laterTenders,
    };
  }

  if (tenders.length > 0 && postDay) {
    const issueTenders: NormalizedPaymentRecord[] = [];
    const laterTenders: NormalizedPaymentRecord[] = [];
    for (const t of tenders) {
      const txDay = (tenderDays.get(t.id) || t.createdAt || '').slice(0, 10);
      const isInitial = txDay <= postDay;
      const rec: NormalizedPaymentRecord = {
        id: t.id,
        kind: isInitial ? 'issue' : 'collection',
        method: t.method,
        accountName: t.accountName,
        amount: round2(t.amount),
        date: tenderDays.get(t.id) || t.createdAt,
        createdBy: t.createdBy,
      };
      if (isInitial) issueTenders.push(rec);
      else laterTenders.push(rec);
    }
    const laterSum = round2(laterTenders.reduce((s, t) => s + t.amount, 0));
    const initialSum = round2(issueTenders.reduce((s, t) => s + t.amount, 0));
    const paidAtIssue = round2(Math.max(0, Math.min(totalPaid, Math.max(initialSum, totalPaid - laterSum))));
    return {
      paidAtIssue,
      subsequentDirectCollections: round2(Math.max(0, totalPaid - paidAtIssue)),
      issueTenders,
      laterTenders,
    };
  }

  return {
    paidAtIssue: totalPaid,
    subsequentDirectCollections: 0,
    issueTenders: totalPaid > 0
      ? [{
          id: 'issue-payment',
          kind: 'issue',
          amount: totalPaid,
          date: invoice.businessDate || invoice.createdAt,
        }]
      : [],
    laterTenders: [],
  };
}

// ------------------------------------------------------------
// Immutable Issue Snapshot Factory (called at posting time)
// ------------------------------------------------------------

export function createInvoiceIssueSnapshot(
  state: AppState,
  doc: SaleInvoice | PurchaseInvoice | ReturnInvoice | ExchangeInvoice,
  type: InvoiceType,
  language?: 'ar' | 'en',
): InvoiceIssueSnapshot {
  const company = state.company;
  const design = state.invoiceDesign;
  const activeLogo = isSafeInvoiceImageData(design.logo)
    ? design.logo
    : isSafeInvoiceImageData(company.logo)
      ? company.logo
      : undefined;
  const logoRef = hashLogoAsset(activeLogo);
  const catalogById = new Map((state.items || []).map(it => [it.id, it]));
  const branch = resolveBranchInfo(state.branches, doc.branchId);
  const warehouse = resolveWarehouseInfo(state.warehouses, doc.warehouseId);

  const companyBlock: InvoiceIssueSnapshot['company'] = {
    name: company.name || '',
    nameAr: company.nameAr || company.name || '',
    address: company.address || '',
    phone: company.phone || '',
    email: company.email || '',
    commercialRegistration: company.commercialRegistration || undefined,
    taxId: company.taxId || undefined,
    logoRef,
    ownerName1: company.ownerName1 || undefined,
    ownerName2: company.ownerName2 || undefined,
  };

  if (type === 'sale') {
    const sale = doc as SaleInvoice;
    const customer = sale.customerId ? state.customers.find(c => c.id === sale.customerId) : undefined;
    const isWalkIn = !sale.customerId;
    const items = sale.items.map(line => {
      const cat = catalogById.get(line.itemId);
      const code = line.barcode || cat?.barcode || line.itemId;
      // Deliberately omits unitCost / purchasePrice / internal margin.
      return {
        itemId: line.itemId,
        code,
        itemName: line.itemName || cat?.name || line.itemId,
        itemNameAr: cat?.nameAr,
        unit: line.unit || cat?.unit || undefined,
        unitDetail: line.unitDetail,
        quantity: line.quantity,
        unitPrice: round2(line.unitPrice),
        discount: round2(line.discount || 0),
        taxRate: line.taxRate,
        taxAmount: line.taxAmount !== undefined ? round2(line.taxAmount) : undefined,
        total: round2(line.total ?? (line.unitPrice * line.quantity - (line.discount || 0))),
        totalInclTax: line.totalInclTax !== undefined ? round2(line.totalInclTax) : undefined,
      };
    });
    const grossSubtotal = items.length > 0
      ? round2(items.reduce((s, it) => s + it.unitPrice * it.quantity, 0))
      : round2(sale.subtotal || sale.total);
    const lineDiscount = round2(items.reduce((s, it) => s + it.discount, 0));
    const totalDiscount = round2(Math.max(lineDiscount, sale.discount || 0));
    const invoiceDiscount = round2(Math.max(0, totalDiscount - lineDiscount));
    const taxAmount = round2(sale.taxAmount || 0);
    const taxRate = sale.taxRate ?? (taxAmount > 0 ? (company.vatRate ?? 0) : 0);
    const taxableAmount = sale.taxableAmount !== undefined
      ? round2(sale.taxableAmount)
      : round2(Math.max(0, grossSubtotal - totalDiscount));
    const extraCharges = (sale.extraCharges || []).filter(c => c.amount > 0).map(c => ({
      description: c.description,
      amount: round2(c.amount),
    }));
    const paidAtIssue = round2(Math.max(0, sale.paidAtIssue ?? sale.paid ?? 0));
    const advanceApplied = round2(Math.max(0, sale.advanceApplied ?? 0));
    const advanceCountedInInvoice = sale.advanceIncludedInPreviousBalance ? 0 : advanceApplied;
    const tenderedAmount = round2(Math.max(paidAtIssue, sale.tenderedAmount ?? paidAtIssue));
    const changeAmount = round2(Math.max(0, sale.changeAmount ?? (tenderedAmount - paidAtIssue)));
    const invoiceRemainingAtIssue = round2(Math.max(0, sale.total - paidAtIssue - advanceCountedInInvoice));
    const previousBalanceKnown = !isWalkIn && typeof sale.previousBalance === 'number' && Number.isFinite(sale.previousBalance);
    const previousBalance = previousBalanceKnown ? round2(sale.previousBalance!) : null;
    const totalBalanceDueAtIssue = previousBalanceKnown
      ? round2(invoiceRemainingAtIssue + previousBalance!)
      : invoiceRemainingAtIssue;

    return {
      version: 1,
      issuedAt: sale.postedAt || sale.createdAt,
      businessDate: sale.businessDate || sale.createdAt.slice(0, 10),
      language,
      templateVersion: design.version ?? 1,
      templateRenderer: resolveInvoiceRenderer(design),
      currency: company.currency || 'EGP',
      currencySymbol: company.currencySymbol || '',
      company: companyBlock,
      branch,
      warehouse,
      party: isWalkIn
        ? { kind: 'walk_in', id: null, name: sale.customerName || 'Walk-in Customer' }
        : {
            kind: 'customer',
            id: sale.customerId,
            code: customer?.code || (sale.customerId ? defaultPartyCode('customer', sale.customerId) : undefined),
            name: customer?.name || sale.customerName,
            nameAr: customer?.nameAr || customer?.name || sale.customerName,
            phone: customer?.phone || undefined,
            address: customer?.address || undefined,
            email: customer?.email || undefined,
            taxId: customer?.taxId || undefined,
          },
      items,
      totals: {
        grossSubtotal,
        lineDiscount,
        invoiceDiscount,
        totalDiscount,
        taxableAmount,
        taxRate,
        taxAmount,
        pricesIncludeVat: Boolean(sale.pricesIncludeVat),
        extraCharges,
        netInvoiceTotal: round2(sale.total),
      },
      paymentAtIssue: {
        paymentMethod: sale.paymentMethod,
        paymentStatus: sale.paymentStatus,
        tenderedAmount,
        changeAmount,
        paidAtIssue,
        advanceApplied,
        advanceIncludedInPreviousBalance: Boolean(sale.advanceIncludedInPreviousBalance),
        tenders: (sale.tenders || [])
          .filter(t => !t.reversesTenderId && t.amount > 0)
          .map(t => ({
            id: t.id,
            method: t.method,
            accountName: t.accountName,
            amount: round2(t.amount),
            createdAt: t.createdAt,
          })),
        invoiceRemainingAtIssue,
        previousBalance,
        previousBalanceKnown,
        previousBalanceInvoiceRef: sale.previousBalanceInvoiceRef,
        totalBalanceDueAtIssue,
      },
      issuedBy: sale.createdBy || '',
      dueDate: sale.dueDate,
      notes: sale.notes || undefined,
    };
  }

  if (type === 'purchase') {
    const purchase = doc as PurchaseInvoice;
    const supplier = purchase.supplierId ? state.suppliers.find(s => s.id === purchase.supplierId) : undefined;
    const items = purchase.items.map(line => {
      const cat = catalogById.get(line.itemId);
      return {
        itemId: line.itemId,
        code: line.barcode || cat?.barcode || line.itemId,
        itemName: line.itemName || cat?.name || line.itemId,
        itemNameAr: cat?.nameAr,
        unit: line.unit || cat?.unit || undefined,
        quantity: line.quantity,
        unitPrice: round2(line.unitPrice),
        discount: round2(line.discount || 0),
        taxRate: line.taxRate,
        taxAmount: line.taxAmount !== undefined ? round2(line.taxAmount) : undefined,
        total: round2(line.total ?? (line.unitPrice * line.quantity - (line.discount || 0))),
        totalInclTax: line.totalInclTax !== undefined ? round2(line.totalInclTax) : undefined,
        batchNumber: line.batchNumber,
        expiryDate: line.expiryDate,
      };
    });
    const grossSubtotal = items.length > 0
      ? round2(items.reduce((s, it) => s + it.unitPrice * it.quantity, 0))
      : round2(purchase.subtotal || purchase.total);
    const lineDiscount = round2(items.reduce((s, it) => s + it.discount, 0));
    const totalDiscount = round2(Math.max(lineDiscount, purchase.discount || 0));
    const invoiceDiscount = round2(Math.max(0, totalDiscount - lineDiscount));
    const taxAmount = round2(purchase.taxAmount || 0);
    const taxRate = purchase.taxRate ?? (taxAmount > 0 ? (company.vatRate ?? 0) : 0);
    const taxableAmount = purchase.taxableAmount !== undefined
      ? round2(purchase.taxableAmount)
      : round2(Math.max(0, grossSubtotal - totalDiscount));
    const paidAtIssue = round2(Math.max(0, purchase.paidAtIssue ?? purchase.paid ?? 0));
    const invoiceRemainingAtIssue = round2(Math.max(0, purchase.total - paidAtIssue));
    const previousBalanceKnown = typeof purchase.previousBalance === 'number' && Number.isFinite(purchase.previousBalance);
    const previousBalance = previousBalanceKnown ? round2(purchase.previousBalance!) : null;
    const totalBalanceDueAtIssue = previousBalanceKnown
      ? round2(invoiceRemainingAtIssue + previousBalance!)
      : invoiceRemainingAtIssue;

    return {
      version: 1,
      issuedAt: purchase.postedAt || purchase.createdAt,
      businessDate: purchase.businessDate || purchase.createdAt.slice(0, 10),
      language,
      templateVersion: design.version ?? 1,
      templateRenderer: resolveInvoiceRenderer(design),
      currency: company.currency || 'EGP',
      currencySymbol: company.currencySymbol || '',
      company: companyBlock,
      branch,
      warehouse,
      party: {
        kind: 'supplier',
        id: purchase.supplierId || null,
        code: supplier?.code || (purchase.supplierId ? defaultPartyCode('supplier', purchase.supplierId) : undefined),
        name: supplier?.name || purchase.supplierName,
        nameAr: supplier?.nameAr || supplier?.name || purchase.supplierName,
        phone: supplier?.phone || undefined,
        address: supplier?.address || undefined,
        email: supplier?.email || undefined,
        taxId: supplier?.taxId || undefined,
      },
      items,
      totals: {
        grossSubtotal,
        lineDiscount,
        invoiceDiscount,
        totalDiscount,
        taxableAmount,
        taxRate,
        taxAmount,
        pricesIncludeVat: Boolean(purchase.pricesIncludeVat),
        extraCharges: (purchase.extraCharges || []).filter(c => c.amount > 0).map(c => ({
          description: c.description,
          amount: round2(c.amount),
        })),
        shippingCost: round2(purchase.shippingCost || 0),
        netInvoiceTotal: round2(purchase.total),
      },
      paymentAtIssue: {
        paymentMethod: purchase.tenders?.[0]?.method || (paidAtIssue >= purchase.total ? 'cash' : 'credit'),
        paymentStatus: purchase.paymentStatus,
        tenderedAmount: paidAtIssue,
        changeAmount: 0,
        paidAtIssue,
        advanceApplied: 0,
        tenders: (purchase.tenders || [])
          .filter(t => !t.reversesTenderId && t.amount > 0)
          .map(t => ({
            id: t.id,
            method: t.method,
            accountName: t.accountName,
            amount: round2(t.amount),
            createdAt: t.createdAt,
          })),
        invoiceRemainingAtIssue,
        previousBalance,
        previousBalanceKnown,
        totalBalanceDueAtIssue,
      },
      issuedBy: purchase.createdBy || '',
      dueDate: purchase.dueDate,
      notes: purchase.notes || undefined,
    };
  }

  if (type === 'return') {
    const ret = doc as ReturnInvoice;
    const customer = ret.customerId ? state.customers.find(c => c.id === ret.customerId) : undefined;
    const items = ret.items.map(line => {
      const cat = catalogById.get(line.itemId);
      return {
        itemId: line.itemId,
        code: line.barcode || cat?.barcode || line.itemId,
        itemName: line.itemName || cat?.name || line.itemId,
        itemNameAr: cat?.nameAr,
        unit: line.unit || cat?.unit || undefined,
        quantity: line.quantity,
        unitPrice: round2(line.unitPrice),
        discount: round2(line.discount || 0),
        total: round2(line.total ?? (line.unitPrice * line.quantity - (line.discount || 0))),
      };
    });
    const grossSubtotal = round2(items.reduce((s, it) => s + it.unitPrice * it.quantity, 0));
    const lineDiscount = round2(items.reduce((s, it) => s + it.discount, 0));
    const taxAmount = round2(ret.taxAmount || 0);
    const refund = round2(Math.max(0, ret.refund || 0));
    const credited = round2(Math.max(0, ret.total - refund));

    return {
      version: 1,
      issuedAt: ret.createdAt,
      businessDate: ret.businessDate || ret.createdAt.slice(0, 10),
      language,
      templateVersion: design.version ?? 1,
      templateRenderer: resolveInvoiceRenderer(design),
      currency: company.currency || 'EGP',
      currencySymbol: company.currencySymbol || '',
      company: companyBlock,
      branch,
      warehouse,
      party: ret.customerId
        ? {
            kind: 'customer',
            id: ret.customerId,
            code: customer?.code || defaultPartyCode('customer', ret.customerId),
            name: customer?.name || ret.customerName,
            nameAr: customer?.nameAr || customer?.name || ret.customerName,
            phone: customer?.phone || undefined,
            address: customer?.address || undefined,
            taxId: customer?.taxId || undefined,
          }
        : { kind: 'walk_in', id: null, name: ret.customerName || 'Walk-in Customer' },
      items,
      totals: {
        grossSubtotal,
        lineDiscount,
        invoiceDiscount: 0,
        totalDiscount: lineDiscount,
        taxableAmount: round2(Math.max(0, ret.total - taxAmount)),
        taxRate: taxAmount > 0 && ret.total > taxAmount ? round2(taxAmount / (ret.total - taxAmount)) : 0,
        taxAmount,
        pricesIncludeVat: false,
        extraCharges: [],
        netInvoiceTotal: round2(ret.total),
      },
      paymentAtIssue: {
        paymentMethod: ret.refundTenders?.[0]?.method || 'cash',
        paymentStatus: 'returned',
        tenderedAmount: refund,
        changeAmount: 0,
        paidAtIssue: refund,
        advanceApplied: 0,
        tenders: (ret.refundTenders || []).map(t => ({
          id: t.id,
          method: t.method,
          accountName: t.accountName,
          amount: round2(t.amount),
          createdAt: t.createdAt,
        })),
        invoiceRemainingAtIssue: credited,
        previousBalance: null,
        previousBalanceKnown: false,
        totalBalanceDueAtIssue: credited,
      },
      issuedBy: ret.createdBy || '',
      notes: ret.notes || undefined,
    };
  }

  // Exchange document snapshot
  const ex = doc as ExchangeInvoice;
  const customer = ex.customerId ? state.customers.find(c => c.id === ex.customerId) : undefined;
  const mapExItem = (line: SaleInvoice['items'][number]) => {
    const cat = catalogById.get(line.itemId);
    return {
      itemId: line.itemId,
      code: line.barcode || cat?.barcode || line.itemId,
      itemName: line.itemName || cat?.name || line.itemId,
      itemNameAr: cat?.nameAr,
      unit: line.unit || cat?.unit || undefined,
      quantity: line.quantity,
      unitPrice: round2(line.unitPrice),
      discount: round2(line.discount || 0),
      total: round2(line.total ?? (line.unitPrice * line.quantity - (line.discount || 0))),
    };
  };
  const newItems = ex.newItems.map(mapExItem);
  return {
    version: 1,
    issuedAt: ex.createdAt,
    businessDate: ex.businessDate || ex.createdAt.slice(0, 10),
    language,
    templateVersion: design.version ?? 1,
    templateRenderer: resolveInvoiceRenderer(design),
    currency: company.currency || 'EGP',
    currencySymbol: company.currencySymbol || '',
    company: companyBlock,
    branch,
    warehouse: resolveWarehouseInfo(state.warehouses, ex.replacementWarehouseId || ex.warehouseId),
    party: ex.customerId
      ? {
          kind: 'customer',
          id: ex.customerId,
          code: customer?.code || defaultPartyCode('customer', ex.customerId),
          name: customer?.name || ex.customerName,
          nameAr: customer?.nameAr || customer?.name || ex.customerName,
          phone: customer?.phone || undefined,
          address: customer?.address || undefined,
          taxId: customer?.taxId || undefined,
        }
      : { kind: 'walk_in', id: null, name: ex.customerName || 'Walk-in Customer' },
    items: newItems,
    totals: {
      grossSubtotal: round2(ex.newTotal),
      lineDiscount: 0,
      invoiceDiscount: 0,
      totalDiscount: 0,
      taxableAmount: round2(Math.max(0, ex.newTotal - (ex.newTaxAmount || 0))),
      taxRate: 0,
      taxAmount: round2((ex.newTaxAmount || 0) - (ex.returnedTaxAmount || 0)),
      pricesIncludeVat: false,
      extraCharges: [],
      netInvoiceTotal: round2(ex.priceDifference),
    },
    paymentAtIssue: {
      paymentMethod: ex.paymentMethod || 'cash',
      paymentStatus: Math.abs(ex.priceDifference - ex.paid) < 0.01 ? 'paid' : 'partial',
      tenderedAmount: round2(Math.abs(ex.paid)),
      changeAmount: 0,
      paidAtIssue: round2(ex.paid),
      advanceApplied: 0,
      tenders: (ex.tenders || []).map(t => ({
        id: t.id,
        method: t.method,
        accountName: t.accountName,
        amount: round2(t.amount),
        createdAt: t.createdAt,
      })),
      invoiceRemainingAtIssue: round2(ex.priceDifference - ex.paid),
      previousBalance: null,
      previousBalanceKnown: false,
      totalBalanceDueAtIssue: round2(ex.priceDifference - ex.paid),
    },
    issuedBy: ex.createdBy || '',
    notes: ex.notes || undefined,
  };
}

// ------------------------------------------------------------
// Unified Display Model Builder (Single Source of Truth)
// ------------------------------------------------------------

export interface UnifiedInvoiceBuildOptions {
  mode?: InvoiceViewMode;
  party?: Customer | Supplier;
  isRTL?: boolean;
  /** Optional approved QR image data URL (suppressed automatically on drafts, reversed, and statement mode). */
  qrImageData?: string;
  qrPendingNotice?: string;
  /** Explicit override for statement generation timestamp (useful for deterministic tests). */
  statementGeneratedAt?: string;
}

export function buildUnifiedInvoiceModel(
  state: AppState,
  doc: SaleInvoice | PurchaseInvoice | ReturnInvoice | ExchangeInvoice,
  type: InvoiceType,
  options: UnifiedInvoiceBuildOptions = {},
): UnifiedNormalizedInvoice {
  const mode: InvoiceViewMode = options.mode ?? 'original';
  const company = state.company;
  const design = state.invoiceDesign;
  const catalogById = new Map((state.items || []).map(it => [it.id, it]));

  if (type === 'return') {
    return buildReturnNormalizedInvoice(state, doc as ReturnInvoice, options);
  }
  if (type === 'exchange') {
    return buildExchangeNormalizedInvoice(state, doc as ExchangeInvoice, options);
  }

  const isSale = type === 'sale';
  const invoice = doc as SaleInvoice | PurchaseInvoice;
  const lifecycleStatus: FinancialDocumentStatus = invoice.lifecycleStatus || 'posted';
  const snapshot = invoice.issueSnapshot;
  const useSnapshot = mode === 'original' && Boolean(snapshot);

  const partyRecord = options.party
    ?? (isSale
      ? (invoice as SaleInvoice).customerId
        ? state.customers.find(c => c.id === (invoice as SaleInvoice).customerId)
        : undefined
      : state.suppliers.find(s => s.id === (invoice as PurchaseInvoice).supplierId));

  const isWalkIn = isSale && !(invoice as SaleInvoice).customerId;
  const branch = snapshot?.branch ?? resolveBranchInfo(state.branches, invoice.branchId);
  const warehouse = snapshot?.warehouse ?? resolveWarehouseInfo(state.warehouses, invoice.warehouseId);

  // Company block: historical snapshot in original mode, current company otherwise
  const resolvedLogo = resolveSnapshotLogo(
    useSnapshot ? snapshot?.company.logoRef : undefined,
    company,
    design,
  );
  const companySnapshot: NormalizedInvoiceCompany = useSnapshot && snapshot
    ? {
        name: snapshot.company.name,
        nameAr: snapshot.company.nameAr,
        address: snapshot.company.address,
        phone: snapshot.company.phone,
        email: snapshot.company.email,
        commercialRegistration: snapshot.company.commercialRegistration,
        taxId: snapshot.company.taxId,
        logo: resolvedLogo,
        logoRef: snapshot.company.logoRef,
        currency: snapshot.currency,
        currencySymbol: snapshot.currencySymbol,
        ownerName1: snapshot.company.ownerName1,
        ownerName2: snapshot.company.ownerName2,
      }
    : {
        name: company.name || '',
        nameAr: company.nameAr || company.name || '',
        address: company.address || '',
        phone: company.phone || '',
        email: company.email || '',
        commercialRegistration: company.commercialRegistration || undefined,
        taxId: company.taxId || undefined,
        logo: resolvedLogo,
        currency: company.currency || 'EGP',
        currencySymbol: company.currencySymbol || '',
        ownerName1: company.ownerName1,
        ownerName2: company.ownerName2,
      };

  // Party block: strictly Customer/Walk-in on sales, Supplier on purchases (never mixed)
  const party: NormalizedInvoiceParty = useSnapshot && snapshot
    ? { ...snapshot.party }
    : isSale
      ? isWalkIn
        ? { kind: 'walk_in', id: null, name: (invoice as SaleInvoice).customerName || '' }
        : {
            kind: 'customer',
            id: (invoice as SaleInvoice).customerId,
            code: (partyRecord as Customer | undefined)?.code
              || ((invoice as SaleInvoice).customerId ? defaultPartyCode('customer', (invoice as SaleInvoice).customerId!) : undefined),
            name: partyRecord?.name || (invoice as SaleInvoice).customerName,
            nameAr: partyRecord?.nameAr || partyRecord?.name || (invoice as SaleInvoice).customerName,
            phone: partyRecord?.phone || undefined,
            address: partyRecord?.address || undefined,
            email: partyRecord?.email || undefined,
            taxId: (partyRecord as Customer | undefined)?.taxId || undefined,
          }
      : {
          kind: 'supplier',
          id: (invoice as PurchaseInvoice).supplierId || null,
          code: (partyRecord as Supplier | undefined)?.code
            || ((invoice as PurchaseInvoice).supplierId ? defaultPartyCode('supplier', (invoice as PurchaseInvoice).supplierId) : undefined),
          name: partyRecord?.name || (invoice as PurchaseInvoice).supplierName,
          nameAr: partyRecord?.nameAr || partyRecord?.name || (invoice as PurchaseInvoice).supplierName,
          phone: partyRecord?.phone || undefined,
          address: partyRecord?.address || undefined,
          email: partyRecord?.email || undefined,
          taxId: (partyRecord as Supplier | undefined)?.taxId || undefined,
        };

  // Line items: never expose unitCost / purchasePrice
  const items: NormalizedInvoiceItem[] = useSnapshot && snapshot
    ? snapshot.items.map(it => ({
        itemId: it.itemId,
        code: it.code,
        barcode: it.code,
        itemName: it.itemName,
        itemNameAr: it.itemNameAr,
        unit: it.unit,
        unitDetail: it.unitDetail,
        quantity: it.quantity,
        unitPrice: it.unitPrice,
        discount: it.discount,
        taxRate: it.taxRate,
        taxAmount: it.taxAmount,
        total: it.total,
        totalInclTax: it.totalInclTax,
        batchNumber: it.batchNumber,
        expiryDate: it.expiryDate,
      }))
    : invoice.items.map(line => {
        const cat = catalogById.get(line.itemId);
        const code = ('barcode' in line && line.barcode) || cat?.barcode || line.itemId;
        return {
          itemId: line.itemId,
          code,
          barcode: code,
          itemName: line.itemName || cat?.name || line.itemId,
          itemNameAr: cat?.nameAr,
          unit: ('unit' in line && line.unit) || cat?.unit || undefined,
          unitDetail: 'unitDetail' in line ? line.unitDetail : undefined,
          quantity: line.quantity,
          unitPrice: round2(line.unitPrice),
          discount: round2(line.discount || 0),
          taxRate: line.taxRate,
          taxAmount: line.taxAmount !== undefined ? round2(line.taxAmount) : undefined,
          total: round2(line.total ?? (line.unitPrice * line.quantity - (line.discount || 0))),
          totalInclTax: line.totalInclTax !== undefined ? round2(line.totalInclTax) : undefined,
          batchNumber: 'batchNumber' in line ? line.batchNumber : undefined,
          expiryDate: 'expiryDate' in line ? line.expiryDate : undefined,
        };
      });

  // Totals block
  const totals: NormalizedInvoiceTotals = useSnapshot && snapshot
    ? {
        grossSubtotal: snapshot.totals.grossSubtotal,
        lineDiscount: snapshot.totals.lineDiscount,
        invoiceDiscount: snapshot.totals.invoiceDiscount,
        totalDiscount: snapshot.totals.totalDiscount,
        taxableAmount: snapshot.totals.taxableAmount,
        taxRate: snapshot.totals.taxRate,
        taxAmount: snapshot.totals.taxAmount,
        pricesIncludeVat: snapshot.totals.pricesIncludeVat,
        extraCharges: snapshot.totals.extraCharges,
        shippingCost: snapshot.totals.shippingCost || 0,
        total: snapshot.totals.netInvoiceTotal,
      }
    : (() => {
        const computedGross = items.length > 0
          ? round2(items.reduce((s, it) => s + it.unitPrice * it.quantity, 0))
          : round2(invoice.subtotal || invoice.total);
        const lineDiscount = round2(items.reduce((s, it) => s + (it.discount || 0), 0));
        const totalDiscount = round2(Math.max(lineDiscount, invoice.discount || 0));
        const invoiceDiscount = round2(Math.max(0, totalDiscount - lineDiscount));
        const taxAmount = round2(invoice.taxAmount || 0);
        const taxRate = invoice.taxRate ?? (taxAmount > 0 && invoice.taxableAmount ? round2(taxAmount / invoice.taxableAmount) : 0);
        const taxableAmount = invoice.taxableAmount !== undefined
          ? round2(invoice.taxableAmount)
          : round2(Math.max(0, computedGross - totalDiscount));
        const extraCharges = (invoice.extraCharges || []).filter(c => c.amount > 0).map(c => ({
          description: c.description,
          amount: round2(c.amount),
        }));
        const shippingCost = 'shippingCost' in invoice ? round2(invoice.shippingCost || 0) : 0;
        return {
          grossSubtotal: computedGross,
          lineDiscount,
          invoiceDiscount,
          totalDiscount,
          taxableAmount,
          taxRate,
          taxAmount,
          pricesIncludeVat: Boolean(invoice.pricesIncludeVat),
          extraCharges,
          shippingCost,
          total: round2(invoice.total),
        };
      })();

  // Payments & Balance block — strict separation of Original vs Statement + zero double-deduction
  const inferred = inferPaidAtIssue(invoice, state.transactions);
  const paidAtIssue = useSnapshot && snapshot
    ? snapshot.paymentAtIssue.paidAtIssue
    : inferred.paidAtIssue;

  const rawAdvanceApplied = useSnapshot && snapshot
    ? snapshot.paymentAtIssue.advanceApplied
    : isSale && typeof (invoice as SaleInvoice).advanceApplied === 'number'
      ? round2(Math.max(0, (invoice as SaleInvoice).advanceApplied!))
      : 0;
  const advanceIncludedInPreviousBalance = useSnapshot && snapshot
    ? Boolean(snapshot.paymentAtIssue.advanceIncludedInPreviousBalance)
    : Boolean(isSale && (invoice as SaleInvoice).advanceIncludedInPreviousBalance);
  const effectiveAdvanceAtIssue = advanceIncludedInPreviousBalance ? 0 : rawAdvanceApplied;

  const tenderedAmount = useSnapshot && snapshot
    ? snapshot.paymentAtIssue.tenderedAmount
    : isSale && typeof (invoice as SaleInvoice).tenderedAmount === 'number'
      ? round2(Math.max(paidAtIssue, (invoice as SaleInvoice).tenderedAmount!))
      : paidAtIssue;
  const changeAmount = useSnapshot && snapshot
    ? snapshot.paymentAtIssue.changeAmount
    : isSale && typeof (invoice as SaleInvoice).changeAmount === 'number'
      ? round2(Math.max(0, (invoice as SaleInvoice).changeAmount!))
      : round2(Math.max(0, tenderedAmount - paidAtIssue));

  const tendersAtIssue: NormalizedPaymentRecord[] = useSnapshot && snapshot
    ? snapshot.paymentAtIssue.tenders.map(t => ({
        id: t.id,
        kind: 'issue',
        method: t.method,
        accountName: t.accountName,
        amount: t.amount,
        date: t.createdAt,
      }))
    : inferred.issueTenders;

  // Historical previous balance (never guessed from live party balance or single prior open invoice)
  const previousBalanceKnown = !isWalkIn && (
    useSnapshot && snapshot
      ? snapshot.paymentAtIssue.previousBalanceKnown
      : typeof invoice.previousBalance === 'number' && Number.isFinite(invoice.previousBalance)
  );
  const previousBalance = !previousBalanceKnown
    ? null
    : useSnapshot && snapshot
      ? snapshot.paymentAtIssue.previousBalance
      : round2(invoice.previousBalance!);

  let subsequentDirectCollections = 0;
  let voucherAllocated = 0;
  let adjustmentsCredit = 0;
  let adjustmentLines: NormalizedInvoiceAdjustmentLine[] | undefined;
  let subsequentPayments: NormalizedPaymentRecord[] = [];
  let invoiceRemaining = round2(Math.max(0, totals.total - paidAtIssue - effectiveAdvanceAtIssue));
  let livePartyBalance: number | undefined;

  if (mode === 'statement') {
    subsequentDirectCollections = inferred.subsequentDirectCollections;
    const linkedAllocs = (state.paymentAllocations || []).filter(a => a.invoiceId === invoice.id);
    voucherAllocated = round2(linkedAllocs.reduce((sum, a) => sum + (a.amount || 0), 0));
    subsequentPayments = [
      ...inferred.laterTenders,
      ...linkedAllocs.map((a): NormalizedPaymentRecord => ({
        id: a.id,
        kind: 'voucher',
        ref: a.voucherRef,
        amount: round2(a.amount),
        date: a.createdAt,
        createdBy: a.createdBy,
      })),
    ].sort((a, b) => a.date.localeCompare(b.date));

    if (isSale) {
      const linkedReturns = (state.returns || []).filter(r => r.originalInvoiceId === invoice.id);
      const linkedExchanges = (state.exchanges || []).filter(ex => ex.originalInvoiceId === invoice.id);
      const linkedNotes = (state.creditDebitNotes || []).filter(
        n => n.partyType === 'customer' && n.originalInvoiceId === invoice.id && n.settlementMode !== 'cash',
      );

      const returnCredit = round2(
        linkedReturns.reduce((sum, r) => sum + Math.max(0, round2((r.total || 0) - (r.refund || 0))), 0),
      );
      const exchangeCredit = round2(
        linkedExchanges.reduce((sum, ex) => sum + Math.max(0, round2(-((ex.priceDifference || 0) - (ex.paid || 0)))), 0),
      );
      const notesNetCredit = round2(
        linkedNotes.reduce((sum, n) => {
          const val = round2(n.totalInclTax ?? n.amount ?? 0);
          return sum + (n.direction === 'credit' ? val : -val);
        }, 0),
      );
      adjustmentsCredit = round2(Math.max(0, returnCredit + exchangeCredit + Math.max(0, notesNetCredit)));

      // Match getInvoiceEffectiveRemaining exactly, additionally honoring any separate uncounted advanceApplied
      const baseEffectiveRemaining = getInvoiceEffectiveRemaining(state, invoice);
      const netRemainingWithAdvanceAndNotes = round2(
        Math.max(0, baseEffectiveRemaining - effectiveAdvanceAtIssue - notesNetCredit),
      );
      invoiceRemaining = netRemainingWithAdvanceAndNotes;

      const lines: NormalizedInvoiceAdjustmentLine[] = [
        ...linkedReturns.map((r): NormalizedInvoiceAdjustmentLine => ({
          ref: r.returnNumber,
          kind: 'return',
          date: r.businessDate || r.createdAt,
          returnedSummary: r.items.map(i => `${i.itemName} × ${i.quantity}`).join('، '),
          netDelta: -round2(r.total || 0),
          paidDelta: -round2(r.refund || 0),
        })),
        ...linkedExchanges.map((ex): NormalizedInvoiceAdjustmentLine => ({
          ref: ex.exchangeNumber,
          kind: 'exchange',
          date: ex.businessDate || ex.createdAt,
          returnedSummary: ex.returnedItems.map(i => `${i.itemName} × ${i.quantity}`).join('، '),
          replacementSummary: ex.newItems.map(i => `${i.itemName} × ${i.quantity}`).join('، '),
          netDelta: round2(ex.priceDifference || 0),
          paidDelta: round2(ex.paid || 0),
        })),
        ...linkedNotes.map((n): NormalizedInvoiceAdjustmentLine => ({
          ref: n.number,
          kind: n.direction === 'credit' ? 'credit_note' : 'debit_note',
          date: n.businessDate || n.createdAt,
          returnedSummary: n.reason || (n.direction === 'credit' ? 'Credit Note' : 'Debit Note'),
          netDelta: n.direction === 'credit' ? -round2(n.totalInclTax ?? n.amount) : round2(n.totalInclTax ?? n.amount),
          paidDelta: 0,
        })),
      ];
      if (lines.length > 0) adjustmentLines = lines;

      if (!isWalkIn && (invoice as SaleInvoice).customerId) {
        const custId = (invoice as SaleInvoice).customerId!;
        const ledgerRows = customerLedger(state).filter(r => r.customerId === custId);
        livePartyBalance = ledgerRows.length > 0
          ? round2(ledgerRows.reduce((s, r) => s + r.debit - r.credit, 0))
          : partyRecord?.balance;
      }
    } else {
      invoiceRemaining = getInvoiceEffectiveRemaining(state, invoice);
      if (partyRecord) livePartyBalance = round2(partyRecord.balance);
    }
  }

  const totalPaidAll = round2(
    paidAtIssue + effectiveAdvanceAtIssue + subsequentDirectCollections + voucherAllocated,
  );

  // Final total due highlighted in the royal blue bar
  const totalBalanceDue = mode === 'statement' && !isWalkIn && typeof livePartyBalance === 'number'
    ? livePartyBalance
    : !isWalkIn && previousBalanceKnown && previousBalance !== null
      ? round2(invoiceRemaining + previousBalance)
      : invoiceRemaining;

  const paymentMethod: PaymentMethod = useSnapshot && snapshot
    ? snapshot.paymentAtIssue.paymentMethod
    : isSale
      ? (invoice as SaleInvoice).paymentMethod
      : (invoice.tenders?.[0]?.method || (invoice.paid >= invoice.total ? 'cash' : 'credit'));

  const paymentStatus: PaymentStatus = mode === 'statement'
    ? (invoiceRemaining <= 0.005 ? 'paid' : totalPaidAll > 0 ? 'partial' : invoice.paymentStatus)
    : (useSnapshot && snapshot ? snapshot.paymentAtIssue.paymentStatus : invoice.paymentStatus);

  const payments: NormalizedInvoicePayments = {
    paymentMethod,
    paymentStatus,
    tenderedAmount,
    changeAmount,
    paidAtIssue,
    advanceApplied: rawAdvanceApplied,
    advanceIncludedInPreviousBalance,
    subsequentDirectCollections,
    voucherAllocated,
    totalPaidAll,
    adjustmentsCredit,
    invoiceRemaining,
    previousBalance,
    previousBalanceKnown,
    previousBalanceDirection: previousBalance !== null ? directionOf(previousBalance) : 'zero',
    livePartyBalance,
    totalBalanceDue,
    totalBalanceDirection: directionOf(totalBalanceDue),
    tendersAtIssue,
    subsequentPayments,
  };

  // QR rules (§8.3 & §10.1): never show original share QR on drafts, reversed, or updated statements
  const qrAllowed = mode === 'original' && lifecycleStatus === 'posted' && isSafeInvoiceImageData(options.qrImageData);

  const reversal = lifecycleStatus === 'reversed' && invoice.reversedAt
    ? {
        reversedAt: invoice.reversedAt,
        reversedBy: invoice.reversedBy || '',
        reversalReason: invoice.reversalReason || undefined,
      }
    : undefined;

  return {
    id: invoice.id,
    type,
    mode,
    lifecycleStatus,
    invoiceNumber: invoice.invoiceNumber,
    partyName: party.name || '',
    createdBy: useSnapshot && snapshot ? snapshot.issuedBy : (invoice.createdBy || ''),
    createdAt: useSnapshot && snapshot ? snapshot.issuedAt : invoice.createdAt,
    businessDate: useSnapshot && snapshot ? snapshot.businessDate : invoice.businessDate,
    dueDate: useSnapshot && snapshot ? snapshot.dueDate : invoice.dueDate,
    notes: useSnapshot && snapshot ? snapshot.notes : (invoice.notes || undefined),
    items,
    subtotal: totals.grossSubtotal,
    discount: totals.totalDiscount,
    taxAmount: totals.taxAmount,
    taxRate: totals.taxRate,
    pricesIncludeVat: totals.pricesIncludeVat,
    extraCharges: totals.extraCharges,
    shippingCost: totals.shippingCost,
    total: totals.total,
    paid: mode === 'original' ? paidAtIssue : round2(invoice.paid),
    tenderedAmount,
    changeAmount,
    remaining: invoiceRemaining,
    previousBalance: previousBalance ?? 0,
    previousBalanceInvoiceRef: useSnapshot && snapshot
      ? snapshot.paymentAtIssue.previousBalanceInvoiceRef
      : ('previousBalanceInvoiceRef' in invoice ? invoice.previousBalanceInvoiceRef : undefined),
    downPayment: round2(paidAtIssue + effectiveAdvanceAtIssue),
    netAmount: totalBalanceDue,
    ...(adjustmentsCredit > 0 ? { adjustmentsCredit } : {}),
    ...(voucherAllocated > 0 ? { voucherAllocated } : {}),
    ...(mode === 'statement' ? { effectiveRemaining: invoiceRemaining } : {}),
    ...(adjustmentLines && adjustmentLines.length > 0 ? { adjustmentLines } : {}),
    ownerName1: companySnapshot.ownerName1,
    ownerName2: companySnapshot.ownerName2,
    statementGeneratedAt: mode === 'statement' ? (options.statementGeneratedAt || new Date().toISOString()) : undefined,
    isHistoricalSnapshot: useSnapshot,
    isReconstructedLegacy: mode === 'original' && !snapshot,
    templateVersion: snapshot?.templateVersion ?? design.version,
    branchName: branch?.name,
    branchNameAr: branch?.nameAr,
    warehouseName: warehouse?.name,
    warehouseNameAr: warehouse?.nameAr,
    companySnapshot,
    party,
    totals,
    payments,
    reversal,
    publicLink: qrAllowed && type === 'sale' ? (invoice as SaleInvoice).pdfShare?.url : undefined,
    qrImageData: qrAllowed ? options.qrImageData : undefined,
    qrPendingNotice: qrAllowed ? options.qrPendingNotice : undefined,
  };
}

export function buildReturnNormalizedInvoice(
  state: AppState,
  ret: ReturnInvoice,
  options: UnifiedInvoiceBuildOptions = {},
): UnifiedNormalizedInvoice {
  const company = state.company;
  const design = state.invoiceDesign;
  const snapshot = ret.issueSnapshot;
  const catalogById = new Map((state.items || []).map(it => [it.id, it]));
  const customer = (options.party as Customer | undefined)
    ?? (ret.customerId ? state.customers.find(c => c.id === ret.customerId) : undefined);
  const branch = snapshot?.branch ?? resolveBranchInfo(state.branches, ret.branchId);
  const warehouse = snapshot?.warehouse ?? resolveWarehouseInfo(state.warehouses, ret.warehouseId);
  const resolvedLogo = resolveSnapshotLogo(snapshot?.company.logoRef, company, design);

  const companySnapshot: NormalizedInvoiceCompany = snapshot
    ? { ...snapshot.company, logo: resolvedLogo, currency: snapshot.currency, currencySymbol: snapshot.currencySymbol }
    : {
        name: company.name || '',
        nameAr: company.nameAr || company.name || '',
        address: company.address || '',
        phone: company.phone || '',
        email: company.email || '',
        commercialRegistration: company.commercialRegistration || undefined,
        taxId: company.taxId || undefined,
        logo: resolvedLogo,
        currency: company.currency || 'EGP',
        currencySymbol: company.currencySymbol || '',
        ownerName1: company.ownerName1,
        ownerName2: company.ownerName2,
      };

  const party: NormalizedInvoiceParty = snapshot
    ? { ...snapshot.party }
    : ret.customerId
      ? {
          kind: 'customer',
          id: ret.customerId,
          code: customer?.code || defaultPartyCode('customer', ret.customerId),
          name: customer?.name || ret.customerName,
          nameAr: customer?.nameAr || customer?.name || ret.customerName,
          phone: customer?.phone || undefined,
          address: customer?.address || undefined,
          taxId: customer?.taxId || undefined,
        }
      : { kind: 'walk_in', id: null, name: ret.customerName || '' };

  const items: NormalizedInvoiceItem[] = snapshot
    ? snapshot.items.map(it => ({ ...it, barcode: it.code }))
    : ret.items.map(line => {
        const cat = catalogById.get(line.itemId);
        const code = line.barcode || cat?.barcode || line.itemId;
        return {
          itemId: line.itemId,
          code,
          barcode: code,
          itemName: line.itemName || cat?.name || line.itemId,
          itemNameAr: cat?.nameAr,
          unit: line.unit || cat?.unit || undefined,
          quantity: line.quantity,
          unitPrice: round2(line.unitPrice),
          discount: round2(line.discount || 0),
          total: round2(line.total ?? (line.unitPrice * line.quantity - (line.discount || 0))),
        };
      });

  const grossSubtotal = round2(items.reduce((s, it) => s + it.unitPrice * it.quantity, 0));
  const lineDiscount = round2(items.reduce((s, it) => s + (it.discount || 0), 0));
  const taxAmount = round2(ret.taxAmount || 0);
  const total = round2(ret.total);
  const refundedCash = round2(Math.max(0, ret.refund || 0));
  const creditedToAccount = round2(Math.max(0, total - refundedCash));

  const totals: NormalizedInvoiceTotals = {
    grossSubtotal,
    lineDiscount,
    invoiceDiscount: 0,
    totalDiscount: lineDiscount,
    taxableAmount: round2(Math.max(0, total - taxAmount)),
    taxRate: taxAmount > 0 && total > taxAmount ? round2(taxAmount / (total - taxAmount)) : 0,
    taxAmount,
    pricesIncludeVat: false,
    extraCharges: [],
    shippingCost: 0,
    total,
  };

  const refundTenders: NormalizedPaymentRecord[] = (ret.refundTenders || []).map(t => ({
    id: t.id,
    kind: 'refund',
    method: t.method,
    accountName: t.accountName,
    amount: round2(t.amount),
    date: t.createdAt,
    createdBy: t.createdBy,
  }));

  const payments: NormalizedInvoicePayments = {
    paymentMethod: ret.refundTenders?.[0]?.method || 'cash',
    paymentStatus: 'returned',
    tenderedAmount: refundedCash,
    changeAmount: 0,
    paidAtIssue: refundedCash,
    advanceApplied: 0,
    advanceIncludedInPreviousBalance: false,
    subsequentDirectCollections: 0,
    voucherAllocated: 0,
    totalPaidAll: refundedCash,
    adjustmentsCredit: creditedToAccount,
    invoiceRemaining: creditedToAccount,
    previousBalance: null,
    previousBalanceKnown: false,
    previousBalanceDirection: 'zero',
    totalBalanceDue: creditedToAccount,
    totalBalanceDirection: creditedToAccount > 0 ? 'credit' : 'zero',
    tendersAtIssue: refundTenders,
    subsequentPayments: [],
  };

  return {
    id: ret.id,
    type: 'return',
    mode: 'original',
    lifecycleStatus: 'posted',
    invoiceNumber: ret.returnNumber,
    originalInvoiceNumber: ret.originalInvoiceNumber,
    partyName: party.name,
    createdBy: ret.createdBy || '',
    createdAt: ret.createdAt,
    businessDate: ret.businessDate,
    notes: ret.notes || undefined,
    items,
    subtotal: grossSubtotal,
    discount: lineDiscount,
    taxAmount,
    taxRate: totals.taxRate,
    extraCharges: [],
    total,
    paid: refundedCash,
    tenderedAmount: refundedCash,
    changeAmount: 0,
    remaining: creditedToAccount,
    previousBalance: 0,
    downPayment: refundedCash,
    netAmount: creditedToAccount,
    ownerName1: companySnapshot.ownerName1,
    ownerName2: companySnapshot.ownerName2,
    isHistoricalSnapshot: Boolean(snapshot),
    isReconstructedLegacy: !snapshot,
    branchName: branch?.name,
    branchNameAr: branch?.nameAr,
    warehouseName: warehouse?.name,
    warehouseNameAr: warehouse?.nameAr,
    companySnapshot,
    party,
    totals,
    payments,
    returnDetails: {
      refundedCash,
      creditedToAccount,
      originalInvoiceNumber: ret.originalInvoiceNumber,
    },
  };
}

export function buildExchangeNormalizedInvoice(
  state: AppState,
  ex: ExchangeInvoice,
  options: UnifiedInvoiceBuildOptions = {},
): UnifiedNormalizedInvoice {
  const company = state.company;
  const design = state.invoiceDesign;
  const snapshot = ex.issueSnapshot;
  const catalogById = new Map((state.items || []).map(it => [it.id, it]));
  const customer = (options.party as Customer | undefined)
    ?? (ex.customerId ? state.customers.find(c => c.id === ex.customerId) : undefined);
  const branch = snapshot?.branch ?? resolveBranchInfo(state.branches, ex.branchId);
  const returnWh = resolveWarehouseInfo(state.warehouses, ex.returnWarehouseId || ex.warehouseId);
  const replacementWh = resolveWarehouseInfo(state.warehouses, ex.replacementWarehouseId || ex.warehouseId);
  const resolvedLogo = resolveSnapshotLogo(snapshot?.company.logoRef, company, design);

  const companySnapshot: NormalizedInvoiceCompany = snapshot
    ? { ...snapshot.company, logo: resolvedLogo, currency: snapshot.currency, currencySymbol: snapshot.currencySymbol }
    : {
        name: company.name || '',
        nameAr: company.nameAr || company.name || '',
        address: company.address || '',
        phone: company.phone || '',
        email: company.email || '',
        commercialRegistration: company.commercialRegistration || undefined,
        taxId: company.taxId || undefined,
        logo: resolvedLogo,
        currency: company.currency || 'EGP',
        currencySymbol: company.currencySymbol || '',
        ownerName1: company.ownerName1,
        ownerName2: company.ownerName2,
      };

  const party: NormalizedInvoiceParty = snapshot
    ? { ...snapshot.party }
    : ex.customerId
      ? {
          kind: 'customer',
          id: ex.customerId,
          code: customer?.code || defaultPartyCode('customer', ex.customerId),
          name: customer?.name || ex.customerName,
          nameAr: customer?.nameAr || customer?.name || ex.customerName,
          phone: customer?.phone || undefined,
          address: customer?.address || undefined,
          taxId: customer?.taxId || undefined,
        }
      : { kind: 'walk_in', id: null, name: ex.customerName || '' };

  const mapLine = (line: SaleInvoice['items'][number]): NormalizedInvoiceItem => {
    const cat = catalogById.get(line.itemId);
    const code = line.barcode || cat?.barcode || line.itemId;
    return {
      itemId: line.itemId,
      code,
      barcode: code,
      itemName: line.itemName || cat?.name || line.itemId,
      itemNameAr: cat?.nameAr,
      unit: line.unit || cat?.unit || undefined,
      quantity: line.quantity,
      unitPrice: round2(line.unitPrice),
      discount: round2(line.discount || 0),
      total: round2(line.total ?? (line.unitPrice * line.quantity - (line.discount || 0))),
    };
  };

  const returnedItems = ex.returnedItems.map(mapLine);
  const replacementItems = ex.newItems.map(mapLine);
  const diff = round2(ex.priceDifference);
  const settled = round2(ex.paid);
  const remainingDiff = round2(diff - settled);

  const totals: NormalizedInvoiceTotals = {
    grossSubtotal: round2(ex.newTotal),
    lineDiscount: 0,
    invoiceDiscount: 0,
    totalDiscount: 0,
    taxableAmount: round2(Math.max(0, ex.newTotal - (ex.newTaxAmount || 0))),
    taxRate: 0,
    taxAmount: round2((ex.newTaxAmount || 0) - (ex.returnedTaxAmount || 0)),
    pricesIncludeVat: false,
    extraCharges: [],
    shippingCost: 0,
    total: diff,
  };

  const payments: NormalizedInvoicePayments = {
    paymentMethod: ex.paymentMethod || 'cash',
    paymentStatus: Math.abs(remainingDiff) < 0.01 ? 'paid' : 'partial',
    tenderedAmount: round2(Math.abs(settled)),
    changeAmount: 0,
    paidAtIssue: settled,
    advanceApplied: 0,
    advanceIncludedInPreviousBalance: false,
    subsequentDirectCollections: 0,
    voucherAllocated: 0,
    totalPaidAll: settled,
    adjustmentsCredit: 0,
    invoiceRemaining: remainingDiff,
    previousBalance: null,
    previousBalanceKnown: false,
    previousBalanceDirection: 'zero',
    totalBalanceDue: remainingDiff,
    totalBalanceDirection: directionOf(remainingDiff),
    tendersAtIssue: (ex.tenders || []).map(t => ({
      id: t.id,
      kind: diff < 0 ? 'refund' : 'issue',
      method: t.method,
      accountName: t.accountName,
      amount: round2(t.amount),
      date: t.createdAt,
      createdBy: t.createdBy,
    })),
    subsequentPayments: [],
  };

  return {
    id: ex.id,
    type: 'exchange',
    mode: 'original',
    lifecycleStatus: 'posted',
    invoiceNumber: ex.exchangeNumber,
    originalInvoiceNumber: ex.originalInvoiceNumber,
    partyName: party.name,
    createdBy: ex.createdBy || '',
    createdAt: ex.createdAt,
    businessDate: ex.businessDate,
    notes: ex.notes || undefined,
    items: replacementItems,
    subtotal: round2(ex.newTotal),
    discount: 0,
    taxAmount: totals.taxAmount,
    extraCharges: [],
    total: diff,
    paid: settled,
    tenderedAmount: round2(Math.abs(settled)),
    changeAmount: 0,
    remaining: remainingDiff,
    previousBalance: 0,
    downPayment: settled,
    netAmount: remainingDiff,
    ownerName1: companySnapshot.ownerName1,
    ownerName2: companySnapshot.ownerName2,
    isHistoricalSnapshot: Boolean(snapshot),
    isReconstructedLegacy: !snapshot,
    branchName: branch?.name,
    branchNameAr: branch?.nameAr,
    warehouseName: replacementWh?.name,
    warehouseNameAr: replacementWh?.nameAr,
    companySnapshot,
    party,
    totals,
    payments,
    exchangeDetails: {
      returnedItems,
      replacementItems,
      returnedTotal: round2(ex.returnedTotal),
      replacementTotal: round2(ex.newTotal),
      returnedTaxAmount: round2(ex.returnedTaxAmount || 0),
      replacementTaxAmount: round2(ex.newTaxAmount || 0),
      priceDifference: diff,
      paidOrRefunded: settled,
      returnWarehouseName: returnWh ? (options.isRTL ? returnWh.nameAr : returnWh.name) : undefined,
      replacementWarehouseName: replacementWh ? (options.isRTL ? replacementWh.nameAr : replacementWh.name) : undefined,
    },
  };
}

// ------------------------------------------------------------
// Backwards-Compatible Entry Point (delegates to unified math)
// ------------------------------------------------------------

export function normalizeInvoice(
  invoice: SaleInvoice | PurchaseInvoice,
  party?: Customer | Supplier,
  previousBalance?: number,
  company?: { ownerName1?: string; ownerName2?: string },
  catalogItems?: Array<{ id: string; barcode?: string; unit?: string; nameAr?: string }>,
  adjustments?: {
    returns?: ReturnInvoice[];
    exchanges?: ExchangeInvoice[];
    paymentAllocations?: PaymentAllocation[];
    creditDebitNotes?: CreditDebitNote[];
    transactions?: Transaction[];
  },
): NormalizedInvoice {
  const isSale = 'customerName' in invoice;
  const isWalkIn = isSale && !invoice.customerId;
  const hasExplicitPrev = !isWalkIn && typeof previousBalance === 'number' && Number.isFinite(previousBalance);
  const hasInvoicePrev = !isWalkIn && typeof invoice.previousBalance === 'number' && Number.isFinite(invoice.previousBalance);
  const resolvedPrev = hasExplicitPrev
    ? round2(previousBalance!)
    : hasInvoicePrev
      ? round2(invoice.previousBalance!)
      : null;

  const paidAtIssue = round2(Math.max(0, invoice.paidAtIssue ?? invoice.paid ?? 0));
  // Never double-deduct downPayment when it mirrors paid (legacy normalizeSaleInvoice wrote downPayment: paid).
  const rawAdvance = isSale && typeof invoice.advanceApplied === 'number' && invoice.advanceApplied > 0
    ? round2(invoice.advanceApplied)
    : 0;
  const advanceInPrev = Boolean(isSale && invoice.advanceIncludedInPreviousBalance);
  const effectiveAdvance = advanceInPrev ? 0 : rawAdvance;

  const catalogMap = catalogItems ? new Map(catalogItems.map(i => [i.id, i])) : null;
  const items: NormalizedInvoiceItem[] = invoice.items.map(it => {
    const cat = catalogMap?.get(it.itemId);
    const code = ('barcode' in it && it.barcode) || cat?.barcode || it.itemId;
    return {
      itemName: it.itemName,
      itemNameAr: cat?.nameAr,
      itemId: it.itemId,
      code,
      ...(code !== it.itemId ? { barcode: code } : {}),
      unit: ('unit' in it && it.unit) || cat?.unit || undefined,
      quantity: it.quantity,
      unitPrice: round2(it.unitPrice),
      discount: round2(it.discount || 0),
      total: round2(it.total ?? (it.unitPrice * it.quantity - (it.discount || 0))),
    };
  });

  const grossSubtotal = items.length > 0
    ? round2(items.reduce((s, it) => s + it.unitPrice * it.quantity, 0))
    : round2(invoice.subtotal || invoice.total);
  const lineDiscount = round2(items.reduce((s, it) => s + (it.discount || 0), 0));
  const totalDiscount = round2(Math.max(lineDiscount, invoice.discount || 0));
  const invoiceDiscount = round2(Math.max(0, totalDiscount - lineDiscount));
  const taxAmount = round2('taxAmount' in invoice ? (invoice.taxAmount || 0) : 0);
  const taxRate = 'taxRate' in invoice ? (invoice.taxRate || 0) : 0;
  const extraCharges = (invoice.extraCharges || []).filter(c => c.amount > 0);
  const shippingCost = 'shippingCost' in invoice ? round2(invoice.shippingCost || 0) : 0;

  let adjustmentsCredit = 0;
  let voucherAllocated = 0;
  let effectiveRemaining: number | undefined;
  let adjustmentLines: NormalizedInvoiceAdjustmentLine[] | undefined;
  let mode: InvoiceViewMode = 'original';

  if (adjustments && isSale) {
    const linkedReturns = (adjustments.returns || []).filter(r => r.originalInvoiceId === invoice.id);
    const linkedExchanges = (adjustments.exchanges || []).filter(ex => ex.originalInvoiceId === invoice.id);
    const linkedAllocs = (adjustments.paymentAllocations || []).filter(a => a.invoiceId === invoice.id);

    const returnCredit = round2(
      linkedReturns.reduce((sum, r) => sum + Math.max(0, round2((r.total || 0) - (r.refund || 0))), 0),
    );
    const exchangeCredit = round2(
      linkedExchanges.reduce((sum, ex) => sum + Math.max(0, round2(-((ex.priceDifference || 0) - (ex.paid || 0)))), 0),
    );
    voucherAllocated = round2(linkedAllocs.reduce((sum, a) => sum + (a.amount || 0), 0));
    adjustmentsCredit = round2(returnCredit + exchangeCredit);

    if (linkedReturns.length > 0 || linkedExchanges.length > 0 || voucherAllocated > 0) {
      mode = 'statement';
      effectiveRemaining = round2(
        Math.max(0, invoice.total - invoice.paid - effectiveAdvance - voucherAllocated - adjustmentsCredit),
      );
      adjustmentLines = [
        ...linkedReturns.map((r): NormalizedInvoiceAdjustmentLine => ({
          ref: r.returnNumber,
          kind: 'return',
          date: r.businessDate || r.createdAt,
          returnedSummary: r.items.map(i => `${i.itemName} × ${i.quantity}`).join('، '),
          netDelta: -round2(r.total || 0),
          paidDelta: -round2(r.refund || 0),
        })),
        ...linkedExchanges.map((ex): NormalizedInvoiceAdjustmentLine => ({
          ref: ex.exchangeNumber,
          kind: 'exchange',
          date: ex.businessDate || ex.createdAt,
          returnedSummary: ex.returnedItems.map(i => `${i.itemName} × ${i.quantity}`).join('، '),
          replacementSummary: ex.newItems.map(i => `${i.itemName} × ${i.quantity}`).join('، '),
          netDelta: round2(ex.priceDifference || 0),
          paidDelta: round2(ex.paid || 0),
        })),
      ];
    }
  }

  const invoiceRemaining = effectiveRemaining ?? round2(Math.max(0, invoice.total - paidAtIssue - effectiveAdvance));
  const netAmount = resolvedPrev !== null ? round2(invoiceRemaining + resolvedPrev) : invoiceRemaining;
  const partyName = isSale ? invoice.customerName : invoice.supplierName;
  const partyObj: NormalizedInvoiceParty = isSale
    ? isWalkIn
      ? { kind: 'walk_in', id: null, name: partyName || '' }
      : {
          kind: 'customer',
          id: invoice.customerId,
          code: (party as Customer | undefined)?.code || (invoice.customerId ? defaultPartyCode('customer', invoice.customerId) : undefined),
          name: party?.name || partyName || '',
          nameAr: party?.nameAr || party?.name || partyName || '',
          phone: party?.phone || undefined,
          address: party?.address || undefined,
          taxId: (party as Customer | undefined)?.taxId || undefined,
        }
    : {
        kind: 'supplier',
        id: invoice.supplierId || null,
        code: (party as Supplier | undefined)?.code || (invoice.supplierId ? defaultPartyCode('supplier', invoice.supplierId) : undefined),
        name: party?.name || partyName || '',
        nameAr: party?.nameAr || party?.name || partyName || '',
        phone: party?.phone || undefined,
        address: party?.address || undefined,
        taxId: (party as Supplier | undefined)?.taxId || undefined,
      };

  const totals: NormalizedInvoiceTotals = {
    grossSubtotal,
    lineDiscount,
    invoiceDiscount,
    totalDiscount,
    taxableAmount: 'taxableAmount' in invoice && invoice.taxableAmount !== undefined
      ? round2(invoice.taxableAmount)
      : round2(Math.max(0, grossSubtotal - totalDiscount)),
    taxRate,
    taxAmount,
    pricesIncludeVat: Boolean('pricesIncludeVat' in invoice && invoice.pricesIncludeVat),
    extraCharges,
    shippingCost,
    total: round2(invoice.total),
  };

  const normTenderedAmount = isSale && typeof invoice.tenderedAmount === 'number'
    ? round2(Math.max(paidAtIssue, invoice.tenderedAmount))
    : paidAtIssue;
  const normChangeAmount = isSale && typeof invoice.changeAmount === 'number'
    ? round2(Math.max(0, invoice.changeAmount))
    : round2(Math.max(0, normTenderedAmount - paidAtIssue));

  const payments: NormalizedInvoicePayments = {
    paymentMethod: isSale ? invoice.paymentMethod : (invoice.tenders?.[0]?.method || 'cash'),
    paymentStatus: invoice.paymentStatus,
    tenderedAmount: normTenderedAmount,
    changeAmount: normChangeAmount,
    paidAtIssue,
    advanceApplied: rawAdvance,
    advanceIncludedInPreviousBalance: advanceInPrev,
    subsequentDirectCollections: round2(Math.max(0, invoice.paid - paidAtIssue)),
    voucherAllocated,
    totalPaidAll: round2(invoice.paid + effectiveAdvance + voucherAllocated),
    adjustmentsCredit,
    invoiceRemaining,
    previousBalance: resolvedPrev,
    previousBalanceKnown: resolvedPrev !== null,
    previousBalanceDirection: resolvedPrev !== null ? directionOf(resolvedPrev) : 'zero',
    totalBalanceDue: netAmount,
    totalBalanceDirection: directionOf(netAmount),
    tendersAtIssue: (invoice.tenders || []).map(t => ({
      id: t.id,
      kind: 'issue',
      method: t.method,
      accountName: t.accountName,
      amount: round2(t.amount),
      date: t.createdAt,
      createdBy: t.createdBy,
    })),
    subsequentPayments: [],
  };

  return {
    id: invoice.id,
    type: isSale ? 'sale' : 'purchase',
    mode,
    lifecycleStatus: invoice.lifecycleStatus || 'posted',
    invoiceNumber: invoice.invoiceNumber,
    partyName: partyName || '',
    createdBy: invoice.createdBy || '',
    createdAt: invoice.createdAt,
    businessDate: invoice.businessDate,
    dueDate: invoice.dueDate,
    notes: invoice.notes || undefined,
    items,
    subtotal: invoice.subtotal,
    discount: invoice.discount,
    taxAmount,
    taxRate,
    pricesIncludeVat: totals.pricesIncludeVat,
    extraCharges,
    shippingCost,
    total: invoice.total,
    paid: invoice.paid,
    tenderedAmount: normTenderedAmount,
    changeAmount: normChangeAmount,
    remaining: invoiceRemaining,
    previousBalance: resolvedPrev ?? 0,
    previousBalanceInvoiceRef: 'previousBalanceInvoiceRef' in invoice ? invoice.previousBalanceInvoiceRef : undefined,
    downPayment: round2(paidAtIssue + effectiveAdvance),
    netAmount,
    ...(adjustmentsCredit > 0 ? { adjustmentsCredit } : {}),
    ...(voucherAllocated > 0 ? { voucherAllocated } : {}),
    ...(effectiveRemaining !== undefined ? { effectiveRemaining } : {}),
    ...(adjustmentLines && adjustmentLines.length > 0 ? { adjustmentLines } : {}),
    ownerName1: company?.ownerName1,
    ownerName2: company?.ownerName2,
    isHistoricalSnapshot: Boolean(invoice.issueSnapshot),
    isReconstructedLegacy: !invoice.issueSnapshot,
    party: partyObj,
    totals,
    payments,
  };
}

// ------------------------------------------------------------
// Last Printable Sale Selector (§8.3)
// Strictly selects newest POSTED sale in permitted scope.
// Excludes drafts, approved-not-posted, and reversed documents.
// ------------------------------------------------------------

export function selectLastPrintableSaleInvoice(
  salesInvoices: SaleInvoice[],
  options: {
    branchId?: string;
    customerId?: string | null;
    scope: 'global' | 'customer';
  },
): SaleInvoice | null {
  const candidates = salesInvoices.filter(inv => {
    const status = inv.lifecycleStatus || 'posted';
    if (status !== 'posted') return false;
    if (options.branchId && inv.branchId && inv.branchId !== options.branchId) return false;
    if (options.scope === 'customer' && options.customerId && inv.customerId !== options.customerId) return false;
    return true;
  });
  if (candidates.length === 0) return null;
  return [...candidates].sort((a, b) => {
    const aStamp = a.postedAt || a.createdAt || '';
    const bStamp = b.postedAt || b.createdAt || '';
    return bStamp.localeCompare(aStamp) || b.id.localeCompare(a.id);
  })[0];
}

// ------------------------------------------------------------
// Default Localized Labels (single translation source)
// ------------------------------------------------------------

type LabelKey =
  | 'saleTitle' | 'purchaseTitle' | 'returnTitle' | 'exchangeTitle'
  | 'dateTime' | 'date' | 'time' | 'invoiceNo' | 'seller' | 'management'
  | 'customer' | 'supplier'
  | 'code' | 'product' | 'qty' | 'price' | 'total'
  | 'subtotal' | 'previousBalance' | 'underAccount' | 'net'
  | 'grandTotal' | 'discount' | 'totalDue' | 'remaining' | 'paid';

const DEFAULT_LABELS: Record<LabelKey, { en: string; ar: string }> = {
  saleTitle: { en: 'Sales Invoice', ar: 'فاتورة مبيعات' },
  purchaseTitle: { en: 'Purchase Invoice', ar: 'فاتورة مشتريات' },
  returnTitle: { en: 'Return Invoice', ar: 'فاتورة مرتجع' },
  exchangeTitle: { en: 'Exchange Note', ar: 'سند استبدال' },
  dateTime: { en: 'Issue Date', ar: 'تاريخ الإصدار' },
  date: { en: 'Date', ar: 'التاريخ' },
  time: { en: 'Time', ar: 'الوقت' },
  invoiceNo: { en: 'Invoice #', ar: 'رقم الفاتورة' },
  seller: { en: 'Issued By', ar: 'الموظف المسؤول' },
  management: { en: 'Management', ar: 'الإدارة' },
  customer: { en: 'Bill To', ar: 'بيانات العميل' },
  supplier: { en: 'Supplier', ar: 'بيانات المورد' },
  code: { en: 'Item Code', ar: 'كود المنتج' },
  product: { en: 'Item / Service Description', ar: 'اسم المنتج / الصنف' },
  qty: { en: 'Qty', ar: 'الكمية' },
  price: { en: 'Unit Price', ar: 'سعر الوحدة' },
  total: { en: 'Total', ar: 'الإجمالي' },
  subtotal: { en: 'Subtotal (Before Discount & VAT)', ar: 'الإجمالي قبل الخصم والضريبة' },
  previousBalance: { en: 'Previous Customer Balance', ar: 'رصيد / حساب سابق على العميل' },
  underAccount: { en: 'Advance / On Account Paid', ar: 'المدفوع سابقاً / مقدماً (تحت الحساب)' },
  net: { en: 'Net Invoice Total', ar: 'صافي الفاتورة' },
  grandTotal: { en: 'Net Invoice Total', ar: 'صافي الفاتورة' },
  discount: { en: 'Total Discounts', ar: 'إجمالي الخصومات' },
  totalDue: { en: 'Final Balance Due', ar: 'المتبقي النهائي على العميل' },
  remaining: { en: 'Invoice Remaining', ar: 'متبقي الفاتورة' },
  paid: { en: 'Paid Now (Upon Issue)', ar: 'المدفوع حالياً (عند الإصدار)' },
};

export function invoiceLabel(design: InvoiceDesign, isRTL: boolean, key: LabelKey): string {
  const overrideKey = `${key}${isRTL ? 'Ar' : 'En'}` as keyof InvoiceDesign['labels'];
  const override = design.labels?.[overrideKey];
  if (override && override.trim()) return override;
  return isRTL ? DEFAULT_LABELS[key].ar : DEFAULT_LABELS[key].en;
}

export function invoiceTitle(design: InvoiceDesign, isRTL: boolean, type: InvoiceType): string {
  const key: LabelKey =
    type === 'purchase'
      ? 'purchaseTitle'
      : type === 'return'
        ? 'returnTitle'
        : type === 'exchange'
          ? 'exchangeTitle'
          : 'saleTitle';
  return invoiceLabel(design, isRTL, key);
}

export function formatMoney(value: number, symbol: string): string {
  const safe = Number.isFinite(value) ? value : 0;
  const formatted = safe.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return symbol ? `${formatted} ${symbol}` : formatted;
}

export function formatAmountNumber(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return safe.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatInvoiceDateTime(invoice: Pick<NormalizedInvoice, 'businessDate' | 'createdAt'>, isRTL: boolean): string {
  const dt = new Date(invoice.createdAt);
  const validDate = !Number.isNaN(dt.getTime());
  const datePart = invoice.businessDate
    ? invoice.businessDate.replace(/-/g, '/')
    : validDate
      ? `${dt.getFullYear()}/${String(dt.getMonth() + 1).padStart(2, '0')}/${String(dt.getDate()).padStart(2, '0')}`
      : '';
  if (!validDate) return datePart;
  const hours24 = dt.getHours();
  const minutes = String(dt.getMinutes()).padStart(2, '0');
  const hours12 = String(hours24 % 12 || 12).padStart(2, '0');
  const meridiem = isRTL ? (hours24 >= 12 ? 'م' : 'ص') : (hours24 >= 12 ? 'PM' : 'AM');
  return `${datePart} — ${hours12}:${minutes} ${meridiem}`;
}

export function ensureUnifiedInvoice(
  invoice: NormalizedInvoice,
  fallbackType: InvoiceType = 'sale',
): UnifiedNormalizedInvoice {
  if (invoice.party && invoice.totals && invoice.payments && invoice.type && invoice.mode && invoice.lifecycleStatus) {
    return invoice as UnifiedNormalizedInvoice;
  }
  const type = invoice.type ?? fallbackType;
  const lineDiscount = round2(invoice.items.reduce((s, it) => s + (it.discount || 0), 0));
  const totalDiscount = round2(Math.max(lineDiscount, invoice.discount || 0));
  const grossSubtotal = invoice.items.length > 0
    ? round2(invoice.items.reduce((s, it) => s + it.unitPrice * it.quantity, 0))
    : round2(invoice.subtotal || invoice.total);
  const taxAmount = round2(invoice.taxAmount || 0);
  const totals: NormalizedInvoiceTotals = invoice.totals ?? {
    grossSubtotal,
    lineDiscount,
    invoiceDiscount: round2(Math.max(0, totalDiscount - lineDiscount)),
    totalDiscount,
    taxableAmount: round2(Math.max(0, grossSubtotal - totalDiscount)),
    taxRate: invoice.taxRate ?? 0,
    taxAmount,
    pricesIncludeVat: Boolean(invoice.pricesIncludeVat),
    extraCharges: invoice.extraCharges || [],
    shippingCost: round2(invoice.shippingCost || 0),
    total: round2(invoice.total),
  };
  const paidAtIssue = round2(Math.max(0, invoice.paid || 0));
  const invRem = invoice.effectiveRemaining ?? invoice.remaining ?? round2(Math.max(0, totals.total - paidAtIssue));
  const ensuredTendered = typeof invoice.tenderedAmount === 'number' && Number.isFinite(invoice.tenderedAmount)
    ? round2(Math.max(paidAtIssue, invoice.tenderedAmount))
    : paidAtIssue;
  const ensuredChange = typeof invoice.changeAmount === 'number' && Number.isFinite(invoice.changeAmount)
    ? round2(Math.max(0, invoice.changeAmount))
    : round2(Math.max(0, ensuredTendered - paidAtIssue));
  const prevBal = Number.isFinite(invoice.previousBalance) ? round2(invoice.previousBalance) : 0;
  const totalDue = invoice.netAmount ?? round2(invRem + prevBal);
  const party: NormalizedInvoiceParty = invoice.party ?? {
    kind: type === 'purchase' ? 'supplier' : 'customer',
    id: null,
    name: invoice.partyName || '',
  };
  const payments: NormalizedInvoicePayments = invoice.payments ?? {
    paymentMethod: paidAtIssue >= totals.total ? 'cash' : 'credit',
    paymentStatus: invRem <= 0.005 ? 'paid' : paidAtIssue > 0 ? 'partial' : 'credit',
    tenderedAmount: ensuredTendered,
    changeAmount: ensuredChange,
    paidAtIssue,
    advanceApplied: 0,
    advanceIncludedInPreviousBalance: false,
    subsequentDirectCollections: 0,
    voucherAllocated: invoice.voucherAllocated ?? 0,
    totalPaidAll: paidAtIssue,
    adjustmentsCredit: invoice.adjustmentsCredit ?? 0,
    invoiceRemaining: invRem,
    previousBalance: prevBal,
    previousBalanceKnown: true,
    previousBalanceDirection: directionOf(prevBal),
    totalBalanceDue: totalDue,
    totalBalanceDirection: directionOf(totalDue),
    tendersAtIssue: [],
    subsequentPayments: [],
  };
  return {
    ...invoice,
    type,
    mode: invoice.mode ?? 'original',
    lifecycleStatus: invoice.lifecycleStatus ?? 'posted',
    isHistoricalSnapshot: invoice.isHistoricalSnapshot ?? false,
    isReconstructedLegacy: invoice.isReconstructedLegacy ?? true,
    party,
    totals,
    payments,
  };
}

export function describeInvoicePaymentSummary(
  invoice: UnifiedNormalizedInvoice,
  isRTL: boolean,
): string {
  if (invoice.type === 'return') {
    const refunded = invoice.returnDetails?.refundedCash ?? invoice.paid;
    const credited = invoice.returnDetails?.creditedToAccount ?? 0;
    if (refunded > 0 && credited > 0) {
      return isRTL ? 'مرتجع: رد نقدي + رصيد للعميل' : 'Return: Cash Refund + Account Credit';
    }
    if (refunded > 0) return isRTL ? 'مرتجع: رد نقدي كامل' : 'Return: Full Cash Refund';
    return isRTL ? 'مرتجع: تسوية على الحساب' : 'Return: Account Credit';
  }
  if (invoice.type === 'exchange') {
    const diff = invoice.exchangeDetails?.priceDifference ?? invoice.total;
    if (Math.abs(diff) < 0.01) return isRTL ? 'استبدال متعادل' : 'Even Exchange';
    if (diff > 0) return isRTL ? 'استبدال بفارق لصالح المتجر' : 'Exchange — Difference Payable';
    return isRTL ? 'استبدال بفارق لصالح العميل' : 'Exchange — Difference Refundable';
  }

  const methodLabels: Record<PaymentMethod, { ar: string; en: string }> = {
    cash: { ar: 'نقدي', en: 'Cash' },
    card: { ar: 'بطاقة', en: 'Card' },
    wallet: { ar: 'محفظة إلكترونية', en: 'Wallet' },
    credit: { ar: 'آجل', en: 'Credit' },
    installment: { ar: 'تقسيط', en: 'Installment' },
  };
  const statusLabels: Record<PaymentStatus, { ar: string; en: string }> = {
    paid: { ar: 'مدفوع بالكامل', en: 'Paid in Full' },
    partial: { ar: 'دفع جزئي', en: 'Partial Payment' },
    unpaid: { ar: 'غير مدفوع', en: 'Unpaid' },
    credit: { ar: 'آجل', en: 'On Credit' },
    returned: { ar: 'مرتجع بالكامل', en: 'Returned' },
    partly_returned: { ar: 'مرتجع جزئي', en: 'Partially Returned' },
  };

  const uniqueMethods = [...new Set(invoice.payments.tendersAtIssue.map(t => t.method).filter(Boolean) as PaymentMethod[])];
  const methodText = uniqueMethods.length > 1
    ? (isRTL ? 'دفع مختلط' : 'Split Payment')
    : isRTL
      ? (methodLabels[invoice.payments.paymentMethod]?.ar || invoice.payments.paymentMethod)
      : (methodLabels[invoice.payments.paymentMethod]?.en || invoice.payments.paymentMethod);

  const statusText = isRTL
    ? (statusLabels[invoice.payments.paymentStatus]?.ar || invoice.payments.paymentStatus)
    : (statusLabels[invoice.payments.paymentStatus]?.en || invoice.payments.paymentStatus);

  if (invoice.payments.paymentStatus === 'partial') {
    return isRTL
      ? `نوع الفاتورة: آجل / ${statusText}`
      : `Type: Credit / ${statusText}`;
  }
  return isRTL
    ? `نوع الفاتورة: ${methodText} / ${statusText}`
    : `Type: ${methodText} / ${statusText}`;
}
