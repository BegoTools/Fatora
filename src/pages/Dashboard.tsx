import { useState, useMemo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Package, Users,
  ShoppingCart, AlertTriangle, ArrowUpRight, ArrowDownRight
} from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { PageAIInput } from '@/components/ai/PageAIInput';
import { toLocalDateKey } from '@/services/reporting';
import { generateIncomeStatement } from '@/services/financials';
import { round2 } from '@/lib/money';
import * as authService from '@/services/auth';
import type { User } from '@/types';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell
} from 'recharts';

const COLORS = ['#00355f', '#059669', '#D97706', '#DC2626', '#6366F1', '#8B5CF6'];

export function Dashboard() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state } = useApp();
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
    const inB = <T extends { branchId?: string }>(row: T) => !activeBranchId || !row.branchId || row.branchId === activeBranchId;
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

  const [nowMs] = useState(() => Date.now());
  const expiringItems = useMemo(() => {
    if (!canViewInventory) return [];
    const horizonMs = nowMs + 60 * 86_400_000;
    return items
      .filter(i => i.isActive && i.stockQuantity > 0 && Boolean(i.expiryDate))
      .map(i => {
        const expMs = new Date(`${i.expiryDate!.slice(0, 10)}T23:59:59`).getTime();
        const daysLeft = Math.ceil((expMs - nowMs) / 86_400_000);
        return { item: i, expMs, daysLeft };
      })
      .filter(entry => Number.isFinite(entry.expMs) && entry.expMs <= horizonMs)
      .sort((a, b) => a.expMs - b.expMs);
  }, [items, canViewInventory, nowMs]);

  const postedSales = useMemo(
    () => branchScopedState.salesInvoices.filter(s => (s.lifecycleStatus || 'posted') === 'posted'),
    [branchScopedState.salesInvoices],
  );
  const [revenueRange, setRevenueRange] = useState<'week' | 'month' | 'year'>('week');

  const dashboardStats = useMemo(() => {
    const lowStockItems = items.filter(i => i.stockQuantity <= i.minStockLevel && i.stockQuantity > 0).length;
    const outOfStockItems = items.filter(i => i.stockQuantity === 0).length;
    const activeItems = items.filter(i => i.isActive).length;

    const today = toLocalDateKey();
    const todayRevenue = canViewFinancialRevenue
      ? generateIncomeStatement(branchScopedState, today, `${today}T23:59:59.999Z`).totalSalesRevenue
      : 0;

    const yesterdayDate = new Date();
    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    const yesterday = toLocalDateKey(yesterdayDate);
    const yesterdayRevenue = canViewFinancialRevenue
      ? generateIncomeStatement(branchScopedState, yesterday, `${yesterday}T23:59:59.999Z`).totalSalesRevenue
      : 0;

    const revenueChangePct = yesterdayRevenue === 0
      ? (todayRevenue > 0 ? '+100%' : '0%')
      : `${todayRevenue >= yesterdayRevenue ? '+' : ''}${Math.round(((todayRevenue - yesterdayRevenue) / yesterdayRevenue) * 100)}%`;
    const revenueTrend = todayRevenue >= yesterdayRevenue ? 'up' : 'down';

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

    const unreadAlerts = notifications.filter(n => !n.isRead && n.type === 'warning').length + expiringItems.length;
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
  }, [items, branchScopedState, canViewFinancialRevenue, employees, teamAccounts, notifications, expiringItems.length]);

  const { lowStockItems, outOfStockItems, activeItems, todayRevenue, revenueChangePct, revenueTrend, activeStaff, totalStaff, inactiveStaff, unreadAlerts } = dashboardStats;

  const chartData = useMemo(() => {
    if (!canViewFinancialRevenue) return [];
    if (revenueRange === 'week') {
      const last7Days = Array.from({ length: 7 }, (_, i) => {
        const d = new Date();
        d.setDate(d.getDate() - (6 - i));
        return toLocalDateKey(d);
      });
      return last7Days.map(date => {
        const rev = generateIncomeStatement(branchScopedState, date, `${date}T23:59:59.999Z`).totalSalesRevenue;
        return {
          day: new Date(date).toLocaleDateString(isRTL ? 'ar-EG' : 'en-US', { weekday: 'short' }),
          sales: rev,
        };
      });
    } else if (revenueRange === 'month') {
      const last4Weeks = Array.from({ length: 4 }, (_, i) => {
        const d = new Date();
        d.setDate(d.getDate() - (28 - (i * 7)));
        return d;
      });
      return last4Weeks.map((date, i) => {
        const weekEnd = new Date(date);
        weekEnd.setDate(weekEnd.getDate() + 6);
        const rev = generateIncomeStatement(branchScopedState, toLocalDateKey(date), `${toLocalDateKey(weekEnd)}T23:59:59.999Z`).totalSalesRevenue;
        return {
          day: `W${i + 1}`,
          sales: rev,
        };
      });
    } else {
      const last12Months = Array.from({ length: 12 }, (_, i) => {
        const d = new Date();
        d.setMonth(d.getMonth() - (11 - i));
        return d;
      });
      return last12Months.map(date => {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const from = `${y}-${m}-01`;
        const lastDay = new Date(y, date.getMonth() + 1, 0).getDate();
        const to = `${y}-${m}-${String(lastDay).padStart(2, '0')}T23:59:59.999Z`;
        const rev = generateIncomeStatement(branchScopedState, from, to).totalSalesRevenue;
        return {
          day: date.toLocaleDateString(isRTL ? 'ar-EG' : 'en-US', { month: 'short' }),
          sales: rev,
        };
      });
    }
  }, [canViewFinancialRevenue, revenueRange, branchScopedState, isRTL]);

  const salesByCategory = state.data.categories
    .filter(c => !c.parentId)
    .map(cat => {
      const catItems = items.filter(i => {
        if (i.categoryId === cat.id) return true;
        const subCats = state.data.categories.filter(sc => sc.parentId === cat.id);
        return subCats.some(sc => sc.id === i.categoryId);
      });
      const catRevenue = round2(
        postedSales.reduce((sum, inv) => {
          const catSaleItems = inv.items.filter(si => catItems.some(ci => ci.id === si.itemId));
          return sum + catSaleItems.reduce((s, ci) => s + ci.total, 0);
        }, 0),
      );
      return { name: isRTL ? cat.nameAr : cat.name, value: catRevenue };
    })
    .filter(c => c.value > 0);

  const itemSalesMap: Record<string, { name: string; nameAr: string; quantity: number; revenue: number }> = {};
  postedSales.forEach(inv => {
    inv.items.forEach(item => {
      if (!itemSalesMap[item.itemId]) {
        const fullItem = items.find(i => i.id === item.itemId);
        itemSalesMap[item.itemId] = {
          name: fullItem?.name || item.itemName,
          nameAr: fullItem?.nameAr || item.itemName,
          quantity: 0,
          revenue: 0,
        };
      }
      itemSalesMap[item.itemId].quantity = round2(itemSalesMap[item.itemId].quantity + item.quantity);
      itemSalesMap[item.itemId].revenue = round2(itemSalesMap[item.itemId].revenue + item.total);
    });
  });

  const topItems = Object.values(itemSalesMap)
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 5);

  const kpiCards = [
    ...(canViewFinancialRevenue ? [{
      title: isOperatorScoped
        ? (isRTL ? 'مبيعاتي اليوم (صافي بدون ضريبة)' : "My Today's Sales (Net, excl. VAT)")
        : `${t('dashboard.kpi.todaySales')} ${isRTL ? '(صافي بدون ضريبة)' : '(Net, excl. VAT)'}`,
      value: round2(todayRevenue).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      suffix: ` ${state.data.company.currencySymbol}`,
      change: revenueChangePct,
      icon: <ShoppingCart size={22} className="text-primary" />,
      iconBg: 'bg-primary/10',
      trend: revenueTrend as 'up' | 'down',
    }] : []),
    ...(canViewInventory ? [{
      title: t('dashboard.kpi.inventoryItems'),
      value: activeItems.toString(),
      suffix: ` ${t('common.items')}`,
      change: `${lowStockItems} ${t('common.lowStock')}`,
      icon: <Package size={22} className="text-emerald-600 dark:text-emerald-400" />,
      iconBg: 'bg-emerald-50 dark:bg-emerald-950/50',
      trend: 'neutral' as const,
    },
    {
      title: t('dashboard.kpi.lowStockAlerts'),
      value: lowStockItems.toString(),
      suffix: '',
      change: `${outOfStockItems} ${t('common.outOfStock')}`,
      icon: <AlertTriangle size={22} className="text-amber-600 dark:text-amber-400" />,
      iconBg: 'bg-amber-50 dark:bg-amber-950/50',
      trend: 'down' as const,
    }] : []),
    ...(canViewHr ? [{
      title: t('dashboard.kpi.activeStaff'),
      value: activeStaff.toString(),
      suffix: ` / ${totalStaff}`,
      change: `${inactiveStaff} ${t('common.inactive')}`,
      icon: <Users size={22} className="text-indigo-500 dark:text-indigo-400" />,
      iconBg: 'bg-indigo-50 dark:bg-indigo-950/50',
      trend: 'neutral' as const,
    }] : []),
  ];

  const formatCurrency = (val: number) => {
    return `${round2(val || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;
  };

  return (
    <div className="space-y-6">
      <PageAIInput contextType={isRTL ? 'الرئيسية' : 'Dashboard'} />
      {isOperatorScoped && (
        <div className="rounded-xl border border-primary/20 bg-primary/5 px-4 py-2.5 text-xs text-primary font-medium">
          {isRTL
            ? 'عرض الوردية الشخصية: الأرقام والمخططات التالية تخص مبيعاتك ومرتجعاتك فقط وليس إجمالي الشركة.'
            : 'Operator view: sales totals and charts below reflect your own transactions only, not company-wide revenue.'}
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {kpiCards.map((kpi, idx) => (
          <div
            key={idx}
            className="bg-card rounded-xl border border-border p-5 hover:shadow-md transition-shadow cursor-pointer"
          >
            <div className={`flex items-start justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <div className={`flex-1 ${isRTL ? 'text-right' : ''}`}>
                <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">{kpi.title}</p>
                <p className="text-2xl font-bold text-foreground mt-1 font-mono">
                  {kpi.value}
                  <span className="text-sm font-normal text-muted-foreground">{kpi.suffix}</span>
                </p>
                <div className={`flex items-center gap-1 mt-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                  {kpi.trend === 'up' && <ArrowUpRight size={14} className="text-emerald-600 dark:text-emerald-400" />}
                  {kpi.trend === 'down' && <ArrowDownRight size={14} className="text-red-600 dark:text-red-400" />}
                  <span className={`text-xs font-medium ${kpi.trend === 'up' ? 'text-emerald-600 dark:text-emerald-400' : kpi.trend === 'down' ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'}`}>
                    {kpi.change}
                  </span>
                </div>
              </div>
              <div className={`w-11 h-11 rounded-lg ${kpi.iconBg} flex items-center justify-center flex-shrink-0`}>
                {kpi.icon}
              </div>
            </div>
          </div>
        ))}
      </div>

      {canViewFinancialRevenue && (
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-card rounded-xl border border-border p-5">
          <div className={`flex items-center justify-between mb-4 ${isRTL ? 'flex-row-reverse' : ''}`}>
            <div>
              <h3 className="text-base font-semibold text-foreground">{t('dashboard.charts.revenueOverview')}</h3>
              <p className="text-xs text-muted-foreground">{isRTL ? 'صافي الإيرادات بدون ضريبة' : 'Net revenue (excl. VAT)'}</p>
            </div>
            <select 
              className="text-xs border border-border rounded-lg px-2 py-1 bg-card focus:outline-none focus:ring-2 focus:ring-primary"
              value={revenueRange}
              onChange={(e) => setRevenueRange(e.target.value as 'week' | 'month' | 'year')}
            >
              <option value="week">{t('common.thisWeek')}</option>
              <option value="month">{t('common.thisMonth')}</option>
              <option value="year">{t('common.thisYear')}</option>
            </select>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="day" tick={{ fontSize: 12, fill: '#64748B' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 12, fill: '#64748B' }} axisLine={false} tickLine={false} tickFormatter={(v) => `${(v / 1000).toFixed(0)}k`} />
                <Tooltip
                  formatter={(value: number) => [formatCurrency(value), t('common.total')]}
                  contentStyle={{ borderRadius: '8px', border: '1px solid #E2E8F0', fontSize: '12px' }}
                />
                <Bar dataKey="sales" fill="#00355f" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-card rounded-xl border border-border p-5">
          <h3 className="text-base font-semibold text-foreground mb-4">{t('dashboard.charts.salesByCategory')}</h3>
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={salesByCategory}
                  cx="50%"
                  cy="50%"
                  innerRadius={50}
                  outerRadius={80}
                  paddingAngle={3}
                  dataKey="value"
                >
                  {salesByCategory.map((_, index) => (
                    <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip formatter={(value: number) => formatCurrency(value)} />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-3 space-y-2">
            {salesByCategory.slice(0, 4).map((cat, idx) => (
              <div key={idx} className={`flex items-center justify-between text-xs ${isRTL ? 'flex-row-reverse' : ''}`}>
                <div className={`flex items-center gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: COLORS[idx % COLORS.length] }} />
                  <span className="text-muted-foreground">{cat.name}</span>
                </div>
                <span className="font-mono font-medium text-foreground">{formatCurrency(cat.value)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {canViewFinancialRevenue && (
        <div className="bg-card rounded-xl border border-border p-5">
          <h3 className="text-base font-semibold text-foreground mb-4">{t('dashboard.charts.topSellingItems')}</h3>
          <div className="space-y-3">
            {topItems.map((item, idx) => {
              const maxRevenue = topItems[0]?.revenue || 1;
              const pct = (item.revenue / maxRevenue) * 100;
              return (
                <div key={idx} className="space-y-1">
                  <div className={`flex items-center justify-between text-xs ${isRTL ? 'flex-row-reverse' : ''}`}>
                    <span className="text-foreground font-medium truncate flex-1">{isRTL ? item.nameAr : item.name}</span>
                    <span className="text-muted-foreground font-mono ml-2">{formatCurrency(item.revenue)}</span>
                  </div>
                  <div className="w-full h-2 bg-muted rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{ width: `${pct}%`, backgroundColor: COLORS[idx % COLORS.length] }}
                    />
                  </div>
                  <p className="text-[10px] text-muted-foreground">{item.quantity} {t('common.sold')}</p>
                </div>
              );
            })}
          </div>
        </div>
        )}

        <div className="bg-card rounded-xl border border-border p-5">
          <div className={`flex items-center justify-between mb-4 ${isRTL ? 'flex-row-reverse' : ''}`}>
            <h3 className="text-base font-semibold text-foreground">{t('dashboard.alerts.title')}</h3>
            <span className="text-xs bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 px-2 py-0.5 rounded-full font-medium">
              {unreadAlerts} {t('common.pending')}
            </span>
          </div>
          <div className="space-y-3 max-h-64 overflow-y-auto">
            {canViewInventory && (state.data.sectorProfile?.showExpiryDate || expiringItems.length > 0) && expiringItems.slice(0, 5).map(({ item, daysLeft }) => (
              <div
                key={`exp-${item.id}`}
                className={`flex items-start gap-3 p-3 rounded-lg border ${daysLeft < 0 ? 'bg-red-50/70 dark:bg-red-950/30 border-red-200 dark:border-red-900' : 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900'}`}
              >
                <div className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 ${daysLeft < 0 ? 'bg-red-100 text-red-600' : 'bg-amber-100 text-amber-600'}`}>
                  <AlertTriangle size={14} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground">
                    {t('dashboard.alerts.expiringItems')}: {isRTL ? item.nameAr : item.name}
                  </p>
                  <p className="text-xs text-muted-foreground font-mono">
                    {item.batchNumber ? `${isRTL ? 'تشغيلة' : 'Batch'}: ${item.batchNumber} · ` : ''}
                    {item.expiryDate} · {daysLeft < 0 ? (isRTL ? 'منتهي الصلاحية' : 'Expired') : (isRTL ? `متبقي ${daysLeft} يوم` : `${daysLeft}d left`)}
                  </p>
                </div>
              </div>
            ))}
            {notifications.filter(n => !n.isRead).slice(0, 5).map(notif => (
              <div
                key={notif.id}
                className="flex items-start gap-3 p-3 rounded-lg bg-muted/30 border border-border"
              >
                <div className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 ${
                  notif.type === 'warning' ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400' :
                  notif.type === 'error' ? 'bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400' :
                  notif.type === 'success' ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400' :
                  'bg-primary/10 text-primary'
                }`}>
                  <AlertTriangle size={14} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground">{isRTL ? notif.titleAr : notif.title}</p>
                  <p className="text-xs text-muted-foreground line-clamp-2">{isRTL ? notif.messageAr : notif.message}</p>
                </div>
              </div>
            ))}
            {notifications.filter(n => !n.isRead).length === 0 && expiringItems.length === 0 && (
              <p className="text-sm text-muted-foreground text-center py-4">{t('common.all')} {t('common.completed')}</p>
            )}
          </div>
        </div>
      </div>

      {canViewFinancialRevenue && (
      <div className="bg-card rounded-xl border border-border overflow-hidden">
        <div className={`px-5 py-4 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
          <h3 className="text-base font-semibold text-foreground">{t('dashboard.recent.sales')}</h3>
          <button className="text-xs text-primary font-medium hover:underline">{t('dashboard.alerts.viewAll')}</button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/50">
                <th className={`px-5 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wider ${isRTL ? 'text-right' : 'text-left'}`}>{t('sales.invoiceNumber')}</th>
                <th className={`px-5 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wider ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.customer')}</th>
                <th className={`px-5 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wider ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.items')}</th>
                <th className={`px-5 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wider ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.total')}</th>
                <th className={`px-5 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wider ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.payment')}</th>
                <th className={`px-5 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wider ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.status')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {postedSales.slice(-5).reverse().map(inv => (
                <tr key={inv.id} className="hover:bg-muted/50 transition-colors">
                  <td className="px-5 py-3 font-mono text-primary font-medium">{inv.invoiceNumber}</td>
                  <td className="px-5 py-3 text-foreground">{inv.customerName}</td>
                  <td className="px-5 py-3 text-muted-foreground">{inv.items.length} {t('common.items')}</td>
                  <td className="px-5 py-3 font-mono font-medium text-foreground">{formatCurrency(inv.total)}</td>
                  <td className="px-5 py-3">
                    <span className="text-xs px-2 py-0.5 rounded-full bg-primary/10 text-primary">
                      {t(`common.${inv.paymentMethod}`)}
                    </span>
                  </td>
                  <td className="px-5 py-3">
                    <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                      inv.paymentStatus === 'paid' ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400' :
                      inv.paymentStatus === 'partial' ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400' :
                      'bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400'
                    }`}>
                      {t(`common.${inv.paymentStatus}`)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      )}
    </div>
  );
}
