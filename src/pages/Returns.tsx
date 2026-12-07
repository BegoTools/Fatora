import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Plus, X, RotateCcw } from 'lucide-react';

import { cashAvailableForSale, useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { generateId, generateInvoiceNumber } from '@/db';
import { round2 } from '@/lib/money';
import { getInvoiceEffectiveRemaining } from '@/services/treasuryControls';
import type { ReturnInvoice, SaleItem, AuditLogEntry } from '@/types';

const inp = 'w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground';

export function Returns() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch } = useApp();
  const { user, can } = useAuth();
  const { returns, salesInvoices, customers } = state.data;

  const [showModal, setShowModal] = useState(false);
  const [invoiceId, setInvoiceId] = useState('');
  const [qtys, setQtys] = useState<Record<string, number>>({});
  const [refund, setRefund] = useState('');
  const [refundManuallyEdited, setRefundManuallyEdited] = useState(false);
  const [notes, setNotes] = useState('');

  const formatCurrency = (v: number) => `${(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;

  const selectedInvoice = salesInvoices.find(i => i.id === invoiceId);
  const returnedQuantityByItem = new Map<string, number>();
  const returnedTotalByItem = new Map<string, number>();
  let priorReturnedTax = 0;
  if (selectedInvoice) {
    // Both a return and an exchange consume the quantity available on the original sale.
    [...returns, ...state.data.exchanges]
      .filter(document => document.originalInvoiceId === selectedInvoice.id)
      .forEach(document => {
        const rows = 'items' in document ? document.items : document.returnedItems;
        rows.forEach(item => {
          returnedQuantityByItem.set(item.itemId, round2((returnedQuantityByItem.get(item.itemId) || 0) + item.quantity));
          returnedTotalByItem.set(item.itemId, round2((returnedTotalByItem.get(item.itemId) || 0) + (item.total || 0)));
        });
        const docTax = 'taxAmount' in document ? document.taxAmount : 'returnedTaxAmount' in document ? document.returnedTaxAmount : 0;
        priorReturnedTax = round2(priorReturnedTax + Math.max(0, Number(docTax) || 0));
      });
  }
  const origQtyByItem = new Map<string, number>();
  const origTotalByItem = new Map<string, number>();
  if (selectedInvoice) {
    selectedInvoice.items.forEach(li => {
      origQtyByItem.set(li.itemId, round2((origQtyByItem.get(li.itemId) || 0) + li.quantity));
      origTotalByItem.set(li.itemId, round2((origTotalByItem.get(li.itemId) || 0) + li.total));
    });
    const merch = selectedInvoice.items.reduce((s, li) => s + li.total, 0);
    const promo = (selectedInvoice.loyaltyDiscount || 0) + (selectedInvoice.couponDiscount || 0);
    if (merch > 0 && promo > 0) {
      const targetNet = round2(Math.max(0, merch - promo));
      let remaining = targetNet;
      const keys = Array.from(origTotalByItem.keys());
      keys.forEach((k, idx) => {
        if (idx === keys.length - 1) {
          origTotalByItem.set(k, Math.max(0, remaining));
        } else {
          const scaled = round2((origTotalByItem.get(k) || 0) * (targetNet / merch));
          origTotalByItem.set(k, scaled);
          remaining = round2(remaining - scaled);
        }
      });
    }
  }
  const selectedQuantityByItem = new Map<string, number>(returnedQuantityByItem);
  const selectedTotalByItem = new Map<string, number>(returnedTotalByItem);
  const returnItems: SaleItem[] = selectedInvoice
    ? selectedInvoice.items
        .map((li, index) => {
          const lineKey = `${index}:${li.itemId}`;
          const prevQty = selectedQuantityByItem.get(li.itemId) || 0;
          const totalOrigQtyForItem = origQtyByItem.get(li.itemId) || 0;
          const available = Math.max(0, round2(totalOrigQtyForItem - prevQty));
          const q = Math.max(0, Math.min(available, qtys[lineKey] || 0));
          const isFinalForItem = q > 0 && round2(prevQty + q) >= totalOrigQtyForItem;
          const total = q <= 0
            ? 0
            : isFinalForItem
              ? round2(Math.max(0, (origTotalByItem.get(li.itemId) || 0) - (selectedTotalByItem.get(li.itemId) || 0)))
              : round2(((origTotalByItem.get(li.itemId) || li.total) / (totalOrigQtyForItem || li.quantity || 1)) * q);
          selectedQuantityByItem.set(li.itemId, round2(prevQty + q));
          selectedTotalByItem.set(li.itemId, round2((selectedTotalByItem.get(li.itemId) || 0) + total));
          return { ...li, quantity: q, total };
        })
        .filter(li => li.quantity > 0)
    : [];
  const merchandiseReturnTotal = round2(returnItems.reduce((s, li) => s + li.total, 0));
  const origMerchTotal = selectedInvoice
    ? round2(Math.max(0, selectedInvoice.items.reduce((s, li) => s + li.total, 0) - ((selectedInvoice.loyaltyDiscount || 0) + (selectedInvoice.couponDiscount || 0))))
    : 0;
  const origTaxAmt = round2(Math.max(0, Number(selectedInvoice?.taxAmount) || 0));
  const totalOrigQty = round2(Array.from(origQtyByItem.values()).reduce((s, q) => s + q, 0));
  const totalSelectedQtyAfter = round2(Array.from(selectedQuantityByItem.values()).reduce((s, q) => s + q, 0));
  const remainingOrigTax = round2(Math.max(0, origTaxAmt - priorReturnedTax));
  const returnTaxAmt = selectedInvoice && origTaxAmt > 0 && origMerchTotal > 0
    ? (totalOrigQty > 0 && totalSelectedQtyAfter >= totalOrigQty
        ? remainingOrigTax
        : round2(Math.min(remainingOrigTax, origTaxAmt * (merchandiseReturnTotal / origMerchTotal))))
    : 0;
  const returnTotal = origTaxAmt > 0 && selectedInvoice && !selectedInvoice.pricesIncludeVat
    ? round2(merchandiseReturnTotal + returnTaxAmt)
    : merchandiseReturnTotal;
  const maxCashRefund = selectedInvoice ? round2(Math.min(returnTotal, cashAvailableForSale(state.data, selectedInvoice))) : 0;
  const isUnpaidCreditInvoice = Boolean(
    selectedInvoice
      && cashAvailableForSale(state.data, selectedInvoice) <= 0
      && getInvoiceEffectiveRemaining(state.data, selectedInvoice) > 0,
  );

  useEffect(() => {
    if (!showModal || refundManuallyEdited) return;
    setRefund(maxCashRefund > 0 ? String(maxCashRefund) : '0');
  }, [showModal, maxCashRefund, refundManuallyEdited]);

  const openNew = () => {
    setInvoiceId(''); setQtys({}); setRefund(''); setRefundManuallyEdited(false); setNotes(''); setShowModal(true);
  };

  const save = () => {
    if (returnItems.length === 0) return;
    const cust = selectedInvoice?.customerId ? customers.find(c => c.id === selectedInvoice.customerId) : undefined;
    const refundAmount = maxCashRefund > 0 ? round2(Math.max(0, Math.min(maxCashRefund, Number(refund) || 0))) : 0;
    const ret: ReturnInvoice = {
      id: generateId('ret'),
      returnNumber: generateInvoiceNumber('RET', returns.map(i => i.returnNumber)),
      originalInvoiceId: selectedInvoice?.id || null,
      originalInvoiceNumber: selectedInvoice?.invoiceNumber || '-',
      customerId: selectedInvoice?.customerId || null,
      customerName: cust ? cust.name : (selectedInvoice?.customerName || t('sales.walkInCustomer')),
      items: returnItems,
      total: returnTotal,
      refund: refundAmount,
      notes: notes.trim(),
      createdAt: new Date().toISOString(),
      createdBy: user?.name || 'System',
    };
    dispatch({ type: 'ADD_RETURN', payload: ret });
    const audit: AuditLogEntry = {
      id: generateId('audit'), action: 'return.create', entityType: 'ReturnInvoice', entityId: ret.id,
      description: `${t('returns.newReturn')} #${ret.returnNumber}`, after: JSON.stringify(ret),
      createdAt: new Date().toISOString(), createdBy: user?.name || 'System',
    };
    dispatch({ type: 'ADD_AUDIT_LOG', payload: audit });
    toast.success(isRTL ? `تم تسجيل المرتجع #${ret.returnNumber} بنجاح.` : `Return #${ret.returnNumber} posted successfully.`);
    setShowModal(false);
  };

  return (
    <div className="space-y-4">
      <div className={`flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
        <h2 className="text-lg font-semibold text-foreground flex items-center gap-2"><RotateCcw size={20} /> {t('returns.title')}</h2>
        {can('returns', 'create') && (
          <button onClick={openNew} className="flex items-center gap-1.5 px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90">
            <Plus size={16} /> {t('returns.newReturn')}
          </button>
        )}
      </div>

      <div className="bg-card rounded-xl border border-border overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/30 text-xs text-muted-foreground uppercase">
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('returns.returnNumber')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('returns.originalInvoice')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.customer')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.items')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.total')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('returns.refund')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.date')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {returns.length === 0 && (
                <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">{t('returns.empty')}</td></tr>
              )}
              {returns.slice().reverse().map(r => (
                <tr key={r.id} className="hover:bg-muted/50">
                  <td className="px-4 py-3 font-mono text-primary">{r.returnNumber}</td>
                  <td className="px-4 py-3 font-mono text-muted-foreground">{r.originalInvoiceNumber}</td>
                  <td className="px-4 py-3">{r.customerName}</td>
                  <td className="px-4 py-3 text-muted-foreground">{r.items.length}</td>
                  <td className="px-4 py-3 font-mono">{formatCurrency(r.total)}</td>
                  <td className="px-4 py-3 font-mono text-destructive">{formatCurrency(r.refund)}</td>
                  <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">{new Date(r.createdAt).toLocaleDateString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-lg max-h-[92vh] overflow-hidden flex flex-col">
            <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-lg font-semibold text-foreground">{t('returns.newReturn')}</h3>
              <button onClick={() => setShowModal(false)} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-4 overflow-y-auto">
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('returns.originalInvoice')}</label>
                <select value={invoiceId} onChange={e => { setInvoiceId(e.target.value); setQtys({}); setRefundManuallyEdited(false); }} className={inp}>
                  <option value="">{t('returns.selectInvoice')}</option>
                  {salesInvoices
                    .filter(i => (i.lifecycleStatus || 'posted') === 'posted' && (!state.data.activeBranchId || !i.branchId || i.branchId === state.data.activeBranchId))
                    .slice()
                    .reverse()
                    .map(i => (
                    <option key={i.id} value={i.id}>#{i.invoiceNumber} — {i.customerName} — {formatCurrency(i.total)}</option>
                  ))}
                </select>
              </div>

              {selectedInvoice && (
                <div className="border border-border rounded-lg divide-y divide-border">
                  {selectedInvoice.items.map((li, index) => {
                    const lineKey = `${index}:${li.itemId}`;
                    const returnedBeforeThisLine = selectedInvoice.items.slice(0, index)
                      .reduce((sum, previous, previousIndex) => previous.itemId === li.itemId
                        ? sum + Math.max(0, qtys[`${previousIndex}:${previous.itemId}`] || 0)
                        : sum, 0);
                    const available = Math.max(0, li.quantity - (returnedQuantityByItem.get(li.itemId) || 0) - returnedBeforeThisLine);
                    return (
                    <div key={lineKey} className={`flex items-center gap-3 p-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-foreground truncate">{li.itemName}</p>
                        <p className="text-xs text-muted-foreground font-mono">{formatCurrency(li.unitPrice)} × {li.quantity} — المتاح للإرجاع: {available}</p>
                      </div>
                      <input
                        type="number" min={0} max={available}
                        value={qtys[lineKey] || 0}
                        onChange={e => setQtys({ ...qtys, [lineKey]: Math.max(0, Math.min(available, Number(e.target.value))) })}
                        className="w-16 text-center text-sm font-mono border border-border rounded-md py-1 bg-card focus:ring-2 focus:ring-primary focus:outline-none"
                      />
                    </div>
                  );})}
                </div>
              )}

              <div className={`flex justify-between text-sm font-medium ${isRTL ? 'flex-row-reverse' : ''}`}>
                <span className="text-muted-foreground">{t('returns.returnTotal')}</span>
                <span className="font-mono text-primary">{formatCurrency(returnTotal)}</span>
              </div>
              {returnTaxAmt > 0 && (
                <div className={`flex justify-between text-xs text-muted-foreground ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span>{isRTL ? 'تشمل ضريبة القيمة المضافة المستردة' : 'Includes Reversed VAT'}</span>
                  <span className="font-mono">{formatCurrency(returnTaxAmt)}</span>
                </div>
              )}

              <div>
                <div className={`flex justify-between text-xs text-muted-foreground mb-1 ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <label>{t('returns.refund')}</label>
                  <span>{isRTL ? `الحد المتاح للاسترداد النقدي: ${formatCurrency(maxCashRefund)}` : `Max cash refund: ${formatCurrency(maxCashRefund)}`}</span>
                </div>
                <input
                  type="number"
                  min={0}
                  max={maxCashRefund}
                  disabled={maxCashRefund <= 0}
                  value={maxCashRefund <= 0 ? '0' : refund}
                  onChange={e => {
                    setRefundManuallyEdited(true);
                    const v = Math.max(0, Math.min(maxCashRefund, Number(e.target.value) || 0));
                    setRefund(e.target.value === '' ? '' : String(v));
                  }}
                  placeholder={String(maxCashRefund)}
                  className={`${inp} font-mono disabled:opacity-50`}
                />
                <p className="text-[11px] text-muted-foreground mt-1">
                  {isUnpaidCreditInvoice
                    ? (isRTL ? 'الفاتورة أصلها آجل غير مدفوع — قيمة المرتجع تُخصم تلقائياً من رصيد العميل دون صرف نقدية.' : 'Original sale was unpaid credit — return reduces customer balance with no cash disbursement.')
                    : t('returns.refundHint')}
                </p>
              </div>

              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('customers.notes')}</label>
                <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2} className={inp} />
              </div>

              <div className={`flex justify-end gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button onClick={() => setShowModal(false)} className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground">{t('common.cancel')}</button>
                <button onClick={save} disabled={returnItems.length === 0} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50">{t('common.save')}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
