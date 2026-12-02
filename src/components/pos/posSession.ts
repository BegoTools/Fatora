export type PosPaymentMethod = 'cash' | 'card' | 'wallet' | 'credit';

export interface PosSplitTender {
  method: PosPaymentMethod;
  amount: number;
}

export interface SuspendedCartLine {
  itemId: string;
  quantity: number;
  unitPrice: number;
  discount: number;
}

export interface SuspendedSale {
  id: string;
  savedAt: string;
  customerId: string;
  lines: SuspendedCartLine[];
  extraCharges: { id: string; description: string; amount: number }[];
  paymentMethod: PosPaymentMethod;
  amountPaid: string;
  splitTenders?: PosSplitTender[];
}

const storageKey = 'easy-store.pos.suspended-sales.v1';

export function roundMoney(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
}

/**
 * Sale invoices now persist immutable tender rows, so cash/card/wallet may be
 * combined. Cash over-tender yields customer change; non-cash tenders cannot
 * exceed the amount due. Credit remains the unpaid remainder.
 */
export function validateSplitTender(
  tenders: PosSplitTender[],
  totalDue: number,
): { paid: number; tendered: number; change: number; error?: 'over-total' } {
  const due = roundMoney(Math.max(0, totalDue));
  const validTenders = tenders.filter(tender => tender.method !== 'credit' && tender.amount > 0);
  const tendered = roundMoney(validTenders.reduce((sum, tender) => sum + tender.amount, 0));
  const nonCashPaid = roundMoney(
    validTenders
      .filter(tender => tender.method !== 'cash')
      .reduce((sum, tender) => sum + tender.amount, 0),
  );
  if (nonCashPaid > due) {
    return { paid: tendered, tendered, change: 0, error: 'over-total' };
  }
  const paid = roundMoney(Math.min(tendered, due));
  const change = roundMoney(Math.max(0, tendered - due));
  return { paid, tendered, change };
}

export function readSuspendedSales(storage: Pick<Storage, 'getItem'> | undefined): SuspendedSale[] {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(storageKey) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((sale): sale is SuspendedSale => Boolean(sale) && typeof sale === 'object' &&
      typeof sale.id === 'string' && Array.isArray((sale as SuspendedSale).lines));
  } catch {
    return [];
  }
}

export function writeSuspendedSales(storage: Pick<Storage, 'setItem'> | undefined, sales: SuspendedSale[]): void {
  try {
    if (storage) storage.setItem(storageKey, JSON.stringify(sales));
  } catch {
    // Suspending is a convenience feature; checkout must not be affected by a
    // browser that has disabled local storage.
  }
}

export function removeSuspendedSale(storage: Pick<Storage, 'setItem' | 'getItem'> | undefined, id: string): SuspendedSale[] {
  const remaining = readSuspendedSales(storage).filter(sale => sale.id !== id);
  writeSuspendedSales(storage, remaining);
  return remaining;
}

export interface CheckoutGuard { busy: boolean; }

/** Prevents duplicate dispatches caused by rapid double-clicks/keypresses. */
export function beginCheckout(guard: CheckoutGuard): boolean {
  if (guard.busy) return false;
  guard.busy = true;
  return true;
}

export function endCheckout(guard: CheckoutGuard): void {
  guard.busy = false;
}
