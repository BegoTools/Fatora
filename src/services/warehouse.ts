import { businessDay } from './reporting';
// Warehouse documents are deliberately stateful: only dispatch, receiving and
// posting a count alter stock. This module is the single source of truth for
// per-warehouse availability, in-transit tracking, permissions, and drift-safe counts.
import type { AppState, AuditLogEntry, Item, User } from '@/types';
import { generateId } from '@/db';
import { round6 } from '@/lib/money';
import { postJournalEntry } from '@/services/journal';

export interface Warehouse {
  id: string;
  name: string;
  nameAr: string;
  code: string;
  address?: string;
  /** Optional branch scope; undefined means company-wide warehouse. */
  branchId?: string;
  isMain: boolean;
  isActive: boolean;
  createdAt: string;
}

export interface WarehouseMembership {
  warehouseId: string;
  userId: string;
  branchId?: string;
  isActive: boolean;
}

export interface StockByWarehouse {
  warehouseId: string;
  quantity: number;
}

export interface ExtendedItem extends Item {
  stockByWarehouse?: StockByWarehouse[];
  serials?: string[];
}

export type WarehouseDocumentStatus = 'draft' | 'approved' | 'in_transit' | 'partially_received' | 'posted' | 'cancelled';

export interface TransferLine {
  itemId: string;
  quantity: number;
  serialNumbers?: string[];
  receivedQuantity?: number;
}

export interface StockTransfer {
  id: string;
  transferNumber: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  items: TransferLine[];
  notes?: string;
  date: string;
  createdAt: string;
  createdBy: string;
  createdById?: string;
  branchId?: string;
  status?: WarehouseDocumentStatus;
  approvedAt?: string;
  approvedBy?: string;
  dispatchedAt?: string;
  receivedAt?: string;
  receivedBy?: string;
}

export interface StockCountLine {
  itemId: string;
  expectedQuantity: number;
  countedQuantity: number;
  reason?: string;
  /** Snapshot of global item stockQuantity at count creation for drift verification. */
  baselineGlobalQuantity?: number;
  /** Snapshot of in-transit quantity for this item at count creation. */
  baselineInTransitQuantity?: number;
}

export interface StockCount {
  id: string;
  countNumber: string;
  warehouseId: string;
  branchId?: string;
  lines: StockCountLine[];
  notes?: string;
  date: string;
  createdAt: string;
  createdBy: string;
  createdById?: string;
  status: 'draft' | 'approved' | 'posted' | 'cancelled';
  approvedAt?: string;
  approvedBy?: string;
  postedAt?: string;
  postedBy?: string;
  cancelledAt?: string;
  cancelledBy?: string;
  /** Links a fresh recount to the superseded drifted count. */
  recountsId?: string;
  reconciliationReason?: string;
  reconciledAt?: string;
  reconciledBy?: string;
}

export interface StockCountLineDrift {
  itemId: string;
  expectedQuantity: number;
  countedQuantity: number;
  currentQuantity: number;
  movementDelta: number;
  originalVariance: number;
  hasMoved: boolean;
}

export interface StockCountDriftReport {
  countId: string;
  warehouseId: string;
  hasDrift: boolean;
  lines: StockCountLineDrift[];
}

export interface ReplenishmentRequest {
  warehouseId: string;
  itemId: string;
  availableQuantity: number;
  minStockLevel: number;
  suggestedQuantity: number;
}

export interface BundleAssembly {
  id: string;
  parentItemId: string;
  warehouseId: string;
  assemblyQuantity: number;
  type: 'assemble' | 'disassemble';
  components: Array<{ itemId: string; quantityPerUnit: number; totalQuantity: number }>;
  date: string;
  createdAt: string;
  createdBy: string;
}

export type WarehouseActor = Pick<User, 'id' | 'role' | 'isActive'> | string | null | undefined;

export const MAIN_WAREHOUSE_ID = 'wh-main';
export const roundStock = round6;

const stamp = () => new Date().toISOString();
type WarehouseState = AppState & { stockCounts?: StockCount[] };
const negativeAllowed = (state: Pick<AppState, 'sectorProfile'>) => state.sectorProfile?.allowNegativeStock === true;
const statusOf = (transfer: StockTransfer): WarehouseDocumentStatus => transfer.status ?? 'posted';
const positive = (value: number, label: string) => {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} must be positive.`);
};

export function getDefaultWarehouses(): Warehouse[] {
  return [{
    id: MAIN_WAREHOUSE_ID,
    name: 'Main Warehouse',
    nameAr: 'المخزن الرئيسي',
    code: 'WH-01',
    isMain: true,
    isActive: true,
    createdAt: stamp(),
  }];
}

export function getItemInTransitQuantity(
  state: Pick<AppState, 'stockTransfers'>,
  itemId: string,
): number {
  let total = 0;
  for (const tr of state.stockTransfers ?? []) {
    const st = statusOf(tr);
    if (st !== 'in_transit' && st !== 'partially_received') continue;
    for (const line of tr.items) {
      if (line.itemId !== itemId) continue;
      const rem = roundStock((Number(line.quantity) || 0) - (Number(line.receivedQuantity) || 0));
      if (rem > 0) total = roundStock(total + rem);
    }
  }
  return total;
}

export function getItemWarehouseLines(
  item: Item,
  inTransitQuantity = 0,
): StockByWarehouse[] {
  const globalQty = roundStock(Number(item.stockQuantity) || 0);
  const transit = roundStock(Math.max(0, Number(inTransitQuantity) || 0));
  const recorded = (item as ExtendedItem).stockByWarehouse?.map(x => ({
    warehouseId: x.warehouseId,
    quantity: roundStock(Number(x.quantity) || 0),
  }));
  if (!recorded?.length) {
    return [{ warehouseId: MAIN_WAREHOUSE_ID, quantity: roundStock(globalQty - transit) }];
  }

  // Older items can acquire their first per-warehouse line through a branch
  // count. Preserve the implicit main balance in that case instead of making
  // it disappear as soon as the branch line is written, without double-counting
  // any in-transit quantity.
  if (!recorded.some(line => line.warehouseId === MAIN_WAREHOUSE_ID)) {
    const recordedSum = recorded.reduce((total, line) => roundStock(total + line.quantity), 0);
    recorded.unshift({
      warehouseId: MAIN_WAREHOUSE_ID,
      quantity: roundStock(globalQty - transit - recordedSum),
    });
  }
  return recorded;
}

export function getItemWarehouseQuantity(
  item: Item,
  warehouseId: string = MAIN_WAREHOUSE_ID,
  inTransitQuantity = 0,
): number {
  return getItemWarehouseLines(item, inTransitQuantity).find(x => x.warehouseId === warehouseId)?.quantity ?? 0;
}

export function isItemSellableInWarehouse(
  state: Pick<AppState, 'sectorProfile' | 'stockTransfers'>,
  item: Item,
  warehouseId: string,
): boolean {
  if (!item.isActive || !warehouseId) return false;
  if (negativeAllowed(state)) return true;
  const inTransit = getItemInTransitQuantity(state, item.id);
  return getItemWarehouseQuantity(item, warehouseId, inTransit) > 0;
}

function setWarehouseLineQuantity(
  item: Item,
  warehouseId: string,
  value: number,
  inTransitQuantity = 0,
): ExtendedItem {
  const existingLines = getItemWarehouseLines(item, inTransitQuantity);
  const nextVal = roundStock(value);
  const hasEntry = existingLines.some(x => x.warehouseId === warehouseId);
  const nextLines = hasEntry
    ? existingLines.map(x => (x.warehouseId === warehouseId ? { warehouseId, quantity: nextVal } : x))
    : [...existingLines, { warehouseId, quantity: nextVal }];
  return { ...item, stockByWarehouse: nextLines };
}

export function adjustItemWarehouseStock(
  item: Item,
  warehouseId: string,
  delta: number,
  options?: { allowNegative?: boolean; inTransitQuantity?: number },
): { item: Item; actualDelta: number; nextWarehouseQty: number; nextGlobalQty: number } {
  const inTransit = roundStock(Math.max(0, Number(options?.inTransitQuantity) || 0));
  const currentWh = getItemWarehouseQuantity(item, warehouseId, inTransit);
  const rawNextWh = roundStock(currentWh + delta);
  const nextWh = options?.allowNegative ? rawNextWh : Math.max(0, rawNextWh);
  const actualDelta = roundStock(nextWh - currentWh);
  const nextGlobal = roundStock((Number(item.stockQuantity) || 0) + actualDelta);
  const updated = setWarehouseLineQuantity(item, warehouseId, nextWh, inTransit);
  return {
    item: { ...updated, stockQuantity: nextGlobal },
    actualDelta,
    nextWarehouseQty: nextWh,
    nextGlobalQty: nextGlobal,
  };
}

export function assertInventoryConservation(
  state: Pick<AppState, 'items' | 'stockTransfers'>,
): Array<{ itemId: string; globalQty: number; warehouseSum: number; inTransit: number; diff: number }> {
  const discrepancies: Array<{ itemId: string; globalQty: number; warehouseSum: number; inTransit: number; diff: number }> = [];
  for (const item of state.items ?? []) {
    const inTransit = getItemInTransitQuantity(state, item.id);
    const whLines = getItemWarehouseLines(item, inTransit);
    const warehouseSum = roundStock(whLines.reduce((sum, l) => roundStock(sum + l.quantity), 0));
    const globalQty = roundStock(Number(item.stockQuantity) || 0);
    const diff = roundStock(warehouseSum + inTransit - globalQty);
    if (Math.abs(diff) > 1e-6) {
      discrepancies.push({ itemId: item.id, globalQty, warehouseSum, inTransit, diff });
    }
  }
  return discrepancies;
}

function resolveActorInfo(
  state: Pick<AppState, 'users'>,
  actor?: WarehouseActor,
): { actorId?: string; role?: string; isActive: boolean } {
  if (!actor) return { isActive: true };
  if (typeof actor === 'string') {
    const found = (state.users ?? []).find(u => u.id === actor);
    return {
      actorId: actor,
      role: found?.role,
      isActive: found ? found.isActive !== false : true,
    };
  }
  return {
    actorId: actor.id,
    role: actor.role,
    isActive: actor.isActive !== false,
  };
}

export function getActiveWarehouses(
  state: Pick<AppState, 'warehouses' | 'activeBranchId'>,
  branchId?: string,
): Warehouse[] {
  const catalog = state.warehouses?.length ? state.warehouses : getDefaultWarehouses();
  return catalog.filter(w => w.isActive && (!branchId || !w.branchId || w.branchId === branchId));
}

export function getAuthorizedWarehouses(
  state: Pick<AppState, 'warehouses' | 'warehouseMemberships' | 'branches' | 'branchMemberships' | 'activeBranchId' | 'users'>,
  actor?: WarehouseActor,
  branchId?: string,
): Warehouse[] {
  const info = resolveActorInfo(state, actor);
  if (!info.isActive) return [];

  const active = getActiveWarehouses(state, branchId);
  if (!active.length) return [];

  const branchMemberships = state.branchMemberships ?? [];
  if (branchId && branchMemberships.length > 0 && info.role !== 'owner') {
    const hasBranch = Boolean(
      info.actorId && branchMemberships.some(m => m.branchId === branchId && m.userId === info.actorId && m.isActive),
    );
    if (!hasBranch) return [];
  }

  const warehouseMemberships = state.warehouseMemberships ?? [];
  if (warehouseMemberships.length === 0 || info.role === 'owner') {
    return active;
  }

  if (!info.actorId) return [];
  return active.filter(w =>
    warehouseMemberships.some(
      m => m.userId === info.actorId
        && m.warehouseId === w.id
        && m.isActive
        && (!branchId || !m.branchId || m.branchId === branchId),
    ),
  );
}

export function hasWarehouseAccess(
  state: Pick<AppState, 'warehouses' | 'warehouseMemberships' | 'branches' | 'branchMemberships' | 'activeBranchId' | 'users'>,
  warehouseId: string | undefined,
  actor?: WarehouseActor,
  branchId?: string,
): boolean {
  if (!warehouseId) return false;
  return getAuthorizedWarehouses(state, actor, branchId).some(w => w.id === warehouseId);
}

export function resolveDocumentWarehouse(
  state: Pick<AppState, 'warehouses' | 'warehouseMemberships' | 'branches' | 'branchMemberships' | 'activeBranchId' | 'users'>,
  requestedWarehouseId?: string,
  actor?: WarehouseActor,
  branchId?: string,
): string | null {
  const authorized = getAuthorizedWarehouses(state, actor, branchId);
  if (authorized.length === 0) return null;

  if (requestedWarehouseId) {
    return authorized.some(w => w.id === requestedWarehouseId) ? requestedWarehouseId : null;
  }

  if (authorized.length === 1) {
    return authorized[0].id;
  }

  // Multiple authorized warehouses: when explicit memberships exist, require an explicit warehouseId;
  // for legacy/unconfigured single-store setups without warehouseMemberships, fall back to main if active & authorized.
  if ((state.warehouseMemberships?.length ?? 0) > 0) {
    return null;
  }
  return authorized.some(w => w.id === MAIN_WAREHOUSE_ID) ? MAIN_WAREHOUSE_ID : null;
}

export function resolveLegacyReversalWarehouse(
  state: Pick<AppState, 'warehouses' | 'warehouseMemberships' | 'branches' | 'branchMemberships' | 'activeBranchId' | 'users'>,
  originalWarehouseId: string | undefined,
  requestedWarehouseId: string | undefined,
  actor?: WarehouseActor,
  branchId?: string,
): string | null {
  if (originalWarehouseId) {
    if (requestedWarehouseId && requestedWarehouseId !== originalWarehouseId) return null;
    return hasWarehouseAccess(state, originalWarehouseId, actor, branchId) ? originalWarehouseId : null;
  }

  if (requestedWarehouseId) {
    return hasWarehouseAccess(state, requestedWarehouseId, actor, branchId) ? requestedWarehouseId : null;
  }

  // Legacy invoice without warehouseId: safe to assume main only when main is the sole active warehouse.
  const active = getActiveWarehouses(state, branchId);
  if (active.length === 1 && active[0].id === MAIN_WAREHOUSE_ID) {
    return hasWarehouseAccess(state, MAIN_WAREHOUSE_ID, actor, branchId) ? MAIN_WAREHOUSE_ID : null;
  }
  return null;
}

function quantity(state: Pick<AppState, 'stockTransfers'>, item: Item, warehouseId: string): number {
  return getItemWarehouseQuantity(item, warehouseId, getItemInTransitQuantity(state, item.id));
}

function audit(state: AppState, action: string, entityType: string, entityId: string, description: string, createdBy: string): AppState {
  const entry: AuditLogEntry = { id: generateId('audit'), action, entityType, entityId, description, createdAt: stamp(), createdBy };
  return { ...state, auditLogs: [entry, ...(state.auditLogs ?? [])].slice(0, 1000) };
}

function assertTransfer(
  state: AppState,
  transfer: Pick<StockTransfer, 'fromWarehouseId' | 'toWarehouseId' | 'items' | 'branchId'>,
  actor?: WarehouseActor,
  accessMode: 'either' | 'from' | 'to' | 'both' = 'either',
) {
  if (transfer.fromWarehouseId === transfer.toWarehouseId) throw new Error('Source and destination warehouses must differ.');
  const warehouses = state.warehouses ?? getDefaultWarehouses();
  if (![transfer.fromWarehouseId, transfer.toWarehouseId].every(id => warehouses.some(w => w.id === id && w.isActive))) {
    throw new Error('Transfer warehouse is missing or inactive.');
  }
  if (actor) {
    const canFrom = hasWarehouseAccess(state, transfer.fromWarehouseId, actor, transfer.branchId ?? state.activeBranchId);
    const canTo = hasWarehouseAccess(state, transfer.toWarehouseId, actor, transfer.branchId ?? state.activeBranchId);
    if (accessMode === 'from' && !canFrom) throw new Error('Actor lacks permission for source warehouse.');
    if (accessMode === 'to' && !canTo) throw new Error('Actor lacks permission for destination warehouse.');
    if (accessMode === 'both' && (!canFrom || !canTo)) throw new Error('Actor lacks permission for transfer warehouses.');
    if (accessMode === 'either' && !canFrom && !canTo) throw new Error('Actor lacks permission for transfer warehouses.');
  }
  if (!transfer.items.length) throw new Error('A transfer needs items.');
  const ids = new Set<string>();
  for (const line of transfer.items) {
    positive(line.quantity, 'Transfer quantity');
    if (ids.has(line.itemId)) throw new Error('Duplicate transfer item.');
    ids.add(line.itemId);
    const item = state.items.find(x => x.id === line.itemId);
    if (!item) throw new Error(`Unknown transfer item: ${line.itemId}`);
    if (!negativeAllowed(state) && quantity(state, item, transfer.fromWarehouseId) + 1e-6 < roundStock(line.quantity)) {
      throw new Error(`Insufficient stock for ${item.name}.`);
    }
  }
}

function replaceTransfer(state: AppState, record: StockTransfer): AppState {
  if (!(state.stockTransfers ?? []).some(x => x.id === record.id)) throw new Error('Transfer not found.');
  return { ...state, stockTransfers: (state.stockTransfers ?? []).map(x => (x.id === record.id ? record : x)) };
}

export function createStockTransfer(
  state: AppState,
  input: Omit<StockTransfer, 'id' | 'transferNumber' | 'createdAt' | 'status'>,
  actor?: WarehouseActor,
) {
  assertTransfer(state, input, actor, 'from');
  const transferRecord: StockTransfer = {
    ...input,
    id: generateId('trf'),
    transferNumber: `TRF-${Date.now().toString().slice(-6)}`,
    createdAt: stamp(),
    status: 'draft',
    items: input.items.map(x => ({ ...x, quantity: roundStock(x.quantity), receivedQuantity: 0 })),
  };
  return {
    updatedState: audit(
      { ...state, stockTransfers: [...(state.stockTransfers ?? []), transferRecord] },
      'CREATE_DRAFT',
      'stock_transfer',
      transferRecord.id,
      `Created ${transferRecord.transferNumber} (${transferRecord.fromWarehouseId} -> ${transferRecord.toWarehouseId}).`,
      input.createdBy,
    ),
    transferRecord,
  };
}

export function approveStockTransfer(state: AppState, transferId: string, approvedBy: string, actor?: WarehouseActor) {
  const transfer = (state.stockTransfers ?? []).find(x => x.id === transferId);
  if (!transfer || statusOf(transfer) !== 'draft') throw new Error('Only draft transfers can be approved.');
  assertTransfer(state, transfer, actor, 'either');
  const transferRecord: StockTransfer = { ...transfer, status: 'approved', approvedAt: stamp(), approvedBy };
  return {
    updatedState: audit(replaceTransfer(state, transferRecord), 'APPROVE', 'stock_transfer', transferId, `Approved ${transfer.transferNumber}.`, approvedBy),
    transferRecord,
  };
}

export function dispatchStockTransfer(state: AppState, transferId: string, dispatchedBy: string, actor?: WarehouseActor) {
  const transfer = (state.stockTransfers ?? []).find(x => x.id === transferId);
  if (!transfer || statusOf(transfer) !== 'approved') throw new Error('Only approved transfers can be dispatched.');
  assertTransfer(state, transfer, actor, 'from');
  const items = state.items.map(item => {
    const line = transfer.items.find(x => x.itemId === item.id);
    if (!line) return item;
    const inTransit = getItemInTransitQuantity(state, item.id);
    const currentFrom = getItemWarehouseQuantity(item, transfer.fromWarehouseId, inTransit);
    return setWarehouseLineQuantity(item, transfer.fromWarehouseId, roundStock(currentFrom - line.quantity), inTransit);
  });
  const transferRecord: StockTransfer = { ...transfer, status: 'in_transit', dispatchedAt: stamp() };
  return {
    updatedState: audit(replaceTransfer({ ...state, items }, transferRecord), 'DISPATCH', 'stock_transfer', transferId, `Dispatched ${transfer.transferNumber}.`, dispatchedBy),
    transferRecord,
  };
}

export function receiveStockTransfer(
  state: AppState,
  transferId: string,
  received: Array<{ itemId: string; quantity: number }>,
  receivedBy: string,
  actor?: WarehouseActor,
) {
  const transfer = (state.stockTransfers ?? []).find(x => x.id === transferId);
  if (!transfer || !['in_transit', 'partially_received'].includes(statusOf(transfer))) {
    throw new Error('Only dispatched transfers can be received.');
  }
  if (actor && !hasWarehouseAccess(state, transfer.toWarehouseId, actor, transfer.branchId ?? state.activeBranchId)) {
    throw new Error('Actor lacks permission for destination warehouse.');
  }
  if (!received.length) throw new Error('Received items are required.');
  const amounts = new Map<string, number>();
  for (const line of received) {
    positive(line.quantity, 'Received quantity');
    if (amounts.has(line.itemId)) throw new Error('Duplicate received item.');
    amounts.set(line.itemId, roundStock(line.quantity));
  }
  for (const id of amounts.keys()) {
    if (!transfer.items.some(x => x.itemId === id)) throw new Error('Received item is not on transfer.');
  }
  const items = transfer.items.map(line => {
    const add = amounts.get(line.itemId) ?? 0;
    const remaining = roundStock(line.quantity - (line.receivedQuantity ?? 0));
    if (add > remaining + 1e-6) throw new Error('Received quantity exceeds dispatched remainder.');
    return { ...line, receivedQuantity: roundStock((line.receivedQuantity ?? 0) + add) };
  });
  const done = items.every(line => Math.abs((line.receivedQuantity ?? 0) - line.quantity) <= 1e-6);
  const transferRecord: StockTransfer = {
    ...transfer,
    items,
    status: done ? 'posted' : 'partially_received',
    receivedAt: done ? stamp() : transfer.receivedAt,
    receivedBy,
  };
  const updatedItems = state.items.map(item => {
    const add = amounts.get(item.id);
    if (!add) return item;
    const inTransit = getItemInTransitQuantity(state, item.id);
    const currentTo = getItemWarehouseQuantity(item, transfer.toWarehouseId, inTransit);
    return setWarehouseLineQuantity(item, transfer.toWarehouseId, roundStock(currentTo + add), inTransit);
  });
  return {
    updatedState: audit(
      replaceTransfer({ ...state, items: updatedItems }, transferRecord),
      done ? 'RECEIVE_POST' : 'RECEIVE_PARTIAL',
      'stock_transfer',
      transferId,
      `${done ? 'Completed' : 'Partially received'} ${transfer.transferNumber}.`,
      receivedBy,
    ),
    transferRecord,
  };
}

export function cancelStockTransfer(state: AppState, transferId: string, cancelledBy: string, actor?: WarehouseActor) {
  const transfer = (state.stockTransfers ?? []).find(x => x.id === transferId);
  if (!transfer || !['draft', 'approved'].includes(statusOf(transfer))) {
    throw new Error('Only draft or approved transfers can be cancelled.');
  }
  if (actor) {
    const canFrom = hasWarehouseAccess(state, transfer.fromWarehouseId, actor, transfer.branchId ?? state.activeBranchId);
    const canTo = hasWarehouseAccess(state, transfer.toWarehouseId, actor, transfer.branchId ?? state.activeBranchId);
    if (!canFrom && !canTo) throw new Error('Actor lacks permission to cancel this transfer.');
  }
  const transferRecord: StockTransfer = { ...transfer, status: 'cancelled' };
  return {
    updatedState: audit(replaceTransfer(state, transferRecord), 'CANCEL', 'stock_transfer', transferId, `Cancelled ${transfer.transferNumber}.`, cancelledBy),
    transferRecord,
  };
}

/** Compatibility helper for integrations requiring an immediately posted transfer. */
export function processStockTransfer(state: AppState, input: Omit<StockTransfer, 'id' | 'transferNumber' | 'createdAt'>) {
  let next = createStockTransfer(state, input);
  next = approveStockTransfer(next.updatedState, next.transferRecord.id, input.createdBy);
  next = dispatchStockTransfer(next.updatedState, next.transferRecord.id, input.createdBy);
  return receiveStockTransfer(
    next.updatedState,
    next.transferRecord.id,
    input.items.map(x => ({ itemId: x.itemId, quantity: x.quantity })),
    input.createdBy,
  );
}

export function inspectStockCountDrift(state: AppState, countId: string): StockCountDriftReport {
  const data = state as WarehouseState;
  const count = (data.stockCounts ?? []).find(x => x.id === countId);
  if (!count) throw new Error('Stock count not found.');
  const lines: StockCountLineDrift[] = count.lines.map(line => {
    const item = state.items.find(i => i.id === line.itemId);
    const inTransit = item ? getItemInTransitQuantity(state, item.id) : 0;
    const currentQuantity = item ? getItemWarehouseQuantity(item, count.warehouseId, inTransit) : 0;
    const expectedQuantity = roundStock(line.expectedQuantity);
    const countedQuantity = roundStock(line.countedQuantity);
    const movementDelta = roundStock(currentQuantity - expectedQuantity);
    const originalVariance = roundStock(countedQuantity - expectedQuantity);
    const hasMoved = !item || Math.abs(movementDelta) > 1e-6;
    return {
      itemId: line.itemId,
      expectedQuantity,
      countedQuantity,
      currentQuantity,
      movementDelta,
      originalVariance,
      hasMoved,
    };
  });
  return {
    countId: count.id,
    warehouseId: count.warehouseId,
    hasDrift: lines.some(l => l.hasMoved),
    lines,
  };
}

export function createStockCount(
  state: AppState,
  input: Omit<StockCount, 'id' | 'countNumber' | 'createdAt' | 'status'>,
  actor?: WarehouseActor,
) {
  if (!(state.warehouses ?? getDefaultWarehouses()).some(w => w.id === input.warehouseId && w.isActive)) {
    throw new Error('Count warehouse is missing or inactive.');
  }
  if (actor && !hasWarehouseAccess(state, input.warehouseId, actor, input.branchId ?? state.activeBranchId)) {
    throw new Error('Actor lacks permission for count warehouse.');
  }
  if (!input.lines.length) throw new Error('A count needs lines.');
  const seen = new Set<string>();
  const countLines: StockCountLine[] = input.lines.map(line => {
    if (seen.has(line.itemId)) throw new Error('Duplicate count item.');
    seen.add(line.itemId);
    const item = state.items.find(x => x.id === line.itemId);
    if (!item) throw new Error(`Unknown count item: ${line.itemId}`);
    if (!Number.isFinite(line.countedQuantity) || line.countedQuantity < 0) {
      throw new Error('Counted quantity cannot be negative.');
    }
    const inTransit = getItemInTransitQuantity(state, item.id);
    return {
      ...line,
      expectedQuantity: getItemWarehouseQuantity(item, input.warehouseId, inTransit),
      countedQuantity: roundStock(line.countedQuantity),
      baselineGlobalQuantity: roundStock(Number(item.stockQuantity) || 0),
      baselineInTransitQuantity: inTransit,
    };
  });
  const countRecord: StockCount = {
    ...input,
    lines: countLines,
    id: generateId('cnt'),
    countNumber: `CNT-${Date.now().toString().slice(-6)}`,
    createdAt: stamp(),
    status: 'draft',
  };
  const data = state as WarehouseState;
  const next: WarehouseState = { ...data, stockCounts: [...(data.stockCounts ?? []), countRecord] };
  return {
    updatedState: audit(next, 'CREATE_DRAFT', 'stock_count', countRecord.id, `Created ${countRecord.countNumber} (${countRecord.warehouseId}).`, input.createdBy),
    countRecord,
  };
}

export function approveStockCount(state: AppState, countId: string, approvedBy: string, actor?: WarehouseActor) {
  const data = state as WarehouseState;
  const count = (data.stockCounts ?? []).find(x => x.id === countId);
  if (!count || count.status !== 'draft') throw new Error('Only draft counts can be approved.');
  if (actor && !hasWarehouseAccess(state, count.warehouseId, actor, count.branchId ?? state.activeBranchId)) {
    throw new Error('Actor lacks permission for count warehouse.');
  }
  const countRecord: StockCount = { ...count, status: 'approved', approvedAt: stamp(), approvedBy };
  const next: WarehouseState = { ...data, stockCounts: (data.stockCounts ?? []).map(x => (x.id === countId ? countRecord : x)) };
  return {
    updatedState: audit(next, 'APPROVE', 'stock_count', countId, `Approved ${count.countNumber}.`, approvedBy),
    countRecord,
  };
}

export function cancelStockCount(
  state: AppState,
  countId: string,
  cancelledBy: string,
  reason?: string,
  actor?: WarehouseActor,
) {
  const data = state as WarehouseState;
  const count = (data.stockCounts ?? []).find(x => x.id === countId);
  if (!count || !['draft', 'approved'].includes(count.status)) {
    throw new Error('Only draft or approved counts can be cancelled.');
  }
  if (actor && !hasWarehouseAccess(state, count.warehouseId, actor, count.branchId ?? state.activeBranchId)) {
    throw new Error('Actor lacks permission for count warehouse.');
  }
  const countRecord: StockCount = {
    ...count,
    status: 'cancelled',
    cancelledAt: stamp(),
    cancelledBy,
    notes: reason ? `${count.notes ? `${count.notes} | ` : ''}${reason}` : count.notes,
  };
  const next: WarehouseState = { ...data, stockCounts: (data.stockCounts ?? []).map(x => (x.id === countId ? countRecord : x)) };
  return {
    updatedState: audit(next, 'CANCEL', 'stock_count', countId, `Cancelled ${count.countNumber}${reason ? `: ${reason}` : ''}.`, cancelledBy),
    countRecord,
  };
}

export function recountStockCount(
  state: AppState,
  countId: string,
  lines: Array<{ itemId: string; countedQuantity: number; reason?: string }>,
  createdBy: string,
  notes?: string,
  actor?: WarehouseActor,
) {
  const data = state as WarehouseState;
  const stale = (data.stockCounts ?? []).find(x => x.id === countId);
  if (!stale || !['draft', 'approved'].includes(stale.status)) {
    throw new Error('Only draft or approved counts can be recounted.');
  }
  const cancelled = cancelStockCount(state, countId, createdBy, 'Superseded by recount', actor);
  const created = createStockCount(
    cancelled.updatedState,
    {
      warehouseId: stale.warehouseId,
      branchId: stale.branchId,
      lines: lines.map(l => ({ itemId: l.itemId, expectedQuantity: 0, countedQuantity: l.countedQuantity, reason: l.reason })),
      notes: notes || stale.notes,
      date: businessDay(state, undefined, stale.branchId),
      createdBy,
      createdById: typeof actor === 'object' && actor ? actor.id : typeof actor === 'string' ? actor : stale.createdById,
      recountsId: stale.id,
    },
    actor,
  );
  return created;
}

export function reconcileStockCount(
  state: AppState,
  countId: string,
  lines: Array<{ itemId: string; countedQuantity: number; reason?: string }>,
  reconciledBy: string,
  reason: string,
  actor?: WarehouseActor,
) {
  const cleanReason = reason.trim();
  if (!cleanReason) throw new Error('Reconciliation reason is required.');
  const data = state as WarehouseState;
  const count = (data.stockCounts ?? []).find(x => x.id === countId);
  if (!count || !['draft', 'approved'].includes(count.status)) {
    throw new Error('Only draft or approved counts can be reconciled.');
  }
  if (actor && !hasWarehouseAccess(state, count.warehouseId, actor, count.branchId ?? state.activeBranchId)) {
    throw new Error('Actor lacks permission for count warehouse.');
  }
  const seen = new Set<string>();
  const reconciledLines: StockCountLine[] = lines.map(line => {
    if (seen.has(line.itemId)) throw new Error('Duplicate count item.');
    seen.add(line.itemId);
    const item = state.items.find(x => x.id === line.itemId);
    if (!item) throw new Error(`Unknown count item: ${line.itemId}`);
    if (!Number.isFinite(line.countedQuantity) || line.countedQuantity < 0) {
      throw new Error('Counted quantity cannot be negative.');
    }
    const inTransit = getItemInTransitQuantity(state, item.id);
    return {
      itemId: line.itemId,
      expectedQuantity: getItemWarehouseQuantity(item, count.warehouseId, inTransit),
      countedQuantity: roundStock(line.countedQuantity),
      reason: line.reason,
      baselineGlobalQuantity: roundStock(Number(item.stockQuantity) || 0),
      baselineInTransitQuantity: inTransit,
    };
  });
  const countRecord: StockCount = {
    ...count,
    lines: reconciledLines,
    status: 'draft',
    approvedAt: undefined,
    approvedBy: undefined,
    reconciliationReason: cleanReason,
    reconciledAt: stamp(),
    reconciledBy,
  };
  const next: WarehouseState = { ...data, stockCounts: (data.stockCounts ?? []).map(x => (x.id === countId ? countRecord : x)) };
  return {
    updatedState: audit(next, 'RECONCILE', 'stock_count', countId, `Reconciled ${count.countNumber}: ${cleanReason}`, reconciledBy),
    countRecord,
  };
}

export function postStockCount(state: AppState, countId: string, postedBy: string, actor?: WarehouseActor) {
  const data = state as WarehouseState;
  const count = (data.stockCounts ?? []).find(x => x.id === countId);
  if (!count || count.status !== 'approved') throw new Error('Only approved counts can be posted.');
  if (actor && !hasWarehouseAccess(state, count.warehouseId, actor, count.branchId ?? state.activeBranchId)) {
    throw new Error('Actor lacks permission for count warehouse.');
  }
  if ((state.journalEntries ?? []).some(j => j.sourceId === `stock-count:${count.id}`)) {
    throw new Error(`Stock count ${count.countNumber} journal entry already posted.`);
  }

  // W02: halt posting if any counted line moved in this warehouse after count creation.
  const drift = inspectStockCountDrift(state, countId);
  if (drift.hasDrift) {
    const moved = drift.lines
      .filter(l => l.hasMoved)
      .map(l => `${l.itemId} (expected ${l.expectedQuantity}, current ${l.currentQuantity})`)
      .join(', ');
    throw new Error(`Stock moved since ${count.countNumber} was captured: ${moved}. Recount or reconcile before posting.`);
  }

  let totalVarianceValue = 0;
  const items = state.items.map(item => {
    const line = count.lines.find(x => x.itemId === item.id);
    if (!line) return item;
    const inTransit = getItemInTransitQuantity(state, item.id);
    const delta = roundStock(line.countedQuantity - line.expectedQuantity);
    const global = roundStock((Number(item.stockQuantity) || 0) + delta);
    if (!negativeAllowed(state) && (line.countedQuantity < 0 || global < 0)) {
      throw new Error(`Count would make ${item.name} negative.`);
    }
    const unitCost = Number.isFinite(Number(item.averageCost)) ? Number(item.averageCost) : Math.max(0, Number(item.purchasePrice) || 0);
    totalVarianceValue = Math.round((totalVarianceValue + delta * unitCost) * 100) / 100;
    const adjusted = adjustItemWarehouseStock(item, count.warehouseId, delta, {
      allowNegative: negativeAllowed(state),
      inTransitQuantity: inTransit,
    });
    return adjusted.item;
  });

  const countRecord: StockCount = { ...count, status: 'posted', postedAt: stamp(), postedBy };
  let next: AppState = { ...data, items };
  (next as WarehouseState).stockCounts = (data.stockCounts ?? []).map(x => (x.id === countId ? countRecord : x));
  if (totalVarianceValue !== 0) {
    const absVal = Math.abs(totalVarianceValue);
    next = postJournalEntry(next, {
      sourceType: 'adjustment',
      sourceId: `stock-count:${count.id}`,
      description: `Stock Count Variance — ${count.countNumber} (${count.warehouseId})`,
      branchId: count.branchId,
      date: businessDay(state, countRecord.postedAt, count.branchId),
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
  return {
    updatedState: audit(next, 'POST', 'stock_count', countId, `Posted ${count.countNumber} (${count.warehouseId}).`, postedBy),
    countRecord,
  };
}

export function getReplenishmentRequests(state: AppState, warehouseId = MAIN_WAREHOUSE_ID): ReplenishmentRequest[] {
  return state.items
    .filter(item => item.isActive && quantity(state, item, warehouseId) <= item.minStockLevel)
    .map(item => {
      const availableQuantity = quantity(state, item, warehouseId);
      return {
        warehouseId,
        itemId: item.id,
        availableQuantity,
        minStockLevel: item.minStockLevel,
        suggestedQuantity: Math.max(0, roundStock(item.minStockLevel - availableQuantity)),
      };
    });
}

export function processBundleAssembly(state: AppState, params: Omit<BundleAssembly, 'id' | 'createdAt'>) {
  positive(params.assemblyQuantity, 'Assembly quantity');
  const assembling = params.type === 'assemble';
  const targetWarehouse = params.warehouseId || MAIN_WAREHOUSE_ID;
  let totalComponentCost = 0;
  for (const line of params.components) {
    positive(line.totalQuantity, 'Component quantity');
    const item = state.items.find(x => x.id === line.itemId);
    if (!item) throw new Error(`Unknown component: ${line.itemId}`);
    if (assembling && !negativeAllowed(state) && quantity(state, item, targetWarehouse) + 1e-6 < line.totalQuantity) {
      throw new Error(`Insufficient stock for ${item.name}.`);
    }
    const unitCost = Number.isFinite(Number(item.averageCost)) ? Number(item.averageCost) : Math.max(0, Number(item.purchasePrice) || 0);
    totalComponentCost += line.totalQuantity * unitCost;
  }
  const unitAssemblyCost = Math.round((totalComponentCost / params.assemblyQuantity) * 100) / 100;
  const assemblyRecord: BundleAssembly = { ...params, id: generateId('asm'), createdAt: stamp() };
  const items = state.items.map(item => {
    const inTransit = getItemInTransitQuantity(state, item.id);
    if (item.id === params.parentItemId) {
      const parentDelta = assembling ? params.assemblyQuantity : -params.assemblyQuantity;
      const currentWhQty = getItemWarehouseQuantity(item, targetWarehouse, inTransit);
      const nextWhQty = roundStock(currentWhQty + parentDelta);
      const nextGlobal = roundStock((Number(item.stockQuantity) || 0) + parentDelta);
      if (!negativeAllowed(state) && (nextWhQty < 0 || nextGlobal < 0)) {
        throw new Error(`Insufficient stock for ${item.name}.`);
      }
      const oldQty = Math.max(0, item.stockQuantity);
      const oldCost = Number.isFinite(Number(item.averageCost)) ? Number(item.averageCost) : Math.max(0, Number(item.purchasePrice) || 0);
      const nextAvgCost = assembling && nextGlobal > 0
        ? Math.round((((oldQty * oldCost) + totalComponentCost) / nextGlobal) * 100) / 100
        : (oldCost || unitAssemblyCost);
      return {
        ...adjustItemWarehouseStock(item, targetWarehouse, parentDelta, { allowNegative: negativeAllowed(state), inTransitQuantity: inTransit }).item,
        averageCost: nextAvgCost,
      };
    }
    const line = params.components.find(x => x.itemId === item.id);
    if (!line) return item;
    const compDelta = assembling ? -line.totalQuantity : line.totalQuantity;
    return adjustItemWarehouseStock(item, targetWarehouse, compDelta, { allowNegative: negativeAllowed(state), inTransitQuantity: inTransit }).item;
  });
  return {
    updatedState: { ...state, items, bundleAssemblies: [...(state.bundleAssemblies ?? []), assemblyRecord] },
    assemblyRecord,
  };
}
