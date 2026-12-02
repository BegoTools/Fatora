import { describe, expect, it } from 'vitest';
import {
  cancelOrder, completePickup, confirmPayment, createOmnichannelState, createOrder,
  failPayment, markReadyForPickup, reserveOrder, shipOrder,
} from './omnichannel';

function order(state: ReturnType<typeof createOmnichannelState>, externalOrderId: string, fulfillment: 'shipping' | 'branch_pickup' = 'shipping') {
  return createOrder(state, { externalKey: `create-${externalOrderId}`, externalOrderId, channel: 'api', fulfillment, branchId: fulfillment === 'branch_pickup' ? 'branch-1' : undefined, lines: [{ itemId: 'tea', quantity: 3 }], now: '2026-09-03T00:00:00.000Z' });
}

describe('omnichannel orders', () => {
  it('is idempotent for incoming API/WhatsApp operations', () => {
    const initial = createOmnichannelState({ tea: 5 });
    const created = order(initial, 'api-1');
    const replay = createOrder(created.state, { externalKey: 'create-api-1', externalOrderId: 'api-1', channel: 'whatsapp', fulfillment: 'shipping', lines: [{ itemId: 'tea', quantity: 99 }] });
    expect(replay.replayed).toBe(true);
    expect(replay.state.orders).toHaveLength(1);
    const reserved = reserveOrder(created.state, { externalKey: 'reserve-api-1', orderId: created.order.id, expectedInventoryVersion: 0 });
    const reserveReplay = reserveOrder(reserved.state, { externalKey: 'reserve-api-1', orderId: created.order.id });
    expect(reserveReplay.replayed).toBe(true);
    expect(reserveReplay.state.reservations).toHaveLength(1);

    const paid = confirmPayment(reserved.state, { externalKey: 'pay-api-1', orderId: created.order.id });
    expect(confirmPayment(paid.state, { externalKey: 'pay-api-1', orderId: created.order.id }).replayed).toBe(true);
    const failed = failPayment(reserveReplay.state, { externalKey: 'fail-api-1', orderId: created.order.id });
    expect(failPayment(failed.state, { externalKey: 'fail-api-1', orderId: created.order.id }).replayed).toBe(true);
  });

  it('requires a branch for branch pickup and never cancels captured payments without a refund flow', () => {
    const initial = createOmnichannelState({ tea: 3 });
    expect(() => createOrder(initial, {
      externalKey: 'missing-branch', externalOrderId: 'missing-branch', channel: 'whatsapp', fulfillment: 'branch_pickup', lines: [{ itemId: 'tea', quantity: 1 }],
    })).toThrow('requires a branch');

    let state = order(initial, 'paid-cancel').state;
    const id = state.orders[0].id;
    state = reserveOrder(state, { externalKey: 'reserve-paid-cancel', orderId: id }).state;
    state = confirmPayment(state, { externalKey: 'pay-paid-cancel', orderId: id }).state;
    expect(() => failPayment(state, { externalKey: 'late-failure', orderId: id })).toThrow('Only awaiting-payment');
    expect(() => cancelOrder(state, { externalKey: 'cancel-paid', orderId: id })).toThrow('Only awaiting-payment');
  });

  it('releases a reservation after payment failure or cancellation', () => {
    let state = order(createOmnichannelState({ tea: 3 }), 'fail').state;
    const id = state.orders[0].id;
    state = reserveOrder(state, { externalKey: 'reserve-fail', orderId: id }).state;
    state = failPayment(state, { externalKey: 'fail-payment', orderId: id }).state;
    expect(state.orders[0]).toMatchObject({ status: 'payment_failed', reserved: false });
    expect(state.reservations).toHaveLength(0);
    const next = order(state, 'cancel');
    state = reserveOrder(next.state, { externalKey: 'reserve-cancel', orderId: next.order.id }).state;
    state = cancelOrder(state, { externalKey: 'cancel-order', orderId: next.order.id }).state;
    expect(state.reservations).toHaveLength(0);
  });

  it('prevents concurrent orders from reserving the same inventory twice', () => {
    const initial = createOmnichannelState({ tea: 5 });
    const first = order(initial, 'first');
    const second = order(first.state, 'second');
    const reserved = reserveOrder(second.state, { externalKey: 'reserve-first', orderId: first.order.id, expectedInventoryVersion: 0 });
    expect(() => reserveOrder(reserved.state, { externalKey: 'reserve-second', orderId: second.order.id, expectedInventoryVersion: 0 })).toThrow('Inventory version conflict');
    expect(() => reserveOrder(reserved.state, { externalKey: 'reserve-second-new', orderId: second.order.id, expectedInventoryVersion: 1 })).toThrow('Insufficient available stock');
    const negative = reserveOrder(reserved.state, { externalKey: 'reserve-second-negative', orderId: second.order.id, expectedInventoryVersion: 1 }, true);
    expect(negative.state.reservations).toHaveLength(2);
  });

  it('ships and completes branch pickup exactly once while consuming reserved stock', () => {
    let shipping = order(createOmnichannelState({ tea: 6 }), 'ship').state;
    const shippingId = shipping.orders[0].id;
    shipping = reserveOrder(shipping, { externalKey: 'reserve-ship', orderId: shippingId }).state;
    shipping = confirmPayment(shipping, { externalKey: 'pay-ship', orderId: shippingId }).state;
    shipping = shipOrder(shipping, { externalKey: 'ship-order', orderId: shippingId, trackingNumber: 'TRACK-1' }).state;
    expect(shipping.orders[0]).toMatchObject({ status: 'shipped', reserved: false, trackingNumber: 'TRACK-1' });
    expect(shipping.inventory.tea).toBe(3);
    expect(shipOrder(shipping, { externalKey: 'ship-order', orderId: shippingId, trackingNumber: 'TRACK-1' }).replayed).toBe(true);

    let pickup = order(createOmnichannelState({ tea: 3 }), 'pickup', 'branch_pickup').state;
    const pickupId = pickup.orders[0].id;
    pickup = reserveOrder(pickup, { externalKey: 'reserve-pickup', orderId: pickupId }).state;
    pickup = confirmPayment(pickup, { externalKey: 'pay-pickup', orderId: pickupId }).state;
    pickup = markReadyForPickup(pickup, { externalKey: 'ready-pickup', orderId: pickupId }).state;
    expect(markReadyForPickup(pickup, { externalKey: 'ready-pickup', orderId: pickupId }).replayed).toBe(true);
    pickup = completePickup(pickup, { externalKey: 'complete-pickup', orderId: pickupId }).state;
    expect(pickup.orders[0].status).toBe('picked_up');
    expect(pickup.inventory.tea).toBe(0);
    expect(completePickup(pickup, { externalKey: 'complete-pickup', orderId: pickupId }).replayed).toBe(true);
  });
});
