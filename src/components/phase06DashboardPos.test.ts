import { describe, expect, it } from 'vitest';
import { createPhase00CompanyState } from '@/test-utils/phase00BaselineHarness';
import { dailyNetSales, productBreakdown, salesSeries } from '@/services/dashboard';
import { previewExchangeTotals } from '@/services/financials';
import { buildUnifiedInvoiceModel, ensureUnifiedInvoice, normalizeInvoice } from './invoice/invoiceModel';
import { buildInvoicePrintHtml } from './invoice/invoicePrint';
import { computeDefaultReturnQuantities, restoredPayment, validateSplitTender } from './pos/posSession';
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

  it('F5 & F3: auto-defaults single-item exchange qty (4,999 -> 18,999 = 14,000 diff) and surfaces tendered/change/remaining in unified invoice models', () => {
    const state = createPhase00CompanyState({ companyId: 'company-a' });
    state.company.vatRate = 0;

    // F5: Exchanging a 4,999 item for an 18,999 item defaults returned qty to 1 so price difference is 14,000 (not 18,999)
    const originalSale = {
      id: 'sale-f5',
      invoiceNumber: 'INV-00010',
      customerId: null,
      customerName: 'Walk-in',
      items: [{ itemId: state.items[0].id, itemName: state.items[0].name, quantity: 1, unitPrice: 4999, discount: 0, total: 4999 }],
      subtotal: 4999,
      discount: 0,
      taxRate: 0,
      taxAmount: 0,
      total: 4999,
      paid: 4999,
      remaining: 0,
      paymentMethod: 'cash' as const,
      paymentStatus: 'paid' as const,
      lifecycleStatus: 'posted' as const,
      createdAt: '2026-12-19T10:00:00Z',
      createdBy: 'Cashier',
      notes: '',
      extraCharges: [],
    };
    const defaultQtys = computeDefaultReturnQuantities(originalSale, [], []);
    expect(defaultQtys[`0:${state.items[0].id}`]).toBe(1);
    const returnedItems = originalSale.items.map((li, idx) => ({
      ...li,
      quantity: defaultQtys[`${idx}:${li.itemId}`] || 0,
    }));
    const newItems = [{ itemId: state.items[1].id, itemName: state.items[1].name, quantity: 1, unitPrice: 18999, discount: 0, total: 18999 }];
    const exTotals = previewExchangeTotals(state, originalSale, returnedItems, newItems);
    expect(exTotals.returnedTotal).toBe(4999);
    expect(exTotals.newTotal).toBe(18999);
    expect(exTotals.priceDifference).toBe(14000);

    // F3: Cash overpayment sale (30,000 tendered for 26,499) preserves tenderedAmount, changeAmount, and remaining across unified/legacy models & print HTML
    const overpaidSale = {
      ...originalSale,
      id: 'sale-f3',
      invoiceNumber: 'INV-00011',
      items: [{ itemId: state.items[0].id, itemName: state.items[0].name, quantity: 1, unitPrice: 26499, discount: 0, total: 26499 }],
      subtotal: 26499,
      total: 26499,
      paid: 26499,
      paidAtIssue: 26499,
      tenderedAmount: 30000,
      changeAmount: 3501,
      remaining: 0,
      tenders: [{ id: 'tnd-f3', accountId: state.treasuryAccounts[0].id, accountName: state.treasuryAccounts[0].name, method: 'cash' as const, amount: 26499, createdAt: '2026-12-19T10:05:00Z', createdBy: 'Cashier' }],
    };
    const unified = buildUnifiedInvoiceModel(state, overpaidSale, 'sale', { mode: 'original', isRTL: false });
    expect(unified.tenderedAmount).toBe(30000);
    expect(unified.changeAmount).toBe(3501);
    expect(unified.remaining).toBe(0);
    expect(unified.payments.tenderedAmount).toBe(30000);
    expect(unified.payments.changeAmount).toBe(3501);
    expect(unified.payments.invoiceRemaining).toBe(0);

    const legacyNorm = normalizeInvoice({ ...overpaidSale, changeAmount: undefined });
    expect(legacyNorm.tenderedAmount).toBe(30000);
    expect(legacyNorm.changeAmount).toBe(3501);
    expect(legacyNorm.remaining).toBe(0);

    const ensured = ensureUnifiedInvoice({
      invoiceNumber: 'INV-LEGACY',
      partyName: 'Walk-in',
      createdBy: 'Cashier',
      createdAt: '2026-12-19T10:05:00Z',
      items: [],
      subtotal: 26499,
      discount: 0,
      extraCharges: [],
      total: 26499,
      paid: 26499,
      tenderedAmount: 30000,
      changeAmount: 3501,
      remaining: 0,
      previousBalance: 0,
    }, 'sale');
    expect(ensured.payments.tenderedAmount).toBe(30000);
    expect(ensured.payments.changeAmount).toBe(3501);

    const html = buildInvoicePrintHtml(unified, state.company, state.invoiceDesign, 'sale', false);
    expect(html).toContain('30,000.00');
    expect(html).toContain('3,501.00');
    expect(html).toContain('26,499.00');
  });
});
