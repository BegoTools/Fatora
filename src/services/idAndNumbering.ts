function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Extracts a positive sequential numeric suffix strictly matching `<PREFIX>-<digits>`
 * (1 to 9 digits). Ignores raw UUIDs (e.g. `CAP-61ea6b8e-...`), millisecond timestamps
 * (`Date.now()`, 13 digits), and unrelated prefixes.
 */
export function parseSequentialSuffix(prefix: string, candidate?: string | null): number {
  if (!candidate || typeof candidate !== 'string') return 0;
  const trimmed = candidate.trim();
  if (!trimmed) return 0;
  const pattern = new RegExp(`^${escapeRegExp(prefix)}-(\\d{1,9})$`);
  const match = pattern.exec(trimmed);
  if (!match) return 0;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * Computes the next sequential document/voucher code `<PREFIX>-00001` from existing
 * string codes (taking the highest valid numeric suffix + 1) or a numeric floor.
 * Safe across reloads, deletions, non-sequential legacy UUIDs, and large arrays.
 */
export function generateSequentialNumber(prefix: string, existingNumbers: ReadonlyArray<string | undefined | null> | number): string {
  let highest = 0;
  if (Array.isArray(existingNumbers)) {
    for (let i = 0; i < existingNumbers.length; i += 1) {
      const value = parseSequentialSuffix(prefix, existingNumbers[i]);
      if (value > highest) highest = value;
    }
  } else if (typeof existingNumbers === 'number' && Number.isFinite(existingNumbers) && existingNumbers > 0) {
    highest = Math.floor(existingNumbers);
  }
  return `${prefix}-${String(highest + 1).padStart(5, '0')}`;
}

const UUID_SUFFIX_PATTERN = /^([a-zA-Z0-9_-]+?)-([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FALLBACK_ID_PATTERN = /^([a-zA-Z0-9_-]+?)-(\d{13})-([a-z0-9]{4,8})$/i;

function normalizeLegacyPrefix(rawPrefix: string): string {
  // Collapse redundant internal entity prefixes like "OPEN-acc" -> "OPEN",
  // "REV-SALE-sale" -> "REV-SALE", "REV-PURCHASE-pur" -> "REV-PUR".
  const upper = rawPrefix.toUpperCase();
  if (upper === 'OPEN-ACC') return 'OPEN';
  if (upper === 'REV-SALE-SALE') return 'REV-SALE';
  if (upper === 'REV-PURCHASE-PUR' || upper === 'REV-PURCHASE-PO') return 'REV-PUR';
  return upper;
}

/**
 * Formats voucher/transaction references for clean UI display:
 * - Readable sequential codes (`INV-00006`, `PAY-00001`, `ADV-00001`, `OPEN-00001`, `CAP-00001`) are returned as-is.
 * - Legacy raw GUID references (`pay-b13886d4-6584-...`, `OPEN-acc-a1b2c3d4-...`, `CAP-61ea6b8e-...`)
 *   are abbreviated to a clean uppercase short token (`PAY-B13886`, `OPEN-A1B2C3`, `CAP-61EA6B`).
 */
export function formatDisplayReference(reference?: string | null): string {
  if (!reference || typeof reference !== 'string') return '—';
  const trimmed = reference.trim();
  if (!trimmed) return '—';

  const uuidMatch = UUID_SUFFIX_PATTERN.exec(trimmed);
  if (uuidMatch) {
    const prefix = normalizeLegacyPrefix(uuidMatch[1]);
    const shortHash = uuidMatch[2].slice(0, 6).toUpperCase();
    return `${prefix}-${shortHash}`;
  }

  const fallbackMatch = FALLBACK_ID_PATTERN.exec(trimmed);
  if (fallbackMatch) {
    const prefix = normalizeLegacyPrefix(fallbackMatch[1]);
    const shortToken = fallbackMatch[3].slice(0, 6).toUpperCase();
    return `${prefix}-${shortToken}`;
  }

  return trimmed;
}
