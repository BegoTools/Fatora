import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import type { AppState, SaleInvoice } from '@/types';
import { round2 } from '@/services/tax';
import { getInvoiceEffectiveRemaining, getInvoiceVoucherAllocated } from '@/services/treasuryControls';
import { CodeToken } from '@/components/ui/CodeToken';
import { Button } from '@/components/ui/button';

interface CollectPaymentModalProps {
  isRTL: boolean;
  appData: AppState;
  invoice: SaleInvoice;
  collectAmount: string;
  onCollectAmountChange: (val: string) => void;
  onSubmit: () => void;
  onClose: () => void;
  formatCurrency: (val: number) => string;
}

export function CollectPaymentModal({
  isRTL,
  appData,
  invoice,
  collectAmount,
  onCollectAmountChange,
  onSubmit,
  onClose,
  formatCurrency,
}: CollectPaymentModalProps) {
  const { t } = useTranslation();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const adjCredit = round2(
    (appData.returns || []).filter(r => r.originalInvoiceId === invoice.id).reduce((s, r) => s + Math.max(0, round2((r.total || 0) - (r.refund || 0))), 0)
    + (appData.exchanges || []).filter(ex => ex.originalInvoiceId === invoice.id).reduce((s, ex) => s + Math.max(0, round2(-((ex.priceDifference || 0) - (ex.paid || 0)))), 0),
  );
  const voucherPaid = getInvoiceVoucherAllocated(appData, invoice.id);
  const effectiveRem = getInvoiceEffectiveRemaining(appData, invoice);

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[1px]">
      <div className="bg-card border border-border rounded-xl shadow-xl w-full max-w-sm p-6">
        <div className="flex items-center justify-between gap-2 mb-4">
          <h3 className="font-headline text-lg font-bold text-foreground">{t('sales.collectPayment', 'Collect Payment')}</h3>
          <button type="button" aria-label={isRTL ? 'إغلاق' : 'Close'} onClick={onClose} className="p-1.5 rounded-lg hover:bg-surface-container-low">
            <X size={16} />
          </button>
        </div>
        <p className="text-sm text-muted-foreground mb-3 flex items-center justify-between">
          <span>{t('sales.invoiceNumber')}</span>
          <CodeToken className="text-foreground font-semibold">{invoice.invoiceNumber}</CodeToken>
        </p>
        <div className="space-y-1.5 rounded-[10px] bg-surface-container-low border border-border p-3 mb-4 text-sm">
          {(invoice.previousBalance || 0) !== 0 && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t('invoice.previousBalance')}</span>
              <bdi dir="ltr" className="font-mono font-medium tabular-nums">{formatCurrency(invoice.previousBalance || 0)}</bdi>
            </div>
          )}
          <div className="flex justify-between">
            <span className="text-muted-foreground">{t('invoice.totalDue')}</span>
            <bdi dir="ltr" className="font-mono font-medium tabular-nums">{formatCurrency(invoice.total)}</bdi>
          </div>
          {adjCredit > 0 && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">{isRTL ? 'تسوية استبدال / مرتجع' : 'Exchanges / Returns Credit'}</span>
              <bdi dir="ltr" className="font-mono font-medium text-primary tabular-nums">-{formatCurrency(adjCredit)}</bdi>
            </div>
          )}
          <div className="flex justify-between">
            <span className="text-muted-foreground">{t('common.paid')}</span>
            <bdi dir="ltr" className="font-mono font-medium text-emerald-600 dark:text-emerald-400 tabular-nums">
              {formatCurrency(round2(invoice.paid + voucherPaid))}
            </bdi>
          </div>
          <div className="flex justify-between border-t border-border pt-1.5 font-semibold">
            <span className="text-muted-foreground">{t('common.remaining', 'Remaining')}</span>
            <bdi dir="ltr" className="font-mono text-destructive tabular-nums">{formatCurrency(effectiveRem)}</bdi>
          </div>
        </div>
        <input
          type="number"
          value={collectAmount}
          onChange={e => onCollectAmountChange(e.target.value)}
          placeholder={formatCurrency(effectiveRem)}
          className="w-full px-3 py-2 border border-border rounded-[10px] text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground mb-4 tabular-nums"
        />
        <div className="flex gap-2">
          <Button type="button" onClick={onSubmit} disabled={!collectAmount || Number(collectAmount) <= 0} className="flex-1">
            {t('common.submit')}
          </Button>
          <Button type="button" variant="outline" onClick={onClose} className="flex-1">
            {t('common.cancel')}
          </Button>
        </div>
      </div>
    </div>
  );
}

interface ManagerApprovalModalProps {
  isRTL: boolean;
  maxDiscountPct: number;
  form: { email: string; password: string; reason: string };
  error: string;
  verifying: boolean;
  onChange: (next: { email: string; password: string; reason: string }) => void;
  onConfirm: () => void;
  onClose: () => void;
}

export function ManagerApprovalModal({
  isRTL,
  maxDiscountPct,
  form,
  error,
  verifying,
  onChange,
  onConfirm,
  onClose,
}: ManagerApprovalModalProps) {
  const { t } = useTranslation();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[1px]">
      <div className="bg-card border border-border rounded-xl shadow-xl w-full max-w-sm p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-headline text-base font-bold text-foreground">
            {isRTL ? 'اعتماد خصم إضافي من المدير' : 'Manager Discount Approval'}
          </h3>
          <button type="button" aria-label={isRTL ? 'إغلاق' : 'Close'} onClick={onClose} className="p-1.5 rounded-lg hover:bg-surface-container-low">
            <X size={16} />
          </button>
        </div>
        <p className="text-xs text-muted-foreground">
          {isRTL
            ? `حد الخصم المسموح للكاشير هو ${maxDiscountPct}%. أدخل بيانات حساب المدير أو المالك للاعتماد.`
            : `Cashier discount limit is ${maxDiscountPct}%. Enter manager or owner credentials to approve.`}
        </p>
        <input
          type="email"
          value={form.email}
          onChange={e => onChange({ ...form, email: e.target.value })}
          placeholder={t('common.email')}
          dir="ltr"
          className="w-full px-3 py-2 border border-border rounded-[10px] text-sm bg-background"
        />
        <input
          type="password"
          value={form.password}
          onChange={e => onChange({ ...form, password: e.target.value })}
          placeholder={t('settings.password')}
          dir="ltr"
          className="w-full px-3 py-2 border border-border rounded-[10px] text-sm bg-background"
        />
        <input
          type="text"
          value={form.reason}
          onChange={e => onChange({ ...form, reason: e.target.value })}
          placeholder={isRTL ? 'سبب الخصم' : 'Reason for override'}
          className="w-full px-3 py-2 border border-border rounded-[10px] text-sm bg-background"
        />
        {error && <p className="text-xs text-destructive font-medium">{error}</p>}
        <div className="flex gap-2 justify-end pt-1">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="button" size="sm" onClick={onConfirm} disabled={verifying}>
            {verifying ? (isRTL ? 'جارٍ التحقق...' : 'Verifying...') : t('common.confirm')}
          </Button>
        </div>
      </div>
    </div>
  );
}

interface QuickAddCustomerModalProps {
  isRTL: boolean;
  form: { name: string; nameAr: string; phone: string; email: string; address: string; creditLimit: number };
  onChange: (next: { name: string; nameAr: string; phone: string; email: string; address: string; creditLimit: number }) => void;
  onSave: () => void;
  onClose: () => void;
}

export function QuickAddCustomerModal({
  isRTL,
  form,
  onChange,
  onSave,
  onClose,
}: QuickAddCustomerModalProps) {
  const { t } = useTranslation();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[1px]">
      <div className="bg-card border border-border rounded-xl shadow-xl w-full max-w-md overflow-hidden">
        <div className="p-5 border-b border-border flex items-center justify-between">
          <h3 className="font-headline text-lg font-semibold text-foreground">{t('sales.addCustomer')}</h3>
          <button type="button" aria-label={isRTL ? 'إغلاق' : 'Close'} onClick={onClose} className="p-1.5 rounded-lg hover:bg-surface-container-low">
            <X size={18} />
          </button>
        </div>
        <div className="p-5 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.name')} EN</label>
              <input value={form.name} onChange={e => onChange({ ...form, name: e.target.value })} className="w-full px-3 py-2 border border-border rounded-[10px] text-sm focus:ring-2 focus:ring-primary bg-background" />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.name')} AR</label>
              <input value={form.nameAr} onChange={e => onChange({ ...form, nameAr: e.target.value })} dir="rtl" className="w-full px-3 py-2 border border-border rounded-[10px] text-sm focus:ring-2 focus:ring-primary bg-background" />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.phone')}</label>
              <input value={form.phone} onChange={e => onChange({ ...form, phone: e.target.value })} dir="ltr" className="w-full px-3 py-2 border border-border rounded-[10px] text-sm focus:ring-2 focus:ring-primary bg-background" />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.email')}</label>
              <input value={form.email} onChange={e => onChange({ ...form, email: e.target.value })} dir="ltr" className="w-full px-3 py-2 border border-border rounded-[10px] text-sm focus:ring-2 focus:ring-primary bg-background" />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.address')}</label>
            <input value={form.address} onChange={e => onChange({ ...form, address: e.target.value })} className="w-full px-3 py-2 border border-border rounded-[10px] text-sm focus:ring-2 focus:ring-primary bg-background" />
          </div>
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.creditLimit', 'Credit Limit')}</label>
            <input type="number" value={form.creditLimit} onChange={e => onChange({ ...form, creditLimit: Number(e.target.value) })} className="w-full px-3 py-2 border border-border rounded-[10px] text-sm font-mono focus:ring-2 focus:ring-primary bg-background tabular-nums" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
            <Button type="button" onClick={onSave} disabled={!form.name.trim()}>{t('common.save')}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
