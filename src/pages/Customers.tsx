import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Plus, Search, Pencil, Trash2, X, Wallet, FileText, ArrowLeft, ArrowRight, Eye, Download, Printer } from 'lucide-react';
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

const emptyForm = { name: '', nameAr: '', phone: '', email: '', address: '', creditLimit: 0, notes: '' };
const inp = 'w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground';

export function Customers() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, readOnly } = useApp();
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

  const formatCurrency = (val: number) => `${(val || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;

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
      dispatch({ type: 'UPDATE_CUSTOMER', payload: updated });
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
      dispatch({ type: 'ADD_CUSTOMER', payload: created });
    }
    setShowModal(false);
  };

  const deleteCustomer = (c: Customer) => {
    if (hasCustomerReferences(state.data, c.id)) {
      toast.warning(t('notifications.cannotDeleteLinkedRecord'));
      return;
    }
    if (!window.confirm(t('customers.confirmDelete'))) return;
    dispatch({ type: 'DELETE_CUSTOMER', payload: c.id });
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
    dispatch({ type: 'ADD_CUSTOMER_ADJUSTMENT', payload: adj });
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
      toast.warning(isRTL ? 'التطبيق في وضع القراءة فقط.' : 'Application is in read-only mode.');
      return;
    }
    try {
      const result = postPartyVoucher(state.data, {
        kind: 'receipt', accountId: receiptForm.accountId, customerId: receiptTarget.id, amount: receiptForm.amount,
        referenceNumber: receiptForm.referenceNumber || `RV-${Date.now()}`, description: receiptForm.description || 'Customer settlement', createdBy: user?.name || 'System',
      });
      dispatch({ type: 'COMMIT_STATE', payload: result.updatedState });
      const persist = await awaitLatestCloudSync();
      setReceiptTarget(null); setReceiptForm({ accountId: '', amount: 0, referenceNumber: '', description: '' });
      if (persist.conflict) {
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
      rows: filteredStatementRows.map(row => [new Date(row.date).toLocaleDateString(), row.type, row.ref, formatCurrency(row.debit), formatCurrency(row.credit), formatCurrency(row.balance), row.note]),
    });

    return (
      <div className="space-y-4">
        <button onClick={() => setAccountId(null)} className={`flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground ${isRTL ? 'flex-row-reverse' : ''}`}>
          {isRTL ? <ArrowRight size={16} /> : <ArrowLeft size={16} />} {t('common.back')}
        </button>
        {unpostedCount > 0 && <p className="rounded-lg bg-amber-50 text-amber-900 p-3 text-sm">{isRTL ? `يوجد ${unpostedCount} فاتورة غير مُرحّلة. لا تؤثر في الرصيد أو كشف الحساب حتى اعتمادها وترحيلها من المبيعات.` : `${unpostedCount} unposted invoice(s). Approve and post them in Sales before they affect the balance or statement.`}</p>}
        <div className="bg-card rounded-xl border border-border p-6">
          <div className={`flex items-start justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
            <div>
              <h2 className="text-xl font-bold text-foreground">{isRTL ? accountCustomer.nameAr : accountCustomer.name}</h2>
              <p className="text-sm text-muted-foreground">{accountCustomer.phone}</p>
              {accountCustomer.address && <p className="text-sm text-muted-foreground">{accountCustomer.address}</p>}
            </div>
            <div className={isRTL ? 'text-left' : 'text-right'}>
              <p className="text-xs text-muted-foreground">{t('customers.currentBalance')}</p>
              <p className={`text-2xl font-bold font-mono ${accountCustomer.balance > 0 ? 'text-destructive' : accountCustomer.balance < 0 ? 'text-emerald-600' : 'text-foreground'}`}>{formatCurrency(accountCustomer.balance)}</p>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-5">
            <StatCard label={t('customers.totalDebt')} value={formatCurrency(Math.max(0, accountCustomer.balance))} />
            <StatCard label={t('customers.totalPurchases')} value={formatCurrency(st.totalPurchases)} />
            <StatCard label={t('customers.totalPayments')} value={formatCurrency(st.totalPayments)} />
            <StatCard label={t('customers.invoiceCount')} value={String(st.count)} />
          </div>
          {can('treasury', 'create') && accountCustomer.balance > 0 && (
            <button onClick={() => { setReceiptTarget(accountCustomer); setReceiptForm({ accountId: treasuryAccounts.find(account => account.isActive)?.id || '', amount: accountCustomer.balance, referenceNumber: '', description: '' }); }} className="mt-4 px-3 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium">{isRTL ? 'استلام دفعة' : 'Receive payment'}</button>
          )}
        </div>

        <div className="bg-card rounded-xl border border-border overflow-hidden">
          <div className={`px-4 py-3 border-b border-border flex flex-wrap gap-2 items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
            <span className="font-semibold text-foreground">{t('customers.accountStatement')}</span>
            <div className={`flex flex-wrap gap-2 items-center ${isRTL ? 'flex-row-reverse' : ''}`}>
              <input type="date" value={statementFrom} onChange={event => setStatementFrom(event.target.value)} aria-label={t('common.from')} className="px-2 py-1 border border-border rounded text-xs bg-card" />
              <input type="date" value={statementTo} onChange={event => setStatementTo(event.target.value)} aria-label={t('common.to')} className="px-2 py-1 border border-border rounded text-xs bg-card" />
              <button onClick={() => exportCustomerStatement(isRTL ? accountCustomer.nameAr : accountCustomer.name, filteredStatementRows.map(row => ({ ...row, reference: row.ref, reason: row.note })), state.data.company.currencySymbol)} className="p-1.5 rounded border border-border text-muted-foreground hover:bg-muted" title="Excel"><Download size={14} /></button>
              <button onClick={exportStatementPdf} className="p-1.5 rounded border border-border text-muted-foreground hover:bg-muted" title="PDF"><Printer size={14} /></button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-muted/30 text-xs text-muted-foreground uppercase">
                  <th className={`px-3 py-2 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.date')}</th>
                  <th className={`px-3 py-2 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.type')}</th>
                  <th className={`px-3 py-2 ${isRTL ? 'text-right' : 'text-left'}`}>{t('sales.invoiceNumber')}</th>
                  <th className={`px-3 py-2 ${isRTL ? 'text-right' : 'text-left'}`}>{t('customers.debit')}</th>
                  <th className={`px-3 py-2 ${isRTL ? 'text-right' : 'text-left'}`}>{t('customers.credit')}</th>
                  <th className={`px-3 py-2 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.balance')}</th>
                  <th className={`px-3 py-2 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {statementFrom && (
                  <tr className="bg-muted/20 font-medium">
                    <td className="px-3 py-2 whitespace-nowrap">{statementFrom}</td>
                    <td className="px-3 py-2">{isRTL ? 'رصيد سابق مرحّل' : 'Opening Balance'}</td>
                    <td className="px-3 py-2 font-mono text-muted-foreground">—</td>
                    <td className="px-3 py-2 font-mono">{priorOpeningBalance > 0 ? formatCurrency(priorOpeningBalance) : '-'}</td>
                    <td className="px-3 py-2 font-mono">{priorOpeningBalance < 0 ? formatCurrency(Math.abs(priorOpeningBalance)) : '-'}</td>
                    <td className="px-3 py-2 font-mono font-bold">{formatCurrency(priorOpeningBalance)}</td>
                    <td className="px-3 py-2"></td>
                  </tr>
                )}
                {filteredStatementRows.length === 0 && !statementFrom && (
                  <tr><td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">{t('customers.noTransactions')}</td></tr>
                )}
                {filteredStatementRows.map((r, idx) => {
                  return (
                    <tr key={idx} className="hover:bg-muted/40">
                      <td className="px-3 py-2 whitespace-nowrap">{new Date(r.date).toLocaleDateString()}</td>
                      <td className="px-3 py-2">{r.type}</td>
                      <td className="px-3 py-2 font-mono text-primary">{r.ref}</td>
                      <td className="px-3 py-2 font-mono text-destructive">{r.debit ? formatCurrency(r.debit) : '-'}</td>
                      <td className="px-3 py-2 font-mono text-emerald-600">{r.credit ? formatCurrency(r.credit) : '-'}</td>
                       <td className="px-3 py-2 font-mono font-medium">{formatCurrency(r.balance)}</td>
                      <td className="px-3 py-2">
                        {r.inv && (
                          <button onClick={() => setViewInvoice(r.inv!)} className="p-1 rounded hover:bg-primary/10 text-primary"><Eye size={14} /></button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {viewInvoice && (
          <InvoiceView invoice={viewInvoice} type="sale" party={accountCustomer} onClose={() => setViewInvoice(null)} />
        )}
        {receiptTarget && (
          <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
            <div className="bg-card rounded-xl shadow-xl w-full max-w-sm p-6 space-y-3">
              <h3 className="text-lg font-bold text-foreground">Receipt voucher — {isRTL ? receiptTarget.nameAr : receiptTarget.name}</h3>
              <select value={receiptForm.accountId} onChange={e => setReceiptForm({ ...receiptForm, accountId: e.target.value })} className={inp}><option value="">{t('common.select')}...</option>{treasuryAccounts.filter(account => account.isActive).map(account => <option key={account.id} value={account.id}>{isRTL ? account.nameAr : account.name}</option>)}</select>
              <input type="number" min={0} max={receiptTarget.balance} step={0.01} value={receiptForm.amount} onChange={e => setReceiptForm({ ...receiptForm, amount: Number(e.target.value) })} className={`${inp} font-mono`} />
              <input value={receiptForm.referenceNumber} onChange={e => setReceiptForm({ ...receiptForm, referenceNumber: e.target.value })} placeholder="Reference (auto if blank)" className={inp} />
              <input value={receiptForm.description} onChange={e => setReceiptForm({ ...receiptForm, description: e.target.value })} placeholder="Description" className={inp} />
              <div className="flex gap-2"><button onClick={saveReceipt} disabled={!receiptForm.accountId || receiptForm.amount <= 0} className="flex-1 py-2 bg-primary text-primary-foreground rounded-lg text-sm disabled:opacity-50">Post receipt</button><button onClick={() => setReceiptTarget(null)} className="flex-1 py-2 border border-border rounded-lg text-sm">{t('common.cancel')}</button></div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ─── List view ───
  return (
    <div className="space-y-4">
      <div className={`flex items-center justify-between gap-3 flex-wrap ${isRTL ? 'flex-row-reverse' : ''}`}>
        <div className="relative flex-1 min-w-[200px] max-w-md">
          <Search className={`absolute top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground/60 ${isRTL ? 'right-3' : 'left-3'}`} />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder={t('customers.search')}
            className={`w-full ${isRTL ? 'pr-9 pl-3' : 'pl-9 pr-3'} py-2.5 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground`} />
        </div>
        {can('customers', 'create') && (
          <button onClick={openAdd} className="flex items-center gap-1.5 px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90">
            <Plus size={16} /> {t('customers.addCustomer')}
          </button>
        )}
      </div>

      <div className="bg-card rounded-xl border border-border overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/30 text-xs text-muted-foreground uppercase">
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.name')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.phone')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.balance')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('customers.totalPurchases')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('customers.invoiceCount')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('customers.lastPurchase')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.length === 0 && (
                <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">{t('customers.empty')}</td></tr>
              )}
              {filtered.map(c => {
                const s = stats(c.id);
                return (
                  <tr key={c.id} className="hover:bg-muted/50">
                    <td className="px-4 py-3">
                      <button onClick={() => setAccountId(c.id)} className="font-medium text-primary hover:underline">{isRTL ? c.nameAr : c.name}</button>
                      {c.notes && <p className="text-xs text-muted-foreground truncate max-w-[180px]">{c.notes}</p>}
                    </td>
                    <td className="px-4 py-3 font-mono text-muted-foreground">{c.phone}</td>
                    <td className={`px-4 py-3 font-mono font-medium ${c.balance > 0 ? 'text-destructive' : c.balance < 0 ? 'text-emerald-600' : 'text-muted-foreground'}`}>{formatCurrency(c.balance)}</td>
                    <td className="px-4 py-3 font-mono">{formatCurrency(s.totalPurchases)}</td>
                    <td className="px-4 py-3 text-muted-foreground">{s.count}</td>
                    <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">{s.lastPurchase ? new Date(s.lastPurchase).toLocaleDateString() : '-'}</td>
                    <td className="px-4 py-3">
                      <div className={`flex items-center gap-1 ${isRTL ? 'flex-row-reverse' : ''}`}>
                        <button onClick={() => setAccountId(c.id)} title={t('customers.viewAccount')} className="p-1.5 rounded hover:bg-primary/10 text-primary"><FileText size={14} /></button>
                        {canAdjustCustomerBalance && (
                          <button onClick={() => { setAdjustTarget(c); setAdjustAmount(''); setAdjustReason(''); }} title={t('customers.adjustBalance')} className="p-1.5 rounded hover:bg-primary/10 text-primary"><Wallet size={14} /></button>
                        )}
                        {can('customers', 'edit') && (
                          <button onClick={() => openEdit(c)} title={t('common.edit')} className="p-1.5 rounded hover:bg-primary/10 text-primary"><Pencil size={14} /></button>
                        )}
                        {can('customers', 'delete') && (
                          <button onClick={() => deleteCustomer(c)} title={t('common.delete')} className="p-1.5 rounded hover:bg-destructive/10 text-destructive"><Trash2 size={14} /></button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-md">
            <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-lg font-semibold text-foreground">{editing ? t('customers.editCustomer') : t('customers.addCustomer')}</h3>
              <button onClick={() => setShowModal(false)} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label={`${t('common.name')} EN`}><input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className={inp} /></Field>
                <Field label={`${t('common.name')} AR`}><input value={form.nameAr} onChange={e => setForm({ ...form, nameAr: e.target.value })} dir="rtl" className={inp} /></Field>
                <Field label={t('common.phone')}><input value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} dir="ltr" className={inp} /></Field>
                <Field label={t('common.email')}><input value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} dir="ltr" className={inp} /></Field>
              </div>
              <Field label={t('common.address')}><input value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} className={inp} /></Field>
              <Field label={t('common.creditLimit')}><input type="number" value={form.creditLimit} onChange={e => setForm({ ...form, creditLimit: Number(e.target.value) })} className={`${inp} font-mono`} /></Field>
              <Field label={t('customers.notes')}><textarea value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} rows={2} className={inp} /></Field>
              <div className={`flex justify-end gap-3 pt-1 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button onClick={() => setShowModal(false)} className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground">{t('common.cancel')}</button>
                <button onClick={saveCustomer} disabled={!form.name.trim()} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50">{t('common.save')}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {adjustTarget && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-sm p-6">
            <h3 className="text-lg font-bold text-foreground mb-1">{t('customers.adjustBalance')}</h3>
            <p className="text-sm text-muted-foreground mb-4">{isRTL ? adjustTarget.nameAr : adjustTarget.name} — {t('common.balance')}: <span className="font-mono">{formatCurrency(adjustTarget.balance)}</span></p>
            <label className="block text-xs text-muted-foreground mb-1">{t('customers.adjustAmount')}</label>
            <input type="number" value={adjustAmount} onChange={e => setAdjustAmount(e.target.value)} placeholder="+/-" className={`${inp} font-mono mb-1`} />
            <p className="text-[11px] text-muted-foreground mb-3">{t('customers.adjustHint')}</p>
            <label className="block text-xs text-muted-foreground mb-1">{t('customers.adjustReason')}</label>
            <input value={adjustReason} onChange={e => setAdjustReason(e.target.value)} className={`${inp} mb-4`} />
            <div className={`flex gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
              <button onClick={saveAdjustment} disabled={!Number(adjustAmount) || !adjustReason.trim()} className="flex-1 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50">{t('common.save')}</button>
              <button onClick={() => setAdjustTarget(null)} className="flex-1 py-2 border border-border rounded-lg text-sm text-muted-foreground hover:bg-accent">{t('common.cancel')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-muted/30 rounded-lg p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-base font-bold font-mono text-foreground mt-1">{value}</p>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-xs text-muted-foreground mb-1">{label}</label>
      {children}
    </div>
  );
}
