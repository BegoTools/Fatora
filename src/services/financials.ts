import { getDocumentDate } from './reporting';
// ============================================================
// Fatora ERP - المحاسبة المالية المتقدمة والتقارير (Financials & Reports - v2)
// ------------------------------------------------------------
// - إدارة الشيكات (Cheques).
// - القروض/السلف المالية (Loans & Financing).
// - مسحوبات الشركاء (Personal Drawings) وجارى الشركاء.
// - حساب إهلاك الأصول الثابتة (Fixed Asset Depreciation).
// - التقارير المالية المتقدمة: ميزان المراجعة (Trial Balance)،
//   قائمة الدخل (Income Statement / P&L)، والمركز المالي (Balance Sheet).
// ============================================================

import type { AppState, FixedAsset, SaleInvoice, SaleItem, Transaction, TreasuryAccount } from '@/types';
import { round2 } from '@/lib/money';
import { computeInvoiceTax } from '@/services/tax';
import { deriveUnjournaledTreasuryOpenings, getTreasurySignedDelta } from '@/services/treasuryControls';

export interface ExchangePreviewTotals {
  returnedSubtotal: number;
  returnedTaxAmount: number;
  returnedTotal: number;
  newSubtotal: number;
  newTaxAmount: number;
  newTotal: number;
  priceDifference: number;
  taxRate: number;
  pricesIncludeVat: boolean;
}

export function previewExchangeTotals(
  state: AppState,
  originalInvoice: Pick<SaleInvoice, 'taxRate' | 'pricesIncludeVat'> | null | undefined,
  returnedItems: Array<Pick<SaleItem, 'itemId' | 'quantity' | 'unitPrice' | 'discount'>>,
  newItems: Array<Pick<SaleItem, 'itemId' | 'quantity' | 'unitPrice' | 'discount'>>,
): ExchangePreviewTotals {
  const taxRate = Math.max(0, Number(originalInvoice?.taxRate ?? state.company?.vatRate ?? 0.14) || 0);
  const pricesIncludeVat = Boolean(originalInvoice?.pricesIncludeVat ?? state.company?.pricesIncludeVat ?? false);

  const retTax = returnedItems.length > 0
    ? computeInvoiceTax({
        lines: returnedItems.map(i => ({ itemId: i.itemId, quantity: i.quantity, unitPrice: i.unitPrice, discount: i.discount || 0 })),
        items: state.items,
        defaultTaxRate: taxRate,
        pricesIncludeVat,
        invoiceDiscount: 0,
      })
    : { subtotal: 0, taxAmount: 0, totalInclTax: 0 };

  const newTax = newItems.length > 0
    ? computeInvoiceTax({
        lines: newItems.map(i => ({ itemId: i.itemId, quantity: i.quantity, unitPrice: i.unitPrice, discount: i.discount || 0 })),
        items: state.items,
        defaultTaxRate: taxRate,
        pricesIncludeVat,
        invoiceDiscount: 0,
      })
    : { subtotal: 0, taxAmount: 0, totalInclTax: 0 };

  const returnedTotal = round2(retTax.totalInclTax);
  const newTotal = round2(newTax.totalInclTax);
  return {
    returnedSubtotal: round2(retTax.subtotal),
    returnedTaxAmount: round2(retTax.taxAmount),
    returnedTotal,
    newSubtotal: round2(newTax.subtotal),
    newTaxAmount: round2(newTax.taxAmount),
    newTotal,
    priceDifference: round2(newTotal - returnedTotal),
    taxRate,
    pricesIncludeVat,
  };
}

export interface Cheque {
  id: string;
  chequeNumber: string;
  bankName: string;
  type: 'incoming' | 'outgoing'; // وارد (من عميل) / صادر (لمورد)
  amount: number;
  dueDate: string;
  issueDate: string;
  partyName: string;            // اسم العميل أو المورد
  status: 'pending' | 'collected' | 'bounced' | 'cancelled';
  notes?: string;
  createdAt: string;
}

export interface FinancingLoan {
  id: string;
  lenderName: string;            // البنك أو الجهة المقرضة
  principalAmount: number;       // مبلغ القرض الأصلي
  interestRate: number;          // نسبة الفائدة (مئوية)
  totalAmountWithInterest: number;
  paidAmount: number;
  remainingAmount: number;
  startDate: string;
  dueDate: string;
  status: 'active' | 'settled';
  createdAt: string;
}

export interface PartnerDrawing {
  id: string;
  partnerName: string;
  amount: number;
  date: string;
  reason: string;
  treasuryAccountId: string;
  createdAt: string;
}

export interface TreasuryGlAccountComparison {
  accountId: string;
  accountName: string;
  accountNameAr: string;
  accountType: TreasuryAccount['type'];
  treasuryBalance: number;
  glBalance: number;
  difference: number;
}

export interface TreasuryGlIntegrityReport {
  hasDiscrepancy: boolean;
  totalTreasuryBalance: number;
  totalGlCashBalance: number;
  totalDifference: number;
  accounts: TreasuryGlAccountComparison[];
  mismatchedAccounts: TreasuryGlAccountComparison[];
}

export interface BalanceSheetReport {
  asOfDate: string;
  assets: TrialBalanceRow[];
  liabilities: TrialBalanceRow[];
  equity: TrialBalanceRow[];
  totalAssets: number;
  totalLiabilities: number;
  totalEquity: number;
  netIncome: number;
  totalLiabilitiesAndEquity: number;
  treasuryIntegrity: TreasuryGlIntegrityReport;
}

export interface VatSummaryReport {
  periodStart: string;
  periodEnd: string;
  outputVatSales: number;
  outputVatReturnsAndReversals: number;
  netOutputVat: number;
  inputVatPurchases: number;
  inputVatReversals: number;
  netInputVat: number;
  netVatPayable: number;
}

export interface TrialBalanceRow {
  accountName: string;
  accountNameAr: string;
  accountType: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
  debit: number;   // مدين
  credit: number;  // دائن
  netBalance: number;
}

export interface IncomeStatementReport {
  costPending: boolean;
  ledger: { sales: number; cost: number; netProfit: number };
  operational: { sales: number; cost: number; expenses: number; otherIncome: number };
  periodStart: string;
  periodEnd: string;
  totalSalesRevenue: number;
  otherOperatingIncome?: number;
  costOfGoodsSold: number;
  grossProfit: number;
  totalOperatingExpenses: number;
  assetDepreciationExpense: number;
  netProfit: number;
}

const MS_PER_YEAR = 1000 * 60 * 60 * 24 * 365.25;

// ============================================================
// حساب إهلاك الأصول الثابتة (Depreciation Calculator)
// ============================================================
const depreciationCache = new Map<string, {
  annualDepreciation: number;
  accumulatedDepreciation: number;
  currentBookValue: number;
}>();

export function calculateAssetDepreciation(asset: FixedAsset, currentDateISO = new Date().toISOString()): {
  annualDepreciation: number;
  accumulatedDepreciation: number;
  currentBookValue: number;
} {
  const depRate = (asset as { depreciationRate?: number }).depreciationRate;
  const cacheKey = `${asset.id}_${asset.purchaseDate}_${asset.purchasePrice}_${asset.salvageValue}_${asset.usefulLife}_${depRate ?? ''}_${currentDateISO}`;
  if (depreciationCache.has(cacheKey)) {
    return depreciationCache.get(cacheKey)!;
  }

  const purchaseDate = new Date(asset.purchaseDate);
  const currentDate = new Date(currentDateISO);
  const maxDepreciable = Math.max(0, asset.purchasePrice - (asset.salvageValue || 0));

  let annualDepreciation = 0;
  if (Number.isFinite(asset.usefulLife) && asset.usefulLife > 0) {
    annualDepreciation = round2(maxDepreciable / asset.usefulLife);
  } else {
    const rate = (depRate || 10) / 100;
    annualDepreciation = round2(asset.purchasePrice * rate);
  }

  const yearsElapsed = Math.max(0, (currentDate.getTime() - purchaseDate.getTime()) / MS_PER_YEAR);
  const rawAccumulated = annualDepreciation * yearsElapsed;
  const accumulatedDepreciation = round2(Math.min(maxDepreciable, rawAccumulated));
  const currentBookValue = round2(Math.max(asset.salvageValue || 0, asset.purchasePrice - accumulatedDepreciation));

  const result = {
    annualDepreciation,
    accumulatedDepreciation,
    currentBookValue,
  };
  depreciationCache.set(cacheKey, result);
  return result;
}

const NON_OPERATING_EXPENSE_CATEGORIES = new Set([
  'Purchases',
  'Returns',
  'Exchange',
  'Sales reversal',
  'Advances',
  'Treasury Transfer',
  'Opening Balance',
  'Owner Drawing',
  'Notes',
  'Supplier Payment',
  'Maintenance Deposit Refund',
  'Maintenance Commission',
]);

const NON_OPERATING_INCOME_CATEGORIES = new Set([
  'Sales',
  'Purchase reversal',
  'Exchange',
  'Advances',
  'Opening Balance',
  'Owner Capital',
  'Treasury Transfer',
  'Notes',
  'Customer Receipt',
  'Maintenance Deposit',
  'Maintenance Settlement',
]);

function parseAuditMeta(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function isOperatingExpenseTransaction(state: AppState, t: Transaction): boolean {
  if (t.type !== 'expense') return false;
  if (NON_OPERATING_EXPENSE_CATEGORIES.has(t.category)) return false;
  if (t.category === 'Payment Voucher') {
    const isSupplierAllocation = (state.paymentAllocations || []).some(
      alloc => alloc.partyType === 'supplier' && alloc.voucherRef === t.referenceNumber,
    );
    const isSupplierAudit = (state.auditLogs || []).some(
      log => log.entityType === 'TreasuryVoucher'
        && log.description.includes(`[${t.referenceNumber}]`)
        && Boolean(parseAuditMeta(log.after)?.supplierId),
    );
    if (isSupplierAllocation || isSupplierAudit) return false;
  }
  return true;
}

export function isOperatingIncomeTransaction(state: AppState, t: Transaction): boolean {
  if (t.type !== 'income') return false;
  if (NON_OPERATING_INCOME_CATEGORIES.has(t.category)) return false;
  if (t.category === 'Receipt Voucher') {
    const isCustomerAllocation = (state.paymentAllocations || []).some(
      alloc => alloc.partyType === 'customer' && alloc.voucherRef === t.referenceNumber,
    );
    const isCustomerAudit = (state.auditLogs || []).some(
      log => log.entityType === 'TreasuryVoucher'
        && log.description.includes(`[${t.referenceNumber}]`)
        && Boolean(parseAuditMeta(log.after)?.customerId),
    );
    if (isCustomerAllocation || isCustomerAudit) return false;
  }
  return true;
}

// ============================================================
// توليد قائمة الدخل (Income Statement / P&L)
// ============================================================
export function generateIncomeStatement(
  state: AppState,
  startDate?: string,
  endDate?: string
): IncomeStatementReport {
  const startDay = startDate ? startDate.slice(0, 10) : '';
  const endDay = endDate ? endDate.slice(0, 10) : '';

  const isInPeriod = (dateStr?: string) => {
    if (!dateStr) return !startDay && !endDay;
    const day = dateStr.slice(0, 10);
    return (!startDay || day >= startDay) && (!endDay || day <= endDay);
  };

  // 1. إيرادات المبيعات المرحلة (صافي بدون ضريبة القيمة المضافة)، بعد خصم المرتجعات وفروق الاستبدال وقيود العكس
  const netSaleAmt = (inv: { total: number; taxAmount?: number }) =>
    Math.max(0, round2((inv.total || 0) - (Number(inv.taxAmount) || 0)));

  const postedSales = state.salesInvoices.filter(inv => {
    const status = inv.lifecycleStatus || 'posted';
    const recognitionDate = getDocumentDate(inv);
    return status === 'posted' && isInPeriod(recognitionDate);
  });
  const reversedOriginatedInPeriod = state.salesInvoices.filter(inv =>
    inv.lifecycleStatus === 'reversed' && inv.reversedAt && isInPeriod(getDocumentDate(inv)),
  );
  const reversedInPeriod = state.salesInvoices.filter(inv =>
    inv.lifecycleStatus === 'reversed' && inv.reversedAt && isInPeriod(inv.reversalDate || inv.reversedAt),
  );

  const filteredReturns = (state.returns || []).filter(returnInvoice => isInPeriod(getDocumentDate(returnInvoice)));
  const filteredExchanges = (state.exchanges || []).filter(exchange => isInPeriod(getDocumentDate(exchange)));

  const customerCredits = (state.creditDebitNotes || []).filter(n =>
    n.partyType === 'customer' && n.direction === 'credit' && isInPeriod(getDocumentDate(n)));
  const totalSalesRevenue = round2(
    postedSales.reduce((sum, inv) => sum + netSaleAmt(inv), 0)
    - customerCredits.reduce((sum, n) => sum + n.amount, 0)
    + reversedOriginatedInPeriod.reduce((sum, inv) => sum + netSaleAmt(inv), 0)
    - reversedInPeriod.reduce((sum, inv) => sum + netSaleAmt(inv), 0)
    - filteredReturns.reduce((sum, returnInvoice) => sum + Math.max(0, round2((returnInvoice.total || 0) - (Number(returnInvoice.taxAmount) || 0))), 0)
    + filteredExchanges.reduce((sum, exchange) => {
      const netNew = Math.max(0, round2((exchange.newTotal || 0) - (Number(exchange.newTaxAmount) || 0)));
      const netRet = Math.max(0, round2((exchange.returnedTotal || 0) - (Number(exchange.returnedTaxAmount) || 0)));
      return sum + netNew - netRet;
    }, 0),
  );

  // 2. تكلفة البضاعة المباعة (COGS)
  let costOfGoodsSold = 0;
  const itemMap = new Map(state.items.map(i => [i.id, i]));
  const lineCost = (item: { itemId: string; unitCost?: number }) => {
    const dbItem = itemMap.get(item.itemId);
    return item.unitCost ?? dbItem?.averageCost ?? dbItem?.purchasePrice ?? 0;
  };
  const documentCost = (items: Array<{ itemId: string; quantity: number; unitCost?: number }>) => round2(items.reduce(
    (sum, item) => sum + item.quantity * lineCost(item),
    0,
  ));

  for (const inv of postedSales) costOfGoodsSold += documentCost(inv.items);
  for (const inv of reversedOriginatedInPeriod) costOfGoodsSold += documentCost(inv.items);
  for (const inv of reversedInPeriod) costOfGoodsSold -= documentCost(inv.items);
  for (const returnInvoice of filteredReturns) costOfGoodsSold -= documentCost(returnInvoice.items);
  for (const exchange of filteredExchanges) {
    costOfGoodsSold += documentCost(exchange.newItems);
    costOfGoodsSold -= documentCost(exchange.returnedItems);
  }
  costOfGoodsSold = round2(costOfGoodsSold);

  // 3. الإيرادات التشغيلية الأخرى والمصروفات التشغيلية
  const periodJournals = (state.journalEntries || []).filter(j => isInPeriod(j.date));

  const costPending = [...postedSales, ...reversedOriginatedInPeriod, ...reversedInPeriod,
    ...filteredReturns, ...filteredExchanges, ...periodJournals].some(row => row.costPending)
    || [...postedSales, ...reversedOriginatedInPeriod, ...reversedInPeriod, ...filteredReturns].some(doc =>
      doc.items.some(line => line.unitCost == null && itemMap.get(line.itemId)?.costRedacted));
  const operational = {
    sales: totalSalesRevenue, cost: costOfGoodsSold,
    otherIncome: round2(state.transactions.filter(t => isInPeriod(t.date || t.createdAt) && isOperatingIncomeTransaction(state, t)).reduce((sum, t) => sum + t.amount, 0)),
    expenses: round2(state.transactions.filter(t => isInPeriod(t.date || t.createdAt) && isOperatingExpenseTransaction(state, t)).reduce((sum, t) => sum + t.amount, 0)),
  };

  const inferAccountKind = (accountId: string, name: string): 'revenue' | 'expense' | 'other' => {
    const lower = `${accountId} ${name}`.toLowerCase();
    if (lower.includes('equity') || lower.includes('capital') || lower.includes('drawings') || lower.includes('payable') || lower.includes('vat-') || lower.includes('accrued') || lower.includes('liability')) {
      return 'other';
    }
    if (lower.includes('revenue') || lower.includes('surplus') || lower.includes('other-income')) return 'revenue';
    if (lower.includes('expense') || lower.includes('cogs') || lower.includes('deficit') || lower.includes('salaries') || lower.includes('return') || lower.includes('adjustment') || lower.includes('commission')) {
      return 'expense';
    }
    return 'other';
  };

  let journalSalesRev = 0;
  let journalSalesReturns = 0;
  let journalCogs = 0;
  let journalOtherIncome = 0;
  let journalOpEx = 0;

  for (const j of periodJournals) {
    for (const l of j.lines) {
      const netCredit = round2((l.credit || 0) - (l.debit || 0));
      const netDebit = round2((l.debit || 0) - (l.credit || 0));
      if (l.accountId === 'acc-sales-revenue') {
        journalSalesRev = round2(journalSalesRev + netCredit);
      } else if (l.accountId === 'acc-sales-returns') {
        journalSalesReturns = round2(journalSalesReturns + netDebit);
      } else if (l.accountId === 'acc-cogs') {
        journalCogs = round2(journalCogs + netDebit);
      } else {
        const kind = inferAccountKind(l.accountId, l.accountName);
        if (kind === 'revenue') {
          journalOtherIncome = round2(journalOtherIncome + netCredit);
        } else if (kind === 'expense') {
          journalOpEx = round2(journalOpEx + netDebit);
        }
      }
    }
  }

  const ledger = {
    sales: round2(journalSalesRev - journalSalesReturns),
    cost: journalCogs,
    netProfit: round2(journalSalesRev - journalSalesReturns - journalCogs + journalOtherIncome - journalOpEx),
  };
  // Keep document revenue and cost together, even when only some documents have entries.
  const hasDocuments = customerCredits.length + postedSales.length + reversedOriginatedInPeriod.length + reversedInPeriod.length
    + filteredReturns.length + filteredExchanges.length > 0;
  const effectiveSalesRevenue = hasDocuments ? operational.sales : ledger.sales;
  const effectiveCogs = hasDocuments ? operational.cost : ledger.cost;
  const linked = new Set((state.journalEntries || []).map(j => j.sourceId));
  const unposted = state.transactions.filter(t => isInPeriod(t.date || t.createdAt)
    && !linked.has(t.id) && !(t.referenceNumber && linked.has(t.referenceNumber))
    && !['Salaries', 'Cash Audit'].includes(t.category));
  const otherOperatingIncome = periodJournals.length
    ? round2(journalOtherIncome + unposted.filter(t => isOperatingIncomeTransaction(state,t)).reduce((sum,t) => sum + t.amount,0))
    : operational.otherIncome;
  const totalOperatingExpenses = periodJournals.length
    ? round2(journalOpEx + unposted.filter(t => isOperatingExpenseTransaction(state,t)).reduce((sum,t) => sum + t.amount,0))
    : operational.expenses;

  const finalGrossProfit = round2(effectiveSalesRevenue - effectiveCogs);

  // 4. إهلاك الأصول الموزّع نسبيًا على فترة التقرير فقط (عند عدم وجود قيود إهلاك مسجلة)
  const start = startDay ? new Date(`${startDay}T00:00:00Z`).getTime() : 0;
  const end = endDay ? new Date(`${endDay}T23:59:59Z`).getTime() : Infinity;
  const effectivePeriodEnd = Number.isFinite(end) ? end : Date.now();
  let assetDepreciationExpense = 0;
  if (periodJournals.length === 0) {
    for (const asset of state.fixedAssets) {
      if (!asset.isActive) continue;
      const purchaseMs = new Date(asset.purchaseDate).getTime();
      if (!Number.isFinite(purchaseMs) || purchaseMs > effectivePeriodEnd) continue;

      const dep = calculateAssetDepreciation(asset, new Date(effectivePeriodEnd).toISOString());
      const maxDepreciable = Math.max(0, asset.purchasePrice - (asset.salvageValue || 0));
      const effectiveStart = startDate ? Math.max(purchaseMs, start) : Math.max(purchaseMs, effectivePeriodEnd - MS_PER_YEAR);
      if (effectivePeriodEnd <= effectiveStart) continue;

      const periodYears = (effectivePeriodEnd - effectiveStart) / MS_PER_YEAR;
      const priorYears = Math.max(0, (effectiveStart - purchaseMs) / MS_PER_YEAR);
      const priorAccumulated = Math.min(maxDepreciable, dep.annualDepreciation * priorYears);
      const remainingDepreciable = Math.max(0, maxDepreciable - priorAccumulated);
      const periodDep = Math.min(remainingDepreciable, dep.annualDepreciation * periodYears);
      assetDepreciationExpense += periodDep;
    }
  }
  assetDepreciationExpense = round2(assetDepreciationExpense);

  const netProfit = round2(finalGrossProfit + otherOperatingIncome - totalOperatingExpenses - assetDepreciationExpense);

  return {
    costPending, ledger, operational,
    periodStart: startDate || 'Beginning',
    periodEnd: endDate || new Date().toISOString().split('T')[0],
    totalSalesRevenue: effectiveSalesRevenue,
    otherOperatingIncome,
    costOfGoodsSold: effectiveCogs,
    grossProfit: finalGrossProfit,
    totalOperatingExpenses,
    assetDepreciationExpense,
    netProfit,
  };
}

// ============================================================
// توليد ميزان المراجعة (Trial Balance)
// ============================================================
export function generateTrialBalance(state: AppState, startDate?: string, endDate?: string): TrialBalanceRow[] {
  const startDay = startDate ? startDate.slice(0, 10) : '';
  const endDay = endDate ? endDate.slice(0, 10) : '';
  const allEntries = state.journalEntries || [];
  const entries = (startDay || endDay)
    ? allEntries.filter(e => {
        const day = (e.date || '').slice(0, 10);
        return (!startDay || day >= startDay) && (!endDay || day <= endDay);
      })
    : allEntries;

  if (entries.length > 0) {
    const byAccount = new Map<string, TrialBalanceRow>();
    const inferType = (accountId: string, name: string): TrialBalanceRow['accountType'] => {
      const lower = `${accountId} ${name}`.toLowerCase();
      if (lower.includes('vat-input')) return 'asset';
      if (lower.includes('payable') || lower.includes('vat-output') || lower.includes('liability') || lower.includes('accrued') || lower.includes('loans-payable') || lower.includes('insurance-payable')) return 'liability';
      if (lower.includes('equity') || lower.includes('capital') || lower.includes('drawings')) return 'equity';
      if (lower.includes('revenue') || lower.includes('surplus') || lower.includes('other-income')) return 'revenue';
      if (lower.includes('expense') || lower.includes('cogs') || lower.includes('deficit') || lower.includes('salaries') || lower.includes('return') || lower.includes('adjustment') || lower.includes('commission')) return 'expense';
      return 'asset';
    };

    const treasuryById = new Map((state.treasuryAccounts || []).map(a => [a.id, a]));
    const applyLine = (
      accountId: string,
      accountName: string,
      accountNameAr: string | undefined,
      debit: number,
      credit: number,
    ) => {
      const treasuryAcc = treasuryById.get(accountId);
      const existing = byAccount.get(accountId) ?? {
        accountName: accountName || treasuryAcc?.name || accountId,
        accountNameAr: accountNameAr || treasuryAcc?.nameAr || accountName || accountId,
        accountType: inferType(accountId, accountName),
        debit: 0,
        credit: 0,
        netBalance: 0,
      };
      if (existing.accountNameAr === existing.accountName && (accountNameAr || treasuryAcc?.nameAr)) {
        existing.accountNameAr = accountNameAr || treasuryAcc?.nameAr || existing.accountNameAr;
      }
      existing.debit = round2(existing.debit + (debit || 0));
      existing.credit = round2(existing.credit + (credit || 0));
      existing.netBalance = round2(existing.debit - existing.credit);
      byAccount.set(accountId, existing);
    };

    for (const entry of entries) {
      for (const line of entry.lines) {
        applyLine(line.accountId, line.accountName, line.accountNameAr, line.debit || 0, line.credit || 0);
      }
    }

    // F6: Include clean derived pre-ledger opening balances (Dr Treasury Account /
    // Cr Opening Balance Equity) for pre-existing accounts whose recorded transactions
    // are fully journaled, without mutating state.journalEntries.
    const derivedOpenings = deriveUnjournaledTreasuryOpenings(state, { requireCleanLedger: true });
    for (const opening of derivedOpenings) {
      if ((startDay && opening.openingDate < startDay) || (endDay && opening.openingDate > endDay)) continue;
      applyLine(opening.account.id, opening.account.name, opening.account.nameAr, opening.amount, 0);
      applyLine('acc-opening-equity', 'Opening Balance Equity', 'حقوق ملكية الرصيد الافتتاحي', 0, opening.amount);
    }

    return Array.from(byAccount.values());
  }

  // A missing period or branch ledger cannot be reconstructed from current company balances.
  if (state.activeBranchId || startDay || endDay || allEntries.length) return [];

  // Fallback for legacy fixtures without posted journal entries
  const rows: TrialBalanceRow[] = [];

  const treasuryTotal = round2(state.treasuryAccounts.reduce((s, a) => s + a.balance, 0));
  rows.push({
    accountName: 'Treasury & Cash',
    accountNameAr: 'الخزائن والنقدية',
    accountType: 'asset',
    debit: Math.max(0, treasuryTotal),
    credit: Math.max(0, -treasuryTotal),
    netBalance: treasuryTotal,
  });

  const totalCustomerReceivables = round2(state.customers.reduce((s, c) => s + Math.max(0, c.balance), 0));
  rows.push({
    accountName: 'Accounts Receivable (Customers)',
    accountNameAr: 'أرصدة العملاء (مدينون)',
    accountType: 'asset',
    debit: totalCustomerReceivables,
    credit: 0,
    netBalance: totalCustomerReceivables,
  });

  const totalInventoryValue = round2(
    state.items.reduce((s, i) => s + i.stockQuantity * (i.averageCost ?? i.purchasePrice), 0),
  );
  rows.push({
    accountName: 'Inventory Value',
    accountNameAr: 'قيمة المخزون السلعي',
    accountType: 'asset',
    debit: totalInventoryValue,
    credit: 0,
    netBalance: totalInventoryValue,
  });

  const totalSupplierPayables = round2(state.suppliers.reduce((s, sup) => s + Math.max(0, sup.balance), 0));
  rows.push({
    accountName: 'Accounts Payable (Suppliers)',
    accountNameAr: 'أرصدة الموردين (دائنون)',
    accountType: 'liability',
    debit: 0,
    credit: totalSupplierPayables,
    netBalance: -totalSupplierPayables,
  });

  const totalAssetsBookValue = round2(
    state.fixedAssets.reduce((s, a) => s + calculateAssetDepreciation(a).currentBookValue, 0),
  );
  rows.push({
    accountName: 'Fixed Assets (Net Book Value)',
    accountNameAr: 'الأصول الثابتة (الصافي)',
    accountType: 'asset',
    debit: totalAssetsBookValue,
    credit: 0,
    netBalance: totalAssetsBookValue,
  });

  const salesRev = round2(
    state.salesInvoices
      .filter(i => (i.lifecycleStatus || 'posted') === 'posted')
      .reduce((s, i) => s + i.total, 0),
  );
  rows.push({
    accountName: 'Sales Revenue',
    accountNameAr: 'إيرادات المبيعات',
    accountType: 'revenue',
    debit: 0,
    credit: salesRev,
    netBalance: -salesRev,
  });

  const totalDebit = round2(rows.reduce((s, r) => s + r.debit, 0));
  const totalCredit = round2(rows.reduce((s, r) => s + r.credit, 0));
  const diff = round2(totalDebit - totalCredit);
  if (diff !== 0) {
    rows.push({
      accountName: 'Opening & Retained Equity',
      accountNameAr: 'حقوق الملكية والأرصدة الافتتاحية',
      accountType: 'equity',
      debit: diff < 0 ? Math.abs(diff) : 0,
      credit: diff > 0 ? diff : 0,
      netBalance: -diff,
    });
  }

  return rows;
}

// ============================================================
// مطابقة أرصدة الخزائن والبنوك مع دفتر الأستاذ العام (Treasury vs GL Integrity)
// ============================================================
export function checkTreasuryGlIntegrity(state: AppState, asOfDate?: string): TreasuryGlIntegrityReport {
  const endDay = asOfDate ? asOfDate.slice(0, 10) : '';
  const allEntries = state.journalEntries || [];
  const treasuryAccounts = state.treasuryAccounts || [];

  // Legacy fallback mode (no journals at all and no date/branch filter): Trial Balance
  // already derives Cash directly from live treasury balances.
  const isLegacyUnfilteredFallback = allEntries.length === 0 && !endDay && !state.activeBranchId;

  const entriesUpTo = endDay
    ? allEntries.filter(e => (e.date || '').slice(0, 10) <= endDay)
    : allEntries;

  const glByAccount = new Map<string, number>();
  for (const entry of entriesUpTo) {
    for (const line of entry.lines || []) {
      const current = glByAccount.get(line.accountId) || 0;
      glByAccount.set(line.accountId, round2(current + (Number(line.debit) || 0) - (Number(line.credit) || 0)));
    }
  }
  if (entriesUpTo.length > 0) {
    const derivedOpenings = deriveUnjournaledTreasuryOpenings(state, { requireCleanLedger: true });
    for (const opening of derivedOpenings) {
      if (endDay && opening.openingDate > endDay) continue;
      const current = glByAccount.get(opening.account.id) || 0;
      glByAccount.set(opening.account.id, round2(current + opening.amount));
    }
  }

  const futureDeltaByAccount = new Map<string, number>();
  if (endDay) {
    for (const tr of state.transactions || []) {
      const txDay = (tr.date || tr.createdAt || '').slice(0, 10);
      if (txDay && txDay > endDay) {
        const current = futureDeltaByAccount.get(tr.accountId) || 0;
        futureDeltaByAccount.set(tr.accountId, round2(current + getTreasurySignedDelta(tr.type, tr.amount)));
      }
    }
  }

  const accounts: TreasuryGlAccountComparison[] = treasuryAccounts.map(acc => {
    const treasuryBalance = round2((Number(acc.balance) || 0) - (futureDeltaByAccount.get(acc.id) || 0));
    const glBalance = isLegacyUnfilteredFallback ? treasuryBalance : round2(glByAccount.get(acc.id) || 0);
    const difference = round2(treasuryBalance - glBalance);
    return {
      accountId: acc.id,
      accountName: acc.name,
      accountNameAr: acc.nameAr || acc.name,
      accountType: acc.type,
      treasuryBalance,
      glBalance,
      difference,
    };
  });

  const mismatchedAccounts = accounts.filter(acc => Math.abs(acc.difference) >= 0.01);
  const totalTreasuryBalance = round2(accounts.reduce((sum, acc) => sum + acc.treasuryBalance, 0));
  const totalGlCashBalance = round2(accounts.reduce((sum, acc) => sum + acc.glBalance, 0));
  const totalDifference = round2(totalTreasuryBalance - totalGlCashBalance);

  return {
    hasDiscrepancy: mismatchedAccounts.length > 0 || Math.abs(totalDifference) >= 0.01,
    totalTreasuryBalance,
    totalGlCashBalance,
    totalDifference,
    accounts,
    mismatchedAccounts,
  };
}

// ============================================================
// توليد الميزانية العمومية / المركز المالي (Balance Sheet)
// ============================================================
export function generateBalanceSheet(state: AppState, asOfDate?: string): BalanceSheetReport {
  const endDay = asOfDate ? asOfDate.slice(0, 10) : '';
  const tb = generateTrialBalance(state, undefined, endDay || undefined);
  const assets = tb.filter(r => r.accountType === 'asset');
  const liabilities = tb.filter(r => r.accountType === 'liability');
  const equity = tb.filter(r => r.accountType === 'equity');
  const revenues = tb.filter(r => r.accountType === 'revenue');
  const expenses = tb.filter(r => r.accountType === 'expense');

  const totalAssets = round2(assets.reduce((s, r) => s + r.netBalance, 0));
  const totalLiabilities = round2(liabilities.reduce((s, r) => s + (-r.netBalance), 0));
  const totalEquity = round2(equity.reduce((s, r) => s + (-r.netBalance), 0));
  const hasJournalsInRange = (state.journalEntries || []).some(e => !endDay || (e.date || '').slice(0, 10) <= endDay);
  const netIncome = hasJournalsInRange
    ? round2(revenues.reduce((s, r) => s + (-r.netBalance), 0) - expenses.reduce((s, r) => s + r.netBalance, 0))
    : tb.length ? generateIncomeStatement(state, undefined, endDay || undefined).netProfit : 0;
  const treasuryIntegrity = checkTreasuryGlIntegrity(state, endDay || undefined);

  return {
    asOfDate: endDay || new Date().toISOString().split('T')[0],
    assets,
    liabilities,
    equity,
    totalAssets,
    totalLiabilities,
    totalEquity,
    netIncome,
    totalLiabilitiesAndEquity: round2(totalLiabilities + totalEquity + netIncome),
    treasuryIntegrity,
  };
}

// ============================================================
// ملخص ضريبة القيمة المضافة (VAT Input vs Output Summary)
// ============================================================
export function generateVatSummary(state: AppState, startDate?: string, endDate?: string): VatSummaryReport {
  const startDay = startDate ? startDate.slice(0, 10) : '';
  const endDay = endDate ? endDate.slice(0, 10) : '';
  const inPeriod = (dateStr?: string) => {
    if (!dateStr) return !startDay && !endDay;
    const day = dateStr.slice(0, 10);
    return (!startDay || day >= startDay) && (!endDay || day <= endDay);
  };

  let outputVatSales = 0;
  let outputVatReturnsAndReversals = 0;
  let inputVatPurchases = 0;
  let inputVatReversals = 0;

  for (const inv of state.salesInvoices) {
    const status = inv.lifecycleStatus || 'posted';
    const tax = round2(Math.max(0, Number(inv.taxAmount) || 0));
    if (tax <= 0) continue;
    if (status === 'posted' && inPeriod(getDocumentDate(inv))) {
      outputVatSales = round2(outputVatSales + tax);
    } else if (status === 'reversed' && inv.reversedAt) {
      if (inPeriod(getDocumentDate(inv))) outputVatSales = round2(outputVatSales + tax);
      if (inPeriod(inv.reversalDate || inv.reversedAt)) outputVatReturnsAndReversals = round2(outputVatReturnsAndReversals + tax);
    }
  }
  for (const r of state.returns || []) {
    if (!inPeriod(getDocumentDate(r))) continue;
    outputVatReturnsAndReversals = round2(outputVatReturnsAndReversals + Math.max(0, Number(r.taxAmount) || 0));
  }
  for (const ex of state.exchanges || []) {
    if (!inPeriod(getDocumentDate(ex))) continue;
    outputVatSales = round2(outputVatSales + Math.max(0, Number(ex.newTaxAmount) || 0));
    outputVatReturnsAndReversals = round2(outputVatReturnsAndReversals + Math.max(0, Number(ex.returnedTaxAmount) || 0));
  }
  for (const pur of state.purchaseInvoices) {
    const status = pur.lifecycleStatus || 'posted';
    const tax = round2(Math.max(0, Number(pur.taxAmount) || 0));
    if (tax <= 0) continue;
    if (status === 'posted' && inPeriod(getDocumentDate(pur))) {
      inputVatPurchases = round2(inputVatPurchases + tax);
    } else if (status === 'reversed' && pur.reversedAt) {
      if (inPeriod(getDocumentDate(pur))) inputVatPurchases = round2(inputVatPurchases + tax);
      if (inPeriod(pur.reversalDate || pur.reversedAt)) inputVatReversals = round2(inputVatReversals + tax);
    }
  }
  for (const note of state.creditDebitNotes || []) {
    if (!inPeriod(getDocumentDate(note))) continue;
    const tax = round2(Math.max(0, Number(note.taxAmount) || 0));
    if (tax <= 0) continue;
    if (note.partyType === 'customer') {
      if (note.direction === 'credit') {
        outputVatReturnsAndReversals = round2(outputVatReturnsAndReversals + tax);
      } else {
        outputVatSales = round2(outputVatSales + tax);
      }
    } else {
      if (note.direction === 'credit') {
        inputVatReversals = round2(inputVatReversals + tax);
      } else {
        inputVatPurchases = round2(inputVatPurchases + tax);
      }
    }
  }

  const netOutputVat = round2(outputVatSales - outputVatReturnsAndReversals);
  const netInputVat = round2(inputVatPurchases - inputVatReversals);
  return {
    periodStart: startDay || 'Beginning',
    periodEnd: endDay || new Date().toISOString().split('T')[0],
    outputVatSales,
    outputVatReturnsAndReversals,
    netOutputVat,
    inputVatPurchases,
    inputVatReversals,
    netInputVat,
    netVatPayable: round2(netOutputVat - netInputVat),
  };
}
