import { displayLocale } from '@/lib/displayLocale';
import { businessDay } from '@/services/reporting';
import { useState, useMemo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Package,
  Users,
  ShoppingCart,
  AlertTriangle,
  ArrowUpRight,
  ArrowDownRight,
  FileText,
  BarChart3,
} from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { PageAIInput } from '@/components/ai/PageAIInput';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { CodeToken } from '@/components/ui/CodeToken';
import { Button } from '@/components/ui/button';
import { formatChartAmount, toLocalDateKey } from '@/services/reporting';
import { dailyNetSales, productBreakdown, salesSeries } from '@/services/dashboard';
import { round2 } from '@/lib/money';
import * as authService from '@/services/auth';
import type { User } from '@/types';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from 'recharts';

const COLORS = ['hsl(var(--primary))', 'hsl(var(--secondary))', '#0A4DA6', '#D97706', '#6366F1', '#BA1A1A'];

export function Dashboard() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, setModule } = useApp();
  const { can, isOwner, user } = useAuth();
  const { items, salesInvoices, returns = [], exchanges = [], employees, notifications, activeBranchId } = state.data;

  const canViewSales = isOwner || can('sales', 'view');
  const canViewReports = isOwner || can('reports', 'view');
  const canViewInventory = isOwner || can('inventory', 'view');
  const canViewHr = isOwner || can('hr', 'view');
  const canViewCompanyWideSales = isOwner || canViewReports || can('treasury', 'view') || can('settings', 'view');
  const isOperatorScoped = !canViewCompanyWideSales && canViewSales;
  const canViewFinancialRevenue = canViewSales || canViewReports;

  const [teamAccounts, setTeamAccounts] = useState<User[]>([]);
  useEffect(() => {
    if (!canViewHr) return;
    let active = true;
    void authService.listAccounts().then(accs => { if (active) setTeamAccounts(accs); }).catch(() => { /* ignore */ });
    return () => { active = false; };
  }, [canViewHr]);

  const userId = user?.id;
  const userName = user?.name;

  const branchScopedState = useMemo(() => {
    const inB = <T extends { branchId?: string }>(row: T) => !activeBranchId || row.branchId === activeBranchId;
    const inOperatorScope = <T extends { createdById?: string; createdBy?: string }>(row: T) => {
      if (!isOperatorScoped) return true;
      if (row.createdById && userId) return row.createdById === userId;
      if (!row.createdById && userName) return row.createdBy === userName;
      return false;
    };
    return {
      ...state.data,
      salesInvoices: salesInvoices.filter(row => inB(row) && inOperatorScope(row)),
      returns: returns.filter(row => inB(row) && inOperatorScope(row)),
      exchanges: exchanges.filter(row => inB(row) && inOperatorScope(row)),
    };
  }, [state.data, activeBranchId, salesInvoices, returns, exchanges, isOperatorScoped, userId, userName]);

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const refresh = () => setNowMs(Date.now());
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, []);
  const todayKey = businessDay(state.data, new Date(nowMs).toISOString());
  const dailySales = useMemo(() => canViewFinancialRevenue ? dailyNetSales(branchScopedState) : new Map<string, number>(),
    [canViewFinancialRevenue, branchScopedState]);
  const expiringItems = useMemo(() => {
    if (!canViewInventory) return [];
    const horizonMs = nowMs + 60 * 86_400_000;
    return items
      .filter(i => i.isActive && i.stockQuantity > 0 && Boolean(i.expiryDate))
      .map(i => {
        const expMs = new Date(`${i.expiryDate!.slice(0, 10)}T23:59:59`).getTime();
        const daysLeft = Math.round((Date.parse(i.expiryDate!.slice(0, 10)) - Date.parse(todayKey)) / 86_400_000);
        return { item: i, expMs, daysLeft };
      })
      .filter(entry => Number.isFinite(entry.expMs) && entry.expMs <= horizonMs)
      .sort((a, b) => a.expMs - b.expMs);
  }, [items, canViewInventory, todayKey, nowMs]);

  const postedSales = useMemo(
    () => branchScopedState.salesInvoices.filter(s => (s.lifecycleStatus || 'posted') === 'posted'),
    [branchScopedState.salesInvoices],
  );
  const [revenueRange, setRevenueRange] = useState<'week' | 'month' | 'year'>('week');

  const dashboardStats = useMemo(() => {
    const lowStockItems = items.filter(i => i.isActive && i.stockQuantity <= i.minStockLevel && i.stockQuantity > 0).length;
    const outOfStockItems = items.filter(i => i.isActive && i.stockQuantity <= 0).length;
    const activeItems = items.filter(i => i.isActive).length;

    const today = new Date(todayKey + 'T12:00:00');
    const todayRevenue = dailySales.get(toLocalDateKey(today)) ?? 0;
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    const yesterdayRevenue = dailySales.get(toLocalDateKey(yesterday)) ?? 0;
    const delta = round2(todayRevenue - yesterdayRevenue);
    const revenueChangePct = yesterdayRevenue <= 0
      ? (isRTL ? 'أمس ' : 'Yesterday ') + yesterdayRevenue.toLocaleString(displayLocale(isRTL))
      : (delta > 0 ? '+' : '') + Math.round(delta / yesterdayRevenue * 100) + (isRTL ? '% عن أمس' : '% vs yesterday');
    const revenueTrend = delta === 0 ? 'neutral' : delta > 0 ? 'up' : 'down';

    // Count active staff as deduplicated union of active HR employees + active team accounts
    const activeStaffKeys = new Set<string>();
    employees.filter(e => e.isActive).forEach(e => activeStaffKeys.add(e.userId ? `u:${e.userId}` : `e:${e.id}`));
    teamAccounts.filter(u => u.isActive).forEach(u => activeStaffKeys.add(`u:${u.id}`));
    const activeStaff = activeStaffKeys.size;
    const totalStaffKeys = new Set<string>();
    employees.forEach(e => totalStaffKeys.add(e.userId ? `u:${e.userId}` : `e:${e.id}`));
    teamAccounts.forEach(u => totalStaffKeys.add(`u:${u.id}`));
    const totalStaff = totalStaffKeys.size;
    const inactiveStaff = Math.max(0, totalStaff - activeStaff);

    const unreadAlerts = notifications.filter(n => !n.isRead).length + expiringItems.length;
    return {
      lowStockItems,
      outOfStockItems,
      activeItems,
      todayRevenue,
      yesterdayRevenue,
      revenueChangePct,
      revenueTrend,
      activeStaff,
      totalStaff,
      inactiveStaff,
      unreadAlerts,
    };
  }, [items, dailySales, todayKey, isRTL, employees, teamAccounts, notifications, expiringItems.length]);

  const { lowStockItems, outOfStockItems, activeItems, todayRevenue, revenueChangePct, revenueTrend, activeStaff, totalStaff, inactiveStaff, unreadAlerts } = dashboardStats;

  const chartData = useMemo(
    () => salesSeries(dailySales, revenueRange, new Date(todayKey + 'T12:00:00'), displayLocale(isRTL)),
    [dailySales, revenueRange, todayKey, isRTL],
  );
  const { topItems, salesByCategory } = useMemo(
    () => productBreakdown({ items, categories: state.data.categories }, canViewFinancialRevenue ? postedSales : [], isRTL),
    [items, state.data.categories, postedSales, canViewFinancialRevenue, isRTL],
  );
  const emptySales = isRTL ? 'لا توجد مبيعات مُرحّلة حتى الآن' : 'No posted sales yet';
  const breakdownNote = isRTL ? 'إجمالي بنود البيع قبل المرتجعات · كل الفترات' : 'Sales lines before returns · All time';

  const kpiCards = [
    ...(canViewFinancialRevenue ? [{
      target: canViewSales ? 'sales' as const : 'reports' as const,
      title: isOperatorScoped
        ? (isRTL ? 'مبيعاتي اليوم (صافي بدون ضريبة)' : "My Today's Sales (Net, excl. VAT)")
        : isRTL ? 'صافي مبيعات اليوم دون ضريبة' : 'Net sales today, excl. VAT',
      value: round2(todayRevenue).toLocaleString(displayLocale(isRTL), { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      suffix: ` ${state.data.company.currencySymbol}`,
      change: revenueChangePct,
      icon: <ShoppingCart size={20} />,
      iconTone: 'primary' as const,
      trend: revenueTrend,
    }] : []),
    ...(canViewInventory ? [{
      target: 'inventory' as const,
      title: t('dashboard.kpi.inventoryItems'),
      value: activeItems.toString(),
      suffix: '',
      change: `${lowStockItems} ${t('common.lowStock')}`,
      icon: <Package size={20} />,
      iconTone: 'success' as const,
      trend: 'neutral' as const,
    },
    {
      target: 'inventory' as const,
      title: t('dashboard.kpi.lowStockAlerts'),
      value: lowStockItems.toString(),
      suffix: '',
      change: `${outOfStockItems} ${t('common.outOfStock')}`,
      icon: <AlertTriangle size={20} />,
      iconTone: outOfStockItems > 0 ? ('error' as const) : ('warning' as const),
      trend: outOfStockItems ? 'down' : 'neutral',
    }] : []),
    ...(canViewHr ? [{
      target: 'hr' as const,
      title: t('dashboard.kpi.activeStaff'),
      value: activeStaff.toString(),
      suffix: ` / ${totalStaff}`,
      change: `${inactiveStaff} ${t('common.inactive')}`,
      icon: <Users size={20} />,
      iconTone: 'neutral' as const,
      trend: 'neutral' as const,
    }] : []),
  ];

  const formatCurrency = (val: number) => {
    return `${round2(val || 0).toLocaleString(displayLocale(isRTL), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;
  };

  const formattedToday = new Date(todayKey + 'T12:00:00').toLocaleDateString(
    displayLocale(isRTL),
    { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' },
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={isRTL ? 'ملخص اليوم' : 'Today at a glance'}
        subtitle={formattedToday}
        actions={
          <>
            {canViewSales && can('sales', 'create') && (
              <Button
                type="button"
                onClick={() => setModule('sales')}
                className="inline-flex md:hidden"
              >
                <ShoppingCart size={16} />
                {t('sales.newSale')}
              </Button>
            )}
            {canViewSales && (
              <Button
                type="button"
                onClick={() => setModule('sales', 'invoices')}
                className="hidden md:inline-flex"
              >
                <FileText size={16} />
                {t('sales.invoices')}
              </Button>
            )}
            {canViewReports && (
              <Button
                type="button"
                variant="outline"
                onClick={() => setModule('reports')}
              >
                <BarChart3 size={16} />
                {t('nav.reports')}
              </Button>
            )}
          </>
        }
      />

      {isOperatorScoped && (
        <div className="rounded-xl border border-primary/25 bg-primary/5 px-4 py-3 text-xs text-primary font-medium">
          {isRTL
            ? 'عرض الوردية الشخصية: الأرقام والمخططات التالية تخص مبيعاتك ومرتجعاتك فقط وليس إجمالي الشركة.'
            : 'Operator view: sales totals and charts below reflect your own transactions only, not company-wide revenue.'}
        </div>
      )}

      <div
        className={
          kpiCards.length === 4
            ? 'grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 items-stretch'
            : 'grid gap-4 items-stretch [grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr))]'
        }
      >
        {kpiCards.map((kpi, idx) => (
          <StatCard
            key={idx}
            testId="dashboard-kpi-card"
            kpiTarget={kpi.target}
            title={kpi.title}
            icon={kpi.icon}
            iconTone={kpi.iconTone}
            onClick={() => setModule(kpi.target, kpi.target === 'sales' ? 'invoices' : undefined)}
            value={
              <>
                <bdi dir="ltr" className="bidi-isolate">{kpi.value}</bdi>
                {kpi.suffix && (
                  <span className="text-sm font-sans font-normal text-muted-foreground">{kpi.suffix}</span>
                )}
              </>
            }
            footer={
              <div className="flex items-center gap-1">
                {kpi.trend === 'up' && (
                  <ArrowUpRight size={14} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                )}
                {kpi.trend === 'down' && (
                  <ArrowDownRight size={14} className="text-destructive shrink-0" />
                )}
                <span
                  className={`font-medium ${
                    kpi.trend === 'up'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : kpi.trend === 'down'
                        ? 'text-destructive'
                        : 'text-muted-foreground'
                  }`}
                >
                  {kpi.change}
                </span>
              </div>
            }
          />
        ))}
      </div>

      {canViewFinancialRevenue && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <section className="lg:col-span-8 bg-card rounded-xl border border-border p-5 shadow-xs flex flex-col justify-between gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-headline text-base font-semibold text-foreground">
                  {t('dashboard.charts.revenueOverview')}
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {isRTL ? 'صافي الإيرادات بدون ضريبة' : 'Net revenue (excl. VAT)'}
                </p>
              </div>
              <select
                aria-label={isRTL ? 'فترة الإيرادات' : 'Revenue period'}
                className="text-xs font-medium border border-border rounded-[10px] px-3 py-1.5 bg-surface-container-low text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                value={revenueRange}
                onChange={(e) => setRevenueRange(e.target.value as 'week' | 'month' | 'year')}
              >
                <option value="week">{isRTL ? 'آخر ٧ أيام' : 'Last 7 days'}</option>
                <option value="month">{isRTL ? 'آخر ٤ أسابيع' : 'Last 4 weeks'}</option>
                <option value="year">{isRTL ? 'آخر ١٢ شهرًا' : 'Last 12 months'}</option>
              </select>
            </div>
            {!chartData.some(row => row.sales !== 0) ? (
              <p className="grid h-64 place-items-center text-sm text-muted-foreground rounded-lg bg-surface-container-low border border-dashed border-border">
                {isRTL ? 'صافي المبيعات صفر خلال هذه الفترة' : 'Zero net sales for this period'}
              </p>
            ) : (
              <div className="h-64" dir="ltr">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData}>
                    <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="hsl(var(--border))" />
                    <XAxis
                      dataKey="day"
                      tick={{ fontSize: 12, fill: 'hsl(var(--muted-foreground))' }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fontSize: 12, fill: 'hsl(var(--muted-foreground))' }}
                      axisLine={false}
                      tickLine={false}
                      tickFormatter={formatChartAmount}
                    />
                    <Tooltip
                      formatter={(value: number) => [formatCurrency(value), t('common.total')]}
                      contentStyle={{
                        borderRadius: '10px',
                        background: 'hsl(var(--card))',
                        color: 'hsl(var(--foreground))',
                        border: '1px solid hsl(var(--border))',
                        fontSize: '12px',
                      }}
                    />
                    <Bar isAnimationActive={false} dataKey="sales" fill="hsl(var(--primary))" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </section>

          <section className="lg:col-span-4 bg-card rounded-xl border border-border p-5 shadow-xs flex flex-col justify-between gap-3">
            <div>
              <h3 className="font-headline text-base font-semibold text-foreground">
                {t('dashboard.charts.salesByCategory')}
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5">{breakdownNote}</p>
            </div>
            {salesByCategory.length === 0 ? (
              <p className="grid h-48 place-items-center text-sm text-muted-foreground rounded-lg bg-surface-container-low border border-dashed border-border">
                {emptySales}
              </p>
            ) : (
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      isAnimationActive={false}
                      data={salesByCategory}
                      cx="50%"
                      cy="50%"
                      innerRadius={50}
                      outerRadius={78}
                      stroke="hsl(var(--card))"
                      paddingAngle={salesByCategory.length === 1 ? 0 : 3}
                      dataKey="value"
                    >
                      {salesByCategory.map((_, index) => (
                        <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip
                      contentStyle={{
                        background: 'hsl(var(--card))',
                        borderColor: 'hsl(var(--border))',
                        borderRadius: 10,
                      }}
                      itemStyle={{ color: 'hsl(var(--foreground))' }}
                      formatter={(value: number) => formatCurrency(value)}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            )}
            <div className="space-y-2 pt-1">
              {salesByCategory.slice(0, 4).map((cat, idx) => (
                <div key={idx} className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: COLORS[idx % COLORS.length] }}
                    />
                    <span className="text-muted-foreground truncate">{cat.name}</span>
                  </div>
                  <bdi dir="ltr" className="font-mono font-medium text-foreground tabular-nums shrink-0">
                    {formatCurrency(cat.value)}
                  </bdi>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      <div className={canViewFinancialRevenue ? 'grid grid-cols-1 lg:grid-cols-2 gap-4' : 'grid grid-cols-1 gap-4'}>
        {canViewFinancialRevenue && (
          <section className="bg-card rounded-xl border border-border p-5 shadow-xs">
            <div className="mb-4">
              <h3 className="font-headline text-base font-semibold text-foreground">
                {t('dashboard.charts.topSellingItems')}
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5">{breakdownNote}</p>
            </div>
            <div className="space-y-3.5">
              {!topItems.length && (
                <p className="py-6 text-center text-sm text-muted-foreground rounded-lg bg-surface-container-low border border-dashed border-border">
                  {emptySales}
                </p>
              )}
              {topItems.map((item, idx) => {
                const maxRevenue = topItems[0]?.revenue || 1;
                const pct = (item.revenue / maxRevenue) * 100;
                return (
                  <div key={idx} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-foreground font-medium truncate flex-1">
                        {isRTL ? item.nameAr : item.name}
                      </span>
                      <bdi dir="ltr" className="text-foreground font-mono font-medium tabular-nums shrink-0">
                        {formatCurrency(item.revenue)}
                      </bdi>
                    </div>
                    <div className="w-full h-2 bg-surface-container-low rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-500"
                        style={{ width: `${pct}%`, backgroundColor: COLORS[idx % COLORS.length] }}
                      />
                    </div>
                    <p className="text-[11px] text-muted-foreground tabular-nums">
                      {item.quantity} {t('common.sold')}
                    </p>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <section className="bg-card rounded-xl border border-border p-5 shadow-xs">
          <div className="flex items-center justify-between gap-2 mb-4">
            <h3 className="font-headline text-base font-semibold text-foreground">
              {t('dashboard.alerts.title')}
            </h3>
            <StatusBadge
              tone={unreadAlerts > 0 ? 'warning' : 'success'}
              label={`${unreadAlerts} ${t('common.pending')}`}
            />
          </div>
          <div className="space-y-2.5 max-h-64 overflow-y-auto">
            {canViewInventory && (state.data.sectorProfile?.showExpiryDate || expiringItems.length > 0) && expiringItems.slice(0, 5).map(({ item, daysLeft }) => (
              <div
                key={`exp-${item.id}`}
                className={`flex items-start gap-3 p-3 rounded-[10px] border ${
                  daysLeft < 0
                    ? 'bg-destructive/10 border-destructive/30'
                    : 'bg-amber-500/10 border-amber-500/30'
                }`}
              >
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                    daysLeft < 0 ? 'bg-destructive/15 text-destructive' : 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  <AlertTriangle size={14} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground">
                    {t('dashboard.alerts.expiringItems')}: {isRTL ? item.nameAr : item.name}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5 flex flex-wrap items-center gap-1">
                    {item.batchNumber && (
                      <span>
                        {isRTL ? 'تشغيلة' : 'Batch'}: <CodeToken className="text-[11px]">{item.batchNumber}</CodeToken> ·
                      </span>
                    )}
                    <CodeToken className="text-[11px]">{item.expiryDate}</CodeToken>
                    <span>·</span>
                    <span className={daysLeft < 0 ? 'text-destructive font-medium' : ''}>
                      {daysLeft < 0 ? (isRTL ? 'منتهي الصلاحية' : 'Expired') : (isRTL ? `متبقي ${daysLeft} يوم` : `${daysLeft}d left`)}
                    </span>
                  </p>
                </div>
              </div>
            ))}
            {notifications.filter(n => !n.isRead).slice(0, 5).map(notif => (
              <div
                key={notif.id}
                className="flex items-start gap-3 p-3 rounded-[10px] bg-surface-container-low border border-border"
              >
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                    notif.type === 'warning'
                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      : notif.type === 'error'
                        ? 'bg-destructive/15 text-destructive'
                        : notif.type === 'success'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-primary/10 text-primary'
                  }`}
                >
                  <AlertTriangle size={14} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground">{isRTL ? notif.titleAr : notif.title}</p>
                  <p className="text-xs text-muted-foreground line-clamp-2 mt-0.5">
                    {isRTL ? notif.messageAr : notif.message}
                  </p>
                </div>
              </div>
            ))}
            {notifications.filter(n => !n.isRead).length === 0 && expiringItems.length === 0 && (
              <p className="text-sm text-muted-foreground text-center py-6 rounded-lg bg-surface-container-low border border-dashed border-border">
                {t('common.all')} {t('common.completed')}
              </p>
            )}
          </div>
        </section>
      </div>

      {canViewFinancialRevenue && (
        <section className="bg-card rounded-xl border border-border shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-border flex items-center justify-between gap-2">
            <h3 className="font-headline text-base font-semibold text-foreground">
              {t('dashboard.recent.sales')}
            </h3>
            {canViewSales && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setModule('sales', 'invoices')}
                className="text-primary hover:text-primary"
              >
                {t('dashboard.alerts.viewAll')}
              </Button>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-container-low border-b border-border">
                  <th className="px-5 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wider text-start">
                    {t('sales.invoiceNumber')}
                  </th>
                  <th className="px-5 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wider text-start">
                    {t('common.customer')}
                  </th>
                  <th className="px-5 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wider text-start">
                    {t('common.items')}
                  </th>
                  <th className="px-5 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wider text-start">
                    {t('common.total')}
                  </th>
                  <th className="px-5 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wider text-start">
                    {t('common.payment')}
                  </th>
                  <th className="px-5 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wider text-start">
                    {t('common.status')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {!postedSales.length && (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-muted-foreground">
                      {emptySales}
                    </td>
                  </tr>
                )}
                {postedSales.slice(-5).reverse().map(inv => (
                  <tr key={inv.id} className="hover:bg-surface-container-low transition-colors">
                    <td className="px-5 py-3 whitespace-nowrap">
                      <CodeToken className="text-primary font-medium text-[13px]">
                        {inv.invoiceNumber}
                      </CodeToken>
                    </td>
                    <td className="px-5 py-3 text-foreground font-medium">{inv.customerName}</td>
                    <td className="px-5 py-3 text-muted-foreground tabular-nums whitespace-nowrap">
                      {inv.items.length} {t('common.items')}
                    </td>
                    <td className="px-5 py-3 whitespace-nowrap">
                      <bdi dir="ltr" className="font-mono font-semibold text-foreground tabular-nums">
                        {formatCurrency(inv.total)}
                      </bdi>
                    </td>
                    <td className="px-5 py-3 whitespace-nowrap">
                      <StatusBadge
                        tone="pending"
                        label={t(`common.${inv.paymentMethod}`)}
                        className="py-0.5 text-[11px]"
                      />
                    </td>
                    <td className="px-5 py-3 whitespace-nowrap">
                      <StatusBadge
                        tone={
                          inv.paymentStatus === 'paid'
                            ? 'success'
                            : inv.paymentStatus === 'partial'
                              ? 'warning'
                              : 'error'
                        }
                        label={t(`common.${inv.paymentStatus}`)}
                        className="py-0.5 text-[11px]"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <PageAIInput contextType={isRTL ? 'الرئيسية' : 'Dashboard'} />
    </div>
  );
}
