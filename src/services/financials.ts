// ============================================================
// Easy Store ERP - المحاسبة المالية المتقدمة والتقارير (Financials & Reports - v2)
// ------------------------------------------------------------
// - إدارة الشيكات (Cheques).
// - القروض/السلف المالية (Loans & Financing).
// - مسحوبات الشركاء (Personal Drawings) وجارى الشركاء.
// - حساب إهلاك الأصول الثابتة (Fixed Asset Depreciation).
// - التقارير المالية المتقدمة: ميزان المراجعة (Trial Balance)،
//   قائمة الدخل (Income Statement / P&L)، والمركز المالي (Balance Sheet).
// ============================================================

import type { AppState, FixedAsset, Transaction } from '@/types';
import { round2 } from './tax';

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

export interface TrialBalanceRow {
  accountName: string;
  accountNameAr: string;
  accountType: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
  debit: number;   // مدين
  credit: number;  // دائن
  netBalance: number;
}

export interface IncomeStatementReport {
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
  'Notes',
  'Supplier Payment',
]);

const NON_OPERATING_INCOME_CATEGORIES = new Set([
  'Sales',
  'Purchase reversal',
  'Exchange',
  'Advances',
  'Opening Balance',
  'Treasury Transfer',
  'Notes',
  'Customer Receipt',
  'Maintenance Deposit',
]);

function isOperatingExpenseTransaction(state: AppState, t: Transaction): boolean {
  if (t.type !== 'expense') return false;
  if (NON_OPERATING_EXPENSE_CATEGORIES.has(t.category)) return false;
  if (t.category === 'Payment Voucher') {
    const isSupplierAllocation = (state.paymentAllocations || []).some(
      alloc => alloc.partyType === 'supplier' && alloc.voucherRef === t.referenceNumber,
    );
    const isSupplierAudit = (state.auditLogs || []).some(
      log => log.entityType === 'TreasuryVoucher'
        && log.description.includes(`[${t.referenceNumber}]`)
        && Boolean(log.after && JSON.parse(log.after)?.supplierId),
    );
    if (isSupplierAllocation || isSupplierAudit) return false;
  }
  return true;
}

function isOperatingIncomeTransaction(state: AppState, t: Transaction): boolean {
  if (t.type !== 'income') return false;
  if (NON_OPERATING_INCOME_CATEGORIES.has(t.category)) return false;
  if (t.category === 'Receipt Voucher') {
    const isCustomerAllocation = (state.paymentAllocations || []).some(
      alloc => alloc.partyType === 'customer' && alloc.voucherRef === t.referenceNumber,
    );
    const isCustomerAudit = (state.auditLogs || []).some(
      log => log.entityType === 'TreasuryVoucher'
        && log.description.includes(`[${t.referenceNumber}]`)
        && Boolean(log.after && JSON.parse(log.after)?.customerId),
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
  const start = startDate ? new Date(startDate).getTime() : 0;
  const end = endDate ? new Date(endDate).getTime() : Infinity;

  const isInPeriod = (dateStr: string) => {
    const t = new Date(dateStr).getTime();
    return t >= start && t <= end;
  };

  // 1. إيرادات المبيعات المرحلة، بعد خصم المرتجعات وفروق الاستبدال وقيود العكس في فترتها الفعلية
  const postedSales = state.salesInvoices.filter(inv => {
    const status = inv.lifecycleStatus || 'posted';
    const recognitionDate = inv.postedAt || inv.createdAt;
    return status === 'posted' && isInPeriod(recognitionDate);
  });
  // Reversed sales that have explicit postedAt & reversedAt preserve their original posting period
  // and subtract their reversal in the reversal period instead of rewriting prior closed periods.
  const reversedOriginatedInPeriod = state.salesInvoices.filter(inv =>
    inv.lifecycleStatus === 'reversed' && inv.postedAt && inv.reversedAt && isInPeriod(inv.postedAt),
  );
  const reversedInPeriod = state.salesInvoices.filter(inv =>
    inv.lifecycleStatus === 'reversed' && inv.postedAt && inv.reversedAt && isInPeriod(inv.reversedAt),
  );

  const filteredReturns = state.returns.filter(returnInvoice => isInPeriod(returnInvoice.createdAt));
  const filteredExchanges = state.exchanges.filter(exchange => isInPeriod(exchange.createdAt));

  const totalSalesRevenue = round2(
    postedSales.reduce((sum, inv) => sum + inv.total, 0)
    + reversedOriginatedInPeriod.reduce((sum, inv) => sum + inv.total, 0)
    - reversedInPeriod.reduce((sum, inv) => sum + inv.total, 0)
    - filteredReturns.reduce((sum, returnInvoice) => sum + returnInvoice.total, 0)
    + filteredExchanges.reduce((sum, exchange) => sum + exchange.newTotal - exchange.returnedTotal, 0),
  );

  // 2. تكلفة البضاعة المباعة (COGS)
  let costOfGoodsSold = 0;
  const itemMap = new Map(state.items.map(i => [i.id, i]));
  const lineCost = (item: { itemId: string; unitCost?: number }) => {
    const dbItem = itemMap.get(item.itemId);
    return item.unitCost ?? dbItem?.averageCost ?? dbItem?.purchasePrice ?? 0;
  };
  const documentCost = (items: Array<{ itemId: string; quantity: number; unitCost?: number }>) => items.reduce(
    (sum, item) => sum + item.quantity * lineCost(item),
    0,
  );

  for (const inv of postedSales) costOfGoodsSold += documentCost(inv.items);
  for (const inv of reversedOriginatedInPeriod) costOfGoodsSold += documentCost(inv.items);
  for (const inv of reversedInPeriod) costOfGoodsSold -= documentCost(inv.items);
  for (const returnInvoice of filteredReturns) costOfGoodsSold -= documentCost(returnInvoice.items);
  for (const exchange of filteredExchanges) {
    costOfGoodsSold += documentCost(exchange.newItems);
    costOfGoodsSold -= documentCost(exchange.returnedItems);
  }
  costOfGoodsSold = round2(costOfGoodsSold);
  const grossProfit = round2(totalSalesRevenue - costOfGoodsSold);

  // 3. الإيرادات التشغيلية الأخرى والمصروفات التشغيلية (باستثناء مدفوعات المشتريات والموردين والسلف)
  const otherOperatingIncome = round2(
    state.transactions
      .filter(t => isInPeriod(t.createdAt) && isOperatingIncomeTransaction(state, t))
      .reduce((sum, t) => sum + t.amount, 0),
  );

  const totalOperatingExpenses = round2(
    state.transactions
      .filter(t => isInPeriod(t.createdAt) && isOperatingExpenseTransaction(state, t))
      .reduce((sum, t) => sum + t.amount, 0),
  );

  // 4. إهلاك الأصول الموزّع نسبيًا على فترة التقرير فقط
  const effectivePeriodEnd = Number.isFinite(end) ? end : Date.now();
  let assetDepreciationExpense = 0;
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
  assetDepreciationExpense = round2(assetDepreciationExpense);

  const netProfit = round2(grossProfit + otherOperatingIncome - totalOperatingExpenses - assetDepreciationExpense);

  return {
    periodStart: startDate || 'Beginning',
    periodEnd: endDate || new Date().toISOString().split('T')[0],
    totalSalesRevenue,
    otherOperatingIncome,
    costOfGoodsSold,
    grossProfit,
    totalOperatingExpenses,
    assetDepreciationExpense,
    netProfit,
  };
}

// ============================================================
// توليد ميزان المراجعة (Trial Balance)
// ============================================================
export function generateTrialBalance(state: AppState): TrialBalanceRow[] {
  const entries = state.journalEntries || [];
  if (entries.length > 0) {
    const byAccount = new Map<string, TrialBalanceRow>();
    const inferType = (accountId: string, name: string): TrialBalanceRow['accountType'] => {
      const lower = `${accountId} ${name}`.toLowerCase();
      if (lower.includes('payable') || lower.includes('vat-output') || lower.includes('liability')) return 'liability';
      if (lower.includes('equity') || lower.includes('capital')) return 'equity';
      if (lower.includes('revenue') || lower.includes('surplus') || lower.includes('other-income')) return 'revenue';
      if (lower.includes('expense') || lower.includes('cogs') || lower.includes('deficit') || lower.includes('salaries') || lower.includes('return')) return 'expense';
      return 'asset';
    };

    for (const entry of entries) {
      for (const line of entry.lines) {
        const existing = byAccount.get(line.accountId) ?? {
          accountName: line.accountName,
          accountNameAr: line.accountNameAr || line.accountName,
          accountType: inferType(line.accountId, line.accountName),
          debit: 0,
          credit: 0,
          netBalance: 0,
        };
        existing.debit = round2(existing.debit + (line.debit || 0));
        existing.credit = round2(existing.credit + (line.credit || 0));
        existing.netBalance = round2(existing.debit - existing.credit);
        byAccount.set(line.accountId, existing);
      }
    }
    return Array.from(byAccount.values());
  }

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
