import { roundMoney, type PosPaymentMethod, type PosSplitTender } from './posSession';

interface SplitTenderPanelProps {
  isRTL: boolean;
  totalDue: number;
  tenders: PosSplitTender[];
  onChange: (tenders: PosSplitTender[]) => void;
  formatCurrency: (value: number) => string;
}

const collectedMethods: PosPaymentMethod[] = ['cash', 'card', 'wallet'];

export function SplitTenderPanel({ isRTL, totalDue, tenders, onChange, formatCurrency }: SplitTenderPanelProps) {
  const setAmount = (method: PosPaymentMethod, rawValue: string) => {
    const amount = Math.max(0, Number(rawValue) || 0);
    onChange(tenders.map(tender => tender.method === method ? { ...tender, amount } : tender));
  };
  const due = roundMoney(Math.max(0, totalDue));
  const paid = roundMoney(tenders.reduce((sum, tender) => tender.method === 'credit' ? sum : sum + tender.amount, 0));
  const nonCashPaid = roundMoney(tenders.reduce((sum, tender) => (tender.method === 'credit' || tender.method === 'cash') ? sum : sum + tender.amount, 0));
  const overNonCash = nonCashPaid > due;
  const cashChange = !overNonCash && paid > due ? roundMoney(paid - due) : 0;

  return (
    <div className="space-y-2" data-testid="split-tender-panel">
      <div className="flex justify-between text-xs text-muted-foreground"><span>{isRTL ? 'دفعة + آجل' : 'Payment + credit remainder'}</span><span>{formatCurrency(Math.max(0, roundMoney(due - paid)))}</span></div>
      <div className="grid grid-cols-3 gap-2">
        {collectedMethods.map(method => {
          const tender = tenders.find(value => value.method === method) ?? { method, amount: 0 };
          return <label key={method} className="text-[11px] text-muted-foreground capitalize">{method}
            <input aria-label={`${method} split amount`} type="number" min="0" value={tender.amount || ''} onChange={event => setAmount(method, event.target.value)} className="mt-1 w-full rounded border border-border bg-card px-2 py-1 font-mono text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary" />
          </label>;
        })}
      </div>
      {overNonCash && <p className="text-xs text-destructive">{isRTL ? 'إجمالي الدفعات غير النقدية لا يجوز أن يتجاوز المستحق.' : 'Non-cash tenders cannot exceed the amount due.'}</p>}
      {cashChange > 0 && <p className="text-xs text-emerald-600 dark:text-emerald-400 font-mono">{isRTL ? `الباقي للعميل: ${formatCurrency(cashChange)}` : `Change due: ${formatCurrency(cashChange)}`}</p>}
    </div>
  );
}
