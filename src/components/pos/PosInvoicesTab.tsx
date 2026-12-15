import { useTranslation } from 'react-i18next';
import { DollarSign, Pencil, Eye, Search } from 'lucide-react';
import type { AppState, SaleInvoice } from '@/types';
import { round2 } from '@/services/tax';
import { getInvoiceEffectiveRemaining } from '@/services/treasuryControls';
import { CodeToken } from '@/components/ui/CodeToken';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { StateFeedback } from '@/components/ui/StateFeedback';

interface PosInvoicesTabProps {
  isRTL: boolean;
  appData: AppState;
  searchQuery: string;
  onSearchChange: (val: string) => void;
  paginatedInvoices: SaleInvoice[];
  totalCount: number;
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  canEditSales: boolean;
  onCollect: (inv: SaleInvoice) => void;
  onEdit: (inv: SaleInvoice) => void;
  onAdvanceLifecycle: (inv: SaleInvoice) => void;
  onView: (inv: SaleInvoice) => void;
  formatCurrency: (val: number) => string;
}

/** Sales invoices history table with logical RTL/LTR alignment and Fatora status badges. */
export function PosInvoicesTab({
  isRTL,
  appData,
  searchQuery,
  onSearchChange,
  paginatedInvoices,
  totalCount,
  currentPage,
  totalPages,
  onPageChange,
  canEditSales,
  onCollect,
  onEdit,
  onAdvanceLifecycle,
  onView,
  formatCurrency,
}: PosInvoicesTabProps) {
  const { t } = useTranslation();

  return (
    <div className="space-y-4">
      <div className="bg-card rounded-xl border border-border p-3 shadow-xs">
        <div className="relative max-w-md">
          <Search
            className="absolute top-1/2 -translate-y-1/2 start-3 w-4 h-4 text-muted-foreground pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={e => onSearchChange(e.target.value)}
            placeholder={isRTL ? 'بحث برقم الفاتورة أو اسم العميل...' : 'Search by invoice number or customer...'}
            className="w-full ps-9 pe-3 py-2 border border-border rounded-[10px] text-sm bg-surface-container-low focus:bg-card focus:outline-none focus:ring-2 focus:ring-primary"
          />
        </div>
      </div>

      {totalCount > 0 && (
        <p className="text-sm text-muted-foreground">
          {isRTL
            ? 'التعديل متاح للمسودات فقط. لا يمكن حذف الفاتورة المرحّلة أو تعديلها. للتصحيح استخدم المرتجعات أو الاستبدال.'
            : 'Only drafts can be edited. Posted invoices cannot be changed or deleted. Use Returns or Exchange to correct a posted sale.'}
        </p>
      )}
      {totalCount === 0 ? (
        <StateFeedback
          state={searchQuery.trim() ? 'no-results' : 'empty'}
          title={
            searchQuery.trim()
              ? (isRTL ? 'لا توجد فواتير مطابقة للبحث' : 'No matching invoices')
              : (isRTL ? 'لا توجد فواتير مبيعات بعد' : 'No sales invoices yet')
          }
        />
      ) : (
        <div className="bg-card rounded-xl border border-border shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-container-low border-b border-border">
                  <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('sales.invoiceNumber')}</th>
                  <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.customer')}</th>
                  <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.items')}</th>
                  <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.total')}</th>
                  <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.payment')}</th>
                  <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.status')}</th>
                  <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {paginatedInvoices.map(inv => {
                  const linkedReturns = (appData.returns || []).filter(r => r.originalInvoiceId === inv.id);
                  const linkedExchanges = (appData.exchanges || []).filter(ex => ex.originalInvoiceId === inv.id);
                  const hasAdjustments = linkedReturns.length > 0 || linkedExchanges.length > 0;
                  const effectiveRem = getInvoiceEffectiveRemaining(appData, inv);
                  const returnOrExchangeCredit = round2(
                    linkedReturns.reduce((s, r) => s + Math.max(0, round2((r.total || 0) - (r.refund || 0))), 0)
                    + linkedExchanges.reduce((s, ex) => s + Math.max(0, round2(-((ex.priceDifference || 0) - (ex.paid || 0)))), 0),
                  );
                  const netInvoiceTotal = round2(Math.max(0, inv.total - returnOrExchangeCredit));
                  const displayPaymentStatus = !hasAdjustments && effectiveRem <= 0.01 && (inv.lifecycleStatus || 'posted') === 'posted'
                    ? 'paid'
                    : inv.paymentStatus;

                  return (
                    <tr key={inv.id} className="hover:bg-surface-container-low transition-colors">
                      <td className="px-4 py-3 whitespace-nowrap">
                        <CodeToken className="text-primary font-semibold">{inv.invoiceNumber}</CodeToken>
                      </td>
                      <td className="px-4 py-3 font-medium text-foreground">{inv.customerName}</td>
                      <td className="px-4 py-3 text-muted-foreground tabular-nums">{inv.items.length}</td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <bdi dir="ltr" className="font-mono font-semibold tabular-nums text-foreground">
                          {formatCurrency(hasAdjustments ? netInvoiceTotal : inv.total)}
                        </bdi>
                        {hasAdjustments && (
                          <div className="flex flex-col gap-0.5 mt-0.5">
                            <span className="text-[11px] font-mono text-muted-foreground tabular-nums">
                              {isRTL ? 'الأصل:' : 'Orig:'} <bdi dir="ltr">{formatCurrency(inv.total)}</bdi>
                            </span>
                            <span className="inline-block w-fit text-[10px] px-1.5 py-0.5 rounded bg-primary/10 text-primary font-medium">
                              {linkedExchanges.length > 0 ? (isRTL ? 'مُستبدَلة' : 'Exchanged') : (isRTL ? 'مرتجع' : 'Returned')}
                            </span>
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StatusBadge tone="pending" label={t(`common.${inv.paymentMethod}`)} className="py-0.5 text-[11px]" />
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex flex-col gap-1">
                          <StatusBadge
                            tone={displayPaymentStatus === 'paid' ? 'success' : 'warning'}
                            label={t(`common.${displayPaymentStatus}`)}
                            className="py-0.5 text-[11px] w-fit"
                          />
                          <span className="text-[11px] text-muted-foreground">{inv.lifecycleStatus || 'posted'}</span>
                          {effectiveRem > 0 && (
                            <span className="text-xs font-mono text-destructive tabular-nums">
                              {t('common.remaining', 'Remaining')}: <bdi dir="ltr">{formatCurrency(effectiveRem)}</bdi>
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {(inv.lifecycleStatus || 'posted') === 'posted' && effectiveRem > 0 && canEditSales && (
                            <button
                              type="button"
                              onClick={() => onCollect(inv)}
                              aria-label={t('sales.collectPayment')}
                              title={t('sales.collectPayment')}
                              className="p-1.5 rounded-lg hover:bg-primary/10 text-primary"
                            >
                              <DollarSign size={15} />
                            </button>
                          )}
                          {(inv.lifecycleStatus || 'posted') === 'draft' && canEditSales && (
                            <button
                              type="button"
                              onClick={() => onEdit(inv)}
                              aria-label={t('sales.editInvoice')}
                              title={t('sales.editInvoice')}
                              className="p-1.5 rounded-lg hover:bg-primary/10 text-primary"
                            >
                              <Pencil size={15} />
                            </button>
                          )}
                          {((inv.lifecycleStatus === 'draft') || (inv.lifecycleStatus === 'approved')) && canEditSales && (
                            <button
                              type="button"
                              onClick={() => onAdvanceLifecycle(inv)}
                              className="px-2.5 py-1 text-xs font-semibold text-primary hover:bg-primary/10 rounded-lg"
                            >
                              {inv.lifecycleStatus === 'draft' ? (isRTL ? 'اعتماد' : 'Approve') : (isRTL ? 'ترحيل' : 'Post')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onView(inv)}
                            aria-label={t('invoice.view')}
                            title={t('invoice.view')}
                            className="p-1.5 rounded-lg hover:bg-primary/10 text-primary"
                          >
                            <Eye size={15} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <div className="px-4 py-3 border-t border-border flex justify-center gap-1">
              <button
                type="button"
                onClick={() => onPageChange(Math.max(1, currentPage - 1))}
                disabled={currentPage === 1}
                className="px-3 py-1 rounded-lg text-sm hover:bg-surface-container-low disabled:opacity-40"
              >
                «
              </button>
              {Array.from({ length: totalPages }).map((_, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => onPageChange(i + 1)}
                  className={`px-3 py-1 rounded-lg text-sm tabular-nums ${
                    currentPage === i + 1 ? 'bg-primary text-primary-foreground font-semibold' : 'hover:bg-surface-container-low'
                  }`}
                >
                  {i + 1}
                </button>
              ))}
              <button
                type="button"
                onClick={() => onPageChange(Math.min(totalPages, currentPage + 1))}
                disabled={currentPage === totalPages}
                className="px-3 py-1 rounded-lg text-sm hover:bg-surface-container-low disabled:opacity-40"
              >
                »
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
