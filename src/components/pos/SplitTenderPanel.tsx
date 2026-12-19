import { roundMoney, validateSplitTender, type PosPaymentMethod, type PosSplitTender } from './posSession';

interface SplitTenderPanelProps {
  isRTL: boolean;
  totalDue: number;
  tenders: PosSplitTender[];
  onChange: (tenders: PosSplitTender[]) => void;
  formatCurrency: (value: number) => string;
}

const collectedMethods = ['cash', 'card', 'wallet'] as const;

const methodLabels: Record<(typeof collectedMethods)[number], { ar: string; en: string }> = {
  cash: { ar: 'نقدي', en: 'Cash' },
  card: { ar: 'بطاقة', en: 'Card' },
  wallet: { ar: 'محفظة', en: 'Wallet' },
};

export function SplitTenderPanel({ isRTL, totalDue, tenders, onChange, formatCurrency }: SplitTenderPanelProps) {
  const setAmount = (method: PosPaymentMethod, rawValue: string) => {
    const parsed = Number(rawValue);
    const amount = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    onChange(tenders.map(tender => tender.method === method ? { ...tender, amount } : tender));
  };
  const due = roundMoney(Math.max(0, totalDue));
  const summary = validateSplitTender(tenders, due);
  const overNonCash = summary.error === 'over-total';
  const appliedPaid = overNonCash ? roundMoney(Math.min(summary.tendered, due)) : summary.paid;
  const creditRemainder = roundMoney(Math.max(0, due - appliedPaid));
  const cashChange = overNonCash ? 0 : summary.change;

  return (
    <div
      className="space-y-2.5 rounded-[10px] border border-border bg-surface-container-low p-3"
      data-testid="split-tender-panel"
    >
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{isRTL ? 'دفع متعدد · المتبقي آجل' : 'Split tender · Credit remainder'}</span>
        <bdi
          dir="ltr"
          data-testid="split-credit-remainder"
          className={`font-mono font-medium tabular-nums ${creditRemainder > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-foreground'}`}
        >
          {formatCurrency(creditRemainder)}
        </bdi>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {collectedMethods.map(method => {
          const tender = tenders.find(value => value.method === method) ?? { method, amount: 0 };
          const label = isRTL ? methodLabels[method].ar : methodLabels[method].en;
          return (
            <label key={method} className="text-[11px] font-medium text-muted-foreground">
              <span className="block truncate">{label}</span>
              <input
                aria-label={`${method} split amount`}
                type="number"
                min="0"
                step="0.01"
                value={tender.amount || ''}
                onChange={event => setAmount(method, event.target.value)}
                className="mt-1 w-full rounded-[8px] border border-border bg-card px-2 py-1.5 font-mono text-sm text-foreground tabular-nums focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </label>
          );
        })}
      </div>
      {summary.tendered > 0 && (
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>{isRTL ? 'إجمالي المُسلَّم' : 'Total tendered'}</span>
          <bdi dir="ltr" data-testid="split-total-tendered" className="font-mono font-medium tabular-nums text-foreground">
            {formatCurrency(summary.tendered)}
          </bdi>
        </div>
      )}
      {overNonCash && (
        <p className="text-xs font-medium text-destructive">
          {isRTL ? 'إجمالي الدفعات غير النقدية لا يجوز أن يتجاوز المستحق.' : 'Non-cash tenders cannot exceed the amount due.'}
        </p>
      )}
      {cashChange > 0 && (
        <p className="text-xs text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
          {isRTL ? 'الباقي للعميل:' : 'Change due:'}{' '}
          <bdi dir="ltr">{formatCurrency(cashChange)}</bdi>
        </p>
      )}
    </div>
  );
}
