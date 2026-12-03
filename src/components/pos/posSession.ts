import { idbDelete, idbGet, idbSet } from '@/db/idb';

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

export function getPreUpdateDraftKey(scope?: PosSessionScope): string {
  return `${PRE_UPDATE_DRAFT_PREFIX}:${scopeSuffix(scope)}`;
}

export function roundMoney(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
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

function validatePreUpdateDraft(draft: PreUpdatePosDraft): boolean {
  if (!draft || typeof draft !== 'object') return false;
  if (typeof draft.id !== 'string' || !draft.id.trim()) return false;
  if (typeof draft.savedAt !== 'string' || !draft.savedAt.trim()) return false;
  if (!Array.isArray(draft.lines)) return false;
  for (const line of draft.lines) {
    if (!line || typeof line.itemId !== 'string' || !line.itemId) return false;
    if (!Number.isFinite(line.quantity) || line.quantity <= 0) return false;
    if (!Number.isFinite(line.unitPrice) || line.unitPrice < 0) return false;
    if (!Number.isFinite(line.discount) || line.discount < 0) return false;
  }
  if (!Array.isArray(draft.extraCharges)) return false;
  for (const ec of draft.extraCharges) {
    if (!ec || typeof ec.id !== 'string' || !Number.isFinite(ec.amount)) return false;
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
  if (!validatePreUpdateDraft(draft)) {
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
    if (fromIdb && validatePreUpdateDraft(fromIdb)) {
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
    return validatePreUpdateDraft(parsed) ? parsed : null;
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
