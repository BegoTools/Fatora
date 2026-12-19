import { describe, it, expect } from 'vitest';
import { appReducer, applyWeightedAverageReceipt, getInventoryUnitCost, hasCustomerReferences, hasEmployeeReferences, hasItemReferences, hasSupplierReferences, isManagedFinancialTransaction, normalizeExchangeInvoice, normalizeReturnInvoice, purchaseLandedUnitCosts, recalcCustomerBalances, snapshotSaleCosts } from '@/context/AppContext';
import { getDefaultState } from '@/db';
import type { AppState, Customer, CustomerTransaction, Employee, EmployeeAdvance, Item, PayrollRecord, PurchaseInvoice, ReturnInvoice, ExchangeInvoice, CustomerAdjustment, SaleInvoice, Supplier, Transaction } from '@/types';

function makeCustomer(id: string, balance = 0): Customer {
  return {
    id,
    name: id,
    nameAr: id,
    phone: '',
    email: '',
    address: '',
    creditLimit: 0,
    balance,
    isActive: true,
    createdAt: '2024-01-01T00:00:00.000Z',
  };
}

function makeSupplier(id: string, balance = 0): Supplier {
  return {
    id, name: id, nameAr: id, phone: '', email: '', address: '', balance, isActive: true,
    createdAt: '2024-01-01T00:00:00.000Z',
  };
}

function makeItem(id: string, stockQuantity = 0): Item {
  return {
    id, name: id, nameAr: id, barcode: '', barcodes: [], subUnits: [], categoryId: '', unit: 'piece',
    purchasePrice: 10, salePrice: 15, wholesalePrice: 0, stockQuantity, minStockLevel: 0,
    description: '', isActive: true, createdAt: '2024-01-01T00:00:00.000Z',
  };
}

function makeEmployee(id: string): Employee {
  return {
    id, employeeNumber: id, name: id, nameAr: id, phone: '', email: '', address: '', jobTitle: '', department: '',
    hireDate: '2024-01-01', salary: 0, commissionRate: 0, isActive: true, createdAt: '2024-01-01T00:00:00.000Z',
  };
}

describe('recalcCustomerBalances', () => {
  it('zeros balances when no documents exist', () => {
    const data: AppState = {
      ...getDefaultState(),
      customers: [makeCustomer('c1', 999)],
    };
    const result = recalcCustomerBalances(data);
    expect(result.customers[0].balance).toBe(0);
  });

  it('adds unpaid sale remainder to customer balance', () => {
    const sale: SaleInvoice = {
      id: 'sale-1',
      invoiceNumber: '1',
      customerId: 'c1',
      customerName: 'c1',
      items: [],
      subtotal: 100,
      discount: 0,
      total: 100,
      paid: 30,
      remaining: 70,
      paymentMethod: 'cash',
      paymentStatus: 'partial',
      notes: '',
      extraCharges: [],
      createdAt: '2024-01-01T00:00:00.000Z',
      createdBy: 'test',
    };
    const data: AppState = {
      ...getDefaultState(),
      customers: [makeCustomer('c1')],
      salesInvoices: [sale],
    };
    const result = recalcCustomerBalances(data);
    expect(result.customers[0].balance).toBe(70);
  });

  it('reduces balance by returned refund minus return total', () => {
    const sale: SaleInvoice = {
      id: 'sale-1', invoiceNumber: '1', customerId: 'c1', customerName: 'c1',
      items: [], subtotal: 100, discount: 0, total: 100, paid: 100, remaining: 0,
      paymentMethod: 'cash', paymentStatus: 'paid', notes: '', extraCharges: [],
      createdAt: '2024-01-01T00:00:00.000Z', createdBy: 'test',
    };
    const ret: ReturnInvoice = {
      id: 'ret-1', returnNumber: 'R1', originalInvoiceId: 'sale-1', originalInvoiceNumber: '1',
      customerId: 'c1', customerName: 'c1', items: [], total: 40, refund: 40,
      notes: '', createdAt: '2024-01-02T00:00:00.000Z', createdBy: 'test',
    };
    const data: AppState = {
      ...getDefaultState(),
      customers: [makeCustomer('c1')],
      salesInvoices: [sale],
      returns: [ret],
    };
    const result = recalcCustomerBalances(data);
    // balance = (100-100) + (40-40) = 0
    expect(result.customers[0].balance).toBe(0);
  });

  it('applies exchange price difference', () => {
    const ex: ExchangeInvoice = {
      id: 'ex-1', exchangeNumber: 'E1', originalInvoiceId: null, originalInvoiceNumber: '',
      customerId: 'c1', customerName: 'c1', returnedItems: [], newItems: [],
      returnedTotal: 50, newTotal: 80, priceDifference: 30, paid: 10,
      notes: '', createdAt: '2024-01-03T00:00:00.000Z', createdBy: 'test',
    };
    const data: AppState = {
      ...getDefaultState(),
      customers: [makeCustomer('c1')],
      exchanges: [ex],
    };
    const result = recalcCustomerBalances(data);
    // balance = (priceDifference) - paid = 30 - 10 = 20
    expect(result.customers[0].balance).toBe(20);
  });

  it('applies manual customer adjustments', () => {
    const adj: CustomerAdjustment = {
      id: 'adj-1', customerId: 'c1', amount: 15.5, reason: 'fix',
      createdAt: '2024-01-04T00:00:00.000Z', createdBy: 'test',
    };
    const data: AppState = {
      ...getDefaultState(),
      customers: [makeCustomer('c1')],
      customerAdjustments: [adj],
    };
    const result = recalcCustomerBalances(data);
    expect(result.customers[0].balance).toBe(15.5);
  });

  it('rounds balances to two decimals', () => {
    const sale: SaleInvoice = {
      id: 'sale-1', invoiceNumber: '1', customerId: 'c1', customerName: 'c1',
      items: [], subtotal: 100, discount: 0, total: 100.005, paid: 0, remaining: 100.005,
      paymentMethod: 'cash', paymentStatus: 'unpaid', notes: '', extraCharges: [],
      createdAt: '2024-01-01T00:00:00.000Z', createdBy: 'test',
    };
    const data: AppState = {
      ...getDefaultState(),
      customers: [makeCustomer('c1')],
      salesInvoices: [sale],
    };
    const result = recalcCustomerBalances(data);
    // Math.round(100.005 * 100)/100 = 100.01 (JS Math.round rounds 10000.5 -> 10001)
    expect(result.customers[0].balance).toBe(100.01);
  });
});

describe('moving weighted-average inventory cost', () => {
  it('uses landed purchase cost for the next sale while preserving the old sale snapshot', () => {
    const startingItem = makeItem('item-1', 10);
    startingItem.purchasePrice = 10;
    const afterReceipt = applyWeightedAverageReceipt([startingItem], 'item-1', 10, 20);

    expect(afterReceipt[0].stockQuantity).toBe(20);
    expect(afterReceipt[0].averageCost).toBe(15);
    expect(getInventoryUnitCost(afterReceipt[0])).toBe(15);

    const oldSale = snapshotSaleCosts(
      { ...getDefaultState(), items: [startingItem] },
      {
        id: 'sale-old', invoiceNumber: 'S-1', customerId: null, customerName: '',
        items: [{ itemId: 'item-1', itemName: 'forged', quantity: 2, unitPrice: 30, discount: 0, total: 60 }],
        subtotal: 60, discount: 0, total: 60, paid: 60, remaining: 0,
        paymentMethod: 'cash', paymentStatus: 'paid', notes: '', extraCharges: [], createdAt: '2024-01-01T00:00:00.000Z', createdBy: 'test',
      },
    );
    const newSale = snapshotSaleCosts(
      { ...getDefaultState(), items: afterReceipt },
      { ...oldSale, id: 'sale-new', invoiceNumber: 'S-2' },
    );

    expect(oldSale.items[0].unitCost).toBe(10);
    expect(newSale.items[0].unitCost).toBe(15);
  });

  it('includes freight and invoice charges in the weighted receipt cost', () => {
    const costs = purchaseLandedUnitCosts({
      id: 'p-1', invoiceNumber: 'P-1', supplierId: 'sup', supplierName: 'Supplier',
      items: [{ itemId: 'item-1', itemName: 'Item', quantity: 10, unitPrice: 10, discount: 0, total: 100 }],
      subtotal: 100, discount: 0, shippingCost: 20, total: 125, paid: 0, remaining: 125,
      paymentStatus: 'unpaid', notes: '', extraCharges: [{ id: 'handling', description: 'Handling', amount: 5 }],
      createdAt: '2024-01-01T00:00:00.000Z', createdBy: 'test',
    });
    expect(costs.get('item-1')).toBe(12.5);
  });
});

describe('normalizeReturnInvoice', () => {
  it('caps a direct return payload to the sold quantity remaining after returns and exchanges', () => {
    const sale: SaleInvoice = {
      id: 'sale-1', invoiceNumber: '1', customerId: 'c1', customerName: 'c1',
      items: [{ itemId: 'item-1', itemName: 'Item', quantity: 10, unitPrice: 10, discount: 10, total: 90 }],
      subtotal: 100, discount: 10, total: 90, paid: 90, remaining: 0,
      paymentMethod: 'cash', paymentStatus: 'paid', notes: '', extraCharges: [],
      createdAt: '2024-01-01T00:00:00.000Z', createdBy: 'test',
    };
    const existingReturn: ReturnInvoice = {
      id: 'ret-1', returnNumber: 'R1', originalInvoiceId: 'sale-1', originalInvoiceNumber: '1',
      customerId: 'c1', customerName: 'c1',
      items: [{ itemId: 'item-1', itemName: 'Item', quantity: 3, unitPrice: 10, discount: 3, total: 27 }], total: 27, refund: 27,
      notes: '', createdAt: '2024-01-02T00:00:00.000Z', createdBy: 'test',
    };
    const exchange: ExchangeInvoice = {
      id: 'ex-1', exchangeNumber: 'E1', originalInvoiceId: 'sale-1', originalInvoiceNumber: '1', customerId: 'c1', customerName: 'c1',
      returnedItems: [{ itemId: 'item-1', itemName: 'Item', quantity: 2, unitPrice: 10, discount: 2, total: 18 }], newItems: [],
      returnedTotal: 18, newTotal: 0, priceDifference: -18, paid: 0, notes: '', createdAt: '2024-01-03T00:00:00.000Z', createdBy: 'test',
    };
    const requested: ReturnInvoice = {
      id: 'ret-2', returnNumber: 'R2', originalInvoiceId: 'sale-1', originalInvoiceNumber: '1', customerId: 'c1', customerName: 'c1',
      items: [{ itemId: 'item-1', itemName: 'Forged Name', quantity: 8, unitPrice: 1, discount: 0, total: 8 }], total: 8, refund: 999,
      notes: '', createdAt: '2024-01-04T00:00:00.000Z', createdBy: 'test',
    };
    const data: AppState = { ...getDefaultState(), customers: [makeCustomer('c1')], salesInvoices: [sale], returns: [existingReturn], exchanges: [exchange] };

    const result = normalizeReturnInvoice(data, requested);
    expect(result.items).toMatchObject([{ itemId: 'item-1', itemName: 'Item', quantity: 5, unitPrice: 10, discount: 5, total: 45 }]);
    expect(result.total).toBe(45);
    expect(result.refund).toBe(45);
  });
});

describe('normalizeExchangeInvoice', () => {
  it('caps returned and replacement quantities and keeps cash within the resulting difference', () => {
    const sale: SaleInvoice = {
      id: 'sale-1', invoiceNumber: '1', customerId: 'c1', customerName: 'c1',
      items: [{ itemId: 'item-1', itemName: 'Sold item', quantity: 10, unitPrice: 10, discount: 10, total: 90 }],
      subtotal: 100, discount: 10, total: 90, paid: 90, remaining: 0,
      paymentMethod: 'cash', paymentStatus: 'paid', notes: '', extraCharges: [],
      createdAt: '2024-01-01T00:00:00.000Z', createdBy: 'test',
    };
    const priorReturn: ReturnInvoice = {
      id: 'ret-1', returnNumber: 'R1', originalInvoiceId: 'sale-1', originalInvoiceNumber: '1', customerId: 'c1', customerName: 'c1',
      items: [{ itemId: 'item-1', itemName: 'Sold item', quantity: 5, unitPrice: 10, discount: 5, total: 45 }], total: 45, refund: 45,
      notes: '', createdAt: '2024-01-02T00:00:00.000Z', createdBy: 'test',
    };
    const input: ExchangeInvoice = {
      id: 'ex-1', exchangeNumber: 'E1', originalInvoiceId: 'sale-1', originalInvoiceNumber: '1', customerId: 'c1', customerName: 'c1',
      returnedItems: [{ itemId: 'item-1', itemName: 'Forged', quantity: 9, unitPrice: 1, discount: 0, total: 9 }],
      newItems: [{ itemId: 'item-2', itemName: 'Replacement', quantity: 4, unitPrice: 50, discount: 0, total: 200 }],
      returnedTotal: 9, newTotal: 200, priceDifference: 191, paid: 999, notes: '', createdAt: '2024-01-03T00:00:00.000Z', createdBy: 'test',
    };
    const data: AppState = {
      ...getDefaultState(), customers: [makeCustomer('c1')], salesInvoices: [sale], returns: [priorReturn],
      items: [{ id: 'item-2', name: 'Replacement', nameAr: 'Replacement', barcode: '', barcodes: [], subUnits: [], categoryId: '', unit: '', purchasePrice: 20, salePrice: 50, wholesalePrice: 0, stockQuantity: 2, minStockLevel: 0, description: '', isActive: true, createdAt: '2024-01-01T00:00:00.000Z' }],
    };

    const result = normalizeExchangeInvoice(data, input);
    expect(result.returnedItems).toMatchObject([{ itemId: 'item-1', itemName: 'Sold item', quantity: 5, total: 45 }]);
    expect(result.newItems).toMatchObject([{ itemId: 'item-2', quantity: 2, total: 100 }]);
    expect(result).toMatchObject({ returnedTotal: 45, newTotal: 100, priceDifference: 55, paid: 55 });
  });
});

describe('sale payment ledger synchronization', () => {
  it('keeps posted tender rows immutable and rejects a downward payment rewrite', () => {
    const invoice: SaleInvoice = {
      id: 'sale-1', invoiceNumber: 'INV-1', customerId: null, customerName: 'Walk-in', items: [],
      subtotal: 100, discount: 0, total: 100, paid: 100, remaining: 0, paymentMethod: 'cash',
      paymentStatus: 'paid', notes: '', extraCharges: [], createdAt: '2026-01-01T00:00:00.000Z', createdBy: 'test',
    };
    const initial = {
      data: getDefaultState(),
      ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
    } as Parameters<typeof appReducer>[0];

    const added = appReducer(initial, { type: 'ADD_SALE', payload: invoice });
    expect(added.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(100);
    expect(added.data.transactions).toMatchObject([{ amount: 100, description: 'Sale INV-1', referenceNumber: 'INV-1' }]);

    const edited = appReducer(added, { type: 'UPDATE_SALE', payload: { ...invoice, paid: 40, remaining: 60, paymentStatus: 'partial' } });
    expect(edited).toBe(added);
    expect(edited.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(100);
    expect(edited.data.transactions).toMatchObject([{ amount: 100, description: 'Sale INV-1', referenceNumber: 'INV-1' }]);
    expect(edited.data.transactions).toHaveLength(1);

    const deleted = appReducer(edited, { type: 'DELETE_SALE', payload: invoice.id });
    expect(deleted).toBe(edited);
  });

  it('records a credit-sale down payment and caps it at the current invoice without adding previous balance', () => {
    const invoice: SaleInvoice = {
      id: 'sale-credit-1', invoiceNumber: 'INV-credit-1', customerId: 'c-credit', customerName: 'c-credit', items: [],
      subtotal: 100, discount: 0, total: 100, paid: 40, remaining: 60, previousBalance: 80,
      paymentMethod: 'credit', paymentStatus: 'partial', notes: '', extraCharges: [],
      createdAt: '2026-01-01T00:00:00.000Z', createdBy: 'test',
    };
    const baseData = getDefaultState();
    const initial = {
      data: { ...baseData, customers: [makeCustomer('c-credit')] },
      ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
    } as Parameters<typeof appReducer>[0];
    const added = appReducer(initial, { type: 'ADD_SALE', payload: invoice });
    expect(added.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(40);
    expect(added.data.transactions).toMatchObject([{ type: 'income', amount: 40, referenceNumber: 'INV-credit-1' }]);

    const overpaid = appReducer(added, {
      type: 'UPDATE_SALE',
      payload: { ...added.data.salesInvoices[0], paid: 250, remaining: -150, paymentStatus: 'paid' },
    });
    expect(overpaid.data.salesInvoices[0]).toMatchObject({ total: 100, paid: 100, remaining: 0, paymentStatus: 'paid' });
    expect(overpaid.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(100);
    expect(overpaid.data.transactions.reduce((sum, transaction) => sum + transaction.amount, 0)).toBe(100);
    expect(overpaid.data.transactions).toHaveLength(2);
  });

  it('rejects phantom sale items and derives quantity, totals, and customer identity from trusted cards', () => {
    const initial = {
      data: { ...getDefaultState(), customers: [makeCustomer('customer-sale')], items: [makeItem('item-sale', 2)] },
      ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
    } as Parameters<typeof appReducer>[0];
    const invoice: SaleInvoice = {
      id: 'sale-normalized', invoiceNumber: 'INV-normalized', customerId: 'customer-sale', customerName: 'forged customer',
      items: [{ itemId: 'item-sale', itemName: 'forged item', quantity: 8, unitPrice: 20, discount: 999, total: -839 }],
      subtotal: 999, discount: 999, total: 999, paid: 0, remaining: 999, paymentMethod: 'credit', paymentStatus: 'credit',
      notes: '', extraCharges: [{ id: 'good', description: 'Delivery', amount: 5 }, { id: 'bad', description: 'bad', amount: -5 }],
      createdAt: '2026-01-01T00:00:00.000Z', createdBy: 'test',
    };
    // Reject the full order rather than silently selling two of eight.
    expect(appReducer(initial, { type: 'ADD_SALE', payload: invoice })).toBe(initial);
    const valid = { ...invoice, items: [{ ...invoice.items[0], quantity: 2 }] };
    const added = appReducer(initial, { type: 'ADD_SALE', payload: valid });
    expect(added.data.salesInvoices[0]).toMatchObject({ customerName: 'customer-sale', subtotal: 40, discount: 40, total: 5 });
    expect(added.data.salesInvoices[0].items).toMatchObject([{ itemId: 'item-sale', itemName: 'item-sale', quantity: 2, unitPrice: 20, discount: 40, total: 0 }]);
    expect(added.data.items[0].stockQuantity).toBe(0);
    expect(appReducer(initial, { type: 'ADD_SALE', payload: { ...invoice, id: 'phantom', items: [{ ...invoice.items[0], itemId: 'missing-item' }] } })).toBe(initial);
  });
});

describe('purchase payment ledger synchronization', () => {
  it('keeps stock, supplier balance, safe balance, and one automatic payment row in sync', () => {
    const invoice: PurchaseInvoice = {
      id: 'purchase-1', invoiceNumber: 'PO-1', supplierId: 'supplier-1', supplierName: 'supplier-1',
      items: [{ itemId: 'item-1', itemName: 'item-1', quantity: 5, unitPrice: 20, discount: 0, total: 100 }],
      subtotal: 100, discount: 0, shippingCost: 0, total: 100, paid: 0, remaining: 100,
      paymentStatus: 'unpaid', notes: '', extraCharges: [], createdAt: '2026-01-01T00:00:00.000Z', createdBy: 'test',
    };
    const baseData = getDefaultState();
    const initial = {
      data: {
        ...baseData,
        suppliers: [makeSupplier('supplier-1')],
        items: [makeItem('item-1', 2)],
        treasuryAccounts: baseData.treasuryAccounts.map(a => a.type === 'safe' ? { ...a, balance: 500 } : a),
      },
      ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
    } as Parameters<typeof appReducer>[0];

    const added = appReducer(initial, { type: 'ADD_PURCHASE', payload: invoice });
    expect(added.data.items[0].stockQuantity).toBe(7);
    expect(added.data.suppliers[0].balance).toBe(100);
    expect(added.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(500);

    const paid = appReducer(added, {
      type: 'UPDATE_PURCHASE',
      payload: { ...added.data.purchaseInvoices[0], paid: 40, remaining: 60, paymentStatus: 'partial' },
    });
    expect(paid.data.items[0].stockQuantity).toBe(7);
    expect(paid.data.suppliers[0].balance).toBe(60);
    expect(paid.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(460);
    expect(paid.data.transactions).toMatchObject([{
      amount: 40, type: 'expense', description: 'Payment to supplier-1 — PO PO-1', referenceNumber: 'PO-1',
    }]);
    expect(paid.data.transactions).toHaveLength(1);

    const repaid = appReducer(paid, {
      type: 'UPDATE_PURCHASE',
      payload: { ...paid.data.purchaseInvoices[0], paid: 100, remaining: 0, paymentStatus: 'paid' },
    });
    expect(repaid.data.suppliers[0].balance).toBe(0);
    expect(repaid.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(400);
    expect(repaid.data.transactions.reduce((sum, transaction) => sum + transaction.amount, 0)).toBe(100);
    expect(repaid.data.transactions).toHaveLength(2);

    const overpaid = appReducer(initial, {
      type: 'ADD_PURCHASE',
      payload: { ...invoice, id: 'purchase-overpaid', invoiceNumber: 'PO-overpaid', paid: 250, remaining: -150, paymentStatus: 'paid' },
    });
    expect(overpaid.data.purchaseInvoices[0]).toMatchObject({ total: 100, paid: 100, remaining: 0, paymentStatus: 'paid' });
    expect(overpaid.data.suppliers[0].balance).toBe(0);
    expect(overpaid.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(400);
  });

  it('derives purchase lines and totals from trusted supplier and item cards', () => {
    const initial = {
      data: { ...getDefaultState(), suppliers: [makeSupplier('supplier-normalized')], items: [makeItem('item-purchase', 0)], treasuryAccounts: [{ id: 'safe-normalized', name: 'Safe', nameAr: 'خزنة', type: 'safe', balance: 500, isActive: true, createdAt: '2026-01-01T00:00:00.000Z' }] },
      ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
    } as Parameters<typeof appReducer>[0];
    const invoice: PurchaseInvoice = {
      id: 'purchase-normalized', invoiceNumber: 'PO-normalized', supplierId: 'supplier-normalized', supplierName: 'forged supplier',
      items: [{ itemId: 'item-purchase', itemName: 'forged item', quantity: 3, unitPrice: 10, discount: 99, total: -69 }],
      subtotal: 999, discount: 999, shippingCost: -4, total: 999, paid: 999, remaining: 0, paymentStatus: 'paid',
      notes: '', extraCharges: [{ id: 'extra', description: 'Freight', amount: 2 }, { id: 'negative', description: 'bad', amount: -2 }],
      createdAt: '2026-01-01T00:00:00.000Z', createdBy: 'test',
    };
    const added = appReducer(initial, { type: 'ADD_PURCHASE', payload: invoice });
    expect(added.data.purchaseInvoices[0]).toMatchObject({ supplierName: 'supplier-normalized', subtotal: 30, discount: 30, shippingCost: 0, total: 2, paid: 2, remaining: 0 });
    expect(added.data.purchaseInvoices[0].items).toMatchObject([{ itemId: 'item-purchase', itemName: 'item-purchase', quantity: 3, discount: 30, total: 0 }]);
    expect(added.data.items[0].stockQuantity).toBe(3);
    expect(appReducer(initial, { type: 'ADD_PURCHASE', payload: { ...invoice, id: 'missing-supplier', supplierId: 'missing' } })).toBe(initial);
  });
});

describe('managed treasury transaction safeguards', () => {
  it('does not allow a sale payment row to be edited or deleted outside its source invoice', () => {
    const invoice: SaleInvoice = {
      id: 'sale-managed', invoiceNumber: 'INV-managed', customerId: null, customerName: 'Walk-in', items: [],
      subtotal: 50, discount: 0, total: 50, paid: 50, remaining: 0, paymentMethod: 'cash',
      paymentStatus: 'paid', notes: '', extraCharges: [], createdAt: '2026-01-01T00:00:00.000Z', createdBy: 'test',
    };
    const initial = {
      data: getDefaultState(),
      ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
    } as Parameters<typeof appReducer>[0];
    const added = appReducer(initial, { type: 'ADD_SALE', payload: invoice });
    const payment = added.data.transactions[0];
    expect(isManagedFinancialTransaction(added.data, payment)).toBe(true);
    expect(appReducer(added, { type: 'UPDATE_TRANSACTION', payload: { ...payment, amount: 1 } })).toBe(added);
    expect(appReducer(added, { type: 'DELETE_TRANSACTION', payload: payment.id })).toBe(added);
  });
});

describe('party history deletion safeguards', () => {
  it('keeps a customer and supplier that are still referenced by financial documents', () => {
    const sale: SaleInvoice = {
      id: 'sale-reference', invoiceNumber: 'INV-reference', customerId: 'customer-reference', customerName: 'customer-reference',
      items: [], subtotal: 10, discount: 0, total: 10, paid: 0, remaining: 10, paymentMethod: 'credit',
      paymentStatus: 'credit', notes: '', extraCharges: [], createdAt: '2026-01-01T00:00:00.000Z', createdBy: 'test',
    };
    const purchase: PurchaseInvoice = {
      id: 'purchase-reference', invoiceNumber: 'PO-reference', supplierId: 'supplier-reference', supplierName: 'supplier-reference',
      items: [], subtotal: 10, discount: 0, shippingCost: 0, total: 10, paid: 0, remaining: 10,
      paymentStatus: 'unpaid', notes: '', extraCharges: [], createdAt: '2026-01-01T00:00:00.000Z', createdBy: 'test',
    };
    const data = {
      ...getDefaultState(), customers: [makeCustomer('customer-reference')], suppliers: [makeSupplier('supplier-reference')],
      salesInvoices: [sale], purchaseInvoices: [purchase],
    };
    const initial = {
      data,
      ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
    } as Parameters<typeof appReducer>[0];

    expect(hasCustomerReferences(data, 'customer-reference')).toBe(true);
    expect(hasSupplierReferences(data, 'supplier-reference')).toBe(true);
    expect(appReducer(initial, { type: 'DELETE_CUSTOMER', payload: 'customer-reference' })).toBe(initial);
    expect(appReducer(initial, { type: 'DELETE_SUPPLIER', payload: 'supplier-reference' })).toBe(initial);
  });
});

describe('inventory history deletion safeguard', () => {
  it('keeps an item that is referenced by a financial document', () => {
    const sale: SaleInvoice = {
      id: 'sale-item-reference', invoiceNumber: 'INV-item-reference', customerId: null, customerName: 'Walk-in',
      items: [{ itemId: 'item-reference', itemName: 'Item', quantity: 1, unitPrice: 15, discount: 0, total: 15 }],
      subtotal: 15, discount: 0, total: 15, paid: 15, remaining: 0, paymentMethod: 'cash',
      paymentStatus: 'paid', notes: '', extraCharges: [], createdAt: '2026-01-01T00:00:00.000Z', createdBy: 'test',
    };
    const data = { ...getDefaultState(), items: [makeItem('item-reference', 3)], salesInvoices: [sale] };
    const initial = {
      data,
      ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
    } as Parameters<typeof appReducer>[0];

    expect(hasItemReferences(data, 'item-reference')).toBe(true);
    expect(appReducer(initial, { type: 'DELETE_ITEM', payload: 'item-reference' })).toBe(initial);
  });
});

describe('employee history deletion safeguard', () => {
  it('keeps an employee who has payroll, attendance, or advances', () => {
    const employee = makeEmployee('employee-reference');
    const payroll: PayrollRecord = {
      id: 'payroll-reference', employeeId: employee.id, employeeName: employee.name, month: 'January', year: 2026,
      baseSalary: 100, commission: 0, bonus: 0, deductions: 0, socialInsurance: 0, netSalary: 100,
      status: 'paid', createdAt: '2026-01-01T00:00:00.000Z',
    };
    const data = { ...getDefaultState(), employees: [employee], payrollRecords: [payroll] };
    const initial = {
      data,
      ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
    } as Parameters<typeof appReducer>[0];

    expect(hasEmployeeReferences(data, employee.id)).toBe(true);
    expect(appReducer(initial, { type: 'DELETE_EMPLOYEE', payload: employee.id })).toBe(initial);
  });
});

describe('employee advance ledger synchronization', () => {
  it('synchronizes disbursement, repayment, edit, and delete with the safe balance', () => {
    const advance: EmployeeAdvance = {
      id: 'advance-1', employeeId: 'employee-1', employeeName: 'Employee', date: '2026-01-01',
      amount: 100, reason: 'test', repaidAmount: 0, status: 'pending', notes: '', createdAt: '2026-01-01T00:00:00.000Z',
    };
    const baseAdv = getDefaultState();
    const initial = {
      data: {
        ...baseAdv,
        treasuryAccounts: baseAdv.treasuryAccounts.map(a => a.type === 'safe' ? { ...a, balance: 500 } : a),
      },
      ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
    } as Parameters<typeof appReducer>[0];

    const added = appReducer(initial, { type: 'ADD_EMPLOYEE_ADVANCE', payload: advance });
    expect(added.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(400);
    expect(added.data.transactions).toMatchObject([{ type: 'expense', amount: 100, description: 'Advance to Employee' }]);

    const partiallyRepaid = appReducer(added, {
      type: 'UPDATE_EMPLOYEE_ADVANCE', payload: { ...advance, repaidAmount: 40, status: 'partial' },
    });
    expect(partiallyRepaid.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(440);
    expect(partiallyRepaid.data.transactions).toMatchObject([
      { type: 'expense', amount: 100, description: 'Advance to Employee' },
      { type: 'income', amount: 40, description: 'Advance Repayment from Employee' },
    ]);
    expect(partiallyRepaid.data.transactions).toHaveLength(2);

    const clamped = appReducer(partiallyRepaid, {
      type: 'UPDATE_EMPLOYEE_ADVANCE', payload: { ...advance, amount: 80, repaidAmount: 100, status: 'partial' },
    });
    expect(clamped.data.employeeAdvances[0]).toMatchObject({ amount: 80, repaidAmount: 80, status: 'repaid' });
    expect(clamped.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(500);
    expect(clamped.data.transactions).toMatchObject([{ type: 'expense', amount: 80 }, { type: 'income', amount: 80 }]);

    const deleted = appReducer(clamped, { type: 'DELETE_EMPLOYEE_ADVANCE', payload: advance.id });
    expect(deleted.data.employeeAdvances).toHaveLength(0);
    expect(deleted.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(500);
    expect(deleted.data.transactions).toHaveLength(0);
  });
});

describe('payroll ledger synchronization', () => {
  it('makes the payroll status the single source for its safe deduction and payment row', () => {
    const payroll: PayrollRecord = {
      id: 'payroll-1', employeeId: 'employee-1', employeeName: 'Employee', month: 'January', year: 2026,
      baseSalary: 100, commission: 0, bonus: 0, deductions: 0, socialInsurance: 0, netSalary: 100,
      status: 'draft', createdAt: '2026-01-01T00:00:00.000Z',
    };
    const basePay = getDefaultState();
    const initial = {
      data: {
        ...basePay,
        treasuryAccounts: basePay.treasuryAccounts.map(a => a.type === 'safe' ? { ...a, balance: 500 } : a),
      },
      ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
    } as Parameters<typeof appReducer>[0];
    const added = appReducer(initial, { type: 'ADD_PAYROLL', payload: payroll });
    const paid = appReducer(added, { type: 'UPDATE_PAYROLL', payload: { ...payroll, status: 'paid' } });
    expect(paid.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(400);
    expect(paid.data.transactions).toMatchObject([{ type: 'expense', amount: 100, description: 'Payroll for Employee (January 2026)' }]);
    const paidRef = paid.data.transactions[0].referenceNumber;
    expect(paidRef).toMatch(/^PAY-\d{5}$/);

    const corrected = appReducer(paid, { type: 'UPDATE_PAYROLL', payload: { ...payroll, netSalary: 80, status: 'paid' } });
    expect(corrected.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(420);
    expect(corrected.data.transactions).toMatchObject([{ type: 'expense', amount: 80, referenceNumber: paidRef }]);
    expect(corrected.data.transactions).toHaveLength(1);

    const reversedStatus = appReducer(corrected, { type: 'UPDATE_PAYROLL', payload: { ...payroll, netSalary: 80, status: 'approved' } });
    expect(reversedStatus.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(500);
    expect(reversedStatus.data.transactions).toHaveLength(0);
  });
});

describe('treasury transaction validation', () => {
  it('rejects non-positive or orphaned transactions and derives the account name from the account card', () => {
    const baseTx = getDefaultState();
    const initial = {
      data: {
        ...baseTx,
        treasuryAccounts: baseTx.treasuryAccounts.map(a => a.type === 'safe' ? { ...a, balance: 500 } : a),
      },
      ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
    } as Parameters<typeof appReducer>[0];
    const invalidAmount: Transaction = {
      id: 'invalid-amount', accountId: 'acc-1', accountName: 'forged', type: 'expense', amount: -20,
      description: 'invalid', referenceNumber: 'invalid', category: 'test', date: '2026-01-01', createdAt: '2026-01-01T00:00:00.000Z', createdBy: 'test',
    };
    const orphaned: Transaction = { ...invalidAmount, id: 'orphaned', accountId: 'missing-account', amount: 20 };
    expect(appReducer(initial, { type: 'ADD_TRANSACTION', payload: invalidAmount })).toBe(initial);
    expect(appReducer(initial, { type: 'ADD_TRANSACTION', payload: orphaned })).toBe(initial);

    const valid: Transaction = { ...invalidAmount, id: 'valid', amount: 20 };
    const added = appReducer(initial, { type: 'ADD_TRANSACTION', payload: valid });
    expect(added.data.treasuryAccounts.find(account => account.id === 'acc-1')?.balance).toBe(480);
    expect(added.data.transactions).toMatchObject([{ accountName: 'Main Safe', amount: 20 }]);
    expect(appReducer(added, { type: 'UPDATE_TRANSACTION', payload: { ...valid, amount: 0 } })).toBe(added);
  });

  it('does not allow an account-card edit to overwrite the ledger-derived balance', () => {
    const initial = {
      data: getDefaultState(),
      ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
    } as Parameters<typeof appReducer>[0];
    const account = initial.data.treasuryAccounts[0];
    const result = appReducer(initial, {
      type: 'UPDATE_TREASURY_ACCOUNT',
      payload: { ...account, name: 'Renamed safe', balance: 999_999 },
    });
    expect(result.data.treasuryAccounts[0]).toMatchObject({ name: 'Renamed safe', balance: account.balance });
  });

  it('records a valid opening balance as a traceable transaction and rejects malformed accounts', () => {
    const initial = {
      data: getDefaultState(),
      ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
    } as Parameters<typeof appReducer>[0];
    const account = {
      id: 'opening-bank', name: 'Opening Bank', nameAr: 'بنك افتتاحي', type: 'bank' as const, balance: 250,
      isActive: true, createdAt: '2026-01-01T00:00:00.000Z',
    };
    const added = appReducer(initial, { type: 'ADD_TREASURY_ACCOUNT', payload: account });
    expect(added.data.treasuryAccounts.find(existing => existing.id === account.id)?.balance).toBe(250);
    expect(added.data.transactions).toMatchObject([{ accountId: account.id, type: 'opening_balance', amount: 250, category: 'Opening Balance' }]);
    expect(appReducer(initial, { type: 'ADD_TREASURY_ACCOUNT', payload: { ...account, id: 'bad-account', name: '', balance: -1 } })).toBe(initial);
  });
});

describe('customer transaction ledger', () => {
  it('includes debit and credit customer transactions in the customer balance and rejects unknown customers', () => {
    const initial = {
      data: { ...getDefaultState(), customers: [makeCustomer('customer-1')] },
      ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
    } as Parameters<typeof appReducer>[0];
    const debit: CustomerTransaction = {
      id: 'customer-transaction-1', customerId: 'customer-1', type: 'adjustment', amount: 25, direction: 'debit',
      reason: 'test', createdAt: '2026-01-01T00:00:00.000Z', createdBy: 'test',
    };
    const afterDebit = appReducer(initial, { type: 'ADD_CUSTOMER_TRANSACTION', payload: debit });
    expect(afterDebit.data.customers[0].balance).toBe(25);

    const afterCredit = appReducer(afterDebit, {
      type: 'ADD_CUSTOMER_TRANSACTION', payload: { ...debit, id: 'customer-transaction-2', amount: 5, direction: 'credit' },
    });
    expect(afterCredit.data.customers[0].balance).toBe(20);
    expect(appReducer(initial, {
      type: 'ADD_CUSTOMER_TRANSACTION', payload: { ...debit, customerId: 'missing-customer' },
    })).toBe(initial);
  });
});

describe('financial document lifecycle', () => {
  it('posts only after approval, freezes posted sales, and reverses every financial effect with audit evidence', () => {
    const invoice: SaleInvoice = {
      id: 'lifecycle-sale', invoiceNumber: 'INV-life', customerId: 'lifecycle-customer', customerName: 'lifecycle-customer',
      items: [{ itemId: 'lifecycle-item', itemName: 'lifecycle-item', quantity: 2, unitPrice: 20, discount: 0, total: 40 }],
      subtotal: 40, discount: 0, total: 40, paid: 10, remaining: 30, paymentMethod: 'cash', paymentStatus: 'partial', notes: '', extraCharges: [],
      createdAt: '2026-01-01T00:00:00.000Z', createdBy: 'tester', lifecycleStatus: 'draft',
    };
    const initial = { data: { ...getDefaultState(), customers: [makeCustomer('lifecycle-customer')], items: [makeItem('lifecycle-item', 5)] }, ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null } } as Parameters<typeof appReducer>[0];
    const draft = appReducer(initial, { type: 'ADD_SALE', payload: invoice });
    expect(draft.data.items[0].stockQuantity).toBe(5);
    const approved = appReducer(draft, { type: 'UPDATE_SALE', payload: { ...invoice, lifecycleStatus: 'approved' } });
    const posted = appReducer(approved, { type: 'UPDATE_SALE', payload: { ...invoice, lifecycleStatus: 'posted' } });
    expect(posted.data.items[0].stockQuantity).toBe(3);
    expect(posted.data.customers[0].balance).toBe(30);
    expect(appReducer(posted, { type: 'UPDATE_SALE', payload: { ...posted.data.salesInvoices[0], total: 1 } })).toBe(posted);
    const reversed = appReducer(posted, { type: 'UPDATE_SALE', payload: { ...posted.data.salesInvoices[0], lifecycleStatus: 'reversed', reversalReason: 'customer cancellation' } });
    expect(reversed.data.items[0].stockQuantity).toBe(5);
    expect(reversed.data.customers[0].balance).toBe(0);
    expect(reversed.data.treasuryAccounts.find(account => account.type === 'safe')?.balance).toBe(0);
    expect(reversed.data.auditLogs[0]).toMatchObject({ action: 'REVERSE', entityId: invoice.id });
  });

  it('never refunds more cash than an original sale collected', () => {
    const sale: SaleInvoice = { id: 'cash-cap', invoiceNumber: 'INV-cash-cap', customerId: null, customerName: 'Walk-in', items: [{ itemId: 'cash-item', itemName: 'cash-item', quantity: 1, unitPrice: 100, discount: 0, total: 100 }], subtotal: 100, discount: 0, total: 100, paid: 0, remaining: 100, paymentMethod: 'credit', paymentStatus: 'credit', notes: '', extraCharges: [], createdAt: '2026-01-01T00:00:00.000Z', createdBy: 'tester' };
    const data = { ...getDefaultState(), items: [makeItem('cash-item', 0)], salesInvoices: [sale] };
    const returnResult = normalizeReturnInvoice(data, { id: 'return-cap', returnNumber: 'RET-cap', originalInvoiceId: sale.id, originalInvoiceNumber: sale.invoiceNumber, customerId: null, customerName: 'Walk-in', items: sale.items, total: 100, refund: 100, notes: '', createdAt: sale.createdAt, createdBy: 'tester' });
    expect(returnResult.refund).toBe(0);
    const exchangeResult = normalizeExchangeInvoice(data, { id: 'exchange-cap', exchangeNumber: 'EX-cap', originalInvoiceId: sale.id, originalInvoiceNumber: sale.invoiceNumber, customerId: null, customerName: 'Walk-in', returnedItems: sale.items, newItems: [], returnedTotal: 0, newTotal: 0, priceDifference: 0, paid: -100, notes: '', createdAt: sale.createdAt, createdBy: 'tester' });
    expect(exchangeResult.paid).toBe(0);
  });
});
