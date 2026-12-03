// Warehouse documents are deliberately stateful: only dispatch, receiving and
// posting a count alter stock.  This prevents accidental negative balances.
import type { AppState, AuditLogEntry, Item } from '@/types';
import { generateId } from '@/db';
import { postJournalEntry } from '@/services/journal';

export interface Warehouse { id: string; name: string; nameAr: string; code: string; address?: string; isMain: boolean; isActive: boolean; createdAt: string; }
export interface StockByWarehouse { warehouseId: string; quantity: number; }
export interface ExtendedItem extends Item { stockByWarehouse?: StockByWarehouse[]; serials?: string[]; }
export type WarehouseDocumentStatus = 'draft' | 'approved' | 'in_transit' | 'partially_received' | 'posted' | 'cancelled';
export interface TransferLine { itemId: string; quantity: number; serialNumbers?: string[]; receivedQuantity?: number; }
export interface StockTransfer {
  id: string; transferNumber: string; fromWarehouseId: string; toWarehouseId: string; items: TransferLine[];
  notes?: string; date: string; createdAt: string; createdBy: string; status?: WarehouseDocumentStatus;
  approvedAt?: string; approvedBy?: string; dispatchedAt?: string; receivedAt?: string; receivedBy?: string;
}
export interface StockCountLine { itemId: string; expectedQuantity: number; countedQuantity: number; reason?: string; }
export interface StockCount { id: string; countNumber: string; warehouseId: string; lines: StockCountLine[]; notes?: string; date: string; createdAt: string; createdBy: string; status: 'draft' | 'approved' | 'posted' | 'cancelled'; approvedAt?: string; approvedBy?: string; postedAt?: string; postedBy?: string; }
export interface ReplenishmentRequest { warehouseId: string; itemId: string; availableQuantity: number; minStockLevel: number; suggestedQuantity: number; }
export interface BundleAssembly { id: string; parentItemId: string; warehouseId: string; assemblyQuantity: number; type: 'assemble' | 'disassemble'; components: Array<{ itemId: string; quantityPerUnit: number; totalQuantity: number }>; date: string; createdAt: string; createdBy: string; }

export const MAIN_WAREHOUSE_ID = 'wh-main';
const stamp = () => new Date().toISOString();
type WarehouseState = AppState & { stockCounts?: StockCount[] };
const negativeAllowed = (state: AppState) => state.sectorProfile?.allowNegativeStock === true;
const statusOf = (transfer: StockTransfer): WarehouseDocumentStatus => transfer.status ?? 'posted';
const positive = (value: number, label: string) => { if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} must be positive.`); };

export function getDefaultWarehouses(): Warehouse[] { return [{ id: MAIN_WAREHOUSE_ID, name: 'Main Warehouse', nameAr: 'المخزن الرئيسي', code: 'WH-01', isMain: true, isActive: true, createdAt: stamp() }]; }
function lines(item: Item): StockByWarehouse[] {
  const recorded = (item as ExtendedItem).stockByWarehouse?.map(x => ({ ...x }));
  if (!recorded?.length) return [{ warehouseId: MAIN_WAREHOUSE_ID, quantity: item.stockQuantity }];

  // Older items can acquire their first per-warehouse line through a branch
  // count. Preserve the implicit main balance in that case instead of making
  // it disappear as soon as the branch line is written.
  if (!recorded.some(line => line.warehouseId === MAIN_WAREHOUSE_ID)) {
    recorded.unshift({
      warehouseId: MAIN_WAREHOUSE_ID,
      quantity: item.stockQuantity - recorded.reduce((total, line) => total + line.quantity, 0),
    });
  }
  return recorded;
}
function quantity(item: Item, warehouseId: string) { return lines(item).find(x => x.warehouseId === warehouseId)?.quantity ?? 0; }
function setQuantity(item: Item, warehouseId: string, value: number): ExtendedItem { return { ...item, stockByWarehouse: [...lines(item).filter(x => x.warehouseId !== warehouseId), { warehouseId, quantity: value }] }; }
function audit(state: AppState, action: string, entityType: string, entityId: string, description: string, createdBy: string): AppState {
  const entry: AuditLogEntry = { id: generateId('audit'), action, entityType, entityId, description, createdAt: stamp(), createdBy };
  return { ...state, auditLogs: [entry, ...(state.auditLogs ?? [])].slice(0, 1000) };
}
function assertTransfer(state: AppState, transfer: Pick<StockTransfer, 'fromWarehouseId' | 'toWarehouseId' | 'items'>) {
  if (transfer.fromWarehouseId === transfer.toWarehouseId) throw new Error('Source and destination warehouses must differ.');
  const warehouses = state.warehouses ?? getDefaultWarehouses();
  if (![transfer.fromWarehouseId, transfer.toWarehouseId].every(id => warehouses.some(w => w.id === id && w.isActive))) throw new Error('Transfer warehouse is missing or inactive.');
  if (!transfer.items.length) throw new Error('A transfer needs items.');
  const ids = new Set<string>();
  for (const line of transfer.items) {
    positive(line.quantity, 'Transfer quantity'); if (ids.has(line.itemId)) throw new Error('Duplicate transfer item.'); ids.add(line.itemId);
    const item = state.items.find(x => x.id === line.itemId); if (!item) throw new Error(`Unknown transfer item: ${line.itemId}`);
    if (!negativeAllowed(state) && quantity(item, transfer.fromWarehouseId) < line.quantity) throw new Error(`Insufficient stock for ${item.name}.`);
  }
}
function replaceTransfer(state: AppState, record: StockTransfer): AppState {
  if (!(state.stockTransfers ?? []).some(x => x.id === record.id)) throw new Error('Transfer not found.');
  return { ...state, stockTransfers: (state.stockTransfers ?? []).map(x => x.id === record.id ? record : x) };
}

export function createStockTransfer(state: AppState, input: Omit<StockTransfer, 'id' | 'transferNumber' | 'createdAt' | 'status'>) {
  assertTransfer(state, input);
  const transferRecord: StockTransfer = { ...input, id: generateId('trf'), transferNumber: `TRF-${Date.now().toString().slice(-6)}`, createdAt: stamp(), status: 'draft', items: input.items.map(x => ({ ...x, receivedQuantity: 0 })) };
  return { updatedState: audit({ ...state, stockTransfers: [...(state.stockTransfers ?? []), transferRecord] }, 'CREATE_DRAFT', 'stock_transfer', transferRecord.id, `Created ${transferRecord.transferNumber}.`, input.createdBy), transferRecord };
}
export function approveStockTransfer(state: AppState, transferId: string, approvedBy: string) {
  const transfer = (state.stockTransfers ?? []).find(x => x.id === transferId); if (!transfer || statusOf(transfer) !== 'draft') throw new Error('Only draft transfers can be approved.'); assertTransfer(state, transfer);
  const transferRecord = { ...transfer, status: 'approved' as const, approvedAt: stamp(), approvedBy };
  return { updatedState: audit(replaceTransfer(state, transferRecord), 'APPROVE', 'stock_transfer', transferId, `Approved ${transfer.transferNumber}.`, approvedBy), transferRecord };
}
export function dispatchStockTransfer(state: AppState, transferId: string, dispatchedBy: string) {
  const transfer = (state.stockTransfers ?? []).find(x => x.id === transferId); if (!transfer || statusOf(transfer) !== 'approved') throw new Error('Only approved transfers can be dispatched.'); assertTransfer(state, transfer);
  const items = state.items.map(item => { const line = transfer.items.find(x => x.itemId === item.id); return line ? setQuantity(item, transfer.fromWarehouseId, quantity(item, transfer.fromWarehouseId) - line.quantity) : item; });
  const transferRecord = { ...transfer, status: 'in_transit' as const, dispatchedAt: stamp() };
  return { updatedState: audit(replaceTransfer({ ...state, items }, transferRecord), 'DISPATCH', 'stock_transfer', transferId, `Dispatched ${transfer.transferNumber}.`, dispatchedBy), transferRecord };
}
export function receiveStockTransfer(state: AppState, transferId: string, received: Array<{ itemId: string; quantity: number }>, receivedBy: string) {
  const transfer = (state.stockTransfers ?? []).find(x => x.id === transferId); if (!transfer || !['in_transit', 'partially_received'].includes(statusOf(transfer))) throw new Error('Only dispatched transfers can be received.'); if (!received.length) throw new Error('Received items are required.');
  const amounts = new Map<string, number>();
  for (const line of received) { positive(line.quantity, 'Received quantity'); if (amounts.has(line.itemId)) throw new Error('Duplicate received item.'); amounts.set(line.itemId, line.quantity); }
  for (const id of amounts.keys()) if (!transfer.items.some(x => x.itemId === id)) throw new Error('Received item is not on transfer.');
  const items = transfer.items.map(line => { const add = amounts.get(line.itemId) ?? 0; if (add > line.quantity - (line.receivedQuantity ?? 0)) throw new Error('Received quantity exceeds dispatched remainder.'); return { ...line, receivedQuantity: (line.receivedQuantity ?? 0) + add }; });
  const done = items.every(line => line.receivedQuantity === line.quantity);
  const transferRecord: StockTransfer = { ...transfer, items, status: done ? 'posted' : 'partially_received', receivedAt: done ? stamp() : transfer.receivedAt, receivedBy };
  const updatedItems = state.items.map(item => { const add = amounts.get(item.id); return add ? setQuantity(item, transfer.toWarehouseId, quantity(item, transfer.toWarehouseId) + add) : item; });
  return { updatedState: audit(replaceTransfer({ ...state, items: updatedItems }, transferRecord), done ? 'RECEIVE_POST' : 'RECEIVE_PARTIAL', 'stock_transfer', transferId, `${done ? 'Completed' : 'Partially received'} ${transfer.transferNumber}.`, receivedBy), transferRecord };
}
export function cancelStockTransfer(state: AppState, transferId: string, cancelledBy: string) {
  const transfer = (state.stockTransfers ?? []).find(x => x.id === transferId); if (!transfer || !['draft', 'approved'].includes(statusOf(transfer))) throw new Error('Only draft or approved transfers can be cancelled.');
  const transferRecord = { ...transfer, status: 'cancelled' as const };
  return { updatedState: audit(replaceTransfer(state, transferRecord), 'CANCEL', 'stock_transfer', transferId, `Cancelled ${transfer.transferNumber}.`, cancelledBy), transferRecord };
}
/** Compatibility helper for integrations requiring an immediately posted transfer. */
export function processStockTransfer(state: AppState, input: Omit<StockTransfer, 'id' | 'transferNumber' | 'createdAt'>) {
  let next = createStockTransfer(state, input); next = approveStockTransfer(next.updatedState, next.transferRecord.id, input.createdBy); next = dispatchStockTransfer(next.updatedState, next.transferRecord.id, input.createdBy);
  return receiveStockTransfer(next.updatedState, next.transferRecord.id, input.items.map(x => ({ itemId: x.itemId, quantity: x.quantity })), input.createdBy);
}

export function createStockCount(state: AppState, input: Omit<StockCount, 'id' | 'countNumber' | 'createdAt' | 'status'>) {
  if (!(state.warehouses ?? getDefaultWarehouses()).some(w => w.id === input.warehouseId && w.isActive)) throw new Error('Count warehouse is missing or inactive.'); if (!input.lines.length) throw new Error('A count needs lines.');
  const seen = new Set<string>(); const countLines = input.lines.map(line => { if (seen.has(line.itemId)) throw new Error('Duplicate count item.'); seen.add(line.itemId); const item = state.items.find(x => x.id === line.itemId); if (!item) throw new Error(`Unknown count item: ${line.itemId}`); if (!Number.isFinite(line.countedQuantity) || line.countedQuantity < 0) throw new Error('Counted quantity cannot be negative.'); return { ...line, expectedQuantity: quantity(item, input.warehouseId) }; });
  const countRecord: StockCount = { ...input, lines: countLines, id: generateId('cnt'), countNumber: `CNT-${Date.now().toString().slice(-6)}`, createdAt: stamp(), status: 'draft' };
  const data = state as WarehouseState;
  const next: WarehouseState = { ...data, stockCounts: [...(data.stockCounts ?? []), countRecord] };
  return { updatedState: audit(next, 'CREATE_DRAFT', 'stock_count', countRecord.id, `Created ${countRecord.countNumber}.`, input.createdBy), countRecord };
}
export function approveStockCount(state: AppState, countId: string, approvedBy: string) {
  const data = state as WarehouseState; const count = (data.stockCounts ?? []).find(x => x.id === countId); if (!count || count.status !== 'draft') throw new Error('Only draft counts can be approved.');
  const countRecord = { ...count, status: 'approved' as const, approvedAt: stamp(), approvedBy }; const next = { ...data, stockCounts: (data.stockCounts ?? []).map(x => x.id === countId ? countRecord : x) };
  return { updatedState: audit(next, 'APPROVE', 'stock_count', countId, `Approved ${count.countNumber}.`, approvedBy), countRecord };
}
export function postStockCount(state: AppState, countId: string, postedBy: string) {
  const data = state as WarehouseState; const count = (data.stockCounts ?? []).find(x => x.id === countId); if (!count || count.status !== 'approved') throw new Error('Only approved counts can be posted.');
  let totalVarianceValue = 0;
  const items = state.items.map(item => {
    const line = count.lines.find(x => x.itemId === item.id);
    if (!line) return item;
    const delta = line.countedQuantity - quantity(item, count.warehouseId);
    const global = item.stockQuantity + delta;
    if (!negativeAllowed(state) && global < 0) throw new Error(`Count would make ${item.name} negative.`);
    const unitCost = Number.isFinite(Number(item.averageCost)) ? Number(item.averageCost) : Math.max(0, Number(item.purchasePrice) || 0);
    totalVarianceValue = Math.round((totalVarianceValue + delta * unitCost) * 100) / 100;
    return { ...setQuantity(item, count.warehouseId, line.countedQuantity), stockQuantity: global };
  });
  const countRecord = { ...count, status: 'posted' as const, postedAt: stamp(), postedBy };
  let next: AppState = { ...data, items };
  (next as WarehouseState).stockCounts = (data.stockCounts ?? []).map(x => x.id === countId ? countRecord : x);
  if (totalVarianceValue !== 0) {
    const absVal = Math.abs(totalVarianceValue);
    next = postJournalEntry(next, {
      sourceType: 'adjustment',
      sourceId: `stock-count:${count.id}`,
      description: `Stock Count Variance — ${count.countNumber}`,
      date: stamp().slice(0, 10),
      createdBy: postedBy,
      lines: totalVarianceValue > 0
        ? [
            { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: absVal, credit: 0, memo: count.countNumber },
            { accountId: 'acc-inventory-adjustment', accountName: 'Inventory Adjustment', accountNameAr: 'تسويات جردية', debit: 0, credit: absVal, memo: count.countNumber },
          ]
        : [
            { accountId: 'acc-inventory-adjustment', accountName: 'Inventory Adjustment', accountNameAr: 'تسويات جردية', debit: absVal, credit: 0, memo: count.countNumber },
            { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: 0, credit: absVal, memo: count.countNumber },
          ],
    }).updatedState;
  }
  return { updatedState: audit(next, 'POST', 'stock_count', countId, `Posted ${count.countNumber}.`, postedBy), countRecord };
}
export function getReplenishmentRequests(state: AppState, warehouseId = MAIN_WAREHOUSE_ID): ReplenishmentRequest[] {
  return state.items.filter(item => item.isActive && quantity(item, warehouseId) <= item.minStockLevel).map(item => ({ warehouseId, itemId: item.id, availableQuantity: quantity(item, warehouseId), minStockLevel: item.minStockLevel, suggestedQuantity: Math.max(0, item.minStockLevel - quantity(item, warehouseId)) }));
}

export function processBundleAssembly(state: AppState, params: Omit<BundleAssembly, 'id' | 'createdAt'>) {
  positive(params.assemblyQuantity, 'Assembly quantity'); const assembling = params.type === 'assemble';
  const targetWarehouse = params.warehouseId || MAIN_WAREHOUSE_ID;
  let totalComponentCost = 0;
  for (const line of params.components) {
    positive(line.totalQuantity, 'Component quantity');
    const item = state.items.find(x => x.id === line.itemId);
    if (!item) throw new Error(`Unknown component: ${line.itemId}`);
    if (assembling && !negativeAllowed(state) && quantity(item, targetWarehouse) < line.totalQuantity) {
      throw new Error(`Insufficient stock for ${item.name}.`);
    }
    const unitCost = Number.isFinite(Number(item.averageCost)) ? Number(item.averageCost) : Math.max(0, Number(item.purchasePrice) || 0);
    totalComponentCost += line.totalQuantity * unitCost;
  }
  const unitAssemblyCost = Math.round((totalComponentCost / params.assemblyQuantity) * 100) / 100;
  const assemblyRecord: BundleAssembly = { ...params, id: generateId('asm'), createdAt: stamp() };
  const items = state.items.map(item => {
    if (item.id === params.parentItemId) {
      const currentWhQty = quantity(item, targetWarehouse);
      const nextWhQty = currentWhQty + (assembling ? params.assemblyQuantity : -params.assemblyQuantity);
      const nextGlobal = item.stockQuantity + (assembling ? params.assemblyQuantity : -params.assemblyQuantity);
      if (!negativeAllowed(state) && (nextWhQty < 0 || nextGlobal < 0)) throw new Error(`Insufficient stock for ${item.name}.`);
      const oldQty = Math.max(0, item.stockQuantity);
      const oldCost = Number.isFinite(Number(item.averageCost)) ? Number(item.averageCost) : Math.max(0, Number(item.purchasePrice) || 0);
      const nextAvgCost = assembling && nextGlobal > 0
        ? Math.round((((oldQty * oldCost) + totalComponentCost) / nextGlobal) * 100) / 100
        : (oldCost || unitAssemblyCost);
      return { ...setQuantity(item, targetWarehouse, nextWhQty), stockQuantity: nextGlobal, averageCost: nextAvgCost };
    }
    const line = params.components.find(x => x.itemId === item.id);
    if (!line) return item;
    const compDelta = assembling ? -line.totalQuantity : line.totalQuantity;
    const nextCompWhQty = quantity(item, targetWarehouse) + compDelta;
    const nextCompGlobal = item.stockQuantity + compDelta;
    return { ...setQuantity(item, targetWarehouse, nextCompWhQty), stockQuantity: nextCompGlobal };
  });
  return { updatedState: { ...state, items, bundleAssemblies: [...(state.bundleAssemblies ?? []), assemblyRecord] }, assemblyRecord };
}
