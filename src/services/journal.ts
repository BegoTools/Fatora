import { businessDay, validDay } from './reporting';
// ============================================================
// Fatora ERP - المحرك المركزي للقيود اليومية الآلية M2M
// (Central Automatic Double-Entry Journal Engine - postJournalEntry)
// ------------------------------------------------------------
// - ينشئ قيود يومية متوازنة (إجمالي المدين = إجمالي الدائن).
// - يُستدعى تلقائيًا من جميع الفواتير والمعاملات المالية.
// - يحفظ القيود في AppState.journalEntries.
// ============================================================

import type { AppState, JournalEntry, JournalLine } from '@/types';
import { generateId } from '@/db';
import { generateSequentialNumber, parseSequentialSuffix } from './idAndNumbering';
import { round2 } from './tax';

export interface JournalPostingInput {
  branchId?: string;
  tenderIds?: string[];
  costPending?: boolean;
  sourceType: JournalEntry['sourceType'];
  sourceId: string;
  description: string;
  lines: JournalLine[];
  date?: string;
  createdBy?: string;
}

function shortDeterministicToken(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).toUpperCase().padStart(8, '0').slice(0, 6);
}

/**
 * Computes the next sequential JV voucher number (`JV-00001`, `JV-00002`, ...)
 * from the maximum numeric suffix present in `existingEntries` (never `length + 1`),
 * guaranteeing no collisions with existing entries across reloads or deletions.
 */
export function nextJournalEntryNumber(
  existingEntries: ReadonlyArray<Pick<JournalEntry, 'entryNumber'>> = [],
): string {
  const used = new Set<string>();
  let highest = 0;
  for (let i = 0; i < existingEntries.length; i += 1) {
    const raw = existingEntries[i]?.entryNumber?.trim();
    if (!raw) continue;
    used.add(raw);
    const seq = parseSequentialSuffix('JV', raw);
    if (seq > highest) highest = seq;
  }
  let candidate = generateSequentialNumber('JV', highest);
  while (used.has(candidate)) {
    highest += 1;
    candidate = generateSequentialNumber('JV', highest);
  }
  return candidate;
}

/**
 * Deduplicates colliding `entryNumber` values across distinct journal entries
 * (for example after merging offline/multi-device snapshots). Preserves the earliest
 * entry's original number and deterministically assigns sequential `JV-#####` numbers
 * above the highest existing JV number to subsequent colliding entries.
 */
export function deduplicateJournalEntryNumbers(
  entries: JournalEntry[],
): { entries: JournalEntry[]; renumbered: Array<{ id: string; from: string; to: string }> } {
  if (!entries || entries.length <= 1) {
    return { entries: entries || [], renumbered: [] };
  }

  const byNumber = new Map<string, number[]>();
  const used = new Set<string>();
  let highest = 0;

  for (let i = 0; i < entries.length; i += 1) {
    const raw = (entries[i]?.entryNumber || '').trim();
    if (!raw) continue;
    used.add(raw);
    const seq = parseSequentialSuffix('JV', raw);
    if (seq > highest) highest = seq;
    const indices = byNumber.get(raw) || [];
    indices.push(i);
    byNumber.set(raw, indices);
  }

  let hasDuplicates = false;
  for (const indices of byNumber.values()) {
    if (indices.length > 1) {
      hasDuplicates = true;
      break;
    }
  }
  if (!hasDuplicates) {
    return { entries, renumbered: [] };
  }

  const nextEntries = entries.slice();
  const renumbered: Array<{ id: string; from: string; to: string }> = [];

  // Process colliding groups in deterministic entryNumber order so output is stable.
  const collidingGroups = Array.from(byNumber.entries())
    .filter(([, indices]) => indices.length > 1)
    .sort(([a], [b]) => a.localeCompare(b));

  for (const [originalNumber, indices] of collidingGroups) {
    const sortedIndices = indices.slice().sort((leftIdx, rightIdx) => {
      const left = entries[leftIdx];
      const right = entries[rightIdx];
      const leftTime = left.createdAt || left.date || '';
      const rightTime = right.createdAt || right.date || '';
      const timeCmp = leftTime.localeCompare(rightTime);
      if (timeCmp !== 0) return timeCmp;
      return (left.id || '').localeCompare(right.id || '');
    });

    // Keep the earliest entry's original number; renumber all later collisions.
    for (let k = 1; k < sortedIndices.length; k += 1) {
      const idx = sortedIndices[k];
      let nextNumber = generateSequentialNumber('JV', highest);
      while (used.has(nextNumber)) {
        highest += 1;
        nextNumber = generateSequentialNumber('JV', highest);
      }
      highest = Math.max(highest + 1, parseSequentialSuffix('JV', nextNumber));
      used.add(nextNumber);
      const target = nextEntries[idx];
      nextEntries[idx] = { ...target, entryNumber: nextNumber };
      renumbered.push({ id: target.id, from: originalNumber, to: nextNumber });
    }
  }

  return { entries: nextEntries, renumbered };
}

function isRedactedJournalSession(state: AppState, input: JournalPostingInput): boolean {
  if (input.costPending) return true;
  if ((state.items || []).some(item => item.costRedacted)) return true;
  if ((state.salesInvoices || []).some(inv => inv.costPending)) return true;
  return false;
}

function sanitizeDocToken(raw: string): string {
  return raw.trim().replace(/[^A-Za-z0-9-]+/g, '').toUpperCase();
}

/**
 * Restricted POS sessions receive `journalEntries: []` from `get_scoped_team_data()`.
 * Generating `JV-00001` there causes guaranteed collisions when merged on the server.
 * Derive a deterministic, readable, document-scoped voucher code instead (pure function
 * of `state` + `input`, so offline conflict replay reproduces the exact same entryNumber).
 */
function buildRedactedJournalEntryNumber(
  state: AppState,
  input: JournalPostingInput,
  postingKey: string,
  existingEntries: ReadonlyArray<Pick<JournalEntry, 'entryNumber'>>,
): string {
  let base: string | null = null;
  if (input.sourceType === 'sale') {
    const isRev = input.sourceId.startsWith('rev:');
    const saleId = isRev ? input.sourceId.slice(4) : input.sourceId;
    const sale = (state.salesInvoices || []).find(s => s.id === saleId);
    if (sale?.invoiceNumber) {
      const token = sanitizeDocToken(sale.invoiceNumber);
      if (token) base = isRev ? `JV-REV-${token}` : `JV-${token}`;
    }
  } else if (input.sourceType === 'return') {
    const ret = (state.returns || []).find(r => r.id === input.sourceId);
    if (ret?.returnNumber) {
      const token = sanitizeDocToken(ret.returnNumber);
      if (token) base = `JV-${token}`;
    } else {
      const ex = (state.exchanges || []).find(e => e.id === input.sourceId);
      if (ex?.exchangeNumber) {
        const token = sanitizeDocToken(ex.exchangeNumber);
        if (token) base = `JV-${token}`;
      }
    }
  } else if (input.sourceType === 'payment') {
    const sale = (state.salesInvoices || []).find(s => s.id === input.sourceId);
    if (sale?.invoiceNumber) {
      const token = sanitizeDocToken(sale.invoiceNumber);
      if (token) base = `JV-PAY-${token}`;
    } else {
      const tr = (state.transactions || []).find(t => t.id === input.sourceId || t.referenceNumber === input.sourceId);
      if (tr?.referenceNumber && /^[A-Za-z]{2,5}-\d{1,9}$/.test(tr.referenceNumber.trim())) {
        base = `JV-${sanitizeDocToken(tr.referenceNumber)}`;
      }
    }
  } else if (input.sourceType === 'cash_audit' && /^[A-Za-z]{2,5}-\d{1,9}$/.test(input.sourceId.trim())) {
    base = `JV-${sanitizeDocToken(input.sourceId)}`;
  }

  if (!base) {
    base = `JV-POS-${shortDeterministicToken(postingKey)}`;
  }

  const used = new Set(existingEntries.map(e => (e.entryNumber || '').trim()));
  if (!used.has(base)) return base;
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

/**
 * دالة القيد اليومية الآلية المركزية: postJournalEntry
 * تتحقق من التوازن الإجباري (Debit == Credit) وتضيف القيد للـ State
 */
export function postJournalEntry(
  state: AppState,
  input: JournalPostingInput
): { updatedState: AppState; entry: JournalEntry } {
  const branchId = input.branchId || state.activeBranchId;
  const date = input.date || businessDay(state, undefined, branchId);
  if (!input.sourceId?.trim() || !validDay(date)) throw new Error('Invalid journal source or date');
  const tenderIds = input.tenderIds?.slice().sort();
  const postingKey = JSON.stringify([input.sourceType, input.sourceId, tenderIds || []]);
  if (state.journalEntries?.some(j => j.postingKey === postingKey ||
    (!j.postingKey && !tenderIds && j.sourceType === input.sourceType && j.sourceId === input.sourceId))) {
    throw new Error('Duplicate journal posting');
  }

  if (!Array.isArray(input.lines) || input.lines.length < 2) {
    throw new Error('Journal Engine Error: A journal entry requires at least two lines.');
  }

  // حساب الإجماليات وتقريب الكسر مع رفض القيم غير الصالحة أو السالبة أو ذات الجانبين
  const normalizedLines = input.lines.map(line => {
    const rawDebit = Number(line.debit ?? 0);
    const rawCredit = Number(line.credit ?? 0);
    if (!Number.isFinite(rawDebit) || !Number.isFinite(rawCredit) || rawDebit < 0 || rawCredit < 0) {
      throw new Error(`Journal Engine Error: Invalid line amount for ${input.sourceType}:${input.sourceId}`);
    }
    const debit = round2(rawDebit);
    const credit = round2(rawCredit);
    if (debit > 0 && credit > 0) {
      throw new Error(`Journal Engine Error: A single line cannot have both debit and credit (${line.accountId}).`);
    }
    if (!line.accountId?.trim() || !line.accountName?.trim()) {
      throw new Error('Journal Engine Error: Every journal line must reference a valid account.');
    }
    return { ...line, debit, credit };
  });

  const totalDebit = round2(normalizedLines.reduce((s, l) => s + l.debit, 0));
  const totalCredit = round2(normalizedLines.reduce((s, l) => s + l.credit, 0));

  // التحقق من توازن القيد المحاسبي بدقة تامة
  if (totalDebit <= 0 || totalDebit !== totalCredit) {
    throw new Error(
      `Journal Engine Error: Imbalanced journal entry (${totalDebit} != ${totalCredit}) for ${input.sourceType}:${input.sourceId}`
    );
  }

  const existingEntries = state.journalEntries || [];
  const entryNumber = isRedactedJournalSession(state, input)
    ? buildRedactedJournalEntryNumber(state, input, postingKey, existingEntries)
    : nextJournalEntryNumber(existingEntries);

  const entry: JournalEntry = {
    id: generateId('jv'),
    entryNumber, postingKey,
    ...(branchId && { branchId }),
    ...(tenderIds && { tenderIds }),
    ...(input.costPending && { costPending: true }),
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    date,
    description: input.description,
    lines: normalizedLines,
    totalDebit,
    totalCredit,
    createdAt: new Date().toISOString(),
    createdBy: input.createdBy || 'System',
  };

  return {
    updatedState: {
      ...state,
      journalEntries: [entry, ...existingEntries],
    },
    entry,
  };
}

/**
 * دالة مساعدة لبناء قيد فاتورة مبيعات آليًا
 * (من حـ/ النقدية أو حـ/ العميل إلى حـ/ المبيعات والضريبة)
 */
export function buildSaleJournalLines(params: {
  customerName: string;
  paidCash: number;
  remainingCredit: number;
  subtotalNet: number;
  taxAmount: number;
}): JournalLine[] {
  const lines: JournalLine[] = [];

  // المدين: النقدية بالخزينة
  if (params.paidCash > 0) {
    lines.push({
      accountId: 'acc-safe',
      accountName: 'Treasury Safe',
      accountNameAr: 'الخزينة الرئيسية',
      debit: params.paidCash,
      credit: 0,
      memo: 'مقبوضات نقداً',
    });
  }

  // المدين: حـ/ العميل (الآجل)
  if (params.remainingCredit > 0) {
    lines.push({
      accountId: 'acc-receivable',
      accountName: `Customer: ${params.customerName}`,
      accountNameAr: `العميل: ${params.customerName}`,
      debit: params.remainingCredit,
      credit: 0,
      memo: 'مديونية آقلة',
    });
  }

  // الدائن: إيراد المبيعات
  if (params.subtotalNet > 0) {
    lines.push({
      accountId: 'acc-sales-revenue',
      accountName: 'Sales Revenue',
      accountNameAr: 'إيرادات المبيعات',
      debit: 0,
      credit: params.subtotalNet,
      memo: 'صافي الفاتورة',
    });
  }

  // الدائن: ضريبة المبيعات المستحقة
  if (params.taxAmount > 0) {
    lines.push({
      accountId: 'acc-vat-output',
      accountName: 'VAT Output Liability',
      accountNameAr: 'ضريبة القيمة المضافة المستحقة',
      debit: 0,
      credit: params.taxAmount,
      memo: 'ضريبة مبيعات',
    });
  }

  return lines;
}
