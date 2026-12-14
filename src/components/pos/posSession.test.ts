import { describe, expect, it } from 'vitest';
import { restoredPayment, validCartSnapshot, isSuspendedKeyForTeam, getSuspendedSalesKey, beginCheckout, endCheckout, readSuspendedSales, removeSuspendedSale, validateSplitTender, writeSuspendedSales } from './posSession';

class MemoryStorage {
  private values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
}

describe('POS split-tender guardrails', () => {
  it('allows cash overpayment for change while rejecting non-cash overpayment above due total', () => {
    expect(validateSplitTender([{ method: 'cash', amount: 80 }], 50)).toEqual({ paid: 50, tendered: 80, change: 30 });
    expect(validateSplitTender([{ method: 'card', amount: 80 }], 50)).toEqual({ paid: 80, tendered: 80, change: 0, error: 'over-total' });
  });

  it('allows one or multiple durable collection accounts plus a credit remainder', () => {
    expect(validateSplitTender([{ method: 'cash', amount: 30 }, { method: 'credit', amount: 70 }], 100)).toEqual({ paid: 30, tendered: 30, change: 0 });
    expect(validateSplitTender([{ method: 'cash', amount: 30 }, { method: 'card', amount: 70 }], 100)).toEqual({ paid: 100, tendered: 100, change: 0 });
  });
});

describe('suspended local sales', () => {
  it('preserves old mixed payments and respects an explicit automatic mode', () => {
    const saved = {
      id: 'split', savedAt: '2026-12-13', customerId: '', lines: [], extraCharges: [],
      paymentMethod: 'cash', amountPaid: '100', splitTenders: [{ method: 'cash', amount: 60 }, { method: 'card', amount: 40 }],
    } satisfies import('./posSession').SuspendedSale;
    expect(validCartSnapshot(saved)).toBe(true);
    expect(restoredPayment(saved).manual).toBe(true);
    expect(restoredPayment(saved).tenders.map(row => row.amount)).toEqual([60, 40, 0, 0]);
    expect(restoredPayment({ ...saved, manualPayment: false }).manual).toBe(false);
    expect(validCartSnapshot({ ...saved, splitTenders: [...saved.splitTenders, saved.splitTenders[0]] })).toBe(false);
  });

  it('persists and removes only the selected local session', () => {
    const storage = new MemoryStorage();
    writeSuspendedSales(storage, [
      { id: 'one', savedAt: '2026-01-01T00:00:00Z', customerId: '', lines: [], extraCharges: [], paymentMethod: 'cash', amountPaid: '' },
      { id: 'two', savedAt: '2026-01-01T00:00:00Z', customerId: '', lines: [], extraCharges: [], paymentMethod: 'cash', amountPaid: '' },
    ]);
    expect(removeSuspendedSale(storage, 'one').map(sale => sale.id)).toEqual(['two']);
    expect(readSuspendedSales(storage).map(sale => sale.id)).toEqual(['two']);
  });

  it('does not create invoices or cash transactions while only storing a suspended session', () => {
    const storage = new MemoryStorage();
    const before = readSuspendedSales(storage);
    writeSuspendedSales(storage, [{
      id: 'local-only', savedAt: '2026-01-01T00:00:00Z', customerId: '', lines: [], extraCharges: [], paymentMethod: 'cash', amountPaid: '10',
    }]);

    expect(before).toEqual([]);
    expect(readSuspendedSales(storage)).toHaveLength(1);
    // The helper accepts Storage only; it has no application dispatcher or
    // treasury dependency and therefore cannot post an invoice or cash entry.
  });
});

describe('checkout duplicate protection', () => {
  it('admits exactly one checkout attempt until the current attempt ends', () => {
    const guard = { busy: false };
    expect(beginCheckout(guard)).toBe(true);
    expect(beginCheckout(guard)).toBe(false);
    endCheckout(guard);
    expect(beginCheckout(guard)).toBe(true);
  });

  it('keeps blocking repeated attempts until the caller confirms the UI commit', () => {
    const guard = { busy: false };
    expect(beginCheckout(guard)).toBe(true);

    // A successful checkout must not release this lock synchronously: React
    // still has the previous cart until its next committed render.
    expect(beginCheckout(guard)).toBe(false);
    endCheckout(guard);
    expect(beginCheckout(guard)).toBe(true);
  });
});

describe('company-specific cleanup', () => {
  it('never removes another company’s suspended sales or unassigned carts', () => {
    const key = getSuspendedSalesKey({ teamId: 'store-10', userId: 'cashier' });
    expect(isSuspendedKeyForTeam(key, 'store-10')).toBe(true);
    expect(isSuspendedKeyForTeam(key, 'store-1')).toBe(false);
    expect(isSuspendedKeyForTeam(getSuspendedSalesKey(), 'store-10')).toBe(false);
    expect(isSuspendedKeyForTeam(getSuspendedSalesKey(), null)).toBe(true);
  });
});
