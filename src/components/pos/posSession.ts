import { idbDelete, idbGet, idbSet } from '@/db/idb';
import { round2 } from '@/lib/money';

export type PosPaymentMethod = 'cash' | 'card' | 'wallet' | 'credit';

export interface PosSplitTender {
  method: PosPaymentMethod;
  amount: number;
}

export interface PosSessionScope {
  teamId?: string | null;
  userId?: string | null;
}

export interface SuspendedCartLine {
  itemId: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  unitFactor?: number;
  unitName?: string;
}

export interface SuspendedSale {
  id: string;
  savedAt: string;
  customerId: string;
  lines: SuspendedCartLine[];
  extraCharges: { id: string; description: string; amount: number }[];
  paymentMethod: PosPaymentMethod;
  amountPaid: string;
  splitTenders?: PosSplitTender[];
  manualPayment?: boolean;
  branchId?: string | null;
  warehouseId?: string;
  invoiceDate?: string;
}

export interface PreUpdatePosDraft extends SuspendedSale {
  teamId: string | null;
  userId: string | null;
  editingInvoiceId?: string | null;
  collectTargetInvoiceId?: string | null;
  collectAmount?: string;
}

const LEGACY_SUSPENDED_KEY = 'fatora.pos.suspended-sales.v1';
const SCOPED_SUSPENDED_PREFIX = 'fatora.pos.suspended-sales.v2';
const PRE_UPDATE_DRAFT_PREFIX = 'fatora.pos.pre-update-draft.v1';
const OLD_LEGACY_SUSPENDED_KEY = 'easy-store.pos.suspended-sales.v1';
const OLD_SCOPED_SUSPENDED_PREFIX = 'easy-store.pos.suspended-sales.v2';
const OLD_PRE_UPDATE_DRAFT_PREFIX = 'easy-store.pos.pre-update-draft.v1';

function scopeSuffix(scope?: PosSessionScope): string {
  const team = (scope?.teamId || 'local').trim() || 'local';
  const user = (scope?.userId || 'anon').trim() || 'anon';
  return `${team}:${user}`;
}

export function getSuspendedSalesKey(scope?: PosSessionScope): string {
  if (!scope || (!scope.teamId && !scope.userId)) return LEGACY_SUSPENDED_KEY;
  return `${SCOPED_SUSPENDED_PREFIX}:${scopeSuffix(scope)}`;
}

export function isSuspendedKeyForTeam(key: string, teamId: string | null): boolean {
  if (!teamId && (key === LEGACY_SUSPENDED_KEY || key === OLD_LEGACY_SUSPENDED_KEY)) return true;
  return [SCOPED_SUSPENDED_PREFIX, OLD_SCOPED_SUSPENDED_PREFIX]
    .some(prefix => key.startsWith(prefix + ':' + (teamId || 'local') + ':'));
}

export function getPreUpdateDraftKey(scope?: PosSessionScope): string {
  return `${PRE_UPDATE_DRAFT_PREFIX}:${scopeSuffix(scope)}`;
}

export function roundMoney(value: number): number {
  return round2(value);
}

/**
 * Sale invoices now persist immutable tender rows, so cash/card/wallet may be
 * combined. Cash over-tender yields customer change; non-cash tenders cannot
 * exceed the amount due. Credit remains the unpaid remainder.
 */
export function validateSplitTender(
  tenders: PosSplitTender[],
  totalDue: number,
): { paid: number; tendered: number; change: number; error?: 'over-total' } {
  const due = roundMoney(Math.max(0, totalDue));
  const validTenders = tenders.filter(tender => tender.method !== 'credit' && tender.amount > 0);
  const tendered = roundMoney(validTenders.reduce((sum, tender) => sum + tender.amount, 0));
  const nonCashPaid = roundMoney(
    validTenders
      .filter(tender => tender.method !== 'cash')
      .reduce((sum, tender) => sum + tender.amount, 0),
  );
  if (nonCashPaid > due) {
    return { paid: tendered, tendered, change: 0, error: 'over-total' };
  }
  const paid = roundMoney(Math.min(tendered, due));
  const change = roundMoney(Math.max(0, tendered - due));
  return { paid, tendered, change };
}

export interface PosPaymentSummary {
  due: number;
  paid: number;
  tendered: number;
  change: number;
  remaining: number;
  paymentStatus: 'paid' | 'partial' | 'credit';
  error?: 'over-total';
}

/**
 * Single source of truth for POS live checkout math (Paid applied, Tendered,
 * Cash change, Remaining on account, and payment status) shared by UI and save.
 */
export function computePosPaymentSummary(params: {
  totalDue: number;
  paymentMethod: PosPaymentMethod;
  amountPaid: string | number;
  splitTenders: PosSplitTender[];
}): PosPaymentSummary {
  const due = roundMoney(Math.max(0, Number(params.totalDue) || 0));
  const split = validateSplitTender(params.splitTenders, due);
  const rawInput = Number(params.amountPaid);
  const inputAmount = Number.isFinite(rawInput) && rawInput > 0 ? roundMoney(rawInput) : 0;

  if (split.error === 'over-total') {
    const paid = roundMoney(Math.min(split.tendered, due));
    const remaining = roundMoney(Math.max(0, due - paid));
    return {
      due,
      paid,
      tendered: split.tendered,
      change: 0,
      remaining,
      paymentStatus: remaining <= 0 ? 'paid' : paid > 0 ? 'partial' : 'credit',
      error: 'over-total',
    };
  }

  let paid: number;
  let tendered: number;
  let change: number;
  let error: 'over-total' | undefined;

  if (params.paymentMethod === 'credit' && split.tendered === 0) {
    paid = 0;
    tendered = 0;
    change = 0;
  } else if (split.tendered > 0) {
    paid = split.paid;
    tendered = split.tendered;
    change = split.change;
  } else {
    tendered = inputAmount;
    if (params.paymentMethod !== 'cash' && params.paymentMethod !== 'credit' && tendered > due) {
      paid = due;
      change = 0;
      error = 'over-total';
    } else {
      paid = roundMoney(Math.min(tendered, due));
      change = params.paymentMethod === 'cash' ? roundMoney(Math.max(0, tendered - due)) : 0;
    }
  }

  const remaining = roundMoney(Math.max(0, due - paid));
  const paymentStatus: PosPaymentSummary['paymentStatus'] =
    remaining <= 0 ? 'paid' : paid > 0 ? 'partial' : 'credit';

  return { due, paid, tendered, change, remaining, paymentStatus, error };
}

export interface ReceiptPaymentDisplay {
  total: number;
  paidApplied: number;
  tendered: number;
  amountPaidDisplay: number;
  change: number;
  remaining: number;
}

/** Computes consistent post-checkout receipt payment, change, and remaining values. */
export function computeReceiptPaymentDisplay(invoice: {
  total: number;
  paid?: number;
  paidAtIssue?: number;
  tenderedAmount?: number;
  changeAmount?: number;
  remaining?: number;
}): ReceiptPaymentDisplay {
  const total = roundMoney(Math.max(0, Number(invoice.total) || 0));
  const paidApplied = roundMoney(Math.max(0, Number(invoice.paidAtIssue ?? invoice.paid) || 0));
  const tendered = roundMoney(Math.max(paidApplied, Number(invoice.tenderedAmount ?? paidApplied) || 0));
  const change = typeof invoice.changeAmount === 'number' && Number.isFinite(invoice.changeAmount)
    ? roundMoney(Math.max(0, invoice.changeAmount))
    : roundMoney(Math.max(0, tendered - paidApplied));
  const remaining = typeof invoice.remaining === 'number' && Number.isFinite(invoice.remaining)
    ? roundMoney(Math.max(0, invoice.remaining))
    : roundMoney(Math.max(0, total - paidApplied));
  const amountPaidDisplay = change > 0 ? tendered : paidApplied;
  return { total, paidApplied, tendered, amountPaidDisplay, change, remaining };
}

interface ReturnableInvoiceLine {
  itemId: string;
  quantity: number;
}

interface ReturnableInvoiceLike {
  id: string;
  items: ReturnableInvoiceLine[];
}

interface PriorAdjustmentDocLike {
  originalInvoiceId?: string | null;
  items?: ReturnableInvoiceLine[];
  returnedItems?: ReturnableInvoiceLine[];
}

function roundReturnQty(value: number): number {
  return Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000;
}

/** Computes remaining returnable quantity per invoice line (`${index}:${itemId}`). */
export function computeReturnableLineAvailability(
  invoice: ReturnableInvoiceLike,
  priorReturns: PriorAdjustmentDocLike[],
  priorExchanges: PriorAdjustmentDocLike[],
): Array<{ lineKey: string; itemId: string; available: number }> {
  const priorByItem = new Map<string, number>();
  for (const doc of [...priorReturns, ...priorExchanges]) {
    if (doc.originalInvoiceId !== invoice.id) continue;
    const rows = doc.items ?? doc.returnedItems ?? [];
    for (const row of rows) {
      priorByItem.set(row.itemId, roundReturnQty((priorByItem.get(row.itemId) || 0) + Math.max(0, Number(row.quantity) || 0)));
    }
  }
  const consumedPriorByItem = new Map<string, number>();
  return invoice.items.map((li, index) => {
    const lineKey = `${index}:${li.itemId}`;
    const totalPrior = priorByItem.get(li.itemId) || 0;
    const alreadyDeducted = consumedPriorByItem.get(li.itemId) || 0;
    const priorLeft = Math.max(0, roundReturnQty(totalPrior - alreadyDeducted));
    const deductHere = Math.min(li.quantity, priorLeft);
    consumedPriorByItem.set(li.itemId, roundReturnQty(alreadyDeducted + deductHere));
    const available = Math.max(0, roundReturnQty(li.quantity - deductHere));
    return { lineKey, itemId: li.itemId, available };
  });
}

/**
 * Defaults returned quantities safely when an invoice is selected:
 * if exactly one line item has returnable quantity > 0, pre-fills it with its
 * remaining returnable quantity so exchanges/returns never accidentally submit 0.
 */
export function computeDefaultReturnQuantities(
  invoice: ReturnableInvoiceLike,
  priorReturns: PriorAdjustmentDocLike[],
  priorExchanges: PriorAdjustmentDocLike[],
): Record<string, number> {
  const availability = computeReturnableLineAvailability(invoice, priorReturns, priorExchanges);
  const returnable = availability.filter(line => line.available > 0);
  if (returnable.length === 1) {
    return { [returnable[0].lineKey]: returnable[0].available };
  }
  return {};
}

/** Selects all remaining returnable quantities across every line of an invoice. */
export function computeAllReturnQuantities(
  invoice: ReturnableInvoiceLike,
  priorReturns: PriorAdjustmentDocLike[],
  priorExchanges: PriorAdjustmentDocLike[],
): Record<string, number> {
  const availability = computeReturnableLineAvailability(invoice, priorReturns, priorExchanges);
  const next: Record<string, number> = {};
  for (const line of availability) {
    if (line.available > 0) next[line.lineKey] = line.available;
  }
  return next;
}

function parseSuspendedArray(raw: string | null): SuspendedSale[] {
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((sale): sale is SuspendedSale => Boolean(sale) && typeof sale === 'object' &&
    typeof sale.id === 'string' && Array.isArray((sale as SuspendedSale).lines));
}

export function readSuspendedSales(
  storage: Pick<Storage, 'getItem'> | undefined,
  scope?: PosSessionScope,
): SuspendedSale[] {
  if (!storage) return [];
  try {
    const key = getSuspendedSalesKey(scope);
    const scopedRaw = storage.getItem(key);
    if (scopedRaw !== null) {
      return parseSuspendedArray(scopedRaw);
    }
    const oldScopedKey = `${OLD_SCOPED_SUSPENDED_PREFIX}:${scopeSuffix(scope)}`;
    const oldScopedRaw = storage.getItem(oldScopedKey);
    if (oldScopedRaw !== null) {
      return parseSuspendedArray(oldScopedRaw);
    }
    // Pre-team carts have no reliable company identifier. Keep them
    // available in the local profile, never claim them for a signed-in team.
    if (scope?.teamId) return [];
    const oldLegacyRaw = storage.getItem(OLD_LEGACY_SUSPENDED_KEY);
    if (oldLegacyRaw !== null) {
      return parseSuspendedArray(oldLegacyRaw);
    }
    if (key !== LEGACY_SUSPENDED_KEY) {
      return parseSuspendedArray(storage.getItem(LEGACY_SUSPENDED_KEY));
    }
    return [];
  } catch {
    return [];
  }
}

export function writeSuspendedSales(
  storage: Pick<Storage, 'setItem' | 'getItem'> | undefined,
  sales: SuspendedSale[],
  scope?: PosSessionScope,
): { ok: true } | { ok: false; error: string } {
  if (!storage) {
    return { ok: false, error: 'storage_unavailable' };
  }
  const key = getSuspendedSalesKey(scope);
  const serialized = JSON.stringify(sales);
  try {
    storage.setItem(key, serialized);
    if (typeof storage.getItem === 'function') {
      const readBack = storage.getItem(key);
      if (readBack !== serialized) {
        return { ok: false, error: 'storage_readback_mismatch' };
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'storage_write_failed' };
  }
}

export function removeSuspendedSale(
  storage: Pick<Storage, 'setItem' | 'getItem'> | undefined,
  id: string,
  scope?: PosSessionScope,
): SuspendedSale[] {
  const remaining = readSuspendedSales(storage, scope).filter(sale => sale.id !== id);
  writeSuspendedSales(storage, remaining, scope);
  return remaining;
}

export function restoredPayment(draft: SuspendedSale) {
  // Old carts have no explicit automatic/manual flag. Preserve existing amounts.
  const manual = draft.manualPayment ?? Boolean(draft.splitTenders?.length || draft.amountPaid);
  const tenders = (['cash', 'card', 'wallet', 'credit'] as const).map(method => ({
    method,
    amount: draft.splitTenders?.length
      ? draft.splitTenders.find(row => row.method === method)?.amount ?? 0
      : draft.paymentMethod === method ? Number(draft.amountPaid) || 0 : 0,
  }));
  return { manual, tenders };
}

export function validCartSnapshot(draft: SuspendedSale): boolean {
  if (!draft || typeof draft !== 'object') return false;
  if (typeof draft.id !== 'string' || !draft.id.trim()) return false;
  if (typeof draft.savedAt !== 'string' || !draft.savedAt.trim()) return false;
  if (!Array.isArray(draft.lines) || typeof draft.customerId !== 'string') return false;
  if (draft.manualPayment !== undefined && typeof draft.manualPayment !== 'boolean') return false;
  if (draft.invoiceDate && !/^\d{4}-\d{2}-\d{2}$/.test(draft.invoiceDate)) return false;
  const methods = ['cash', 'card', 'wallet', 'credit'];
  if (!methods.includes(draft.paymentMethod) || !Number.isFinite(Number(draft.amountPaid)) || Number(draft.amountPaid) < 0) return false;
  if (draft.splitTenders !== undefined) {
    if (!Array.isArray(draft.splitTenders) || draft.splitTenders.some(row =>
      !row || !methods.includes(row.method) || !Number.isFinite(row.amount) || row.amount < 0)) return false;
    if (new Set(draft.splitTenders.map(row => row.method)).size !== draft.splitTenders.length) return false;
  }
  for (const line of draft.lines) {
    if (!line || typeof line.itemId !== 'string' || !line.itemId) return false;
    if (line.unitFactor !== undefined && (!Number.isFinite(line.unitFactor) || line.unitFactor < 1)) return false;
    if (!Number.isFinite(line.quantity) || line.quantity <= 0) return false;
    if (!Number.isFinite(line.unitPrice) || line.unitPrice < 0) return false;
    if (!Number.isFinite(line.discount) || line.discount < 0 || line.discount > roundMoney(line.unitPrice * line.quantity)) return false;
  }
  if (!Array.isArray(draft.extraCharges)) return false;
  for (const ec of draft.extraCharges) {
    if (!ec || typeof ec.id !== 'string' || typeof ec.description !== 'string' || !Number.isFinite(ec.amount) || ec.amount <= 0) return false;
  }
  return true;
}

export async function savePreUpdatePosDraft(
  draft: PreUpdatePosDraft,
  options?: {
    storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
    writeIdb?: (key: string, value: unknown, strict?: boolean) => Promise<void>;
    readIdb?: <T>(key: string, strict?: boolean) => Promise<T | null>;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!validCartSnapshot(draft)) {
    return { ok: false, error: 'invalid_pos_draft' };
  }
  const scope: PosSessionScope = { teamId: draft.teamId, userId: draft.userId };
  const key = getPreUpdateDraftKey(scope);
  const serialized = JSON.stringify(draft);
  const writeIdbFn = options?.writeIdb ?? idbSet;
  const readIdbFn = options?.readIdb ?? idbGet;

  let persistedDurably = false;
  try {
    await writeIdbFn(key, draft, true);
    const verified = await readIdbFn<PreUpdatePosDraft>(key, true);
    if (verified && verified.id === draft.id && JSON.stringify(verified) === serialized) {
      persistedDurably = true;
    }
  } catch {
    persistedDurably = false;
  }

  const storage = options?.storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  let persistedLocal = false;
  if (storage) {
    try {
      storage.setItem(key, serialized);
      if (storage.getItem(key) === serialized) {
        persistedLocal = true;
      }
    } catch {
      persistedLocal = false;
    }
  }

  // Require at least IndexedDB durable write when no explicit storage was passed,
  // or storage readback when running in a storage-only environment.
  if (!persistedDurably && !(options?.storage && persistedLocal)) {
    return { ok: false, error: 'draft_save_failed' };
  }
  return { ok: true };
}

export async function readPreUpdatePosDraft(
  scope?: PosSessionScope,
  options?: {
    storage?: Pick<Storage, 'getItem'>;
    readIdb?: <T>(key: string, strict?: boolean) => Promise<T | null>;
  },
): Promise<PreUpdatePosDraft | null> {
  const key = getPreUpdateDraftKey(scope);
  const legacyKey = `${OLD_PRE_UPDATE_DRAFT_PREFIX}:${scopeSuffix(scope)}`;
  const readIdbFn = options?.readIdb ?? idbGet;
  try {
    const fromIdb = (await readIdbFn<PreUpdatePosDraft>(key, false)) ?? (await readIdbFn<PreUpdatePosDraft>(legacyKey, false));
    if (fromIdb && validCartSnapshot(fromIdb)) {
      return fromIdb;
    }
  } catch {
    /* fallback to localStorage */
  }
  const storage = options?.storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!storage) return null;
  try {
    const raw = storage.getItem(key) ?? storage.getItem(legacyKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PreUpdatePosDraft;
    return validCartSnapshot(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function clearPreUpdatePosDraft(
  scope?: PosSessionScope,
  options?: {
    storage?: Pick<Storage, 'removeItem'>;
    deleteIdb?: (key: string) => Promise<void>;
  },
): Promise<void> {
  const key = getPreUpdateDraftKey(scope);
  const deleteIdbFn = options?.deleteIdb ?? idbDelete;
  await deleteIdbFn(key).catch(() => {});
  const storage = options?.storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  try {
    storage?.removeItem?.(key);
  } catch {
    /* ignore */
  }
}

export interface CheckoutGuard { busy: boolean; }

/** Prevents duplicate dispatches caused by rapid double-clicks/keypresses. */
export function beginCheckout(guard: CheckoutGuard): boolean {
  if (guard.busy) return false;
  guard.busy = true;
  return true;
}

export function endCheckout(guard: CheckoutGuard): void {
  guard.busy = false;
}
