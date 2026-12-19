import { displayLocale } from '@/lib/displayLocale';
import { useTranslation } from 'react-i18next';
import {
  ShoppingCart,
  Package,
  Minus,
  Plus,
  Trash2,
  Banknote,
  CreditCard,
  Wallet,
  ArrowLeftRight,
  Receipt,
  CheckCircle2,
  WifiOff,
  AlertTriangle,
} from 'lucide-react';
import type { Customer, ExtraCharge, Item } from '@/types';
import {
  computePosPaymentSummary,
  type PosPaymentMethod,
  type PosPaymentSummary,
  type PosSplitTender,
  type SuspendedSale,
} from './posSession';
import { SplitTenderPanel } from './SplitTenderPanel';
import { Button } from '@/components/ui/button';

export interface PosCartItem {
  item: Item;
  quantity: number;
  unitPrice: number;
  discount: number;
  unitFactor?: number;
  unitName?: string;
}

interface PosCartPanelProps {
  isRTL: boolean;
  currencySymbol: string;
  cart: PosCartItem[];
  suspendedSales: SuspendedSale[];
  onResumeSuspended: (sale: SuspendedSale) => void;
  items: Item[];
  selectedWarehouseId: string;
  selectedWarehouseLabel: string;
  allowNegStock: boolean;
  itemWarehouseQty: (item: Item, warehouseId?: string) => number;
  isFractionalItem: (item: Item) => boolean;
  onUpdateQuantity: (itemId: string, delta: number) => void;
  onSetQuantity: (itemId: string, value: number) => void;
  onSetPrice: (itemId: string, value: number) => void;
  onSetDiscount: (itemId: string, value: number) => void;
  onChangePackUnit: (itemId: string, factor: number, nextQty: number) => void;
  onRemoveFromCart: (itemId: string) => void;
  canEditInvoiceDate: boolean;
  maxBusinessDay: string;
  invoiceDate: string;
  onInvoiceDateChange: (value: string) => void;
  maxDiscountPct: number;
  managerApproval: { approverName: string; reason: string; approvedAt: string } | null;
  onOpenApprovalModal: () => void;
  selectedCustomer: string;
  onSelectCustomer: (customerId: string) => void;
  customers: Customer[];
  cartSubtotal: number;
  cartDiscount: number;
  cartTaxAmount: number;
  cartTaxableAmount: number;
  defaultTaxRate: number;
  grandTotalDue: number;
  previousBalance: number;
  extraCharges: ExtraCharge[];
  extraChargeDesc: string;
  extraChargeAmount: string;
  onExtraChargeDescChange: (value: string) => void;
  onExtraChargeAmountChange: (value: string) => void;
  onAddExtraCharge: () => void;
  paymentMethod: PosPaymentMethod;
  onSelectPaymentMethod: (method: PosPaymentMethod) => void;
  amountPaid: string;
  onAmountPaidChange: (value: string) => void;
  change: number;
  checkoutPayment: number;
  paymentSummary?: PosPaymentSummary;
  splitTenders: PosSplitTender[];
  onSplitTendersChange: (tenders: PosSplitTender[]) => void;
  cartShortfalls: Array<{ itemId: string; name: string; needed: number; available: number }>;
  editingInvoiceId: string | null;
  canCreateSale: boolean;
  canEditSale: boolean;
  onCheckout: (status: 'posted' | 'draft') => void;
  onCancelEdit: () => void;
  onSuspend: () => void;
  onClearCart: () => void;
  saveReadiness: 'ready' | 'offline' | 'conflict';
  formatCurrency: (value: number) => string;
}

/** POS cart, customer, totals, payment split, save readiness, and checkout controls. */
export function PosCartPanel({
  isRTL,
  currencySymbol,
  cart,
  suspendedSales,
  onResumeSuspended,
  items,
  selectedWarehouseId,
  selectedWarehouseLabel,
  allowNegStock,
  itemWarehouseQty,
  isFractionalItem,
  onUpdateQuantity,
  onSetQuantity,
  onSetPrice,
  onSetDiscount,
  onChangePackUnit,
  onRemoveFromCart,
  canEditInvoiceDate,
  maxBusinessDay,
  invoiceDate,
  onInvoiceDateChange,
  maxDiscountPct,
  managerApproval,
  onOpenApprovalModal,
  selectedCustomer,
  onSelectCustomer,
  customers,
  cartSubtotal,
  cartDiscount,
  cartTaxAmount,
  cartTaxableAmount,
  defaultTaxRate,
  grandTotalDue,
  previousBalance,
  extraCharges,
  extraChargeDesc,
  extraChargeAmount,
  onExtraChargeDescChange,
  onExtraChargeAmountChange,
  onAddExtraCharge,
  paymentMethod,
  onSelectPaymentMethod,
  amountPaid,
  onAmountPaidChange,
  change,
  checkoutPayment,
  paymentSummary,
  splitTenders,
  onSplitTendersChange,
  cartShortfalls,
  editingInvoiceId,
  canCreateSale,
  canEditSale,
  onCheckout,
  onCancelEdit,
  onSuspend,
  onClearCart,
  saveReadiness,
  formatCurrency,
}: PosCartPanelProps) {
  const { t } = useTranslation();
  const liveSummary = paymentSummary ?? computePosPaymentSummary({
    totalDue: grandTotalDue,
    paymentMethod,
    amountPaid,
    splitTenders,
  });
  const liveChange = paymentSummary ? liveSummary.change : change;
  const livePaid = paymentSummary ? liveSummary.paid : Math.min(checkoutPayment, grandTotalDue);
  const liveRemaining = paymentSummary ? liveSummary.remaining : Math.max(0, grandTotalDue - livePaid);
  const lacksActionPermission = editingInvoiceId ? !canEditSale : !canCreateSale;
  const permissionDeniedTooltip = isRTL
    ? 'ليست لديك صلاحية إنشاء أو تعديل فواتير البيع.'
    : 'Your role does not have permission to create or edit sales invoices.';

  return (
    <div className="lg:col-span-6 xl:col-span-5 bg-card rounded-xl border border-border shadow-xs flex flex-col h-fit lg:sticky lg:top-20 overflow-hidden">
      <div className="px-4 py-3.5 border-b border-border bg-surface-container-low flex items-center justify-between gap-2">
        <h3 className="font-headline font-semibold text-foreground flex items-center gap-2">
          <ShoppingCart size={18} className="text-primary" />
          <span>{t('sales.cart')}</span>
        </h3>
        <span className="px-2.5 py-0.5 rounded-full bg-primary/10 text-primary text-xs font-semibold tabular-nums">
          {cart.length} {t('common.items')}
        </span>
      </div>

      {suspendedSales.length > 0 && (
        <div className="max-h-36 overflow-y-auto border-b border-border bg-surface-container-low p-3">
          <p className="mb-2 text-xs font-semibold text-muted-foreground">
            {isRTL ? 'فواتير معلقة محليًا' : 'Locally suspended sales'}
          </p>
          <div className="space-y-1.5">
            {suspendedSales.map(suspended => (
              <button
                key={suspended.id}
                type="button"
                onClick={() => onResumeSuspended(suspended)}
                className="flex w-full items-center justify-between rounded-[8px] border border-border bg-card px-2.5 py-1.5 text-xs hover:bg-surface-container-low transition-colors"
              >
                <span className="font-mono tabular-nums">{new Date(suspended.savedAt).toLocaleTimeString(displayLocale(isRTL))}</span>
                <span className="font-medium text-primary">
                  {suspended.lines.length} {isRTL ? 'أصناف — استئناف' : 'items — Resume'}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex-1 max-h-72 overflow-y-auto p-3.5 space-y-2.5">
        {cart.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground/70">
            <ShoppingCart size={36} className="mx-auto mb-2 opacity-30" />
            <p className="text-sm">{t('sales.cart')} {t('common.empty')}</p>
          </div>
        ) : (
          cart.map(ci => (
            <div
              key={ci.item.id}
              className="rounded-[10px] border border-border/70 bg-surface-container-low p-2.5 space-y-2"
            >
              <div className="flex items-center gap-2.5">
                {ci.item.image ? (
                  <img
                    src={ci.item.image}
                    alt={isRTL ? ci.item.nameAr || ci.item.name : ci.item.name}
                    className="w-9 h-9 rounded-lg object-cover border border-border shrink-0"
                  />
                ) : (
                  <div className="w-9 h-9 rounded-lg bg-card border border-border flex items-center justify-center shrink-0">
                    <Package size={15} className="text-muted-foreground/60" />
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground truncate">
                    {isRTL ? ci.item.nameAr : ci.item.name}
                  </p>
                </div>
                <bdi dir="ltr" className="text-sm font-mono font-semibold text-foreground tabular-nums shrink-0">
                  {formatCurrency(Math.round(((ci.unitPrice * ci.quantity - (ci.discount || 0)) + Number.EPSILON) * 100) / 100)}
                </bdi>
                <button
                  type="button"
                  aria-label={(isRTL ? 'إزالة من السلة' : 'Remove from cart') + ' · ' + (isRTL ? ci.item.nameAr || ci.item.name : ci.item.name)}
                  onClick={() => onRemoveFromCart(ci.item.id)}
                  className="p-1 rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors shrink-0"
                >
                  <Trash2 size={14} />
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-border/50">
                <div className="flex flex-wrap items-center gap-1">
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={ci.unitPrice}
                    onChange={e => onSetPrice(ci.item.id, Number(e.target.value))}
                    onFocus={e => e.target.select()}
                    title={t('sales.editPriceHint')}
                    className="w-16 text-xs font-mono text-primary bg-card border border-border rounded-md px-1.5 py-1 focus:ring-2 focus:ring-primary focus:outline-none tabular-nums"
                  />
                  <span className="text-[10px] text-muted-foreground">-</span>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={ci.discount}
                    onChange={e => onSetDiscount(ci.item.id, Number(e.target.value))}
                    onFocus={e => e.target.select()}
                    title={t('common.discount')}
                    className="w-16 text-xs font-mono text-destructive bg-card border border-border rounded-md px-1.5 py-1 focus:ring-2 focus:ring-destructive focus:outline-none tabular-nums"
                  />
                  <span className="text-[10px] text-muted-foreground">{currencySymbol}</span>
                  {ci.item.subUnits && ci.item.subUnits.length > 0 && (
                    <select
                      value={ci.unitFactor || 1}
                      onChange={e => {
                        const newFactor = Math.max(1, Number(e.target.value) || 1);
                        const oldFactor = ci.unitFactor || 1;
                        const unitQty = Math.max(1, Math.round(ci.quantity / oldFactor));
                        const nextQty = Math.round((unitQty * newFactor + Number.EPSILON) * 1000) / 1000;
                        const liveItem = items.find(candidate => candidate.id === ci.item.id) ?? ci.item;
                        const available = itemWarehouseQty(liveItem, selectedWarehouseId);
                        if (!allowNegStock && nextQty > available + 1e-6) {
                          onChangePackUnit(ci.item.id, newFactor, -1);
                          return;
                        }
                        onChangePackUnit(ci.item.id, newFactor, nextQty);
                      }}
                      title={isRTL ? 'وحدة التعبئة' : 'Pack Unit'}
                      className="text-[11px] bg-card border border-border rounded-md px-1.5 py-1 text-muted-foreground"
                    >
                      <option value={1}>{ci.item.unit}</option>
                      {ci.item.subUnits.map(su => (
                        <option key={su.name} value={su.factor}>{su.name} (×{su.factor})</option>
                      ))}
                    </select>
                  )}
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={(isRTL ? 'تقليل الكمية' : 'Decrease quantity') + ' · ' + (isRTL ? ci.item.nameAr || ci.item.name : ci.item.name)}
                    onClick={() => onUpdateQuantity(ci.item.id, -(ci.unitFactor || 1))}
                    className="w-6 h-6 rounded-full bg-card border border-border flex items-center justify-center hover:bg-accent"
                  >
                    <Minus size={12} />
                  </button>
                  <input
                    type="number"
                    min={isFractionalItem(ci.item) ? 0.001 : 1}
                    step={isFractionalItem(ci.item) ? 'any' : '1'}
                    value={ci.quantity}
                    onChange={e => onSetQuantity(ci.item.id, Number(e.target.value))}
                    onFocus={e => e.target.select()}
                    className="w-14 text-center text-sm font-mono font-semibold bg-card border border-border rounded-md py-1 focus:ring-2 focus:ring-primary focus:outline-none tabular-nums"
                  />
                  <button
                    type="button"
                    aria-label={(isRTL ? 'زيادة الكمية' : 'Increase quantity') + ' · ' + (isRTL ? ci.item.nameAr || ci.item.name : ci.item.name)}
                    onClick={() => onUpdateQuantity(ci.item.id, ci.unitFactor || 1)}
                    className="w-6 h-6 rounded-full bg-card border border-border flex items-center justify-center hover:bg-accent"
                  >
                    <Plus size={12} />
                  </button>
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="px-4 py-2.5 border-t border-border space-y-2">
        {canEditInvoiceDate && (
          <div className="flex items-center justify-between gap-2 text-xs">
            <label className="text-muted-foreground font-medium">{t('common.date')}</label>
            <input
              type="date"
              max={maxBusinessDay}
              value={invoiceDate || maxBusinessDay}
              onChange={e => onInvoiceDateChange(e.target.value)}
              className="px-2 py-1 border border-border rounded-[8px] bg-card font-mono text-xs"
            />
          </div>
        )}
        {maxDiscountPct < 100 && (
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-muted-foreground">
              {managerApproval
                ? (isRTL ? `معتمد بواسطة: ${managerApproval.approverName}` : `Override by: ${managerApproval.approverName}`)
                : (isRTL ? `حد الخصم: ${maxDiscountPct}%` : `Max discount: ${maxDiscountPct}%`)}
            </span>
            {!managerApproval && (
              <button type="button" onClick={onOpenApprovalModal} className="text-primary hover:underline font-semibold">
                {isRTL ? 'اعتماد مدير لخصم أعلى' : 'Manager Override'}
              </button>
            )}
          </div>
        )}
        <select
          value={selectedCustomer}
          onChange={e => onSelectCustomer(e.target.value)}
          aria-label={t('common.customer')}
          className="w-full px-3 py-2 border border-border rounded-[10px] text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-surface-container-low text-foreground"
        >
          <option value="">{t('sales.walkInCustomer')}</option>
          {customers.map(c => (
            <option key={c.id} value={c.id}>{c.name} - {c.phone}</option>
          ))}
        </select>
      </div>

      <div className="px-4 py-3 border-t border-border bg-surface-container-low space-y-1.5">
        <div className="flex justify-between text-sm">
          <span className="text-muted-foreground">{t('sales.subtotal')}</span>
          <bdi dir="ltr" className="font-mono tabular-nums">{formatCurrency(cartSubtotal)}</bdi>
        </div>
        {cartDiscount > 0 && (
          <div className="flex justify-between text-sm">
            <span className="text-muted-foreground">{t('common.discount')}</span>
            <bdi dir="ltr" className="font-mono tabular-nums text-destructive">-{formatCurrency(cartDiscount)}</bdi>
          </div>
        )}
        {cartTaxAmount > 0 && (
          <>
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>{isRTL ? 'الصافي الخاضع للضريبة' : 'Taxable Amount'}</span>
              <bdi dir="ltr" className="font-mono tabular-nums">{formatCurrency(cartTaxableAmount)}</bdi>
            </div>
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>{isRTL ? `ضريبة القيمة المضافة (${Math.round(defaultTaxRate * 100)}%)` : `VAT (${Math.round(defaultTaxRate * 100)}%)`}</span>
              <bdi dir="ltr" className="font-mono tabular-nums">{formatCurrency(cartTaxAmount)}</bdi>
            </div>
          </>
        )}
        <div className="flex justify-between items-baseline text-base font-bold border-t border-border pt-2">
          <span className="font-headline text-foreground">{t('invoice.totalDue')}</span>
          <bdi dir="ltr" className="font-headline text-lg font-bold text-primary tabular-nums">{formatCurrency(grandTotalDue)}</bdi>
        </div>
        {selectedCustomer && previousBalance !== 0 && (
          <div className="flex justify-between text-xs pt-0.5">
            <span className="text-muted-foreground">{t('invoice.previousBalance')} ({isRTL ? 'للعلم فقط' : 'Info'})</span>
            <bdi dir="ltr" className={`font-mono tabular-nums ${previousBalance > 0 ? 'text-destructive' : 'text-emerald-600'}`}>
              {formatCurrency(previousBalance)}
            </bdi>
          </div>
        )}
      </div>

      <div className="px-4 py-2.5 border-t border-border space-y-2">
        <p className="text-xs font-medium text-muted-foreground">{t('sales.extraCharges', 'Extra Charges')}</p>
        {extraCharges.map(ec => (
          <div key={ec.id} className="flex justify-between text-sm">
            <span className="text-muted-foreground">{ec.description}</span>
            <bdi dir="ltr" className="font-mono text-primary tabular-nums">{formatCurrency(ec.amount)}</bdi>
          </div>
        ))}
        <div className="flex gap-2">
          <input
            type="text"
            value={extraChargeDesc}
            onChange={e => onExtraChargeDescChange(e.target.value)}
            placeholder={t('sales.extraChargeDesc', 'Description')}
            className="flex-1 min-w-0 px-2.5 py-1.5 border border-border rounded-[8px] text-xs focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground"
          />
          <input
            type="number"
            value={extraChargeAmount}
            onChange={e => onExtraChargeAmountChange(e.target.value)}
            placeholder="0"
            className="w-20 px-2 py-1.5 border border-border rounded-[8px] text-xs font-mono focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground tabular-nums"
          />
          <button
            type="button"
            onClick={onAddExtraCharge}
            className="px-3 py-1.5 bg-primary text-primary-foreground rounded-[8px] text-xs font-semibold hover:bg-primary-hover shrink-0"
          >
            {t('common.add', 'Add')}
          </button>
        </div>
      </div>

      <div className="px-4 py-2.5 border-t border-border">
        <p className="text-xs font-medium text-muted-foreground mb-2">{t('sales.paymentMethod')}</p>
        <div className="grid grid-cols-4 gap-2">
          {(['cash', 'card', 'wallet', 'credit'] as PosPaymentMethod[]).map(pm => {
            const creditDisabled = pm === 'credit' && !selectedCustomer;
            return (
              <button
                key={pm}
                type="button"
                disabled={creditDisabled}
                title={creditDisabled ? (isRTL ? 'اختر عميلاً مسجلاً أولاً للبيع الآجل' : 'Select a registered customer first for credit sales') : undefined}
                onClick={() => onSelectPaymentMethod(pm)}
                className={`flex flex-col items-center gap-1 p-2 rounded-[10px] border text-xs font-medium transition-colors ${
                  paymentMethod === pm
                    ? 'border-primary bg-primary/10 text-primary font-semibold'
                    : 'border-border text-muted-foreground hover:bg-surface-container-low'
                } disabled:opacity-40 disabled:cursor-not-allowed`}
              >
                {pm === 'cash' && <Banknote size={17} />}
                {pm === 'card' && <CreditCard size={17} />}
                {pm === 'wallet' && <Wallet size={17} />}
                {pm === 'credit' && <ArrowLeftRight size={17} />}
                <span>{t(`common.${pm}`, pm.charAt(0).toUpperCase() + pm.slice(1))}</span>
              </button>
            );
          })}
        </div>
        {!selectedCustomer && (
          <p className="text-[11px] text-muted-foreground mt-1.5">
            {isRTL ? 'البيع الآجل متاح فقط عند اختيار عميل مسجل (العميل النقدي يسدد بالكامل).' : 'Credit sales require selecting a registered customer (walk-in pays in full).'}
          </p>
        )}
      </div>

      <div className="px-4 py-2.5 border-t border-border">
        <div className="flex justify-between text-sm mb-1.5">
          <span className="text-muted-foreground">{paymentMethod === 'credit' ? t('sales.creditAmount', 'Credit Amount') : t('sales.amountPaid')}</span>
          {(paymentMethod === 'cash' || liveChange > 0) && (
            <span className="font-mono text-emerald-600 dark:text-emerald-400 tabular-nums" data-testid="pos-change-label">
              {t('sales.change')}: <bdi dir="ltr">{formatCurrency(liveChange)}</bdi>
            </span>
          )}
        </div>
        {paymentMethod !== 'credit' && (
          <input
            id="pos-amount-paid-input"
            type="number"
            min={0}
            step="0.01"
            value={amountPaid}
            onChange={e => onAmountPaidChange(e.target.value)}
            placeholder={formatCurrency(grandTotalDue)}
            className="w-full px-3 py-2 border border-border rounded-[10px] text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground tabular-nums"
          />
        )}
        {liveSummary.error === 'over-total' && (
          <p role="alert" data-testid="pos-over-total-warning" className="mt-1.5 text-xs font-medium text-destructive">
            {isRTL ? 'إجمالي الدفعات غير النقدية لا يجوز أن يتجاوز المستحق.' : 'Non-cash tenders cannot exceed the amount due.'}
          </p>
        )}
        <div className="mt-2 space-y-1 text-xs">
          <div className="flex justify-between">
            <span className="text-muted-foreground">{isRTL ? 'المدفوع للفاتورة' : 'Paid now (applied)'}</span>
            <bdi
              dir="ltr"
              data-testid="pos-paid-applied"
              className={`font-mono tabular-nums ${livePaid > 0 ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-muted-foreground'}`}
            >
              {formatCurrency(livePaid)}
            </bdi>
          </div>
          {liveChange > 0 && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t('sales.change')}</span>
              <bdi dir="ltr" data-testid="pos-change-due" className="font-mono font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums">
                {formatCurrency(liveChange)}
              </bdi>
            </div>
          )}
          <div className="flex justify-between font-semibold">
            <span>{isRTL ? 'المتبقي (آجل / تحت الحساب)' : 'Remaining (on account)'}</span>
            <bdi
              dir="ltr"
              data-testid="pos-remaining-due"
              className={`font-mono tabular-nums ${liveRemaining > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-primary'}`}
            >
              {formatCurrency(liveRemaining)}
            </bdi>
          </div>
        </div>
        <div className="mt-3 pt-3 border-t border-border">
          <SplitTenderPanel
            isRTL={isRTL}
            totalDue={grandTotalDue}
            tenders={splitTenders}
            onChange={onSplitTendersChange}
            formatCurrency={formatCurrency}
          />
        </div>
      </div>

      <div className="p-4 border-t border-border bg-surface-container-low space-y-2.5">
        {cartShortfalls.length > 0 && (
          <div
            data-testid="pos-cart-shortfall-banner"
            role="alert"
            className="rounded-[10px] border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-200 space-y-1"
          >
            <p className="font-semibold">
              {isRTL
                ? `الرصيد في ${selectedWarehouseLabel} غير كافٍ للأصناف التالية:`
                : `Insufficient stock in ${selectedWarehouseLabel} for:`}
            </p>
            {cartShortfalls.map(row => (
              <p key={row.itemId} className="font-mono text-[11px]">
                {row.name} — {isRTL ? `المطلوب ${row.needed} / المتاح ${row.available}` : `need ${row.needed} / avail ${row.available}`}
              </p>
            ))}
          </div>
        )}

        <div
          data-testid="pos-save-readiness"
          className={`flex items-center gap-2 rounded-[10px] border px-3 py-2 text-xs font-medium ${
            saveReadiness === 'conflict'
              ? 'border-amber-600/40 bg-amber-500/15 text-amber-900 dark:text-amber-200'
              : saveReadiness === 'offline'
                ? 'border-border bg-surface-container-low text-muted-foreground'
                : 'border-emerald-600/25 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
          }`}
        >
          {saveReadiness === 'conflict' && <AlertTriangle size={14} className="shrink-0" />}
          {saveReadiness === 'offline' && <WifiOff size={14} className="shrink-0" />}
          {saveReadiness === 'ready' && <CheckCircle2 size={14} className="shrink-0" />}
          <span>
            {saveReadiness === 'conflict'
              ? (isRTL ? 'تعارض مزامنة — راجع شارة المزامنة قبل الترحيل' : 'Sync conflict — resolve via sync badge before posting')
              : saveReadiness === 'offline'
                ? (isRTL ? 'وضع أوفلاين — الحفظ محليًا على الجهاز بأمان' : 'Offline mode — saves safely on this device')
                : (isRTL ? 'جاهز للحفظ الفوري والمزامنة' : 'Ready to save & sync')}
          </span>
        </div>

        {lacksActionPermission && (
          <div
            data-testid="pos-permission-banner"
            role="alert"
            className="rounded-[10px] border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2"
          >
            <AlertTriangle size={14} className="shrink-0" />
            <span>
              {isRTL
                ? 'صلاحية عرض فقط: دورك الحالي لا يسمح بإنشاء أو ترحيل فواتير البيع.'
                : 'View-only access: your role cannot create or post sales invoices.'}
            </span>
          </div>
        )}

        {editingInvoiceId && (
          <p className="text-xs text-amber-600 dark:text-amber-400 text-center font-semibold">
            {t('sales.editingInvoice')}
          </p>
        )}

        {editingInvoiceId ? (
          <Button
            type="button"
            onClick={() => onCheckout('draft')}
            disabled={!canEditSale || cart.length === 0 || !selectedWarehouseId}
            title={!canEditSale ? permissionDeniedTooltip : undefined}
            className="w-full h-11"
          >
            <Receipt size={18} /> {t('sales.saveInvoice')}
          </Button>
        ) : (
          <div className="space-y-2">
            <Button
              type="button"
              onClick={() => onCheckout('posted')}
              disabled={!canCreateSale || cart.length === 0 || !selectedWarehouseId}
              title={!canCreateSale ? permissionDeniedTooltip : undefined}
              className="w-full h-11 text-sm font-semibold"
            >
              <Receipt size={18} /> {isRTL ? 'ترحيل وعرض الإيصال (F9)' : 'Post & Checkout (F9)'}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => onCheckout('draft')}
              disabled={!canCreateSale || cart.length === 0 || !selectedWarehouseId}
              title={!canCreateSale ? permissionDeniedTooltip : undefined}
              className="w-full"
            >
              {isRTL ? 'حفظ كمسودة بدون ترحيل' : 'Save as Draft'}
            </Button>
          </div>
        )}

        {editingInvoiceId ? (
          <Button type="button" variant="ghost" onClick={onCancelEdit} className="w-full text-muted-foreground">
            {t('sales.cancelEdit')}
          </Button>
        ) : cart.length > 0 && (
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!canCreateSale}
              title={!canCreateSale ? permissionDeniedTooltip : undefined}
              onClick={onSuspend}
              className="text-primary hover:bg-primary/10 hover:text-primary"
            >
              {isRTL ? 'تعليق (F8)' : 'Suspend (F8)'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClearCart}
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              {t('sales.clearCart')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
