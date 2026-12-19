import { displayLocale } from '@/lib/displayLocale';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Eye, Plus, ArrowLeftRight, Trash2, ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import { InvoiceView } from '@/components/invoice/InvoiceView';
import { cashAvailableForSale, useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { generateId, generateInvoiceNumber } from '@/db';
import { round2 } from '@/lib/money';
import { previewExchangeTotals } from '@/services/financials';
import { computeAllReturnQuantities, computeDefaultReturnQuantities } from '@/components/pos/posSession';
import {
  MAIN_WAREHOUSE_ID,
  getAuthorizedWarehouses,
  getItemInTransitQuantity,
  getItemWarehouseQuantity,
  hasWarehouseAccess,
  roundStock,
} from '@/services/warehouse';
import type { ExchangeInvoice, SaleItem, AuditLogEntry, PaymentMethod } from '@/types';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import { Button } from '@/components/ui/button';
import { CodeToken } from '@/components/ui/CodeToken';
import { StateFeedback } from '@/components/ui/StateFeedback';
import { ModalShell } from '@/components/ui/ModalShell';

const inp =
  'w-full px-3 py-2 border border-border rounded-[10px] text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground';

export function Exchange() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, tryCommit } = useApp();
  const { user, can } = useAuth();
  const { exchanges, salesInvoices, customers, items, activeBranchId } = state.data;
  const eligibleInvoices = salesInvoices.filter(
    i => (i.lifecycleStatus || 'posted') === 'posted' && (!activeBranchId || !i.branchId || i.branchId === activeBranchId),
  );

  const [showModal, setShowModal] = useState(false);
  const [viewExchange, setViewExchange] = useState<ExchangeInvoice | null>(null);
  const [invoiceId, setInvoiceId] = useState('');
  const [legacyReturnWarehouseId, setLegacyReturnWarehouseId] = useState('');
  const [replacementWarehouseId, setReplacementWarehouseId] = useState('');
  const [returnedQtys, setReturnedQtys] = useState<Record<string, number>>({});
  const [newRows, setNewRows] = useState<SaleItem[]>([]);
  const [addItemId, setAddItemId] = useState('');
  const [paid, setPaid] = useState('');
  const [paidManuallyEdited, setPaidManuallyEdited] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [notes, setNotes] = useState('');

  const authorizedWarehouses = useMemo(
    () => getAuthorizedWarehouses(state.data, user, activeBranchId),
    [state.data, user, activeBranchId],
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

  const totalReturnedSum = useMemo(
    () => round2(exchanges.reduce((s, e) => s + (e.returnedTotal || 0), 0)),
    [exchanges],
  );
  const totalNewSum = useMemo(
    () => round2(exchanges.reduce((s, e) => s + (e.newTotal || 0), 0)),
    [exchanges],
  );

  const selectedInvoice = eligibleInvoices.find(i => i.id === invoiceId);
  const returnWarehouseId = selectedInvoice?.warehouseId
    ? selectedInvoice.warehouseId
    : (authorizedWarehouses.length === 1 ? authorizedWarehouses[0].id : legacyReturnWarehouseId);
  const hasReturnWarehouseAccess = Boolean(
    returnWarehouseId && hasWarehouseAccess(state.data, returnWarehouseId, user, activeBranchId),
  );
  const effectiveReplacementWarehouseId = replacementWarehouseId
    || (hasReturnWarehouseAccess ? returnWarehouseId : '')
    || authorizedWarehouses.find(w => w.id === MAIN_WAREHOUSE_ID)?.id
    || authorizedWarehouses[0]?.id
    || '';
  const hasReplacementWarehouseAccess = Boolean(
    effectiveReplacementWarehouseId && hasWarehouseAccess(state.data, effectiveReplacementWarehouseId, user, activeBranchId),
  );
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
  const totalReturnedQty = roundStock(returnedItems.reduce((sum, li) => sum + li.quantity, 0));
  const totalAvailableToReturn = selectedInvoice
    ? roundStock(Object.values(computeAllReturnQuantities(selectedInvoice, state.data.returns || [], exchanges)).reduce((sum, q) => sum + q, 0))
    : 0;
  const hasValidReturnedItems = returnedItems.length > 0 && totalReturnedQty > 0 && returnedTotal > 0;
  const isWalkIn = !selectedInvoice?.customerId;
  const maxRefundAvailable = priceDifference < 0
    ? round2(Math.min(Math.abs(priceDifference), selectedInvoice ? cashAvailableForSale(state.data, selectedInvoice) : 0))
    : 0;

  const allowNegativeStock = state.data.sectorProfile?.allowNegativeStock === true;
  const getAvailableReplacementStock = (itemId: string) => {
    if (!effectiveReplacementWarehouseId) return 0;
    const item = items.find(i => i.id === itemId);
    const dbStock = item
      ? getItemWarehouseQuantity(item, effectiveReplacementWarehouseId, getItemInTransitQuantity(state.data, itemId))
      : 0;
    const returnedNow = returnWarehouseId === effectiveReplacementWarehouseId
      ? returnedItems.filter(r => r.itemId === itemId).reduce((sum, r) => roundStock(sum + r.quantity), 0)
      : 0;
    return roundStock(dbStock + returnedNow);
  };

  useEffect(() => {
    if (!showModal) return;
    if (isWalkIn || !paidManuallyEdited) {
      const targetAmt = priceDifference < 0 ? maxRefundAvailable : Math.max(0, priceDifference);
      setPaid(targetAmt > 0 ? String(targetAmt) : '0');
    }
  }, [showModal, priceDifference, maxRefundAvailable, isWalkIn, paidManuallyEdited]);

  const openNew = () => {
    const defaultWh = authorizedWarehouses.find(w => w.id === MAIN_WAREHOUSE_ID)?.id || authorizedWarehouses[0]?.id || '';
    setInvoiceId('');
    setLegacyReturnWarehouseId(authorizedWarehouses.length === 1 ? authorizedWarehouses[0].id : '');
    setReplacementWarehouseId(defaultWh);
    setReturnedQtys({}); setNewRows([]); setAddItemId(''); setPaid(''); setPaidManuallyEdited(false); setPaymentMethod('cash'); setNotes(''); setShowModal(true);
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
    if (!selectedInvoice) {
      toast.error(isRTL ? 'اختر الفاتورة الأصلية أولاً لإتمام الاستبدال.' : 'Select the original invoice first to create an exchange.');
      return;
    }
    if (!hasValidReturnedItems) {
      toast.error(
        isRTL
          ? 'يجب اختيار صنف مرتجع واحد على الأقل بكمية وقيمة أكبر من صفر لإتمام الاستبدال.'
          : 'Select at least one returned item with quantity and value greater than zero to create an exchange.',
      );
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
    if (!returnWarehouseId || !hasReturnWarehouseAccess || !effectiveReplacementWarehouseId || !hasReplacementWarehouseAccess) {
      toast.error(isRTL
        ? 'تحقق من صلاحية مخزن الإرجاع ومخزن الصنف البديل قبل الحفظ.'
        : 'Verify authorization for both return and replacement warehouses before saving.');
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
      warehouseId: effectiveReplacementWarehouseId,
      returnWarehouseId,
      replacementWarehouseId: effectiveReplacementWarehouseId,
      notes: notes.trim(),
      createdAt: new Date().toISOString(),
      createdBy: user?.name || 'System',
    };
    if (!tryCommit({ type: 'ADD_EXCHANGE', payload: ex })) return;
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
    <div className="space-y-6">
      <PageHeader
        title={t('exchange.title')}
        subtitle={isRTL ? 'استبدال الأصناف بين المخازن وحساب الفارق الضريبي والمالي بدقة' : 'Process item exchanges, warehouse routing, and net price differences'}
        actions={
          can('exchange', 'create') ? (
            <Button type="button" onClick={openNew}>
              <Plus size={16} />
              {t('exchange.newExchange')}
            </Button>
          ) : undefined
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard
          title={t('exchange.title')}
          value={<bdi dir="ltr" className="bidi-isolate">{exchanges.length}</bdi>}
          icon={<ArrowLeftRight size={18} />}
          iconTone="primary"
        />
        <StatCard
          title={t('exchange.returnedTotal')}
          value={<bdi dir="ltr" className="bidi-isolate">{formatCurrency(totalReturnedSum)}</bdi>}
          icon={<ArrowDownLeft size={18} />}
          iconTone="warning"
        />
        <StatCard
          title={t('exchange.newTotal')}
          value={<bdi dir="ltr" className="bidi-isolate">{formatCurrency(totalNewSum)}</bdi>}
          icon={<ArrowUpRight size={18} />}
          iconTone="success"
        />
      </div>

      {exchanges.length === 0 ? (
        <StateFeedback
          state="empty"
          title={t('exchange.empty')}
          description={isRTL ? 'ابدأ عملية استبدال جديدة باختيار الفاتورة الأصلية والصنف البديل.' : 'Start a new exchange by selecting an eligible invoice and replacement items.'}
          actionLabel={can('exchange', 'create') ? t('exchange.newExchange') : undefined}
          onAction={can('exchange', 'create') ? openNew : undefined}
        />
      ) : (
        <div className="bg-card rounded-xl border border-border overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-container-low text-xs text-muted-foreground border-b border-border">
                  <th className="px-4 py-3 text-start font-semibold">{t('exchange.exchangeNumber')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('returns.originalInvoice')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('common.customer')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('exchange.returnedTotal')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('exchange.newTotal')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('exchange.priceDifference')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('common.date')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {exchanges.slice().reverse().map(e => (
                  <tr key={e.id} className="hover:bg-surface-container-low transition-colors">
                    <td className="px-4 py-3"><CodeToken className="text-primary font-semibold text-xs">{e.exchangeNumber}</CodeToken></td>
                    <td className="px-4 py-3"><CodeToken className="text-muted-foreground text-xs">{e.originalInvoiceNumber}</CodeToken></td>
                    <td className="px-4 py-3 font-medium text-foreground">{e.customerName}</td>
                    <td className="px-4 py-3"><bdi dir="ltr" className="font-mono tabular-nums bidi-isolate">{formatCurrency(e.returnedTotal)}</bdi></td>
                    <td className="px-4 py-3"><bdi dir="ltr" className="font-mono tabular-nums bidi-isolate">{formatCurrency(e.newTotal)}</bdi></td>
                    <td className={`px-4 py-3 font-semibold ${e.priceDifference >= 0 ? 'text-primary' : 'text-emerald-600 dark:text-emerald-400'}`}>
                      <bdi dir="ltr" className="font-mono tabular-nums bidi-isolate">{formatCurrency(e.priceDifference)}</bdi>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground whitespace-nowrap"><CodeToken className="text-xs">{new Date(e.createdAt).toLocaleDateString(displayLocale(isRTL))}</CodeToken></td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <button
                        type="button"
                        aria-label={t('invoice.view')}
                        title={t('invoice.view')}
                        onClick={() => setViewExchange(e)}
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
        title={t('exchange.newExchange')}
        icon={<ArrowLeftRight size={18} />}
        size="2xl"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setShowModal(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              onClick={save}
              disabled={!selectedInvoice || !hasValidReturnedItems || newRows.length === 0 || !hasReturnWarehouseAccess || !hasReplacementWarehouseAccess}
            >
              {t('common.save')}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">{t('returns.originalInvoice')}</label>
            <select
              value={invoiceId}
              onChange={e => {
                const nextInvId = e.target.value;
                setInvoiceId(nextInvId);
                setPaidManuallyEdited(false);
                const inv = eligibleInvoices.find(i => i.id === nextInvId);
                setReturnedQtys(inv ? computeDefaultReturnQuantities(inv, state.data.returns || [], exchanges) : {});
                if (inv?.warehouseId && hasWarehouseAccess(state.data, inv.warehouseId, user, activeBranchId)) {
                  setReplacementWarehouseId(inv.warehouseId);
                }
              }}
              className={inp}
            >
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
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'مخزن الإرجاع' : 'Return Warehouse'}</label>
                {selectedInvoice.warehouseId ? (
                  <div className={`px-3 py-2 rounded-[10px] border text-xs font-medium ${hasReturnWarehouseAccess ? 'border-border bg-surface-container-low text-foreground' : 'border-destructive/40 bg-destructive/10 text-destructive'}`}>
                    {warehouseLabel(selectedInvoice.warehouseId)}
                    {!hasReturnWarehouseAccess && (
                      <span className="block mt-0.5 font-normal">
                        {isRTL ? 'غير مصرح لك بهذا المخزن' : 'Unauthorized warehouse'}
                      </span>
                    )}
                  </div>
                ) : authorizedWarehouses.length <= 1 ? (
                  <div className="px-3 py-2 rounded-[10px] border border-border bg-surface-container-low text-xs font-medium text-foreground">
                    {authorizedWarehouses[0] ? warehouseLabel(authorizedWarehouses[0].id) : (isRTL ? 'لا يوجد مخزن مصرح' : 'No authorized warehouse')}
                  </div>
                ) : (
                  <select value={legacyReturnWarehouseId} onChange={e => setLegacyReturnWarehouseId(e.target.value)} className={inp}>
                    <option value="">{isRTL ? 'اختر مخزن الإرجاع...' : 'Select return warehouse...'}</option>
                    {authorizedWarehouses.map(wh => (
                      <option key={wh.id} value={wh.id}>{isRTL ? (wh.nameAr || wh.name) : (wh.name || wh.nameAr)}</option>
                    ))}
                  </select>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'مخزن الصنف البديل' : 'Replacement Warehouse'}</label>
                {authorizedWarehouses.length === 0 ? (
                  <div className="px-3 py-2 rounded-[10px] border border-destructive/40 bg-destructive/10 text-destructive text-xs">
                    {isRTL ? 'لا يوجد مخزن مصرح به' : 'No authorized warehouse'}
                  </div>
                ) : (
                  <select
                    value={effectiveReplacementWarehouseId}
                    onChange={e => setReplacementWarehouseId(e.target.value)}
                    className={inp}
                  >
                    {authorizedWarehouses.map(wh => (
                      <option key={wh.id} value={wh.id}>{isRTL ? (wh.nameAr || wh.name) : (wh.name || wh.nameAr)}</option>
                    ))}
                  </select>
                )}
              </div>
            </div>
          )}

          {selectedInvoice && (
            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <p className="text-xs font-semibold text-muted-foreground">{t('exchange.returnedItems')}</p>
                {totalAvailableToReturn > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setReturnedQtys(computeAllReturnQuantities(selectedInvoice, state.data.returns || [], exchanges))}
                      className="text-xs font-medium text-primary hover:underline"
                    >
                      {isRTL ? 'تحديد الكل' : 'Select All'}
                    </button>
                    {totalReturnedQty > 0 && (
                      <button
                        type="button"
                        onClick={() => setReturnedQtys({})}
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
                  const prevBefore = selectedInvoice.items.slice(0, index).reduce((s, p, pi) => p.itemId === li.itemId ? s + Math.max(0, returnedQtys[`${pi}:${p.itemId}`] ?? 0) : s, 0);
                  const available = Math.max(0, roundStock(li.quantity - (returnedQuantityByItem.get(li.itemId) || 0) - prevBefore));
                  const currentQty = Math.max(0, Math.min(available, returnedQtys[lineKey] ?? returnedQtys[li.itemId] ?? 0));
                  const isSelected = currentQty > 0;
                  const unitNet = li.quantity > 0 ? round2(li.total / li.quantity) : li.unitPrice;
                  return (
                    <div key={lineKey} className={`flex items-center justify-between gap-3 p-3 transition-colors ${isSelected ? 'bg-primary/5' : 'bg-card'}`}>
                      <label className="flex items-center gap-2.5 flex-1 min-w-0 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          disabled={available <= 0}
                          onChange={e => setReturnedQtys({
                            ...returnedQtys,
                            [lineKey]: e.target.checked ? available : 0,
                          })}
                          aria-label={`${isRTL ? 'إرجاع' : 'Return'} ${li.itemName}`}
                          className="h-4 w-4 rounded border-border accent-primary shrink-0 disabled:opacity-40"
                        />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-foreground truncate">{li.itemName}</p>
                          <p className="text-xs text-muted-foreground font-mono tabular-nums mt-0.5">
                            <bdi dir="ltr" className="bidi-isolate">{formatCurrency(unitNet)} × {li.quantity}</bdi> ({isRTL ? 'متاح' : 'Avail'}: {available})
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
                          setReturnedQtys({ ...returnedQtys, [lineKey]: safeVal });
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
                    ? 'تم إرجاع أو استبدال جميع أصناف هذه الفاتورة بالكامل — لا توجد كميات متاحة للاستبدال.'
                    : 'All items on this invoice have already been returned or exchanged.'}
                </p>
              ) : !hasValidReturnedItems && (
                <p role="alert" data-testid="exchange-zero-returned-warning" className="mt-2 text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-600/25 rounded-[10px] px-3 py-2">
                  {isRTL
                    ? 'حدد صنفاً مرتجعاً واحداً على الأقل (بكمية أكبر من صفر) ليُحتسب فارق السعر بشكل صحيح قبل الحفظ.'
                    : 'Select at least one returned item (quantity > 0) so the price difference reflects the returned value before saving.'}
                </p>
              )}
            </div>
          )}

          <div>
            <p className="text-xs font-semibold text-muted-foreground mb-1.5">{t('exchange.newItems')}</p>
            <div className="flex gap-2 mb-2">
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
              <div className="border border-border rounded-xl divide-y divide-border overflow-hidden">
                {newRows.map(r => (
                  <div key={r.itemId} className="flex items-center gap-2 p-2.5 bg-card">
                    <p className="flex-1 min-w-0 text-sm font-medium text-foreground truncate">{r.itemName}</p>
                    <input
                      type="number"
                      min={1}
                      value={r.quantity}
                      onChange={e => updateRow(r.itemId, { quantity: Math.max(1, Number(e.target.value)) })}
                      className="w-16 text-center text-sm font-mono tabular-nums border border-border rounded-[10px] py-1 bg-surface-container-low text-foreground focus:ring-2 focus:ring-primary focus:outline-none"
                      title={t('common.quantity')}
                    />
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={r.unitPrice}
                      onChange={e => updateRow(r.itemId, { unitPrice: Math.max(0, Number(e.target.value)) })}
                      className="w-24 text-center text-sm font-mono tabular-nums border border-border rounded-[10px] py-1 bg-surface-container-low text-foreground focus:ring-2 focus:ring-primary focus:outline-none"
                      title={t('common.price')}
                    />
                    <button
                      type="button"
                      aria-label={isRTL ? 'إزالة بند الاستبدال' : 'Remove exchange line'}
                      onClick={() => setNewRows(newRows.filter(x => x.itemId !== r.itemId))}
                      className="p-1.5 rounded-[8px] text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl bg-surface-container-low border border-border p-3.5 space-y-1.5 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t('exchange.returnedTotal')} ({isRTL ? 'شامل الضريبة' : 'incl. VAT'})</span>
              <span className="font-mono tabular-nums">
                <bdi dir="ltr" className="bidi-isolate">{formatCurrency(returnedTotal)}</bdi>
                {exchangeTotals.returnedTaxAmount > 0 ? ` (${isRTL ? 'ضريبة' : 'VAT'}: ${formatCurrency(exchangeTotals.returnedTaxAmount)})` : ''}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t('exchange.newTotal')} ({isRTL ? 'شامل الضريبة' : 'incl. VAT'})</span>
              <span className="font-mono tabular-nums">
                <bdi dir="ltr" className="bidi-isolate">{formatCurrency(newTotal)}</bdi>
                {exchangeTotals.newTaxAmount > 0 ? ` (${isRTL ? 'ضريبة' : 'VAT'}: ${formatCurrency(exchangeTotals.newTaxAmount)})` : ''}
              </span>
            </div>
            <div className="flex justify-between font-bold border-t border-border pt-2">
              <span className="text-foreground">{t('exchange.priceDifference')}</span>
              <bdi dir="ltr" className={`font-mono tabular-nums bidi-isolate ${priceDifference >= 0 ? 'text-primary' : 'text-emerald-600 dark:text-emerald-400'}`}>
                {formatCurrency(priceDifference)}
              </bdi>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex justify-between text-xs text-muted-foreground">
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
              className={`${inp} font-mono tabular-nums disabled:opacity-60`}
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
            <label className="block text-xs font-medium text-muted-foreground mb-1">{t('customers.notes')}</label>
            <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2} className={inp} />
          </div>

          {returnedItems.length > 0 && newRows.length === 0 && (
            <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-600/25 rounded-[10px] px-3 py-2">
              {isRTL ? 'أضف صنفًا بديلًا واحدًا على الأقل لإتمام الاستبدال (أو استخدم شاشة المرتجعات للإرجاع فقط).' : 'Add at least one replacement item to complete the exchange (or use Returns for a return only).'}
            </p>
          )}
        </div>
      </ModalShell>

      {viewExchange && (
        <InvoiceView
          invoice={viewExchange}
          type="exchange"
          party={customers.find(c => c.id === viewExchange.customerId)}
          onClose={() => setViewExchange(null)}
        />
      )}
    </div>
  );
}
