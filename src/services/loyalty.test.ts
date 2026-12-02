import { describe, expect, it } from 'vitest';
import {
  approveDiscountedCheckout,
  consumeCoupon,
  earnLoyaltyPoints,
  evaluateCheckoutMargin,
  priceForCustomerSegment,
  quoteCoupon,
  quoteCouponWithMargin,
  redeemLoyaltyPoints,
  redeemStoredValue,
  reverseLoyaltyForSale,
  type Coupon,
  type LoyaltyAccount,
  type LoyaltyTier,
  type StoredValueAccount,
} from './loyalty';

const tiers: LoyaltyTier[] = [
  { id: 'basic', name: 'Basic', minimumLifetimePoints: 0, earnPointsPerCurrency: 1, redeemCurrencyPerPoint: 0.1, maximumRedemptionPercent: 50 },
  { id: 'gold', name: 'Gold', minimumLifetimePoints: 100, earnPointsPerCurrency: 2, redeemCurrencyPerPoint: 0.2, maximumRedemptionPercent: 50 },
];
const account: LoyaltyAccount = { customerId: 'c1', points: 0, lifetimeEarnedPoints: 0, transactions: [] };
const activeCoupon: Coupon = { id: 'cp1', code: 'WELCOME', status: 'active', discount: { kind: 'percentage', value: 20 }, maximumDiscount: 25, minimumSubtotal: 50, usageLimit: 1, usedOperationIds: [] };
const giftCard: StoredValueAccount = { id: 'gc1', source: 'gift_card', balance: 30, active: true, usedOperationIds: [] };

describe('loyalty points and tiers', () => {
  it('freezes redemption value across tier changes and rejects mismatched operation reuse', () => {
    const funded = { ...account, points: 90, lifetimeEarnedPoints: 90 };
    const redeemed = redeemLoyaltyPoints(funded, tiers, 10, 100, 'redeem', '2026-09-03T10:00:00.000Z');
    const upgraded = earnLoyaltyPoints(redeemed.account, tiers, 20, 'earn', '2026-09-03T10:00:00.000Z');
    expect(redeemLoyaltyPoints(upgraded, tiers, 10, 100, 'redeem', '2026-09-03T10:00:00.000Z').discount).toBe(1);
    expect(() => redeemLoyaltyPoints(upgraded, tiers, 20, 100, 'redeem', '2026-09-03T10:00:00.000Z')).toThrow('different');
    expect(() => earnLoyaltyPoints(upgraded, tiers, 20, 'redeem', '2026-09-03T10:00:00.000Z')).toThrow('different');
  });

  it('reverses cumulative partial awards once and recovers spent points from future earning', () => {
    const earned = earnLoyaltyPoints(account, tiers, 10, 'sale:earn', '2026-09-03T10:00:00.000Z');
    const spent = redeemLoyaltyPoints(earned, tiers, 10, 100, 'another:redeem', '2026-09-03T10:00:00.000Z').account;
    const partial = reverseLoyaltyForSale(spent, tiers, 'sale', 0.3, 'return-1', '2026-09-03T10:00:00.000Z');
    expect(partial).toMatchObject({ points: 0, recoveryPoints: 3, lifetimeEarnedPoints: 7 });
    const full = reverseLoyaltyForSale(partial, tiers, 'sale', 1, 'return-2', '2026-09-03T10:00:00.000Z');
    expect(full).toMatchObject({ points: 0, recoveryPoints: 10, lifetimeEarnedPoints: 0 });
    expect(reverseLoyaltyForSale(full, tiers, 'sale', 1, 'return-2', '2026-09-03T10:00:00.000Z')).toBe(full);
    expect(earnLoyaltyPoints(full, tiers, 12, 'next:earn', '2026-09-03T10:00:00.000Z')).toMatchObject({ points: 2, recoveryPoints: 0 });
  });
  it('earns idempotently and upgrades the tier after the earning operation', () => {
    const earned = earnLoyaltyPoints(account, tiers, 60, 'sale-1', '2026-09-03T10:00:00.000Z');
    expect(earned).toMatchObject({ points: 60, lifetimeEarnedPoints: 60, tierId: 'basic' });
    const upgraded = earnLoyaltyPoints(earned, tiers, 40, 'sale-2', '2026-09-03T10:01:00.000Z');
    expect(upgraded).toMatchObject({ points: 100, lifetimeEarnedPoints: 100, tierId: 'gold' });
    expect(earnLoyaltyPoints(upgraded, tiers, 40, 'sale-2', '2026-09-03T10:01:00.000Z')).toBe(upgraded);
  });

  it('prevents negative point balances and caps redemption against the order', () => {
    const funded = { ...account, points: 100, lifetimeEarnedPoints: 100 };
    expect(() => redeemLoyaltyPoints(funded, tiers, 101, 100, 'r1', '2026-09-03T10:00:00.000Z')).toThrow('Insufficient');
    expect(() => redeemLoyaltyPoints(funded, tiers, 100, 20, 'r1', '2026-09-03T10:00:00.000Z')).toThrow('permitted');
    const redemption = redeemLoyaltyPoints(funded, tiers, 50, 100, 'r2', '2026-09-03T10:00:00.000Z');
    expect(redemption).toMatchObject({ discount: 10, account: { points: 50 } });
  });
});

describe('coupons and stored value', () => {
  it('quotes and consumes a coupon once, respecting limits and dates', () => {
    expect(quoteCoupon(activeCoupon, 200, '2026-09-03T10:00:00.000Z')).toMatchObject({ discount: 25, total: 175 });
    const consumed = consumeCoupon(activeCoupon, 'sale-1', '2026-09-03T10:00:00.000Z');
    expect(consumed.usedOperationIds).toEqual(['sale-1']);
    expect(consumeCoupon(consumed, 'sale-1', '2026-09-03T10:00:00.000Z')).toBe(consumed);
    expect(() => consumeCoupon(consumed, 'sale-2', '2026-09-03T10:00:00.000Z')).toThrow('usage limit');
    expect(() => quoteCoupon({ ...activeCoupon, endsAt: '2026-09-01T00:00:00.000Z' }, 100, '2026-09-03T10:00:00.000Z')).toThrow('expired');
    expect(() => quoteCoupon({ ...activeCoupon, startsAt: 'not-a-date' }, 100, '2026-09-03T10:00:00.000Z')).toThrow('start date');
    expect(() => quoteCoupon({ ...activeCoupon, startsAt: '2026-09-04T00:00:00.000Z', endsAt: '2026-09-03T00:00:00.000Z' }, 100, '2026-09-03T10:00:00.000Z')).toThrow('must not be after');
    expect(() => quoteCoupon({ ...activeCoupon, usageLimit: Number.NaN }, 100, '2026-09-03T10:00:00.000Z')).toThrow('usage limit');
  });

  it('does not permit a gift card or store credit to go below zero or be charged twice', () => {
    const redeemed = redeemStoredValue(giftCard, 20, 'sale-1');
    expect(redeemed).toMatchObject({ appliedAmount: 20, account: { balance: 10 } });
    expect(redeemStoredValue(redeemed.account, 20, 'sale-1')).toEqual({ account: redeemed.account, appliedAmount: 0 });
    expect(() => redeemStoredValue(redeemed.account, 11, 'sale-2')).toThrow('Insufficient');
  });
});

describe('segment pricing and account-wide margin controls', () => {
  it('prefers an item-specific segment price and evaluates the net checkout margin', () => {
    const result = priceForCustomerSegment('c1', 'item-1', 100, [{ id: 'vip', name: 'VIP', customerIds: ['c1'] }], [
      { id: 'all-vip', segmentId: 'vip', discountPercent: 10, active: true },
      { id: 'item-vip', segmentId: 'vip', itemId: 'item-1', fixedUnitPrice: 85, active: true },
    ]);
    expect(result).toMatchObject({ unitPrice: 85, appliedRule: { id: 'item-vip' } });
    const margin = evaluateCheckoutMargin([{ itemId: 'item-1', quantity: 2, unitCost: 60, listUnitPrice: 100, requestedUnitPrice: result.unitPrice }], { minimumMarginPercent: 25 });
    expect(margin).toMatchObject({ revenue: 170, cost: 120, grossProfit: 50, marginPercent: 29.41, meetsPolicy: true });
  });

  it('blocks discounts below the margin floor unless an approver is supplied', () => {
    const lines = [{ itemId: 'item-1', quantity: 1, unitCost: 80, listUnitPrice: 100, requestedUnitPrice: 85 }];
    expect(() => approveDiscountedCheckout(lines, { minimumMarginPercent: 20 })).toThrow('breach');
    expect(() => approveDiscountedCheckout(lines, { minimumMarginPercent: 20, allowBelowMarginWithApproval: true })).toThrow('Manager approval');
    expect(() => approveDiscountedCheckout(lines, { minimumMarginPercent: 20, allowBelowMarginWithApproval: true }, '   ')).toThrow('Manager approval');
    expect(approveDiscountedCheckout(lines, { minimumMarginPercent: 20, allowBelowMarginWithApproval: true }, 'manager-1')).toMatchObject({ meetsPolicy: false, requiresApproval: true });
  });

  it('rejects a coupon at quote time when the account-wide margin floor would be breached', () => {
    const lines = [{ itemId: 'item-1', quantity: 1, unitCost: 75, listUnitPrice: 100 }];
    expect(() => quoteCouponWithMargin(activeCoupon, lines, { minimumMarginPercent: 10 }, '2026-09-03T10:00:00.000Z')).toThrow('breach');
    expect(quoteCouponWithMargin(activeCoupon, lines, { minimumMarginPercent: 10, allowBelowMarginWithApproval: true }, '2026-09-03T10:00:00.000Z', 'manager-1')).toMatchObject({ discount: 20, margin: { meetsPolicy: false, requiresApproval: true } });
  });
});
