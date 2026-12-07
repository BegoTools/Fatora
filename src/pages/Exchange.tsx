import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Plus, X, ArrowLeftRight, Trash2 } from 'lucide-react';
import { cashAvailableForSale, useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { generateId, generateInvoiceNumber } from '@/db';
import { round2 } from '@/lib/money';
import { previewExchangeTotals } from '@/services/financials';
import type { ExchangeInvoice, SaleItem, AuditLogEntry, PaymentMethod } from '@/types';

const inp = 'w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground';

export function Exchange() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch } = useApp();
  const { user, can } = useAuth();
  const { exchanges, salesInvoices, customers, items, activeBranchId } = state.data;
  const eligibleInvoices = salesInvoices.filter(
    i => (i.lifecycleStatus || 'posted') === 'posted' && (!activeBranchId || !i.branchId || i.branchId === activeBranchId),
  );

  const [showModal, setShowModal] = useState(false);
  const [invoiceId, setInvoiceId] = useState('');
  const [returnedQtys, setReturnedQtys] = useState<Record<string, number>>({});
  const [newRows, setNewRows] = useState<SaleItem[]>([]);
  const [addItemId, setAddItemId] = useState('');
  const [paid, setPaid] = useState('');
  const [paidManuallyEdited, setPaidManuallyEdited] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [notes, setNotes] = useState('');

  const formatCurrency = (v: number) => `${(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;

  const selectedInvoice = eligibleInvoices.find(i => i.id === invoiceId);
  const returnedQuantityByItem = new Map<string, number>();
  if (selectedInvoice) {
    [...(state.data.returns || []), ...exchanges]
      .filter(document => document.originalInvoiceId === selectedInvoice.id)
      .forEach(document => {
        const rows = 'items' in document ? document.items : document.returnedItems;
        rows.forEach(item => returnedQuantityByItem.set(item.itemId, (returnedQuantityByItem.get(item.itemId) || 0) + item.quantity));
      });
  }
  const selectedReturnedByItem = new Map<string, number>(returnedQuantityByItem);
  const returnedItems: SaleItem[] = selectedInvoice
    ? selectedInvoice.items
        .map((li, index) => {
          const lineKey = `${index}:${li.itemId}`;
          const available = Math.max(0, li.quantity - (selectedReturnedByItem.get(li.itemId) || 0));
          const q = Math.max(0, Math.min(available, returnedQtys[lineKey] ?? returnedQtys[li.itemId] ?? 0));
          selectedReturnedByItem.set(li.itemId, (selectedReturnedByItem.get(li.itemId) || 0) + q);
          const total = li.quantity > 0 ? round2((li.total / li.quantity) * q) : 0;
          return { ...li, quantity: q, total };
        })
        .filter(li => li.quantity > 0)
    : [];
  const exchangeTotals = previewExchangeTotals(state.data, selectedInvoice, returnedItems, newRows);
  const returnedTotal = exchangeTotals.returnedTotal;
  const newTotal = exchangeTotals.newTotal;
  const priceDifference = exchangeTotals.priceDifference;
  const isWalkIn = !selectedInvoice?.customerId;
  const maxRefundAvailable = priceDifference < 0
    ? round2(Math.min(Math.abs(priceDifference), selectedInvoice ? cashAvailableForSale(state.data, selectedInvoice) : 0))
    : 0;

  const allowNegativeStock = state.data.sectorProfile?.allowNegativeStock === true;
  const getAvailableReplacementStock = (itemId: string) => {
    const dbStock = items.find(i => i.id === itemId)?.stockQuantity || 0;
    const returnedNow = returnedItems
      .filter(r => r.itemId === itemId)
      .reduce((sum, r) => sum + r.quantity, 0);
    return round2(dbStock + returnedNow);
  };

  useEffect(() => {
    if (!showModal) return;
    if (isWalkIn || !paidManuallyEdited) {
      const targetAmt = priceDifference < 0 ? maxRefundAvailable : Math.max(0, priceDifference);
      setPaid(targetAmt > 0 ? String(targetAmt) : '0');
    }
  }, [showModal, priceDifference, maxRefundAvailable, isWalkIn, paidManuallyEdited]);

  const openNew = () => {
    setInvoiceId(''); setReturnedQtys({}); setNewRows([]); setAddItemId(''); setPaid(''); setPaidManuallyEdited(false); setPaymentMethod('cash'); setNotes(''); setShowModal(true);
  };

  const addNewRow = (itemId: string) => {
    if (!itemId) return;
    const it = items.find(i => i.id === itemId);
    if (!it) return;
    if (newRows.some(r => r.itemId === itemId)) return;
    const availableStock = getAvailableReplacementStock(itemId);
    if (!allowNegativeStock && availableStock <= 0) {
      toast.error(
        isRTL
          ? `الصنف "${it.nameAr || it.name}" غير متوفر بالمخزون (الرصيد: 0).`
          : `Item "${it.name}" is out of stock (available: 0).`,
      );
      setAddItemId('');
      return;
    }
    // The reducer snapshots again on posting; retaining it in the UI payload
    // makes the draft/preview truthful as well.
    setNewRows([...newRows, { itemId: it.id, itemName: isRTL ? it.nameAr : it.name, quantity: 1, unitPrice: it.salePrice, unitCost: it.averageCost ?? it.purchasePrice, discount: 0, total: it.salePrice }]);
    setAddItemId('');
  };

  const updateRow = (itemId: string, patch: Partial<SaleItem>) => {
    if (patch.quantity !== undefined) {
      const availableStock = getAvailableReplacementStock(itemId);
      if (!allowNegativeStock && patch.quantity > availableStock) {
        const it = items.find(i => i.id === itemId);
        toast.warning(
          isRTL
            ? `الكمية المتاحة من "${it?.nameAr || it?.name || itemId}" هي ${availableStock} فقط.`
            : `Only ${availableStock} in stock for "${it?.name || itemId}".`,
        );
        patch = { ...patch, quantity: Math.max(1, availableStock) };
      }
    }
    setNewRows(newRows.map(r => (r.itemId === itemId ? { ...r, ...patch, total: round2((patch.quantity ?? r.quantity) * (patch.unitPrice ?? r.unitPrice)) } : r)));
  };

  const save = () => {
    if (returnedItems.length === 0) {
      toast.error(isRTL ? 'يجب اختيار صنف مرتجع واحد على الأقل لإتمام الاستبدال.' : 'Select at least one returned item to create an exchange.');
      return;
    }
    if (newRows.length === 0) {
      toast.error(
        isRTL
          ? 'عملية الاستبدال تتطلب إضافة صنف بديل واحد على الأقل. للإرجاع دون بديل استخدم شاشة المرتجعات.'
          : 'An exchange requires at least one replacement item. Use Returns for a return without replacement.',
      );
      return;
    }
    if (!allowNegativeStock) {
      for (const row of newRows) {
        const availableStock = getAvailableReplacementStock(row.itemId);
        if (row.quantity > availableStock || availableStock <= 0) {
          toast.error(
            isRTL
              ? `الرصيد المتاح للصنف البديل "${row.itemName}" (${availableStock}) لا يكفي للكمية المطلوبة (${row.quantity}).`
              : `Insufficient stock for replacement item "${row.itemName}" (available: ${availableStock}, requested: ${row.quantity}).`,
          );
          return;
        }
      }
    }
    const cust = selectedInvoice?.customerId ? customers.find(c => c.id === selectedInvoice.customerId) : undefined;
    const rawPaid = paid === '' ? 0 : Math.max(0, Math.abs(Number(paid) || 0));
    const effectivePaid = priceDifference < 0
      ? -round2(Math.min(maxRefundAvailable, rawPaid))
      : round2(Math.min(Math.max(0, priceDifference), rawPaid));
    if (!cust && Math.abs(effectivePaid - priceDifference) >= 0.01) {
      toast.error(isRTL ? 'العميل النقدي يجب أن يسدد أو يسترد كامل فارق السعر.' : 'Walk-in customers must settle the full price difference.');
      return;
    }
    const ex: ExchangeInvoice = {
      id: generateId('exch'),
      exchangeNumber: generateInvoiceNumber('EXC', exchanges.map(i => i.exchangeNumber)),
      originalInvoiceId: selectedInvoice?.id || null,
      originalInvoiceNumber: selectedInvoice?.invoiceNumber || '-',
      customerId: selectedInvoice?.customerId || null,
      customerName: cust ? cust.name : (selectedInvoice?.customerName || t('sales.walkInCustomer')),
      returnedItems,
      newItems: newRows,
      returnedTotal,
      newTotal,
      returnedTaxAmount: exchangeTotals.returnedTaxAmount,
      newTaxAmount: exchangeTotals.newTaxAmount,
      priceDifference,
      paid: effectivePaid,
      paymentMethod: priceDifference > 0 ? paymentMethod : undefined,
      notes: notes.trim(),
      createdAt: new Date().toISOString(),
      createdBy: user?.name || 'System',
    };
    dispatch({ type: 'ADD_EXCHANGE', payload: ex });
    const audit: AuditLogEntry = {
      id: generateId('audit'), action: 'exchange.create', entityType: 'ExchangeInvoice', entityId: ex.id,
      description: `${t('exchange.newExchange')} #${ex.exchangeNumber}`, after: JSON.stringify(ex),
      createdAt: new Date().toISOString(), createdBy: user?.name || 'System',
    };
    dispatch({ type: 'ADD_AUDIT_LOG', payload: audit });
    toast.success(isRTL ? 'تم تسجيل عملية الاستبدال بنجاح.' : 'Exchange posted successfully.');
    setShowModal(false);
  };

  return (
    <div className="space-y-4">
      <div className={`flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
        <h2 className="text-lg font-semibold text-foreground flex items-center gap-2"><ArrowLeftRight size={20} /> {t('exchange.title')}</h2>
        {can('exchange', 'create') && (
          <button onClick={openNew} className="flex items-center gap-1.5 px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90">
            <Plus size={16} /> {t('exchange.newExchange')}
          </button>
        )}
      </div>

      <div className="bg-card rounded-xl border border-border overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/30 text-xs text-muted-foreground uppercase">
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('exchange.exchangeNumber')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('returns.originalInvoice')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.customer')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('exchange.returnedTotal')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('exchange.newTotal')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('exchange.priceDifference')}</th>
                <th className={`px-4 py-3 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.date')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {exchanges.length === 0 && (
                <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">{t('exchange.empty')}</td></tr>
              )}
              {exchanges.slice().reverse().map(e => (
                <tr key={e.id} className="hover:bg-muted/50">
                  <td className="px-4 py-3 font-mono text-primary">{e.exchangeNumber}</td>
                  <td className="px-4 py-3 font-mono text-muted-foreground">{e.originalInvoiceNumber}</td>
                  <td className="px-4 py-3">{e.customerName}</td>
                  <td className="px-4 py-3 font-mono">{formatCurrency(e.returnedTotal)}</td>
                  <td className="px-4 py-3 font-mono">{formatCurrency(e.newTotal)}</td>
                  <td className={`px-4 py-3 font-mono ${e.priceDifference >= 0 ? 'text-primary' : 'text-emerald-600'}`}>{formatCurrency(e.priceDifference)}</td>
                  <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">{new Date(e.createdAt).toLocaleDateString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-2xl max-h-[92vh] overflow-hidden flex flex-col">
            <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-lg font-semibold text-foreground">{t('exchange.newExchange')}</h3>
              <button onClick={() => setShowModal(false)} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-4 overflow-y-auto">
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('returns.originalInvoice')}</label>
                <select value={invoiceId} onChange={e => { setInvoiceId(e.target.value); setReturnedQtys({}); }} className={inp}>
                  <option value="">{t('returns.selectInvoice')}</option>
                  {eligibleInvoices.length === 0 && (
                    <option value="" disabled>{t('returns.noInvoices')}</option>
                  )}
                  {eligibleInvoices.slice().reverse().map(i => (
                    <option key={i.id} value={i.id}>#{i.invoiceNumber} — {i.customerName} — {formatCurrency(i.total)}</option>
                  ))}
                </select>
              </div>

              {selectedInvoice && (
                <div>
                  <p className="text-xs font-semibold text-muted-foreground mb-1">{t('exchange.returnedItems')}</p>
                  <div className="border border-border rounded-lg divide-y divide-border">
                    {selectedInvoice.items.map((li, index) => {
                      const lineKey = `${index}:${li.itemId}`;
                      const prevBefore = selectedInvoice.items.slice(0, index).reduce((s, p, pi) => p.itemId === li.itemId ? s + Math.max(0, returnedQtys[`${pi}:${p.itemId}`] ?? 0) : s, 0);
                      const available = Math.max(0, li.quantity - (returnedQuantityByItem.get(li.itemId) || 0) - prevBefore);
                      const unitNet = li.quantity > 0 ? round2(li.total / li.quantity) : li.unitPrice;
                      return (
                      <div key={lineKey} className={`flex items-center gap-3 p-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm text-foreground truncate">{li.itemName}</p>
                          <p className="text-xs text-muted-foreground font-mono">{formatCurrency(unitNet)} × {li.quantity} ({isRTL ? 'متاح' : 'Avail'}: {available})</p>
                        </div>
                        <input type="number" min={0} max={available} value={returnedQtys[lineKey] ?? returnedQtys[li.itemId] ?? 0}
                          onChange={e => setReturnedQtys({ ...returnedQtys, [lineKey]: Math.max(0, Math.min(available, Number(e.target.value))) })}
                          className="w-16 text-center text-sm font-mono border border-border rounded-md py-1 bg-card focus:ring-2 focus:ring-primary focus:outline-none" />
                      </div>
                    );})}
                  </div>
                </div>
              )}

              <div>
                <p className="text-xs font-semibold text-muted-foreground mb-1">{t('exchange.newItems')}</p>
                <div className={`flex gap-2 mb-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <select value={addItemId} onChange={e => addNewRow(e.target.value)} className={inp}>
                    <option value="">{t('exchange.addProduct')}</option>
                    {items.filter(i => i.isActive).map(i => {
                      const avail = getAvailableReplacementStock(i.id);
                      const disabled = !allowNegativeStock && avail <= 0;
                      return (
                        <option key={i.id} value={i.id} disabled={disabled}>
                          {isRTL ? i.nameAr : i.name} — {formatCurrency(i.salePrice)} ({isRTL ? 'الرصيد' : 'Stock'}: {avail}{disabled ? (isRTL ? ' — غير متوفر' : ' — Out of stock') : ''})
                        </option>
                      );
                    })}
                  </select>
                </div>
                {newRows.length > 0 && (
                  <div className="border border-border rounded-lg divide-y divide-border">
                    {newRows.map(r => (
                      <div key={r.itemId} className={`flex items-center gap-2 p-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                        <p className="flex-1 min-w-0 text-sm text-foreground truncate">{r.itemName}</p>
                        <input type="number" min={1} value={r.quantity} onChange={e => updateRow(r.itemId, { quantity: Math.max(1, Number(e.target.value)) })}
                          className="w-14 text-center text-sm font-mono border border-border rounded-md py-1 bg-card focus:ring-2 focus:ring-primary focus:outline-none" title={t('common.quantity')} />
                        <input type="number" min={0} step="0.01" value={r.unitPrice} onChange={e => updateRow(r.itemId, { unitPrice: Math.max(0, Number(e.target.value)) })}
                          className="w-20 text-center text-sm font-mono border border-border rounded-md py-1 bg-card focus:ring-2 focus:ring-primary focus:outline-none" title={t('common.price')} />
                        <button onClick={() => setNewRows(newRows.filter(x => x.itemId !== r.itemId))} className="p-1 text-muted-foreground hover:text-destructive"><Trash2 size={14} /></button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="border-t border-border pt-3 space-y-1 text-sm">
                <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">{t('exchange.returnedTotal')} ({isRTL ? 'شامل الضريبة' : 'incl. VAT'})</span>
                  <span className="font-mono">{formatCurrency(returnedTotal)}{exchangeTotals.returnedTaxAmount > 0 ? ` (${isRTL ? 'ضريبة' : 'VAT'}: ${formatCurrency(exchangeTotals.returnedTaxAmount)})` : ''}</span>
                </div>
                <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">{t('exchange.newTotal')} ({isRTL ? 'شامل الضريبة' : 'incl. VAT'})</span>
                  <span className="font-mono">{formatCurrency(newTotal)}{exchangeTotals.newTaxAmount > 0 ? ` (${isRTL ? 'ضريبة' : 'VAT'}: ${formatCurrency(exchangeTotals.newTaxAmount)})` : ''}</span>
                </div>
                <div className={`flex justify-between font-bold ${isRTL ? 'flex-row-reverse' : ''}`}><span className="text-foreground">{t('exchange.priceDifference')}</span><span className={`font-mono ${priceDifference >= 0 ? 'text-primary' : 'text-emerald-600'}`}>{formatCurrency(priceDifference)}</span></div>
              </div>

              <div className="space-y-2">
                <div className={`flex justify-between text-xs text-muted-foreground ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <label>
                    {priceDifference < 0
                      ? (isRTL ? 'المبلغ المسترد للعميل من الفارق' : 'Cash Refunded to Customer')
                      : (isRTL ? 'المبلغ المحصّل من العميل' : 'Amount Collected from Customer')}
                  </label>
                  {priceDifference < 0 && (
                    <span>{isRTL ? `الحد المتاح: ${formatCurrency(maxRefundAvailable)}` : `Max refundable: ${formatCurrency(maxRefundAvailable)}`}</span>
                  )}
                </div>
                <input
                  type="number"
                  min={0}
                  max={priceDifference < 0 ? maxRefundAvailable : Math.max(0, priceDifference)}
                  disabled={isWalkIn || (priceDifference < 0 && maxRefundAvailable <= 0)}
                  value={priceDifference < 0 && maxRefundAvailable <= 0 ? '0' : paid}
                  onChange={e => { setPaidManuallyEdited(true); setPaid(e.target.value); }}
                  placeholder={priceDifference < 0 ? String(maxRefundAvailable) : String(Math.max(0, priceDifference))}
                  className={`${inp} font-mono disabled:opacity-60`}
                />
                {priceDifference > 0 && (
                  <select value={paymentMethod} onChange={e => setPaymentMethod(e.target.value as PaymentMethod)} className={inp}>
                    <option value="cash">{t('common.cash')}</option>
                    <option value="card">{t('common.card')}</option>
                    <option value="wallet">{t('common.wallet')}</option>
                  </select>
                )}
                <p className="text-[11px] text-muted-foreground mt-1">
                  {isWalkIn
                    ? (isRTL ? 'العميل النقدي يسدد أو يسترد الفارق بالكامل تلقائياً.' : 'Walk-in customers settle the exact difference automatically.')
                    : priceDifference < 0
                      ? (isRTL ? 'أدخل مبلغ الاسترداد النقدي (الرصيد المتبقي يُخصم من حساب العميل).' : 'Positive value represents cash refunded to the customer; remaining credit reduces AR.')
                      : (isRTL ? 'أدخل المبلغ المحصّل من العميل (أي متبقي يُسجل على حساب العميل).' : 'Enter amount collected; any unpaid balance stays on the customer AR.')}
                </p>
              </div>

              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('customers.notes')}</label>
                <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2} className={inp} />
              </div>

              {returnedItems.length > 0 && newRows.length === 0 && (
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  {isRTL ? 'أضف صنفًا بديلًا واحدًا على الأقل لإتمام الاستبدال (أو استخدم شاشة المرتجعات للإرجاع فقط).' : 'Add at least one replacement item to complete the exchange (or use Returns for a return only).'}
                </p>
              )}

              <div className={`flex justify-end gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button onClick={() => setShowModal(false)} className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground">{t('common.cancel')}</button>
                <button onClick={save} disabled={returnedItems.length === 0 || newRows.length === 0} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50">{t('common.save')}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
