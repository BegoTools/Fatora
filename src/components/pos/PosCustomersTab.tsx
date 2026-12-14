import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import type { Customer } from '@/types';
import { Button } from '@/components/ui/button';
import { StateFeedback } from '@/components/ui/StateFeedback';

interface PosCustomersTabProps {
  isRTL: boolean;
  customers: Customer[];
  canCreate: boolean;
  onAddCustomer: () => void;
  formatCurrency: (val: number) => string;
}

/** POS customers overview tab with credit utilization progress and quick-add trigger. */
export function PosCustomersTab({
  isRTL,
  customers,
  canCreate,
  onAddCustomer,
  formatCurrency,
}: PosCustomersTabProps) {
  const { t } = useTranslation();

  return (
    <div className="bg-card rounded-xl border border-border p-5 shadow-xs space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-muted-foreground">
          {t('sales.customersCount', { count: customers.length })}
        </p>
        {canCreate && (
          <Button type="button" onClick={onAddCustomer}>
            <Plus size={16} /> {t('sales.addCustomer')}
          </Button>
        )}
      </div>

      {customers.length === 0 ? (
        <StateFeedback state="empty" title={t('sales.noCustomers')} />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {customers.map(cust => {
            const totalRemaining = cust.balance || 0;
            const creditLimit = cust.creditLimit || 0;
            const usagePercent = creditLimit > 0 ? (totalRemaining / creditLimit) * 100 : 0;
            const isOverLimit = totalRemaining > creditLimit && creditLimit > 0;
            const isApproachingLimit = usagePercent >= 80 && usagePercent <= 100 && !isOverLimit;
            return (
              <div
                key={cust.id}
                className="border border-border rounded-xl bg-surface-container-low p-4 hover:border-primary/40 hover:bg-card transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h4 className="font-semibold text-foreground truncate">{isRTL ? cust.nameAr : cust.name}</h4>
                    <bdi dir="ltr" className="text-xs font-mono text-muted-foreground">{cust.phone}</bdi>
                  </div>
                  <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                    <span className="text-xs font-bold text-primary">{cust.name.charAt(0)}</span>
                  </div>
                </div>
                <div className="mt-3 pt-3 border-t border-border space-y-2">
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">{t('common.balance')}</span>
                    <bdi
                      dir="ltr"
                      className={`font-mono font-semibold tabular-nums ${
                        totalRemaining > 0
                          ? isOverLimit
                            ? 'text-destructive'
                            : isApproachingLimit
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-primary'
                          : 'text-muted-foreground'
                      }`}
                    >
                      {formatCurrency(totalRemaining)}
                    </bdi>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">{t('common.creditLimit', 'Credit Limit')}</span>
                    <bdi dir="ltr" className="font-mono font-medium text-foreground tabular-nums">
                      {formatCurrency(creditLimit)}
                    </bdi>
                  </div>
                  {creditLimit > 0 && (
                    <div className="w-full h-1.5 bg-surface-container-low rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          isOverLimit ? 'bg-destructive' : isApproachingLimit ? 'bg-amber-600 dark:bg-amber-400' : 'bg-primary'
                        }`}
                        style={{ width: `${Math.min(usagePercent, 100)}%` }}
                      />
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
