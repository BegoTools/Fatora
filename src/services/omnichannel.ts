/**
 * Pure omnichannel order and inventory reservation model.
 *
 * The caller owns persistence and must atomically replace the returned state.
 * `expectedInventoryVersion` is provided for stores that use optimistic locking:
 * do not accept a reservation result if its version is no longer current.
 */

export type OrderChannel = 'api' | 'whatsapp';
export type FulfillmentMethod = 'shipping' | 'branch_pickup';
export type OrderStatus =
  | 'awaiting_payment'
  | 'paid'
  | 'payment_failed'
  | 'cancelled'
  | 'shipped'
  | 'ready_for_pickup'
  | 'picked_up';

export interface OmnichannelLine {
  itemId: string;
  quantity: number;
}

export interface OmnichannelOrder {
  id: string;
  externalOrderId: string;
  channel: OrderChannel;
  fulfillment: FulfillmentMethod;
  branchId?: string;
  lines: OmnichannelLine[];
  status: OrderStatus;
  reserved: boolean;
  createdAt: string;
  updatedAt: string;
  trackingNumber?: string;
}

export interface Reservation {
  orderId: string;
  itemId: string;
  quantity: number;
}

type OperationName = 'create' | 'reserve' | 'pay' | 'payment_failed' | 'cancel' | 'ship' | 'ready_for_pickup' | 'pickup';
interface ProcessedOperation { orderId: string; operation: OperationName; }

export interface OmnichannelState {
  inventory: Record<string, number>;
  orders: OmnichannelOrder[];
  reservations: Reservation[];
  /** Incremented on every inventory-affecting transition. */
  inventoryVersion: number;
  /** One external key is accepted exactly once, across all operations. */
  processedOperations: Record<string, ProcessedOperation>;
}

export interface OperationResult {
  state: OmnichannelState;
  order: OmnichannelOrder;
  replayed: boolean;
}

export interface CreateOrderInput {
  externalKey: string;
  externalOrderId: string;
  channel: OrderChannel;
  fulfillment: FulfillmentMethod;
  branchId?: string;
  lines: OmnichannelLine[];
  now?: string;
}

export interface ReserveOrderInput {
  externalKey: string;
  orderId: string;
  expectedInventoryVersion?: number;
  now?: string;
}

export interface OrderOperationInput {
  externalKey: string;
  orderId: string;
  now?: string;
}

export interface ShipOrderInput extends OrderOperationInput {
  trackingNumber: string;
}

const activeReservationStatuses = new Set<OrderStatus>(['awaiting_payment', 'paid', 'ready_for_pickup']);
const now = (value?: string) => value ?? new Date().toISOString();

function cloneState(state: OmnichannelState): OmnichannelState {
  return {
    ...state,
    inventory: { ...state.inventory },
    orders: state.orders.map(order => ({ ...order, lines: order.lines.map(line => ({ ...line })) })),
    reservations: state.reservations.map(reservation => ({ ...reservation })),
    processedOperations: { ...state.processedOperations },
  };
}

function requireKey(value: string, label: string) {
  if (!value.trim()) throw new Error(`${label} is required.`);
}

function validateLines(lines: OmnichannelLine[]) {
  if (!lines.length) throw new Error('An order needs at least one line.');
  const ids = new Set<string>();
  for (const line of lines) {
    requireKey(line.itemId, 'Item id');
    if (!Number.isFinite(line.quantity) || line.quantity <= 0) throw new Error('Order quantity must be positive.');
    if (ids.has(line.itemId)) throw new Error('Duplicate order item.');
    ids.add(line.itemId);
  }
}

function getOrder(state: OmnichannelState, orderId: string) {
  const order = state.orders.find(candidate => candidate.id === orderId);
  if (!order) throw new Error('Order not found.');
  return order;
}

function replay(state: OmnichannelState, externalKey: string, operation: OperationName, orderId?: string): OperationResult | undefined {
  const recorded = state.processedOperations[externalKey];
  if (!recorded) return undefined;
  if (recorded.operation !== operation || (orderId && recorded.orderId !== orderId)) throw new Error('Idempotency key was already used by another operation.');
  return { state, order: getOrder(state, recorded.orderId), replayed: true };
}

function markOperation(state: OmnichannelState, externalKey: string, orderId: string, operation: OperationName) {
  state.processedOperations[externalKey] = { orderId, operation };
}

function replaceOrder(state: OmnichannelState, order: OmnichannelOrder) {
  state.orders = state.orders.map(candidate => candidate.id === order.id ? order : candidate);
}

function releaseReservations(state: OmnichannelState, orderId: string) {
  state.reservations = state.reservations.filter(reservation => reservation.orderId !== orderId);
}

function reservedByOthers(state: OmnichannelState, itemId: string, orderId: string) {
  return state.reservations
    .filter(reservation => reservation.itemId === itemId && reservation.orderId !== orderId)
    .reduce((total, reservation) => total + reservation.quantity, 0);
}

function requiresReservation(order: OmnichannelOrder) {
  return activeReservationStatuses.has(order.status) && !order.reserved;
}

export function createOmnichannelState(inventory: Record<string, number> = {}): OmnichannelState {
  for (const quantity of Object.values(inventory)) if (!Number.isFinite(quantity) || quantity < 0) throw new Error('Inventory quantities must be non-negative.');
  return { inventory: { ...inventory }, orders: [], reservations: [], inventoryVersion: 0, processedOperations: {} };
}

export function createOrder(state: OmnichannelState, input: CreateOrderInput): OperationResult {
  requireKey(input.externalKey, 'External key'); requireKey(input.externalOrderId, 'External order id'); validateLines(input.lines);
  if (input.fulfillment === 'branch_pickup' && !input.branchId?.trim()) throw new Error('A branch-pickup order requires a branch.');
  const prior = replay(state, input.externalKey, 'create');
  if (prior) return prior;
  if (state.orders.some(order => order.externalOrderId === input.externalOrderId)) throw new Error('External order id already exists.');
  const timestamp = now(input.now);
  const order: OmnichannelOrder = {
    id: `oc-${state.orders.length + 1}`, externalOrderId: input.externalOrderId, channel: input.channel,
    fulfillment: input.fulfillment, branchId: input.branchId, lines: input.lines.map(line => ({ ...line })),
    status: 'awaiting_payment', reserved: false, createdAt: timestamp, updatedAt: timestamp,
  };
  const next = cloneState(state); next.orders.push(order); markOperation(next, input.externalKey, order.id, 'create');
  return { state: next, order, replayed: false };
}

/** Reserve stock atomically with the state replacement. It never sells stock reserved by another order. */
export function reserveOrder(state: OmnichannelState, input: ReserveOrderInput, allowNegativeStock = false): OperationResult {
  requireKey(input.externalKey, 'External key'); const prior = replay(state, input.externalKey, 'reserve', input.orderId); if (prior) return prior;
  if (input.expectedInventoryVersion !== undefined && input.expectedInventoryVersion !== state.inventoryVersion) throw new Error('Inventory version conflict. Reload before reserving.');
  const order = getOrder(state, input.orderId);
  if (!requiresReservation(order)) throw new Error(order.reserved ? 'Order is already reserved.' : 'Order cannot be reserved in its current status.');
  for (const line of order.lines) {
    const onHand = state.inventory[line.itemId] ?? 0;
    if (!allowNegativeStock && onHand - reservedByOthers(state, line.itemId, order.id) < line.quantity) throw new Error(`Insufficient available stock for ${line.itemId}.`);
  }
  const next = cloneState(state); const timestamp = now(input.now);
  const reservedOrder = { ...order, reserved: true, updatedAt: timestamp };
  replaceOrder(next, reservedOrder);
  next.reservations.push(...order.lines.map(line => ({ orderId: order.id, itemId: line.itemId, quantity: line.quantity })));
  next.inventoryVersion += 1; markOperation(next, input.externalKey, order.id, 'reserve');
  return { state: next, order: reservedOrder, replayed: false };
}

export function confirmPayment(state: OmnichannelState, input: OrderOperationInput): OperationResult {
  requireKey(input.externalKey, 'External key'); const prior = replay(state, input.externalKey, 'pay', input.orderId); if (prior) return prior;
  const order = getOrder(state, input.orderId); if (order.status !== 'awaiting_payment' || !order.reserved) throw new Error('Only reserved awaiting-payment orders can be paid.');
  const next = cloneState(state); const paid = { ...order, status: 'paid' as const, updatedAt: now(input.now) }; replaceOrder(next, paid); markOperation(next, input.externalKey, order.id, 'pay');
  return { state: next, order: paid, replayed: false };
}

function terminateOrder(state: OmnichannelState, input: OrderOperationInput, status: 'payment_failed' | 'cancelled'): OperationResult {
  const operation: OperationName = status === 'payment_failed' ? 'payment_failed' : 'cancel';
  requireKey(input.externalKey, 'External key'); const prior = replay(state, input.externalKey, operation, input.orderId); if (prior) return prior;
  const order = getOrder(state, input.orderId);
  // Paid orders require an explicit refund workflow.  A cancellation or a late
  // payment-failure webhook must never silently discard a captured payment.
  if (order.status !== 'awaiting_payment') throw new Error('Only awaiting-payment orders can be cancelled.');
  const next = cloneState(state); const terminated = { ...order, status, reserved: false, updatedAt: now(input.now) };
  replaceOrder(next, terminated); releaseReservations(next, order.id); next.inventoryVersion += 1; markOperation(next, input.externalKey, order.id, operation);
  return { state: next, order: terminated, replayed: false };
}

export function failPayment(state: OmnichannelState, input: OrderOperationInput) { return terminateOrder(state, input, 'payment_failed'); }
export function cancelOrder(state: OmnichannelState, input: OrderOperationInput) { return terminateOrder(state, input, 'cancelled'); }

function fulfill(state: OmnichannelState, input: OrderOperationInput, status: 'shipped' | 'picked_up', trackingNumber?: string): OperationResult {
  const operation: OperationName = status === 'shipped' ? 'ship' : 'pickup';
  requireKey(input.externalKey, 'External key'); const prior = replay(state, input.externalKey, operation, input.orderId); if (prior) return prior;
  const order = getOrder(state, input.orderId);
  const permitted = status === 'shipped' ? order.fulfillment === 'shipping' && order.status === 'paid' : order.fulfillment === 'branch_pickup' && order.status === 'ready_for_pickup';
  if (!permitted || !order.reserved) throw new Error('Order cannot be fulfilled in its current status.');
  const next = cloneState(state);
  for (const line of order.lines) next.inventory[line.itemId] = (next.inventory[line.itemId] ?? 0) - line.quantity;
  const fulfilled = { ...order, status, reserved: false, updatedAt: now(input.now), ...(trackingNumber ? { trackingNumber } : {}) };
  replaceOrder(next, fulfilled); releaseReservations(next, order.id); next.inventoryVersion += 1; markOperation(next, input.externalKey, order.id, operation);
  return { state: next, order: fulfilled, replayed: false };
}

export function shipOrder(state: OmnichannelState, input: ShipOrderInput): OperationResult {
  requireKey(input.trackingNumber, 'Tracking number');
  return fulfill(state, input, 'shipped', input.trackingNumber);
}

export function markReadyForPickup(state: OmnichannelState, input: OrderOperationInput): OperationResult {
  requireKey(input.externalKey, 'External key'); const prior = replay(state, input.externalKey, 'ready_for_pickup', input.orderId); if (prior) return prior;
  const order = getOrder(state, input.orderId);
  if (order.fulfillment !== 'branch_pickup' || order.status !== 'paid' || !order.reserved) throw new Error('Only paid reserved pickup orders can be made ready.');
  const next = cloneState(state); const ready = { ...order, status: 'ready_for_pickup' as const, updatedAt: now(input.now) }; replaceOrder(next, ready); markOperation(next, input.externalKey, order.id, 'ready_for_pickup');
  return { state: next, order: ready, replayed: false };
}

export function completePickup(state: OmnichannelState, input: OrderOperationInput): OperationResult {
  return fulfill(state, input, 'picked_up');
}
