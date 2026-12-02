import { describe, expect, it } from 'vitest';
import { getDefaultState } from '@/db';
import {
  MAIN_WAREHOUSE_ID, approveStockCount, approveStockTransfer, cancelStockTransfer,
  createStockCount, createStockTransfer, dispatchStockTransfer, getReplenishmentRequests,
  postStockCount, processStockTransfer, receiveStockTransfer,
} from './warehouse';

function stateWithItem(quantity = 10) {
  const state = getDefaultState();
  state.warehouses!.push({ id: 'wh-branch', name: 'Branch', nameAr: 'فرع', code: 'WH-02', isMain: false, isActive: true, createdAt: new Date().toISOString() });
  state.items.push({ id: 'item-1', name: 'Tea', nameAr: 'شاي', barcode: '1', barcodes: [], categoryId: '', unit: 'piece', subUnits: [], purchasePrice: 5, salePrice: 10, wholesalePrice: 8, stockQuantity: quantity, minStockLevel: 4, description: '', isActive: true, createdAt: new Date().toISOString() });
  return state;
}
function transferInput() {
  return { fromWarehouseId: MAIN_WAREHOUSE_ID, toWarehouseId: 'wh-branch', items: [{ itemId: 'item-1', quantity: 6 }], date: '2026-09-02', createdBy: 'user-1' };
}
function byWarehouse(state: ReturnType<typeof stateWithItem>, warehouseId: string) {
  const item = state.items[0] as any;
  return item.stockByWarehouse?.find((line: { warehouseId: string }) => line.warehouseId === warehouseId)?.quantity ?? (warehouseId === MAIN_WAREHOUSE_ID ? item.stockQuantity : 0);
}

describe('warehouse transfer document lifecycle', () => {
  it('keeps a draft stock-neutral, then supports audited partial and final receipt', () => {
    let state = stateWithItem();
    let result = createStockTransfer(state, transferInput()); state = result.updatedState as typeof state;
    expect(result.transferRecord.status).toBe('draft');
    expect(byWarehouse(state, MAIN_WAREHOUSE_ID)).toBe(10);
    expect(state.auditLogs[0].action).toBe('CREATE_DRAFT');

    result = approveStockTransfer(state, result.transferRecord.id, 'manager'); state = result.updatedState as typeof state;
    result = dispatchStockTransfer(state, result.transferRecord.id, 'warehouse'); state = result.updatedState as typeof state;
    expect(result.transferRecord.status).toBe('in_transit');
    expect(byWarehouse(state, MAIN_WAREHOUSE_ID)).toBe(4);
    expect(byWarehouse(state, 'wh-branch')).toBe(0);
    expect(state.items[0].stockQuantity).toBe(10);

    result = receiveStockTransfer(state, result.transferRecord.id, [{ itemId: 'item-1', quantity: 2 }], 'branch'); state = result.updatedState as typeof state;
    expect(result.transferRecord.status).toBe('partially_received');
    expect(byWarehouse(state, 'wh-branch')).toBe(2);
    result = receiveStockTransfer(state, result.transferRecord.id, [{ itemId: 'item-1', quantity: 4 }], 'branch'); state = result.updatedState as typeof state;
    expect(result.transferRecord.status).toBe('posted');
    expect(byWarehouse(state, 'wh-branch')).toBe(6);
    expect(state.auditLogs.map(x => x.action)).toContain('RECEIVE_POST');
  });

  it('rejects insufficient source stock without modifying inventory, unless the sector policy allows it', () => {
    const state = stateWithItem(5);
    expect(() => createStockTransfer(state, transferInput())).toThrow('Insufficient stock');
    expect(state.items[0].stockQuantity).toBe(5);
    state.sectorProfile!.allowNegativeStock = true;
    const result = processStockTransfer(state, transferInput());
    expect(byWarehouse(result.updatedState as typeof state, MAIN_WAREHOUSE_ID)).toBe(-1);
    expect(byWarehouse(result.updatedState as typeof state, 'wh-branch')).toBe(6);
  });

  it('allows cancellation only before a transfer has altered stock', () => {
    let state = stateWithItem();
    let result = createStockTransfer(state, transferInput()); state = result.updatedState as typeof state;
    result = cancelStockTransfer(state, result.transferRecord.id, 'manager'); state = result.updatedState as typeof state;
    expect(result.transferRecord.status).toBe('cancelled');
    expect(byWarehouse(state, MAIN_WAREHOUSE_ID)).toBe(10);
    expect(() => approveStockTransfer(state, result.transferRecord.id, 'manager')).toThrow();
  });

  it('rejects repeated dispatches and receipts so stock is never applied twice', () => {
    let state = stateWithItem();
    let result = createStockTransfer(state, transferInput()); state = result.updatedState as typeof state;
    result = approveStockTransfer(state, result.transferRecord.id, 'manager'); state = result.updatedState as typeof state;
    result = dispatchStockTransfer(state, result.transferRecord.id, 'warehouse'); state = result.updatedState as typeof state;
    expect(() => dispatchStockTransfer(state, result.transferRecord.id, 'warehouse')).toThrow('Only approved');
    result = receiveStockTransfer(state, result.transferRecord.id, [{ itemId: 'item-1', quantity: 6 }], 'branch'); state = result.updatedState as typeof state;
    expect(() => receiveStockTransfer(state, result.transferRecord.id, [{ itemId: 'item-1', quantity: 6 }], 'branch')).toThrow('Only dispatched');
    expect(byWarehouse(state, MAIN_WAREHOUSE_ID)).toBe(4);
    expect(byWarehouse(state, 'wh-branch')).toBe(6);
  });
});

describe('periodic stock counts and safety stock', () => {
  it('snapshots expected quantity, requires approval, then adjusts warehouse and total stock once', () => {
    let state = stateWithItem(10);
    let result = createStockCount(state, { warehouseId: MAIN_WAREHOUSE_ID, lines: [{ itemId: 'item-1', expectedQuantity: 999, countedQuantity: 7, reason: 'cycle count' }], date: '2026-09-02', createdBy: 'counter' }); state = result.updatedState as typeof state;
    expect(result.countRecord.lines[0].expectedQuantity).toBe(10);
    expect(() => postStockCount(state, result.countRecord.id, 'manager')).toThrow('Only approved');
    result = approveStockCount(state, result.countRecord.id, 'manager'); state = result.updatedState as typeof state;
    result = postStockCount(state, result.countRecord.id, 'manager'); state = result.updatedState as typeof state;
    expect(result.countRecord.status).toBe('posted');
    expect(state.items[0].stockQuantity).toBe(7);
    expect(byWarehouse(state, MAIN_WAREHOUSE_ID)).toBe(7);
    expect(() => postStockCount(state, result.countRecord.id, 'manager')).toThrow('Only approved');
  });

  it('creates actionable safety-stock quantities and refuses negative physical counts', () => {
    const state = stateWithItem(3);
    expect(getReplenishmentRequests(state)).toEqual([{ warehouseId: MAIN_WAREHOUSE_ID, itemId: 'item-1', availableQuantity: 3, minStockLevel: 4, suggestedQuantity: 1 }]);
    expect(() => createStockCount(state, { warehouseId: MAIN_WAREHOUSE_ID, lines: [{ itemId: 'item-1', expectedQuantity: 3, countedQuantity: -1 }], date: '2026-09-02', createdBy: 'counter' })).toThrow('cannot be negative');
  });

  it('preserves the implicit main balance when a first count is posted for a branch', () => {
    let state = stateWithItem(10);
    let result = createStockCount(state, { warehouseId: 'wh-branch', lines: [{ itemId: 'item-1', expectedQuantity: 0, countedQuantity: 7 }], date: '2026-09-02', createdBy: 'counter' }); state = result.updatedState as typeof state;
    result = approveStockCount(state, result.countRecord.id, 'manager'); state = result.updatedState as typeof state;
    result = postStockCount(state, result.countRecord.id, 'manager'); state = result.updatedState as typeof state;
    expect(byWarehouse(state, MAIN_WAREHOUSE_ID)).toBe(10);
    expect(byWarehouse(state, 'wh-branch')).toBe(7);
    expect(state.items[0].stockQuantity).toBe(17);
  });
});
