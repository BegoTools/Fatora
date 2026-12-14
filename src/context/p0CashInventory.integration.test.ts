import { describe, expect, it } from 'vitest';
import { mayDispatchDocument } from '@/context/appCommands';
import { appReducer } from '@/context/AppContext';
import { getDefaultState } from '@/db';
import { closeTreasuryShift } from '@/services/treasuryControls';
import type { Customer, ExchangeInvoice, Item, PurchaseInvoice, ReturnInvoice, SaleInvoice, Supplier } from '@/types';

const timestamp = '2026-01-01T00:00:00.000Z';

function item(id: string, stockQuantity = 0, averageCost?: number): Item {
  return {
    id, name: id, nameAr: id, barcode: '', barcodes: [], subUnits: [], categoryId: '', unit: 'piece',
    purchasePrice: 10, averageCost, salePrice: 30, wholesalePrice: 0, stockQuantity, minStockLevel: 0,
    description: '', isActive: true, createdAt: timestamp,
  };
}

function customer(id: string): Customer {
  return { id, name: id, nameAr: id, phone: '', email: '', address: '', creditLimit: 1_000, balance: 0, notes: '', isActive: true, createdAt: timestamp };
}

function supplier(id: string): Supplier {
  return { id, name: id, nameAr: id, phone: '', email: '', address: '', balance: 0, isActive: true, createdAt: timestamp };
}

function context(data = getDefaultState()): Parameters<typeof appReducer>[0] {
  return {
    data,
    ui: { currentModule: 'dashboard', sidebarOpen: true, isLoading: false, toast: null },
  };
}

function purchase(id: string, itemId: string, supplierId: string, paid = 0): PurchaseInvoice {
  return {
    id, invoiceNumber: id, supplierId, supplierName: supplierId,
    items: [{ itemId, itemName: itemId, quantity: 10, unitPrice: 20, discount: 0, total: 200 }],
    subtotal: 200, discount: 0, shippingCost: 0, total: 200, paid, remaining: 200 - paid,
    paymentStatus: paid ? 'partial' : 'unpaid', notes: '', extraCharges: [], createdAt: timestamp, createdBy: 'test',
  };
}

function sale(id: string, itemId: string, customerId: string | null, paid = customerId ? 0 : 120): SaleInvoice {
  return {
    id, invoiceNumber: id, customerId, customerName: customerId || 'Walk-in',
    items: [{ itemId, itemName: itemId, quantity: 4, unitPrice: 30, discount: 0, total: 120 }],
    subtotal: 120, discount: 0, total: 120, paid, remaining: 120 - paid,
    paymentMethod: paid >= 120 ? 'cash' : 'credit',
    paymentStatus: paid >= 120 ? 'paid' : (paid > 0 ? 'partial' : 'credit'), notes: '', extraCharges: [], createdAt: timestamp, createdBy: 'test',
  };
}

describe('P0 cash and inventory integration flows', () => {
  it('does not duplicate stock, money or points when a sale or purchase is retried', () => {
    let state = context({ ...getDefaultState(), items: [item('item-1', 20)], customers: [customer('c1')], suppliers: [supplier('s1')] });
    const invoice = sale('RETRY', 'item-1', 'c1', 120);
    state = appReducer(state, { type: 'ADD_SALE', payload: invoice });
    expect(state.data.items[0].stockQuantity).toBe(16);
    expect(state.data.customers[0].loyalty?.points).toBe(12);
    expect(appReducer(state, { type: 'ADD_SALE', payload: invoice })).toBe(state);
    const received = purchase('RECEIPT', 'item-1', 's1');
    state = appReducer(state, { type: 'ADD_PURCHASE', payload: received });
    expect(state.data.items[0].stockQuantity).toBe(26);
    expect(appReducer(state, { type: 'ADD_PURCHASE', payload: received })).toBe(state);
  });

  it('keeps an approved document when posting is rejected by a closed treasury', () => {
    let state = context({ ...getDefaultState(), items: [item('item-1', 20)], suppliers: [supplier('s1')] });
    state = appReducer(state, { type: 'ADD_SALE', payload: { ...sale('APPROVED', 'item-1', null, 120), lifecycleStatus: 'approved' } });
    state = appReducer(state, { type: 'ADD_PURCHASE', payload: { ...purchase('APPROVED-PO', 'item-1', 's1', 20), lifecycleStatus: 'approved' } });
    state = context(closeTreasuryShift(state.data, { accountId: state.data.treasuryAccounts[0].id, countedBalance: 0, referenceNumber: 'CLOSE', createdBy: 'manager' }));
    expect(appReducer(state, { type: 'UPDATE_SALE', payload: { ...state.data.salesInvoices[0], lifecycleStatus: 'posted' } })).toBe(state);
    expect(appReducer(state, { type: 'UPDATE_PURCHASE', payload: { ...state.data.purchaseInvoices[0], lifecycleStatus: 'posted' } })).toBe(state);
    expect(state.data.salesInvoices[0].lifecycleStatus).toBe('approved');
    expect(state.data.purchaseInvoices[0].lifecycleStatus).toBe('approved');
  });

  it('does not add draft or approved sales to customer debt after state reload', () => {
    let state = context({ ...getDefaultState(), items: [item('item-1', 20)], customers: [customer('c1')] });
    state = appReducer(state, { type: 'ADD_SALE', payload: { ...sale('DRAFT-DEBT', 'item-1', 'c1'), lifecycleStatus: 'draft' } });
    state = appReducer(state, { type: 'ADD_SALE', payload: { ...sale('APPROVED-DEBT', 'item-1', 'c1'), lifecycleStatus: 'approved' } });
    state = appReducer(state, { type: 'SET_STATE', payload: JSON.parse(JSON.stringify(state.data)) });
    expect(state.data.customers[0].balance).toBe(0);
    expect(state.data.items[0].stockQuantity).toBe(20);
  });

  it('derives promotion discounts and ignores an injected posting stamp', () => {
    const c = { ...customer('c1'), loyalty: { points: 20, lifetimeEarnedPoints: 20, transactions: [] } };
    const initial = context({ ...getDefaultState(), items: [item('item-1', 20)], customers: [c], coupons: [{ id: 'cp', code: 'TEN', status: 'active', discount: { kind: 'fixed', value: 10 }, usedOperationIds: [], usageLimit: 1 }] });
    const result = appReducer(initial, { type: 'ADD_SALE', payload: { ...sale('PROMO', 'item-1', 'c1'), loyaltyRedemptionPoints: 10, loyaltyDiscount: 999, couponId: 'cp', couponCode: 'TEN', couponDiscount: 999, promotionOperationId: 'forged' } });
    expect(result.data.salesInvoices[0]).toMatchObject({ total: 100, loyaltyDiscount: 10, couponDiscount: 10, promotionOperationId: 'sale-promo-PROMO' });
    expect(result.data.customers[0].loyalty?.points).toBe(20);
    expect(result.data.coupons?.[0].usedOperationIds).toEqual(['sale-promo-PROMO:coupon']);
    expect(appReducer(result, { type: 'ADD_SALE', payload: { ...sale('REUSE', 'item-1', 'c1'), couponId: 'cp', couponCode: 'TEN' } })).toBe(result);
    const expired = { ...initial, data: { ...initial.data, coupons: initial.data.coupons?.map(coupon => ({ ...coupon, endsAt: '2026-01-02T00:00:00.000Z' })) } };
    expect(appReducer(expired, { type: 'ADD_SALE', payload: { ...sale('BACKDATED', 'item-1', 'c1'), couponId: 'cp', couponCode: 'TEN', createdAt: '2026-01-01T00:00:00.000Z' } })).toBe(expired);
  });

  it('enforces the configured margin after coupons for walk-in and customer sales', () => {
    const initial = context({ ...getDefaultState(), items: [item('item-1', 20, 25)], customers: [customer('c1')], marginPolicy: { minimumMarginPercent: 20, allowBelowMarginWithApproval: true } });
    expect(appReducer(initial, { type: 'ADD_SALE', payload: { ...sale('MARGIN', 'item-1', null), managerApprovedBy: 'forged-manager' } })).toBe(initial);
    expect(appReducer(initial, { type: 'ADD_SALE', payload: { ...sale('MARGIN-C', 'item-1', 'c1'), managerApprovedBy: 'forged-manager' } })).toBe(initial);
    const manager = { id: 'manager-1', name: 'Manager', email: '', isActive: true, role: 'manager' as const };
    const payload = { ...sale('APPROVED-MARGIN', 'item-1', 'c1'), createdById: manager.id, managerApprovedBy: manager.id, managerApprovalReason: 'Approved clearance' };
    const seeded = { ...initial, data: { ...initial.data, users: [manager] } };
    expect(appReducer(seeded, { type: 'ADD_SALE', payload })).toBe(seeded);
    const cashier = { ...manager, id: 'cashier-1', role: 'cashier' as const };
    expect(appReducer(seeded, { type: 'ADD_SALE', payload }, cashier)).toBe(seeded);
    const approved = appReducer(seeded, { type: 'ADD_SALE', payload }, manager);
    expect(approved.data.salesInvoices[0]).toMatchObject({ managerApprovedBy: manager.id, managerApprovalReason: 'Approved clearance', managerApprovedAt: expect.any(String) });
  });

  it('preserves customer financial and benefit balances during card edits', () => {
    const c = { ...customer('c1'), giftCardBalance: 30, storeCreditBalance: 20, loyalty: { points: 10, lifetimeEarnedPoints: 40, transactions: [] } };
    const initial = context({ ...getDefaultState(), customers: [c] });
    const result = appReducer(initial, { type: 'UPDATE_CUSTOMER', payload: { ...c, name: 'Updated', balance: 999, giftCardBalance: 999, storeCreditBalance: 999, loyalty: { ...c.loyalty, points: 999 } } });
    expect(result.data.customers[0]).toMatchObject({ name: 'Updated', balance: 0, giftCardBalance: 30, storeCreditBalance: 20, loyalty: { points: 10 } });
  });

  it('refunds only discounted merchandise and reverses loyalty proportionally without replay', () => {
    let state = context({ ...getDefaultState(), items: [item('item-1', 20)], customers: [{ ...customer('c1'), loyalty: { points: 20, lifetimeEarnedPoints: 20, transactions: [] } }] });
    state = appReducer(state, { type: 'ADD_SALE', payload: { ...sale('LOYALTY-RETURN', 'item-1', 'c1', 100), loyaltyRedemptionPoints: 20 } });
    expect(state.data.salesInvoices[0].total).toBe(100);
    const returned: ReturnInvoice = { id: 'PARTIAL-LOYALTY', returnNumber: 'PARTIAL-LOYALTY', originalInvoiceId: 'LOYALTY-RETURN', originalInvoiceNumber: 'LOYALTY-RETURN', customerId: 'c1', customerName: 'c1', items: [{ itemId: 'item-1', itemName: '', quantity: 2, unitPrice: 999, discount: 0, total: 999 }], total: 999, refund: 999, notes: '', createdAt: timestamp, createdBy: 'test' };
    state = appReducer(state, { type: 'ADD_RETURN', payload: { ...returned, customerId: 'forged-customer' } });
    expect(state.data.returns[0]).toMatchObject({ total: 50, refund: 50 });
    expect(state.data.returns[0].customerId).toBe('c1');
    expect(state.data.customers[0].loyalty).toMatchObject({ points: 15, lifetimeEarnedPoints: 25 });
    expect(appReducer(state, { type: 'ADD_RETURN', payload: returned })).toBe(state);
    state = appReducer(state, { type: 'ADD_RETURN', payload: { ...returned, id: 'REST-LOYALTY', returnNumber: 'REST-LOYALTY' } });
    expect(state.data.customers[0].loyalty).toMatchObject({ points: 20, lifetimeEarnedPoints: 20 });
    expect(state.data.treasuryAccounts[0].balance).toBe(0);
  });

  it('does not let a closed treasury shift accept a sale or a later collection', () => {
    const base = { ...getDefaultState(), items: [item('item-1', 8, 15)], customers: [customer('c-lock')] };
    const lockedData = closeTreasuryShift(
      base,
      { accountId: base.treasuryAccounts[0].id, countedBalance: 0, referenceNumber: 'SHIFT-CLOSE-1', createdBy: 'manager' },
    );
    let state = context(lockedData);
    const paidSale = { ...sale('LOCKED-PAID', 'item-1', null, 120), paymentMethod: 'cash' as const, paymentStatus: 'paid' as const };
    expect(appReducer(state, { type: 'ADD_SALE', payload: paidSale })).toBe(state);

    // A credit sale has no treasury effect, so it may post while the shift is
    // closed. Its later collection, however, must be rejected atomically.
    state = appReducer(state, { type: 'ADD_SALE', payload: sale('LOCKED-CREDIT', 'item-1', 'c-lock', 0) });
    const beforeCollection = state;
    const attempt = appReducer(state, { type: 'UPDATE_SALE', payload: { ...state.data.salesInvoices[0], paid: 120, remaining: 0, paymentStatus: 'paid' } });
    expect(attempt).toBe(beforeCollection);
    expect(attempt.data.treasuryAccounts[0].balance).toBe(0);
    expect(attempt.data.transactions).toHaveLength(0);
  });

  it('keeps a draft sale inert until it is approved and posted, and deletes drafts without reversal effects', () => {
    let state = context({ ...getDefaultState(), items: [item('item-1', 10, 15)], customers: [customer('c-draft')] });
    const draft = { ...sale('DRAFT-1', 'item-1', 'c-draft', 30), lifecycleStatus: 'draft' as const };
    state = appReducer(state, { type: 'ADD_SALE', payload: draft });
    expect(state.data.items[0].stockQuantity).toBe(10);
    expect(state.data.treasuryAccounts[0].balance).toBe(0);
    state = appReducer(state, { type: 'DELETE_SALE', payload: draft.id });
    expect(state.data.items[0].stockQuantity).toBe(10);
    expect(state.data.treasuryAccounts[0].balance).toBe(0);
    expect(state.data.transactions).toHaveLength(0);

    state = appReducer(state, { type: 'ADD_SALE', payload: { ...draft, id: 'DRAFT-2', invoiceNumber: 'DRAFT-2' } });
    state = appReducer(state, { type: 'UPDATE_SALE', payload: { ...state.data.salesInvoices[0], lifecycleStatus: 'approved' } });
    expect(state.data.items[0].stockQuantity).toBe(10);
    state = appReducer(state, { type: 'UPDATE_SALE', payload: { ...state.data.salesInvoices[0], lifecycleStatus: 'posted' } });
    expect(state.data.items[0].stockQuantity).toBe(6);
    expect(state.data.treasuryAccounts[0].balance).toBe(30);
  });

  it('applies and freezes loyalty evidence when a customer sale is posted', () => {
    let state = context({ ...getDefaultState(), items: [item('item-1', 10, 15)], customers: [customer('customer-1')] });

    state = appReducer(state, { type: 'ADD_SALE', payload: sale('LOYALTY-1', 'item-1', 'customer-1') });

    expect(state.data.salesInvoices[0].promotionOperationId).toBe('sale-promo-LOYALTY-1');
    expect(state.data.customers[0].loyalty).toMatchObject({ points: 12, lifetimeEarnedPoints: 12, tierId: 'standard' });
    expect(state.data.customers[0].loyalty?.transactions).toEqual([
      expect.objectContaining({ operationId: 'sale-promo-LOYALTY-1:earn', kind: 'earn', points: 12 }),
    ]);
    expect(state.data.auditLogs[0]).toMatchObject({ action: 'sale.promotions_posted', entityId: 'LOYALTY-1' });
  });

  it('routes card refunds to the original bank account and never drains the safe', () => {
    const base = getDefaultState();
    base.items = [item('item-1', 4, 15)];
    base.treasuryAccounts = [
      { id: 'safe', name: 'Safe', nameAr: 'Safe', type: 'safe', balance: 10, isActive: true, createdAt: timestamp },
      { id: 'bank', name: 'Bank', nameAr: 'Bank', type: 'bank', balance: 50, isActive: true, createdAt: timestamp },
    ];
    let state = context(base);
    state = appReducer(state, { type: 'ADD_SALE', payload: { ...sale('CARD-1', 'item-1', null, 120), paymentMethod: 'card', paymentStatus: 'paid' } });
    state = appReducer(state, { type: 'ADD_EXCHANGE', payload: {
      id: 'EX-CARD', exchangeNumber: 'EX-CARD', originalInvoiceId: 'CARD-1', originalInvoiceNumber: 'CARD-1', customerId: null, customerName: 'Walk-in',
      returnedItems: [{ itemId: 'item-1', itemName: 'item-1', quantity: 2, unitPrice: 30, discount: 0, total: 60 }], newItems: [],
      returnedTotal: 60, newTotal: 0, priceDifference: -60, paid: -60, notes: '', createdAt: timestamp, createdBy: 'test',
    } });
    expect(state.data.transactions.at(-1)).toMatchObject({ accountId: 'bank', category: 'Exchange', amount: 60 });
    state = appReducer(state, { type: 'ADD_RETURN', payload: {
      id: 'RET-CARD', returnNumber: 'RET-CARD', originalInvoiceId: 'CARD-1', originalInvoiceNumber: 'CARD-1', customerId: null, customerName: 'Walk-in',
      items: [{ itemId: 'item-1', itemName: 'item-1', quantity: 2, unitPrice: 30, discount: 0, total: 60 }], total: 60, refund: 60, notes: '', createdAt: timestamp, createdBy: 'test',
    } });
    expect(state.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(10);
    expect(state.data.treasuryAccounts.find(account => account.type === 'bank')?.balance).toBe(50);
    expect(state.data.transactions.at(-1)).toMatchObject({ accountId: 'bank', category: 'Returns', amount: 60 });
  });

  it('freezes replacement cost and blocks reversals with downstream stock documents', () => {
    let state = context({ ...getDefaultState(), items: [item('sold', 4, 15), item('replacement', 2, 25)] });
    state = appReducer(state, { type: 'ADD_SALE', payload: sale('INV-DOWNSTREAM', 'sold', null) });
    state = appReducer(state, { type: 'ADD_EXCHANGE', payload: {
      id: 'EX-FREEZE', exchangeNumber: 'EX-FREEZE', originalInvoiceId: 'INV-DOWNSTREAM', originalInvoiceNumber: 'INV-DOWNSTREAM', customerId: null, customerName: 'Walk-in',
      returnedItems: [{ itemId: 'sold', itemName: 'sold', quantity: 1, unitPrice: 30, discount: 0, total: 30 }],
      newItems: [{ itemId: 'replacement', itemName: 'replacement', quantity: 1, unitPrice: 30, discount: 0, total: 30 }],
      returnedTotal: 30, newTotal: 30, priceDifference: 0, paid: 0, notes: '', createdAt: timestamp, createdBy: 'test',
    } as ExchangeInvoice });
    expect(state.data.exchanges[0].newItems[0].unitCost).toBe(25);
    const beforeReverse = state;
    state = appReducer(state, { type: 'UPDATE_SALE', payload: { ...state.data.salesInvoices[0], lifecycleStatus: 'reversed' } });
    expect(state).toBe(beforeReverse);
  });

  it('blocks purchase reversal after an overlapping downstream sale', () => {
    let state = context({ ...getDefaultState(), items: [item('item-1')], suppliers: [supplier('supplier-1')] });
    const postedPurchase = { ...purchase('PO-DOWNSTREAM', 'item-1', 'supplier-1'), createdAt: '2026-01-01T00:00:00.000Z' };
    state = appReducer(state, { type: 'ADD_PURCHASE', payload: postedPurchase });
    state = appReducer(state, { type: 'ADD_SALE', payload: { ...sale('INV-AFTER-PO', 'item-1', null), createdAt: '2026-02-01T00:00:00.000Z' } });
    const beforeReverse = state;
    state = appReducer(state, { type: 'UPDATE_PURCHASE', payload: { ...state.data.purchaseInvoices[0], lifecycleStatus: 'reversed' } });
    expect(state).toBe(beforeReverse);
  });

  it('carries weighted purchase cost through a sale snapshot and its return', () => {
    let state = context({ ...getDefaultState(), items: [item('item-1', 10, 10)], suppliers: [supplier('supplier-1')] });
    state = appReducer(state, { type: 'ADD_PURCHASE', payload: purchase('PO-1', 'item-1', 'supplier-1') });

    expect(state.data.items[0]).toMatchObject({ stockQuantity: 20, averageCost: 15 });

    state = appReducer(state, { type: 'ADD_SALE', payload: sale('INV-1', 'item-1', null) });
    expect(state.data.items[0]).toMatchObject({ stockQuantity: 16, averageCost: 15 });
    expect(state.data.salesInvoices[0].items[0].unitCost).toBe(15);

    const returned: ReturnInvoice = {
      id: 'RET-1', returnNumber: 'RET-1', originalInvoiceId: 'INV-1', originalInvoiceNumber: 'INV-1',
      customerId: null, customerName: 'Walk-in',
      items: [{ itemId: 'item-1', itemName: 'untrusted', quantity: 2, unitPrice: 0, unitCost: 0, discount: 0, total: 0 }],
      total: 0, refund: 0, notes: '', createdAt: timestamp, createdBy: 'test',
    };
    state = appReducer(state, { type: 'ADD_RETURN', payload: returned });

    expect(state.data.returns[0].items[0]).toMatchObject({ quantity: 2, unitCost: 15 });
    expect(state.data.items[0]).toMatchObject({ stockQuantity: 18, averageCost: 15 });
  });

  it('records a credit sale down payment and later collection as immutable cash tenders', () => {
    let state = context({ ...getDefaultState(), items: [item('item-1', 4, 15)], customers: [customer('customer-1')] });
    state = appReducer(state, { type: 'ADD_SALE', payload: sale('INV-2', 'item-1', 'customer-1', 30) });

    expect(state.data.salesInvoices[0]).toMatchObject({ paid: 30, remaining: 90, downPayment: 30, netAmount: 90 });
    expect(state.data.customers[0].balance).toBe(90);
    expect(state.data.treasuryAccounts[0].balance).toBe(30);
    expect(state.data.transactions).toHaveLength(1);
    expect(state.data.transactions[0]).toMatchObject({ type: 'income', amount: 30, category: 'Sales', referenceNumber: 'INV-2' });

    state = appReducer(state, { type: 'UPDATE_SALE', payload: { ...state.data.salesInvoices[0], paid: 120, remaining: 0, paymentStatus: 'paid' } });

    expect(state.data.salesInvoices[0]).toMatchObject({ paid: 120, remaining: 0, downPayment: 120, netAmount: 0, paymentStatus: 'paid' });
    expect(state.data.customers[0].balance).toBe(0);
    expect(state.data.treasuryAccounts[0].balance).toBe(120);
    expect(state.data.transactions).toHaveLength(2);
    expect(state.data.transactions.reduce((sum, transaction) => sum + transaction.amount, 0)).toBe(120);
  });

  it('keeps supplier liability, cash, and immutable payment rows synchronized for partial then full payment', () => {
    const baseData = getDefaultState();
    let state = context({
      ...baseData,
      items: [item('item-1')],
      suppliers: [supplier('supplier-1')],
      treasuryAccounts: baseData.treasuryAccounts.map(a => a.type === 'safe' ? { ...a, balance: 500 } : a),
    });
    state = appReducer(state, { type: 'ADD_PURCHASE', payload: purchase('PO-2', 'item-1', 'supplier-1', 50) });

    expect(state.data.purchaseInvoices[0]).toMatchObject({ paid: 50, remaining: 150, paymentStatus: 'partial' });
    expect(state.data.suppliers[0].balance).toBe(150);
    expect(state.data.treasuryAccounts[0].balance).toBe(450);
    expect(state.data.transactions).toHaveLength(1);
    expect(state.data.transactions[0]).toMatchObject({ type: 'expense', amount: 50, category: 'Purchases', referenceNumber: 'PO-2' });

    state = appReducer(state, { type: 'UPDATE_PURCHASE', payload: { ...state.data.purchaseInvoices[0], paid: 200, remaining: 0, paymentStatus: 'paid' } });

    expect(state.data.purchaseInvoices[0]).toMatchObject({ paid: 200, remaining: 0, paymentStatus: 'paid' });
    expect(state.data.suppliers[0].balance).toBe(0);
    expect(state.data.treasuryAccounts[0].balance).toBe(300);
    expect(state.data.transactions).toHaveLength(2);
    expect(state.data.transactions.reduce((sum, transaction) => sum + transaction.amount, 0)).toBe(200);
  });

  it('rejects direct edits and deletions of managed sale and purchase payment transactions', () => {
    let state = context({ ...getDefaultState(), items: [item('item-1', 14, 15)], customers: [customer('customer-1')], suppliers: [supplier('supplier-1')] });
    state = appReducer(state, { type: 'ADD_SALE', payload: sale('INV-3', 'item-1', 'customer-1', 30) });
    state = appReducer(state, { type: 'ADD_PURCHASE', payload: purchase('PO-3', 'item-1', 'supplier-1', 50) });
    const snapshot = state;

    for (const transaction of state.data.transactions) {
      expect(appReducer(state, { type: 'UPDATE_TRANSACTION', payload: { ...transaction, amount: 1 } })).toBe(state);
      expect(appReducer(state, { type: 'DELETE_TRANSACTION', payload: transaction.id })).toBe(state);
    }
    expect(state).toBe(snapshot);
  });

  it('keeps split collections immutable and refunds each original treasury account in order', () => {
    const base = getDefaultState();
    base.items = [item('item-1', 4, 15)];
    base.treasuryAccounts = [
      { id: 'safe', name: 'Safe', nameAr: 'Safe', type: 'safe', balance: 0, isActive: true, createdAt: timestamp },
      { id: 'bank', name: 'Bank', nameAr: 'Bank', type: 'bank', balance: 0, isActive: true, createdAt: timestamp },
    ];
    let state = context(base);
    state = appReducer(state, { type: 'ADD_SALE', payload: {
      ...sale('SPLIT-1', 'item-1', null, 120), paymentMethod: 'cash', paymentStatus: 'paid',
      tenders: [
        { id: 'cash-30', accountId: 'safe', accountName: 'Safe', method: 'cash', amount: 30, createdAt: timestamp, createdBy: 'cashier' },
        { id: 'card-90', accountId: 'bank', accountName: 'Bank', method: 'card', amount: 90, createdAt: timestamp, createdBy: 'cashier' },
      ],
    } });
    expect(state.data.salesInvoices[0].tenders).toHaveLength(2);
    expect(state.data.treasuryAccounts).toMatchObject([{ id: 'safe', balance: 30 }, { id: 'bank', balance: 90 }]);

    state = appReducer(state, { type: 'ADD_RETURN', payload: {
      id: 'RET-SPLIT', returnNumber: 'RET-SPLIT', originalInvoiceId: 'SPLIT-1', originalInvoiceNumber: 'SPLIT-1', customerId: null, customerName: 'Walk-in',
      items: [{ itemId: 'item-1', itemName: 'item-1', quantity: 4, unitPrice: 30, discount: 0, total: 120 }], total: 120, refund: 100,
      notes: '', createdAt: timestamp, createdBy: 'cashier',
    } });
    const refund = state.data.returns[0];
    expect(refund.refundTenders).toMatchObject([
      { accountId: 'safe', amount: 30, reversesTenderId: 'cash-30' },
      { accountId: 'bank', amount: 70, reversesTenderId: 'card-90' },
    ]);
    expect(state.data.treasuryAccounts).toMatchObject([{ id: 'safe', balance: 0 }, { id: 'bank', balance: 20 }]);
    expect(state.data.transactions.filter(transaction => transaction.referenceNumber === 'RET-SPLIT')).toMatchObject([
      { accountId: 'safe', amount: 30, tenderId: refund.refundTenders?.[0].id },
      { accountId: 'bank', amount: 70, tenderId: refund.refundTenders?.[1].id },
    ]);
  });

  it('enforces active branch identity in the reducer while keeping legacy data readable', () => {
    const base = {
      ...getDefaultState(), items: [item('item-1', 4, 15)], activeBranchId: 'branch-a',
      branches: [
        { id: 'branch-a', name: 'A', nameAr: 'أ', isActive: true, createdAt: timestamp },
        { id: 'branch-b', name: 'B', nameAr: 'ب', isActive: true, createdAt: timestamp },
      ],
      branchMemberships: [{ branchId: 'branch-a', userId: 'user-a', isActive: true }],
    };
    const initial = context(base);
    expect(appReducer(initial, { type: 'SET_ACTIVE_BRANCH', payload: { branchId: 'branch-b', actorId: 'user-a' } })).toBe(initial);
    const rejected = appReducer(initial, { type: 'ADD_SALE', payload: { ...sale('BRANCH-B', 'item-1', null), branchId: 'branch-b', createdById: 'user-a' } });
    expect(rejected).toBe(initial);

    const accepted = appReducer(initial, { type: 'ADD_SALE', payload: { ...sale('BRANCH-A', 'item-1', null), branchId: 'branch-a', createdById: 'user-a' } });
    expect(accepted.data.salesInvoices[0]).toMatchObject({ branchId: 'branch-a', createdById: 'user-a' });
  });

  it('posts and reverses a multi-account purchase without mutating its tender evidence', () => {
    const base = {
      ...getDefaultState(), items: [item('item-1')], suppliers: [supplier('supplier-1')],
      treasuryAccounts: [
        { id: 'safe', name: 'Safe', nameAr: 'Safe', type: 'safe' as const, balance: 500, isActive: true, createdAt: timestamp },
        { id: 'bank', name: 'Bank', nameAr: 'Bank', type: 'bank' as const, balance: 500, isActive: true, createdAt: timestamp },
      ],
    };
    let state = context(base);
    state = appReducer(state, { type: 'ADD_PURCHASE', payload: {
      ...purchase('PO-SPLIT', 'item-1', 'supplier-1', 120),
      tenders: [
        { id: 'purchase-cash', accountId: 'safe', accountName: 'Safe', method: 'cash', amount: 50, createdAt: timestamp, createdBy: 'buyer' },
        { id: 'purchase-card', accountId: 'bank', accountName: 'Bank', method: 'card', amount: 70, createdAt: timestamp, createdBy: 'buyer' },
      ],
    } });
    const posted = state.data.purchaseInvoices[0];
    expect(posted.tenders).toHaveLength(2);
    expect(state.data.treasuryAccounts).toMatchObject([{ id: 'safe', balance: 450 }, { id: 'bank', balance: 430 }]);

    state = appReducer(state, { type: 'UPDATE_PURCHASE', payload: { ...posted, lifecycleStatus: 'reversed', reversalReason: 'Supplier cancellation' } });
    expect(state.data.purchaseInvoices[0].tenders).toEqual(posted.tenders);
    expect(state.data.treasuryAccounts).toMatchObject([{ id: 'safe', balance: 500 }, { id: 'bank', balance: 500 }]);
    expect(state.data.transactions.filter(transaction => transaction.category === 'Purchase reversal')).toMatchObject([
      { accountId: 'safe', amount: 50, tenderId: 'purchase-cash' },
      { accountId: 'bank', amount: 70, tenderId: 'purchase-card' },
    ]);
  });

  it('keeps a legacy paid sale collectible and reversible through its reconstructed tender evidence', () => {
    const base = { ...getDefaultState(), items: [item('item-1', 0, 15)] };
    base.treasuryAccounts[0].balance = 30;
    const legacy = { ...sale('LEGACY-PAID', 'item-1', null, 30), paymentMethod: 'cash' as const };
    let state = context({ ...base, salesInvoices: [legacy] });
    state = appReducer(state, { type: 'UPDATE_SALE', payload: {
      ...legacy, paid: 120, remaining: 0, paymentStatus: 'paid',
      tenders: [{ id: 'later-90', accountId: base.treasuryAccounts[0].id, accountName: base.treasuryAccounts[0].name, method: 'cash', amount: 90, createdAt: timestamp, createdBy: 'cashier' }],
    } });
    expect(state.data.salesInvoices[0].tenders).toMatchObject([{ id: 'legacy-LEGACY-PAID', amount: 30 }, { id: 'later-90', amount: 90 }]);
    expect(state.data.treasuryAccounts[0].balance).toBe(120);

    state = appReducer(state, { type: 'UPDATE_SALE', payload: { ...state.data.salesInvoices[0], lifecycleStatus: 'reversed' } });
    expect(state.data.treasuryAccounts[0].balance).toBe(0);
    expect(state.data.transactions.filter(transaction => transaction.category === 'Sales reversal')).toMatchObject([
      { tenderId: 'legacy-LEGACY-PAID', amount: 30 }, { tenderId: 'later-90', amount: 90 },
    ]);
  });

  it('rejects cross-branch document actions even when the payload names an accessible different branch', () => {
    const base = {
      ...getDefaultState(), items: [item('item-1', 8, 15)], suppliers: [supplier('supplier-1')], activeBranchId: 'branch-a',
      branches: [
        { id: 'branch-a', name: 'A', nameAr: 'أ', isActive: true, createdAt: timestamp },
        { id: 'branch-b', name: 'B', nameAr: 'ب', isActive: true, createdAt: timestamp },
      ],
      branchMemberships: [
        { branchId: 'branch-a', userId: 'user-a', isActive: true },
        { branchId: 'branch-b', userId: 'user-b', isActive: true },
      ],
    };
    let state = context(base);
    state = appReducer(state, { type: 'ADD_SALE', payload: { ...sale('A-SALE', 'item-1', null), branchId: 'branch-a', createdById: 'user-a' } });
    state = appReducer(state, { type: 'ADD_PURCHASE', payload: { ...purchase('A-PO', 'item-1', 'supplier-1'), branchId: 'branch-a', createdById: 'user-a' } });
    state = appReducer(state, { type: 'SET_ACTIVE_BRANCH', payload: { branchId: 'branch-b', actorId: 'user-b' } });
    const snapshot = state;

    expect(appReducer(state, { type: 'UPDATE_SALE', payload: { ...state.data.salesInvoices[0], branchId: 'branch-b', createdById: 'user-b', lifecycleStatus: 'reversed' } })).toBe(snapshot);
    expect(appReducer(state, { type: 'UPDATE_PURCHASE', payload: { ...state.data.purchaseInvoices[0], branchId: 'branch-b', createdById: 'user-b', lifecycleStatus: 'reversed' } })).toBe(snapshot);
    expect(appReducer(state, { type: 'ADD_RETURN', payload: {
      id: 'CROSS-RETURN', returnNumber: 'CROSS-RETURN', originalInvoiceId: 'A-SALE', originalInvoiceNumber: 'A-SALE', customerId: null, customerName: 'Walk-in',
      items: [{ itemId: 'item-1', itemName: 'item-1', quantity: 1, unitPrice: 30, discount: 0, total: 30 }], total: 30, refund: 0, notes: '', createdAt: timestamp, createdBy: 'user-b', createdById: 'user-b',
    } })).toBe(snapshot);
  });

  it('posts balanced automatic journals, preserves negative stock when allowed, and restores exact moving average cost on purchase reversal', () => {
    const base = {
      ...getDefaultState(),
      items: [item('item-neg', 1, 10)],
      suppliers: [supplier('supplier-1')],
      sectorProfile: { ...getDefaultState().sectorProfile!, allowNegativeStock: true },
    };
    let state = context(base);

    // Sale exceeds stock by 3 units when allowNegativeStock is true
    state = appReducer(state, {
      type: 'ADD_SALE',
      payload: {
        ...sale('NEG-SALE', 'item-neg', null, 120),
        paymentMethod: 'cash',
      },
    });
    expect(state.data.items[0].stockQuantity).toBe(-3);
    expect(state.data.journalEntries?.some(j => j.sourceType === 'sale' && j.totalDebit === j.totalCredit && j.totalDebit > 0)).toBe(true);

    // Purchase updates averageCost and records snapshot; reversal restores exact prior averageCost
    const prePurchaseItem = item('item-avg', 10, 10);
    let poState = context({ ...getDefaultState(), items: [prePurchaseItem], suppliers: [supplier('supplier-1')] });
    poState = appReducer(poState, { type: 'ADD_PURCHASE', payload: purchase('PO-AVG', 'item-avg', 'supplier-1', 0) });
    expect(poState.data.items[0].stockQuantity).toBe(20);
    expect(poState.data.items[0].averageCost).toBe(15);
    expect(poState.data.purchaseInvoices[0].previousAverageCosts?.['item-avg']).toEqual({ quantity: 10, averageCost: 10 });

    poState = appReducer(poState, { type: 'UPDATE_PURCHASE', payload: { ...poState.data.purchaseInvoices[0], lifecycleStatus: 'reversed', reversalReason: 'Mistake' } });
    expect(poState.data.items[0].stockQuantity).toBe(10);
    expect(poState.data.items[0].averageCost).toBe(10);
    expect(poState.data.journalEntries?.every(j => j.totalDebit === j.totalCredit)).toBe(true);
  });

  it('caps invoice collections by voucher allocations, rejects imbalanced manual journals, and posts maintenance deposits to treasury', () => {
    const base = {
      ...getDefaultState(),
      items: [item('item-1', 10, 10)],
      customers: [customer('c1')],
    };
    let state = context(base);
    state = appReducer(state, { type: 'ADD_SALE', payload: sale('S-VOUCH', 'item-1', 'c1', 0) });
    const inv = state.data.salesInvoices[0];

    // Simulate a voucher allocation covering 100 of 120
    state = {
      ...state,
      data: {
        ...state.data,
        paymentAllocations: [{
          id: 'alloc-1', voucherRef: 'RV-1', partyType: 'customer', partyId: 'c1',
          invoiceId: inv.id, amount: 100, createdAt: timestamp, createdBy: 'Cashier',
        }],
      },
    };
    const overCollected = appReducer(state, {
      type: 'UPDATE_SALE',
      payload: {
        ...inv,
        paid: 50,
        remaining: 70,
        tenders: [{ id: 'tnd-50', accountId: state.data.treasuryAccounts[0].id, accountName: 'Safe', method: 'cash', amount: 50, createdAt: timestamp, createdBy: 'Cashier' }],
      },
    });
    expect(overCollected).toBe(state);

    // Reject imbalanced manual journal
    const badJournalState = appReducer(state, {
      type: 'ADD_JOURNAL_ENTRY',
      payload: {
        id: 'bad-jv', entryNumber: 'JV-999', sourceType: 'manual', sourceId: 'manual-1',
        date: '2026-01-01', description: 'Unbalanced', totalDebit: 100, totalCredit: 50, createdAt: timestamp,
        lines: [
          { accountId: 'acc-1', accountName: 'Safe', debit: 100, credit: 0 },
          { accountId: 'acc-sales-revenue', accountName: 'Sales', debit: 0, credit: 50 },
        ],
      },
    });
    expect(badJournalState).toBe(state);

    // Maintenance deposit updates safe, transactions, and journal
    const afterMaint = appReducer(state, {
      type: 'ADD_MAINTENANCE_RECEIPT',
      payload: {
        id: 'maint-1', receiptNumber: 'MNT-001', customerName: 'Ali', customerPhone: '010',
        deviceName: 'Phone', reportedFault: 'Screen', expectedCost: 300, depositPaid: 100,
        technicianName: 'Tech', technicianCommission: 20, status: 'received',
        receivedDate: '2026-01-02', expectedDeliveryDate: '2026-01-05', createdAt: timestamp, createdBy: 'Admin',
      },
    });
    expect(afterMaint.data.treasuryAccounts[0].balance).toBe(100);
    expect(afterMaint.data.transactions.some(t => t.category === 'Maintenance Deposit' && t.amount === 100)).toBe(true);
    expect(afterMaint.data.journalEntries?.some(j => j.sourceType === 'maintenance' && j.totalDebit === 100)).toBe(true);
  });
});

describe('document and stock command boundaries', () => {
  it('requires both action and module access for a sale', () => {
    const action = { type: 'ADD_SALE' as const, payload: sale('s', 'a', null) };
    expect(mayDispatchDocument(action, (_, permission) => permission === 'view')).toBe(false);
    expect(mayDispatchDocument(action, (_, permission) => permission === 'create')).toBe(false);
    expect(mayDispatchDocument(action, module => module === 'sales')).toBe(true);
  });

  it('rejects all lines when a product disappears before checkout', () => {
    const state = context({ ...getDefaultState(), items: [item('a', 10)] });
    const invoice = sale('s', 'a', null);
    invoice.items.push(...sale('s2', 'missing', null).items);
    expect(appReducer(state, { type: 'ADD_SALE', payload: invoice })).toBe(state);
    expect(state.data.items[0].stockQuantity).toBe(10);
    expect(state.data.transactions).toHaveLength(0);
  });

  it('rejects non-finite and stale stock requests without posting adjustments', () => {
    const state = context({ ...getDefaultState(), items: [item('a', 2)] });
    for (const type of ['STOCK_RECEIPT', 'STOCK_ISSUE', 'STOCK_DAMAGE'] as const) {
      expect(appReducer(state, { type, payload: { itemId: 'a', quantity: Infinity } })).toBe(state);
    }
    expect(appReducer(state, { type: 'STOCK_ISSUE', payload: { itemId: 'a', quantity: 3 } })).toBe(state);
    expect(appReducer(state, { type: 'STOCK_ADJUST', payload: { itemId: 'a', newQuantity: NaN } })).toBe(state);
  });
});
