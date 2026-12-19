import { describe, expect, it } from 'vitest';
import { getDefaultState } from '@/db';
import { appReducer, type AppContextState } from '@/context/appReducer';
import { mayDispatchDocument } from '@/context/appCommands';
import {
  MAIN_WAREHOUSE_ID,
  approveStockCount,
  approveStockTransfer,
  assertInventoryConservation,
  createStockCount,
  createStockTransfer,
  dispatchStockTransfer,
  getAuthorizedWarehouses,
  getItemInTransitQuantity,
  getItemWarehouseQuantity,
  isItemSellableInWarehouse,
  postStockCount,
  receiveStockTransfer,
  resolveLegacyReversalWarehouse,
} from '@/services/warehouse';
import { planSyncReview, registerConflictReplayHandler } from '@/services/saleReplay';
import { executeAction } from '@/services/ai/actions';
import { createPhase00Environment, assertZeroFinancialAndStockEffect, captureFinancialSnapshot } from '@/test-utils/phase00BaselineHarness';
import { defaultRoles } from '@/services/roles';
import { getInvoiceEffectiveRemaining, getInvoiceVoucherAllocated } from '@/services/treasuryControls';
import { nextSupplierPaymentVoucherRef } from '@/pages/Purchases';
import type { AppState, ExchangeInvoice, PurchaseInvoice, ReturnInvoice, SaleInvoice, User } from '@/types';
import { summarizeModuleAccess, type PermissionAction, type PermissionModule } from '@/types/permissions';

const TS = '2026-12-13T10:00:00.000Z';

function makeCtx(data: AppState) {
  return {
    data,
    ui: { currentModule: 'sales' as const, sidebarOpen: true, isLoading: false, toast: null },
  };
}

function makeSale(overrides: Partial<SaleInvoice>): SaleInvoice {
  return {
    id: 'sale-1',
    invoiceNumber: 'INV-00001',
    customerId: null,
    customerName: 'Walk-in',
    items: [{ itemId: 'item-standard-a', itemName: 'Standard Item', quantity: 3, unitPrice: 100, discount: 0, total: 300 }],
    subtotal: 300,
    discount: 0,
    total: 300,
    paid: 300,
    remaining: 0,
    paymentMethod: 'cash',
    paymentStatus: 'paid',
    lifecycleStatus: 'posted',
    notes: '',
    extraCharges: [],
    createdAt: TS,
    createdBy: 'Owner',
    createdById: 'user-owner',
    branchId: 'branch-main',
    warehouseId: MAIN_WAREHOUSE_ID,
    ...overrides,
  };
}

describe('Phase 03 pre-fix reproduction & acceptance suite (W01-W03, R01)', () => {
  it('W01: rejects selling 3 from main when main=1 and branch=4, and accepts 3 from branch leaving 1, 1, total 2', () => {
    const env = createPhase00Environment(TS);
    const base = structuredClone(env.companies.companyA.state);
    base.items[0].stockQuantity = 5;
    base.items[0].stockByWarehouse = [
      { warehouseId: MAIN_WAREHOUSE_ID, quantity: 1 },
      { warehouseId: 'wh-branch', quantity: 4 },
    ];
    const ctx = makeCtx(base);
    const before = captureFinancialSnapshot(ctx.data);

    // Selling 3 from main must be rejected cleanly with zero stock/financial impact
    const rejected = appReducer(ctx, { type: 'ADD_SALE', payload: makeSale({ id: 'sale-main-fail', invoiceNumber: 'INV-M1', warehouseId: MAIN_WAREHOUSE_ID }) }, env.roles.owner);
    expect(rejected).toBe(ctx);
    assertZeroFinancialAndStockEffect(before, captureFinancialSnapshot(rejected.data), 'W01 main shortfall');

    // Selling 3 from branch must succeed and deduct from branch only
    const accepted = appReducer(ctx, { type: 'ADD_SALE', payload: makeSale({ id: 'sale-branch-ok', invoiceNumber: 'INV-B1', warehouseId: 'wh-branch' }) }, env.roles.owner);
    expect(accepted).not.toBe(ctx);
    const item = accepted.data.items[0];
    expect(item.stockQuantity).toBe(2);
    expect(item.stockByWarehouse?.find(w => w.warehouseId === MAIN_WAREHOUSE_ID)?.quantity).toBe(1);
    expect(item.stockByWarehouse?.find(w => w.warehouseId === 'wh-branch')?.quantity).toBe(1);
  });

  it('W02 / T12: halts posting a stale stock count after subsequent sale so no phantom surplus or journal is posted', () => {
    const env = createPhase00Environment(TS);
    const base = structuredClone(env.companies.companyA.state);
    base.items[0].stockQuantity = 10;
    base.items[0].stockByWarehouse = [{ warehouseId: MAIN_WAREHOUSE_ID, quantity: 10 }];

    const created = createStockCount(base, {
      warehouseId: MAIN_WAREHOUSE_ID,
      lines: [{ itemId: 'item-standard-a', expectedQuantity: 10, countedQuantity: 10 }],
      date: '2026-12-13',
      createdBy: 'Owner',
    });
    const approved = approveStockCount(created.updatedState, created.countRecord.id, 'Owner');

    // Sell 1 unit from wh-main before posting the approved count
    const afterSale = appReducer(
      makeCtx(approved.updatedState),
      {
        type: 'ADD_SALE',
        payload: makeSale({
          id: 'sale-between-count',
          invoiceNumber: 'INV-CNT-1',
          items: [{ itemId: 'item-standard-a', itemName: 'Standard Item', quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
          subtotal: 100,
          total: 100,
          paid: 100,
        }),
      },
      env.roles.owner,
    ).data;

    expect(afterSale.items[0].stockQuantity).toBe(9);
    const journalsBefore = (afterSale.journalEntries ?? []).length;

    // Posting the stale count must throw and must not bump stock back to 10 or create a surplus journal
    expect(() => postStockCount(afterSale, created.countRecord.id, 'Owner')).toThrow();
    expect(afterSale.items[0].stockQuantity).toBe(9);
    expect((afterSale.journalEntries ?? []).length).toBe(journalsBefore);
  });

  it('W01 / Sync Merge: replays offline sales across two warehouses without rejecting non-main warehouse', () => {
    const env = createPhase00Environment(TS);
    const base = structuredClone(env.companies.companyA.state);
    base.items[0].stockQuantity = 9;
    base.items[0].stockByWarehouse = [
      { warehouseId: MAIN_WAREHOUSE_ID, quantity: 5 },
      { warehouseId: 'wh-branch', quantity: 4 },
    ];

    registerConflictReplayHandler((cloudState, sales, returns, exchanges) => {
      let cur: AppContextState = makeCtx(structuredClone(cloudState));
      for (const s of sales) {
        const next = appReducer(cur, { type: 'ADD_SALE', payload: s });
        if (next === cur) throw new Error('Replay rejected sale');
        cur = next;
      }
      for (const r of returns) {
        const next = appReducer(cur, { type: 'ADD_RETURN', payload: r });
        if (next === cur) throw new Error('Replay rejected return');
        cur = next;
      }
      for (const e of exchanges) {
        const next = appReducer(cur, { type: 'ADD_EXCHANGE', payload: e });
        if (next === cur) throw new Error('Replay rejected exchange');
        cur = next;
      }
      return cur.data;
    });

    // Cloud accepted a sale of 3 from wh-main (main: 5->2, branch: 4)
    const cloud = appReducer(
      makeCtx(structuredClone(base)),
      { type: 'ADD_SALE', payload: makeSale({ id: 'cloud-main', invoiceNumber: 'INV-00001', warehouseId: MAIN_WAREHOUSE_ID }) },
      env.roles.owner,
    ).data;
    // Local offline device sold 3 from wh-branch (main: 5, branch: 4->1)
    const local = appReducer(
      makeCtx(structuredClone(base)),
      { type: 'ADD_SALE', payload: makeSale({ id: 'local-branch', invoiceNumber: 'INV-00001', warehouseId: 'wh-branch', createdAt: '2026-12-13T10:01:00.000Z' }) },
      env.roles.owner,
    ).data;

    const plan = planSyncReview(local, cloud, base, 2, 1);
    expect(plan.summary.issue).toBeUndefined();
    expect(plan.merged).not.toBeNull();
    expect(plan.merged!.items[0].stockQuantity).toBe(3);
    expect(plan.merged!.items[0].stockByWarehouse?.find(w => w.warehouseId === MAIN_WAREHOUSE_ID)?.quantity).toBe(2);
    expect(plan.merged!.items[0].stockByWarehouse?.find(w => w.warehouseId === 'wh-branch')?.quantity).toBe(1);
  });

  it('R01: blocks unguarded actions (SET_STATE, COMMIT_STATE, UPDATE_COMPANY, ADD_BRANCH, ADD_EMPLOYEE) and restricted branch clearing', () => {
    const env = createPhase00Environment(TS);
    const cashierCan = (mod: string, act: string) => {
      const p = env.roles.cashier.permissions?.[mod];
      if (!p) return false;
      if (act === 'view') return p.can_view;
      if (act === 'create') return p.can_create;
      if (act === 'edit') return p.can_edit;
      return p.can_delete;
    };

    expect(mayDispatchDocument({ type: 'SET_STATE', payload: getDefaultState() }, cashierCan)).toBe(false);
    expect(mayDispatchDocument({ type: 'COMMIT_STATE', payload: getDefaultState() }, cashierCan)).toBe(false);
    expect(mayDispatchDocument({ type: 'UPDATE_COMPANY', payload: getDefaultState().company }, cashierCan)).toBe(false);
    expect(mayDispatchDocument({ type: 'ADD_BRANCH', payload: { id: 'b2', name: 'B2', nameAr: 'ب2', isActive: true, createdAt: TS } }, cashierCan)).toBe(false);
    expect(mayDispatchDocument({ type: 'ADD_EMPLOYEE', payload: { id: 'e1', employeeNumber: 'E1', name: 'X', nameAr: 'X', phone: '', email: '', address: '', jobTitle: '', department: '', hireDate: '2026-12-13', salary: 0, commissionRate: 0, isActive: true, createdAt: TS } }, cashierCan)).toBe(false);
    expect(mayDispatchDocument({ type: 'RESET_DEMO' }, cashierCan)).toBe(false);

    // Restricted user with branchMemberships cannot clear activeBranchId to null
    const base = structuredClone(env.companies.companyA.state);
    base.branchMemberships = [{ branchId: 'branch-main', userId: env.roles.cashier.id, isActive: true }];
    base.activeBranchId = 'branch-main';
    const ctx = makeCtx(base);
    const cleared = appReducer(ctx, { type: 'SET_ACTIVE_BRANCH', payload: { branchId: null, actorId: env.roles.cashier.id } }, env.roles.cashier);
    expect(cleared.data.activeBranchId).toBe('branch-main');

    // AI NAVIGATE must respect can(module, 'view')
    const navRes = executeAction(
      { type: 'NAVIGATE', data: { module: 'settings' }, message: '', messageAr: '' },
      () => undefined,
      base,
      cashierCan as never,
    );
    expect(navRes.success).toBe(false);
  });

  it('W01: enforces warehouseMemberships (revoked / 0-warehouse user blocked with no fallback to wh-main)', () => {
    const env = createPhase00Environment(TS);
    const base = structuredClone(env.companies.companyA.state);
    base.items[0].stockQuantity = 10;
    base.items[0].stockByWarehouse = [
      { warehouseId: MAIN_WAREHOUSE_ID, quantity: 5 },
      { warehouseId: 'wh-branch', quantity: 5 },
    ];
    // Assign cashier strictly to wh-branch; assign manager to nothing (revoked)
    base.warehouseMemberships = [
      { warehouseId: 'wh-branch', userId: env.roles.cashier.id, isActive: true },
      { warehouseId: MAIN_WAREHOUSE_ID, userId: env.roles.manager.id, isActive: false },
    ];

    expect(getAuthorizedWarehouses(base, env.roles.cashier, 'branch-main').map(w => w.id)).toEqual(['wh-branch']);
    expect(getAuthorizedWarehouses(base, env.roles.manager, 'branch-main')).toEqual([]);
    expect(getAuthorizedWarehouses(base, env.roles.owner, 'branch-main').length).toBeGreaterThanOrEqual(2);

    const ctx = makeCtx(base);
    // Cashier cannot sell from wh-main
    const blockedMain = appReducer(ctx, { type: 'ADD_SALE', payload: makeSale({ id: 'sale-unauth-wh', invoiceNumber: 'INV-U1', warehouseId: MAIN_WAREHOUSE_ID, createdById: env.roles.cashier.id }) }, env.roles.cashier);
    expect(blockedMain).toBe(ctx);

    // Revoked manager (0 authorized warehouses) cannot sell from any warehouse or omit warehouseId
    const blockedZero = appReducer(ctx, { type: 'ADD_SALE', payload: makeSale({ id: 'sale-zero-wh', invoiceNumber: 'INV-U2', warehouseId: undefined, createdById: env.roles.manager.id }) }, env.roles.manager);
    expect(blockedZero).toBe(ctx);

    // Cashier CAN sell from wh-branch
    const okBranch = appReducer(ctx, { type: 'ADD_SALE', payload: makeSale({ id: 'sale-ok-branch', invoiceNumber: 'INV-U3', warehouseId: 'wh-branch', createdById: env.roles.cashier.id }) }, env.roles.cashier);
    expect(okBranch).not.toBe(ctx);
    expect(getItemWarehouseQuantity(okBranch.data.items[0], 'wh-branch')).toBe(2);
    expect(getItemWarehouseQuantity(okBranch.data.items[0], MAIN_WAREHOUSE_ID)).toBe(5);
    assertInventoryConservation(okBranch.data);
  });

  it('W01: routes returns, cross-warehouse exchanges, purchases, manual stock ops, and legacy reversals to exact warehouses', () => {
    const env = createPhase00Environment(TS);
    const base = structuredClone(env.companies.companyA.state);
    base.items[0].stockQuantity = 10;
    base.items[0].stockByWarehouse = [
      { warehouseId: MAIN_WAREHOUSE_ID, quantity: 6 },
      { warehouseId: 'wh-branch', quantity: 4 },
    ];
    base.items[1].stockQuantity = 5;
    base.items[1].stockByWarehouse = [
      { warehouseId: MAIN_WAREHOUSE_ID, quantity: 5 },
      { warehouseId: 'wh-branch', quantity: 0 },
    ];
    let ctx: AppContextState = makeCtx(base);

    // Sale 2 of item[0] from wh-branch -> main:6, branch:2, total:8
    const salePayload = makeSale({
      id: 'sale-br-1',
      invoiceNumber: 'INV-BR-1',
      warehouseId: 'wh-branch',
      items: [{ itemId: base.items[0].id, itemName: base.items[0].name, quantity: 2, unitPrice: 100, discount: 0, total: 200 }],
      subtotal: 200,
      total: 200,
      paid: 200,
    });
    ctx = appReducer(ctx, { type: 'ADD_SALE', payload: salePayload }, env.roles.owner);
    expect(getItemWarehouseQuantity(ctx.data.items[0], 'wh-branch')).toBe(2);

    // Return 1 back to wh-branch -> main:6, branch:3, total:9
    const retPayload: ReturnInvoice = {
      id: 'ret-br-1',
      returnNumber: 'RET-001',
      originalInvoiceId: salePayload.id,
      originalInvoiceNumber: salePayload.invoiceNumber,
      customerId: null,
      customerName: 'Walk-in',
      items: [{ itemId: base.items[0].id, itemName: base.items[0].name, quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
      total: 100,
      refund: 100,
      warehouseId: 'wh-branch',
      notes: '',
      createdAt: TS,
      createdBy: 'Owner',
    };
    ctx = appReducer(ctx, { type: 'ADD_RETURN', payload: retPayload }, env.roles.owner);
    expect(getItemWarehouseQuantity(ctx.data.items[0], 'wh-branch')).toBe(3);
    expect(getItemWarehouseQuantity(ctx.data.items[0], MAIN_WAREHOUSE_ID)).toBe(6);

    // Cross-warehouse exchange: return 1 of item[0] to wh-branch, replace with 1 of item[1] from wh-branch (stock 0 -> rejected!)
    const exFail: ExchangeInvoice = {
      id: 'ex-fail',
      exchangeNumber: 'EXC-001',
      originalInvoiceId: salePayload.id,
      originalInvoiceNumber: salePayload.invoiceNumber,
      customerId: null,
      customerName: 'Walk-in',
      returnedItems: [{ itemId: base.items[0].id, itemName: base.items[0].name, quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
      newItems: [{ itemId: base.items[1].id, itemName: base.items[1].name, quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
      returnedTotal: 100,
      newTotal: 100,
      priceDifference: 0,
      paid: 0,
      warehouseId: 'wh-branch',
      returnWarehouseId: 'wh-branch',
      replacementWarehouseId: 'wh-branch',
      notes: '',
      createdAt: TS,
      createdBy: 'Owner',
    };
    const exRejected = appReducer(ctx, { type: 'ADD_EXCHANGE', payload: exFail }, env.roles.owner);
    expect(exRejected).toBe(ctx);

    // Cross-warehouse exchange from wh-main (where item[1] has 5) succeeds
    const exOk: ExchangeInvoice = { ...exFail, id: 'ex-ok', warehouseId: MAIN_WAREHOUSE_ID, replacementWarehouseId: MAIN_WAREHOUSE_ID };
    ctx = appReducer(ctx, { type: 'ADD_EXCHANGE', payload: exOk }, env.roles.owner);
    expect(getItemWarehouseQuantity(ctx.data.items[0], 'wh-branch')).toBe(4);
    expect(getItemWarehouseQuantity(ctx.data.items[1], MAIN_WAREHOUSE_ID)).toBe(4);
    assertInventoryConservation(ctx.data);

    // Purchase into wh-branch (draft -> approve -> post)
    const po: PurchaseInvoice = {
      id: 'po-br-1',
      invoiceNumber: 'PO-001',
      supplierId: ctx.data.suppliers[0].id,
      supplierName: ctx.data.suppliers[0].name,
      items: [{ itemId: base.items[1].id, itemName: base.items[1].name, quantity: 3, unitPrice: 50, discount: 0, total: 150 }],
      subtotal: 150,
      discount: 0,
      shippingCost: 0,
      total: 150,
      paid: 0,
      remaining: 150,
      paymentStatus: 'unpaid',
      lifecycleStatus: 'posted',
      branchId: 'branch-main',
      warehouseId: 'wh-branch',
      notes: '',
      extraCharges: [],
      createdAt: TS,
      createdBy: 'Owner',
      createdById: env.roles.owner.id,
    };
    ctx = appReducer(ctx, { type: 'ADD_PURCHASE', payload: po }, env.roles.owner);
    expect(getItemWarehouseQuantity(ctx.data.items[1], 'wh-branch')).toBe(3);
    expect(getItemWarehouseQuantity(ctx.data.items[1], MAIN_WAREHOUSE_ID)).toBe(4);

    // Manual STOCK_ISSUE from wh-branch (qty 2) leaves branch=1, main=4
    ctx = appReducer(ctx, { type: 'STOCK_ISSUE', payload: { itemId: base.items[1].id, quantity: 2, warehouseId: 'wh-branch' } }, env.roles.owner);
    expect(getItemWarehouseQuantity(ctx.data.items[1], 'wh-branch')).toBe(1);
    expect(getItemWarehouseQuantity(ctx.data.items[1], MAIN_WAREHOUSE_ID)).toBe(4);
    assertInventoryConservation(ctx.data);

    // Legacy reversal without original warehouseId in multi-warehouse store requires explicit warehouseId
    expect(resolveLegacyReversalWarehouse(ctx.data, undefined, undefined, env.roles.owner, 'branch-main')).toBeNull();
    expect(resolveLegacyReversalWarehouse(ctx.data, undefined, 'wh-branch', env.roles.owner, 'branch-main')).toBe('wh-branch');
  });

  it('W03 / T10: unifies per-warehouse sellability with allowNegativeStock and preserves round6 fractional weight precision', () => {
    const env = createPhase00Environment(TS);
    const base = structuredClone(env.companies.companyA.state);
    base.items[0].unit = 'kg';
    base.items[0].stockQuantity = 2.5;
    base.items[0].stockByWarehouse = [
      { warehouseId: MAIN_WAREHOUSE_ID, quantity: 2.5 },
      { warehouseId: 'wh-branch', quantity: 0 },
    ];
    base.sectorProfile = { ...base.sectorProfile!, allowNegativeStock: false, showWeightScaleBarcode: true };

    // When allowNegativeStock is false: sellable in main (2.5), NOT sellable in branch (0)
    expect(isItemSellableInWarehouse(base, base.items[0], MAIN_WAREHOUSE_ID)).toBe(true);
    expect(isItemSellableInWarehouse(base, base.items[0], 'wh-branch')).toBe(false);

    // Sell 1.255 kg from main -> remaining must stay exact 1.245 (round6), money rounded to 2 decimals
    const ctx = makeCtx(base);
    const afterWeight = appReducer(ctx, {
      type: 'ADD_SALE',
      payload: makeSale({
        id: 'sale-wt-1',
        invoiceNumber: 'INV-WT-1',
        warehouseId: MAIN_WAREHOUSE_ID,
        items: [{ itemId: base.items[0].id, itemName: base.items[0].name, quantity: 1.255, unitPrice: 100, discount: 0, total: 125.5 }],
        subtotal: 125.5,
        total: 125.5,
        paid: 125.5,
      }),
    }, env.roles.owner);
    expect(afterWeight).not.toBe(ctx);
    expect(afterWeight.data.items[0].stockQuantity).toBe(1.245);
    expect(getItemWarehouseQuantity(afterWeight.data.items[0], MAIN_WAREHOUSE_ID)).toBe(1.245);
    assertInventoryConservation(afterWeight.data);

    // When allowNegativeStock is true: 0-stock warehouse becomes sellable and goes cleanly negative
    const allowNegState = structuredClone(base);
    allowNegState.sectorProfile = { ...allowNegState.sectorProfile!, allowNegativeStock: true };
    expect(isItemSellableInWarehouse(allowNegState, allowNegState.items[0], 'wh-branch')).toBe(true);
    const negRes = appReducer(makeCtx(allowNegState), {
      type: 'ADD_SALE',
      payload: makeSale({
        id: 'sale-neg-1',
        invoiceNumber: 'INV-NEG-1',
        warehouseId: 'wh-branch',
        items: [{ itemId: base.items[0].id, itemName: base.items[0].name, quantity: 2, unitPrice: 100, discount: 0, total: 200 }],
        subtotal: 200,
        total: 200,
        paid: 200,
      }),
    }, env.roles.owner);
    expect(getItemWarehouseQuantity(negRes.data.items[0], 'wh-branch')).toBe(-2);
    expect(getItemWarehouseQuantity(negRes.data.items[0], MAIN_WAREHOUSE_ID)).toBe(2.5);
    expect(negRes.data.items[0].stockQuantity).toBe(0.5);
    assertInventoryConservation(negRes.data);
  });

  it('T11 + Sync Merge: blocks same-warehouse oversell on sync merge and preserves in-transit exclusion', () => {
    const env = createPhase00Environment(TS);
    const base = structuredClone(env.companies.companyA.state);
    base.items[0].stockQuantity = 10;
    base.items[0].stockByWarehouse = [
      { warehouseId: MAIN_WAREHOUSE_ID, quantity: 10 },
      { warehouseId: 'wh-branch', quantity: 0 },
    ];

    // Dispatch 6 units in transit -> main sellable becomes 4 (6 in transit)
    let s = createStockTransfer(base, {
      fromWarehouseId: MAIN_WAREHOUSE_ID,
      toWarehouseId: 'wh-branch',
      items: [{ itemId: base.items[0].id, quantity: 6 }],
      date: '2026-12-13',
      createdBy: 'Owner',
    });
    s = approveStockTransfer(s.updatedState, s.transferRecord.id, 'Owner');
    s = dispatchStockTransfer(s.updatedState, s.transferRecord.id, 'Owner');
    expect(getItemInTransitQuantity(s.updatedState, base.items[0].id)).toBe(6);

    // Attempting to sell 5 from wh-main while 6 are in transit must be rejected (only 4 sellable)
    const inTransitCtx = makeCtx(s.updatedState);
    const blockedInTransit = appReducer(inTransitCtx, {
      type: 'ADD_SALE',
      payload: makeSale({
        id: 'sale-transit-block',
        invoiceNumber: 'INV-TR-1',
        warehouseId: MAIN_WAREHOUSE_ID,
        items: [{ itemId: base.items[0].id, itemName: base.items[0].name, quantity: 5, unitPrice: 100, discount: 0, total: 500 }],
        subtotal: 500,
        total: 500,
        paid: 500,
      }),
    }, env.roles.owner);
    expect(blockedInTransit).toBe(inTransitCtx);

    // Partial receive 4 at branch -> branch sellable 4, in-transit 2
    s = receiveStockTransfer(s.updatedState, s.transferRecord.id, [{ itemId: base.items[0].id, quantity: 4 }], 'Owner');
    expect(getItemWarehouseQuantity(s.updatedState.items[0], 'wh-branch', 2)).toBe(4);
    assertInventoryConservation(s.updatedState);

    // Same-warehouse oversell on sync merge must block with issue: 'stock'
    const syncBase = structuredClone(s.updatedState);
    const cloud = appReducer(
      makeCtx(structuredClone(syncBase)),
      { type: 'ADD_SALE', payload: makeSale({ id: 'c-1', invoiceNumber: 'INV-C1', warehouseId: 'wh-branch' }) }, // sells 3 of 4
      env.roles.owner,
    ).data;
    const local = appReducer(
      makeCtx(structuredClone(syncBase)),
      { type: 'ADD_SALE', payload: makeSale({ id: 'l-1', invoiceNumber: 'INV-L1', warehouseId: 'wh-branch', createdAt: '2026-12-13T10:02:00.000Z' }) }, // also sells 3 of 4 -> total 6 > 4
      env.roles.owner,
    ).data;
    const oversellPlan = planSyncReview(local, cloud, syncBase, 2, 1);
    expect(oversellPlan.merged).toBeNull();
    expect(oversellPlan.summary.issue).toBe('stock');
  });

  it('R01 / T20: enforces 6-role matrix + inactive user across mayDispatchDocument, appReducer, and AI actions', () => {
    const env = createPhase00Environment(TS);
    const base = structuredClone(env.companies.companyA.state);
    base.branchMemberships = [{ branchId: 'branch-main', userId: env.roles.cashier.id, isActive: true }];

    const canFor = (u: User) => (mod: PermissionModule, act: PermissionAction) => {
      if (u.role === 'owner') return true;
      const p = u.permissions?.[mod];
      if (!p) return false;
      if (act === 'view') return p.can_view;
      if (act === 'create') return p.can_create;
      if (act === 'edit') return p.can_edit;
      return p.can_delete;
    };

    const adminUser: User = { ...env.roles.manager, id: 'user-admin', role: 'admin', name: 'Admin Test' };
    const emptyUser: User = { ...env.roles.cashier, id: 'user-empty', role: 'custom_empty', permissions: {} };
    const readerUser: User = {
      ...env.roles.cashier,
      id: 'user-reader',
      role: 'custom_reader',
      permissions: {
        dashboard: { can_view: true, can_create: false, can_edit: false, can_delete: false },
        sales: { can_view: true, can_create: false, can_edit: false, can_delete: false },
      },
    };
    const inactiveOwner: User = { ...env.roles.owner, isActive: false };

    // SET_STATE is always denied via public mayDispatchDocument (even for owner)
    expect(mayDispatchDocument({ type: 'SET_STATE', payload: base }, canFor(env.roles.owner), env.roles.owner, base)).toBe(false);
    // COMMIT_STATE / RESET_DEMO / TREASURY_REOPEN_SHIFT owner-only
    expect(mayDispatchDocument({ type: 'COMMIT_STATE', payload: base }, canFor(env.roles.owner), env.roles.owner, base)).toBe(true);
    expect(mayDispatchDocument({ type: 'COMMIT_STATE', payload: base }, canFor(adminUser), adminUser, base)).toBe(false);
    expect(mayDispatchDocument({ type: 'RESET_DEMO' }, canFor(env.roles.owner), env.roles.owner, base)).toBe(true);
    expect(mayDispatchDocument({ type: 'RESET_DEMO' }, canFor(env.roles.manager), env.roles.manager, base)).toBe(false);
    expect(mayDispatchDocument({ type: 'TREASURY_REOPEN_SHIFT', payload: { accountId: 'acc-cash', referenceNumber: 'SR-1', reason: 'audit', createdBy: 'Admin' } }, canFor(adminUser), adminUser, base)).toBe(false);
    expect(mayDispatchDocument({ type: 'TREASURY_REOPEN_SHIFT', payload: { accountId: 'acc-cash', referenceNumber: 'SR-1', reason: 'audit', createdBy: 'Owner' } }, canFor(env.roles.owner), env.roles.owner, base)).toBe(true);

    // Reader and empty roles cannot write notifications, audit logs, or any business mutations; empty can only navigate to support
    expect(mayDispatchDocument({ type: 'ADD_NOTIFICATION', payload: { id: 'n1', title: 't', titleAr: 'ت', message: 'm', messageAr: 'م', type: 'info', isRead: false, createdAt: TS } }, canFor(readerUser), readerUser, base)).toBe(false);
    expect(mayDispatchDocument({ type: 'ADD_AUDIT_LOG', payload: { id: 'a1', action: 'x', entityType: 'y', entityId: 'z', description: 'd', createdAt: TS, createdBy: 'r' } }, canFor(emptyUser), emptyUser, base)).toBe(false);
    expect(mayDispatchDocument({ type: 'SET_MODULE', payload: 'support' }, canFor(emptyUser), emptyUser, base)).toBe(true);
    expect(mayDispatchDocument({ type: 'SET_MODULE', payload: 'sales' }, canFor(emptyUser), emptyUser, base)).toBe(false);

    // Inactive user is blocked from everything except navigating to support
    expect(mayDispatchDocument({ type: 'ADD_SALE', payload: makeSale({}) }, canFor(inactiveOwner), inactiveOwner, base)).toBe(false);
    expect(mayDispatchDocument({ type: 'SET_MODULE', payload: 'support' }, canFor(inactiveOwner), inactiveOwner, base)).toBe(true);

    // Restricted cashier cannot clear branch in mayDispatchDocument
    expect(mayDispatchDocument({ type: 'SET_ACTIVE_BRANCH', payload: null }, canFor(env.roles.cashier), env.roles.cashier, base)).toBe(false);
    expect(mayDispatchDocument({ type: 'SET_ACTIVE_BRANCH', payload: 'branch-main' }, canFor(env.roles.cashier), env.roles.cashier, base)).toBe(true);

    // AI CREATE_SALE validates per-warehouse stock
    const aiState = structuredClone(base);
    aiState.items[0].stockQuantity = 10;
    aiState.items[0].stockByWarehouse = [
      { warehouseId: MAIN_WAREHOUSE_ID, quantity: 1 },
      { warehouseId: 'wh-branch', quantity: 9 },
    ];
    const aiFail = executeAction(
      { type: 'CREATE_SALE', data: { warehouseId: MAIN_WAREHOUSE_ID, items: [{ itemId: aiState.items[0].id, quantity: 3 }] }, message: '', messageAr: '' },
      () => undefined,
      aiState,
      canFor(env.roles.owner) as never,
    );
    expect(aiFail.success).toBe(false);
    const aiOk = executeAction(
      { type: 'CREATE_SALE', data: { warehouseId: 'wh-branch', items: [{ itemId: aiState.items[0].id, quantity: 3 }] }, message: '', messageAr: '' },
      () => undefined,
      aiState,
      canFor(env.roles.owner) as never,
    );
    expect(aiOk.success).toBe(true);
    expect((aiOk.payload as { invoice: SaleInvoice }).invoice.warehouseId).toBe('wh-branch');
  });

  it('F12 & Purchases partial payment: enforces Accountant view-only sales RBAC and supports partial supplier payments across Owner and Accountant', () => {
    const env = createPhase00Environment(TS);
    const base = structuredClone(env.companies.companyA.state);

    // F12: default Accountant role has view-only sales & purchases, write treasury & expenses
    const accountantRole = defaultRoles().find(r => r.id === 'accountant')!;
    expect(accountantRole).toBeDefined();
    expect(summarizeModuleAccess(accountantRole.permissions.sales)).toBe('view');
    expect(summarizeModuleAccess(accountantRole.permissions.purchases)).toBe('view');
    expect(summarizeModuleAccess(accountantRole.permissions.treasury)).toBe('write');
    expect(summarizeModuleAccess(accountantRole.permissions.expenses)).toBe('write');
    expect(summarizeModuleAccess(accountantRole.permissions.settings)).toBe('none');

    const canFor = (u: User) => (mod: PermissionModule, act: PermissionAction) => {
      if (u.role === 'owner') return true;
      const p = u.permissions?.[mod];
      if (!p) return false;
      if (act === 'view') return p.can_view;
      if (act === 'create') return p.can_create;
      if (act === 'edit') return p.can_edit;
      return p.can_delete;
    };
    const accountantCan = canFor(env.roles.accountant);

    // Accountant can view Sales & Purchases, but cannot create/edit sales (posted or draft) or mutate POs directly
    expect(mayDispatchDocument({ type: 'SET_MODULE', payload: 'sales' }, accountantCan, env.roles.accountant, base)).toBe(true);
    expect(mayDispatchDocument({ type: 'ADD_SALE', payload: makeSale({ lifecycleStatus: 'posted', createdById: env.roles.accountant.id }) }, accountantCan, env.roles.accountant, base)).toBe(false);
    expect(mayDispatchDocument({ type: 'ADD_SALE', payload: makeSale({ lifecycleStatus: 'draft', createdById: env.roles.accountant.id }) }, accountantCan, env.roles.accountant, base)).toBe(false);

    // Accountant CAN record partial/full supplier payments via Treasury Party Voucher
    const voucherRef = nextSupplierPaymentVoucherRef(
      [{ referenceNumber: 'PV-00001' }, { referenceNumber: 'INV-00009' }],
      [{ description: '[PV-00004] Payment Voucher' }],
    );
    expect(voucherRef).toBe('PV-00005');

    let ctx: AppContextState = makeCtx(base);
    const po: PurchaseInvoice = {
      id: 'po-partial-1',
      invoiceNumber: 'PO-00099',
      supplierId: ctx.data.suppliers[0].id,
      supplierName: ctx.data.suppliers[0].name,
      items: [{ itemId: ctx.data.items[0].id, itemName: ctx.data.items[0].name, quantity: 10, unitPrice: 100, discount: 0, total: 1000 }],
      subtotal: 1000,
      discount: 0,
      shippingCost: 0,
      total: 1000,
      paid: 0,
      remaining: 1000,
      paymentStatus: 'unpaid',
      lifecycleStatus: 'posted',
      branchId: 'branch-main',
      warehouseId: MAIN_WAREHOUSE_ID,
      notes: '',
      extraCharges: [],
      createdAt: TS,
      createdBy: 'Owner',
      createdById: env.roles.owner.id,
    };
    ctx = appReducer(ctx, { type: 'ADD_PURCHASE', payload: po }, env.roles.owner);
    const supplierBalAfterPo = ctx.data.suppliers.find(s => s.id === po.supplierId)!.balance;
    expect(getInvoiceEffectiveRemaining(ctx.data, po)).toBe(1000);

    // Accountant posts a 400 partial supplier payment voucher (600 remaining)
    const partialVoucherAction = {
      type: 'TREASURY_PARTY_VOUCHER' as const,
      payload: {
        kind: 'payment' as const,
        accountId: ctx.data.treasuryAccounts[0].id,
        amount: 400,
        referenceNumber: voucherRef,
        description: 'Partial payment for PO #PO-00099',
        createdBy: env.roles.accountant.name,
        supplierId: po.supplierId,
      },
    };
    expect(mayDispatchDocument(partialVoucherAction, accountantCan, env.roles.accountant, ctx.data)).toBe(true);
    ctx = appReducer(ctx, partialVoucherAction, env.roles.accountant);
    expect(getInvoiceVoucherAllocated(ctx.data, po.id)).toBe(400);
    expect(getInvoiceEffectiveRemaining(ctx.data, po)).toBe(600);
    expect(ctx.data.suppliers.find(s => s.id === po.supplierId)!.balance).toBe(supplierBalAfterPo - 400);

    // Owner pays remaining 600 via UPDATE_PURCHASE -> fully settled
    const updatedPo = ctx.data.purchaseInvoices.find(p => p.id === po.id)!;
    ctx = appReducer(ctx, {
      type: 'UPDATE_PURCHASE',
      payload: {
        ...updatedPo,
        paid: 600,
        remaining: 400,
        paymentStatus: 'paid',
        tenders: [{
          id: 'tnd-po-final',
          accountId: ctx.data.treasuryAccounts[0].id,
          accountName: ctx.data.treasuryAccounts[0].name,
          method: 'cash',
          amount: 600,
          createdAt: TS,
          createdBy: 'Owner',
          createdById: env.roles.owner.id,
        }],
      },
    }, env.roles.owner);
    const finalPo = ctx.data.purchaseInvoices.find(p => p.id === po.id)!;
    expect(getInvoiceEffectiveRemaining(ctx.data, finalPo)).toBe(0);
    expect(ctx.data.suppliers.find(s => s.id === po.supplierId)!.balance).toBe(supplierBalAfterPo - 1000);
  });
});
