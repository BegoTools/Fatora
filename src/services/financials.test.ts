import { describe, expect, it } from 'vitest';
import { getDefaultState } from '@/db';
import { generateIncomeStatement, generateTrialBalance } from '@/services/financials';

describe('income statement COGS', () => {
  it('recognizes only posted sales while treating legacy documents without a status as posted', () => {
    const state = getDefaultState();
    const invoice = (id: string, lifecycleStatus?: 'draft' | 'approved' | 'posted' | 'reversed') => ({
      id, invoiceNumber: id, customerId: null, customerName: 'Walk-in', items: [], subtotal: 100, discount: 0,
      total: 100, paid: 0, remaining: 100, paymentMethod: 'credit' as const, paymentStatus: 'credit' as const,
      notes: '', extraCharges: [], createdAt: '2026-03-01T00:00:00.000Z', createdBy: 'test', lifecycleStatus,
    });
    state.salesInvoices.push(invoice('legacy'), invoice('draft', 'draft'), invoice('approved', 'approved'), invoice('posted', 'posted'), invoice('reversed', 'reversed'));

    expect(generateIncomeStatement(state, '2026-03-01', '2026-03-31T23:59:59.999Z').totalSalesRevenue).toBe(200);
  });

  it('uses the cost frozen on the sale line rather than a later item price', () => {
    const state = getDefaultState();
    state.items.push({
      id: 'item-1', name: 'Item', nameAr: 'صنف', barcode: '', barcodes: [], subUnits: [],
      categoryId: '', unit: 'piece', purchasePrice: 99, salePrice: 100, wholesalePrice: 0,
      stockQuantity: 5, minStockLevel: 0, description: '', isActive: true, createdAt: '2026-01-01T00:00:00.000Z',
    });
    state.salesInvoices.push({
      id: 'sale-1', invoiceNumber: 'INV-1', customerId: null, customerName: 'Walk-in',
      items: [{ itemId: 'item-1', itemName: 'Item', quantity: 2, unitPrice: 100, unitCost: 30, discount: 0, total: 200 }],
      subtotal: 200, discount: 0, total: 200, paid: 200, remaining: 0, paymentMethod: 'cash',
      paymentStatus: 'paid', notes: '', extraCharges: [], createdAt: '2026-01-02T00:00:00.000Z', createdBy: 'test',
    });

    const report = generateIncomeStatement(state, '2026-01-01', '2026-12-31T23:59:59.999Z');

    expect(report.costOfGoodsSold).toBe(60);
    expect(report.grossProfit).toBe(140);
  });

  it('nets returns and exchanges using their frozen line costs', () => {
    const state = getDefaultState();
    state.items.push(
      {
        id: 'returned-item', name: 'Returned', nameAr: 'مرتجع', barcode: '', barcodes: [], subUnits: [],
        categoryId: '', unit: 'piece', purchasePrice: 999, averageCost: 999, salePrice: 100, wholesalePrice: 0,
        stockQuantity: 5, minStockLevel: 0, description: '', isActive: true, createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'replacement-item', name: 'Replacement', nameAr: 'بديل', barcode: '', barcodes: [], subUnits: [],
        categoryId: '', unit: 'piece', purchasePrice: 999, averageCost: 999, salePrice: 130, wholesalePrice: 0,
        stockQuantity: 5, minStockLevel: 0, description: '', isActive: true, createdAt: '2026-01-01T00:00:00.000Z',
      },
    );
    state.salesInvoices.push({
      id: 'sale-net', invoiceNumber: 'INV-NET', customerId: null, customerName: 'Walk-in',
      items: [{ itemId: 'returned-item', itemName: 'Returned', quantity: 1, unitPrice: 100, unitCost: 60, discount: 0, total: 100 }],
      subtotal: 100, discount: 0, total: 100, paid: 100, remaining: 0, paymentMethod: 'cash', paymentStatus: 'paid',
      notes: '', extraCharges: [], createdAt: '2026-02-01T00:00:00.000Z', createdBy: 'test',
    });
    state.returns.push({
      id: 'return-net', returnNumber: 'RET-NET', originalInvoiceId: 'sale-net', originalInvoiceNumber: 'INV-NET',
      customerId: null, customerName: 'Walk-in',
      items: [{ itemId: 'returned-item', itemName: 'Returned', quantity: 1, unitPrice: 100, unitCost: 60, discount: 0, total: 100 }],
      total: 100, refund: 100, notes: '', createdAt: '2026-02-02T00:00:00.000Z', createdBy: 'test',
    });
    state.exchanges.push({
      id: 'exchange-net', exchangeNumber: 'EXC-NET', originalInvoiceId: 'sale-net', originalInvoiceNumber: 'INV-NET',
      customerId: null, customerName: 'Walk-in',
      returnedItems: [{ itemId: 'returned-item', itemName: 'Returned', quantity: 1, unitPrice: 100, unitCost: 60, discount: 0, total: 100 }],
      newItems: [{ itemId: 'replacement-item', itemName: 'Replacement', quantity: 1, unitPrice: 130, unitCost: 80, discount: 0, total: 130 }],
      returnedTotal: 100, newTotal: 130, priceDifference: 30, paid: 30, notes: '', createdAt: '2026-02-03T00:00:00.000Z', createdBy: 'test',
    });

    const report = generateIncomeStatement(state, '2026-02-01', '2026-02-28T23:59:59.999Z');

    // 100 sale - 100 return - 100 exchanged item + 130 replacement item.
    expect(report.totalSalesRevenue).toBe(30);
    // 60 sale - 60 return - 60 exchanged item + 80 replacement item.
    expect(report.costOfGoodsSold).toBe(20);
    expect(report.grossProfit).toBe(10);
  });
});

describe('inventory valuation', () => {
  it('uses the moving average, rather than the editable vendor price, in financial reports', () => {
    const state = getDefaultState();
    state.items.push({
      id: 'item-average', name: 'Item', nameAr: 'صنف', barcode: '', barcodes: [], subUnits: [],
      categoryId: '', unit: 'piece', purchasePrice: 99, averageCost: 15, salePrice: 100, wholesalePrice: 0,
      stockQuantity: 4, minStockLevel: 0, description: '', isActive: true, createdAt: '2026-01-01T00:00:00.000Z',
    });

    const inventory = generateTrialBalance(state).find(row => row.accountName === 'Inventory Value');
    expect(inventory?.debit).toBe(60);
  });
});

describe('operating income/expense isolation, depreciation proration, and journal trial balance', () => {
  it('excludes non-operating cash outflows and includes otherOperatingIncome while prorating active assets', () => {
    const state = getDefaultState();
    state.transactions.push(
      {
        id: 't-rent', accountId: 'acc-1', accountName: 'Safe', type: 'expense', amount: 500,
        category: 'Rent', description: 'Store Rent', referenceNumber: 'EXP-1', date: '2026-04-05',
        createdAt: '2026-04-05T10:00:00.000Z', createdBy: 'Admin',
      },
      {
        id: 't-pur', accountId: 'acc-1', accountName: 'Safe', type: 'expense', amount: 2000,
        category: 'Purchases', description: 'Supplier PO', referenceNumber: 'PO-1', date: '2026-04-06',
        createdAt: '2026-04-06T10:00:00.000Z', createdBy: 'Admin',
      },
      {
        id: 't-adv', accountId: 'acc-1', accountName: 'Safe', type: 'expense', amount: 300,
        category: 'Advances', description: 'Advance to Staff', referenceNumber: 'ADV-1', date: '2026-04-07',
        createdAt: '2026-04-07T10:00:00.000Z', createdBy: 'Admin',
      },
      {
        id: 't-sup', accountId: 'acc-1', accountName: 'Safe', type: 'expense', amount: 400,
        category: 'Supplier Payment', description: 'PV-1', referenceNumber: 'PV-1', date: '2026-04-08',
        createdAt: '2026-04-08T10:00:00.000Z', createdBy: 'Admin',
      },
      {
        id: 't-inc', accountId: 'acc-1', accountName: 'Safe', type: 'income', amount: 150,
        category: 'Other Income', description: 'Recycle Rebate', referenceNumber: 'INC-1', date: '2026-04-09',
        createdAt: '2026-04-09T10:00:00.000Z', createdBy: 'Admin',
      },
    );
    state.fixedAssets.push(
      {
        id: 'asset-active', name: 'POS Hardware', nameAr: 'جهاز كاشير', category: 'Equipment',
        purchaseDate: '2026-01-01', purchasePrice: 3650, salvageValue: 0, usefulLife: 1,
        depreciationMethod: 'straight_line', annualDepreciation: 3650, accumulatedDepreciation: 0, netBookValue: 3650, isActive: true,
      },
      {
        id: 'asset-future', name: 'Future Van', nameAr: 'سيارة مستقبلية', category: 'Vehicles',
        purchaseDate: '2027-01-01', purchasePrice: 10000, salvageValue: 0, usefulLife: 5,
        depreciationMethod: 'straight_line', annualDepreciation: 2000, accumulatedDepreciation: 0, netBookValue: 10000, isActive: true,
      },
    );

    const report = generateIncomeStatement(state, '2026-04-01', '2026-04-30T23:59:59.999Z');
    expect(report.totalOperatingExpenses).toBe(500);
    expect(report.otherOperatingIncome).toBe(150);
    expect(report.assetDepreciationExpense).toBeGreaterThan(290);
    expect(report.assetDepreciationExpense).toBeLessThan(310);
  });

  it('builds balanced trial balance from double-entry journalEntries when present', () => {
    const state = getDefaultState();
    state.journalEntries = [
      {
        id: 'jv-1', entryNumber: 'JV-00001', sourceType: 'sale', sourceId: 's1', date: '2026-04-01',
        description: 'Sale 1', totalDebit: 250, totalCredit: 250, createdAt: '2026-04-01T00:00:00.000Z',
        lines: [
          { accountId: 'acc-1', accountName: 'Main Safe', debit: 250, credit: 0 },
          { accountId: 'acc-sales-revenue', accountName: 'Sales Revenue', debit: 0, credit: 250 },
        ],
      },
    ];
    const tb = generateTrialBalance(state);
    const totalDebit = tb.reduce((sum, r) => sum + r.debit, 0);
    const totalCredit = tb.reduce((sum, r) => sum + r.credit, 0);
    expect(totalDebit).toBe(250);
    expect(totalCredit).toBe(250);
  });
});
