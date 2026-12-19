import { displayLocale } from '@/lib/displayLocale';
import { useState, useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Plus, Search, Pencil, Trash2, Wallet, FileText, ArrowLeft, ArrowRight, Eye, Download, Printer, Users } from 'lucide-react';
import { hasCustomerReferences, useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { generateId, awaitLatestCloudSync } from '@/db';
import type { Customer, AuditLogEntry, CustomerAdjustment, SaleInvoice } from '@/types';
import { InvoiceView } from '@/components/invoice/InvoiceView';
import { exportCustomerStatement } from '@/services/exportReports';
import { printReport } from '@/services/reportPrint';
import { buildCustomerStatement } from '@/services/customerStatement';
import { inDateRange, isPosted } from '@/services/reporting';
import { postPartyVoucher } from '@/services/treasuryControls';
import { round2 } from '@/lib/money';
import { isValidEmail, isValidPhone } from '@/lib/validation';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { StateFeedback } from '@/components/ui/StateFeedback';
import { CodeToken } from '@/components/ui/CodeToken';
import { Button } from '@/components/ui/button';
import { ModalShell } from '@/components/ui/ModalShell';

const emptyForm = { name: '', nameAr: '', phone: '', email: '', address: '', creditLimit: 0, notes: '' };
const inp = 'w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground';

export function Customers() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, tryCommit, readOnly } = useApp();
  const { user, can } = useAuth();
  const canAdjustCustomerBalance = can('customers', 'edit');
  const { customers, salesInvoices, returns = [], exchanges = [], creditDebitNotes = [], customerTransactions = [], treasuryAccounts } = state.data;

  const [search, setSearch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [adjustTarget, setAdjustTarget] = useState<Customer | null>(null);
  const [adjustAmount, setAdjustAmount] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [accountId, setAccountId] = useState<string | null>(null);
  const [viewInvoice, setViewInvoice] = useState<SaleInvoice | null>(null);
  const [statementFrom, setStatementFrom] = useState('');
  const [statementTo, setStatementTo] = useState('');
  const [receiptTarget, setReceiptTarget] = useState<Customer | null>(null);
  const [receiptForm, setReceiptForm] = useState({ accountId: '', amount: 0, referenceNumber: '', description: '' });

  const formatCurrency = (val: number) => `${(val || 0).toLocaleString(displayLocale(isRTL), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;

  const stats = (id: string) => {
    const invs = salesInvoices.filter(inv => inv.customerId === id && isPosted(inv));
    const rets = returns.filter(r => r.customerId === id);
    const exchs = exchanges.filter(e => e.customerId === id);
    const custNotes = creditDebitNotes.filter(n => n.partyType === 'customer' && n.partyId === id && n.settlementMode !== 'cash');
    const netPurchases = round2(
      invs.reduce((s, i) => s + (i.total || 0), 0)
      - rets.reduce((s, r) => s + (r.total || 0), 0)
      + exchs.reduce((s, e) => s + (e.priceDifference || 0), 0)
      + custNotes.reduce((s, n) => s + ((n.totalInclTax ?? n.amount ?? 0) * (n.direction === 'debit' ? 1 : -1)), 0),
    );
    const totalPayments = round2(
      invs.reduce((s, i) => s + (i.paid || 0), 0)
      - rets.reduce((s, r) => s + (r.refund || 0), 0)
      + exchs.reduce((s, e) => s + (e.paid || 0), 0)
      + customerTransactions
          .filter(transaction => transaction.customerId === id && transaction.type === 'payment' && transaction.direction === 'credit')
          .reduce((sum, transaction) => sum + transaction.amount, 0),
    );
    const lastPurchase = invs.reduce<string | null>((last, i) => (!last || i.createdAt > last ? i.createdAt : last), null);
    return { count: invs.length, totalPurchases: netPurchases, totalPayments, lastPurchase };
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(c =>
      c.name.toLowerCase().includes(q) ||
      c.nameAr.toLowerCase().includes(q) ||
      c.phone.includes(q) ||
      (c.email || '').toLowerCase().includes(q),
    );
  }, [customers, search]);

  const openAdd = () => { setEditing(null); setForm(emptyForm); setShowModal(true); };
  const openEdit = (c: Customer) => {
    setEditing(c);
    setForm({ name: c.name, nameAr: c.nameAr, phone: c.phone, email: c.email, address: c.address, creditLimit: c.creditLimit || 0, notes: c.notes || '' });
    setShowModal(true);
  };

  const saveCustomer = () => {
    if (!form.name.trim()) {
      toast.error(isRTL ? 'أدخل اسم العميل' : 'Customer name is required');
      return;
    }
    if (!isValidPhone(form.phone)) {
      toast.error(isRTL ? 'رقم الهاتف غير صالح' : 'Please enter a valid phone number');
      return;
    }
    if (!isValidEmail(form.email)) {
      toast.error(isRTL ? 'صيغة البريد الإلكتروني غير صالحة' : 'Please enter a valid email address');
      return;
    }
    if (editing) {
      const updated: Customer = {
        ...editing,
        name: form.name.trim(),
        nameAr: form.nameAr.trim() || form.name.trim(),
        phone: form.phone.trim(),
        email: form.email.trim(),
        address: form.address.trim(),
        creditLimit: Number(form.creditLimit) || 0,
        notes: form.notes.trim(),
        updatedAt: new Date().toISOString(),
      };
      if (!dispatch({ type: 'UPDATE_CUSTOMER', payload: updated })) return;
      const audit: AuditLogEntry = {
        id: generateId('audit'), action: 'customer.update', entityType: 'Customer', entityId: editing.id,
        description: `Edit Customer: ${updated.name}`,
        before: JSON.stringify(editing),
        after: JSON.stringify(updated),
        createdAt: new Date().toISOString(), createdBy: user?.name || 'System',
      };
      dispatch({ type: 'ADD_AUDIT_LOG', payload: audit });
    } else {
      const created: Customer = {
        id: generateId('cust'),
        name: form.name.trim(),
        nameAr: form.nameAr.trim() || form.name.trim(),
        phone: form.phone.trim(),
        email: form.email.trim(),
        address: form.address.trim(),
        creditLimit: Number(form.creditLimit) || 0,
        notes: form.notes.trim(),
        balance: 0,
        isActive: true,
        createdAt: new Date().toISOString(),
      };
      if (!dispatch({ type: 'ADD_CUSTOMER', payload: created })) return;
    }
    setShowModal(false);
  };

  const deleteCustomer = (c: Customer) => {
    if (hasCustomerReferences(state.data, c.id)) {
      toast.warning(t('notifications.cannotDeleteLinkedRecord'));
      return;
    }
    if (!window.confirm(t('customers.confirmDelete'))) return;
    if (!dispatch({ type: 'DELETE_CUSTOMER', payload: c.id })) return;
    const audit: AuditLogEntry = {
      id: generateId('audit'), action: 'customer.delete', entityType: 'Customer', entityId: c.id,
      description: `${t('customers.deleteCustomer')}: ${c.name}`, before: JSON.stringify(c),
      createdAt: new Date().toISOString(), createdBy: user?.name || 'System',
    };
    dispatch({ type: 'ADD_AUDIT_LOG', payload: audit });
  };

  const saveAdjustment = () => {
    if (!adjustTarget) return;
    if (!canAdjustCustomerBalance) return;
    const amount = Number(adjustAmount);
    if (!amount || !adjustReason.trim()) return;
    const adj: CustomerAdjustment = {
      id: generateId('adj'), customerId: adjustTarget.id, amount,
      reason: adjustReason.trim(), createdAt: new Date().toISOString(), createdBy: user?.name || 'System',
    };
    if (!dispatch({ type: 'ADD_CUSTOMER_ADJUSTMENT', payload: adj })) return;
    const audit: AuditLogEntry = {
      id: generateId('audit'), action: 'customer.balance_adjust', entityType: 'Customer', entityId: adjustTarget.id,
      description: `${t('customers.adjustBalance')}: ${adjustTarget.name} (${amount > 0 ? '+' : ''}${amount}) — ${adjustReason.trim()}`,
      createdAt: new Date().toISOString(), createdBy: user?.name || 'System',
    };
    dispatch({ type: 'ADD_AUDIT_LOG', payload: audit });
    setAdjustTarget(null); setAdjustAmount(''); setAdjustReason('');
  };

  const saveReceipt = async () => {
    if (!receiptTarget) return;
    if (readOnly) {
      toast.error(
        isRTL
          ? 'لم يتم حفظ التغييرات: يلزم التحقق من الترخيص (وضع القراءة فقط).'
          : 'Changes were not saved: license verification is required (read-only mode).',
        {
          id: 'read-only-write-blocked',
          duration: 6500,
          action: {
            label: isRTL ? 'إعادة التحقق' : 'Retry Verification',
            onClick: () => window.dispatchEvent(new CustomEvent('license-retry-verification')),
          },
        },
      );
      return;
    }
    try {
      const payload = {
        kind: 'receipt' as const, accountId: receiptForm.accountId, customerId: receiptTarget.id, amount: receiptForm.amount,
        referenceNumber: receiptForm.referenceNumber || `RV-${Date.now()}`, description: receiptForm.description || 'Customer settlement', createdBy: user?.name || 'System',
      };
      postPartyVoucher(state.data, payload);
      if (!can('treasury', 'create') || !tryCommit({ type: 'TREASURY_PARTY_VOUCHER', payload })) return;
      const persist = await awaitLatestCloudSync();
      setReceiptTarget(null); setReceiptForm({ accountId: '', amount: 0, referenceNumber: '', description: '' });
      if (!persist.localOk) {
        toast.error(isRTL ? 'تعذر تأكيد حفظ السند. استخدم إعادة الحفظ.' : 'Receipt save unverified. Use Retry save.');
      } else if (persist.conflict) {
        toast.error(isRTL ? 'تعارض في المزامنة — تم حفظ الإيصال محليًا فقط.' : 'Sync conflict — receipt saved locally only.');
      } else if (!persist.cloudOk) {
        toast.warning(isRTL ? 'تم حفظ إيصال القبض محليًا وفي انتظار المزامنة.' : 'Receipt voucher saved locally; pending cloud sync.');
      } else {
        toast.success(isRTL ? 'تم ترحيل وحفظ سند القبض بنجاح.' : 'Receipt voucher posted and saved.');
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Receipt voucher could not be posted.'); }
  };

  // ─── Account statement view ───
  const accountCustomer = accountId ? customers.find(c => c.id === accountId) : null;
  if (accountCustomer) {
    const st = stats(accountCustomer.id);
    const labels = { invoice: t('customers.stmtInvoice'), return: t('customers.stmtReturn'), exchange: t('customers.stmtExchange'), adjustment: t('customers.stmtAdjust'), payment: isRTL ? 'سند قبض' : 'Receipt voucher', credit: isRTL ? 'إشعار دائن' : 'Credit note', debit: isRTL ? 'إشعار مدين' : 'Debit note' };
    const statementRows = buildCustomerStatement(state.data, accountCustomer.id).map(row => ({ ...row, type: labels[row.kind] }));
    const priorOpeningBalance = statementFrom
      ? round2(statementRows.filter(row => row.date.slice(0, 10) < statementFrom).reduce((s, r) => s + r.debit - r.credit, 0))
      : 0;
    const filteredStatementRows = statementRows.filter(row => inDateRange(row.date, statementFrom, statementTo));
    const unpostedCount = salesInvoices.filter(inv => inv.customerId === accountCustomer.id && !isPosted(inv) && inv.lifecycleStatus !== 'reversed').length;
    const exportStatementPdf = () => printReport({
      title: `${t('customers.accountStatement')} — ${isRTL ? accountCustomer.nameAr : accountCustomer.name}`,
      subtitle: statementFrom || statementTo ? `${statementFrom || '…'} — ${statementTo || '…'}` : undefined,
      direction: isRTL ? 'rtl' : 'ltr',
      columns: [t('common.date'), t('common.type'), t('sales.invoiceNumber'), t('customers.debit'), t('customers.credit'), t('common.balance'), t('customers.adjustReason')],
      rows: filteredStatementRows.map(row => [new Date(row.date).toLocaleDateString(displayLocale(isRTL)), row.type, row.ref, formatCurrency(row.debit), formatCurrency(row.credit), formatCurrency(row.balance), row.note]),
    });

    return (
      <div className="space-y-6">
        <PageHeader
          title={isRTL ? accountCustomer.nameAr : accountCustomer.name}
          subtitle={
            accountCustomer.phone
              ? `${t('customers.accountStatement')} — ${accountCustomer.phone}`
              : t('customers.accountStatement')
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setAccountId(null)} className="gap-1.5">
                {isRTL ? <ArrowRight size={15} /> : <ArrowLeft size={15} />}
                <span>{t('common.back')}</span>
              </Button>
              {can('treasury', 'create') && accountCustomer.balance > 0 && (
                <Button
                  size="sm"
                  onClick={() => {
                    setReceiptTarget(accountCustomer);
                    setReceiptForm({
                      accountId: treasuryAccounts.find(account => account.isActive)?.id || '',
                      amount: accountCustomer.balance,
                      referenceNumber: '',
                      description: '',
                    });
                  }}
                  className="gap-1.5"
                >
                  <Wallet size={15} />
                  <span>{isRTL ? 'استلام دفعة' : 'Receive payment'}</span>
                </Button>
              )}
            </div>
          }
        />

        {unpostedCount > 0 && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300 px-4 py-3 text-sm">
            {isRTL
              ? `يوجد ${unpostedCount} فاتورة غير مُرحّلة. لا تؤثر في الرصيد أو كشف الحساب حتى اعتمادها وترحيلها من المبيعات.`
              : `${unpostedCount} unposted invoice(s). Approve and post them in Sales before they affect the balance or statement.`}
          </div>
        )}

        <div className="bg-card rounded-xl border border-border p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-lg font-bold text-foreground">{isRTL ? accountCustomer.nameAr : accountCustomer.name}</h2>
              {accountCustomer.phone && (
                <p className="text-sm font-mono text-muted-foreground">
                  <bdi dir="ltr" className="bidi-isolate">{accountCustomer.phone}</bdi>
                </p>
              )}
              {accountCustomer.address && <p className="text-sm text-muted-foreground">{accountCustomer.address}</p>}
            </div>
            <div className="text-end">
              <p className="text-xs text-muted-foreground">{t('customers.currentBalance')}</p>
              <p
                className={`text-2xl font-bold font-mono mt-0.5 ${
                  accountCustomer.balance > 0
                    ? 'text-destructive'
                    : accountCustomer.balance < 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-foreground'
                }`}
              >
                <bdi dir="ltr" className="bidi-isolate">{formatCurrency(accountCustomer.balance)}</bdi>
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <StatCard
              title={t('customers.totalDebt')}
              value={<bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(Math.max(0, accountCustomer.balance))}</bdi>}
              icon={<Wallet size={18} />}
              iconTone={accountCustomer.balance > 0 ? 'warning' : 'success'}
            />
            <StatCard
              title={t('customers.totalPurchases')}
              value={<bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(st.totalPurchases)}</bdi>}
              icon={<FileText size={18} />}
              iconTone="primary"
            />
            <StatCard
              title={t('customers.totalPayments')}
              value={<bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(st.totalPayments)}</bdi>}
              icon={<Wallet size={18} />}
              iconTone="success"
            />
            <StatCard
              title={t('customers.invoiceCount')}
              value={<bdi dir="ltr" className="bidi-isolate font-mono">{String(st.count)}</bdi>}
              icon={<FileText size={18} />}
              iconTone="neutral"
            />
          </div>
        </div>

        <div className="bg-card rounded-xl border border-border overflow-hidden">
          <div className="px-4 py-3 border-b border-border flex flex-wrap gap-2 items-center justify-between">
            <span className="font-semibold text-foreground">{t('customers.accountStatement')}</span>
            <div className="flex flex-wrap gap-2 items-center">
              <input type="date" value={statementFrom} onChange={event => setStatementFrom(event.target.value)} aria-label={t('common.from')} className="px-2.5 py-1.5 border border-border rounded-lg text-xs bg-card text-foreground" />
              <input type="date" value={statementTo} onChange={event => setStatementTo(event.target.value)} aria-label={t('common.to')} className="px-2.5 py-1.5 border border-border rounded-lg text-xs bg-card text-foreground" />
              <Button
                variant="outline"
                size="icon"
                className="h-8 w-8"
                onClick={() => exportCustomerStatement(isRTL ? accountCustomer.nameAr : accountCustomer.name, filteredStatementRows.map(row => ({ ...row, reference: row.ref, reason: row.note })), state.data.company.currencySymbol)}
                title="Excel"
                aria-label="Excel"
              >
                <Download size={14} />
              </Button>
              <Button variant="outline" size="icon" className="h-8 w-8" onClick={exportStatementPdf} title="PDF" aria-label="PDF">
                <Printer size={14} />
              </Button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-container-low border-b border-border text-xs text-muted-foreground uppercase">
                  <th className="px-3 py-2.5 text-start font-semibold">{t('common.date')}</th>
                  <th className="px-3 py-2.5 text-start font-semibold">{t('common.type')}</th>
                  <th className="px-3 py-2.5 text-start font-semibold">{t('sales.invoiceNumber')}</th>
                  <th className="px-3 py-2.5 text-start font-semibold">{t('customers.debit')}</th>
                  <th className="px-3 py-2.5 text-start font-semibold">{t('customers.credit')}</th>
                  <th className="px-3 py-2.5 text-start font-semibold">{t('common.balance')}</th>
                  <th className="px-3 py-2.5 text-end font-semibold">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {statementFrom && (
                  <tr className="bg-surface-container-low font-medium">
                    <td className="px-3 py-2.5 whitespace-nowrap font-mono"><bdi dir="ltr" className="bidi-isolate">{statementFrom}</bdi></td>
                    <td className="px-3 py-2.5">{isRTL ? 'رصيد سابق مرحّل' : 'Opening Balance'}</td>
                    <td className="px-3 py-2.5 font-mono text-muted-foreground">—</td>
                    <td className="px-3 py-2.5 font-mono"><bdi dir="ltr" className="bidi-isolate">{priorOpeningBalance > 0 ? formatCurrency(priorOpeningBalance) : '-'}</bdi></td>
                    <td className="px-3 py-2.5 font-mono"><bdi dir="ltr" className="bidi-isolate">{priorOpeningBalance < 0 ? formatCurrency(Math.abs(priorOpeningBalance)) : '-'}</bdi></td>
                    <td className="px-3 py-2.5 font-mono font-bold"><bdi dir="ltr" className="bidi-isolate">{formatCurrency(priorOpeningBalance)}</bdi></td>
                    <td className="px-3 py-2.5"></td>
                  </tr>
                )}
                {filteredStatementRows.length === 0 && !statementFrom && (
                  <tr>
                    <td colSpan={7}>
                      <StateFeedback state="empty" title={t('customers.noTransactions')} />
                    </td>
                  </tr>
                )}
                {filteredStatementRows.map((r, idx) => (
                  <tr key={idx} className="hover:bg-surface-container-low transition-colors">
                    <td className="px-3 py-2.5 whitespace-nowrap font-mono text-xs text-muted-foreground">
                      <bdi dir="ltr" className="bidi-isolate">{new Date(r.date).toLocaleDateString(displayLocale(isRTL))}</bdi>
                    </td>
                    <td className="px-3 py-2.5">{r.type}</td>
                    <td className="px-3 py-2.5"><CodeToken className="text-primary">{r.ref}</CodeToken></td>
                    <td className="px-3 py-2.5 font-mono text-destructive">
                      {r.debit ? <bdi dir="ltr" className="bidi-isolate">{formatCurrency(r.debit)}</bdi> : '-'}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-emerald-600 dark:text-emerald-400">
                      {r.credit ? <bdi dir="ltr" className="bidi-isolate">{formatCurrency(r.credit)}</bdi> : '-'}
                    </td>
                    <td className="px-3 py-2.5 font-mono font-medium">
                      <bdi dir="ltr" className="bidi-isolate">{formatCurrency(r.balance)}</bdi>
                    </td>
                    <td className="px-3 py-2.5 text-end">
                      {r.inv && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-primary hover:bg-primary/10"
                          aria-label={isRTL ? 'عرض الفاتورة' : 'View invoice'}
                          onClick={() => setViewInvoice(r.inv!)}
                        >
                          <Eye size={14} />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {viewInvoice && (
          <InvoiceView invoice={viewInvoice} type="sale" party={accountCustomer} onClose={() => setViewInvoice(null)} />
        )}
        {receiptTarget && (
          <ModalShell
            open
            onClose={() => setReceiptTarget(null)}
            size="sm"
            title={`${isRTL ? 'سند قبض' : 'Receipt voucher'} — ${isRTL ? receiptTarget.nameAr : receiptTarget.name}`}
            icon={<Wallet size={18} className="text-primary" />}
            footer={
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setReceiptTarget(null)}>
                  {t('common.cancel')}
                </Button>
                <Button
                  onClick={saveReceipt}
                  disabled={!receiptForm.accountId || receiptForm.amount <= 0}
                >
                  {isRTL ? 'ترحيل السند' : 'Post receipt'}
                </Button>
              </div>
            }
          >
            <div className="space-y-3">
              <Field label={isRTL ? 'حساب الخزينة' : 'Treasury account'}>
                <select value={receiptForm.accountId} onChange={e => setReceiptForm({ ...receiptForm, accountId: e.target.value })} className={inp}>
                  <option value="">{t('common.select')}...</option>
                  {treasuryAccounts.filter(account => account.isActive).map(account => (
                    <option key={account.id} value={account.id}>{isRTL ? account.nameAr : account.name}</option>
                  ))}
                </select>
              </Field>
              <Field label={t('common.paymentAmount')}>
                <input
                  type="number"
                  min={0}
                  max={receiptTarget.balance}
                  step={0.01}
                  value={receiptForm.amount}
                  onChange={e => setReceiptForm({ ...receiptForm, amount: Number(e.target.value) })}
                  className={`${inp} font-mono`}
                />
              </Field>
              <Field label={t('treasury.reference')}>
                <input
                  value={receiptForm.referenceNumber}
                  onChange={e => setReceiptForm({ ...receiptForm, referenceNumber: e.target.value })}
                  placeholder={isRTL ? 'المرجع (تلقائي إذا تُرك فارغاً)' : 'Reference (auto if blank)'}
                  className={inp}
                />
              </Field>
              <Field label={t('common.description')}>
                <input
                  value={receiptForm.description}
                  onChange={e => setReceiptForm({ ...receiptForm, description: e.target.value })}
                  placeholder={t('common.description')}
                  className={inp}
                />
              </Field>
            </div>
          </ModalShell>
        )}
      </div>
    );
  }

  const totalReceivables = round2(customers.reduce((sum, c) => sum + Math.max(0, c.balance || 0), 0));
  const customersWithDebt = customers.filter(c => (c.balance || 0) > 0).length;

  // ─── List view ───
  return (
    <div className="space-y-6">
      <PageHeader
        title={t('nav.customers')}
        subtitle={
          isRTL
            ? 'إدارة العملاء، الأرصدة الائتمانية، وكشوف الحساب التفصيلية'
            : 'Manage customer profiles, credit balances, and account statements'
        }
        actions={
          can('customers', 'create') ? (
            <Button size="sm" onClick={openAdd} className="gap-1.5">
              <Plus size={16} />
              <span>{t('customers.addCustomer')}</span>
            </Button>
          ) : undefined
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard
          title={t('nav.customers')}
          value={<bdi dir="ltr" className="bidi-isolate font-mono">{customers.length}</bdi>}
          icon={<Users size={18} />}
          iconTone="primary"
        />
        <StatCard
          title={t('customers.totalDebt')}
          value={<bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(totalReceivables)}</bdi>}
          icon={<Wallet size={18} />}
          iconTone={totalReceivables > 0 ? 'warning' : 'success'}
          meta={
            isRTL
              ? `${customersWithDebt} عميل برصيد مستحق`
              : `${customersWithDebt} with open balance`
          }
        />
        <StatCard
          title={t('sales.title')}
          value={<bdi dir="ltr" className="bidi-isolate font-mono">{salesInvoices.filter(inv => isPosted(inv)).length}</bdi>}
          icon={<FileText size={18} />}
          iconTone="neutral"
        />
      </div>

      <div className="bg-card rounded-xl border border-border p-4 flex items-center justify-between gap-3 flex-wrap">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={t('customers.search')}
            className="w-full ps-9 pe-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 bg-card text-foreground"
          />
        </div>
      </div>

      <div className="bg-card rounded-xl border border-border overflow-hidden">
        {filtered.length === 0 ? (
          <StateFeedback
            state={search.trim() ? 'no-results' : 'empty'}
            title={t('customers.empty')}
            actionLabel={
              search.trim()
                ? isRTL
                  ? 'مسح البحث'
                  : 'Clear search'
                : can('customers', 'create')
                  ? t('customers.addCustomer')
                  : undefined
            }
            onAction={
              search.trim()
                ? () => setSearch('')
                : can('customers', 'create')
                  ? openAdd
                  : undefined
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-container-low border-b border-border text-xs text-muted-foreground uppercase">
                  <th className="px-4 py-3 text-start font-semibold">{t('common.name')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('common.phone')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('common.balance')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('customers.totalPurchases')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('customers.invoiceCount')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('customers.lastPurchase')}</th>
                  <th className="px-4 py-3 text-end font-semibold">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map(c => {
                  const s = stats(c.id);
                  return (
                    <tr key={c.id} className="hover:bg-surface-container-low transition-colors">
                      <td className="px-4 py-3">
                        <button onClick={() => setAccountId(c.id)} className="font-medium text-primary hover:underline text-start">
                          {isRTL ? c.nameAr : c.name}
                        </button>
                        {c.notes && <p className="text-xs text-muted-foreground truncate max-w-[180px]">{c.notes}</p>}
                      </td>
                      <td className="px-4 py-3 font-mono text-muted-foreground">
                        {c.phone ? <bdi dir="ltr" className="bidi-isolate">{c.phone}</bdi> : '—'}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2 flex-wrap">
                          <bdi
                            dir="ltr"
                            className={`bidi-isolate font-mono font-medium ${
                              c.balance > 0
                                ? 'text-destructive'
                                : c.balance < 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-muted-foreground'
                            }`}
                          >
                            {formatCurrency(c.balance)}
                          </bdi>
                          {c.creditLimit && c.creditLimit > 0 && c.balance > c.creditLimit ? (
                            <StatusBadge tone="error" label={isRTL ? 'تجاوز الحد' : 'Over limit'} />
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono"><bdi dir="ltr" className="bidi-isolate">{formatCurrency(s.totalPurchases)}</bdi></td>
                      <td className="px-4 py-3 font-mono text-muted-foreground"><bdi dir="ltr" className="bidi-isolate">{s.count}</bdi></td>
                      <td className="px-4 py-3 text-muted-foreground whitespace-nowrap font-mono text-xs">
                        {s.lastPurchase ? <bdi dir="ltr" className="bidi-isolate">{new Date(s.lastPurchase).toLocaleDateString(displayLocale(isRTL))}</bdi> : '-'}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1">
                          <Button variant="ghost" size="icon" className="h-8 w-8 text-primary hover:bg-primary/10" onClick={() => setAccountId(c.id)} title={t('customers.viewAccount')} aria-label={t('customers.viewAccount')}>
                            <FileText size={14} />
                          </Button>
                          {canAdjustCustomerBalance && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-primary hover:bg-primary/10"
                              onClick={() => { setAdjustTarget(c); setAdjustAmount(''); setAdjustReason(''); }}
                              title={t('customers.adjustBalance')}
                              aria-label={t('customers.adjustBalance')}
                            >
                              <Wallet size={14} />
                            </Button>
                          )}
                          {can('customers', 'edit') && (
                            <Button variant="ghost" size="icon" className="h-8 w-8 text-primary hover:bg-primary/10" onClick={() => openEdit(c)} title={t('common.edit')} aria-label={t('common.edit')}>
                              <Pencil size={14} />
                            </Button>
                          )}
                          {can('customers', 'delete') && (
                            <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive hover:bg-destructive/10" onClick={() => deleteCustomer(c)} title={t('common.delete')} aria-label={t('common.delete')}>
                              <Trash2 size={14} />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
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
          title={editing ? t('customers.editCustomer') : t('customers.addCustomer')}
          icon={<Users size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowModal(false)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={saveCustomer} disabled={!form.name.trim()}>
                {t('common.save')}
              </Button>
            </div>
          }
        >
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label={`${t('common.name')} EN`}><input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className={inp} /></Field>
              <Field label={`${t('common.name')} AR`}><input value={form.nameAr} onChange={e => setForm({ ...form, nameAr: e.target.value })} dir="rtl" className={inp} /></Field>
              <Field label={t('common.phone')}><input value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} dir="ltr" className={inp} /></Field>
              <Field label={t('common.email')}><input value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} dir="ltr" className={inp} /></Field>
            </div>
            <Field label={t('common.address')}><input value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} className={inp} /></Field>
            <Field label={t('common.creditLimit')}><input type="number" value={form.creditLimit} onChange={e => setForm({ ...form, creditLimit: Number(e.target.value) })} className={`${inp} font-mono`} /></Field>
            <Field label={t('customers.notes')}><textarea value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} rows={2} className={inp} /></Field>
          </div>
        </ModalShell>
      )}

      {adjustTarget && (
        <ModalShell
          open
          onClose={() => setAdjustTarget(null)}
          size="sm"
          title={t('customers.adjustBalance')}
          subtitle={
            <span>
              {isRTL ? adjustTarget.nameAr : adjustTarget.name} — {t('common.balance')}:{' '}
              <bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(adjustTarget.balance)}</bdi>
            </span>
          }
          icon={<Wallet size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setAdjustTarget(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                onClick={saveAdjustment}
                disabled={!Number(adjustAmount) || !adjustReason.trim()}
              >
                {t('common.save')}
              </Button>
            </div>
          }
        >
          <div className="space-y-3">
            <div>
              <label className="block text-xs text-muted-foreground mb-1">{t('customers.adjustAmount')}</label>
              <input type="number" value={adjustAmount} onChange={e => setAdjustAmount(e.target.value)} placeholder="+/-" className={`${inp} font-mono`} />
              <p className="text-[11px] text-muted-foreground mt-1">{t('customers.adjustHint')}</p>
            </div>
            <div>
              <label className="block text-xs text-muted-foreground mb-1">{t('customers.adjustReason')}</label>
              <input value={adjustReason} onChange={e => setAdjustReason(e.target.value)} className={inp} />
            </div>
          </div>
        </ModalShell>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <label className="block text-xs text-muted-foreground mb-1">{label}</label>
      {children}
    </div>
  );
}
