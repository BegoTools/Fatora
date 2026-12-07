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
import { closeTreasuryShift, createTreasuryAccountWithOpeningBalance, isTreasuryAccountLocked, isTreasuryOutflow, postEquityVoucher, postPartyVoucher, reopenTreasuryShift, transferTreasuryFunds } from '@/services/treasuryControls';
import { awaitLatestCloudSync } from '@/db';
import type { FixedAsset } from '@/types';

export function Treasury() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, readOnly } = useApp();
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
    accountId: '', type: 'income' as 'income' | 'expense' | 'owner_capital' | 'owner_drawing', amount: 0,
    description: '', referenceNumber: '', category: '', partyType: 'none' as 'none' | 'customer' | 'supplier', partyId: '',
  });
  const [shiftForm, setShiftForm] = useState({ accountId: '', countedBalance: 0, notes: '', referenceNumber: '' });
  const [reopenForm, setReopenForm] = useState({ accountId: '', reason: '', referenceNumber: '' });

  const [transferForm, setTransferForm] = useState({
    fromAccountId: '', toAccountId: '', amount: 0, description: '',
  });
  const [showAssetModal, setShowAssetModal] = useState(false);
  const [assetForm, setAssetForm] = useState({
    name: '',
    nameAr: '',
    category: 'Equipment',
    purchaseDate: new Date().toISOString().split('T')[0],
    purchasePrice: 0,
    salvageValue: 0,
    usefulLife: 5,
  });

  const formatCurrency = (val: number) => `${round2(val || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;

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
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      result = result.filter(t =>
        t.description.toLowerCase().includes(q) ||
        t.referenceNumber.toLowerCase().includes(q)
      );
    }
    return result.slice().sort((a, b) => (b.createdAt || b.date).localeCompare(a.createdAt || a.date));
  }, [transactions, searchQuery, activeBranchId]);

  const handleAddTransaction = async () => {
    if (readOnly) {
      toast.warning(isRTL ? 'التطبيق في وضع القراءة فقط.' : 'Application is in read-only mode.');
      return;
    }
    try {
      const account = branchAccounts.find(candidate => candidate.id === transactionForm.accountId);
      if (!account) throw new Error(isRTL ? 'اختر حساب خزينة في الفرع النشط.' : 'Choose a treasury account in the active branch.');
      if ((transactionForm.type === 'expense' || transactionForm.type === 'owner_drawing') && account.balance < round2(transactionForm.amount)) {
        throw new Error(isRTL ? 'رصيد الخزينة أو الحساب غير كافٍ لتنفيذ الصرف.' : 'Insufficient balance in the selected treasury account.');
      }
      const isEquity = transactionForm.type === 'owner_capital' || transactionForm.type === 'owner_drawing';
      const result = isEquity
        ? postEquityVoucher(state.data, {
            kind: transactionForm.type === 'owner_capital' ? 'owner_capital' : 'owner_drawing',
            accountId: transactionForm.accountId,
            amount: transactionForm.amount,
            description: transactionForm.description,
            referenceNumber: transactionForm.referenceNumber || generateId(transactionForm.type === 'owner_capital' ? 'CAP' : 'DRW'),
            createdBy: user?.name || 'System',
          })
        : postPartyVoucher(state.data, {
            kind: transactionForm.type === 'income' ? 'receipt' : 'payment',
            accountId: transactionForm.accountId,
            amount: transactionForm.amount,
            description: transactionForm.description,
            referenceNumber: transactionForm.referenceNumber || generateId(transactionForm.type === 'income' ? 'RV' : 'PV'),
            createdBy: user?.name || 'System',
            ...(transactionForm.partyType === 'customer' ? { customerId: transactionForm.partyId } : {}),
            ...(transactionForm.partyType === 'supplier' ? { supplierId: transactionForm.partyId } : {}),
          });
      dispatch({ type: 'COMMIT_STATE', payload: result.updatedState });
      const persist = await awaitLatestCloudSync();
      setShowTransactionModal(false);
      setTransactionForm({ accountId: '', type: 'income', amount: 0, description: '', referenceNumber: '', category: '', partyType: 'none', partyId: '' });
      if (persist.conflict) {
        toast.error(isRTL ? 'تعارض في المزامنة — تم الحفظ محليًا فقط. اضغط حل التعارض.' : 'Sync conflict — saved locally only. Resolve conflict to sync.');
      } else if (!persist.cloudOk) {
        toast.warning(isRTL ? 'تم ترحيل السند محليًا وسيتم رفعه عند عودة الاتصال.' : 'Voucher posted locally; pending cloud sync.');
      } else {
        toast.success(isRTL ? 'تم ترحيل وحفظ السند بنجاح.' : 'Voucher posted and saved.');
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Voucher could not be posted.'); }
  };

  const handleTransfer = async () => {
    if (readOnly) {
      toast.warning(isRTL ? 'التطبيق في وضع القراءة فقط.' : 'Application is in read-only mode.');
      return;
    }
    if (!transferForm.fromAccountId || !transferForm.toAccountId || transferForm.amount <= 0) return;
    if (transferForm.fromAccountId === transferForm.toAccountId) return;

    try {
      const fromAccount = branchAccounts.find(account => account.id === transferForm.fromAccountId);
      if (!fromAccount || !branchAccounts.some(account => account.id === transferForm.toAccountId)) throw new Error('Transfers must use accounts in the active branch.');
      if (fromAccount.balance < round2(transferForm.amount)) throw new Error(isRTL ? 'رصيد الحساب المحوَّل منه غير كافٍ.' : 'Insufficient balance in the source account.');
      const result = transferTreasuryFunds(state.data, { ...transferForm, referenceNumber: generateId('TV'), createdBy: user?.name || 'System' });
      dispatch({ type: 'COMMIT_STATE', payload: result.updatedState });
      const persist = await awaitLatestCloudSync();
      setShowTransferModal(false);
      setTransferForm({ fromAccountId: '', toAccountId: '', amount: 0, description: '' });
      if (persist.conflict) {
        toast.error(isRTL ? 'تعارض في المزامنة — تم التحويل محليًا فقط.' : 'Sync conflict — transfer saved locally only.');
      } else if (!persist.cloudOk) {
        toast.warning(isRTL ? 'تم التحويل محليًا وفي انتظار المزامنة السحابية.' : 'Transfer saved locally; pending cloud sync.');
      } else {
        toast.success(isRTL ? 'تم تنفيذ التحويل وحفظه بنجاح.' : 'Funds transferred and saved.');
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Transfer could not be posted.'); }
  };

  const handleAddAccount = async () => {
    if (readOnly) {
      toast.warning(isRTL ? 'التطبيق في وضع القراءة فقط.' : 'Application is in read-only mode.');
      return;
    }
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
      const nextState = createTreasuryAccountWithOpeningBalance(state.data, newAccount, user?.name || 'System');
      dispatch({ type: 'COMMIT_STATE', payload: nextState });
      const persist = await awaitLatestCloudSync();
      setShowAccountModal(false);
      setAccountForm(emptyAccountForm);
      if (persist.conflict) {
        toast.error(isRTL ? 'تعارض في المزامنة — تم إنشاء الحساب محليًا فقط.' : 'Sync conflict — account saved locally only.');
      } else if (persist.cloudOk) {
        toast.success(isRTL ? 'تم إنشاء حساب الخزينة وحفظه.' : 'Treasury account created and saved.');
      } else {
        toast.warning(isRTL ? 'تم إنشاء الحساب محليًا وفي انتظار المزامنة.' : 'Account created locally; pending cloud sync.');
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Account could not be created.'); }
  };

  const handleCloseShift = async () => {
    if (readOnly) {
      toast.warning(isRTL ? 'التطبيق في وضع القراءة فقط.' : 'Application is in read-only mode.');
      return;
    }
    try {
      const nextState = closeTreasuryShift(state.data, { ...shiftForm, referenceNumber: shiftForm.referenceNumber || `SC-${Date.now()}`, createdBy: user?.name || 'System' });
      dispatch({ type: 'COMMIT_STATE', payload: nextState });
      const persist = await awaitLatestCloudSync();
      setShowShiftModal(false);
      if (persist.conflict) {
        toast.error(isRTL ? 'تعارض في المزامنة — تم إغلاق الوردية محليًا فقط.' : 'Sync conflict — shift closed locally only.');
      } else if (!persist.cloudOk) {
        toast.warning(isRTL ? 'تم إغلاق الوردية محليًا وفي انتظار المزامنة.' : 'Treasury shift closed locally; pending cloud sync.');
      } else {
        toast.success(isRTL ? 'تم إغلاق الوردية بنجاح.' : 'Treasury shift closed.');
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Shift could not be closed.'); }
  };
  const handleReopenShift = async () => {
    if (readOnly) {
      toast.warning(isRTL ? 'التطبيق في وضع القراءة فقط.' : 'Application is in read-only mode.');
      return;
    }
    try {
      const nextState = reopenTreasuryShift(state.data, { ...reopenForm, referenceNumber: reopenForm.referenceNumber || `SR-${Date.now()}`, createdBy: user?.name || 'System', authorized: isOwner });
      dispatch({ type: 'COMMIT_STATE', payload: nextState });
      const persist = await awaitLatestCloudSync();
      setShowReopenModal(false);
      if (persist.conflict) {
        toast.error(isRTL ? 'تعارض في المزامنة — تم إعادة فتح الوردية محليًا فقط.' : 'Sync conflict — shift reopened locally only.');
      } else if (!persist.cloudOk) {
        toast.warning(isRTL ? 'تم إعادة فتح الوردية محليًا وفي انتظار المزامنة.' : 'Treasury shift reopened locally; pending cloud sync.');
      } else {
        toast.success(isRTL ? 'تم إعادة فتح الوردية.' : 'Treasury shift reopened.');
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Shift could not be reopened.'); }
  };

  const handleAddFixedAsset = () => {
    const cleanName = assetForm.name.trim() || assetForm.nameAr.trim();
    if (!cleanName) {
      toast.error(isRTL ? 'أدخل اسم الأصل الثابت' : 'Asset name is required');
      return;
    }
    if (!Number.isFinite(assetForm.purchasePrice) || assetForm.purchasePrice <= 0) {
      toast.error(isRTL ? 'أدخل قيمة شراء موجبة للأصل' : 'Purchase price must be greater than zero');
      return;
    }
    if (!Number.isFinite(assetForm.usefulLife) || assetForm.usefulLife <= 0) {
      toast.error(isRTL ? 'العمر الإنتاجي يجب أن يكون أكبر من صفر' : 'Useful life must be greater than zero');
      return;
    }
    const maxDep = Math.max(0, round2(assetForm.purchasePrice - (assetForm.salvageValue || 0)));
    const annualDepreciation = round2(maxDep / assetForm.usefulLife);
    const asset: FixedAsset = {
      id: generateId('asset'),
      name: cleanName,
      nameAr: assetForm.nameAr.trim() || cleanName,
      category: assetForm.category.trim() || 'Equipment',
      purchaseDate: assetForm.purchaseDate,
      purchasePrice: round2(assetForm.purchasePrice),
      salvageValue: round2(Math.max(0, assetForm.salvageValue || 0)),
      usefulLife: assetForm.usefulLife,
      depreciationMethod: 'straight_line',
      annualDepreciation,
      accumulatedDepreciation: 0,
      netBookValue: round2(assetForm.purchasePrice),
      isActive: true,
    };
    dispatch({ type: 'ADD_FIXED_ASSET', payload: asset });
    setShowAssetModal(false);
    setAssetForm({
      name: '',
      nameAr: '',
      category: 'Equipment',
      purchaseDate: new Date().toISOString().split('T')[0],
      purchasePrice: 0,
      salvageValue: 0,
      usefulLife: 5,
    });
    toast.success(isRTL ? 'تمت إضافة الأصل الثابت بنجاح' : 'Fixed asset added successfully');
  };

  // M2: Exclude internal transfers, owner capital injections, opening balances, and owner drawings from Income/Expense KPIs.
  const isEquityOrOpening = (tr: { type: string; category?: string }) =>
    tr.type === 'opening_balance'
    || tr.type === 'drawing'
    || tr.category === 'Owner Capital'
    || tr.category === 'Owner Drawing'
    || tr.category === 'Opening Balance';
  const isCashInflowKpi = (tr: { type: string; category?: string }) => !isEquityOrOpening(tr) && (tr.type === 'income' || tr.type === 'loan');
  const isCashOutflowKpi = (tr: { type: string; category?: string }) => !isEquityOrOpening(tr) && (tr.type === 'expense' || tr.type === 'tax');
  const isLedgerInflow = (type: string) => type === 'income' || type === 'transfer_in' || type === 'opening_balance' || type === 'loan';
  const totalIncome = round2(filteredTransactions.filter(isCashInflowKpi).reduce((sum, t) => sum + (t.amount ?? 0), 0));
  const totalExpense = round2(filteredTransactions.filter(isCashOutflowKpi).reduce((sum, t) => sum + (t.amount ?? 0), 0));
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
                    <td className="px-4 py-3"><span className={`text-xs px-2 py-0.5 rounded-full ${isEquityOrOpening(tr) ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400' : isCashInflowKpi(tr) || tr.type === 'transfer_in' ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400' : isCashOutflowKpi(tr) || tr.type === 'transfer_out' ? 'bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400' : 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400'}`}>{tr.type === 'opening_balance' ? (isRTL ? 'رأس مال / افتتاحي' : (tr.category || 'Capital')) : tr.type === 'drawing' ? (isRTL ? 'مسحوبات المالك' : 'Owner Drawing') : t(`treasury.${tr.type}`)}</span></td>
                    <td className={`px-4 py-3 font-mono font-medium ${isEquityOrOpening(tr) ? 'text-indigo-600 dark:text-indigo-400' : isLedgerInflow(tr.type) ? 'text-emerald-600 dark:text-emerald-400' : isTreasuryOutflow(tr.type) ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`}>
                      {isLedgerInflow(tr.type) ? '+' : isTreasuryOutflow(tr.type) ? '-' : ''}{formatCurrency(tr.amount)}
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
          {can('treasury', 'create') && (
            <div className={`p-3 border-b border-border flex ${isRTL ? 'justify-start' : 'justify-end'}`}>
              <button onClick={() => setShowAssetModal(true)} className="flex items-center gap-1.5 px-3 py-1.5 bg-primary text-primary-foreground rounded-lg text-xs font-medium hover:bg-primary/90">
                <Plus size={14} /> {isRTL ? 'إضافة أصل ثابت' : 'Add Fixed Asset'}
              </button>
            </div>
          )}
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
                  {([
                    { id: 'income', label: t('treasury.income') },
                    { id: 'expense', label: t('treasury.expense') },
                    { id: 'owner_capital', label: isRTL ? 'رأس مال المالك' : 'Owner Capital' },
                    { id: 'owner_drawing', label: isRTL ? 'مسحوبات المالك' : 'Owner Drawing' },
                  ] as const).map(opt => (
                    <button key={opt.id} onClick={() => setTransactionForm({ ...transactionForm, type: opt.id, ...(opt.id === 'owner_capital' || opt.id === 'owner_drawing' ? { partyType: 'none', partyId: '' } : {}) })} className={`py-2 rounded-lg text-sm font-medium border transition-colors ${transactionForm.type === opt.id ? 'bg-primary text-primary-foreground border-primary' : 'border-border text-muted-foreground hover:bg-accent'}`}>
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.amount')}</label>
                <input type="number" value={transactionForm.amount} onChange={e => setTransactionForm({ ...transactionForm, amount: Number(e.target.value) })} min={0} step={0.01} className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono focus:ring-2 focus:ring-primary" />
              </div>
              {transactionForm.type !== 'owner_capital' && transactionForm.type !== 'owner_drawing' && (
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'الطرف (اختياري)' : 'Settlement party (optional)'}</label>
                  <select value={transactionForm.partyType} onChange={e => setTransactionForm({ ...transactionForm, partyType: e.target.value as 'none' | 'customer' | 'supplier', partyId: '' })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary bg-card">
                    <option value="none">{isRTL ? 'بدون طرف — سند عام' : 'No party — general ledger voucher'}</option>
                    <option value="customer" disabled={transactionForm.type !== 'income'}>{isRTL ? 'تحصيل من عميل' : 'Customer receipt'}</option>
                    <option value="supplier" disabled={transactionForm.type !== 'expense'}>{isRTL ? 'سداد لمورد' : 'Supplier payment'}</option>
                  </select>
                </div>
              )}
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
                <button onClick={() => void handleAddTransaction()} disabled={!transactionForm.accountId || transactionForm.amount <= 0 || (transactionForm.partyType !== 'none' && !transactionForm.partyId)} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50">Post voucher</button>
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
                <button onClick={() => void handleTransfer()} disabled={!transferForm.fromAccountId || !transferForm.toAccountId || transferForm.amount <= 0 || transferForm.fromAccountId === transferForm.toAccountId} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50">{t('common.save')}</button>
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
                <button onClick={() => void handleAddAccount()} disabled={!accountForm.name.trim() && !accountForm.nameAr.trim()} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50">{t('common.save')}</button>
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
            <div className="flex justify-end gap-3"><button onClick={() => setShowShiftModal(false)} className="px-4 py-2 border border-border rounded-lg text-sm">{t('common.cancel')}</button><button onClick={() => void handleCloseShift()} disabled={!shiftForm.accountId} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm disabled:opacity-50">Close shift</button></div>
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
            <div className="flex justify-end gap-3"><button onClick={() => setShowReopenModal(false)} className="px-4 py-2 border border-border rounded-lg text-sm">{t('common.cancel')}</button><button onClick={() => void handleReopenShift()} disabled={!reopenForm.accountId || !reopenForm.reason.trim()} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm disabled:opacity-50">Reopen</button></div>
          </div>
        </div>
      )}

      {/* Add Fixed Asset Modal */}
      {showAssetModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-md p-5 space-y-4">
            <div className={`flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-lg font-semibold">{isRTL ? 'إضافة أصل ثابت' : 'Add Fixed Asset'}</h3>
              <button onClick={() => setShowAssetModal(false)} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button>
            </div>
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-muted-foreground mb-1">{t('common.name')} EN</label>
                  <input value={assetForm.name} onChange={e => setAssetForm({ ...assetForm, name: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg bg-card" />
                </div>
                <div>
                  <label className="block text-xs text-muted-foreground mb-1">{t('common.name')} AR</label>
                  <input value={assetForm.nameAr} onChange={e => setAssetForm({ ...assetForm, nameAr: e.target.value })} dir="rtl" className="w-full px-3 py-2 border border-border rounded-lg bg-card" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-muted-foreground mb-1">{t('hr.fields.category')}</label>
                  <input value={assetForm.category} onChange={e => setAssetForm({ ...assetForm, category: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg bg-card" />
                </div>
                <div>
                  <label className="block text-xs text-muted-foreground mb-1">{t('common.date')}</label>
                  <input type="date" value={assetForm.purchaseDate} onChange={e => setAssetForm({ ...assetForm, purchaseDate: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg bg-card" />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs text-muted-foreground mb-1">{isRTL ? 'سعر الشراء' : 'Purchase Price'}</label>
                  <input type="number" min={0} step={0.01} value={assetForm.purchasePrice} onChange={e => setAssetForm({ ...assetForm, purchasePrice: Number(e.target.value) })} className="w-full px-3 py-2 border border-border rounded-lg font-mono bg-card" />
                </div>
                <div>
                  <label className="block text-xs text-muted-foreground mb-1">{isRTL ? 'قيمة الخردة' : 'Salvage Value'}</label>
                  <input type="number" min={0} step={0.01} value={assetForm.salvageValue} onChange={e => setAssetForm({ ...assetForm, salvageValue: Number(e.target.value) })} className="w-full px-3 py-2 border border-border rounded-lg font-mono bg-card" />
                </div>
                <div>
                  <label className="block text-xs text-muted-foreground mb-1">{isRTL ? 'العمر (سنوات)' : 'Life (Years)'}</label>
                  <input type="number" min={1} step={1} value={assetForm.usefulLife} onChange={e => setAssetForm({ ...assetForm, usefulLife: Number(e.target.value) })} className="w-full px-3 py-2 border border-border rounded-lg font-mono bg-card" />
                </div>
              </div>
              <div className={`flex justify-end gap-2 pt-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button onClick={() => setShowAssetModal(false)} className="px-4 py-2 border border-border rounded-lg text-sm">{t('common.cancel')}</button>
                <button onClick={handleAddFixedAsset} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90">{t('common.save')}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Cash Audit Modal */}
      <CashAuditModal isOpen={showCashAuditModal} onClose={() => setShowCashAuditModal(false)} />
    </div>
  );
}
