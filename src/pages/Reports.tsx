import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, BarChart3, TrendingUp, Package, Users, Calendar, Wrench } from 'lucide-react';

import { useApp } from '@/context/AppContext';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from 'recharts';
import { MaintenanceView } from '@/components/maintenance/MaintenanceView';
import { exportTableReport } from '@/services/exportReports';
import { inDateRange, isPosted, formatChartAmount } from '@/services/reporting';
import type { PrintableReport } from '@/services/reportPrint';
import { generateIncomeStatement, generateTrialBalance, generateBalanceSheet, generateVatSummary } from '@/services/financials';
import { printReport } from '@/services/reportPrint';
import { round2 } from '@/lib/money';

const COLORS = ['#00355f', '#059669', '#D97706', '#DC2626', '#6366F1', '#8B5CF6'];

export function Reports() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state } = useApp();
  const { salesInvoices, items, purchaseInvoices, employees, payrollRecords, returns = [], exchanges = [], transactions, activeBranchId, journalEntries = [] } = state.data;

  const [reportType, setReportType] = useState<'sales' | 'inventory' | 'financial' | 'hr' | 'maintenance'>('sales');
  const [financialSubTab, setFinancialSubTab] = useState<'pnl' | 'trial_balance' | 'balance_sheet' | 'journal' | 'vat'>('pnl');
  const [journalSearch, setJournalSearch] = useState('');
  const [expiryWindowDays, setExpiryWindowDays] = useState<30 | 60 | 90>(60);
  const [nowMs] = useState(() => Date.now());
  const currentYear = new Date().getFullYear();
  const [dateFrom, setDateFrom] = useState(`${currentYear}-01-01`);
  const [dateTo, setDateTo] = useState(`${currentYear}-12-31`);

  const formatCurrency = (val: number) => `${round2(val || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;

  const branchScopedState = useMemo(() => {
    if (!activeBranchId) return state.data;
    const inB = <T extends { branchId?: string }>(row: T) => !row.branchId || row.branchId === activeBranchId;
    return {
      ...state.data,
      salesInvoices: salesInvoices.filter(inB),
      purchaseInvoices: purchaseInvoices.filter(inB),
      returns: returns.filter(inB),
      exchanges: exchanges.filter(inB),
      creditDebitNotes: (state.data.creditDebitNotes || []).filter(inB),
      transactions: transactions.filter(inB),
    };
  }, [state.data, activeBranchId, salesInvoices, purchaseInvoices, returns, exchanges, transactions]);

  const branchSales = branchScopedState.salesInvoices;
  const branchPurchases = branchScopedState.purchaseInvoices;
  const branchReturns = branchScopedState.returns;
  const branchExchanges = branchScopedState.exchanges;

  // Filter by date range using posting date where available
  const filteredSales = branchSales.filter(s => isPosted(s) && inDateRange(s.postedAt || s.createdAt, dateFrom, dateTo));
  const filteredPurchases = branchPurchases.filter(p => isPosted(p) && inDateRange(p.postedAt || p.createdAt, dateFrom, dateTo));
  const incomeStatement = useMemo(
    () => generateIncomeStatement(branchScopedState, dateFrom, `${dateTo}T23:59:59.999Z`),
    [branchScopedState, dateFrom, dateTo],
  );
  const trialBalance = useMemo(
    () => generateTrialBalance(branchScopedState, dateFrom, dateTo),
    [branchScopedState, dateFrom, dateTo],
  );
  const balanceSheet = useMemo(
    () => generateBalanceSheet(branchScopedState, dateTo),
    [branchScopedState, dateTo],
  );
  const vatSummary = useMemo(
    () => generateVatSummary(branchScopedState, dateFrom, dateTo),
    [branchScopedState, dateFrom, dateTo],
  );
  const filteredJournals = useMemo(() => {
    const q = journalSearch.trim().toLowerCase();
    return journalEntries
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
        name: new Date(`${monthStart}T00:00:00Z`).toLocaleDateString(i18n.language, { month: 'short', ...(dateFrom.slice(0, 4) !== dateTo.slice(0, 4) ? { year: 'numeric' } : {}), timeZone: 'UTC' }),
        sales: report.totalSalesRevenue,
        purchases: round2(branchPurchases.filter(p => isPosted(p) && inDateRange(p.postedAt || p.createdAt, from, to)).reduce((sum, p) => sum + p.total, 0)),
      });
    }
    return result;
  }, [dateFrom, dateTo, branchScopedState, branchPurchases, i18n.language]);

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
    .filter(r => inDateRange(r.createdAt, dateFrom, dateTo))
    .forEach(r => r.items.forEach(item => addTopLine(item.itemId, item.itemName, -item.quantity, -item.total)));
  branchExchanges
    .filter(ex => inDateRange(ex.createdAt, dateFrom, dateTo))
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
    const common = { subtitle: `${dateFrom} — ${dateTo}`, direction: isRTL ? 'rtl' as const : 'ltr' as const };
    const amount = `${t('common.amount')} (${state.data.company.currencySymbol})`;
    if (reportType === 'sales') {
      const salesRows = filteredSales.map(inv => {
        const vat = round2(inv.taxAmount || 0);
        const net = round2(inv.total - vat);
        return [inv.invoiceNumber, inv.customerName, (inv.postedAt || inv.createdAt).slice(0, 10), net, vat, inv.total, inv.paid, inv.remaining];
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
    if (reportType === 'inventory') return { ...common, title: t('reports.stockReport'),
      columns: showExpiryReport
        ? [t('common.name'), t('common.quantity'), isRTL ? 'التشغيلة' : 'Batch #', isRTL ? 'تاريخ الانتهاء' : 'Expiry Date', t('inventory.fields.purchasePrice'), t('inventory.fields.salePrice'), t('common.inventoryValue')]
        : [t('common.name'), t('common.quantity'), t('inventory.fields.purchasePrice'), t('inventory.fields.salePrice'), t('common.inventoryValue')],
      rows: items.map(item => showExpiryReport
        ? [isRTL ? item.nameAr || item.name : item.name, item.stockQuantity, item.batchNumber || '—', item.expiryDate || '—', item.averageCost ?? item.purchasePrice, item.salePrice, round2((item.averageCost ?? item.purchasePrice) * item.stockQuantity)]
        : [isRTL ? item.nameAr || item.name : item.name, item.stockQuantity, item.averageCost ?? item.purchasePrice, item.salePrice, round2((item.averageCost ?? item.purchasePrice) * item.stockQuantity)]) };
    if (reportType === 'financial') {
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
            [isRTL ? 'صافي ربح الفترة' : 'Net Income', balanceSheet.netIncome],
            [isRTL ? 'إجمالي الالتزامات وحقوق الملكية' : 'Total Liabilities & Equity', balanceSheet.totalLiabilitiesAndEquity],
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
        [t('common.costOfGoods'), incomeStatement.costOfGoodsSold],
        [t('common.grossProfit'), incomeStatement.grossProfit],
        [isRTL ? 'إيرادات تشغيلية أخرى' : 'Other Operating Income', incomeStatement.otherOperatingIncome || 0],
        [t('common.operatingExpenses'), incomeStatement.totalOperatingExpenses],
        [isRTL ? 'الإهلاك' : 'Depreciation', incomeStatement.assetDepreciationExpense],
        [t('common.netIncome'), incomeStatement.netProfit],
      ] };
    }
    if (reportType === 'hr') return { ...common, title: t('reports.payrollReport'),
      columns: [t('common.name'), isRTL ? 'الشهر' : 'Month', isRTL ? 'السنة' : 'Year', amount, t('common.status')],
      rows: payrollRecords.filter(payrollPeriodMatches).map(p => [p.employeeName, p.month, p.year, p.netSalary, p.status]) };
    return { ...common, title: t('reports.maintenance'),
      columns: [isRTL ? 'رقم الإيصال' : 'Receipt', t('common.customer'), isRTL ? 'الجهاز' : 'Device', t('common.date'), t('common.status'), isRTL ? 'التكلفة المتوقعة' : 'Expected cost', t('common.paid')],
      rows: (state.data.maintenanceReceipts || []).filter(r => inDateRange(r.createdAt, dateFrom, dateTo)).map(r => [r.receiptNumber, r.customerName, r.deviceName, r.receivedDate, r.status, r.expectedCost, r.depositPaid]) };
  };
  const exportExcel = () => exportTableReport(selectedReport(), `${reportType}_${dateFrom}_${dateTo}.xlsx`);
  const exportPdf = () => printReport(selectedReport());

  const reportCards = [
    { id: 'sales', label: t('reports.sales'), icon: <TrendingUp size={18} />, color: 'bg-primary/10 text-primary' },
    { id: 'inventory', label: t('reports.inventory'), icon: <Package size={18} />, color: 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400' },
    { id: 'financial', label: t('reports.financial'), icon: <BarChart3 size={18} />, color: 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-500 dark:text-indigo-400' },
    { id: 'hr', label: t('reports.hr'), icon: <Users size={18} />, color: 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400' },
    { id: 'maintenance', label: t('reports.maintenance'), icon: <Wrench size={18} />, color: 'bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400' },
  ];

  return (
    <div className="space-y-4">
      {/* Report Type Selector */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-3">
        {reportCards.map(card => (
          <button
            key={card.id}
            onClick={() => setReportType(card.id as typeof reportType)}
            className={`p-4 rounded-xl border transition-all ${reportType === card.id ? 'border-primary bg-primary/10 shadow-sm' : 'border-border bg-card hover:shadow-sm'}`}
          >
            <div className={`w-10 h-10 rounded-lg ${card.color} flex items-center justify-center mb-2`}>
              {card.icon}
            </div>
            <p className="text-sm font-medium text-foreground">{card.label}</p>
          </button>
        ))}
      </div>

      {/* Date Range Filter */}
      <div className="bg-card rounded-xl border border-border p-4 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <Calendar size={16} className="text-muted-foreground" />
          <span className="text-sm text-muted-foreground">{t('reports.fromDate')}</span>
          <input type="date" aria-label={t('reports.fromDate')} value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="px-3 py-1.5 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" />
        </div>
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">{t('reports.toDate')}</span>
          <input type="date" aria-label={t('reports.toDate')} value={dateTo} onChange={e => setDateTo(e.target.value)} className="px-3 py-1.5 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" />
        </div>
        <div className={`flex gap-2 ${isRTL ? 'mr-auto flex-row-reverse' : 'ml-auto'}`}>
          <button onClick={exportExcel} disabled={!validRange} className="flex items-center gap-1.5 px-3 py-2 border border-border rounded-lg text-sm text-muted-foreground hover:bg-muted/50">
            <Download size={14} /> Excel
          </button>
          <button onClick={exportPdf} disabled={!validRange} className="flex items-center gap-1.5 px-3 py-2 bg-primary text-primary-foreground rounded-lg text-sm hover:bg-primary/90">
            <Download size={14} /> {isRTL ? 'طباعة / PDF' : 'Print / PDF'}
          </button>
        </div>
      </div>

      {!validRange && <p role="alert" className="text-destructive text-sm">{isRTL ? 'حدد تاريخ بداية ونهاية صحيحين.' : 'Select a valid start and end date.'}</p>}
      {unpostedCount > 0 && reportType === 'sales' && <p className="rounded-lg bg-amber-50 text-amber-900 p-3 text-sm">{isRTL ? `يوجد ${unpostedCount} فاتورة غير مُرحّلة مستبعدة من التقرير. اعتمدها ورحّلها من المبيعات لتظهر هنا.` : `${unpostedCount} unposted invoice(s) excluded. Approve and post them in Sales to include them here.`}</p>}
      {/* Sales Report */}
      {reportType === 'sales' && (
        <div className="space-y-4">
          {/* Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-card rounded-xl border border-border p-5">
              <p className="text-xs text-muted-foreground uppercase">{t('reports.salesSummary')} {isRTL ? '(صافي بدون ضريبة)' : '(Net, excl. VAT)'}</p>
              <p className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 font-mono mt-1">{formatCurrency(incomeStatement.totalSalesRevenue)}</p>
              <p className="text-xs text-muted-foreground mt-1">{filteredSales.length} {t('sales.invoices')}</p>
            </div>
            <div className="bg-card rounded-xl border border-border p-5">
              <p className="text-xs text-muted-foreground uppercase">{t('purchases.orders')}</p>
              <p className="text-2xl font-bold text-primary font-mono mt-1">{formatCurrency(round2(filteredPurchases.reduce((s, i) => s + i.total, 0)))}</p>
              <p className="text-xs text-muted-foreground mt-1">{filteredPurchases.length} {t('purchases.orders')}</p>
            </div>
            <div className="bg-card rounded-xl border border-border p-5">
              <p className="text-xs text-muted-foreground uppercase">{t('common.profit')}</p>
              <p className="text-2xl font-bold text-amber-600 dark:text-amber-400 font-mono mt-1">{formatCurrency(incomeStatement.grossProfit)}</p>
              <p className="text-xs text-muted-foreground mt-1 font-mono">
                {incomeStatement.totalSalesRevenue > 0
                  ? `${((incomeStatement.grossProfit / incomeStatement.totalSalesRevenue) * 100).toFixed(1)}% `
                  : '0.0% '}
                {t('common.margin')}
              </p>
            </div>
          </div>

          {/* Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-card rounded-xl border border-border p-5">
              <h3 className="text-base font-semibold text-foreground mb-4">{t('reports.salesSummary')}</h3>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={salesByMonth}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748B' }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748B' }} axisLine={false} tickLine={false} tickFormatter={formatChartAmount} />
                    <Tooltip formatter={(value: number) => formatCurrency(value)} />
                    <Bar dataKey="sales" fill="#00355f" radius={[4, 4, 0, 0]} name={t('common.sales')} />
                    <Bar dataKey="purchases" fill="#DC2626" radius={[4, 4, 0, 0]} name={t('common.purchases')} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div className="bg-card rounded-xl border border-border p-5">
              <h3 className="text-base font-semibold text-foreground mb-4">{t('reports.bestSellers')}</h3>
              <div className="space-y-3">
                {topItems.map((item, idx) => {
                  const maxRevenue = topItems[0]?.revenue || 1;
                  return (
                    <div key={idx} className="space-y-1">
                      <div className={`flex justify-between text-sm ${isRTL ? 'flex-row-reverse' : ''}`}>
                        <span className="text-foreground font-medium truncate">{isRTL ? item.nameAr || item.name : item.name}</span>
                        <span className="font-mono text-muted-foreground">{formatCurrency(item.revenue)}</span>
                      </div>
                      <div className="w-full h-2 bg-muted rounded-full">
                        <div className="h-full rounded-full transition-all" style={{ width: `${(item.revenue / maxRevenue) * 100}%`, backgroundColor: COLORS[idx % COLORS.length] }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Inventory Report */}
      {reportType === 'inventory' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            {isRTL ? 'لقطة المخزون الحالية: تعكس هذه الأرقام الكميات والتقييم الفعلي للمخزون الآن وليس وفق نطاق التاريخ.' : 'Current live stock snapshot: reflects on-hand quantities and valuation as of now rather than historical date filtering.'}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div className="bg-card rounded-xl border border-border p-5">
              <p className="text-xs text-muted-foreground uppercase">{t('common.total')} {t('common.items')}</p>
              <p className="text-2xl font-bold text-foreground font-mono mt-1">{items.length}</p>
            </div>
            <div className="bg-card rounded-xl border border-border p-5">
              <p className="text-xs text-muted-foreground uppercase">{t('common.inventoryValue')}</p>
              <p className="text-2xl font-bold text-primary font-mono mt-1">{formatCurrency(inventoryValue)}</p>
            </div>
            <div className="bg-card rounded-xl border border-border p-5">
              <p className="text-xs text-muted-foreground uppercase">{t('common.retailValue')}</p>
              <p className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 font-mono mt-1">{formatCurrency(inventoryRetailValue)}</p>
            </div>
            <div className="bg-card rounded-xl border border-border p-5">
              <p className="text-xs text-muted-foreground uppercase">{t('common.potentialProfit')}</p>
              <p className="text-2xl font-bold text-amber-600 dark:text-amber-400 font-mono mt-1">{formatCurrency(round2(inventoryRetailValue - inventoryValue))}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-card rounded-xl border border-border p-5">
              <h3 className="text-base font-semibold text-foreground mb-4">{t('common.lowStock')}</h3>
              {lowStockItems.length === 0 ? <p className="text-sm text-muted-foreground text-center py-4">{t('common.allStockOk')}</p> : (
                <div className="space-y-2">
                  {lowStockItems.map(item => (
                    <div key={item.id} className={`flex justify-between items-center p-2 bg-amber-50 dark:bg-amber-950/50 rounded-lg text-sm ${isRTL ? 'flex-row-reverse' : ''}`}>
                      <span className="text-amber-800 dark:text-amber-200 font-medium">{isRTL ? item.nameAr || item.name : item.name}</span>
                      <span className="font-mono text-amber-600 dark:text-amber-400">{item.stockQuantity} / {item.minStockLevel}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="bg-card rounded-xl border border-border p-5">
              <h3 className="text-base font-semibold text-foreground mb-4">{t('common.outOfStock')}</h3>
              {outOfStockItems.length === 0 ? <p className="text-sm text-muted-foreground text-center py-4">{t('common.noOutOfStock')}</p> : (
                <div className="space-y-2">
                  {outOfStockItems.map(item => (
                    <div key={item.id} className={`flex justify-between items-center p-2 bg-red-50 dark:bg-red-950/50 rounded-lg text-sm ${isRTL ? 'flex-row-reverse' : ''}`}>
                      <span className="text-red-800 dark:text-red-200 font-medium">{isRTL ? item.nameAr || item.name : item.name}</span>
                      <span className="font-mono text-red-600 dark:text-red-400">0</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {showExpiryReport && (
            <div className="bg-card rounded-xl border border-border p-5 space-y-3">
              <div className={`flex flex-wrap items-center justify-between gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <h3 className="text-base font-semibold text-foreground">
                  {isRTL ? 'تقرير الأصناف المنتهية والقريبة من الانتهاء' : 'Expiring & Expired Stock Report'}
                </h3>
                <select
                  value={expiryWindowDays}
                  onChange={e => setExpiryWindowDays(Number(e.target.value) as 30 | 60 | 90)}
                  className="px-2.5 py-1.5 border border-border rounded-lg text-xs bg-background"
                >
                  <option value={30}>{isRTL ? 'خلال 30 يومًا' : 'Within 30 days'}</option>
                  <option value={60}>{isRTL ? 'خلال 60 يومًا' : 'Within 60 days'}</option>
                  <option value={90}>{isRTL ? 'خلال 90 يومًا' : 'Within 90 days'}</option>
                </select>
              </div>
              {expiringStockItems.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-4">
                  {isRTL ? 'لا توجد أصناف قريبة من انتهاء الصلاحية ضمن هذه المدة.' : 'No items expiring within the selected window.'}
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/50 text-xs text-muted-foreground">
                      <tr>
                        <th className={`px-3 py-2 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.name')}</th>
                        <th className={`px-3 py-2 ${isRTL ? 'text-right' : 'text-left'}`}>{isRTL ? 'التشغيلة' : 'Batch #'}</th>
                        <th className={`px-3 py-2 ${isRTL ? 'text-right' : 'text-left'}`}>{isRTL ? 'تاريخ الانتهاء' : 'Expiry Date'}</th>
                        <th className="px-3 py-2 text-center">{t('common.quantity')}</th>
                        <th className="px-3 py-2 text-center">{t('common.status')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {expiringStockItems.map(({ item, daysLeft }) => (
                        <tr key={item.id}>
                          <td className="px-3 py-2 font-medium">{isRTL ? item.nameAr || item.name : item.name}</td>
                          <td className="px-3 py-2 font-mono text-xs text-muted-foreground">{item.batchNumber || '—'}</td>
                          <td className="px-3 py-2 font-mono text-xs">{item.expiryDate}</td>
                          <td className="px-3 py-2 text-center font-mono">{item.stockQuantity}</td>
                          <td className="px-3 py-2 text-center">
                            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${daysLeft < 0 ? 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300' : 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'}`}>
                              {daysLeft < 0 ? (isRTL ? 'منتهي' : 'Expired') : (isRTL ? `${daysLeft} يوم` : `${daysLeft}d left`)}
                            </span>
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
          <div className={`bg-card rounded-xl border border-border p-1 inline-flex flex-wrap gap-1 ${isRTL ? 'flex-row-reverse' : ''}`}>
            {([
              { id: 'pnl', label: t('reports.incomeStatement') },
              { id: 'trial_balance', label: isRTL ? 'ميزان المراجعة' : 'Trial Balance' },
              { id: 'balance_sheet', label: isRTL ? 'المركز المالي' : 'Balance Sheet' },
              { id: 'journal', label: isRTL ? 'دفتر اليومية' : 'Journal Ledger' },
              { id: 'vat', label: isRTL ? 'تقرير الضريبة (VAT)' : 'VAT Summary' },
            ] as const).map(sub => (
              <button
                key={sub.id}
                onClick={() => setFinancialSubTab(sub.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${financialSubTab === sub.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}`}
              >
                {sub.label}
              </button>
            ))}
          </div>

          {financialSubTab === 'pnl' && (
            <div className="bg-card rounded-xl border border-border p-5">
              <h3 className="text-base font-semibold text-foreground mb-4">{t('reports.incomeStatement')}</h3>
              <div className="space-y-2 max-w-md">
                <div className={`flex justify-between text-sm ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">{t('common.revenue')}</span>
                  <span className="font-mono font-medium">{formatCurrency(incomeStatement.totalSalesRevenue)}</span>
                </div>
                <div className={`flex justify-between text-sm ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">{t('common.costOfGoods')}</span>
                  <span className="font-mono text-red-600 dark:text-red-400">-{formatCurrency(incomeStatement.costOfGoodsSold)}</span>
                </div>
                <div className={`flex justify-between text-sm border-t border-border pt-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="font-medium text-foreground">{t('common.grossProfit')}</span>
                  <span className="font-mono font-medium text-emerald-600 dark:text-emerald-400">{formatCurrency(incomeStatement.grossProfit)}</span>
                </div>
                <div className={`flex justify-between text-sm ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">{isRTL ? 'إيرادات تشغيلية أخرى (وصيانة)' : 'Other Operating Income'}</span>
                  <span className="font-mono text-emerald-600 dark:text-emerald-400">+{formatCurrency(incomeStatement.otherOperatingIncome || 0)}</span>
                </div>
                <div className={`flex justify-between text-sm ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">{t('common.operatingExpenses')}</span>
                  <span className="font-mono text-red-600 dark:text-red-400">-{formatCurrency(incomeStatement.totalOperatingExpenses)}</span>
                </div>
                <div className={`flex justify-between text-sm ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">{isRTL ? 'الإهلاك' : 'Depreciation'}</span>
                  <span className="font-mono">-{formatCurrency(incomeStatement.assetDepreciationExpense)}</span>
                </div>
                <div className={`flex justify-between text-base font-bold border-t border-foreground/20 pt-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-foreground">{t('common.netIncome')}</span>
                  <span className="font-mono text-emerald-600 dark:text-emerald-400">{formatCurrency(incomeStatement.netProfit)}</span>
                </div>
              </div>
            </div>
          )}

          {financialSubTab === 'trial_balance' && (
            <div className="bg-card rounded-xl border border-border overflow-hidden">
              <div className="p-4 border-b border-border flex items-center justify-between">
                <h3 className="text-base font-semibold text-foreground">{isRTL ? 'ميزان المراجعة (خلال الفترة)' : 'Trial Balance'}</h3>
                <span className="text-xs font-mono text-muted-foreground">
                  {isRTL ? 'مدين' : 'Dr'}: {formatCurrency(round2(trialBalance.reduce((s, r) => s + r.debit, 0)))} | {isRTL ? 'دائن' : 'Cr'}: {formatCurrency(round2(trialBalance.reduce((s, r) => s + r.credit, 0)))}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50">
                    <tr>
                      <th className={`px-4 py-2 text-xs ${isRTL ? 'text-right' : 'text-left'}`}>{isRTL ? 'اسم الحساب' : 'Account'}</th>
                      <th className={`px-4 py-2 text-xs ${isRTL ? 'text-right' : 'text-left'}`}>{isRTL ? 'النوع' : 'Type'}</th>
                      <th className="px-4 py-2 text-xs text-center">{isRTL ? 'مدين' : 'Debit'}</th>
                      <th className="px-4 py-2 text-xs text-center">{isRTL ? 'دائن' : 'Credit'}</th>
                      <th className="px-4 py-2 text-xs text-center">{isRTL ? 'الرصيد الصافي' : 'Net'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {trialBalance.map((row, idx) => (
                      <tr key={idx} className="hover:bg-muted/30">
                        <td className="px-4 py-2 font-medium">{isRTL ? row.accountNameAr : row.accountName}</td>
                        <td className="px-4 py-2 text-xs text-muted-foreground">{row.accountType}</td>
                        <td className="px-4 py-2 text-center font-mono">{formatCurrency(row.debit)}</td>
                        <td className="px-4 py-2 text-center font-mono">{formatCurrency(row.credit)}</td>
                        <td className="px-4 py-2 text-center font-mono font-semibold">{formatCurrency(row.netBalance)}</td>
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
                <span className={`text-xs px-2.5 py-1 rounded-full font-bold ${Math.abs(round2(balanceSheet.totalAssets - balanceSheet.totalLiabilitiesAndEquity)) === 0 ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                  {Math.abs(round2(balanceSheet.totalAssets - balanceSheet.totalLiabilitiesAndEquity)) === 0 ? (isRTL ? 'متوازنة ✓' : 'Balanced ✓') : (isRTL ? 'فارق غير متوازن' : 'Imbalance')}
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm">
                <div className="space-y-2 border border-border rounded-lg p-4">
                  <h4 className="font-semibold text-foreground border-b pb-2">{isRTL ? 'الأصول' : 'Assets'}</h4>
                  {balanceSheet.assets.map((a, i) => (
                    <div key={i} className="flex justify-between"><span className="text-muted-foreground">{isRTL ? a.accountNameAr : a.accountName}</span><span className="font-mono">{formatCurrency(a.netBalance)}</span></div>
                  ))}
                  <div className="flex justify-between font-bold border-t pt-2"><span>{isRTL ? 'إجمالي الأصول' : 'Total Assets'}</span><span className="font-mono text-primary">{formatCurrency(balanceSheet.totalAssets)}</span></div>
                </div>
                <div className="space-y-2 border border-border rounded-lg p-4">
                  <h4 className="font-semibold text-foreground border-b pb-2">{isRTL ? 'الالتزامات وحقوق الملكية' : 'Liabilities & Equity'}</h4>
                  {balanceSheet.liabilities.map((l, i) => (
                    <div key={`l-${i}`} className="flex justify-between"><span className="text-muted-foreground">{isRTL ? l.accountNameAr : l.accountName}</span><span className="font-mono">{formatCurrency(-l.netBalance)}</span></div>
                  ))}
                  {balanceSheet.equity.map((eq, i) => (
                    <div key={`e-${i}`} className="flex justify-between"><span className="text-muted-foreground">{isRTL ? eq.accountNameAr : eq.accountName}</span><span className="font-mono">{formatCurrency(-eq.netBalance)}</span></div>
                  ))}
                  <div className="flex justify-between"><span className="text-muted-foreground">{isRTL ? 'صافي ربح/خسارة الفترة' : 'Net Income'}</span><span className="font-mono">{formatCurrency(balanceSheet.netIncome)}</span></div>
                  <div className="flex justify-between font-bold border-t pt-2"><span>{isRTL ? 'الإجمالي' : 'Total L & E'}</span><span className="font-mono text-primary">{formatCurrency(balanceSheet.totalLiabilitiesAndEquity)}</span></div>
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
                  className="px-3 py-1.5 border border-border rounded-lg text-xs bg-background w-64"
                />
              </div>
              {filteredJournals.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-6">{isRTL ? 'لا توجد قيود يومية في الفترة المحددة' : 'No journal entries in period'}</p>
              ) : (
                <div className="space-y-3 max-h-[480px] overflow-y-auto">
                  {filteredJournals.map(j => (
                    <div key={j.id} className="border border-border rounded-lg p-3 text-xs space-y-2">
                      <div className="flex items-center justify-between flex-wrap gap-2 border-b pb-1.5">
                        <span className="font-mono font-bold text-primary">{j.entryNumber} — {j.date}</span>
                        <span className="text-foreground font-medium">{j.description}</span>
                        <span className="font-mono text-muted-foreground">{isRTL ? 'الإجمالي' : 'Total'}: {formatCurrency(j.totalDebit)}</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                        {j.lines.map((line, idx) => (
                          <div key={idx} className="flex justify-between px-2 py-0.5 bg-muted/30 rounded">
                            <span>{isRTL ? (line.accountNameAr || line.accountName) : line.accountName}</span>
                            <span className="font-mono">{line.debit > 0 ? `${isRTL ? 'مدين' : 'Dr'} ${formatCurrency(line.debit)}` : `${isRTL ? 'دائن' : 'Cr'} ${formatCurrency(line.credit)}`}</span>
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
                <div className="flex justify-between"><span className="text-muted-foreground">{isRTL ? 'ضريبة المخرجات (المبيعات)' : 'Output VAT (Sales)'}</span><span className="font-mono">{formatCurrency(vatSummary.outputVatSales)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">{isRTL ? 'ضريبة مردودات وعكس المبيعات' : 'Output VAT Reversals & Returns'}</span><span className="font-mono text-red-600">-{formatCurrency(vatSummary.outputVatReturnsAndReversals)}</span></div>
                <div className="flex justify-between font-medium border-t pt-1"><span>{isRTL ? 'صافي ضريبة المخرجات' : 'Net Output VAT'}</span><span className="font-mono">{formatCurrency(vatSummary.netOutputVat)}</span></div>
                <div className="flex justify-between pt-2"><span className="text-muted-foreground">{isRTL ? 'ضريبة المدخلات (المشتريات)' : 'Input VAT (Purchases)'}</span><span className="font-mono">{formatCurrency(vatSummary.inputVatPurchases)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">{isRTL ? 'عكس ضريبة المشتريات' : 'Input VAT Reversals'}</span><span className="font-mono text-red-600">-{formatCurrency(vatSummary.inputVatReversals)}</span></div>
                <div className="flex justify-between font-medium border-t pt-1"><span>{isRTL ? 'صافي ضريبة المدخلات' : 'Net Input VAT'}</span><span className="font-mono">{formatCurrency(vatSummary.netInputVat)}</span></div>
                <div className="flex justify-between text-base font-bold border-t border-foreground/20 pt-2">
                  <span>{isRTL ? 'صافي ضريبة القيمة المضافة المستحقة' : 'Net VAT Payable'}</span>
                  <span className={`font-mono ${vatSummary.netVatPayable >= 0 ? 'text-primary' : 'text-emerald-600'}`}>{formatCurrency(vatSummary.netVatPayable)}</span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* HR Report */}
      {reportType === 'hr' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-card rounded-xl border border-border p-5">
              <p className="text-xs text-muted-foreground uppercase">{t('hr.employees')}</p>
              <p className="text-2xl font-bold text-foreground font-mono mt-1">{employees.length}</p>
            </div>
            <div className="bg-card rounded-xl border border-border p-5">
              <p className="text-xs text-muted-foreground uppercase">{t('reports.payrollReport')}</p>
              <p className="text-2xl font-bold text-primary font-mono mt-1">{formatCurrency(totalPayroll)}</p>
            </div>
            <div className="bg-card rounded-xl border border-border p-5">
              <p className="text-xs text-muted-foreground uppercase">{t('common.avgSalary')}</p>
              <p className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 font-mono mt-1">{formatCurrency(employees.length > 0 ? employees.reduce((s, e) => s + e.salary, 0) / employees.length : 0)}</p>
            </div>
          </div>
          <div className="bg-card rounded-xl border border-border p-5">
            <h3 className="text-base font-semibold text-foreground mb-4">{t('hr.fields.department')} {t('common.distribution')}</h3>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={deptChartData} cx="50%" cy="50%" outerRadius={80} dataKey="value" label={({ name, value }) => `${name}: ${value}`}>
                    {deptChartData.map((_, index) => <Cell key={index} fill={COLORS[index % COLORS.length]} />)}
                  </Pie>
                  <Tooltip />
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
