import { describe, expect, it } from 'vitest';
import { createPhase00CompanyState } from '@/test-utils/phase00BaselineHarness';
import { dailyNetSales, productBreakdown, salesSeries } from '@/services/dashboard';
import { restoredPayment, validateSplitTender } from './pos/posSession';
import { getAuthorizedWarehouses, getItemWarehouseQuantity, isItemSellableInWarehouse } from '@/services/warehouse';

describe('Phase 06 Dashboard parity & POS component invariants', () => {
  it('computes zero sales, negative net today, large balances, and EOM series accurately', () => {
    const base = createPhase00CompanyState({ companyId: 'company-a' });
    base.company.vatRate = 0;

    // 1. Zero sales
    expect(dailyNetSales({ ...base, salesInvoices: [], returns: [], exchanges: [] }).size).toBe(0);
    const emptyBreak = productBreakdown({ items: base.items, categories: base.categories }, [], true);
    expect(emptyBreak.topItems).toEqual([]);
    expect(emptyBreak.salesByCategory).toEqual([]);

    // 2. Returns exceeding today's sales -> negative net today
    const negMap = dailyNetSales({
      salesInvoices: [{
        id: 's1', invoiceNumber: 'INV-1', customerId: null, customerName: 'Walk-in',
        items: [{ itemId: 'item-standard-a', itemName: 'Std', quantity: 2, unitPrice: 100, discount: 0, total: 200 }],
        subtotal: 200, discount: 0, taxRate: 0.15, taxAmount: 30, total: 230, paid: 230, remaining: 0,
        paymentMethod: 'cash', paymentStatus: 'paid', lifecycleStatus: 'posted',
        businessDate: '2026-12-31', createdAt: '2026-12-31T10:00:00Z', createdBy: 'Owner', notes: '', extraCharges: [],
      }],
      returns: [{
        id: 'r1', returnNumber: 'RET-1', originalInvoiceId: 's1', originalInvoiceNumber: 'INV-1',
        customerId: null, customerName: 'Walk-in',
        items: [{ itemId: 'item-standard-a', itemName: 'Std', quantity: 5, unitPrice: 100, discount: 0, total: 500 }],
        taxAmount: 75, total: 575, refund: 575, notes: '',
        businessDate: '2026-12-31', createdAt: '2026-12-31T12:00:00Z', createdBy: 'Owner',
      }],
      exchanges: [],
    });
    expect(negMap.get('2026-12-31')).toBe(-300);

    // 3. Large balance precision
    const bigMap = dailyNetSales({
      salesInvoices: [{
        id: 's-big', invoiceNumber: 'INV-BIG', customerId: null, customerName: 'VIP',
        items: [], subtotal: 12345678.9, discount: 0, taxAmount: 0, total: 12345678.9, paid: 12345678.9, remaining: 0,
        paymentMethod: 'card', paymentStatus: 'paid', lifecycleStatus: 'posted',
        businessDate: '2026-12-31', createdAt: '2026-12-31T08:00:00Z', createdBy: 'Owner', notes: '', extraCharges: [],
      }],
      returns: [],
      exchanges: [],
    });
    expect(bigMap.get('2026-12-31')).toBe(12345678.9);

    // 4. End-of-month & leap/non-leap year series bucket length
    const eomSeries = salesSeries(bigMap, 'year', new Date('2026-12-31T12:00:00'), 'en-US');
    expect(eomSeries).toHaveLength(12);
    expect(eomSeries[11].sales).toBe(12345678.9);
  });

  it('preserves POS split tender validation, suspended payment restoration, and warehouse visibility rules', () => {
    const splitOk = validateSplitTender([
      { method: 'cash', amount: 60 },
      { method: 'card', amount: 40 },
      { method: 'wallet', amount: 0 },
      { method: 'credit', amount: 0 },
    ], 100);
    expect(splitOk.error).toBeUndefined();
    expect(splitOk.paid).toBe(100);
    expect(splitOk.change).toBe(0);

    const overNonCash = validateSplitTender([
      { method: 'cash', amount: 0 },
      { method: 'card', amount: 120 },
      { method: 'wallet', amount: 0 },
      { method: 'credit', amount: 0 },
    ], 100);
    expect(overNonCash.error).toBe('over-total');

    const restored = restoredPayment({
      id: 'susp-1',
      savedAt: '2026-12-13T10:00:00Z',
      customerId: '',
      lines: [],
      extraCharges: [],
      paymentMethod: 'cash',
      amountPaid: '100',
      splitTenders: [
        { method: 'cash', amount: 60 },
        { method: 'card', amount: 40 },
        { method: 'wallet', amount: 0 },
        { method: 'credit', amount: 0 },
      ],
      manualPayment: true,
    });
    expect(restored.manual).toBe(true);
    expect(restored.tenders.find(t => t.method === 'card')?.amount).toBe(40);

    const state = createPhase00CompanyState({ companyId: 'company-a' });
    state.items[0].stockByWarehouse = [
      { warehouseId: 'wh-main', quantity: 0 },
      { warehouseId: 'wh-branch', quantity: 4 },
    ];
    expect(getAuthorizedWarehouses(state, state.users?.[0], 'branch-main').length).toBeGreaterThan(0);
    expect(getItemWarehouseQuantity(state.items[0], 'wh-main', 0)).toBe(0);
    expect(isItemSellableInWarehouse(state, state.items[0], 'wh-main')).toBe(false);
    expect(isItemSellableInWarehouse(state, state.items[0], 'wh-branch')).toBe(true);
  });
});
