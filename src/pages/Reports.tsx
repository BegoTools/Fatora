import { displayLocale } from '@/lib/displayLocale';
import { findDuplicateJournalEntryNumbers, reconcileDocuments, scopeFinancials } from '@/services/reconciliation';
import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, BarChart3, TrendingUp, Package, Users, Calendar, Wrench } from 'lucide-react';

import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from 'recharts';
import { MaintenanceView } from '@/components/maintenance/MaintenanceView';
import { exportTableReport } from '@/services/exportReports';
import { getDocumentDate, businessDay, inDateRange, isPosted, formatChartAmount } from '@/services/reporting';
import type { PrintableReport } from '@/services/reportPrint';
import { generateIncomeStatement, generateTrialBalance, generateBalanceSheet, generateVatSummary } from '@/services/financials';
import { printReport } from '@/services/reportPrint';
import { round2 } from '@/lib/money';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { StateFeedback } from '@/components/ui/StateFeedback';
import { CodeToken } from '@/components/ui/CodeToken';
import { Button } from '@/components/ui/button';

const COLORS = ['#00377D', '#006C47', '#D97706', '#DC2626', '#38689E', '#7F2947'];

export function Reports() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state } = useApp();
  const { can, isOwner } = useAuth();
  const canViewHrReport = isOwner || can('hr', 'view');
  const canViewCost = isOwner || can('inventory', 'edit');
  const { items, employees, payrollRecords, activeBranchId } = state.data;

  const [reportType, setReportType] = useState<'sales' | 'inventory' | 'financial' | 'hr' | 'maintenance'>('sales');
  const [financialSubTab, setFinancialSubTab] = useState<'pnl' | 'trial_balance' | 'balance_sheet' | 'journal' | 'vat' | 'coverage'>('pnl');
  const [journalSearch, setJournalSearch] = useState('');
  const [expiryWindowDays, setExpiryWindowDays] = useState<30 | 60 | 90>(60);
  const [nowMs] = useState(() => Date.now());
  const currentYear = businessDay(state.data).slice(0, 4);
  const [dateFrom, setDateFrom] = useState(`${currentYear}-01-01`);
  const [dateTo, setDateTo] = useState(`${currentYear}-12-31`);

  const formatCurrency = (val: number) => `${round2(val || 0).toLocaleString(displayLocale(isRTL), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;

  const branchScopedState = useMemo(() => scopeFinancials(state.data), [state.data]);
  const journalEntries = branchScopedState.journalEntries;
  const scopeLabel = activeBranchId
    ? state.data.branches?.find(b => b.id === activeBranchId)?.[isRTL ? 'nameAr' : 'name'] || activeBranchId
    : isRTL ? 'كل الفروع' : 'All branches';
  const coverage = useMemo(() => reconcileDocuments(branchScopedState, dateFrom, dateTo), [branchScopedState, dateFrom, dateTo]);
  const duplicateJournalNumbers = useMemo(
    () => findDuplicateJournalEntryNumbers(branchScopedState.journalEntries || []),
    [branchScopedState.journalEntries],
  );
  const duplicateEntryNumberSet = useMemo(
    () => new Set(duplicateJournalNumbers.map(d => d.entryNumber)),
    [duplicateJournalNumbers],
  );
  const issues = coverage.filter(row => !['matched', 'manual', 'other'].includes(row.status)).length;
  const pending = isRTL ? 'بانتظار التحقق من التكلفة' : 'Cost pending verification';
  const labels = isRTL
    ? { matched: 'مطابق', missing: 'قيد ناقص', duplicate: 'مكرر', different: 'مختلف', pending, manual: 'يدوي', unlinked: 'بلا مستند', other: 'قيد آخر' }
    : { matched: 'Matched', missing: 'Missing', duplicate: 'Duplicate', different: 'Mismatch', pending, manual: 'Manual', unlinked: 'Unlinked', other: 'Other entry' };
  const types: Record<string, string> = isRTL ? {
    sale: 'بيع', purchase: 'شراء', 'rev-sale': 'عكس بيع', 'rev-purchase': 'عكس شراء', payment: 'سداد',
    return: 'مرتجع', exchange: 'استبدال', credit: 'إشعار دائن', debit: 'إشعار مدين', manual: 'يدوي',
    expense: 'صرف', income: 'قبض', opening: 'افتتاحي', adjustment: 'تسوية', maintenance: 'صيانة', payroll: 'رواتب', cash_audit: 'جرد خزينة',
  } : {};
  const accountLabels: Record<string, string> = {
    'acc-receivable': 'ذمم العملاء', 'acc-payable': 'ذمم الموردين', 'acc-sales-revenue': 'المبيعات',
    'acc-cogs': 'التكلفة', 'acc-inventory': 'المخزون', 'acc-vat-output': 'ضريبة المبيعات', 'acc-vat-input': 'ضريبة المشتريات',
    'acc-sales-returns': 'المرتجعات', 'acc-operating-expense': 'المصروفات', 'acc-other-income': 'إيرادات أخرى',
    'duplicate-entry-number': 'رقم قيد مكرر',
    branch: 'الفرع', balance: 'توازن القيد',
  };
  const coverageTable = {
    title: isRTL ? 'مطابقة المستندات والقيود' : 'Journal reconciliation',
    columns: isRTL
      ? ['الحالة', 'المستند', 'التاريخ', 'القيد', 'الإجمالي', 'الخصم', 'الرسوم', 'الضريبة', 'التكلفة', 'حركة المخزون بالقيمة', 'الخزينة', 'الذمة', 'الفروق']
      : ['Status', 'Document', 'Date', 'Journal', 'Total', 'Discount', 'Fees', 'Tax', 'COGS', 'Stock value change', 'Tender', 'AR / AP', 'Differences'],
    rows: coverage.map(r => [labels[r.status], (types[r.type] || r.type) + ' ' + r.ref, r.date, r.journals || '—', r.total, r.discount, r.fees, r.tax,
      r.cost ?? '—', r.inventory ?? '—', r.cash, r.party,
      isRTL
        ? r.differences.replace(/duplicate-entry-number|acc-[a-z-]+|branch|balance/g, key => accountLabels[key] || key)
        : r.differences.replace(/duplicate-entry-number/g, 'Duplicate entry #')]),
  };

  const branchSales = branchScopedState.salesInvoices;
  const branchPurchases = branchScopedState.purchaseInvoices;
  const branchReturns = branchScopedState.returns;
  const branchExchanges = branchScopedState.exchanges;

  // Filter by date range using posting date where available
  const filteredSales = branchSales.filter(s => isPosted(s) && inDateRange(getDocumentDate(s), dateFrom, dateTo));
  const filteredPurchases = branchPurchases.filter(p => isPosted(p) && inDateRange(getDocumentDate(p), dateFrom, dateTo));
  const incomeStatement = useMemo(
    () => generateIncomeStatement(branchScopedState, dateFrom, `${dateTo}T23:59:59.999Z`),
    [branchScopedState, dateFrom, dateTo],
  );
  const costValue = (n: number) => incomeStatement.costPending ? pending : n;
  const comparison = [
    [isRTL ? 'صافي المبيعات من المستندات' : 'Document sales', incomeStatement.operational.sales],
    [isRTL ? 'صافي المبيعات من القيود' : 'Ledger sales', incomeStatement.ledger.sales],
    [isRTL ? 'فرق المبيعات' : 'Sales difference', round2(incomeStatement.operational.sales - incomeStatement.ledger.sales)],
    [isRTL ? 'تكلفة المبيعات الدفترية' : 'Ledger COGS', costValue(incomeStatement.ledger.cost)],
    [isRTL ? 'المصروفات من الحركات التشغيلية' : 'Operating expense transactions', incomeStatement.operational.expenses],
    [isRTL ? 'صافي الربح الدفتري' : 'Ledger net income', costValue(incomeStatement.ledger.netProfit)],
  ];
  const coverageSummary = isRTL ? `مستندات وقيود تحتاج مراجعة • ${issues}` : `Documents and entries to review • ${issues}`;
  const trialBalance = useMemo(
    () => generateTrialBalance(branchScopedState, dateFrom, dateTo),
    [branchScopedState, dateFrom, dateTo],
  );
  const balanceSheet = useMemo(
    () => generateBalanceSheet(branchScopedState, dateTo),
    [branchScopedState, dateTo],
  );
  const treasuryIntegrity = balanceSheet.treasuryIntegrity;
  const hasTreasuryGlMismatch = treasuryIntegrity.hasDiscrepancy;
  const isAccountingBalanced = Math.abs(round2(balanceSheet.totalAssets - balanceSheet.totalLiabilitiesAndEquity)) === 0;
  const trialBalanceDebit = round2(trialBalance.reduce((s, r) => s + r.debit, 0));
  const trialBalanceCredit = round2(trialBalance.reduce((s, r) => s + r.credit, 0));
  const isTrialBalanceBalanced = Math.abs(round2(trialBalanceDebit - trialBalanceCredit)) === 0;
  const balancePending = useMemo(() => generateIncomeStatement(branchScopedState, undefined, dateTo).costPending, [branchScopedState, dateTo]);
  const vatSummary = useMemo(
    () => generateVatSummary(branchScopedState, dateFrom, dateTo),
    [branchScopedState, dateFrom, dateTo],
  );
  const filteredJournals = useMemo(() => {
    const q = journalSearch.trim().toLowerCase();
    return (journalEntries || [])
      .filter(j => inDateRange(j.date, dateFrom, dateTo))
      .filter(j => !q || j.entryNumber.toLowerCase().includes(q) || j.description.toLowerCase().includes(q) || j.lines.some(l => l.accountName.toLowerCase().includes(q) || (l.accountNameAr || '').toLowerCase().includes(q)))
      .slice()
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [journalEntries, dateFrom, dateTo, journalSearch]);

  const unpostedCount = branchSales.filter(s => !isPosted(s) && s.lifecycleStatus !== 'reversed' && inDateRange(s.createdAt, dateFrom, dateTo)).length;
  const validRange = !!dateFrom && !!dateTo && dateFrom <= dateTo;
  // Group both series into the same calendar periods, including ranges spanning years.
  const salesByMonth = useMemo(() => {
    if (!dateFrom || !dateTo || dateFrom > dateTo) return [];
    const result = [];
    const cursor = new Date(`${dateFrom.slice(0, 7)}-01T00:00:00Z`);
    while (cursor.toISOString().slice(0, 7) <= dateTo.slice(0, 7)) {
      const monthStart = cursor.toISOString().slice(0, 10);
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
      const monthEnd = new Date(cursor.getTime() - 1).toISOString().slice(0, 10);
      const from = dateFrom > monthStart ? dateFrom : monthStart;
      const to = dateTo < monthEnd ? dateTo : monthEnd;
      const report = generateIncomeStatement(branchScopedState, from, `${to}T23:59:59.999Z`);
      result.push({
        name: new Date(`${monthStart}T00:00:00Z`).toLocaleDateString(displayLocale(isRTL), { month: 'short', ...(dateFrom.slice(0, 4) !== dateTo.slice(0, 4) ? { year: 'numeric' } : {}), timeZone: 'UTC' }),
        sales: report.totalSalesRevenue,
        purchases: round2(branchPurchases.filter(p => isPosted(p) && inDateRange(getDocumentDate(p), from, to)).reduce((sum, p) => sum + p.total, 0)),
      });
    }
    return result;
  }, [dateFrom, dateTo, branchScopedState, branchPurchases, isRTL]);

  // Top selling items (net of returns and exchanges)
  const itemSalesMap: Record<string, { name: string; nameAr: string; quantity: number; revenue: number }> = {};
  const addTopLine = (itemId: string, itemName: string, qtyDelta: number, revDelta: number) => {
    if (!itemSalesMap[itemId]) {
      const fullItem = items.find(i => i.id === itemId);
      itemSalesMap[itemId] = { name: fullItem?.name || itemName, nameAr: fullItem?.nameAr || '', quantity: 0, revenue: 0 };
    }
    itemSalesMap[itemId].quantity = round2(itemSalesMap[itemId].quantity + qtyDelta);
    itemSalesMap[itemId].revenue = round2(itemSalesMap[itemId].revenue + revDelta);
  };
  filteredSales.forEach(inv => inv.items.forEach(item => addTopLine(item.itemId, item.itemName, item.quantity, item.total)));
  branchReturns
    .filter(r => inDateRange(getDocumentDate(r), dateFrom, dateTo))
    .forEach(r => r.items.forEach(item => addTopLine(item.itemId, item.itemName, -item.quantity, -item.total)));
  branchExchanges
    .filter(ex => inDateRange(getDocumentDate(ex), dateFrom, dateTo))
    .forEach(ex => {
      ex.returnedItems.forEach(item => addTopLine(item.itemId, item.itemName, -item.quantity, -item.total));
      ex.newItems.forEach(item => addTopLine(item.itemId, item.itemName, item.quantity, item.total));
    });
  const topItems = Object.values(itemSalesMap).filter(i => i.quantity > 0 || i.revenue > 0).sort((a, b) => b.revenue - a.revenue).slice(0, 5);

  // Inventory summary
  const inventoryValue = round2(items.reduce((sum, i) => sum + (i.averageCost ?? i.purchasePrice) * i.stockQuantity, 0));
  const inventoryRetailValue = round2(items.reduce((sum, i) => sum + i.salePrice * i.stockQuantity, 0));
  const lowStockItems = items.filter(i => i.stockQuantity <= i.minStockLevel && i.stockQuantity > 0);
  const outOfStockItems = items.filter(i => i.stockQuantity === 0);
  const showExpiryReport = Boolean(state.data.sectorProfile?.showExpiryDate) || items.some(i => Boolean(i.expiryDate || i.batchNumber));
  const expiringStockItems = useMemo(() => {
    const horizonMs = nowMs + expiryWindowDays * 86_400_000;
    return items
      .filter(i => i.stockQuantity > 0 && Boolean(i.expiryDate))
      .map(i => {
        const expMs = new Date(`${i.expiryDate!.slice(0, 10)}T23:59:59`).getTime();
        const daysLeft = Math.ceil((expMs - nowMs) / 86_400_000);
        return { item: i, expMs, daysLeft };
      })
      .filter(entry => Number.isFinite(entry.expMs) && entry.expMs <= horizonMs)
      .sort((a, b) => a.expMs - b.expMs);
  }, [items, expiryWindowDays, nowMs]);

  // HR data
  const departmentCounts: Record<string, number> = {};
  employees.forEach(e => { departmentCounts[e.department] = (departmentCounts[e.department] || 0) + 1; });
  const deptChartData = Object.entries(departmentCounts).map(([name, value]) => ({ name, value }));

  const payrollPeriodMatches = (p: { month: string; year: number; createdAt: string }) => {
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const fullMonths = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
    const m = p.month.trim().toLowerCase();
    let idx = months.indexOf(m);
    if (idx === -1) idx = fullMonths.indexOf(m);
    if (idx === -1 && /^\d+$/.test(m)) idx = Math.max(0, Math.min(11, Number(m) - 1));
    if (idx >= 0 && p.year > 0) {
      const ym = `${p.year}-${String(idx + 1).padStart(2, '0')}`;
      return ym >= dateFrom.slice(0, 7) && ym <= dateTo.slice(0, 7);
    }
    return inDateRange(p.createdAt, dateFrom, dateTo);
  };

  const totalPayroll = round2(
    payrollRecords
      .filter(payrollPeriodMatches)
      .reduce((sum, record) => sum + record.netSalary, 0),
  );

  const selectedReport = (): PrintableReport => {
    const common = { subtitle: [scopeLabel, `${dateFrom} — ${dateTo}`, reportType === 'financial' && coverageSummary].filter(Boolean).join(' · '), direction: isRTL ? 'rtl' as const : 'ltr' as const };
    const amount = `${t('common.amount')} (${state.data.company.currencySymbol})`;
    if (reportType === 'sales') {
      const salesRows = filteredSales.map(inv => {
        const vat = round2(inv.taxAmount || 0);
        const net = round2(inv.total - vat);
        return [inv.invoiceNumber, inv.customerName, getDocumentDate(inv), net, vat, inv.total, inv.paid, inv.remaining];
      });
      const totNet = round2(salesRows.reduce((s, r) => s + Number(r[3] || 0), 0));
      const totVat = round2(salesRows.reduce((s, r) => s + Number(r[4] || 0), 0));
      const totTotal = round2(salesRows.reduce((s, r) => s + Number(r[5] || 0), 0));
      const totPaid = round2(salesRows.reduce((s, r) => s + Number(r[6] || 0), 0));
      const totRem = round2(salesRows.reduce((s, r) => s + Number(r[7] || 0), 0));
      return {
        ...common,
        title: `${t('reports.salesSummary')} ${isRTL ? '(صافي بدون ضريبة للإيراد)' : '(Revenue excl. VAT)'}`,
        columns: [
          t('sales.invoiceNumber'),
          t('common.customer'),
          t('common.date'),
          isRTL ? 'الصافي (بدون ضريبة)' : 'Net (Excl. VAT)',
          isRTL ? 'الضريبة (VAT)' : 'VAT',
          t('common.total'),
          t('common.paid'),
          t('common.remaining'),
        ],
        rows: [
          ...salesRows,
          [t('common.total'), '', '', totNet, totVat, totTotal, totPaid, totRem],
        ],
      };
    }
    if (reportType === 'inventory') {
      const cols = [
        t('common.name'),
        t('common.quantity'),
        ...(showExpiryReport ? [isRTL ? 'التشغيلة' : 'Batch #', isRTL ? 'تاريخ الانتهاء' : 'Expiry Date'] : []),
        ...(canViewCost ? [t('inventory.fields.purchasePrice')] : []),
        t('inventory.fields.salePrice'),
        ...(canViewCost ? [t('common.inventoryValue')] : []),
      ];
      return {
        ...common,
        title: t('reports.stockReport'),
        columns: cols,
        rows: items.map(item => [
          isRTL ? item.nameAr || item.name : item.name,
          item.stockQuantity,
          ...(showExpiryReport ? [item.batchNumber || '—', item.expiryDate || '—'] : []),
          ...(canViewCost ? [item.averageCost ?? item.purchasePrice] : []),
          item.salePrice,
          ...(canViewCost ? [round2((item.averageCost ?? item.purchasePrice) * item.stockQuantity)] : []),
        ]),
      };
    }
    if (reportType === 'financial') {
      if (financialSubTab === 'coverage') return { ...common, ...coverageTable };
      if (financialSubTab === 'trial_balance') {
        return {
          ...common,
          title: isRTL ? 'ميزان المراجعة' : 'Trial Balance',
          columns: [isRTL ? 'الحساب' : 'Account', isRTL ? 'النوع' : 'Type', isRTL ? 'مدين' : 'Debit', isRTL ? 'دائن' : 'Credit', isRTL ? 'الصافي' : 'Net'],
          rows: trialBalance.map(r => [isRTL ? r.accountNameAr : r.accountName, r.accountType, r.debit, r.credit, r.netBalance]),
        };
      }
      if (financialSubTab === 'balance_sheet') {
        return {
          ...common,
          title: isRTL ? 'المركز المالي (الميزانية العمومية)' : 'Balance Sheet',
          columns: [isRTL ? 'القسم / الحساب' : 'Section / Account', amount],
          rows: [
            ...balanceSheet.assets.map(a => [`[${isRTL ? 'أصول' : 'Asset'}] ${isRTL ? a.accountNameAr : a.accountName}`, a.netBalance]),
            [isRTL ? 'إجمالي الأصول' : 'Total Assets', balanceSheet.totalAssets],
            ...balanceSheet.liabilities.map(l => [`[${isRTL ? 'التزامات' : 'Liability'}] ${isRTL ? l.accountNameAr : l.accountName}`, -l.netBalance]),
            [isRTL ? 'إجمالي الالتزامات' : 'Total Liabilities', balanceSheet.totalLiabilities],
            ...balanceSheet.equity.map(eq => [`[${isRTL ? 'حقوق ملكية' : 'Equity'}] ${isRTL ? eq.accountNameAr : eq.accountName}`, -eq.netBalance]),
            [isRTL ? 'صافي ربح الفترة' : 'Net Income', balancePending ? pending : balanceSheet.netIncome],
            [isRTL ? 'إجمالي الالتزامات وحقوق الملكية' : 'Total Liabilities & Equity', balancePending ? pending : balanceSheet.totalLiabilitiesAndEquity],
          ],
        };
      }
      if (financialSubTab === 'vat') {
        return {
          ...common,
          title: isRTL ? 'ملخص ضريبة القيمة المضافة' : 'VAT Summary',
          columns: [t('common.description'), amount],
          rows: [
            [isRTL ? 'ضريبة مخرجات المبيعات' : 'Output VAT (Sales)', vatSummary.outputVatSales],
            [isRTL ? 'ضريبة مردودات وعكس المبيعات' : 'Output VAT Reversals & Returns', -vatSummary.outputVatReturnsAndReversals],
            [isRTL ? 'صافي ضريبة المخرجات' : 'Net Output VAT', vatSummary.netOutputVat],
            [isRTL ? 'ضريبة مدخلات المشتريات' : 'Input VAT (Purchases)', vatSummary.inputVatPurchases],
            [isRTL ? 'عكس ضريبة المشتريات' : 'Input VAT Reversals', -vatSummary.inputVatReversals],
            [isRTL ? 'صافي ضريبة المدخلات' : 'Net Input VAT', vatSummary.netInputVat],
            [isRTL ? 'صافي الضريبة المستحقة (المخرجات - المدخلات)' : 'Net VAT Payable', vatSummary.netVatPayable],
          ],
        };
      }
      if (financialSubTab === 'journal') {
        return {
          ...common,
          title: isRTL ? 'دفتر اليومية العام' : 'General Journal Ledger',
          columns: [isRTL ? 'رقم القيد' : 'Entry #', t('common.date'), t('common.description'), isRTL ? 'مدين' : 'Debit', isRTL ? 'دائن' : 'Credit'],
          rows: filteredJournals.map(j => [j.entryNumber, j.date, j.description, j.totalDebit, j.totalCredit]),
        };
      }
      return { ...common, title: t('reports.incomeStatement'), columns: [t('common.description'), amount], rows: [
        [t('common.revenue'), incomeStatement.totalSalesRevenue],
        [t('common.costOfGoods'), costValue(incomeStatement.costOfGoodsSold)],
        [t('common.grossProfit'), costValue(incomeStatement.grossProfit)],
        [isRTL ? 'إيرادات تشغيلية أخرى' : 'Other Operating Income', incomeStatement.otherOperatingIncome || 0],
        [t('common.operatingExpenses'), incomeStatement.totalOperatingExpenses],
        [isRTL ? 'الإهلاك' : 'Depreciation', incomeStatement.assetDepreciationExpense],
        [t('common.netIncome'), costValue(incomeStatement.netProfit)],
        ...comparison,
      ] };
    }
    if (reportType === 'hr' && canViewHrReport) return { ...common, title: t('reports.payrollReport'),
      columns: [t('common.name'), isRTL ? 'الشهر' : 'Month', isRTL ? 'السنة' : 'Year', amount, t('common.status')],
      rows: payrollRecords.filter(payrollPeriodMatches).map(p => [p.employeeName, p.month, p.year, p.netSalary, p.status]) };
    if (reportType === 'hr') return { ...common, title: t('reports.payrollReport'), columns: [], rows: [] };
    return { ...common, title: t('reports.maintenance'),
      columns: [isRTL ? 'رقم الإيصال' : 'Receipt', t('common.customer'), isRTL ? 'الجهاز' : 'Device', t('common.date'), t('common.status'), isRTL ? 'التكلفة المتوقعة' : 'Expected cost', t('common.paid')],
      rows: (state.data.maintenanceReceipts || []).filter(r => inDateRange(r.createdAt, dateFrom, dateTo)).map(r => [r.receiptNumber, r.customerName, r.deviceName, r.receivedDate, r.status, r.expectedCost, r.depositPaid]) };
  };
  const exportExcel = () => exportTableReport(selectedReport(), `${reportType}_${dateFrom}_${dateTo}.xlsx`);
  const exportPdf = () => printReport(selectedReport());

  const reportCards = [
    { id: 'sales', label: t('reports.sales'), icon: <TrendingUp size={18} />, color: 'bg-primary/10 text-primary' },
    { id: 'inventory', label: t('reports.inventory'), icon: <Package size={18} />, color: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400' },
    { id: 'financial', label: t('reports.financial'), icon: <BarChart3 size={18} />, color: 'bg-secondary-container text-on-secondary-container' },
    ...(canViewHrReport
      ? [{ id: 'hr', label: t('reports.hr'), icon: <Users size={18} />, color: 'bg-amber-500/12 text-amber-700 dark:text-amber-400' }]
      : []),
    { id: 'maintenance', label: t('reports.maintenance'), icon: <Wrench size={18} />, color: 'bg-primary/10 text-primary' },
  ];

  const chartTooltipStyle = {
    backgroundColor: 'hsl(var(--card))',
    borderColor: 'hsl(var(--border))',
    borderRadius: '0.75rem',
    color: 'hsl(var(--foreground))',
    fontSize: '12px',
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('nav.reports')}
        subtitle={
          isRTL
            ? 'التقارير التحليلية والقوائم المالية والمطابقة'
            : 'Operational analytics, financial statements, and journal reconciliation'
        }
        actions={<StatusBadge tone="neutral" label={scopeLabel} />}
      />

      {/* Report Type Selector */}
      <div className={`grid grid-cols-2 sm:grid-cols-3 ${canViewHrReport ? 'xl:grid-cols-5' : 'xl:grid-cols-4'} gap-3`}>
        {reportCards.map(card => (
          <button
            key={card.id}
            type="button"
            onClick={() => setReportType(card.id as typeof reportType)}
            className={`p-4 rounded-xl border text-start transition-all ${
              reportType === card.id
                ? 'border-primary bg-primary/10 shadow-sm'
                : 'border-border bg-card hover:bg-surface-container-low'
            }`}
          >
            <div className={`w-10 h-10 rounded-lg ${card.color} flex items-center justify-center mb-2.5`}>
              {card.icon}
            </div>
            <p className="text-sm font-semibold text-foreground">{card.label}</p>
          </button>
        ))}
      </div>

      {/* Date Range Filter */}
      <div className="bg-card rounded-xl border border-border p-4 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <Calendar size={16} className="text-muted-foreground" />
          <span className="text-sm text-muted-foreground">{t('reports.fromDate')}</span>
          <input
            type="date"
            aria-label={t('reports.fromDate')}
            value={dateFrom}
            onChange={e => setDateFrom(e.target.value)}
            className="px-3 py-1.5 border border-border rounded-lg text-sm bg-card text-foreground font-mono focus:outline-none focus:ring-2 focus:ring-primary/30"
          />
        </div>
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">{t('reports.toDate')}</span>
          <input
            type="date"
            aria-label={t('reports.toDate')}
            value={dateTo}
            onChange={e => setDateTo(e.target.value)}
            className="px-3 py-1.5 border border-border rounded-lg text-sm bg-card text-foreground font-mono focus:outline-none focus:ring-2 focus:ring-primary/30"
          />
        </div>
        <div className="flex items-center gap-2 ms-auto">
          <Button variant="outline" size="sm" onClick={exportExcel} disabled={!validRange} className="gap-1.5">
            <Download size={14} />
            <span>Excel</span>
          </Button>
          <Button size="sm" onClick={exportPdf} disabled={!validRange} className="gap-1.5">
            <Download size={14} />
            <span>{isRTL ? 'طباعة / PDF' : 'Print / PDF'}</span>
          </Button>
        </div>
      </div>

      {!validRange && (
        <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 text-destructive px-4 py-3 text-sm">
          {isRTL ? 'حدد تاريخ بداية ونهاية صحيحين.' : 'Select a valid start and end date.'}
        </div>
      )}
      {unpostedCount > 0 && reportType === 'sales' && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300 px-4 py-3 text-sm">
          {isRTL
            ? `يوجد ${unpostedCount} فاتورة غير مُرحّلة مستبعدة من التقرير. اعتمدها ورحّلها من المبيعات لتظهر هنا.`
            : `${unpostedCount} unposted invoice(s) excluded. Approve and post them in Sales to include them here.`}
        </div>
      )}

      {/* Sales Report */}
      {reportType === 'sales' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <StatCard
              title={`${t('reports.salesSummary')} ${isRTL ? '(صافي بدون ضريبة)' : '(Net, excl. VAT)'}`}
              value={<bdi dir="ltr" className="bidi-isolate font-mono text-emerald-600 dark:text-emerald-400">{formatCurrency(incomeStatement.totalSalesRevenue)}</bdi>}
              icon={<TrendingUp size={18} />}
              iconTone="success"
              meta={`${filteredSales.length} ${t('sales.invoices')}`}
            />
            <StatCard
              title={t('purchases.orders')}
              value={<bdi dir="ltr" className="bidi-isolate font-mono text-primary">{formatCurrency(round2(filteredPurchases.reduce((s, i) => s + i.total, 0)))}</bdi>}
              icon={<Package size={18} />}
              iconTone="primary"
              meta={`${filteredPurchases.length} ${t('purchases.orders')}`}
            />
            <StatCard
              title={t('common.profit')}
              value={
                incomeStatement.costPending ? (
                  pending
                ) : (
                  <bdi dir="ltr" className="bidi-isolate font-mono text-amber-600 dark:text-amber-400">
                    {formatCurrency(incomeStatement.grossProfit)}
                  </bdi>
                )
              }
              icon={<BarChart3 size={18} />}
              iconTone="warning"
              meta={
                <span className="font-mono">
                  {!incomeStatement.costPending && incomeStatement.totalSalesRevenue > 0
                    ? `${((incomeStatement.grossProfit / incomeStatement.totalSalesRevenue) * 100).toFixed(1)}% `
                    : incomeStatement.costPending
                      ? '— '
                      : '0.0% '}
                  {t('common.margin')}
                </span>
              }
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-card rounded-xl border border-border p-5">
              <h3 className="text-base font-semibold text-foreground mb-4">{t('reports.salesSummary')}</h3>
              <div className="h-64" dir="ltr">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={salesByMonth}>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                    <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} tickFormatter={formatChartAmount} />
                    <Tooltip contentStyle={chartTooltipStyle} formatter={(value: number) => formatCurrency(value)} />
                    <Bar dataKey="sales" fill="#00377D" radius={[4, 4, 0, 0]} name={t('common.sales')} isAnimationActive={false} />
                    <Bar dataKey="purchases" fill="#DC2626" radius={[4, 4, 0, 0]} name={t('common.purchases')} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div className="bg-card rounded-xl border border-border p-5">
              <h3 className="text-base font-semibold text-foreground mb-4">{t('reports.bestSellers')}</h3>
              {topItems.length === 0 ? (
                <StateFeedback state="empty" title={isRTL ? 'لا توجد مبيعات في هذه الفترة' : 'No sales in this period'} />
              ) : (
                <div className="space-y-3">
                  {topItems.map((item, idx) => {
                    const maxRevenue = topItems[0]?.revenue || 1;
                    return (
                      <div key={idx} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-sm">
                          <span className="text-foreground font-medium truncate">{isRTL ? item.nameAr || item.name : item.name}</span>
                          <bdi dir="ltr" className="bidi-isolate font-mono text-muted-foreground shrink-0">
                            {formatCurrency(item.revenue)}
                          </bdi>
                        </div>
                        <div className="w-full h-2 bg-surface-container-low rounded-full overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all"
                            style={{ width: `${(item.revenue / maxRevenue) * 100}%`, backgroundColor: COLORS[idx % COLORS.length] }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Inventory Report */}
      {reportType === 'inventory' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-border bg-surface-container-low px-4 py-2.5 text-xs text-muted-foreground">
            {isRTL
              ? 'لقطة المخزون الحالية: تعكس هذه الأرقام الكميات والتقييم الفعلي للمخزون الآن وليس وفق نطاق التاريخ.'
              : 'Current live stock snapshot: reflects on-hand quantities and valuation as of now rather than historical date filtering.'}
          </div>
          <div className={`grid grid-cols-1 ${canViewCost ? 'sm:grid-cols-4' : 'sm:grid-cols-2'} gap-4`}>
            <StatCard
              title={`${t('common.total')} ${t('common.items')}`}
              value={<bdi dir="ltr" className="bidi-isolate font-mono">{items.length}</bdi>}
              icon={<Package size={18} />}
              iconTone="neutral"
            />
            {canViewCost && (
              <StatCard
                title={t('common.inventoryValue')}
                value={<bdi dir="ltr" className="bidi-isolate font-mono text-primary">{formatCurrency(inventoryValue)}</bdi>}
                icon={<BarChart3 size={18} />}
                iconTone="primary"
              />
            )}
            <StatCard
              title={t('common.retailValue')}
              value={<bdi dir="ltr" className="bidi-isolate font-mono text-emerald-600 dark:text-emerald-400">{formatCurrency(inventoryRetailValue)}</bdi>}
              icon={<TrendingUp size={18} />}
              iconTone="success"
            />
            {canViewCost && (
              <StatCard
                title={t('common.potentialProfit')}
                value={<bdi dir="ltr" className="bidi-isolate font-mono text-amber-600 dark:text-amber-400">{formatCurrency(round2(inventoryRetailValue - inventoryValue))}</bdi>}
                icon={<TrendingUp size={18} />}
                iconTone="warning"
              />
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-card rounded-xl border border-border p-5">
              <h3 className="text-base font-semibold text-foreground mb-4">{t('common.lowStock')}</h3>
              {lowStockItems.length === 0 ? (
                <StateFeedback state="empty" title={t('common.allStockOk')} />
              ) : (
                <div className="space-y-2">
                  {lowStockItems.map(item => (
                    <div key={item.id} className="flex justify-between items-center p-2.5 bg-amber-500/10 border border-amber-500/20 rounded-lg text-sm">
                      <span className="text-amber-800 dark:text-amber-200 font-medium">{isRTL ? item.nameAr || item.name : item.name}</span>
                      <bdi dir="ltr" className="bidi-isolate font-mono text-amber-700 dark:text-amber-400">
                        {item.stockQuantity} / {item.minStockLevel}
                      </bdi>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="bg-card rounded-xl border border-border p-5">
              <h3 className="text-base font-semibold text-foreground mb-4">{t('common.outOfStock')}</h3>
              {outOfStockItems.length === 0 ? (
                <StateFeedback state="empty" title={t('common.noOutOfStock')} />
              ) : (
                <div className="space-y-2">
                  {outOfStockItems.map(item => (
                    <div key={item.id} className="flex justify-between items-center p-2.5 bg-destructive/10 border border-destructive/20 rounded-lg text-sm">
                      <span className="text-destructive font-medium">{isRTL ? item.nameAr || item.name : item.name}</span>
                      <bdi dir="ltr" className="bidi-isolate font-mono text-destructive">0</bdi>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {showExpiryReport && (
            <div className="bg-card rounded-xl border border-border p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-semibold text-foreground">
                  {isRTL ? 'تقرير الأصناف المنتهية والقريبة من الانتهاء' : 'Expiring & Expired Stock Report'}
                </h3>
                <select
                  value={expiryWindowDays}
                  onChange={e => setExpiryWindowDays(Number(e.target.value) as 30 | 60 | 90)}
                  className="px-2.5 py-1.5 border border-border rounded-lg text-xs bg-card text-foreground"
                >
                  <option value={30}>{isRTL ? 'خلال 30 يومًا' : 'Within 30 days'}</option>
                  <option value={60}>{isRTL ? 'خلال 60 يومًا' : 'Within 60 days'}</option>
                  <option value={90}>{isRTL ? 'خلال 90 يومًا' : 'Within 90 days'}</option>
                </select>
              </div>
              {expiringStockItems.length === 0 ? (
                <StateFeedback
                  state="empty"
                  title={isRTL ? 'لا توجد أصناف قريبة من انتهاء الصلاحية ضمن هذه المدة.' : 'No items expiring within the selected window.'}
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-surface-container-low border-b border-border text-xs text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 text-start font-semibold">{t('common.name')}</th>
                        <th className="px-3 py-2 text-start font-semibold">{isRTL ? 'التشغيلة' : 'Batch #'}</th>
                        <th className="px-3 py-2 text-start font-semibold">{isRTL ? 'تاريخ الانتهاء' : 'Expiry Date'}</th>
                        <th className="px-3 py-2 text-center font-semibold">{t('common.quantity')}</th>
                        <th className="px-3 py-2 text-center font-semibold">{t('common.status')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {expiringStockItems.map(({ item, daysLeft }) => (
                        <tr key={item.id} className="hover:bg-surface-container-low">
                          <td className="px-3 py-2 font-medium">{isRTL ? item.nameAr || item.name : item.name}</td>
                          <td className="px-3 py-2">{item.batchNumber ? <CodeToken>{item.batchNumber}</CodeToken> : '—'}</td>
                          <td className="px-3 py-2 font-mono text-xs"><bdi dir="ltr" className="bidi-isolate">{item.expiryDate}</bdi></td>
                          <td className="px-3 py-2 text-center font-mono"><bdi dir="ltr" className="bidi-isolate">{item.stockQuantity}</bdi></td>
                          <td className="px-3 py-2 text-center">
                            <StatusBadge
                              tone={daysLeft < 0 ? 'error' : 'warning'}
                              label={daysLeft < 0 ? (isRTL ? 'منتهي' : 'Expired') : isRTL ? `${daysLeft} يوم` : `${daysLeft}d left`}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Financial Report */}
      {reportType === 'financial' && (
        <div className="space-y-4">
          <div className="bg-surface-container-low rounded-xl border border-border/70 p-1 inline-flex flex-wrap gap-1">
            {([
              { id: 'pnl', label: t('reports.incomeStatement') },
              { id: 'trial_balance', label: isRTL ? 'ميزان المراجعة' : 'Trial Balance' },
              { id: 'balance_sheet', label: isRTL ? 'المركز المالي' : 'Balance Sheet' },
              { id: 'coverage', label: coverageTable.title },
              { id: 'journal', label: isRTL ? 'دفتر اليومية' : 'Journal Ledger' },
              { id: 'vat', label: isRTL ? 'تقرير الضريبة (VAT)' : 'VAT Summary' },
            ] as const).map(sub => (
              <button
                key={sub.id}
                type="button"
                onClick={() => setFinancialSubTab(sub.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                  financialSubTab === sub.id
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground hover:bg-card'
                }`}
              >
                {sub.label}
              </button>
            ))}
          </div>

          <div
            data-testid="coverage-summary"
            className={`rounded-xl border px-4 py-3 text-sm space-y-1 ${
              issues || hasTreasuryGlMismatch || duplicateJournalNumbers.length > 0
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                : 'border-border bg-surface-container-low text-foreground'
            }`}
          >
            <div>{scopeLabel} · {coverageSummary}</div>
            {issues > 0 && <p>{isRTL ? 'الأرقام الدفترية تقتصر على القيود المسجلة. راجع الفروق قبل الاعتماد.' : 'Ledger totals include recorded entries only. Review differences before approval.'}</p>}
            {duplicateJournalNumbers.length > 0 && (
              <p data-testid="duplicate-jv-warning">
                {isRTL
                  ? `تحذير: تم اكتشاف ${duplicateJournalNumbers.length} رقم قيد يومية مكرر: ${duplicateJournalNumbers.slice(0, 5).map(d => `${d.entryNumber} (×${d.count})`).join('، ')}`
                  : `Warning: ${duplicateJournalNumbers.length} duplicate journal voucher number(s) detected: ${duplicateJournalNumbers.slice(0, 5).map(d => `${d.entryNumber} (×${d.count})`).join(', ')}`}
              </p>
            )}
            {hasTreasuryGlMismatch && (
              <p data-testid="treasury-gl-mismatch-summary">
                {isRTL
                  ? `تحذير مطابقة الخزينة والأستاذ العام: يوجد فارق قدره ${formatCurrency(treasuryIntegrity.totalDifference)} بين أرصدة الخزائن (${formatCurrency(treasuryIntegrity.totalTreasuryBalance)}) والأستاذ العام (${formatCurrency(treasuryIntegrity.totalGlCashBalance)}).`
                  : `Cash/Treasury vs GL mismatch: difference of ${formatCurrency(treasuryIntegrity.totalDifference)} between Treasury (${formatCurrency(treasuryIntegrity.totalTreasuryBalance)}) and GL Cash/Bank (${formatCurrency(treasuryIntegrity.totalGlCashBalance)}).`}
              </p>
            )}
            {incomeStatement.costPending && <p>{pending}</p>}
          </div>
          {financialSubTab === 'coverage' && (
            <div className="space-y-3">
              {duplicateJournalNumbers.length > 0 && (
                <div role="alert" className="rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 px-4 py-3 text-xs space-y-1">
                  <p className="font-semibold">
                    {isRTL ? 'أرقام قيود يومية مكررة تحتاج مراجعة' : 'Duplicate journal voucher numbers require review'}
                  </p>
                  <p className="font-mono">
                    {duplicateJournalNumbers.map(d => `${d.entryNumber} (×${d.count})`).join(' · ')}
                  </p>
                </div>
              )}
              <div className="overflow-auto max-h-[65vh] rounded-xl border border-border bg-card">
                <table className="w-full text-start text-xs" data-testid="reconciliation">
                  <thead className="sticky top-0 bg-surface-container-low border-b border-border"><tr>{coverageTable.columns.map(c => <th className="px-2 py-3 text-start font-semibold" key={c}>{c}</th>)}</tr></thead>
                  <tbody>{coverageTable.rows.map((row, i) => {
                    const rowStatus = coverage[i]?.status;
                    const isProblemRow = rowStatus && !['matched', 'manual', 'other'].includes(rowStatus);
                    return (
                      <tr className={`border-t border-border hover:bg-surface-container-low ${isProblemRow ? 'bg-amber-500/5' : ''}`} key={i}>
                        {row.map((value, j) => <td dir={typeof value === 'number' ? 'ltr' : undefined} className="px-2 py-3 tabular-nums max-w-44 break-words" key={j}>{value}</td>)}
                      </tr>
                    );
                  })}</tbody>
                </table>
              </div>
            </div>
          )}

          {financialSubTab === 'pnl' && (
            <div className="bg-card rounded-xl border border-border p-5">
              <h3 className="text-base font-semibold text-foreground mb-4">{t('reports.incomeStatement')}</h3>
              <div className="space-y-2 max-w-md border-b border-border mb-4 pb-3">
                {comparison.map(([label, amount]) => (
                  <div className="flex justify-between gap-4 text-sm" key={label}>
                    <span>{label}</span>
                    <bdi dir="ltr" className="bidi-isolate font-mono">{typeof amount === 'number' ? formatCurrency(amount) : amount}</bdi>
                  </div>
                ))}
              </div>
              <div className="space-y-2 max-w-md">
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">{t('common.revenue')}</span>
                  <bdi dir="ltr" className="bidi-isolate font-mono font-medium">{formatCurrency(incomeStatement.totalSalesRevenue)}</bdi>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">{t('common.costOfGoods')}</span>
                  <bdi dir="ltr" className="bidi-isolate font-mono text-destructive">{incomeStatement.costPending ? pending : formatCurrency(-incomeStatement.costOfGoodsSold)}</bdi>
                </div>
                <div className="flex justify-between text-sm border-t border-border pt-2">
                  <span className="font-medium text-foreground">{t('common.grossProfit')}</span>
                  <bdi dir="ltr" className="bidi-isolate font-mono font-medium text-emerald-600 dark:text-emerald-400">{incomeStatement.costPending ? pending : formatCurrency(incomeStatement.grossProfit)}</bdi>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">{isRTL ? 'إيرادات تشغيلية أخرى (وصيانة)' : 'Other Operating Income'}</span>
                  <bdi dir="ltr" className="bidi-isolate font-mono text-emerald-600 dark:text-emerald-400">+{formatCurrency(incomeStatement.otherOperatingIncome || 0)}</bdi>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">{t('common.operatingExpenses')}</span>
                  <bdi dir="ltr" className="bidi-isolate font-mono text-destructive">-{formatCurrency(incomeStatement.totalOperatingExpenses)}</bdi>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">{isRTL ? 'الإهلاك' : 'Depreciation'}</span>
                  <bdi dir="ltr" className="bidi-isolate font-mono">-{formatCurrency(incomeStatement.assetDepreciationExpense)}</bdi>
                </div>
                <div className="flex justify-between text-base font-bold border-t border-border pt-2">
                  <span className="text-foreground">{t('common.netIncome')}</span>
                  <bdi dir="ltr" className="bidi-isolate font-mono text-emerald-600 dark:text-emerald-400">{incomeStatement.costPending ? pending : formatCurrency(incomeStatement.netProfit)}</bdi>
                </div>
              </div>
            </div>
          )}

          {financialSubTab === 'trial_balance' && (
            <div className="bg-card rounded-xl border border-border overflow-hidden">
              <div className="p-4 border-b border-border flex items-center justify-between flex-wrap gap-2">
                <h3 className="text-base font-semibold text-foreground">{isRTL ? 'ميزان المراجعة (خلال الفترة)' : 'Trial Balance'}</h3>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-mono text-muted-foreground">
                    {isRTL ? 'مدين' : 'Dr'}: <bdi dir="ltr" className="bidi-isolate">{formatCurrency(trialBalanceDebit)}</bdi> | {isRTL ? 'دائن' : 'Cr'}: <bdi dir="ltr" className="bidi-isolate">{formatCurrency(trialBalanceCredit)}</bdi>
                  </span>
                  {!isTrialBalanceBalanced && (
                    <StatusBadge tone="warning" label={isRTL ? 'فارق غير متوازن' : 'Imbalance'} />
                  )}
                  {hasTreasuryGlMismatch && (
                    <StatusBadge tone="warning" label={isRTL ? 'فارق بين الخزينة والأستاذ العام' : 'Treasury vs GL Mismatch'} />
                  )}
                </div>
              </div>
              {hasTreasuryGlMismatch && (
                <div role="alert" data-testid="trial-balance-treasury-warning" className="mx-4 mt-3 rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 px-4 py-3 text-xs space-y-1.5">
                  <p className="font-semibold">
                    {isRTL
                      ? 'تحذير: رصيد الخزائن/البنوك الفعلي لا يطابق رصيدها في دفتر الأستاذ العام'
                      : 'Warning: Actual Treasury account balances do not match GL Cash/Bank balances'}
                  </p>
                  <div className="space-y-1">
                    {treasuryIntegrity.mismatchedAccounts.map(acc => (
                      <div key={acc.accountId} className="flex flex-wrap items-center justify-between gap-2 font-mono">
                        <span>{isRTL ? acc.accountNameAr : acc.accountName}</span>
                        <bdi dir="ltr" className="bidi-isolate">
                          {isRTL ? 'الخزينة' : 'Treasury'}: {formatCurrency(acc.treasuryBalance)} · {isRTL ? 'الأستاذ العام' : 'GL'}: {formatCurrency(acc.glBalance)} · {isRTL ? 'الفارق' : 'Diff'}: {formatCurrency(acc.difference)}
                        </bdi>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-surface-container-low border-b border-border">
                    <tr>
                      <th className="px-4 py-2.5 text-xs font-semibold text-start">{isRTL ? 'اسم الحساب' : 'Account'}</th>
                      <th className="px-4 py-2.5 text-xs font-semibold text-start">{isRTL ? 'النوع' : 'Type'}</th>
                      <th className="px-4 py-2.5 text-xs font-semibold text-center">{isRTL ? 'مدين' : 'Debit'}</th>
                      <th className="px-4 py-2.5 text-xs font-semibold text-center">{isRTL ? 'دائن' : 'Credit'}</th>
                      <th className="px-4 py-2.5 text-xs font-semibold text-center">{isRTL ? 'الرصيد الصافي' : 'Net'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {trialBalance.map((row, idx) => (
                      <tr key={idx} className="hover:bg-surface-container-low">
                        <td className="px-4 py-2 font-medium">{isRTL ? row.accountNameAr : row.accountName}</td>
                        <td className="px-4 py-2 text-xs text-muted-foreground">{row.accountType}</td>
                        <td className="px-4 py-2 text-center font-mono"><bdi dir="ltr" className="bidi-isolate">{formatCurrency(row.debit)}</bdi></td>
                        <td className="px-4 py-2 text-center font-mono"><bdi dir="ltr" className="bidi-isolate">{formatCurrency(row.credit)}</bdi></td>
                        <td className="px-4 py-2 text-center font-mono font-semibold"><bdi dir="ltr" className="bidi-isolate">{formatCurrency(row.netBalance)}</bdi></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {financialSubTab === 'balance_sheet' && (
            <div className="bg-card rounded-xl border border-border p-5 space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h3 className="text-base font-semibold text-foreground">{isRTL ? 'الميزانية العمومية / المركز المالي' : 'Balance Sheet'}</h3>
                <StatusBadge
                  tone={!balancePending && !issues && !hasTreasuryGlMismatch && isAccountingBalanced ? 'success' : 'warning'}
                  label={
                    balancePending
                      ? pending
                      : hasTreasuryGlMismatch
                        ? isRTL
                          ? 'فارق بين الخزينة والأستاذ العام'
                          : 'Treasury vs GL Mismatch'
                        : issues
                          ? coverageSummary
                          : isAccountingBalanced
                            ? isRTL
                              ? 'متوازنة ✓'
                              : 'Balanced ✓'
                            : isRTL
                              ? 'فارق غير متوازن'
                              : 'Imbalance'
                  }
                />
              </div>
              {hasTreasuryGlMismatch && (
                <div role="alert" data-testid="balance-sheet-treasury-warning" className="rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 px-4 py-3 text-xs space-y-1.5">
                  <p className="font-semibold">
                    {isRTL
                      ? 'تحذير: يوجد فارق بين أرصدة الخزائن/البنوك الفعلية وأرصدة النقدية في الميزانية (الأستاذ العام)'
                      : 'Warning: Actual Treasury balances differ from GL Cash/Bank balances in the Balance Sheet'}
                  </p>
                  <div className="space-y-1">
                    {treasuryIntegrity.mismatchedAccounts.map(acc => (
                      <div key={acc.accountId} className="flex flex-wrap items-center justify-between gap-2 font-mono">
                        <span>{isRTL ? acc.accountNameAr : acc.accountName}</span>
                        <bdi dir="ltr" className="bidi-isolate">
                          {isRTL ? 'الخزينة' : 'Treasury'}: {formatCurrency(acc.treasuryBalance)} · {isRTL ? 'الأستاذ العام' : 'GL'}: {formatCurrency(acc.glBalance)} · {isRTL ? 'الفارق' : 'Diff'}: {formatCurrency(acc.difference)}
                        </bdi>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm">
                <div className="space-y-2 border border-border rounded-xl p-4 bg-surface-container-low">
                  <h4 className="font-semibold text-foreground border-b border-border pb-2">{isRTL ? 'الأصول' : 'Assets'}</h4>
                  {balanceSheet.assets.map((a, i) => (
                    <div key={i} className="flex justify-between gap-2">
                      <span className="text-muted-foreground">{isRTL ? a.accountNameAr : a.accountName}</span>
                      <bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(a.netBalance)}</bdi>
                    </div>
                  ))}
                  <div className="flex justify-between font-bold border-t border-border pt-2">
                    <span>{isRTL ? 'إجمالي الأصول' : 'Total Assets'}</span>
                    <bdi dir="ltr" className="bidi-isolate font-mono text-primary">{formatCurrency(balanceSheet.totalAssets)}</bdi>
                  </div>
                </div>
                <div className="space-y-2 border border-border rounded-xl p-4 bg-surface-container-low">
                  <h4 className="font-semibold text-foreground border-b border-border pb-2">{isRTL ? 'الالتزامات وحقوق الملكية' : 'Liabilities & Equity'}</h4>
                  {balanceSheet.liabilities.map((l, i) => (
                    <div key={`l-${i}`} className="flex justify-between gap-2">
                      <span className="text-muted-foreground">{isRTL ? l.accountNameAr : l.accountName}</span>
                      <bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(-l.netBalance)}</bdi>
                    </div>
                  ))}
                  {balanceSheet.equity.map((eq, i) => (
                    <div key={`e-${i}`} className="flex justify-between gap-2">
                      <span className="text-muted-foreground">{isRTL ? eq.accountNameAr : eq.accountName}</span>
                      <bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(-eq.netBalance)}</bdi>
                    </div>
                  ))}
                  <div className="flex justify-between gap-2">
                    <span className="text-muted-foreground">{isRTL ? 'صافي ربح/خسارة الفترة' : 'Net Income'}</span>
                    <bdi dir="ltr" className="bidi-isolate font-mono">{balancePending ? pending : formatCurrency(balanceSheet.netIncome)}</bdi>
                  </div>
                  <div className="flex justify-between font-bold border-t border-border pt-2">
                    <span>{isRTL ? 'الإجمالي' : 'Total L & E'}</span>
                    <bdi dir="ltr" className="bidi-isolate font-mono text-primary">{balancePending ? pending : formatCurrency(balanceSheet.totalLiabilitiesAndEquity)}</bdi>
                  </div>
                </div>
              </div>
            </div>
          )}

          {financialSubTab === 'journal' && (
            <div className="bg-card rounded-xl border border-border p-4 space-y-3">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <h3 className="text-base font-semibold text-foreground">{isRTL ? 'دفتر اليومية العام (Journal Ledger)' : 'Journal Ledger'}</h3>
                <input
                  type="text"
                  value={journalSearch}
                  onChange={e => setJournalSearch(e.target.value)}
                  placeholder={t('common.search')}
                  className="px-3 py-1.5 border border-border rounded-lg text-xs bg-card text-foreground w-64"
                />
              </div>
              {duplicateJournalNumbers.length > 0 && (
                <div role="alert" className="rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 px-3.5 py-2.5 text-xs space-y-1">
                  <p className="font-semibold">
                    {isRTL ? 'تنبيه: توجد أرقام قيود يومية مكررة في الدفتر' : 'Warning: Duplicate journal voucher numbers found in ledger'}
                  </p>
                  <p className="font-mono">
                    {duplicateJournalNumbers.map(d => `${d.entryNumber} (×${d.count})`).join(' · ')}
                  </p>
                </div>
              )}
              {filteredJournals.length === 0 ? (
                <StateFeedback state="empty" title={isRTL ? 'لا توجد قيود يومية في الفترة المحددة' : 'No journal entries in period'} />
              ) : (
                <div className="space-y-3 max-h-[480px] overflow-y-auto">
                  {filteredJournals.map(j => (
                    <div key={j.id} className={`border rounded-xl p-3 text-xs space-y-2 ${duplicateEntryNumberSet.has(j.entryNumber) ? 'border-amber-500/50 bg-amber-500/5' : 'border-border'}`}>
                      <div className="flex items-center justify-between flex-wrap gap-2 border-b border-border pb-1.5">
                        <span className="flex items-center gap-2">
                          <CodeToken className="text-primary">{j.entryNumber}</CodeToken>
                          {duplicateEntryNumberSet.has(j.entryNumber) && (
                            <StatusBadge tone="warning" label={isRTL ? 'مكرر' : 'Duplicate'} />
                          )}
                          <bdi dir="ltr" className="bidi-isolate font-mono text-muted-foreground">{j.date}</bdi>
                        </span>
                        <span className="text-foreground font-medium">{j.description}</span>
                        <span className="font-mono text-muted-foreground">
                          {isRTL ? 'الإجمالي' : 'Total'}: <bdi dir="ltr" className="bidi-isolate">{formatCurrency(j.totalDebit)}</bdi>
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        {j.lines.map((line, idx) => (
                          <div key={idx} className="flex justify-between px-2.5 py-1 bg-surface-container-low rounded-lg">
                            <span>{isRTL ? (line.accountNameAr || line.accountName) : line.accountName}</span>
                            <span className="font-mono">
                              {line.debit > 0
                                ? `${isRTL ? 'مدين' : 'Dr'} ${formatCurrency(line.debit)}`
                                : `${isRTL ? 'دائن' : 'Cr'} ${formatCurrency(line.credit)}`}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {financialSubTab === 'vat' && (
            <div className="bg-card rounded-xl border border-border p-5">
              <h3 className="text-base font-semibold text-foreground mb-4">{isRTL ? 'ملخص ضريبة القيمة المضافة (VAT Summary)' : 'VAT Summary'}</h3>
              <div className="space-y-2 max-w-md text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">{isRTL ? 'ضريبة المخرجات (المبيعات)' : 'Output VAT (Sales)'}</span><bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(vatSummary.outputVatSales)}</bdi></div>
                <div className="flex justify-between"><span className="text-muted-foreground">{isRTL ? 'ضريبة مردودات وعكس المبيعات' : 'Output VAT Reversals & Returns'}</span><bdi dir="ltr" className="bidi-isolate font-mono text-destructive">-{formatCurrency(vatSummary.outputVatReturnsAndReversals)}</bdi></div>
                <div className="flex justify-between font-medium border-t border-border pt-1"><span>{isRTL ? 'صافي ضريبة المخرجات' : 'Net Output VAT'}</span><bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(vatSummary.netOutputVat)}</bdi></div>
                <div className="flex justify-between pt-2"><span className="text-muted-foreground">{isRTL ? 'ضريبة المدخلات (المشتريات)' : 'Input VAT (Purchases)'}</span><bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(vatSummary.inputVatPurchases)}</bdi></div>
                <div className="flex justify-between"><span className="text-muted-foreground">{isRTL ? 'عكس ضريبة المشتريات' : 'Input VAT Reversals'}</span><bdi dir="ltr" className="bidi-isolate font-mono text-destructive">-{formatCurrency(vatSummary.inputVatReversals)}</bdi></div>
                <div className="flex justify-between font-medium border-t border-border pt-1"><span>{isRTL ? 'صافي ضريبة المدخلات' : 'Net Input VAT'}</span><bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(vatSummary.netInputVat)}</bdi></div>
                <div className="flex justify-between text-base font-bold border-t border-border pt-2">
                  <span>{isRTL ? 'صافي ضريبة القيمة المضافة المستحقة' : 'Net VAT Payable'}</span>
                  <bdi dir="ltr" className={`bidi-isolate font-mono ${vatSummary.netVatPayable >= 0 ? 'text-primary' : 'text-emerald-600 dark:text-emerald-400'}`}>
                    {formatCurrency(vatSummary.netVatPayable)}
                  </bdi>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* HR Report */}
      {reportType === 'hr' && canViewHrReport && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <StatCard
              title={t('hr.employees')}
              value={<bdi dir="ltr" className="bidi-isolate font-mono">{employees.length}</bdi>}
              icon={<Users size={18} />}
              iconTone="neutral"
            />
            <StatCard
              title={t('reports.payrollReport')}
              value={<bdi dir="ltr" className="bidi-isolate font-mono text-primary">{formatCurrency(totalPayroll)}</bdi>}
              icon={<BarChart3 size={18} />}
              iconTone="primary"
            />
            <StatCard
              title={t('common.avgSalary')}
              value={
                <bdi dir="ltr" className="bidi-isolate font-mono text-emerald-600 dark:text-emerald-400">
                  {formatCurrency(employees.length > 0 ? employees.reduce((s, e) => s + e.salary, 0) / employees.length : 0)}
                </bdi>
              }
              icon={<TrendingUp size={18} />}
              iconTone="success"
            />
          </div>
          <div className="bg-card rounded-xl border border-border p-5">
            <h3 className="text-base font-semibold text-foreground mb-4">{t('hr.fields.department')} {t('common.distribution')}</h3>
            <div className="h-64" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={deptChartData} cx="50%" cy="50%" outerRadius={80} dataKey="value" label={({ name, value }) => `${name}: ${value}`} isAnimationActive={false}>
                    {deptChartData.map((_, index) => <Cell key={index} fill={COLORS[index % COLORS.length]} />)}
                  </Pie>
                  <Tooltip contentStyle={chartTooltipStyle} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {/* Maintenance Report */}
      {reportType === 'maintenance' && (
        <div className="bg-card rounded-xl border border-border p-4">
          <MaintenanceView dateFrom={dateFrom} dateTo={dateTo} />
        </div>
      )}
    </div>
  );
}
