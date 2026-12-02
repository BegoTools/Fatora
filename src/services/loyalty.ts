/**
 * Pure loyalty, promotion and customer-pricing domain services.
 *
 * This module deliberately owns no persistence or UI state. Callers persist the
 * returned value atomically with their invoice so operation ids remain idempotent.
 */

export type LoyaltyTransactionKind = 'earn' | 'redeem' | 'adjustment' | 'expire';
export type PromotionStatus = 'active' | 'disabled' | 'exhausted' | 'expired';
export type TenderSource = 'gift_card' | 'store_credit';

export interface LoyaltyTier {
  id: string;
  name: string;
  minimumLifetimePoints: number;
  earnPointsPerCurrency: number;
  redeemCurrencyPerPoint: number;
  maximumRedemptionPercent?: number;
}

export interface LoyaltyTransaction {
  operationId: string;
  kind: LoyaltyTransactionKind;
  points: number;
  occurredAt: string;
  note?: string;
  reversalOf?: string;
  earnedReversed?: number;
  redeemedRestored?: number;
  redemptionValue?: number;
}

export interface LoyaltyAccount {
  customerId: string;
  points: number;
  lifetimeEarnedPoints: number;
  tierId?: string;
  transactions: readonly LoyaltyTransaction[];
  /** Previously spent awards recovered from future earnings after a return. */
  recoveryPoints?: number;
}

export interface Coupon {
  id: string;
  code: string;
  status: PromotionStatus;
  discount: { kind: 'percentage'; value: number } | { kind: 'fixed'; value: number };
  minimumSubtotal?: number;
  maximumDiscount?: number;
  startsAt?: string;
  endsAt?: string;
  usageLimit?: number;
  usedOperationIds: readonly string[];
}

export interface StoredValueAccount {
  id: string;
  source: TenderSource;
  customerId?: string;
  balance: number;
  active: boolean;
  usedOperationIds: readonly string[];
}

export interface CustomerSegment {
  id: string;
  name: string;
  customerIds: readonly string[];
}

export interface SegmentPriceRule {
  id: string;
  segmentId: string;
  itemId?: string;
  /** A positive number means a percentage off list price. */
  discountPercent?: number;
  /** Fixed override takes precedence over percentage discount. */
  fixedUnitPrice?: number;
  active: boolean;
}

export interface MarginPolicy {
  /** Gross margin floor as a percentage of net revenue, e.g. 20 = 20%. */
  minimumMarginPercent: number;
  allowBelowMarginWithApproval?: boolean;
}

export interface CheckoutLine {
  itemId: string;
  quantity: number;
  unitCost: number;
  listUnitPrice: number;
  requestedUnitPrice?: number;
}

export interface PricedLine extends CheckoutLine {
  unitPrice: number;
  discountPerUnit: number;
  revenue: number;
  cost: number;
}

export interface MarginResult {
  revenue: number;
  cost: number;
  grossProfit: number;
  marginPercent: number;
  meetsPolicy: boolean;
  requiresApproval: boolean;
}

export interface CouponQuote {
  discount: number;
  subtotal: number;
  total: number;
  coupon: Coupon;
}

export interface MarginProtectedCouponQuote extends CouponQuote {
  margin: MarginResult;
}

const EPSILON = 1e-9;
const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const assertFiniteNonNegative = (value: number, label: string) => {
  if (!Number.isFinite(value) || value < 0) throw new Error(`${label} must be a finite non-negative number.`);
};
const assertPositive = (value: number, label: string) => {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} must be a finite positive number.`);
};
const hasOperation = (ids: readonly string[], operationId: string) => ids.includes(operationId);
const day = (value?: string) => value ? new Date(value).getTime() : undefined;
const validDate = (value: string, label: string) => {
  if (Number.isNaN(new Date(value).getTime())) throw new Error(`${label} must be a valid ISO date.`);
};
const assertOptionalDate = (value: string | undefined, label: string) => {
  if (value !== undefined) validDate(value, label);
};

export function resolveLoyaltyTier(tiers: readonly LoyaltyTier[], lifetimeEarnedPoints: number): LoyaltyTier {
  assertFiniteNonNegative(lifetimeEarnedPoints, 'Lifetime earned points');
  if (!tiers.length) throw new Error('At least one loyalty tier is required.');
  const eligible = tiers.filter(tier => {
    assertFiniteNonNegative(tier.minimumLifetimePoints, 'Tier minimum points');
    assertFiniteNonNegative(tier.earnPointsPerCurrency, 'Tier earning rate');
    assertPositive(tier.redeemCurrencyPerPoint, 'Tier redemption rate');
    return tier.minimumLifetimePoints <= lifetimeEarnedPoints;
  }).sort((a, b) => b.minimumLifetimePoints - a.minimumLifetimePoints);
  if (!eligible[0]) throw new Error('No loyalty tier covers this account.');
  return eligible[0];
}

/** Adds points once for a completed, uniquely identified invoice operation. */
export function earnLoyaltyPoints(account: LoyaltyAccount, tiers: readonly LoyaltyTier[], eligibleSpend: number, operationId: string, occurredAt: string): LoyaltyAccount {
  assertFiniteNonNegative(eligibleSpend, 'Eligible spend');
  validDate(occurredAt, 'Occurred at');
  if (!operationId) throw new Error('Operation id is required.');
  const existing = account.transactions.find(transaction => transaction.operationId === operationId);
  if (existing) {
    if (existing.kind !== 'earn') throw new Error('Operation id was used for a different loyalty operation.');
    return account;
  }
  assertFiniteNonNegative(account.points, 'Points');
  assertFiniteNonNegative(account.recoveryPoints || 0, 'Recovery points');
  const tier = resolveLoyaltyTier(tiers, account.lifetimeEarnedPoints);
  const earned = Math.floor(eligibleSpend * tier.earnPointsPerCurrency);
  const lifetimeEarnedPoints = account.lifetimeEarnedPoints + earned;
  const resultingTier = resolveLoyaltyTier(tiers, lifetimeEarnedPoints);
  return {
    ...account,
    points: account.points + Math.max(0, earned - (account.recoveryPoints || 0)),
    recoveryPoints: Math.max(0, (account.recoveryPoints || 0) - earned),
    lifetimeEarnedPoints,
    tierId: resultingTier.id,
    transactions: [...account.transactions, { operationId, kind: 'earn', points: earned, occurredAt }],
  };
}

/** Redeems available points with the account's current tier and protects duplicate checkout submissions. */
export function redeemLoyaltyPoints(account: LoyaltyAccount, tiers: readonly LoyaltyTier[], points: number, subtotal: number, operationId: string, occurredAt: string): { account: LoyaltyAccount; discount: number } {
  assertPositive(points, 'Redeemed points');
  assertFiniteNonNegative(subtotal, 'Subtotal');
  validDate(occurredAt, 'Occurred at');
  if (!operationId) throw new Error('Operation id is required.');
  const existing = account.transactions.find(transaction => transaction.operationId === operationId);
  if (existing) {
    if (existing.kind !== 'redeem') throw new Error('Operation id has already been used for a different loyalty operation.');
    if (existing.points !== points) throw new Error('Operation id was used for a different redemption amount.');
    return { account, discount: existing.redemptionValue ?? money(existing.points * resolveLoyaltyTier(tiers, account.lifetimeEarnedPoints).redeemCurrencyPerPoint) };
  }
  if (points > account.points) throw new Error('Insufficient loyalty points.');
  const tier = resolveLoyaltyTier(tiers, account.lifetimeEarnedPoints);
  const uncapped = points * tier.redeemCurrencyPerPoint;
  const cap = tier.maximumRedemptionPercent === undefined ? subtotal : subtotal * tier.maximumRedemptionPercent / 100;
  if (uncapped > cap + EPSILON || uncapped > subtotal + EPSILON) throw new Error('Loyalty redemption exceeds the permitted checkout amount.');
  return {
    account: { ...account, points: account.points - points, transactions: [...account.transactions, { operationId, kind: 'redeem', points, occurredAt, redemptionValue: money(uncapped) }] },
    discount: money(uncapped),
  };
}

/** Cumulative rounding makes partial returns add up to the exact full reversal. */
export function reverseLoyaltyForSale(account: LoyaltyAccount, tiers: readonly LoyaltyTier[], saleOperationId: string, returnedFraction: number, operationId: string, occurredAt: string): LoyaltyAccount {
  if (!operationId || !Number.isFinite(returnedFraction) || returnedFraction < 0 || returnedFraction > 1) throw new Error('Invalid loyalty reversal.');
  validDate(occurredAt, 'Occurred at');
  if (account.transactions.some(transaction => transaction.operationId === operationId)) return account;
  const earned = account.transactions.find(transaction => transaction.operationId === `${saleOperationId}:earn`)?.points || 0;
  const redeemed = account.transactions.find(transaction => transaction.operationId === `${saleOperationId}:redeem`)?.points || 0;
  const prior = account.transactions.filter(transaction => transaction.reversalOf === saleOperationId);
  const earnedReversed = Math.max(0, Math.floor(earned * returnedFraction + EPSILON) - prior.reduce((sum, transaction) => sum + (transaction.earnedReversed || 0), 0));
  const redeemedRestored = Math.max(0, Math.floor(redeemed * returnedFraction + EPSILON) - prior.reduce((sum, transaction) => sum + (transaction.redeemedRestored || 0), 0));
  const net = account.points + redeemedRestored - earnedReversed - (account.recoveryPoints || 0);
  const lifetimeEarnedPoints = Math.max(0, account.lifetimeEarnedPoints - earnedReversed);
  return { ...account, points: Math.max(0, net), recoveryPoints: Math.max(0, -net), lifetimeEarnedPoints, tierId: resolveLoyaltyTier(tiers, lifetimeEarnedPoints).id,
    transactions: [...account.transactions, { operationId, kind: 'adjustment', points: redeemedRestored - earnedReversed, occurredAt, reversalOf: saleOperationId, earnedReversed, redeemedRestored }] };
}

export function quoteCoupon(coupon: Coupon, subtotal: number, now = new Date().toISOString()): CouponQuote {
  assertFiniteNonNegative(subtotal, 'Subtotal');
  validDate(now, 'Now');
  assertOptionalDate(coupon.startsAt, 'Coupon start date');
  assertOptionalDate(coupon.endsAt, 'Coupon end date');
  if (coupon.startsAt !== undefined && coupon.endsAt !== undefined && day(coupon.startsAt)! > day(coupon.endsAt)!) {
    throw new Error('Coupon start date must not be after its end date.');
  }
  if (coupon.minimumSubtotal !== undefined) assertFiniteNonNegative(coupon.minimumSubtotal, 'Coupon minimum subtotal');
  if (coupon.maximumDiscount !== undefined) assertFiniteNonNegative(coupon.maximumDiscount, 'Coupon maximum discount');
  if (coupon.usageLimit !== undefined && (!Number.isInteger(coupon.usageLimit) || coupon.usageLimit < 0)) {
    throw new Error('Coupon usage limit must be a non-negative integer.');
  }
  if (coupon.status !== 'active') throw new Error('Coupon is not active.');
  if (coupon.minimumSubtotal !== undefined && subtotal < coupon.minimumSubtotal) throw new Error('Coupon minimum subtotal was not met.');
  if (coupon.usageLimit !== undefined && coupon.usedOperationIds.length >= coupon.usageLimit) throw new Error('Coupon usage limit has been reached.');
  const nowMs = day(now)!;
  if (day(coupon.startsAt) !== undefined && nowMs < day(coupon.startsAt)!) throw new Error('Coupon is not active yet.');
  if (day(coupon.endsAt) !== undefined && nowMs > day(coupon.endsAt)!) throw new Error('Coupon has expired.');
  assertPositive(coupon.discount.value, 'Coupon discount');
  const raw = coupon.discount.kind === 'percentage' ? subtotal * coupon.discount.value / 100 : coupon.discount.value;
  const discount = money(Math.min(subtotal, coupon.maximumDiscount ?? Infinity, raw));
  return { discount, subtotal: money(subtotal), total: money(subtotal - discount), coupon };
}

/** Marks a coupon consumed once. Quote first, then atomically persist this result with the sale. */
export function consumeCoupon(coupon: Coupon, operationId: string, now = new Date().toISOString()): Coupon {
  if (!operationId) throw new Error('Operation id is required.');
  if (hasOperation(coupon.usedOperationIds, operationId)) return coupon;
  quoteCoupon(coupon, coupon.minimumSubtotal ?? 0, now);
  return { ...coupon, usedOperationIds: [...coupon.usedOperationIds, operationId] };
}

/**
 * Quotes a coupon and applies its value proportionally to the complete basket
 * before checking the account-wide margin floor. This prevents a promotion from
 * being displayed as usable when it would make the sale unprofitable.
 */
export function quoteCouponWithMargin(coupon: Coupon, lines: readonly CheckoutLine[], policy: MarginPolicy, now = new Date().toISOString(), approvedBy?: string): MarginProtectedCouponQuote {
  const subtotal = money(lines.reduce((sum, line) => sum + line.quantity * (line.requestedUnitPrice ?? line.listUnitPrice), 0));
  const quote = quoteCoupon(coupon, subtotal, now);
  if (subtotal === 0 && quote.discount !== 0) throw new Error('A coupon cannot discount an empty checkout.');
  const discountedLines = lines.map(line => {
    const unitPrice = line.requestedUnitPrice ?? line.listUnitPrice;
    const lineRevenue = line.quantity * unitPrice;
    const allocation = subtotal === 0 ? 0 : quote.discount * lineRevenue / subtotal;
    return { ...line, requestedUnitPrice: (lineRevenue - allocation) / line.quantity };
  });
  return { ...quote, margin: approveDiscountedCheckout(discountedLines, policy, approvedBy) };
}

/** Applies an amount from a gift card or store-credit balance once, never below zero. */
export function redeemStoredValue(account: StoredValueAccount, requestedAmount: number, operationId: string): { account: StoredValueAccount; appliedAmount: number } {
  assertPositive(requestedAmount, 'Requested amount');
  if (!operationId) throw new Error('Operation id is required.');
  if (!account.active) throw new Error(`${account.source} account is inactive.`);
  assertFiniteNonNegative(account.balance, 'Stored value balance');
  if (hasOperation(account.usedOperationIds, operationId)) return { account, appliedAmount: 0 };
  if (requestedAmount > account.balance + EPSILON) throw new Error('Insufficient stored value balance.');
  return { account: { ...account, balance: money(account.balance - requestedAmount), usedOperationIds: [...account.usedOperationIds, operationId] }, appliedAmount: money(requestedAmount) };
}

export function priceForCustomerSegment(customerId: string, itemId: string, listUnitPrice: number, segments: readonly CustomerSegment[], rules: readonly SegmentPriceRule[]): { unitPrice: number; appliedRule?: SegmentPriceRule } {
  assertFiniteNonNegative(listUnitPrice, 'List unit price');
  const segmentIds = new Set(segments.filter(segment => segment.customerIds.includes(customerId)).map(segment => segment.id));
  const matches = rules.filter(rule => rule.active && segmentIds.has(rule.segmentId) && (rule.itemId === undefined || rule.itemId === itemId));
  matches.forEach(rule => {
    if (rule.discountPercent !== undefined) assertFiniteNonNegative(rule.discountPercent, 'Segment discount');
    if (rule.fixedUnitPrice !== undefined) assertFiniteNonNegative(rule.fixedUnitPrice, 'Segment price');
  });
  const appliedRule = matches.sort((a, b) => Number(b.itemId !== undefined) - Number(a.itemId !== undefined))[0];
  if (!appliedRule) return { unitPrice: money(listUnitPrice) };
  const unitPrice = appliedRule.fixedUnitPrice ?? listUnitPrice * (1 - (appliedRule.discountPercent ?? 0) / 100);
  return { unitPrice: money(Math.max(0, unitPrice)), appliedRule };
}

/** Calculates an invoice-wide margin, including every customer discount. */
export function evaluateCheckoutMargin(lines: readonly CheckoutLine[], policy: MarginPolicy): MarginResult {
  assertFiniteNonNegative(policy.minimumMarginPercent, 'Minimum margin percent');
  if (policy.minimumMarginPercent >= 100) throw new Error('Minimum margin percent must be below 100.');
  if (!lines.length) throw new Error('At least one checkout line is required.');
  let revenue = 0;
  let cost = 0;
  for (const line of lines) {
    assertPositive(line.quantity, 'Line quantity');
    assertFiniteNonNegative(line.unitCost, 'Unit cost');
    assertFiniteNonNegative(line.listUnitPrice, 'List unit price');
    const unitPrice = line.requestedUnitPrice ?? line.listUnitPrice;
    assertFiniteNonNegative(unitPrice, 'Requested unit price');
    revenue += line.quantity * unitPrice;
    cost += line.quantity * line.unitCost;
  }
  const grossProfit = money(revenue - cost);
  revenue = money(revenue);
  cost = money(cost);
  const marginPercent = revenue === 0 ? (cost === 0 ? 0 : -Infinity) : money(grossProfit / revenue * 100);
  const meetsPolicy = marginPercent >= policy.minimumMarginPercent;
  return { revenue, cost, grossProfit, marginPercent, meetsPolicy, requiresApproval: !meetsPolicy && policy.allowBelowMarginWithApproval === true };
}

/** Ensures a calculated coupon/segment/manual discount remains within the account-wide margin policy. */
export function approveDiscountedCheckout(lines: readonly CheckoutLine[], policy: MarginPolicy, approvedBy?: string): MarginResult {
  const margin = evaluateCheckoutMargin(lines, policy);
  if (!margin.meetsPolicy && !margin.requiresApproval) throw new Error('Discount would breach the minimum margin policy.');
  if (margin.requiresApproval && !approvedBy?.trim()) throw new Error('Manager approval is required below the minimum margin.');
  return margin;
}

export function priceCheckoutLine(line: CheckoutLine): PricedLine {
  const unitPrice = money(line.requestedUnitPrice ?? line.listUnitPrice);
  return { ...line, unitPrice, discountPerUnit: money(line.listUnitPrice - unitPrice), revenue: money(unitPrice * line.quantity), cost: money(line.unitCost * line.quantity) };
}
