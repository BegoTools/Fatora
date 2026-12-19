import { displayLocale } from '@/lib/displayLocale';
import { businessDay } from '@/services/reporting';
import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Plus, Search, ArrowRightLeft, TrendingUp, TrendingDown, Landmark, Wallet, Vault, ChevronLeft, ChevronRight, Lock } from 'lucide-react';

import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { generateId } from '@/db';
import { round2 } from '@/services/tax';
import { CashAuditModal } from '@/components/cashAudit/CashAuditModal';
import type { TreasuryAccount } from '@/types';
import { closeTreasuryShift, createTreasuryAccountWithOpeningBalance, isTreasuryAccountLocked, isTreasuryOutflow, nextVoucherReference, postEquityVoucher, postPartyVoucher, reopenTreasuryShift, transferTreasuryFunds } from '@/services/treasuryControls';
import { formatDisplayReference } from '@/services/idAndNumbering';
import { awaitLatestCloudSync } from '@/db';
import type { FixedAsset } from '@/types';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { StateFeedback } from '@/components/ui/StateFeedback';
import { CodeToken } from '@/components/ui/CodeToken';
import { Button } from '@/components/ui/button';
import { ModalShell } from '@/components/ui/ModalShell';

export function Treasury() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, tryCommit, readOnly, mandatoryUpdateLock } = useApp();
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
    purchaseDate: businessDay(state.data),
    purchasePrice: 0,
    salvageValue: 0,
    usefulLife: 5,
  });

  const formatCurrency = (val: number) => `${round2(val || 0).toLocaleString(displayLocale(isRTL), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;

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
        t.referenceNumber.toLowerCase().includes(q) ||
        formatDisplayReference(t.referenceNumber).toLowerCase().includes(q)
      );
    }
    return result.slice().sort((a, b) => (b.createdAt || b.date).localeCompare(a.createdAt || a.date));
  }, [transactions, searchQuery, activeBranchId]);

  const guardWritable = (): boolean => {
    if (!readOnly && !mandatoryUpdateLock) return true;
    if (mandatoryUpdateLock) {
      toast.error(
        isRTL
          ? 'لم يتم حفظ التغييرات: يلزم تثبيت التحديث الإجباري أولاً (وضع القراءة فقط).'
          : 'Changes were not saved: a mandatory update is required (read-only mode).',
        { id: 'read-only-write-blocked', duration: 6500 },
      );
      return false;
    }
    toast.error(
      isRTL
        ? 'لم يتم حفظ التغييرات: يلزم التحقق من الترخيص (وضع القراءة فقط).'
        : 'Changes were not saved: license verification is required (read-only mode).',
      {
        id: 'read-only-write-blocked',
        duration: 6500,
        action: {
          label: isRTL ? 'إعادة التحقق' : 'Retry Verification',
          onClick: () => {
            window.dispatchEvent(new CustomEvent('license-retry-verification'));
          },
        },
      },
    );
    return false;
  };

  const handleAddTransaction = async () => {
    if (!guardWritable()) return;
    try {
      const account = branchAccounts.find(candidate => candidate.id === transactionForm.accountId);
      if (!account) throw new Error(isRTL ? 'اختر حساب خزينة في الفرع النشط.' : 'Choose a treasury account in the active branch.');
      if ((transactionForm.type === 'expense' || transactionForm.type === 'owner_drawing') && account.balance < round2(transactionForm.amount)) {
        throw new Error(isRTL ? 'رصيد الخزينة أو الحساب غير كافٍ لتنفيذ الصرف.' : 'Insufficient balance in the selected treasury account.');
      }
      const isEquity = transactionForm.type === 'owner_capital' || transactionForm.type === 'owner_drawing';
      const refPrefix = isEquity
        ? (transactionForm.type === 'owner_capital' ? 'CAP' : 'DRW')
        : (transactionForm.type === 'income' ? 'RV' : 'PV');
      const refNum = transactionForm.referenceNumber.trim() || nextVoucherReference(state.data, refPrefix);
      if (isEquity) {
        const payload = {
          kind: (transactionForm.type === 'owner_capital' ? 'owner_capital' : 'owner_drawing') as 'owner_capital' | 'owner_drawing',
          accountId: transactionForm.accountId,
          amount: transactionForm.amount,
          description: transactionForm.description,
          referenceNumber: refNum,
          createdBy: user?.name || 'System',
        };
        postEquityVoucher(state.data, payload);
        if (!can('treasury', 'create') || !tryCommit({ type: 'TREASURY_EQUITY_VOUCHER', payload })) return;
      } else {
        const payload = {
          kind: (transactionForm.type === 'income' ? 'receipt' : 'payment') as 'receipt' | 'payment',
          accountId: transactionForm.accountId,
          amount: transactionForm.amount,
          description: transactionForm.description,
          referenceNumber: refNum,
          createdBy: user?.name || 'System',
          ...(transactionForm.partyType === 'customer' ? { customerId: transactionForm.partyId } : {}),
          ...(transactionForm.partyType === 'supplier' ? { supplierId: transactionForm.partyId } : {}),
        };
        postPartyVoucher(state.data, payload);
        if (!can('treasury', 'create') || !tryCommit({ type: 'TREASURY_PARTY_VOUCHER', payload })) return;
      }
      const persist = await awaitLatestCloudSync();
      setShowTransactionModal(false);
      setTransactionForm({ accountId: '', type: 'income', amount: 0, description: '', referenceNumber: '', category: '', partyType: 'none', partyId: '' });
      if (!persist.localOk) {
        toast.error(isRTL ? 'تعذر تأكيد الحفظ. لا تكرر العملية. استخدم إعادة الحفظ.' : 'Save unverified. Use Retry save before continuing.');
      } else if (persist.conflict) {
        toast.error(isRTL ? 'تعارض في المزامنة — تم الحفظ محليًا فقط. اضغط حل التعارض.' : 'Sync conflict — saved locally only. Resolve conflict to sync.');
      } else if (!persist.cloudOk) {
        toast.warning(isRTL ? 'تم ترحيل السند محليًا وسيتم رفعه عند عودة الاتصال.' : 'Voucher posted locally; pending cloud sync.');
      } else {
        toast.success(isRTL ? 'تم ترحيل وحفظ السند بنجاح.' : 'Voucher posted and saved.');
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Voucher could not be posted.'); }
  };

  const handleTransfer = async () => {
    if (!guardWritable()) return;
    if (!transferForm.fromAccountId || !transferForm.toAccountId || transferForm.amount <= 0) return;
    if (transferForm.fromAccountId === transferForm.toAccountId) return;

    try {
      const fromAccount = branchAccounts.find(account => account.id === transferForm.fromAccountId);
      if (!fromAccount || !branchAccounts.some(account => account.id === transferForm.toAccountId)) throw new Error('Transfers must use accounts in the active branch.');
      if (fromAccount.balance < round2(transferForm.amount)) throw new Error(isRTL ? 'رصيد الحساب المحوَّل منه غير كافٍ.' : 'Insufficient balance in the source account.');
      const payload = { ...transferForm, createdBy: user?.name || 'System' };
      transferTreasuryFunds(state.data, payload);
      if (!can('treasury', 'create') || !tryCommit({ type: 'TREASURY_TRANSFER', payload })) return;
      const persist = await awaitLatestCloudSync();
      setShowTransferModal(false);
      setTransferForm({ fromAccountId: '', toAccountId: '', amount: 0, description: '' });
      if (!persist.localOk) {
        toast.error(isRTL ? 'تعذر تأكيد الحفظ. لا تكرر العملية. استخدم إعادة الحفظ.' : 'Save unverified. Use Retry save before continuing.');
      } else if (persist.conflict) {
        toast.error(isRTL ? 'تعارض في المزامنة — تم التحويل محليًا فقط.' : 'Sync conflict — transfer saved locally only.');
      } else if (!persist.cloudOk) {
        toast.warning(isRTL ? 'تم التحويل محليًا وفي انتظار المزامنة السحابية.' : 'Transfer saved locally; pending cloud sync.');
      } else {
        toast.success(isRTL ? 'تم تنفيذ التحويل وحفظه بنجاح.' : 'Funds transferred and saved.');
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Transfer could not be posted.'); }
  };

  const handleAddAccount = async () => {
    if (!guardWritable()) return;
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
      const createdBy = user?.name || 'System';
      createTreasuryAccountWithOpeningBalance(state.data, newAccount, createdBy);
      if (!can('treasury', 'create') || !tryCommit({ type: 'TREASURY_CREATE_ACCOUNT', payload: { account: newAccount, createdBy } })) return;
      const persist = await awaitLatestCloudSync();
      setShowAccountModal(false);
      setAccountForm(emptyAccountForm);
      if (!persist.localOk) {
        toast.error(isRTL ? 'تعذر تأكيد الحفظ. لا تكرر العملية. استخدم إعادة الحفظ.' : 'Save unverified. Use Retry save before continuing.');
      } else if (persist.conflict) {
        toast.error(isRTL ? 'تعارض في المزامنة — تم إنشاء الحساب محليًا فقط.' : 'Sync conflict — account saved locally only.');
      } else if (persist.cloudOk) {
        toast.success(isRTL ? 'تم إنشاء حساب الخزينة وحفظه.' : 'Treasury account created and saved.');
      } else {
        toast.warning(isRTL ? 'تم إنشاء الحساب محليًا وفي انتظار المزامنة.' : 'Account created locally; pending cloud sync.');
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Account could not be created.'); }
  };

  const handleCloseShift = async () => {
    if (!guardWritable()) return;
    try {
      const payload = { ...shiftForm, referenceNumber: shiftForm.referenceNumber.trim() || nextVoucherReference(state.data, 'SC'), createdBy: user?.name || 'System' };
      closeTreasuryShift(state.data, payload);
      if (!can('treasury', 'create') || !tryCommit({ type: 'TREASURY_CLOSE_SHIFT', payload })) return;
      const persist = await awaitLatestCloudSync();
      setShowShiftModal(false);
      if (!persist.localOk) {
        toast.error(isRTL ? 'تعذر تأكيد الحفظ. لا تكرر العملية. استخدم إعادة الحفظ.' : 'Save unverified. Use Retry save before continuing.');
      } else if (persist.conflict) {
        toast.error(isRTL ? 'تعارض في المزامنة — تم إغلاق الوردية محليًا فقط.' : 'Sync conflict — shift closed locally only.');
      } else if (!persist.cloudOk) {
        toast.warning(isRTL ? 'تم إغلاق الوردية محليًا وفي انتظار المزامنة.' : 'Treasury shift closed locally; pending cloud sync.');
      } else {
        toast.success(isRTL ? 'تم إغلاق الوردية بنجاح.' : 'Treasury shift closed.');
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Shift could not be closed.'); }
  };
  const handleReopenShift = async () => {
    if (!guardWritable()) return;
    try {
      const payload = { ...reopenForm, referenceNumber: reopenForm.referenceNumber.trim() || nextVoucherReference(state.data, 'SR'), createdBy: user?.name || 'System' };
      reopenTreasuryShift(state.data, { ...payload, authorized: isOwner });
      if (!isOwner || !can('treasury', 'edit') || !tryCommit({ type: 'TREASURY_REOPEN_SHIFT', payload })) return;
      const persist = await awaitLatestCloudSync();
      setShowReopenModal(false);
      if (!persist.localOk) {
        toast.error(isRTL ? 'تعذر تأكيد الحفظ. لا تكرر العملية. استخدم إعادة الحفظ.' : 'Save unverified. Use Retry save before continuing.');
      } else if (persist.conflict) {
        toast.error(isRTL ? 'تعارض في المزامنة — تم إعادة فتح الوردية محليًا فقط.' : 'Sync conflict — shift reopened locally only.');
      } else if (!persist.cloudOk) {
        toast.warning(isRTL ? 'تم إعادة فتح الوردية محليًا وفي انتظار المزامنة.' : 'Treasury shift reopened locally; pending cloud sync.');
      } else {
        toast.success(isRTL ? 'تم إعادة فتح الوردية.' : 'Treasury shift reopened.');
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Shift could not be reopened.'); }
  };

  const handleAddFixedAsset = () => {
    if (!guardWritable()) return;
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
    if (!can('treasury', 'create') || !tryCommit({ type: 'ADD_FIXED_ASSET', payload: asset })) return;
    setShowAssetModal(false);
    setAssetForm({
      name: '',
      nameAr: '',
      category: 'Equipment',
      purchaseDate: businessDay(state.data),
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

  const inputClassName =
    'w-full px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30';

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('nav.treasury')}
        subtitle={
          isRTL
            ? 'إدارة الخزائن والحسابات البنكية، التحويلات، الورديات، والأصول الثابتة'
            : 'Manage safes, bank accounts, fund transfers, shift locks, and fixed assets'
        }
        actions={
          <div className="flex flex-wrap items-center gap-2 max-w-full">
            {can('treasury', 'create') && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowCashAuditModal(true)}
                className="gap-1.5 border-emerald-500/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10"
              >
                <TrendingUp size={14} />
                <span>{t('treasury.cashAudit')}</span>
              </Button>
            )}
            {can('treasury', 'create') && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const accountId = treasuryAccounts.find(account => !isTreasuryAccountLocked(state.data, account.id))?.id || '';
                  setShiftForm({ accountId, countedBalance: treasuryAccounts.find(account => account.id === accountId)?.balance || 0, notes: '', referenceNumber: '' });
                  setShowShiftModal(true);
                }}
                className="gap-1.5 border-amber-500/40 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10"
              >
                <Vault size={14} />
                <span>{isRTL ? 'إغلاق الوردية' : 'Close shift'}</span>
              </Button>
            )}
            {isOwner && treasuryAccounts.some(account => isTreasuryAccountLocked(state.data, account.id)) && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setReopenForm({ accountId: treasuryAccounts.find(account => isTreasuryAccountLocked(state.data, account.id))?.id || '', reason: '', referenceNumber: '' });
                  setShowReopenModal(true);
                }}
                className="gap-1.5 border-amber-500/40 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10"
              >
                <Vault size={14} />
                <span>{isRTL ? 'إعادة فتح الوردية' : 'Reopen shift'}</span>
              </Button>
            )}
            {can('treasury', 'create') && (
              <Button variant="outline" size="sm" onClick={() => setShowAccountModal(true)} className="gap-1.5 border-primary/40 text-primary hover:bg-primary/10">
                <Plus size={14} />
                <span>{t('treasury.newAccount')}</span>
              </Button>
            )}
            {can('treasury', 'create') && (
              <Button variant="outline" size="sm" onClick={() => setShowTransferModal(true)} className="gap-1.5 border-primary/40 text-primary hover:bg-primary/10">
                <ArrowRightLeft size={14} />
                <span>{t('treasury.transferFunds')}</span>
              </Button>
            )}
            {can('treasury', 'create') && (
              <Button size="sm" onClick={() => setShowTransactionModal(true)} className="gap-1.5">
                <Plus size={15} />
                <span>{t('treasury.newTransaction')}</span>
              </Button>
            )}
          </div>
        }
      />

      {branches.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2 text-xs">
          <label htmlFor="active-branch" className="font-medium text-muted-foreground whitespace-nowrap">
            {isRTL ? 'الفرع النشط' : 'Active branch'}
          </label>
          <select
            id="active-branch"
            value={activeBranchId || ''}
            onChange={event => dispatch({ type: 'SET_ACTIVE_BRANCH', payload: { branchId: event.target.value || null, actorId: user?.id } })}
            className="min-w-40 rounded-lg border border-border bg-card text-foreground px-2.5 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
          >
            <option value="">{isRTL ? 'اختر فرعًا' : 'Select branch'}</option>
            {accessibleBranches.map(branch => (
              <option key={branch.id} value={branch.id}>
                {isRTL ? branch.nameAr : branch.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard
          title={t('treasury.balance')}
          value={<bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(totalBalance)}</bdi>}
          icon={<Landmark size={18} />}
          iconTone="primary"
          meta={
            isRTL
              ? `${branchAccounts.length} حساب في الفرع`
              : `${branchAccounts.length} branch account(s)`
          }
        />
        <StatCard
          title={t('treasury.income')}
          value={<bdi dir="ltr" className="bidi-isolate font-mono text-emerald-600 dark:text-emerald-400">{formatCurrency(totalIncome)}</bdi>}
          icon={<TrendingUp size={18} />}
          iconTone="success"
        />
        <StatCard
          title={t('treasury.expense')}
          value={<bdi dir="ltr" className="bidi-isolate font-mono text-destructive">{formatCurrency(totalExpense)}</bdi>}
          icon={<TrendingDown size={18} />}
          iconTone="error"
        />
      </div>

      {/* Tabs + Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="bg-surface-container-low rounded-xl border border-border/70 p-1 inline-flex gap-1">
          {(['accounts', 'transactions', 'assets'] as const).map(v => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                view === v
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground hover:bg-card'
              }`}
            >
              {t(`treasury.${v}`)}
            </button>
          ))}
        </div>
        {view === 'transactions' && (
          <div className="relative w-full sm:w-72">
            <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              placeholder={t('common.search')}
              className={`${inputClassName} ps-9`}
            />
          </div>
        )}
      </div>

      {/* Accounts View */}
      {view === 'accounts' && (
        branchAccounts.length === 0 ? (
          <div className="bg-card rounded-xl border border-border">
            <StateFeedback
              state="empty"
              title={isRTL ? 'لا توجد حسابات خزينة في هذا الفرع' : 'No treasury accounts in this branch'}
              actionLabel={can('treasury', 'create') ? t('treasury.newAccount') : undefined}
              onAction={can('treasury', 'create') ? () => setShowAccountModal(true) : undefined}
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {branchAccounts.map(acc => {
              const locked = isTreasuryAccountLocked(state.data, acc.id);
              return (
                <div key={acc.id} className="bg-card rounded-xl border border-border p-5 hover:shadow-md transition-shadow">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${
                          acc.type === 'safe'
                            ? 'bg-primary/10 text-primary'
                            : acc.type === 'bank'
                              ? 'bg-secondary-container text-on-secondary-container'
                              : 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {getAccountIcon(acc.type)}
                      </div>
                      <div className="min-w-0">
                        <h4 className="font-semibold text-foreground truncate">{isRTL ? acc.nameAr : acc.name}</h4>
                        <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                          <span className="text-xs text-muted-foreground">{t(`treasury.${acc.type}`)}</span>
                          {locked && (
                            <StatusBadge
                              tone="warning"
                              icon={<Lock size={11} />}
                              label={isRTL ? 'مغلقة' : 'Closed'}
                            />
                          )}
                        </div>
                      </div>
                    </div>
                    <bdi
                      dir="ltr"
                      className={`bidi-isolate text-lg font-bold font-mono shrink-0 ${
                        acc.balance >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'
                      }`}
                    >
                      {formatCurrency(acc.balance)}
                    </bdi>
                  </div>
                  {acc.accountNumber && (
                    <div className="mt-3 pt-3 border-t border-border flex items-center justify-between gap-2 text-xs">
                      <span className="text-muted-foreground truncate">{acc.bankName}</span>
                      <CodeToken>{acc.accountNumber}</CodeToken>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )
      )}

      {/* Transactions View */}
      {view === 'transactions' && (
        <div className="bg-card rounded-xl border border-border overflow-hidden">
          {paginatedTransactions.length === 0 ? (
            <StateFeedback
              state={searchQuery.trim() ? 'no-results' : 'empty'}
              title={
                searchQuery.trim()
                  ? isRTL
                    ? 'لا توجد حركات مطابقة'
                    : 'No matching transactions'
                  : isRTL
                    ? 'لا توجد حركات خزينة مسجلة'
                    : 'No treasury transactions recorded'
              }
              actionLabel={searchQuery.trim() ? (isRTL ? 'مسح البحث' : 'Clear search') : undefined}
              onAction={searchQuery.trim() ? () => setSearchQuery('') : undefined}
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-surface-container-low border-b border-border">
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('treasury.date')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('treasury.reference')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('treasury.description')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('treasury.accountName')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('treasury.transactionType')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-end">{t('common.amount')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {paginatedTransactions.map(tr => {
                      const typeLabel =
                        tr.type === 'opening_balance'
                          ? isRTL
                            ? 'رأس مال / افتتاحي'
                            : tr.category || 'Capital'
                          : tr.type === 'drawing'
                            ? isRTL
                              ? 'مسحوبات المالك'
                              : 'Owner Drawing'
                            : t(`treasury.${tr.type}`);
                      const typeTone = isEquityOrOpening(tr)
                        ? 'pending'
                        : isCashInflowKpi(tr) || tr.type === 'transfer_in'
                          ? 'success'
                          : isCashOutflowKpi(tr) || tr.type === 'transfer_out'
                            ? 'error'
                            : 'warning';
                      return (
                        <tr key={tr.id} className="hover:bg-surface-container-low transition-colors">
                          <td className="px-4 py-3 text-muted-foreground font-mono text-xs whitespace-nowrap">
                            <bdi dir="ltr" className="bidi-isolate">{tr.date}</bdi>
                          </td>
                          <td className="px-4 py-3">
                            <span title={tr.referenceNumber}>
                              <CodeToken className="text-primary">{formatDisplayReference(tr.referenceNumber)}</CodeToken>
                            </span>
                          </td>
                          <td className="px-4 py-3">{tr.description}</td>
                          <td className="px-4 py-3 text-muted-foreground">{tr.accountName}</td>
                          <td className="px-4 py-3">
                            <StatusBadge tone={typeTone} label={typeLabel} />
                          </td>
                          <td
                            className={`px-4 py-3 font-mono font-medium text-end ${
                              isEquityOrOpening(tr)
                                ? 'text-primary'
                                : isLedgerInflow(tr.type)
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : isTreasuryOutflow(tr.type)
                                    ? 'text-destructive'
                                    : 'text-amber-600 dark:text-amber-400'
                            }`}
                          >
                            <bdi dir="ltr" className="bidi-isolate">
                              {isLedgerInflow(tr.type) ? '+' : isTreasuryOutflow(tr.type) ? '-' : ''}
                              {formatCurrency(tr.amount)}
                            </bdi>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {totalTxPages > 1 && (
                <div className="px-4 py-3 border-t border-border flex items-center justify-center gap-2">
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                    disabled={safeTxPage === 1}
                    aria-label={isRTL ? 'الصفحة السابقة' : 'Previous page'}
                  >
                    {isRTL ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
                  </Button>
                  <span className="text-xs font-mono text-muted-foreground px-2">
                    <bdi dir="ltr" className="bidi-isolate">
                      {safeTxPage} / {totalTxPages}
                    </bdi>
                  </span>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setCurrentPage(p => Math.min(totalTxPages, p + 1))}
                    disabled={safeTxPage === totalTxPages}
                    aria-label={isRTL ? 'الصفحة التالية' : 'Next page'}
                  >
                    {isRTL ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Fixed Assets View */}
      {view === 'assets' && (
        <div className="bg-card rounded-xl border border-border overflow-hidden">
          {can('treasury', 'create') && (
            <div className="p-3 border-b border-border flex justify-end">
              <Button size="sm" onClick={() => setShowAssetModal(true)} className="gap-1.5">
                <Plus size={14} />
                <span>{isRTL ? 'إضافة أصل ثابت' : 'Add Fixed Asset'}</span>
              </Button>
            </div>
          )}
          {state.data.fixedAssets.length === 0 ? (
            <StateFeedback
              state="empty"
              title={isRTL ? 'لا توجد أصول ثابتة مسجلة' : 'No fixed assets registered'}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-surface-container-low border-b border-border">
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.name')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.fields.category')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.purchase')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.annualDepreciation')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.accumulatedDepreciation')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.netBookValue')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {state.data.fixedAssets.map(asset => (
                    <tr key={asset.id} className="hover:bg-surface-container-low transition-colors">
                      <td className="px-4 py-3 font-medium text-foreground">{isRTL ? asset.nameAr : asset.name}</td>
                      <td className="px-4 py-3 text-muted-foreground">{asset.category}</td>
                      <td className="px-4 py-3 font-mono"><bdi dir="ltr" className="bidi-isolate">{formatCurrency(asset.purchasePrice)}</bdi></td>
                      <td className="px-4 py-3 font-mono text-destructive"><bdi dir="ltr" className="bidi-isolate">{formatCurrency(asset.annualDepreciation)}</bdi></td>
                      <td className="px-4 py-3 font-mono"><bdi dir="ltr" className="bidi-isolate">{formatCurrency(asset.accumulatedDepreciation)}</bdi></td>
                      <td className="px-4 py-3 font-mono font-medium text-emerald-600 dark:text-emerald-400"><bdi dir="ltr" className="bidi-isolate">{formatCurrency(asset.netBookValue)}</bdi></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Transaction Modal */}
      {showTransactionModal && (
        <ModalShell
          open
          onClose={() => setShowTransactionModal(false)}
          size="md"
          title={t('treasury.newTransaction')}
          icon={<Landmark size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowTransactionModal(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                onClick={() => void handleAddTransaction()}
                disabled={!transactionForm.accountId || transactionForm.amount <= 0 || (transactionForm.partyType !== 'none' && !transactionForm.partyId)}
              >
                {isRTL ? 'ترحيل السند' : 'Post voucher'}
              </Button>
            </div>
          }
        >
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.accountName')}</label>
              <select value={transactionForm.accountId} onChange={e => setTransactionForm({ ...transactionForm, accountId: e.target.value })} className={inputClassName}>
                <option value="">{t('common.select')}...</option>
                {branchAccounts.map(a => (
                  <option key={a.id} value={a.id} disabled={isTreasuryAccountLocked(state.data, a.id)}>
                    {isRTL ? a.nameAr : a.name}
                    {isTreasuryAccountLocked(state.data, a.id) ? (isRTL ? ' (مغلقة)' : ' (closed)') : ''}
                  </option>
                ))}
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
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      setTransactionForm({
                        ...transactionForm,
                        type: opt.id,
                        ...(opt.id === 'owner_capital' || opt.id === 'owner_drawing' ? { partyType: 'none', partyId: '' } : {}),
                      })
                    }
                    className={`py-2 rounded-lg text-sm font-medium border transition-colors ${
                      transactionForm.type === opt.id
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'border-border text-muted-foreground hover:bg-surface-container-low'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.amount')}</label>
              <input
                type="number"
                value={transactionForm.amount}
                onChange={e => setTransactionForm({ ...transactionForm, amount: Number(e.target.value) })}
                min={0}
                step={0.01}
                className={`${inputClassName} font-mono`}
              />
            </div>
            {transactionForm.type !== 'owner_capital' && transactionForm.type !== 'owner_drawing' && (
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'الطرف (اختياري)' : 'Settlement party (optional)'}</label>
                <select
                  value={transactionForm.partyType}
                  onChange={e => setTransactionForm({ ...transactionForm, partyType: e.target.value as 'none' | 'customer' | 'supplier', partyId: '' })}
                  className={inputClassName}
                >
                  <option value="none">{isRTL ? 'بدون طرف — سند عام' : 'No party — general ledger voucher'}</option>
                  <option value="customer" disabled={transactionForm.type !== 'income'}>{isRTL ? 'تحصيل من عميل' : 'Customer receipt'}</option>
                  <option value="supplier" disabled={transactionForm.type !== 'expense'}>{isRTL ? 'سداد لمورد' : 'Supplier payment'}</option>
                </select>
              </div>
            )}
            {transactionForm.partyType !== 'none' && (
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  {transactionForm.partyType === 'customer' ? t('common.customer') : t('common.supplier')}
                </label>
                <select value={transactionForm.partyId} onChange={e => setTransactionForm({ ...transactionForm, partyId: e.target.value })} className={inputClassName}>
                  <option value="">{t('common.select')}...</option>
                  {(transactionForm.partyType === 'customer' ? customers : suppliers).map(party => (
                    <option key={party.id} value={party.id}>
                      {isRTL ? party.nameAr : party.name} ({formatCurrency(party.balance)})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.description')}</label>
              <input type="text" value={transactionForm.description} onChange={e => setTransactionForm({ ...transactionForm, description: e.target.value })} className={inputClassName} />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.reference')}</label>
              <input
                value={transactionForm.referenceNumber}
                onChange={e => setTransactionForm({ ...transactionForm, referenceNumber: e.target.value })}
                placeholder={isRTL ? 'تلقائي إذا تُرك فارغاً' : 'Auto-generated if empty'}
                className={`${inputClassName} font-mono`}
              />
            </div>
          </div>
        </ModalShell>
      )}

      {/* Transfer Modal */}
      {showTransferModal && (
        <ModalShell
          open
          onClose={() => setShowTransferModal(false)}
          size="md"
          title={t('treasury.transferFunds')}
          icon={<ArrowRightLeft size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowTransferModal(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                onClick={() => void handleTransfer()}
                disabled={!transferForm.fromAccountId || !transferForm.toAccountId || transferForm.amount <= 0 || transferForm.fromAccountId === transferForm.toAccountId}
              >
                {t('common.save')}
              </Button>
            </div>
          }
        >
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.transfer')} {t('common.from')}</label>
                <select value={transferForm.fromAccountId} onChange={e => setTransferForm({ ...transferForm, fromAccountId: e.target.value })} className={inputClassName}>
                  <option value="">{t('common.select')}...</option>
                  {branchAccounts.map(a => <option key={a.id} value={a.id}>{isRTL ? a.nameAr : a.name} ({formatCurrency(a.balance)})</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.transfer')} {t('common.to')}</label>
                <select value={transferForm.toAccountId} onChange={e => setTransferForm({ ...transferForm, toAccountId: e.target.value })} className={inputClassName}>
                  <option value="">{t('common.select')}...</option>
                  {branchAccounts.map(a => <option key={a.id} value={a.id}>{isRTL ? a.nameAr : a.name}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.amount')}</label>
              <input type="number" value={transferForm.amount} onChange={e => setTransferForm({ ...transferForm, amount: Number(e.target.value) })} min={0} step={0.01} className={`${inputClassName} font-mono`} />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.description')}</label>
              <input type="text" value={transferForm.description} onChange={e => setTransferForm({ ...transferForm, description: e.target.value })} className={inputClassName} />
            </div>
          </div>
        </ModalShell>
      )}

      {/* New Account Modal */}
      {showAccountModal && (
        <ModalShell
          open
          onClose={() => setShowAccountModal(false)}
          size="md"
          title={t('treasury.newAccount')}
          icon={<Landmark size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowAccountModal(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                onClick={() => void handleAddAccount()}
                disabled={!accountForm.name.trim() && !accountForm.nameAr.trim()}
              >
                {t('common.save')}
              </Button>
            </div>
          }
        >
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.accountName')} (EN)</label>
                <input type="text" value={accountForm.name} onChange={e => setAccountForm({ ...accountForm, name: e.target.value })} className={inputClassName} />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.accountName')} (AR)</label>
                <input type="text" value={accountForm.nameAr} onChange={e => setAccountForm({ ...accountForm, nameAr: e.target.value })} dir="rtl" className={inputClassName} />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.accountType')}</label>
              <div className="grid grid-cols-3 gap-2">
                {(['safe', 'bank', 'wallet'] as const).map(type => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => setAccountForm({ ...accountForm, type })}
                    className={`py-2 rounded-lg text-sm font-medium border transition-colors ${
                      accountForm.type === type
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'border-border text-muted-foreground hover:bg-surface-container-low'
                    }`}
                  >
                    {t(`treasury.${type}`)}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.openingBalance')}</label>
              <input type="number" min={0} value={accountForm.openingBalance} onChange={e => setAccountForm({ ...accountForm, openingBalance: Number(e.target.value) })} step={0.01} className={`${inputClassName} font-mono`} />
            </div>
            {accountForm.type === 'bank' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.bankName')}</label>
                  <input type="text" value={accountForm.bankName} onChange={e => setAccountForm({ ...accountForm, bankName: e.target.value })} className={inputClassName} />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">{t('treasury.accountNumber')}</label>
                  <input type="text" value={accountForm.accountNumber} onChange={e => setAccountForm({ ...accountForm, accountNumber: e.target.value })} className={`${inputClassName} font-mono`} />
                </div>
              </div>
            )}
          </div>
        </ModalShell>
      )}

      {showShiftModal && (
        <ModalShell
          open
          onClose={() => setShowShiftModal(false)}
          size="md"
          title={isRTL ? 'إغلاق وردية الخزينة' : 'Close treasury shift'}
          icon={<Vault size={18} className="text-amber-600 dark:text-amber-400" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowShiftModal(false)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={() => void handleCloseShift()} disabled={!shiftForm.accountId}>
                {isRTL ? 'إغلاق الوردية' : 'Close shift'}
              </Button>
            </div>
          }
        >
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {isRTL
                ? 'يتطلب الإغلاق مطابقة الرصيد المعدود، ويقفل هذا الحساب حتى يعيد المالك فتحه.'
                : 'Closing requires a matching count and locks this account until an owner reopens it.'}
            </p>
            <select
              value={shiftForm.accountId}
              onChange={e => {
                const account = treasuryAccounts.find(candidate => candidate.id === e.target.value);
                setShiftForm({ ...shiftForm, accountId: e.target.value, countedBalance: account?.balance || 0 });
              }}
              className={inputClassName}
            >
              <option value="">{t('common.select')}...</option>
              {treasuryAccounts.filter(account => !isTreasuryAccountLocked(state.data, account.id)).map(account => (
                <option key={account.id} value={account.id}>
                  {isRTL ? account.nameAr : account.name} ({formatCurrency(account.balance)})
                </option>
              ))}
            </select>
            <input
              type="number"
              min={0}
              step={0.01}
              value={shiftForm.countedBalance}
              onChange={e => setShiftForm({ ...shiftForm, countedBalance: Number(e.target.value) })}
              aria-label={isRTL ? 'الرصيد المعدود' : 'Counted balance'}
              className={`${inputClassName} font-mono`}
            />
            <input
              value={shiftForm.notes}
              onChange={e => setShiftForm({ ...shiftForm, notes: e.target.value })}
              placeholder={isRTL ? 'ملاحظات الإغلاق' : 'Closing notes'}
              className={inputClassName}
            />
          </div>
        </ModalShell>
      )}

      {showReopenModal && (
        <ModalShell
          open
          onClose={() => setShowReopenModal(false)}
          size="md"
          title={isRTL ? 'إعادة فتح وردية الخزينة' : 'Reopen treasury shift'}
          icon={<Vault size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowReopenModal(false)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={() => void handleReopenShift()} disabled={!reopenForm.accountId || !reopenForm.reason.trim()}>
                {isRTL ? 'إعادة الفتح' : 'Reopen'}
              </Button>
            </div>
          }
        >
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {isRTL ? 'يتم تسجيل تفويض المالك في سجل المراجعة.' : 'Owner authorization is recorded in the audit trail.'}
            </p>
            <select value={reopenForm.accountId} onChange={e => setReopenForm({ ...reopenForm, accountId: e.target.value })} className={inputClassName}>
              {treasuryAccounts.filter(account => isTreasuryAccountLocked(state.data, account.id)).map(account => (
                <option key={account.id} value={account.id}>
                  {isRTL ? account.nameAr : account.name}
                </option>
              ))}
            </select>
            <input
              value={reopenForm.reason}
              onChange={e => setReopenForm({ ...reopenForm, reason: e.target.value })}
              placeholder={isRTL ? 'سبب التفويض' : 'Authorization reason'}
              className={inputClassName}
            />
          </div>
        </ModalShell>
      )}

      {/* Add Fixed Asset Modal */}
      {showAssetModal && (
        <ModalShell
          open
          onClose={() => setShowAssetModal(false)}
          size="md"
          title={isRTL ? 'إضافة أصل ثابت' : 'Add Fixed Asset'}
          icon={<Landmark size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowAssetModal(false)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={handleAddFixedAsset}>
                {t('common.save')}
              </Button>
            </div>
          }
        >
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('common.name')} EN</label>
                <input value={assetForm.name} onChange={e => setAssetForm({ ...assetForm, name: e.target.value })} className={inputClassName} />
              </div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('common.name')} AR</label>
                <input value={assetForm.nameAr} onChange={e => setAssetForm({ ...assetForm, nameAr: e.target.value })} dir="rtl" className={inputClassName} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('hr.fields.category')}</label>
                <input value={assetForm.category} onChange={e => setAssetForm({ ...assetForm, category: e.target.value })} className={inputClassName} />
              </div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('common.date')}</label>
                <input type="date" value={assetForm.purchaseDate} onChange={e => setAssetForm({ ...assetForm, purchaseDate: e.target.value })} className={`${inputClassName} font-mono`} />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{isRTL ? 'سعر الشراء' : 'Purchase Price'}</label>
                <input type="number" min={0} step={0.01} value={assetForm.purchasePrice} onChange={e => setAssetForm({ ...assetForm, purchasePrice: Number(e.target.value) })} className={`${inputClassName} font-mono`} />
              </div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{isRTL ? 'قيمة الخردة' : 'Salvage Value'}</label>
                <input type="number" min={0} step={0.01} value={assetForm.salvageValue} onChange={e => setAssetForm({ ...assetForm, salvageValue: Number(e.target.value) })} className={`${inputClassName} font-mono`} />
              </div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{isRTL ? 'العمر (سنوات)' : 'Life (Years)'}</label>
                <input type="number" min={1} step={1} value={assetForm.usefulLife} onChange={e => setAssetForm({ ...assetForm, usefulLife: Number(e.target.value) })} className={`${inputClassName} font-mono`} />
              </div>
            </div>
          </div>
        </ModalShell>
      )}

      {/* Cash Audit Modal */}
      <CashAuditModal isOpen={showCashAuditModal} onClose={() => setShowCashAuditModal(false)} />
    </div>
  );
}
