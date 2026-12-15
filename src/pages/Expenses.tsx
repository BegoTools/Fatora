import { displayLocale } from '@/lib/displayLocale';
import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Plus, Search, Wallet, Trash2, Receipt, TrendingDown, Lock } from 'lucide-react';

import { isManagedFinancialTransaction, useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { generateId } from '@/db';
import type { Transaction } from '@/types';
import { isOperatingExpenseTransaction } from '@/services/financials';
import { isTreasuryAccountLocked } from '@/services/treasuryControls';
import { businessDay } from '@/services/reporting';
import { round2 } from '@/lib/money';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { StateFeedback } from '@/components/ui/StateFeedback';
import { Button } from '@/components/ui/button';
import { ModalShell } from '@/components/ui/ModalShell';

const EXPENSE_CATEGORIES = [
  'office', 'utilities', 'salaries', 'rent', 'supplies', 'marketing', 'maintenance', 'other',
];

export function Expenses() {
  const { state, tryCommit } = useApp();
  const { can, user } = useAuth();
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const currency = state.data.company.currencySymbol || '';

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [period, setPeriod] = useState<'all' | 'month' | 'today'>('month');
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({
    amount: '', category: 'office', description: '', date: businessDay(state.data),
    accountId: state.data.treasuryAccounts.find(a => a.isActive && !isTreasuryAccountLocked(state.data, a.id))?.id || '',
  });

  const formatCurrency = (n: number) =>
    `${currency} ${n.toLocaleString(displayLocale(isRTL), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const activeBranchId = state.data.activeBranchId;
  const selectableAccounts = useMemo(
    () => state.data.treasuryAccounts.filter(
      a => a.isActive && !isTreasuryAccountLocked(state.data, a.id) && (!activeBranchId || !a.branchId || a.branchId === activeBranchId),
    ),
    [state.data, activeBranchId],
  );

  const expenses = useMemo(
    () => state.data.transactions
      .filter(tr => (!activeBranchId || tr.branchId === activeBranchId) && isOperatingExpenseTransaction(state.data, tr))
      .sort((a, b) => (a.date < b.date ? 1 : -1)),
    [state.data, activeBranchId],
  );

  const todayKey = businessDay(state.data);
  const monthKey = todayKey.slice(0, 7);

  const filtered = useMemo(() => expenses.filter(tr => {
    const q = searchQuery.trim().toLowerCase();
    if (q && !tr.description.toLowerCase().includes(q) && !tr.referenceNumber.toLowerCase().includes(q)) return false;
    if (categoryFilter !== 'all' && (tr.category || '').toLowerCase() !== categoryFilter.toLowerCase()) return false;
    if (period === 'month' && !tr.date.startsWith(monthKey)) return false;
    if (period === 'today' && tr.date.slice(0, 10) !== todayKey) return false;
    return true;
  }), [expenses, searchQuery, categoryFilter, period, monthKey, todayKey]);

  const translateCategory = (cat: string) => {
    if (!cat || cat === '—') return '—';
    const norm = cat.trim().toLowerCase();
    const key = `expenses.cat.${norm}`;
    const res = t(key);
    return res === key ? cat : res;
  };

  const totalFiltered = round2(filtered.reduce((s, tr) => s + tr.amount, 0));
  const totalMonth = round2(expenses.filter(tr => tr.date.startsWith(monthKey)).reduce((s, tr) => s + tr.amount, 0));
  const topCategory = useMemo(() => {
    const map: Record<string, number> = {};
    expenses.filter(tr => tr.date.startsWith(monthKey)).forEach(tr => { map[tr.category] = (map[tr.category] || 0) + tr.amount; });
    const entries = Object.entries(map).sort((a, b) => b[1] - a[1]);
    return entries[0]?.[0] || '—';
  }, [expenses, monthKey]);

  const openNew = () => {
    setEditingId(null);
    setForm({
      amount: '', category: 'office', description: '', date: businessDay(state.data),
      accountId: selectableAccounts[0]?.id || '',
    });
    setShowModal(true);
  };

  const handleSave = () => {
    const amount = round2(Number(form.amount));
    if (!Number.isFinite(amount) || amount <= 0) { toast.warning(t('expenses.invalidAmount')); return; }
    if (!form.accountId) { toast.warning(t('expenses.selectAccount')); return; }
    const account = selectableAccounts.find(a => a.id === form.accountId);
    if (!account) {
      toast.error(isRTL ? 'الحساب المالي المختار مغلق أو غير متاح لهذا الفرع.' : 'Selected treasury account is locked or unavailable for this branch.');
      return;
    }
    const existingTr = editingId ? state.data.transactions.find(tr => tr.id === editingId) : undefined;
    const availableBalance = round2(existingTr && existingTr.accountId === account.id ? account.balance + existingTr.amount : account.balance);
    if (availableBalance < amount) {
      toast.error(isRTL ? 'رصيد الخزينة أو الحساب غير كافٍ لصرف هذا المصروف.' : 'Insufficient account balance for this expense.');
      return;
    }
    const txDate = (form.date || businessDay(state.data)).slice(0, 10);
    const newTr: Transaction = {
      id: editingId || generateId('tr'),
      accountId: account.id,
      accountName: account.name,
      type: 'expense',
      amount,
      description: form.description.trim(),
      referenceNumber: existingTr?.referenceNumber || `EXP-${Date.now()}`,
      category: form.category,
      date: txDate,
      createdAt: existingTr?.createdAt || new Date().toISOString(),
      createdBy: existingTr?.createdBy || user?.name || '',
      ...(activeBranchId ? { branchId: activeBranchId } : {}),
    };
    if (editingId) {
      if (!tryCommit({ type: 'UPDATE_TRANSACTION', payload: newTr })) return;
    } else {
      if (!tryCommit({ type: 'ADD_TRANSACTION', payload: newTr })) return;
    }
    toast.success(t('notifications.saved'));
    setShowModal(false);
  };

  const handleDelete = (tr: Transaction) => {
    if (isManagedFinancialTransaction(state.data, tr)) {
      toast.warning(isRTL ? 'لا يمكن حذف القيود المُدارة آلياً من شاشة المصروفات.' : 'System-managed financial entries cannot be deleted from Expenses.');
      return;
    }
    if (!window.confirm(t('expenses.confirmDelete'))) return;
    if (!tryCommit({ type: 'DELETE_TRANSACTION', payload: tr.id })) return;
    toast.success(isRTL ? 'تم حذف المصروف.' : 'Expense deleted.');
  };

  const accountName = (id: string) => {
    const acc = state.data.treasuryAccounts.find(a => a.id === id);
    if (!acc) return '—';
    return isRTL ? (acc.nameAr || acc.name) : acc.name;
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('expenses.title')}
        subtitle={t('expenses.subtitle')}
        actions={
          can('expenses', 'create') ? (
            <Button size="sm" onClick={openNew} className="gap-1.5">
              <Plus size={16} />
              <span>{t('expenses.newExpense')}</span>
            </Button>
          ) : undefined
        }
      />

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <StatCard
          title={t('expenses.periodTotal')}
          value={<bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(totalFiltered)}</bdi>}
          icon={<Wallet size={18} />}
          iconTone="primary"
        />
        <StatCard
          title={t('expenses.monthTotal')}
          value={<bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(totalMonth)}</bdi>}
          icon={<TrendingDown size={18} />}
          iconTone="error"
        />
        <StatCard
          title={t('expenses.topCategory')}
          value={translateCategory(topCategory)}
          icon={<Receipt size={18} />}
          iconTone="neutral"
        />
      </div>

      <div className="bg-card rounded-xl shadow-sm border border-border p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[240px]">
          <Search size={16} className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
          <input
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder={t('common.search')}
            className="w-full py-2 ps-9 pe-3 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 bg-card text-foreground"
          />
        </div>
        <select
          value={categoryFilter}
          onChange={e => setCategoryFilter(e.target.value)}
          className="border border-border rounded-lg py-2 px-3 bg-card text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
        >
          <option value="all">{t('common.all')} {t('expenses.category')}</option>
          {EXPENSE_CATEGORIES.map(c => <option key={c} value={c}>{t(`expenses.cat.${c}`)}</option>)}
        </select>
        <select
          value={period}
          onChange={e => setPeriod(e.target.value as 'all' | 'month' | 'today')}
          className="border border-border rounded-lg py-2 px-3 bg-card text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
        >
          <option value="all">{t('common.all')}</option>
          <option value="month">{t('expenses.thisMonth')}</option>
          <option value="today">{t('expenses.today')}</option>
        </select>
      </div>

      <div className="bg-card rounded-xl shadow-sm border border-border overflow-hidden">
        {filtered.length === 0 ? (
          <StateFeedback
            state={searchQuery.trim() || categoryFilter !== 'all' ? 'no-results' : 'empty'}
            title={t('expenses.empty')}
            actionLabel={
              searchQuery.trim() || categoryFilter !== 'all'
                ? isRTL
                  ? 'مسح التصفية'
                  : 'Clear filters'
                : can('expenses', 'create')
                  ? t('expenses.newExpense')
                  : undefined
            }
            onAction={
              searchQuery.trim() || categoryFilter !== 'all'
                ? () => {
                    setSearchQuery('');
                    setCategoryFilter('all');
                  }
                : can('expenses', 'create')
                  ? openNew
                  : undefined
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-surface-container-low border-b border-border">
                <tr>
                  <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('expenses.date')}</th>
                  <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('expenses.category')}</th>
                  <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.description')}</th>
                  <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('expenses.account')}</th>
                  <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-end">{t('expenses.amount')}</th>
                  {can('expenses', 'delete') && <th className="px-4 py-3 text-center text-xs font-semibold text-muted-foreground uppercase">{t('common.actions')}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map(tr => (
                  <tr key={tr.id} className="hover:bg-surface-container-low transition-colors">
                    <td className="px-4 py-3 font-mono text-xs text-muted-foreground whitespace-nowrap">
                      <bdi dir="ltr" className="bidi-isolate">{new Date(tr.date).toLocaleDateString(displayLocale(isRTL))}</bdi>
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge tone="neutral" label={translateCategory(tr.category)} />
                    </td>
                    <td className="px-4 py-3 text-foreground">{tr.description || '—'}</td>
                    <td className="px-4 py-3 text-muted-foreground">{accountName(tr.accountId)}</td>
                    <td className="px-4 py-3 font-mono font-semibold text-destructive text-end">
                      <bdi dir="ltr" className="bidi-isolate">{formatCurrency(tr.amount)}</bdi>
                    </td>
                    {can('expenses', 'delete') && (
                      <td className="px-4 py-3 text-center">
                        {isManagedFinancialTransaction(state.data, tr) ? (
                          <span
                            className="inline-flex p-1.5 text-muted-foreground/60 cursor-not-allowed"
                            title={isRTL ? 'قيد نظامي مُدار لا يمكن حذفه من المصروفات' : 'System-managed entry cannot be deleted here'}
                          >
                            <Lock size={15} />
                          </span>
                        ) : (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-destructive hover:bg-destructive/10"
                            onClick={() => handleDelete(tr)}
                            title={t('common.delete')}
                            aria-label={t('common.delete')}
                          >
                            <Trash2 size={16} />
                          </Button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showModal && (
        <ModalShell
          open
          onClose={() => setShowModal(false)}
          size="md"
          title={editingId ? t('expenses.editExpense') : t('expenses.newExpense')}
          icon={<Receipt size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowModal(false)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={handleSave}>
                {t('common.save')}
              </Button>
            </div>
          }
        >
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('expenses.amount')}</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={form.amount}
                onChange={e => setForm({ ...form, amount: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 bg-card text-foreground font-mono"
                placeholder="0.00"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('expenses.category')}</label>
              <select
                value={form.category}
                onChange={e => setForm({ ...form, category: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 bg-card text-foreground"
              >
                {EXPENSE_CATEGORIES.map(c => <option key={c} value={c}>{t(`expenses.cat.${c}`)}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('expenses.account')}</label>
              <select
                value={form.accountId}
                onChange={e => setForm({ ...form, accountId: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 bg-card text-foreground"
              >
                {selectableAccounts.map(a => <option key={a.id} value={a.id}>{isRTL ? a.nameAr : a.name} ({formatCurrency(a.balance)})</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('expenses.date')}</label>
              <input
                type="date"
                value={form.date}
                onChange={e => setForm({ ...form, date: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 bg-card text-foreground font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.description')}</label>
              <textarea
                value={form.description}
                onChange={e => setForm({ ...form, description: e.target.value })}
                rows={2}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 bg-card text-foreground"
              />
            </div>
          </div>
        </ModalShell>
      )}
    </div>
  );
}
