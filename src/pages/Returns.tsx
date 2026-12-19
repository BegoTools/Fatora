import { displayLocale } from '@/lib/displayLocale';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Eye, Plus, RotateCcw, Banknote, Receipt } from 'lucide-react';
import { InvoiceView } from '@/components/invoice/InvoiceView';
import { cashAvailableForSale, useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { generateId, generateInvoiceNumber } from '@/db';
import { round2 } from '@/lib/money';
import { getInvoiceEffectiveRemaining } from '@/services/treasuryControls';
import { getAuthorizedWarehouses, hasWarehouseAccess } from '@/services/warehouse';
import { computeAllReturnQuantities, computeDefaultReturnQuantities } from '@/components/pos/posSession';
import type { ReturnInvoice, SaleItem, AuditLogEntry } from '@/types';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import { Button } from '@/components/ui/button';
import { CodeToken } from '@/components/ui/CodeToken';
import { StateFeedback } from '@/components/ui/StateFeedback';
import { ModalShell } from '@/components/ui/ModalShell';

const invoicePageSize = 100;
const inp =
  'w-full px-3 py-2 border border-border rounded-[10px] text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground';

export function Returns() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, tryCommit } = useApp();
  const { user, can } = useAuth();
  const { returns, salesInvoices, customers } = state.data;

  const [showModal, setShowModal] = useState(false);
  const [invoiceId, setInvoiceId] = useState('');
  const [invoiceQuery, setInvoiceQuery] = useState('');
  const [invoicePage, setInvoicePage] = useState(0);
  const [legacyWarehouseId, setLegacyWarehouseId] = useState('');
  const [qtys, setQtys] = useState<Record<string, number>>({});
  const [refund, setRefund] = useState('');
  const [refundManuallyEdited, setRefundManuallyEdited] = useState(false);
  const [notes, setNotes] = useState('');
  const [viewReturn, setViewReturn] = useState<ReturnInvoice | null>(null);

  const authorizedWarehouses = useMemo(
    () => getAuthorizedWarehouses(state.data, user, state.data.activeBranchId),
    [state.data, user],
  );
  const warehouseLabel = (whId?: string) => {
    if (!whId) return '—';
    const wh = (state.data.warehouses || []).find(w => w.id === whId);
    if (!wh) return whId;
    return isRTL ? (wh.nameAr || wh.name) : (wh.name || wh.nameAr);
  };

  const currencySymbol = state.data.company.currencySymbol || '';
  const formatCurrency = (v: number) =>
    `${round2(v || 0).toLocaleString(displayLocale(isRTL), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currencySymbol}`;

  const totalReturnsValue = useMemo(
    () => round2(returns.reduce((s, r) => s + (r.total || 0), 0)),
    [returns],
  );
  const totalRefundedCash = useMemo(
    () => round2(returns.reduce((s, r) => s + (r.refund || 0), 0)),
    [returns],
  );

  const branchId = state.data.activeBranchId;
  const eligibleInvoices = useMemo(() => showModal ? salesInvoices.filter(i =>
    (i.lifecycleStatus || 'posted') === 'posted' && (!branchId || !i.branchId || i.branchId === branchId)
  ).reverse() : [], [showModal, salesInvoices, branchId]);
  const matchingInvoices = useMemo(() => {
    const query = invoiceQuery.trim().toLowerCase();
    return query ? eligibleInvoices.filter(i =>
      `#${i.invoiceNumber} ${i.customerName}`.toLowerCase().includes(query)
    ) : eligibleInvoices;
  }, [eligibleInvoices, invoiceQuery]);
  const pageCount = Math.max(1, Math.ceil(matchingInvoices.length / invoicePageSize));
  const page = Math.min(invoicePage, pageCount - 1);
  const pageInvoices = matchingInvoices.slice(page * invoicePageSize, (page + 1) * invoicePageSize);
  const selectedInvoice = pageInvoices.find(i => i.id === invoiceId);
  const selectInvoice = (id: string) => {
    setInvoiceId(id);
    const inv = pageInvoices.find(i => i.id === id) || eligibleInvoices.find(i => i.id === id);
    setQtys(inv ? computeDefaultReturnQuantities(inv, returns, state.data.exchanges || []) : {});
    setRefundManuallyEdited(false);
  };
  const resolvedWarehouseId = selectedInvoice?.warehouseId
    ? selectedInvoice.warehouseId
    : (authorizedWarehouses.length === 1 ? authorizedWarehouses[0].id : legacyWarehouseId);
  const hasReturnWarehouseAccess = Boolean(
    resolvedWarehouseId && hasWarehouseAccess(state.data, resolvedWarehouseId, user, state.data.activeBranchId),
  );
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
  const totalReturnedQty = round2(returnItems.reduce((s, li) => s + li.quantity, 0));
  const totalAvailableToReturn = selectedInvoice
    ? round2(Object.values(computeAllReturnQuantities(selectedInvoice, returns, state.data.exchanges || [])).reduce((sum, q) => sum + q, 0))
    : 0;
  const hasValidReturnItems = returnItems.length > 0 && totalReturnedQty > 0 && returnTotal > 0;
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
    setInvoiceQuery('');
    setInvoicePage(0);
    setInvoiceId('');
    setLegacyWarehouseId(authorizedWarehouses.length === 1 ? authorizedWarehouses[0].id : '');
    setQtys({}); setRefund(''); setRefundManuallyEdited(false); setNotes(''); setShowModal(true);
  };

  const save = () => {
    if (!selectedInvoice) {
      toast.error(isRTL ? 'اختر الفاتورة الأصلية أولاً.' : 'Select the original invoice first.');
      return;
    }
    if (!hasValidReturnItems) {
      toast.error(
        isRTL
          ? 'يجب تحديد صنف واحد على الأقل بكمية وقيمة أكبر من صفر لتسجيل المرتجع.'
          : 'Select at least one item with quantity and value greater than zero to record a return.',
      );
      return;
    }
    if (!resolvedWarehouseId || !hasReturnWarehouseAccess) {
      toast.error(isRTL
        ? 'اختر مخزناً مصرحاً به أو تأكد من صلاحيتك على مخزن الفاتورة الأصلية.'
        : 'Select an authorized warehouse or verify access to the original invoice warehouse.');
      return;
    }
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
      warehouseId: resolvedWarehouseId,
      notes: notes.trim(),
      createdAt: new Date().toISOString(),
      createdBy: user?.name || 'System',
    };
    if (!tryCommit({ type: 'ADD_RETURN', payload: ret })) return;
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
    <div className="space-y-6">
      <PageHeader
        title={t('returns.title')}
        subtitle={isRTL ? 'مراجعة وتسجيل مرتجعات المبيعات المرتبطة بالفواتير والمخازن' : 'Process and track customer returns linked to original sales invoices'}
        actions={
          can('returns', 'create') ? (
            <Button type="button" onClick={openNew}>
              <Plus size={16} />
              {t('returns.newReturn')}
            </Button>
          ) : undefined
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard
          title={t('returns.title')}
          value={<bdi dir="ltr" className="bidi-isolate">{returns.length}</bdi>}
          icon={<RotateCcw size={18} />}
          iconTone="primary"
        />
        <StatCard
          title={t('returns.returnTotal')}
          value={<bdi dir="ltr" className="bidi-isolate">{formatCurrency(totalReturnsValue)}</bdi>}
          icon={<Receipt size={18} />}
          iconTone="warning"
        />
        <StatCard
          title={t('returns.refund')}
          value={<bdi dir="ltr" className="bidi-isolate">{formatCurrency(totalRefundedCash)}</bdi>}
          icon={<Banknote size={18} />}
          iconTone="error"
        />
      </div>

      {returns.length === 0 ? (
        <StateFeedback
          state="empty"
          title={t('returns.empty')}
          description={isRTL ? 'يمكنك تسجيل مرتجع جديد من الزر أعلاه لاختيار الفاتورة الأصلية.' : 'Create a new return above by selecting an eligible posted sale.'}
          actionLabel={can('returns', 'create') ? t('returns.newReturn') : undefined}
          onAction={can('returns', 'create') ? openNew : undefined}
        />
      ) : (
        <div className="bg-card rounded-xl border border-border overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-container-low text-xs text-muted-foreground border-b border-border">
                  <th className="px-4 py-3 text-start font-semibold">{t('returns.returnNumber')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('returns.originalInvoice')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('common.customer')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{isRTL ? 'المخزن' : 'Warehouse'}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('common.items')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('common.total')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('returns.refund')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('common.date')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {returns.slice().reverse().map(r => (
                  <tr key={r.id} className="hover:bg-surface-container-low transition-colors">
                    <td className="px-4 py-3"><CodeToken className="text-primary font-semibold text-xs">{r.returnNumber}</CodeToken></td>
                    <td className="px-4 py-3"><CodeToken className="text-muted-foreground text-xs">{r.originalInvoiceNumber}</CodeToken></td>
                    <td className="px-4 py-3 font-medium text-foreground">{r.customerName}</td>
                    <td className="px-4 py-3 text-xs text-muted-foreground">{warehouseLabel(r.warehouseId)}</td>
                    <td className="px-4 py-3 text-muted-foreground font-numeric">{r.items.length}</td>
                    <td className="px-4 py-3"><bdi dir="ltr" className="font-mono tabular-nums bidi-isolate">{formatCurrency(r.total)}</bdi></td>
                    <td className="px-4 py-3 text-destructive font-medium"><bdi dir="ltr" className="font-mono tabular-nums bidi-isolate">{formatCurrency(r.refund)}</bdi></td>
                    <td className="px-4 py-3 text-muted-foreground whitespace-nowrap"><CodeToken className="text-xs">{new Date(r.createdAt).toLocaleDateString(displayLocale(isRTL))}</CodeToken></td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <button
                        type="button"
                        aria-label={t('invoice.view')}
                        title={t('invoice.view')}
                        onClick={() => setViewReturn(r)}
                        className="p-1.5 rounded-[8px] hover:bg-primary/10 text-primary transition-colors"
                      >
                        <Eye size={15} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <ModalShell
        open={showModal}
        onClose={() => setShowModal(false)}
        title={t('returns.newReturn')}
        icon={<RotateCcw size={18} />}
        size="lg"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setShowModal(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              onClick={save}
              disabled={!selectedInvoice || !hasValidReturnItems || !resolvedWarehouseId || !hasReturnWarehouseAccess}
            >
              {t('common.save')}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            {eligibleInvoices.length > invoicePageSize && (
              <div className="mb-2 space-y-2">
                <input id="return-sale-search" type="search" className={inp}
                  aria-label={isRTL ? 'بحث برقم الفاتورة أو اسم العميل' : 'Search by invoice number or customer'}
                  placeholder={isRTL ? 'رقم الفاتورة أو اسم العميل' : 'Invoice number or customer'}
                  value={invoiceQuery} onChange={e => {
                    setInvoiceQuery(e.target.value);
                    setInvoicePage(0);
                    selectInvoice('');
                  }} />
                <div className="flex items-center justify-between gap-2 text-sm">
                  <Button type="button" variant="outline" disabled={!page}
                    onClick={() => { setInvoicePage(page - 1); selectInvoice(''); }}>
                    {isRTL ? 'السابق' : 'Previous'}
                  </Button>
                  <span role="status">{matchingInvoices.length ? <bdi dir="ltr">{page + 1} / {pageCount}</bdi>
                    : (isRTL ? 'لا توجد نتائج' : 'No matches')}</span>
                  <Button type="button" variant="outline" disabled={page + 1 >= pageCount}
                    onClick={() => { setInvoicePage(page + 1); selectInvoice(''); }}>
                    {isRTL ? 'التالي' : 'Next'}
                  </Button>
                </div>
              </div>
            )}
            <label htmlFor="return-sale" className="block text-xs font-medium text-muted-foreground mb-1">{t('returns.originalInvoice')}</label>
            <select id="return-sale" value={selectedInvoice?.id ?? ''} onChange={e => selectInvoice(e.target.value)} className={inp}>
              <option value="">{t('returns.selectInvoice')}</option>
              {pageInvoices.map(i => (
                  <option key={i.id} value={i.id}>#{i.invoiceNumber} — {i.customerName} — {formatCurrency(i.total)}</option>
                ))}
            </select>
          </div>

          {selectedInvoice && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'مخزن الإرجاع' : 'Return Warehouse'}</label>
                {selectedInvoice.warehouseId ? (
                  <div className={`px-3 py-2 rounded-[10px] border text-xs font-medium ${hasReturnWarehouseAccess ? 'border-border bg-surface-container-low text-foreground' : 'border-destructive/40 bg-destructive/10 text-destructive'}`}>
                    {warehouseLabel(selectedInvoice.warehouseId)}
                    {!hasReturnWarehouseAccess && (
                      <span className="block mt-1 font-normal">
                        {isRTL ? 'ليست لديك صلاحية الإرجاع إلى مخزن هذه الفاتورة.' : 'You do not have access to this invoice warehouse.'}
                      </span>
                    )}
                  </div>
                ) : authorizedWarehouses.length === 0 ? (
                  <div className="px-3 py-2 rounded-[10px] border border-destructive/40 bg-destructive/10 text-destructive text-xs">
                    {isRTL ? 'لا يوجد مخزن مصرح به لتنفيذ المرتجع.' : 'No authorized warehouse available.'}
                  </div>
                ) : authorizedWarehouses.length === 1 ? (
                  <div className="px-3 py-2 rounded-[10px] border border-border bg-surface-container-low text-xs font-medium text-foreground">
                    {warehouseLabel(authorizedWarehouses[0].id)}
                  </div>
                ) : (
                  <select
                    value={legacyWarehouseId}
                    onChange={e => setLegacyWarehouseId(e.target.value)}
                    className={inp}
                  >
                    <option value="">{isRTL ? 'اختر مخزن الاستلام...' : 'Select receiving warehouse...'}</option>
                    {authorizedWarehouses.map(wh => (
                      <option key={wh.id} value={wh.id}>{isRTL ? (wh.nameAr || wh.name) : (wh.name || wh.nameAr)}</option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label className="text-xs font-medium text-muted-foreground">{t('common.items')}</label>
                  {totalAvailableToReturn > 0 && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setQtys(computeAllReturnQuantities(selectedInvoice, returns, state.data.exchanges || []))}
                        className="text-xs font-medium text-primary hover:underline"
                      >
                        {isRTL ? 'تحديد الكل' : 'Select All'}
                      </button>
                      {totalReturnedQty > 0 && (
                        <button
                          type="button"
                          onClick={() => setQtys({})}
                          className="text-xs font-medium text-muted-foreground hover:text-foreground hover:underline"
                        >
                          {isRTL ? 'مسح' : 'Clear'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <div className="border border-border rounded-xl divide-y divide-border overflow-hidden">
                  {selectedInvoice.items.map((li, index) => {
                    const lineKey = `${index}:${li.itemId}`;
                    const returnedBeforeThisLine = selectedInvoice.items.slice(0, index)
                      .reduce((sum, previous, previousIndex) => previous.itemId === li.itemId
                        ? sum + Math.max(0, qtys[`${previousIndex}:${previous.itemId}`] || 0)
                        : sum, 0);
                    const available = Math.max(0, round2(li.quantity - (returnedQuantityByItem.get(li.itemId) || 0) - returnedBeforeThisLine));
                    const currentQty = Math.max(0, Math.min(available, qtys[lineKey] || 0));
                    const isSelected = currentQty > 0;
                    return (
                      <div key={lineKey} className={`flex items-center justify-between gap-3 p-3 transition-colors ${isSelected ? 'bg-primary/5' : 'bg-card'}`}>
                        <label className="flex items-center gap-2.5 flex-1 min-w-0 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={available <= 0}
                            onChange={e => setQtys({
                              ...qtys,
                              [lineKey]: e.target.checked ? available : 0,
                            })}
                            aria-label={`${isRTL ? 'إرجاع' : 'Return'} ${li.itemName}`}
                            className="h-4 w-4 rounded border-border accent-primary shrink-0 disabled:opacity-40"
                          />
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium text-foreground truncate">{li.itemName}</p>
                            <p className="text-xs text-muted-foreground font-mono tabular-nums mt-0.5">
                              <bdi dir="ltr" className="bidi-isolate">{formatCurrency(li.unitPrice)} × {li.quantity}</bdi>
                              {' · '}
                              {isRTL ? 'المتاح للإرجاع' : 'Available'}: {available}
                            </p>
                          </div>
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={available}
                          disabled={available <= 0}
                          value={currentQty}
                          onChange={e => {
                            const parsed = Number(e.target.value);
                            const safeVal = Number.isFinite(parsed) ? Math.max(0, Math.min(available, parsed)) : 0;
                            setQtys({ ...qtys, [lineKey]: safeVal });
                          }}
                          aria-label={`${li.itemName} ${t('common.quantity')}`}
                          className="w-20 text-center text-sm font-mono tabular-nums border border-border rounded-[10px] py-1.5 bg-surface-container-low text-foreground focus:ring-2 focus:ring-primary focus:outline-none disabled:opacity-40"
                        />
                      </div>
                    );
                  })}
                </div>
                {totalAvailableToReturn <= 0 ? (
                  <p role="alert" className="mt-2 text-xs text-destructive bg-destructive/10 border border-destructive/30 rounded-[10px] px-3 py-2">
                    {isRTL
                      ? 'تم إرجاع أو استبدال جميع أصناف هذه الفاتورة بالكامل.'
                      : 'All items on this invoice have already been returned or exchanged.'}
                  </p>
                ) : !hasValidReturnItems && (
                  <p role="alert" data-testid="return-zero-qty-warning" className="mt-2 text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-600/25 rounded-[10px] px-3 py-2">
                    {isRTL
                      ? 'حدد صنفاً واحداً على الأقل بكمية أكبر من صفر لتسجيل المرتجع.'
                      : 'Select at least one item with quantity greater than zero to record a return.'}
                  </p>
                )}
              </div>
            </div>
          )}

          <div className="rounded-xl bg-surface-container-low border border-border p-3.5 space-y-2">
            <div className="flex justify-between text-sm font-semibold">
              <span className="text-muted-foreground">{t('returns.returnTotal')}</span>
              <bdi dir="ltr" className="font-mono text-primary tabular-nums bidi-isolate">{formatCurrency(returnTotal)}</bdi>
            </div>
            {returnTaxAmt > 0 && (
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>{isRTL ? 'تشمل ضريبة القيمة المضافة المستردة' : 'Includes Reversed VAT'}</span>
                <bdi dir="ltr" className="font-mono tabular-nums bidi-isolate">{formatCurrency(returnTaxAmt)}</bdi>
              </div>
            )}
          </div>

          <div>
            <div className="flex justify-between text-xs text-muted-foreground mb-1">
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
              className={`${inp} font-mono tabular-nums disabled:opacity-50`}
            />
            <p className="text-[11px] text-muted-foreground mt-1">
              {isUnpaidCreditInvoice
                ? (isRTL ? 'الفاتورة أصلها آجل غير مدفوع — قيمة المرتجع تُخصم تلقائياً من رصيد العميل دون صرف نقدية.' : 'Original sale was unpaid credit — return reduces customer balance with no cash disbursement.')
                : t('returns.refundHint')}
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">{t('customers.notes')}</label>
            <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2} className={inp} />
          </div>
        </div>
      </ModalShell>

      {viewReturn && (
        <InvoiceView
          invoice={viewReturn}
          type="return"
          party={customers.find(c => c.id === viewReturn.customerId)}
          onClose={() => setViewReturn(null)}
        />
      )}
    </div>
  );
}
