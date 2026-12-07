// ============================================================
// Fatora ERP - نموذج الفاتورة الموحّد (Invoice Model)
// ------------------------------------------------------------
// يوحّد بيانات فواتير البيع/الشراء ويحلّ النصوص القابلة للتعديل.
// يُستخدم من مكوّن العرض ومن مولّد HTML للطباعة معًا.
// ============================================================

import type {
  SaleInvoice,
  PurchaseInvoice,
  InvoiceType,
  InvoiceDesign,
  Customer,
  Supplier,
  ReturnInvoice,
  ExchangeInvoice,
  PaymentAllocation,
} from '@/types';
import { round2 } from '@/lib/money';

export interface NormalizedInvoiceItem {
  itemName: string;
  itemId: string;
  barcode?: string;
  quantity: number;
  unitPrice: number;
  discount?: number;
  total: number;
}

export interface NormalizedInvoiceAdjustmentLine {
  ref: string;
  kind: 'return' | 'exchange';
  returnedSummary: string;
  replacementSummary?: string;
  netDelta: number;
  paidDelta: number;
}

export interface NormalizedInvoice {
  invoiceNumber: string;
  partyName: string;
  createdBy: string;
  createdAt: string;
  items: NormalizedInvoiceItem[];
  subtotal: number;
  discount: number;
  taxAmount?: number;
  extraCharges: { description: string; amount: number }[];
  total: number;
  paid: number;
  previousBalance: number;
  previousBalanceInvoiceRef?: string; // رقم آخر فاتورة صاحبة الرصيد
  downPayment?: number;               // تحت الحساب (مبلغ مقدّم)
  netAmount?: number;                 // الصافي = الإجمالي + حساب سابق - تحت الحساب (أو المتبقي بعد التسويات)
  adjustmentsCredit?: number;
  voucherAllocated?: number;
  effectiveRemaining?: number;
  adjustmentLines?: NormalizedInvoiceAdjustmentLine[];
  ownerName1?: string;                // أسماء المالكين (من إعدادات الشركة)
  ownerName2?: string;
}

export function normalizeInvoice(
  invoice: SaleInvoice | PurchaseInvoice,
  party?: Customer | Supplier,
  previousBalance?: number,
  company?: { ownerName1?: string; ownerName2?: string },
  catalogItems?: Array<{ id: string; barcode?: string }>,
  adjustments?: {
    returns?: ReturnInvoice[];
    exchanges?: ExchangeInvoice[];
    paymentAllocations?: PaymentAllocation[];
  },
): NormalizedInvoice {
  const partyName =
    'customerName' in invoice ? invoice.customerName : invoice.supplierName;
  const prevBal = previousBalance ?? party?.balance ?? 0;
  const downPayment = ('downPayment' in invoice && typeof invoice.downPayment === 'number')
    ? invoice.downPayment
    : (invoice.paid ?? 0);

  let netAmount = round2(invoice.total + prevBal - downPayment);
  let adjustmentsCredit = 0;
  let voucherAllocated = 0;
  let effectiveRemaining: number | undefined;
  let adjustmentLines: NormalizedInvoiceAdjustmentLine[] | undefined;

  if (adjustments && 'customerName' in invoice) {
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
      effectiveRemaining = round2(Math.max(0, invoice.total - (invoice.paid ?? downPayment) - voucherAllocated - adjustmentsCredit));
      netAmount = round2(effectiveRemaining + prevBal);
      adjustmentLines = [
        ...linkedReturns.map((r): NormalizedInvoiceAdjustmentLine => ({
          ref: r.returnNumber,
          kind: 'return',
          returnedSummary: r.items.map(i => `${i.itemName} × ${i.quantity}`).join('، '),
          netDelta: -round2(r.total || 0),
          paidDelta: -round2(r.refund || 0),
        })),
        ...linkedExchanges.map((ex): NormalizedInvoiceAdjustmentLine => ({
          ref: ex.exchangeNumber,
          kind: 'exchange',
          returnedSummary: ex.returnedItems.map(i => `${i.itemName} × ${i.quantity}`).join('، '),
          replacementSummary: ex.newItems.map(i => `${i.itemName} × ${i.quantity}`).join('، '),
          netDelta: round2(ex.priceDifference || 0),
          paidDelta: round2(ex.paid || 0),
        })),
      ];
    }
  }

  const barcodeMap = catalogItems ? new Map(catalogItems.map(i => [i.id, i.barcode || ''])) : null;
  return {
    invoiceNumber: invoice.invoiceNumber,
    partyName: partyName || '',
    createdBy: invoice.createdBy || '',
    createdAt: invoice.createdAt,
    items: invoice.items.map(it => ({
      itemName: it.itemName,
      itemId: it.itemId,
      ...(barcodeMap?.get(it.itemId) ? { barcode: barcodeMap.get(it.itemId) } : {}),
      quantity: it.quantity,
      unitPrice: it.unitPrice,
      discount: it.discount || 0,
      total: round2(it.total ?? it.unitPrice * it.quantity),
    })),
    subtotal: invoice.subtotal,
    discount: invoice.discount,
    taxAmount: 'taxAmount' in invoice ? (invoice.taxAmount || 0) : 0,
    extraCharges: (invoice.extraCharges || []).filter(c => c.amount > 0),
    total: invoice.total,
    paid: invoice.paid,
    previousBalance: prevBal,
    previousBalanceInvoiceRef:
      'previousBalanceInvoiceRef' in invoice ? invoice.previousBalanceInvoiceRef : undefined,
    downPayment,
    netAmount,
    ...(adjustmentsCredit > 0 ? { adjustmentsCredit } : {}),
    ...(voucherAllocated > 0 ? { voucherAllocated } : {}),
    ...(effectiveRemaining !== undefined ? { effectiveRemaining } : {}),
    ...(adjustmentLines && adjustmentLines.length > 0 ? { adjustmentLines } : {}),
    ownerName1: company?.ownerName1,
    ownerName2: company?.ownerName2,
  };
}

// ------------------------------------------------------------
// النصوص الافتراضية
// ------------------------------------------------------------
type LabelKey =
  | 'saleTitle' | 'purchaseTitle' | 'returnTitle'
  | 'dateTime' | 'date' | 'time' | 'invoiceNo' | 'seller' | 'management'
  | 'customer' | 'supplier'
  | 'code' | 'product' | 'qty' | 'price' | 'total'
  | 'subtotal' | 'previousBalance' | 'underAccount' | 'net'
  | 'grandTotal' | 'discount' | 'totalDue' | 'remaining' | 'paid';

const DEFAULT_LABELS: Record<LabelKey, { en: string; ar: string }> = {
  saleTitle: { en: 'Invoice', ar: 'فاتورة بيع' },
  purchaseTitle: { en: 'Purchase Invoice', ar: 'فاتورة شراء' },
  returnTitle: { en: 'Return Invoice', ar: 'فاتورة مرتجع' },
  dateTime: { en: 'Date & Time', ar: 'التاريخ والوقت' },
  date: { en: 'Date', ar: 'التاريخ' },
  time: { en: 'Time', ar: 'الوقت' },
  invoiceNo: { en: 'Invoice #', ar: 'رقم الفاتورة' },
  seller: { en: 'Sales Person', ar: 'البائع' },
  management: { en: 'Management', ar: 'الإدارة' },
  customer: { en: 'Customer', ar: 'العميل' },
  supplier: { en: 'Supplier', ar: 'المورد' },
  code: { en: 'Code', ar: 'كود المنتج' },
  product: { en: 'Product', ar: 'اسم المنتج' },
  qty: { en: 'Qty', ar: 'الكمية' },
  price: { en: 'Price', ar: 'السعر' },
  total: { en: 'Total', ar: 'الإجمالي' },
  subtotal: { en: 'Subtotal', ar: 'الإجمالي' },
  previousBalance: { en: 'Previous Balance', ar: 'حساب سابق' },
  underAccount: { en: 'Under Account', ar: 'تحت الحساب' },
  net: { en: 'Net', ar: 'الصافي' },
  grandTotal: { en: 'Invoice Total', ar: 'إجمالي الفاتورة' },
  discount: { en: 'Discount', ar: 'الخصم' },
  totalDue: { en: 'Total Due', ar: 'إجمالي المطلوب' },
  remaining: { en: 'Remaining', ar: 'المتبقي' },
  paid: { en: 'Paid', ar: 'المدفوع' },
};

// يحلّ النص: يستخدم التعديل المخصّص إن وُجد وإلا الافتراضي
export function invoiceLabel(design: InvoiceDesign, isRTL: boolean, key: LabelKey): string {
  const overrideKey = `${key}${isRTL ? 'Ar' : 'En'}` as keyof InvoiceDesign['labels'];
  const override = design.labels?.[overrideKey];
  if (override && override.trim()) return override;
  return isRTL ? DEFAULT_LABELS[key].ar : DEFAULT_LABELS[key].en;
}

export function invoiceTitle(design: InvoiceDesign, isRTL: boolean, type: InvoiceType): string {
  const key: LabelKey = type === 'purchase' ? 'purchaseTitle' : type === 'return' ? 'returnTitle' : 'saleTitle';
  return invoiceLabel(design, isRTL, key);
}

export function formatMoney(value: number, symbol: string): string {
  return `${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${symbol}`;
}
