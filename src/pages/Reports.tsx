import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, BarChart3, TrendingUp, Package, Users, Calendar, Wrench } from 'lucide-react';

import { useApp } from '@/context/AppContext';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from 'recharts';
import { MaintenanceView } from '@/components/maintenance/MaintenanceView';
import { exportTableReport } from '@/services/exportReports';
import { inDateRange, isPosted, formatChartAmount } from '@/services/reporting';
import type { PrintableReport } from '@/services/reportPrint';
import { generateIncomeStatement } from '@/services/financials';
import { printReport } from '@/services/reportPrint';

const COLORS = ['#00355f', '#059669', '#D97706', '#DC2626', '#6366F1', '#8B5CF6'];

export function Reports() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state } = useApp();
  const { salesInvoices, items, purchaseInvoices, employees, payrollRecords } = state.data;

  const [reportType, setReportType] = useState<'sales' | 'inventory' | 'financial' | 'hr' | 'maintenance'>('sales');
  const currentYear = new Date().getFullYear();
  const [dateFrom, setDateFrom] = useState(`${currentYear}-01-01`);
  const [dateTo, setDateTo] = useState(`${currentYear}-12-31`);

  const formatCurrency = (val: number) => `${val.toLocaleString()} ${state.data.company.currencySymbol}`;

  // Filter by date range
  const filteredSales = salesInvoices.filter(s => isPosted(s) && inDateRange(s.createdAt, dateFrom, dateTo));
  const filteredPurchases = purchaseInvoices.filter(p => isPosted(p) && inDateRange(p.createdAt, dateFrom, dateTo));
  const incomeStatement = useMemo(
    () => generateIncomeStatement(state.data, dateFrom, `${dateTo}T23:59:59.999Z`),
    [state.data, dateFrom, dateTo],
  );

  const unpostedCount = salesInvoices.filter(s => !isPosted(s) && s.lifecycleStatus !== 'reversed' && inDateRange(s.createdAt, dateFrom, dateTo)).length;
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
      const report = generateIncomeStatement(state.data, from, `${to}T23:59:59.999Z`);
      result.push({
        name: new Date(`${monthStart}T00:00:00Z`).toLocaleDateString(i18n.language, { month: 'short', ...(dateFrom.slice(0, 4) !== dateTo.slice(0, 4) ? { year: 'numeric' } : {}), timeZone: 'UTC' }),
        sales: report.totalSalesRevenue,
        purchases: state.data.purchaseInvoices.filter(p => isPosted(p) && inDateRange(p.createdAt, from, to)).reduce((sum, p) => sum + p.total, 0),
      });
    }
    return result;
  }, [dateFrom, dateTo, state.data, i18n.language]);

  // Top selling items
  const itemSalesMap: Record<string, { name: string; nameAr: string; quantity: number; revenue: number }> = {};
  filteredSales.forEach(inv => {
    inv.items.forEach(item => {
      if (!itemSalesMap[item.itemId]) {
        const fullItem = items.find(i => i.id === item.itemId);
        itemSalesMap[item.itemId] = { name: fullItem?.name || item.itemName, nameAr: fullItem?.nameAr || '', quantity: 0, revenue: 0 };
      }
      itemSalesMap[item.itemId].quantity += item.quantity;
      itemSalesMap[item.itemId].revenue += item.total;
    });
  });
  const topItems = Object.values(itemSalesMap).sort((a, b) => b.revenue - a.revenue).slice(0, 5);

  // Inventory summary
  const inventoryValue = items.reduce((sum, i) => sum + (i.averageCost ?? i.purchasePrice) * i.stockQuantity, 0);
  const inventoryRetailValue = items.reduce((sum, i) => sum + i.salePrice * i.stockQuantity, 0);
  const lowStockItems = items.filter(i => i.stockQuantity <= i.minStockLevel && i.stockQuantity > 0);
  const outOfStockItems = items.filter(i => i.stockQuantity === 0);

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

  const totalPayroll = payrollRecords
    .filter(payrollPeriodMatches)
    .reduce((sum, record) => sum + record.netSalary, 0);

  const selectedReport = (): PrintableReport => {
    const common = { subtitle: `${dateFrom} — ${dateTo}`, direction: isRTL ? 'rtl' as const : 'ltr' as const };
    const amount = `${t('common.amount')} (${state.data.company.currencySymbol})`;
    if (reportType === 'sales') return { ...common, title: t('reports.salesSummary'),
      columns: [t('sales.invoiceNumber'), t('common.customer'), t('common.date'), t('common.total'), t('common.paid'), t('common.remaining')],
      rows: filteredSales.map(inv => [inv.invoiceNumber, inv.customerName, inv.createdAt.slice(0, 10), inv.total, inv.paid, inv.remaining]) };
    if (reportType === 'inventory') return { ...common, title: t('reports.stockReport'),
      columns: [t('common.name'), t('common.quantity'), t('inventory.fields.purchasePrice'), t('inventory.fields.salePrice'), t('common.inventoryValue')],
      rows: items.map(item => [isRTL ? item.nameAr || item.name : item.name, item.stockQuantity, item.averageCost ?? item.purchasePrice, item.salePrice, Math.round((item.averageCost ?? item.purchasePrice) * item.stockQuantity * 100) / 100]) };
    if (reportType === 'financial') return { ...common, title: t('reports.incomeStatement'), columns: [t('common.description'), amount], rows: [
      [t('common.revenue'), incomeStatement.totalSalesRevenue], [t('common.costOfGoods'), incomeStatement.costOfGoodsSold],
      [t('common.grossProfit'), incomeStatement.grossProfit], [t('common.operatingExpenses'), incomeStatement.totalOperatingExpenses],
      [isRTL ? 'الإهلاك' : 'Depreciation', incomeStatement.assetDepreciationExpense], [t('common.netIncome'), incomeStatement.netProfit],
    ] };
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
            <Download size={14} /> PDF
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
              <p className="text-xs text-muted-foreground uppercase">{t('reports.salesSummary')}</p>
              <p className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 font-mono mt-1">{formatCurrency(incomeStatement.totalSalesRevenue)}</p>
              <p className="text-xs text-muted-foreground mt-1">{filteredSales.length} {t('sales.invoices')}</p>
            </div>
            <div className="bg-card rounded-xl border border-border p-5">
              <p className="text-xs text-muted-foreground uppercase">{t('purchases.orders')}</p>
              <p className="text-2xl font-bold text-primary font-mono mt-1">{formatCurrency(filteredPurchases.reduce((s, i) => s + i.total, 0))}</p>
              <p className="text-xs text-muted-foreground mt-1">{filteredPurchases.length} {t('purchases.orders')}</p>
            </div>
            <div className="bg-card rounded-xl border border-border p-5">
              <p className="text-xs text-muted-foreground uppercase">{t('common.profit')}</p>
              <p className="text-2xl font-bold text-amber-600 dark:text-amber-400 font-mono mt-1">{formatCurrency(incomeStatement.grossProfit)}</p>
              <p className="text-xs text-muted-foreground mt-1">{t('common.margin')}</p>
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
              <p className="text-2xl font-bold text-amber-600 dark:text-amber-400 font-mono mt-1">{formatCurrency(inventoryRetailValue - inventoryValue)}</p>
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
        </div>
      )}

      {/* Financial Report */}
      {reportType === 'financial' && (
        <div className="space-y-4">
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
                <span className="text-muted-foreground">{t('common.operatingExpenses')}</span>
                <span className="font-mono text-red-600 dark:text-red-400">-{formatCurrency(incomeStatement.totalOperatingExpenses)}</span>
              </div>
              <div className="flex justify-between text-sm"><span>{isRTL ? 'الإهلاك' : 'Depreciation'}</span><span className="font-mono">-{formatCurrency(incomeStatement.assetDepreciationExpense)}</span></div>
              <div className={`flex justify-between text-base font-bold border-t border-foreground/20 pt-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <span className="text-foreground">{t('common.netIncome')}</span>
                <span className="font-mono text-emerald-600 dark:text-emerald-400">{formatCurrency(
                  incomeStatement.netProfit
                )}</span>
              </div>
            </div>
          </div>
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
