import { displayLocale } from '@/lib/displayLocale';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Printer } from 'lucide-react';
import type { SaleInvoice } from '@/types';
import { CodeToken } from '@/components/ui/CodeToken';
import { Button } from '@/components/ui/button';
import { computeReceiptPaymentDisplay } from './posSession';

interface PosReceiptModalProps {
  isRTL: boolean;
  invoice: SaleInvoice;
  companyName: string;
  companyAddress: string;
  receiptStatus: 'local' | 'pending' | 'synced' | 'conflict';
  formatCurrency: (val: number) => string;
  onPrintFull: () => void;
  onClose: () => void;
}

/** Post-checkout receipt confirmation modal preserving exact local/pending/synced/conflict statuses. */
export function PosReceiptModal({
  isRTL,
  invoice,
  companyName,
  companyAddress,
  receiptStatus,
  formatCurrency,
  onPrintFull,
  onClose,
}: PosReceiptModalProps) {
  const { t } = useTranslation();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const statusToneClass =
    receiptStatus === 'synced'
      ? 'bg-emerald-500/12 text-emerald-800 dark:text-emerald-200 border-emerald-600/25'
      : receiptStatus === 'conflict'
        ? 'bg-amber-500/15 text-amber-900 dark:text-amber-200 border-amber-600/40'
        : 'bg-primary/10 text-primary border-primary/25';

  const paymentDisplay = computeReceiptPaymentDisplay(invoice);

  return (
    <div data-sale-id={invoice.id} role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[1px]">
      <div className="bg-card border border-border rounded-xl shadow-xl w-full max-w-sm max-h-[90vh] overflow-y-auto p-6">
        <div className="text-center mb-4">
          <h3 className="font-headline text-lg font-bold text-foreground">{companyName}</h3>
          {companyAddress && <p className="text-xs text-muted-foreground mt-0.5">{companyAddress}</p>}
          <p role="status" className={`mt-2.5 inline-block rounded-full border px-3 py-1 text-xs font-semibold ${statusToneClass}`}>
            {receiptStatus === 'local' && (isRTL ? 'محفوظة على الجهاز' : 'Saved on this device')}
            {receiptStatus === 'pending' && (isRTL ? 'محفوظة على الجهاز · في انتظار المزامنة' : 'Saved on this device · Pending sync')}
            {receiptStatus === 'synced' && (isRTL ? 'محفوظة على الجهاز وتمت المزامنة' : 'Saved on this device and synced')}
            {receiptStatus === 'conflict' && (isRTL ? 'محفوظة على الجهاز · تعارض يحتاج مراجعة' : 'Saved on this device · Sync conflict needs review')}
          </p>
        </div>

        <div className="border-t border-b border-dashed border-border py-3 space-y-1.5 text-sm">
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">{t('sales.invoiceNumber')}</span>
            <CodeToken className="font-semibold text-primary">{invoice.invoiceNumber}</CodeToken>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">{t('common.date')}</span>
            <bdi dir="ltr" className="font-mono text-xs tabular-nums">
              {invoice.businessDate
                ? `${invoice.businessDate} ${new Date(invoice.createdAt).toLocaleTimeString(displayLocale(isRTL))}`
                : new Date(invoice.createdAt).toLocaleString(displayLocale(isRTL))}
            </bdi>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">{t('common.customer')}</span>
            <span className="font-medium">{invoice.customerName}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">{t('sales.paymentMethod')}</span>
            <span className="text-end">
              {invoice.tenders && invoice.tenders.length > 1
                ? invoice.tenders.map(row => (
                  <span key={row.id} className="block">
                    {t(`common.${row.method}`)} <bdi dir="ltr" className="font-mono tabular-nums">{formatCurrency(row.amount)}</bdi>
                  </span>
                ))
                : t(`common.${invoice.paymentMethod}`)}
            </span>
          </div>
        </div>

        <div className="py-3 space-y-2">
          {invoice.items.map((item, idx) => (
            <div key={idx} className="flex justify-between gap-3 text-sm">
              <div className="flex-1 min-w-0">
                <p className="text-foreground font-medium truncate">{item.itemName}</p>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {item.quantity} × <bdi dir="ltr">{formatCurrency(item.unitPrice)}</bdi>
                  {(item.discount || 0) > 0 ? ` (-${formatCurrency(item.discount)})` : ''}
                </p>
              </div>
              <bdi dir="ltr" className="font-mono font-medium tabular-nums shrink-0">{formatCurrency(item.total)}</bdi>
            </div>
          ))}
        </div>

        <div className="border-t border-dashed border-border pt-3 space-y-1">
          <div className="flex justify-between text-sm">
            <span className="text-muted-foreground">{t('sales.subtotal')}</span>
            <bdi dir="ltr" className="font-mono tabular-nums">{formatCurrency(invoice.subtotal)}</bdi>
          </div>
          {(invoice.discount || 0) > 0 && (
            <div className="flex justify-between text-sm text-destructive">
              <span>{t('common.discount')}</span>
              <bdi dir="ltr" className="font-mono tabular-nums">-{formatCurrency(invoice.discount)}</bdi>
            </div>
          )}
          {invoice.extraCharges.map(charge => (
            <div key={charge.id} className="flex justify-between gap-3 text-sm">
              <span className="break-words min-w-0">{charge.description}</span>
              <bdi dir="ltr" className="font-mono shrink-0 tabular-nums">{formatCurrency(charge.amount)}</bdi>
            </div>
          ))}
          {(invoice.taxAmount || 0) > 0 && (
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>{isRTL ? 'ضريبة القيمة المضافة' : 'VAT'}</span>
              <bdi dir="ltr" className="font-mono tabular-nums">{formatCurrency(invoice.taxAmount || 0)}</bdi>
            </div>
          )}
          <div className="flex justify-between text-lg font-bold pt-1">
            <span className="font-headline">{t('sales.total')}</span>
            <bdi dir="ltr" className="font-headline text-primary tabular-nums">{formatCurrency(invoice.total)}</bdi>
          </div>
          <div className="border-t border-dashed border-border mt-2 pt-2 space-y-1 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t('sales.amountPaid')}</span>
              <bdi
                dir="ltr"
                data-testid="receipt-amount-paid"
                className={`font-mono font-medium tabular-nums ${paymentDisplay.amountPaidDisplay > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground'}`}
              >
                {formatCurrency(paymentDisplay.amountPaidDisplay)}
              </bdi>
            </div>
            {paymentDisplay.change > 0 && (
              <div className="flex justify-between font-semibold text-emerald-600 dark:text-emerald-400">
                <span>{t('sales.change')}</span>
                <bdi dir="ltr" data-testid="receipt-change" className="font-mono tabular-nums">
                  {formatCurrency(paymentDisplay.change)}
                </bdi>
              </div>
            )}
            {paymentDisplay.remaining > 0 && (
              <div className="flex justify-between font-semibold text-amber-600 dark:text-amber-400">
                <span>{t('common.remaining')}</span>
                <bdi dir="ltr" data-testid="receipt-remaining" className="font-mono tabular-nums">
                  {formatCurrency(paymentDisplay.remaining)}
                </bdi>
              </div>
            )}
          </div>
        </div>

        <div className="mt-5 flex gap-2">
          <Button type="button" onClick={onPrintFull} className="flex-1">
            <Printer size={14} /> {t('sales.printReceipt')}
          </Button>
          <Button type="button" variant="outline" onClick={onClose} className="flex-1">
            {t('common.close')}
          </Button>
        </div>
      </div>
    </div>
  );
}
