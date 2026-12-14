import { describe, expect, it } from 'vitest';
import { appReducer } from '@/context/AppContext';
import type { SaleInvoice } from '@/types';
import {
  assertZeroFinancialAndStockEffect,
  captureFinancialSnapshot,
  createPhase00Environment,
  diffFinancialSnapshots,
} from './phase00BaselineHarness';

function makeContext(data: ReturnType<typeof createPhase00Environment>['companies']['companyA']['state']): Parameters<typeof appReducer>[0] {
  return {
    data,
    ui: { currentModule: 'dashboard', sidebarOpen: true, isLoading: false, toast: null },
  };
}

describe('Phase 00 synthetic baseline harness & comparator', () => {
  it('provides two companies, branches, warehouses, virtual devices, roles, accounts, and controllable clock', () => {
    const env = createPhase00Environment('2026-12-13T10:00:00.000Z');
    expect(env.clock.nowDateKey()).toBe('2026-12-13');
    env.clock.advanceMs(60_000);
    expect(env.clock.nowIso()).toBe('2026-12-13T10:01:00.000Z');

    expect(env.companies.companyA.teamId).not.toBe(env.companies.companyB.teamId);
    expect(env.devices.deviceA.teamId).toBe(env.devices.deviceB.teamId);
    expect(env.companies.companyA.state.branches).toHaveLength(2);
    expect(env.companies.companyA.state.warehouses).toHaveLength(2);
    expect(env.companies.companyA.state.treasuryAccounts.map(a => a.type)).toEqual(['safe', 'bank', 'wallet']);
    expect(env.companies.companyA.state.items.map(i => i.unit)).toEqual(['piece', 'kg']);
    expect(env.companies.companyA.state.sectorProfile?.allowNegativeStock).toBe(false);
    expect(env.companies.companyA.allowNegativeState.sectorProfile?.allowNegativeStock).toBe(true);
    expect(env.companies.companyA.closedShiftState.lockedTreasuryAccounts?.['acc-safe']).toBeDefined();
    expect(Object.keys(env.roles)).toEqual(['owner', 'manager', 'accountant', 'cashier', 'reader', 'empty']);
  });

  it('captures exact positive financial, stock, customer, and balanced journal deltas for an accepted sale', () => {
    const env = createPhase00Environment('2026-12-13T10:00:00.000Z');
    const initial = makeContext(env.companies.companyA.state);
    const before = captureFinancialSnapshot(initial.data);

    const invoice: SaleInvoice = {
      id: 'sale-p00-1',
      invoiceNumber: 'INV-P00-1',
      customerId: 'cust-credit-a',
      customerName: 'Credit Customer',
      items: [
        { itemId: 'item-standard-a', itemName: 'Standard Item', quantity: 2, unitPrice: 100, discount: 0, total: 200 },
      ],
      subtotal: 200,
      discount: 0,
      total: 200,
      paid: 150,
      remaining: 50,
      paymentMethod: 'cash',
      paymentStatus: 'partial',
      notes: 'Phase 00 synthetic partial sale',
      extraCharges: [],
      createdAt: env.clock.nowIso(),
      createdBy: env.roles.cashier.name,
      createdById: env.roles.cashier.id,
      branchId: 'branch-main',
    };

    const next = appReducer(initial, { type: 'ADD_SALE', payload: invoice }, env.roles.cashier);
    const after = captureFinancialSnapshot(next.data, {
      persisted: true,
      receiptIssued: true,
      receiptInvoiceId: invoice.id,
    });

    const diff = diffFinancialSnapshots(before, after);
    expect(diff.hasFinancialOrStockChange).toBe(true);
    expect(diff.documentCountDeltas.salesInvoices).toBe(1);
    expect(diff.documentCountDeltas.journalEntries).toBe(1);
    expect(diff.itemDeltas['item-standard-a'].stockQuantityDelta).toBe(-2);
    expect(diff.treasuryDeltas['acc-safe']).toBe(150);
    expect(diff.customerDeltas['cust-credit-a'].balanceDelta).toBe(50);
    expect(after.journals.isBalanced).toBe(true);
    expect(after.journals.unbalancedIds).toEqual([]);
  });

  it('verifies strictly zero financial and stock effect on rejected insufficient-stock or closed-shift sales', () => {
    const env = createPhase00Environment('2026-12-13T10:00:00.000Z');

    // 1) Insufficient stock with allowNegativeStock: false (item-standard-a has 10)
    const openCtx = makeContext(env.companies.companyA.state);
    const beforeOpen = captureFinancialSnapshot(openCtx.data);
    const overStockInvoice: SaleInvoice = {
      id: 'sale-p00-reject-stock',
      invoiceNumber: 'INV-P00-REJ-1',
      customerId: null,
      customerName: 'Walk-in',
      items: [
        { itemId: 'item-standard-a', itemName: 'Standard Item', quantity: 25, unitPrice: 100, discount: 0, total: 2500 },
      ],
      subtotal: 2500,
      discount: 0,
      total: 2500,
      paid: 2500,
      remaining: 0,
      paymentMethod: 'cash',
      paymentStatus: 'paid',
      notes: '',
      extraCharges: [],
      createdAt: env.clock.nowIso(),
      createdBy: env.roles.cashier.name,
      createdById: env.roles.cashier.id,
    };
    const afterRejectStockCtx = appReducer(openCtx, { type: 'ADD_SALE', payload: overStockInvoice }, env.roles.cashier);
    const afterRejectStock = captureFinancialSnapshot(afterRejectStockCtx.data, { persisted: false, receiptIssued: false });
    const stockDiff = assertZeroFinancialAndStockEffect(beforeOpen, afterRejectStock, 'Insufficient-stock sale');
    expect(stockDiff.hasFinancialOrStockChange).toBe(false);

    // 2) Closed safe shift rejection
    const closedCtx = makeContext(env.companies.companyA.closedShiftState);
    const beforeClosed = captureFinancialSnapshot(closedCtx.data);
    const closedShiftInvoice: SaleInvoice = {
      ...overStockInvoice,
      id: 'sale-p00-reject-shift',
      invoiceNumber: 'INV-P00-REJ-2',
      items: [
        { itemId: 'item-standard-a', itemName: 'Standard Item', quantity: 1, unitPrice: 100, discount: 0, total: 100 },
      ],
      subtotal: 100,
      total: 100,
      paid: 100,
    };
    const afterClosedCtx = appReducer(closedCtx, { type: 'ADD_SALE', payload: closedShiftInvoice }, env.roles.cashier);
    const afterClosed = captureFinancialSnapshot(afterClosedCtx.data, { persisted: false, receiptIssued: false });
    const shiftDiff = assertZeroFinancialAndStockEffect(beforeClosed, afterClosed, 'Closed-shift sale');
    expect(shiftDiff.hasFinancialOrStockChange).toBe(false);
  });
});
