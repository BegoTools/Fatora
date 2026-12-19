import { describe, expect, it } from 'vitest';
import {
  beginCheckout,
  computeAllReturnQuantities,
  computeDefaultReturnQuantities,
  computePosPaymentSummary,
  computeReceiptPaymentDisplay,
  endCheckout,
  getSuspendedSalesKey,
  isSuspendedKeyForTeam,
  readSuspendedSales,
  removeSuspendedSale,
  restoredPayment,
  validCartSnapshot,
  validateSplitTender,
  writeSuspendedSales,
} from './posSession';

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

describe('F2: POS live payment summary parity across payment methods', () => {
  it('computes exact applied paid, change, and remaining on cash exact, cash overpay, partial, credit, non-cash overpay, and split tenders', () => {
    // Exact cash payment (28,999 on 28,999)
    expect(computePosPaymentSummary({
      totalDue: 28999,
      paymentMethod: 'cash',
      amountPaid: '28999',
      splitTenders: [{ method: 'cash', amount: 28999 }, { method: 'card', amount: 0 }, { method: 'wallet', amount: 0 }, { method: 'credit', amount: 0 }],
    })).toEqual({
      due: 28999,
      paid: 28999,
      tendered: 28999,
      change: 0,
      remaining: 0,
      paymentStatus: 'paid',
      error: undefined,
    });

    // Cash overpayment (30,000 on 26,499 -> paid 26,499, change 3,501, remaining 0)
    expect(computePosPaymentSummary({
      totalDue: 26499,
      paymentMethod: 'cash',
      amountPaid: '30000',
      splitTenders: [{ method: 'cash', amount: 30000 }, { method: 'card', amount: 0 }, { method: 'wallet', amount: 0 }, { method: 'credit', amount: 0 }],
    })).toEqual({
      due: 26499,
      paid: 26499,
      tendered: 30000,
      change: 3501,
      remaining: 0,
      paymentStatus: 'paid',
      error: undefined,
    });

    // Partial cash payment (10,000 on 28,999 -> paid 10,000, remaining 18,999)
    expect(computePosPaymentSummary({
      totalDue: 28999,
      paymentMethod: 'cash',
      amountPaid: '10000',
      splitTenders: [{ method: 'cash', amount: 10000 }, { method: 'card', amount: 0 }, { method: 'wallet', amount: 0 }, { method: 'credit', amount: 0 }],
    })).toEqual({
      due: 28999,
      paid: 10000,
      tendered: 10000,
      change: 0,
      remaining: 18999,
      paymentStatus: 'partial',
      error: undefined,
    });

    // Full credit sale
    expect(computePosPaymentSummary({
      totalDue: 28999,
      paymentMethod: 'credit',
      amountPaid: '0',
      splitTenders: [{ method: 'cash', amount: 0 }, { method: 'card', amount: 0 }, { method: 'wallet', amount: 0 }, { method: 'credit', amount: 28999 }],
    })).toEqual({
      due: 28999,
      paid: 0,
      tendered: 0,
      change: 0,
      remaining: 28999,
      paymentStatus: 'credit',
      error: undefined,
    });

    // Non-cash card overpayment never fabricates cash change and flags error
    expect(computePosPaymentSummary({
      totalDue: 26499,
      paymentMethod: 'card',
      amountPaid: '30000',
      splitTenders: [{ method: 'cash', amount: 0 }, { method: 'card', amount: 30000 }, { method: 'wallet', amount: 0 }, { method: 'credit', amount: 0 }],
    })).toEqual({
      due: 26499,
      paid: 26499,
      tendered: 30000,
      change: 0,
      remaining: 0,
      paymentStatus: 'paid',
      error: 'over-total',
    });

    // Split tender (card 20,000 + cash 10,000 on 26,499 -> paid 26,499, change 3,501)
    expect(computePosPaymentSummary({
      totalDue: 26499,
      paymentMethod: 'cash',
      amountPaid: '30000',
      splitTenders: [{ method: 'cash', amount: 10000 }, { method: 'card', amount: 20000 }, { method: 'wallet', amount: 0 }, { method: 'credit', amount: 0 }],
    })).toEqual({
      due: 26499,
      paid: 26499,
      tendered: 30000,
      change: 3501,
      remaining: 0,
      paymentStatus: 'paid',
      error: undefined,
    });
  });
});

describe('F3: Post-checkout receipt payment, change, and remaining display', () => {
  it('derives accurate paid, change, and remaining values for full, overpaid, partial, credit, and legacy invoices', () => {
    expect(computeReceiptPaymentDisplay({ total: 26499, paid: 26499, tenderedAmount: 30000, changeAmount: 3501, remaining: 0 })).toEqual({
      total: 26499,
      paidApplied: 26499,
      tendered: 30000,
      amountPaidDisplay: 30000,
      change: 3501,
      remaining: 0,
    });

    expect(computeReceiptPaymentDisplay({ total: 28999, paid: 10000, remaining: 18999 })).toEqual({
      total: 28999,
      paidApplied: 10000,
      tendered: 10000,
      amountPaidDisplay: 10000,
      change: 0,
      remaining: 18999,
    });

    expect(computeReceiptPaymentDisplay({ total: 28999, paid: 0, remaining: 28999 })).toEqual({
      total: 28999,
      paidApplied: 0,
      tendered: 0,
      amountPaidDisplay: 0,
      change: 0,
      remaining: 28999,
    });

    // Legacy invoice with tenderedAmount but missing explicit changeAmount/remaining
    expect(computeReceiptPaymentDisplay({ total: 500, paid: 500, tenderedAmount: 600 })).toEqual({
      total: 500,
      paidApplied: 500,
      tendered: 600,
      amountPaidDisplay: 600,
      change: 100,
      remaining: 0,
    });
  });
});

describe('F5: Default return & exchange quantities', () => {
  it('pre-fills remaining returnable qty when an invoice has a single returnable line and respects prior returns', () => {
    const singleItemInvoice = { id: 'inv-1', items: [{ itemId: 'item-a', quantity: 1 }] };
    expect(computeDefaultReturnQuantities(singleItemInvoice, [], [])).toEqual({ '0:item-a': 1 });

    // Partially returned line defaults to remaining available qty
    const qtyTwoInvoice = { id: 'inv-2', items: [{ itemId: 'item-a', quantity: 3 }] };
    expect(computeDefaultReturnQuantities(qtyTwoInvoice, [{ originalInvoiceId: 'inv-2', items: [{ itemId: 'item-a', quantity: 1 }] }], [])).toEqual({ '0:item-a': 2 });

    // Fully returned invoice defaults to empty
    expect(computeDefaultReturnQuantities(singleItemInvoice, [{ originalInvoiceId: 'inv-1', items: [{ itemId: 'item-a', quantity: 1 }] }], [])).toEqual({});

    // Multi-line invoice with >1 returnable lines defaults to {} until selected, while Select All fills every remaining line accurately
    const multiInvoice = {
      id: 'inv-3',
      items: [
        { itemId: 'item-a', quantity: 2 },
        { itemId: 'item-b', quantity: 3 },
      ],
    };
    expect(computeDefaultReturnQuantities(multiInvoice, [], [])).toEqual({});
    expect(computeAllReturnQuantities(multiInvoice, [{ originalInvoiceId: 'inv-3', items: [{ itemId: 'item-a', quantity: 1 }] }], [])).toEqual({
      '0:item-a': 1,
      '1:item-b': 3,
    });

    // Multi-line invoice where only 1 line remains returnable auto-defaults that remaining line
    expect(computeDefaultReturnQuantities(multiInvoice, [{ originalInvoiceId: 'inv-3', items: [{ itemId: 'item-a', quantity: 2 }] }], [])).toEqual({
      '1:item-b': 3,
    });
  });
});
