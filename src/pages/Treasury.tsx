import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Plus, Search, ArrowRightLeft, TrendingUp, TrendingDown, Landmark, Wallet, Vault, X, ChevronLeft, ChevronRight } from 'lucide-react';

import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { generateId } from '@/db';
import { round2 } from '@/services/tax';
import { CashAuditModal } from '@/components/cashAudit/CashAuditModal';
import type { TreasuryAccount } from '@/types';
import { closeTreasuryShift, createTreasuryAccountWithOpeningBalance, isTreasuryAccountLocked, isTreasuryOutflow, postPartyVoucher, reopenTreasuryShift, transferTreasuryFunds, TREASURY_INFLOW_TYPES } from '@/services/treasuryControls';

export function Treasury() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch } = useApp();
  const { user, can, isOwner } = useAuth();
  const { treasuryAccounts, transactions, customers, suppliers, branches = [], branchMemberships = [], activeBranchId } = state.data;
  const accessibleBranches = useMemo(() => {
    if (user?.role === 'owner' || branchMemberships.length === 0) return branches.filter(branch => branch.isActive);
    return branches.filter(branch => branch.isActive && branchMemberships.some(member => member.branchId === branch.id && member.userId === user?.id && member.isActive));
  }, [branches, branchMemberships, user?.id, user?.role]);
  const isAccountInActiveBranch = (account: TreasuryAccount) => !activeBranchId || !account.branchId || account.branchId === activeBranchId;
  const branchAccounts = treasuryAccounts.filter(isAccountInActiveBranch);

  const [view, setView] = useState<'accounts' | 'transactions' | 'assets'>('accounts');
  const [showTransactionModal, setShowTransactionModal] = useState(false);
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [showAccountModal, setShowAccountModal] = useState(false);
  const [showCashAuditModal, setShowCashAuditModal] = useState(false);
  const [showShiftModal, setShowShiftModal] = useState(false);
  const [showReopenModal, setShowReopenModal] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 20;

  const emptyAccountForm = { name: '', nameAr: '', type: 'safe' as TreasuryAccount['type'], openingBalance: 0, accountNumber: '', bankName: '' };
  const [accountForm, setAccountForm] = useState(emptyAccountForm);

  const [transactionForm, setTransactionForm] = useState({
    accountId: '', type: 'income' as 'income' | 'expense', amount: 0,
    description: '', referenceNumber: '', category: '', partyType: 'none' as 'none' | 'customer' | 'supplier', partyId: '',
  });
  const [shiftForm, setShiftForm] = useState({ accountId: '', countedBalance: 0, notes: '', referenceNumber: '' });
  const [reopenForm, setReopenForm] = useState({ accountId: '', reason: '', referenceNumber: '' });

  const [transferForm, setTransferForm] = useState({
    fromAccountId: '', toAccountId: '', amount: 0, description: '',
  });

  const formatCurrency = (val: number) => `${val.toLocaleString(undefined, { minimumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;

  const getAccountIcon = (type: string) => {
    switch (type) {
      case 'safe': return <Vault size={20} className="text-primary" />;
      case 'bank': return <Landmark size={20} className="text-indigo-500 dark:text-indigo-400" />;
      case 'wallet': return <Wallet size={20} className="text-emerald-600 dark:text-emerald-400" />;
      default: return <Landmark size={20} />;
    }
  };

  const totalBalance = round2(branchAccounts.reduce((sum, a) => sum + (a.balance ?? 0), 0));

  const filteredTransactions = useMemo(() => {
    let result = transactions.filter(transaction => !activeBranchId || !transaction.branchId || transaction.branchId === activeBranchId);
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      result = result.filter(t =>
        t.description.toLowerCase().includes(q) ||
        t.referenceNumber.toLowerCase().includes(q)
      );
    }
    return result.slice().sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [transactions, searchQuery, activeBranchId]);

  const handleAddTransaction = () => {
    try {
      const account = branchAccounts.find(candidate => candidate.id === transactionForm.accountId);
      if (!account) throw new Error('Choose a treasury account in the active branch.');
      if (transactionForm.type === 'expense' && account.balance < transactionForm.amount) {
        throw new Error(isRTL ? 'رصيد الخزينة أو الحساب غير كافٍ لتنفيذ الصرف.' : 'Insufficient balance in the selected treasury account.');
      }
      const result = postPartyVoucher(state.data, {
        kind: transactionForm.type === 'income' ? 'receipt' : 'payment', accountId: transactionForm.accountId,
        amount: transactionForm.amount, description: transactionForm.description,
        referenceNumber: transactionForm.referenceNumber || generateId(transactionForm.type === 'income' ? 'RV' : 'PV'),
        createdBy: user?.name || 'System',
        ...(transactionForm.partyType === 'customer' ? { customerId: transactionForm.partyId } : {}),
        ...(transactionForm.partyType === 'supplier' ? { supplierId: transactionForm.partyId } : {}),
      });
      dispatch({ type: 'SET_STATE', payload: result.updatedState });
      setShowTransactionModal(false);
      setTransactionForm({ accountId: '', type: 'income', amount: 0, description: '', referenceNumber: '', category: '', partyType: 'none', partyId: '' });
      toast.success(t('notifications.itemAdded'));
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Voucher could not be posted.'); }
  };

  const handleTransfer = () => {
    if (!transferForm.fromAccountId || !transferForm.toAccountId || transferForm.amount <= 0) return;
    if (transferForm.fromAccountId === transferForm.toAccountId) return;

    try {
      const fromAccount = branchAccounts.find(account => account.id === transferForm.fromAccountId);
      if (!fromAccount || !branchAccounts.some(account => account.id === transferForm.toAccountId)) throw new Error('Transfers must use accounts in the active branch.');
      if (fromAccount.balance < transferForm.amount) throw new Error(isRTL ? 'رصيد الحساب المحوَّل منه غير كافٍ.' : 'Insufficient balance in the source account.');
      const result = transferTreasuryFunds(state.data, { ...transferForm, referenceNumber: generateId('TV'), createdBy: user?.name || 'System' });
      dispatch({ type: 'SET_STATE', payload: result.updatedState });
      setShowTransferModal(false);
      setTransferForm({ fromAccountId: '', toAccountId: '', amount: 0, description: '' });
      toast.success(t('notifications.itemAdded'));
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Transfer could not be posted.'); }
  };

  const handleAddAccount = () => {
    if (!accountForm.name.trim() && !accountForm.nameAr.trim()) return;
    const newAccount: TreasuryAccount = {
      id: generateId('acc'),
      name: accountForm.name.trim() || accountForm.nameAr.trim(),
      nameAr: accountForm.nameAr.trim() || accountForm.name.trim(),
      type: accountForm.type,
      balance: round2(accountForm.openingBalance || 0),
      accountNumber: accountForm.accountNumber.trim() || undefined,
      bankName: accountForm.bankName.trim() || undefined,
      isActive: true,
      createdAt: new Date().toISOString(),
      branchId: activeBranchId,
    };
    try {
      dispatch({ type: 'SET_STATE', payload: createTreasuryAccountWithOpeningBalance(state.data, newAccount, user?.name || 'System') });
      setShowAccountModal(false);
      setAccountForm(emptyAccountForm);
      toast.success(t('notifications.itemAdded'));
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Account could not be created.'); }
  };

  const handleCloseShift = () => {
    try {
      dispatch({ type: 'SET_STATE', payload: closeTreasuryShift(state.data, { ...shiftForm, referenceNumber: shiftForm.referenceNumber || `SC-${Date.now()}`, createdBy: user?.name || 'System' }) });
      setShowShiftModal(false); toast.success('Treasury shift closed.');
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Shift could not be closed.'); }
  };
  const handleReopenShift = () => {
    try {
      dispatch({ type: 'SET_STATE', payload: reopenTreasuryShift(state.data, { ...reopenForm, referenceNumber: reopenForm.referenceNumber || `SR-${Date.now()}`, createdBy: user?.name || 'System', authorized: isOwner }) });
      setShowReopenModal(false); toast.success('Treasury shift reopened.');
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Shift could not be reopened.'); }
  };

  const totalIncome = round2(filteredTransactions.filter(t => TREASURY_INFLOW_TYPES.has(t.type)).reduce((sum, t) => sum + (t.amount ?? 0), 0));
  const totalExpense = round2(filteredTransactions.filter(t => isTreasuryOutflow(t.type)).reduce((sum, t) => sum + (t.amount ?? 0), 0));
  const totalTxPages = Math.max(1, Math.ceil(filteredTransactions.length / itemsPerPage));
  const safeTxPage = Math.min(currentPage, totalTxPages);
  const paginatedTransactions = filteredTransactions.slice((safeTxPage - 1) * itemsPerPage, safeTxPage * itemsPerPage);

  return (
    <div className="space-y-4">
      {branches.length > 0 && <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm">
        <label htmlFor="active-branch" className="text-muted-foreground">{isRTL ? 'الفرع النشط' : 'Active branch'}</label>
        <select id="active-branch" value={activeBranchId || ''} onChange={event => dispatch({ type: 'SET_ACTIVE_BRANCH', payload: { branchId: event.target.value || null, actorId: user?.id } })} className="min-w-40 rounded border border-border bg-background px-2 py-1">
          <option value="">{isRTL ? 'اختر فرعًا' : 'Select branch'}</option>
          {accessibleBranches.map(branch => <option key={branch.id} value={branch.id}>{isRTL ? branch.nameAr : branch.name}</option>)}
        </select>
      </div>}
      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-card rounded-xl border border-border p-5">
          <div className={`flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
            <div>
              <p className="text-xs text-muted-foreground uppercase tracking-wide">{t('treasury.balance')}</p>
              <p className="text-2xl font-bold text-foreground font-mono mt-1">{formatCurrency(totalBalance)}</p>
            </div>
            <div className="w-11 h-11 rounded-lg bg-primary/10 flex items-center justify-center">
              <Landmark size={22} className="text-primary" />
            </div>
          </div>
        </div>
        <div className="bg-card rounded-xl border border-border p-5">
          <div className={`flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
            <div>
              <p className="text-xs text-muted-foreground uppercase tracking-wide">{t('treasury.income')}</p>
              <p className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 font-mono mt-1">{formatCurrency(totalIncome)}</p>
            </div>
            <div className="w-11 h-11 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 flex items-center justify-center">
              <TrendingUp size={22} className="text-emerald-600 dark:text-emerald-400" />
            </div>
          </div>
        </div>
        <div className="bg-card rounded-xl border border-border p-5">
          <div className={`flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
            <div>
              <p className="text-xs text-muted-foreground uppercase tracking-wide">{t('treasury.expense')}</p>
              <p className="text-2xl font-bold text-red-600 dark:text-red-400 font-mono mt-1">{formatCurrency(totalExpense)}</p>
            </div>
            <div className="w-11 h-11 rounded-lg bg-red-50 dark:bg-red-950/50 flex items-center justify-center">
              <TrendingDown size={22} className="text-red-600 dark:text-red-400" />
            </div>
          </div>
        </div>
      </div>

      {/* Tabs + Toolbar */}
      <div className={`flex flex-wrap items-center gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
        <div className={`bg-card rounded-xl border border-border p-1 inline-flex ${isRTL ? 'flex-row-reverse' : ''}`}>
          {(['accounts', 'transactions', 'assets'] as const).map(v => (
            <button key={v} onClick={() => setView(v)} className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${view === v ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}`}>
              {t(`treasury.${v}`)}
            </button>
          ))}
        </div>
        <div className={`flex flex-wrap gap-2 ${isRTL ? 'mr-auto' : 'ml-auto'}`}>
          {can('treasury', 'create') && (
            <button onClick={() => setShowCashAuditModal(true)} className="flex items-center gap-1.5 px-3 py-2 border border-emerald-600 text-emerald-700 dark:text-emerald-400 rounded-lg text-sm hover:bg-emerald-50 dark:hover:bg-emerald-950/50 transition-colors">
              <TrendingUp size={14} /> {t('treasury.cashAudit')}
            </button>
          )}
          {can('treasury', 'create') && (
            <button onClick={() => { const accountId = treasuryAccounts.find(account => !isTreasuryAccountLocked(state.data, account.id))?.id || ''; setShiftForm({ accountId, countedBalance: treasuryAccounts.find(account => account.id === accountId)?.balance || 0, notes: '', referenceNumber: '' }); setShowShiftModal(true); }} className="flex items-center gap-1.5 px-3 py-2 border border-amber-600 text-amber-700 dark:text-amber-400 rounded-lg text-sm hover:bg-amber-50 dark:hover:bg-amber-950/50 transition-colors">
              <Vault size={14} /> Close shift
            </button>
          )}
          {isOwner && treasuryAccounts.some(account => isTreasuryAccountLocked(state.data, account.id)) && (
            <button onClick={() => { setReopenForm({ accountId: treasuryAccounts.find(account => isTreasuryAccountLocked(state.data, account.id))?.id || '', reason: '', referenceNumber: '' }); setShowReopenModal(true); }} className="flex items-center gap-1.5 px-3 py-2 border border-amber-600 text-amber-700 dark:text-amber-400 rounded-lg text-sm hover:bg-amber-50 dark:hover:bg-amber-950/50 transition-colors">
              <Vault size={14} /> Reopen shift
            </button>
          )}
          {can('treasury', 'create') && (
            <button onClick={() => setShowAccountModal(true)} className="flex items-center gap-1.5 px-3 py-2 border border-primary text-primary rounded-lg text-sm hover:bg-primary/10 transition-colors">
              <Plus size={14} /> {t('treasury.newAccount')}
            </button>
          )}
          {can('treasury', 'create') && (
            <button onClick={() => setShowTransferModal(true)} className="flex items-center gap-1.5 px-3 py-2 border border-primary text-primary rounded-lg text-sm hover:bg-primary/10 transition-colors">
              <ArrowRightLeft size={14} /> {t('treasury.transferFunds')}
            </button>
          )}
          {can('treasury', 'create') && (
            <button onClick={() => setShowTransactionModal(true)} className="flex items-center gap-1.5 px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90">
              <Plus size={16} /> {t('treasury.newTransaction')}
            </button>
          )}
        </div>
      </div>

      {/* Accounts View */}
      {view === 'accounts' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {branchAccounts.map(acc => (
            <div key={acc.id} className="bg-card rounded-xl border border-border p-5 hover:shadow-md transition-shadow">
              <div className={`flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                <div className={`flex items-center gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <div className={`w-10 h-10 rounded-lg flex items-center justify-center ${
                    acc.type === 'safe' ? 'bg-primary/10' : acc.type === 'bank' ? 'bg-indigo-50 dark:bg-indigo-950/50' : 'bg-emerald-50 dark:bg-emerald-950/50'
                  }`}>
                    {getAccountIcon(acc.type)}
                  </div>
                  <div>
                    <h4 className="font-medium text-foreground">{isRTL ? acc.nameAr : acc.name}</h4>
                    <p className="text-xs text-muted-foreground">{t(`treasury.${acc.type}`)}</p>
                  </div>
                </div>
                <span className={`text-lg font-bold font-mono ${acc.balance >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                  {formatCurrency(acc.balance)}
                </span>
              </div>
              {acc.accountNumber && (
                <div className="mt-3 pt-3 border-t border-border">
                  <p className="text-xs text-muted-foreground">{acc.bankName}</p>
                  <p className="text-xs font-mono text-foreground">{acc.accountNumber}</p>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Transactions View */}
      {view === 'transactions' && (
        <div className="bg-card rounded-xl border border-border overflow-hidden">
          <div className="p-4 border-b border-border">
            <div className="relative max-w-xs">
              <Search className={`absolute top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground/60 ${isRTL ? 'right-3' : 'left-3'}`} />
              <input type="text" value={searchQuery} onChange={e => { setSearchQuery(e.target.value); setCurrentPage(1); }} placeholder={t('common.search')} className={`w-full ${isRTL ? 'pr-9 pl-3' : 'pl-9 pr-3'} py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary`} />
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50">
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('treasury.date')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('treasury.reference')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('treasury.description')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('treasury.accountName')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('treasury.transactionType')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.amount')}</th>
              </tr></thead>
              <tbody className="divide-y divide-border">
                {paginatedTransactions.map(tr => (
                  <tr key={tr.id} className="hover:bg-muted/50 transition-colors">
                    <td className="px-4 py-3 text-muted-foreground">{tr.date}</td>
                    <td className="px-4 py-3 font-mono text-xs text-primary">{tr.referenceNumber}</td>
                    <td className="px-4 py-3">{tr.description}</td>
                    <td className="px-4 py-3 text-muted-foreground">{tr.accountName}</td>
                    <td className="px-4 py-3"><span className={`text-xs px-2 py-0.5 rounded-full ${TREASURY_INFLOW_TYPES.has(tr.type) ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400' : isTreasuryOutflow(tr.type) ? 'bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400' : 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400'}`}>{t(`treasury.${tr.type}`)}</span></td>
                    <td className={`px-4 py-3 font-mono font-medium ${TREASURY_INFLOW_TYPES.has(tr.type) ? 'text-emerald-600 dark:text-emerald-400' : isTreasuryOutflow(tr.type) ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`}>
                      {TREASURY_INFLOW_TYPES.has(tr.type) ? '+' : isTreasuryOutflow(tr.type) ? '-' : ''}{formatCurrency(tr.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {totalTxPages > 1 && (
            <div className={'px-4 py-3 border-t border-border flex items-center justify-center gap-2 ' + (isRTL ? 'flex-row-reverse' : '')}>
              <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={safeTxPage === 1} className='p-1 rounded hover:bg-accent disabled:opacity-30'>{isRTL ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}</button>
              <span className='text-xs text-muted-foreground px-2'>{safeTxPage} / {totalTxPages}</span>
              <button onClick={() => setCurrentPage(p => Math.min(totalTxPages, p + 1))} disabled={safeTxPage === totalTxPages} className='p-1 rounded hover:bg-accent disabled:opacity-30'>{isRTL ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}</button>
            </div>
          )}
        </div>
      )}

      {/* Fixed Assets View */}
      {view === 'assets' && (
        <div className="bg-card rounded-xl border border-border overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50">
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.name')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('hr.fields.category')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.purchase')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.annualDepreciation')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.accumulatedDepreciation')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.netBookValue')}</th>
              </tr></thead>
              <tbody className="divide-y divide-border">
                {state.data.fixedAssets.map(asset => (
                  <tr key={asset.id} className="hover:bg-muted/50 transition-colors">
                    <td className="px-4 py-3 font-medium text-foreground">{isRTL ? asset.nameAr : asset.name}</td>
                    <td className="px-4 py-3 text-muted-foreground">{asset.category}</td>
                    <td className="px-4 py-3 font-mono">{formatCurrency(asset.purchasePrice)}</td>
                    <td className="px-4 py-3 font-mono text-red-600 dark:text-red-400">{formatCurrency(asset.annualDepreciation)}</td>
                    <td className="px-4 py-3 font-mono">{formatCurrency(asset.accumulatedDepreciation)}</td>
                    <td className="px-4 py-3 font-mono font-medium text-emerald-600 dark:text-emerald-400">{formatCurrency(asset.netBookValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Transaction Modal */}
      {showTransactionModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-md">
            <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-lg font-semibold">{t('treasury.newTransaction')}</h3>
              <button onClick={() => setShowTransactionModal(false)} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.accountName')}</label>
                <select value={transactionForm.accountId} onChange={e => setTransactionForm({ ...transactionForm, accountId: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary bg-card">
                  <option value="">{t('common.select')}...</option>
                  {branchAccounts.map(a => <option key={a.id} value={a.id} disabled={isTreasuryAccountLocked(state.data, a.id)}>{isRTL ? a.nameAr : a.name}{isTreasuryAccountLocked(state.data, a.id) ? ' (closed)' : ''}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.transactionType')}</label>
                <div className="grid grid-cols-2 gap-2">
                  {(['income', 'expense'] as const).map(type => (
                    <button key={type} onClick={() => setTransactionForm({ ...transactionForm, type })} className={`py-2 rounded-lg text-sm font-medium border transition-colors ${transactionForm.type === type ? 'bg-primary text-primary-foreground border-primary' : 'border-border text-muted-foreground hover:bg-accent'}`}>
                      {t(`treasury.${type}`)}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.amount')}</label>
                <input type="number" value={transactionForm.amount} onChange={e => setTransactionForm({ ...transactionForm, amount: Number(e.target.value) })} min={0} step={0.01} className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono focus:ring-2 focus:ring-primary" />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">Settlement party (optional)</label>
                <select value={transactionForm.partyType} onChange={e => setTransactionForm({ ...transactionForm, partyType: e.target.value as 'none' | 'customer' | 'supplier', partyId: '' })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary bg-card">
                  <option value="none">No party — general ledger voucher</option>
                  <option value="customer" disabled={transactionForm.type !== 'income'}>Customer receipt</option>
                  <option value="supplier" disabled={transactionForm.type !== 'expense'}>Supplier payment</option>
                </select>
              </div>
              {transactionForm.partyType !== 'none' && (
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">{transactionForm.partyType === 'customer' ? 'Customer' : 'Supplier'}</label>
                  <select value={transactionForm.partyId} onChange={e => setTransactionForm({ ...transactionForm, partyId: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary bg-card">
                    <option value="">{t('common.select')}...</option>
                    {(transactionForm.partyType === 'customer' ? customers : suppliers).map(party => <option key={party.id} value={party.id}>{isRTL ? party.nameAr : party.name} ({formatCurrency(party.balance)})</option>)}
                  </select>
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.description')}</label>
                <input type="text" value={transactionForm.description} onChange={e => setTransactionForm({ ...transactionForm, description: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" />
              </div>
              <div><label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.reference')}</label><input value={transactionForm.referenceNumber} onChange={e => setTransactionForm({ ...transactionForm, referenceNumber: e.target.value })} placeholder="Auto-generated if empty" className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono focus:ring-2 focus:ring-primary" /></div>
              <div className={`flex justify-end gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button onClick={() => setShowTransactionModal(false)} className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground">{t('common.cancel')}</button>
                <button onClick={handleAddTransaction} disabled={!transactionForm.accountId || transactionForm.amount <= 0 || (transactionForm.partyType !== 'none' && !transactionForm.partyId)} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50">Post voucher</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Transfer Modal */}
      {showTransferModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-md">
            <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-lg font-semibold">{t('treasury.transferFunds')}</h3>
              <button onClick={() => setShowTransferModal(false)} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.transfer')} {t('common.from')}</label>
                  <select value={transferForm.fromAccountId} onChange={e => setTransferForm({ ...transferForm, fromAccountId: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary bg-card">
                    <option value="">{t('common.select')}...</option>
                    {branchAccounts.map(a => <option key={a.id} value={a.id}>{isRTL ? a.nameAr : a.name} ({formatCurrency(a.balance)})</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.transfer')} {t('common.to')}</label>
                  <select value={transferForm.toAccountId} onChange={e => setTransferForm({ ...transferForm, toAccountId: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary bg-card">
                    <option value="">{t('common.select')}...</option>
                    {branchAccounts.map(a => <option key={a.id} value={a.id}>{isRTL ? a.nameAr : a.name}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.amount')}</label>
                <input type="number" value={transferForm.amount} onChange={e => setTransferForm({ ...transferForm, amount: Number(e.target.value) })} min={0} step={0.01} className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono focus:ring-2 focus:ring-primary" />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.description')}</label>
                <input type="text" value={transferForm.description} onChange={e => setTransferForm({ ...transferForm, description: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" />
              </div>
              <div className={`flex justify-end gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button onClick={() => setShowTransferModal(false)} className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground">{t('common.cancel')}</button>
                <button onClick={handleTransfer} disabled={!transferForm.fromAccountId || !transferForm.toAccountId || transferForm.amount <= 0 || transferForm.fromAccountId === transferForm.toAccountId} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50">{t('common.save')}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* New Account Modal */}
      {showAccountModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-md">
            <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-lg font-semibold">{t('treasury.newAccount')}</h3>
              <button onClick={() => setShowAccountModal(false)} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.accountName')} (EN)</label>
                  <input type="text" value={accountForm.name} onChange={e => setAccountForm({ ...accountForm, name: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.accountName')} (AR)</label>
                  <input type="text" value={accountForm.nameAr} onChange={e => setAccountForm({ ...accountForm, nameAr: e.target.value })} dir="rtl" className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.accountType')}</label>
                <div className="grid grid-cols-3 gap-2">
                  {(['safe', 'bank', 'wallet'] as const).map(type => (
                    <button key={type} onClick={() => setAccountForm({ ...accountForm, type })} className={`py-2 rounded-lg text-sm font-medium border transition-colors ${accountForm.type === type ? 'bg-primary text-primary-foreground border-primary' : 'border-border text-muted-foreground hover:bg-accent'}`}>
                      {t(`treasury.${type}`)}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.openingBalance')}</label>
                <input type="number" min={0} value={accountForm.openingBalance} onChange={e => setAccountForm({ ...accountForm, openingBalance: Number(e.target.value) })} step={0.01} className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono focus:ring-2 focus:ring-primary" />
              </div>
              {accountForm.type === 'bank' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.bankName')}</label>
                    <input type="text" value={accountForm.bankName} onChange={e => setAccountForm({ ...accountForm, bankName: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.accountNumber')}</label>
                    <input type="text" value={accountForm.accountNumber} onChange={e => setAccountForm({ ...accountForm, accountNumber: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono focus:ring-2 focus:ring-primary" />
                  </div>
                </div>
              )}
              <div className={`flex justify-end gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button onClick={() => setShowAccountModal(false)} className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground">{t('common.cancel')}</button>
                <button onClick={handleAddAccount} disabled={!accountForm.name.trim() && !accountForm.nameAr.trim()} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50">{t('common.save')}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showShiftModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-md p-5 space-y-4">
            <div className={`flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}><h3 className="text-lg font-semibold">Close treasury shift</h3><button onClick={() => setShowShiftModal(false)} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button></div>
            <p className="text-sm text-muted-foreground">Closing requires a matching count and locks this account until an owner reopens it.</p>
            <select value={shiftForm.accountId} onChange={e => { const account = treasuryAccounts.find(candidate => candidate.id === e.target.value); setShiftForm({ ...shiftForm, accountId: e.target.value, countedBalance: account?.balance || 0 }); }} className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card">
              <option value="">{t('common.select')}...</option>{treasuryAccounts.filter(account => !isTreasuryAccountLocked(state.data, account.id)).map(account => <option key={account.id} value={account.id}>{isRTL ? account.nameAr : account.name} ({formatCurrency(account.balance)})</option>)}
            </select>
            <input type="number" min={0} step={0.01} value={shiftForm.countedBalance} onChange={e => setShiftForm({ ...shiftForm, countedBalance: Number(e.target.value) })} aria-label="Counted balance" className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono" />
            <input value={shiftForm.notes} onChange={e => setShiftForm({ ...shiftForm, notes: e.target.value })} placeholder="Closing notes" className="w-full px-3 py-2 border border-border rounded-lg text-sm" />
            <div className="flex justify-end gap-3"><button onClick={() => setShowShiftModal(false)} className="px-4 py-2 border border-border rounded-lg text-sm">{t('common.cancel')}</button><button onClick={handleCloseShift} disabled={!shiftForm.accountId} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm disabled:opacity-50">Close shift</button></div>
          </div>
        </div>
      )}

      {showReopenModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-md p-5 space-y-4">
            <div className={`flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}><h3 className="text-lg font-semibold">Reopen treasury shift</h3><button onClick={() => setShowReopenModal(false)} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button></div>
            <p className="text-sm text-muted-foreground">Owner authorization is recorded in the audit trail.</p>
            <select value={reopenForm.accountId} onChange={e => setReopenForm({ ...reopenForm, accountId: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card">
              {treasuryAccounts.filter(account => isTreasuryAccountLocked(state.data, account.id)).map(account => <option key={account.id} value={account.id}>{isRTL ? account.nameAr : account.name}</option>)}
            </select>
            <input value={reopenForm.reason} onChange={e => setReopenForm({ ...reopenForm, reason: e.target.value })} placeholder="Authorization reason" className="w-full px-3 py-2 border border-border rounded-lg text-sm" />
            <div className="flex justify-end gap-3"><button onClick={() => setShowReopenModal(false)} className="px-4 py-2 border border-border rounded-lg text-sm">{t('common.cancel')}</button><button onClick={handleReopenShift} disabled={!reopenForm.accountId || !reopenForm.reason.trim()} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm disabled:opacity-50">Reopen</button></div>
          </div>
        </div>
      )}

      {/* Cash Audit Modal */}
      <CashAuditModal isOpen={showCashAuditModal} onClose={() => setShowCashAuditModal(false)} />
    </div>
  );
}
