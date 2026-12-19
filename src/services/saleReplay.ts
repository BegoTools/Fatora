import type { AppState, Item, SaleInvoice, ExchangeInvoice, ReturnInvoice, Transaction } from '@/types';
import { sameContent } from '@/db/syncLedger';
import { round6 } from '@/lib/money';
import { generateSequentialNumber } from './idAndNumbering';
import { deduplicateJournalEntryNumbers } from './journal';
import { backfillTreasuryOpeningJournals } from './treasuryControls';

const MAIN_WAREHOUSE_ID = 'wh-main';

function itemInTransit(state: Pick<AppState, 'stockTransfers'>, itemId: string): number {
  let total = 0;
  for (const tr of state.stockTransfers ?? []) {
    const status = tr.status ?? 'posted';
    if (status !== 'in_transit' && status !== 'partially_received') continue;
    for (const line of tr.items) {
      if (line.itemId !== itemId) continue;
      const remaining = round6(line.quantity - (line.receivedQuantity ?? 0));
      if (remaining > 0) total = round6(total + remaining);
    }
  }
  return total;
}

function itemWarehouseLines(item: Item, inTransitQuantity = 0): Array<{ warehouseId: string; quantity: number }> {
  const total = round6(Number(item.stockQuantity) || 0);
  const recorded = item.stockByWarehouse ?? [];
  if (!recorded.length) {
    return [{ warehouseId: MAIN_WAREHOUSE_ID, quantity: round6(total - inTransitQuantity) }];
  }
  const merged = new Map<string, number>();
  for (const line of recorded) {
    merged.set(line.warehouseId, round6((merged.get(line.warehouseId) ?? 0) + (Number(line.quantity) || 0)));
  }
  if (!merged.has(MAIN_WAREHOUSE_ID)) {
    const recordedSum = [...merged.values()].reduce((s, q) => round6(s + q), 0);
    const implicitMain = round6(total - inTransitQuantity - recordedSum);
    if (Math.abs(implicitMain) > 1e-6) merged.set(MAIN_WAREHOUSE_ID, implicitMain);
  }
  return [...merged.entries()].map(([warehouseId, quantity]) => ({ warehouseId, quantity }));
}

function itemWarehouseQty(item: Item, warehouseId: string, inTransitQuantity = 0): number {
  return itemWarehouseLines(item, inTransitQuantity).find(l => l.warehouseId === warehouseId)?.quantity ?? 0;
}

export interface SaleReplayHandler {
  (cloudState: AppState, unsyncedSales: SaleInvoice[], unsyncedReturns: ReturnInvoice[], unsyncedExchanges: ExchangeInvoice[]): AppState;
}

export interface ExpenseReplayHandler {
  (cloudState: AppState, unsyncedExpenses: Transaction[]): AppState;
}

let registeredReplayHandler: SaleReplayHandler | null = null;
let registeredExpenseReplayHandler: ExpenseReplayHandler | null = null;

/**
 * Registers the reducer-backed replay function from AppContext without
 * creating a circular import between fileStore and AppContext.
 */
export function registerConflictReplayHandler(handler: SaleReplayHandler): void {
  registeredReplayHandler = handler;
}

export function getRegisteredConflictReplayHandler(): SaleReplayHandler | null {
  return registeredReplayHandler;
}

export function registerExpenseReplayHandler(handler: ExpenseReplayHandler): void {
  registeredExpenseReplayHandler = handler;
}

export function getRegisteredExpenseReplayHandler(): ExpenseReplayHandler | null {
  return registeredExpenseReplayHandler;
}

/**
 * Ensures any newly added journal entries in `mergedState` never collide on
 * `entryNumber` (e.g. JV-00001) with existing `cloudState.journalEntries`.
 */
export function deduplicateMergedJournalNumbers(cloudState: AppState, mergedState: AppState): AppState {
  const mergedEntries = mergedState.journalEntries ?? [];
  if (!mergedEntries.length) return mergedState;
  // Ensure existing cloud entries retain priority over newly merged entries
  // when deduplicating colliding JV-##### numbers.
  const cloudIds = new Set((cloudState.journalEntries ?? []).map(j => j.id));
  const ordered = [
    ...mergedEntries.filter(j => cloudIds.has(j.id)),
    ...mergedEntries.filter(j => !cloudIds.has(j.id)),
  ];
  const { entries, renumbered } = deduplicateJournalEntryNumbers(ordered);
  if (!renumbered.length) return mergedState;
  const byId = new Map(entries.map(e => [e.id, e]));
  return {
    ...mergedState,
    journalEntries: mergedEntries.map(e => byId.get(e.id) ?? e),
  };
}

export function computeNextInvoiceNumbers(
  cloudState: AppState,
  unsyncedSales: SaleInvoice[],
): { renumberedSales: SaleInvoice[]; renamedNumbers: Array<{ from: string; to: string }> } {
  const existingNumbers = new Set((cloudState.salesInvoices || []).map(s => s.invoiceNumber));
  const runningNumbers = (cloudState.salesInvoices || []).map(s => s.invoiceNumber);
  const renamedNumbers: Array<{ from: string; to: string }> = [];

  const sorted = [...unsyncedSales].sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
  const renumberedSales = sorted.map(sale => {
    let nextNumber = sale.invoiceNumber;
    if (existingNumbers.has(nextNumber)) {
      nextNumber = generateSequentialNumber('INV', runningNumbers);
      renamedNumbers.push({ from: sale.invoiceNumber, to: nextNumber });
    }
    existingNumbers.add(nextNumber);
    runningNumbers.push(nextNumber);
    return {
      ...sale,
      invoiceNumber: nextNumber,
      notes: nextNumber !== sale.invoiceNumber
        ? `${sale.notes ? `${sale.notes} | ` : ''}Re-numbered from ${sale.invoiceNumber} on sync merge`
        : sale.notes,
    };
  });

  return { renumberedSales, renamedNumbers };
}

type ReviewIssue = 'missing_base' | 'different_content' | 'other_changes' | 'stock' | 'rejected' | 'no_new_documents';
type Document = SaleInvoice | ReturnInvoice | ExchangeInvoice;
type Difference = { section: string; ids: string[]; details: string[] };
export interface SyncConflictSummary {
  version: number;
  generation: number;
  issue?: ReviewIssue;
  differences: Difference[];
  documents: { id: string; number: string; side: 'local' | 'cloud' | 'both'; warehouse?: string }[];
  corrections: { from: string; to: string }[];
  local: ReturnType<typeof totals>;
  cloud: ReturnType<typeof totals>;
  merged?: ReturnType<typeof totals>;
  canAccept: boolean;
  canReplace: boolean;
}

function totals(state: AppState) {
  const sum = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0) * 100) / 100;
  return {
    stock: (state.items ?? []).map(item => ({
      id: item.id,
      name: item.name,
      quantity: item.stockQuantity,
      byWarehouse: itemWarehouseLines(item, itemInTransit(state, item.id)),
    })),
    cash: sum((state.treasuryAccounts ?? []).map(account => account.balance)),
    journals: (state.journalEntries ?? []).length,
    debit: sum((state.journalEntries ?? []).map(j => j.totalDebit)),
    credit: sum((state.journalEntries ?? []).map(j => j.totalCredit)),
  };
}

function rowsById<T extends { id: string }>(rows: T[] = []) {
  return new Map(rows.map(row => [row.id, row]));
}

function differences(a: AppState, b: AppState): Difference[] {
  const sections = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof AppState)[]);
  return [...sections].flatMap(section => {
    const left = a[section], right = b[section];
    if (sameContent(left, right)) return [];
    const rows = (value: unknown) => Array.isArray(value) ? rowsById(value) : new Map<string, unknown>();
    const x = rows(left), y = rows(right);
    const ids = [...new Set([...x.keys(), ...y.keys()])].filter(id => !sameContent(x.get(id), y.get(id)));
    const details: string[] = [];
    // Restrict values to business fields. Avoid rendering credentials, binary
    // logos, raw user profiles or full invoice templates in the dialog.
    const fields = ['name', 'stockQuantity', 'salePrice', 'balance', 'amount', 'total', 'totalDebit', 'totalCredit',
      'paid', 'remaining', 'invoiceNumber', 'referenceNumber', 'footerTextEn', 'footerTextAr', 'thankYouEn', 'thankYouAr', 'templateId', 'renderer', 'version', 'accentColor', 'showLogo', 'showQr'];
    function describe(left: unknown, right: unknown, id?: string) {
      const l = left as Record<string, unknown> | undefined, r = right as Record<string, unknown> | undefined;
      const changed = fields.filter(field => !sameContent(l?.[field], r?.[field]));
      const extra: string[] = [];
      if (section === 'invoiceDesign') {
        const lUniv = l?.universal as { table?: { columns?: Array<{ visible?: boolean }> }; blocks?: unknown[] } | undefined;
        const rUniv = r?.universal as { table?: { columns?: Array<{ visible?: boolean }> }; blocks?: unknown[] } | undefined;
        if (!sameContent(lUniv?.table?.columns, rUniv?.table?.columns)) {
          const lc = (lUniv?.table?.columns || []).filter(c => c.visible !== false).length;
          const rc = (rUniv?.table?.columns || []).filter(c => c.visible !== false).length;
          extra.push(`tableColumns ${lc} / ${rc}`);
        }
        if (!sameContent(lUniv?.blocks, rUniv?.blocks)) {
          extra.push(`customBlocks ${(lUniv?.blocks || []).length} / ${(rUniv?.blocks || []).length}`);
        }
      }
      if (!changed.length && !extra.length) return;
      const name = l?.name ?? r?.name ?? id ?? section;
      const parts = [
        ...changed.map(key => key + ' ' + String(l?.[key] ?? '—').slice(0, 100) + ' / ' + String(r?.[key] ?? '—').slice(0, 100)),
        ...extra,
      ];
      details.push(String(name) + ' · ' + parts.join(', '));
    }
    if (section !== 'users') {
      if (ids.length) ids.forEach(id => describe(x.get(id), y.get(id), id));
      else describe(left, right);
    }
    return [{ section, ids, details }];
  });
}

// Only IDs and creation times generated by replay on NEW side effects can
// vary. Compare every other field, including unrelated edits and deletions.
function comparable(state: AppState, base: AppState) {
  function generated<T extends { id: string; createdAt: string }>(rows: T[], old: T[], timestamp: boolean) {
    const existing = rowsById(old);
    return (rows ?? []).map(row => existing.has(row.id) ? row : {
      ...row, id: undefined, createdAt: timestamp ? undefined : row.createdAt,
    });
  }
  const customers = rowsById(base.customers);
  return {
    ...state,
    customers: state.customers.map(customer => {
      const old = customers.get(customer.id);
      return old && !sameContent(customer.loyalty, old.loyalty) ? { ...customer, updatedAt: undefined } : customer;
    }),
    transactions: generated(state.transactions, base.transactions, false),
    journalEntries: generated(state.journalEntries ?? [], base.journalEntries ?? [], true),
    auditLogs: generated(state.auditLogs, base.auditLogs, true),
  };
}

const documents = (s: AppState): Document[] => [...s.salesInvoices ?? [], ...s.returns ?? [], ...s.exchanges ?? []];
const numberOf = (d: Document) => 'invoiceNumber' in d ? d.invoiceNumber : 'returnNumber' in d ? d.returnNumber : d.exchangeNumber;

function preservesEvidence(source: AppState, destination: AppState) {
  // A choice of one complete copy must never silently remove financial records.
  const required = ['salesInvoices', 'returns', 'exchanges', 'purchaseInvoices', 'transactions',
    'journalEntries', 'customerTransactions', 'paymentAllocations', 'creditDebitNotes', 'customerAdjustments'] as const;
  return required.every(section => {
    const target = rowsById<{ id: string }>(destination[section]);
    return (source[section] ?? []).every(row => sameContent(row, target.get(row.id)));
  });
}

export function planSyncReview(local: AppState, cloud: AppState, base: AppState | null, version: number, generation: number) {
  const here = rowsById(documents(local)), there = rowsById(documents(cloud));
  const changed = [...new Set([...here.keys(), ...there.keys()])].filter(id => !sameContent(here.get(id), there.get(id)));
  const summary: SyncConflictSummary = {
    version, generation, differences: differences(local, cloud),
    documents: changed.map(id => {
      const doc = here.get(id) ?? there.get(id)!;
      const warehouse = 'replacementWarehouseId' in doc
        ? (doc.replacementWarehouseId || doc.warehouseId || doc.returnWarehouseId)
        : doc.warehouseId;
      return {
        id,
        number: numberOf(doc),
        side: here.has(id) ? there.has(id) ? 'both' : 'local' : 'cloud',
        warehouse,
      };
    }),
    local: totals(local), cloud: totals(cloud), corrections: [],
    canAccept: preservesEvidence(local, cloud), canReplace: preservesEvidence(cloud, local),
  };
  const blocked = (issue: ReviewIssue) => ({ summary: { ...summary, issue }, merged: null });
  if (here.size !== documents(local).length || there.size !== documents(cloud).length ||
    summary.documents.some(d => d.side === 'both')) return blocked('different_content');
  const replay = getRegisteredConflictReplayHandler();
  if (!base || !replay) return blocked('missing_base');
  const original = rowsById(documents(base));
  const isNew = (row: Document) => !original.has(row.id);
  const sales = local.salesInvoices.filter(isNew);
  const returns = local.returns.filter(isNew);
  const exchanges = local.exchanges.filter(isNew);
  const pending = (doc: Document) => !there.has(doc.id);
  const { renumberedSales, renamedNumbers } = computeNextInvoiceNumbers(cloud, sales.filter(pending));
  summary.corrections = renamedNumbers;
  const link = <T extends ReturnInvoice | ExchangeInvoice>(doc: T) => {
    const sale = renumberedSales.find(row => row.id === doc.originalInvoiceId);
    return sale ? { ...doc, originalInvoiceNumber: sale.invoiceNumber } : doc;
  };
  const pendingReturns = returns.filter(pending).map(link);
  const pendingExchanges = exchanges.filter(pending).map(link);
  if (!renumberedSales.length && !pendingReturns.length && !pendingExchanges.length) return blocked('no_new_documents');

  try {
    const reproduced = replay(structuredClone(base), sales, returns, exchanges);
    const reproducedMatches = sameContent(comparable(reproduced, base), comparable(local, base))
      || sameContent(comparable(backfillTreasuryOpeningJournals(reproduced), base), comparable(local, base));
    if (!reproducedMatches) return blocked('other_changes');
    if (!cloud.sectorProfile?.allowNegativeStock) {
      const stockKey = (itemId: string, warehouseId: string) => `${itemId}::${warehouseId}`;
      const stockByItemWarehouse = new Map<string, number>();
      const inTransitByItem = new Map<string, number>();
      const itemMap = new Map(cloud.items.map(item => [item.id, item]));
      for (const item of cloud.items) {
        const inTransit = itemInTransit(cloud, item.id);
        inTransitByItem.set(item.id, inTransit);
        for (const row of itemWarehouseLines(item, inTransit)) {
          stockByItemWarehouse.set(stockKey(item.id, row.warehouseId), row.quantity);
        }
      }
      const getWhQty = (itemId: string, warehouseId: string) => {
        const key = stockKey(itemId, warehouseId);
        if (stockByItemWarehouse.has(key)) return stockByItemWarehouse.get(key)!;
        const item = itemMap.get(itemId);
        return item ? itemWarehouseQty(item, warehouseId, inTransitByItem.get(itemId) ?? 0) : 0;
      };
      const saleById = new Map<string, SaleInvoice>([
        ...(cloud.salesInvoices ?? []).map(s => [s.id, s] as const),
        ...renumberedSales.map(s => [s.id, s] as const),
      ]);
      const chronological = [
        ...renumberedSales.map(doc => ({ kind: 'sale' as const, createdAt: doc.createdAt || '', doc })),
        ...pendingReturns.map(doc => ({ kind: 'return' as const, createdAt: doc.createdAt || '', doc })),
        ...pendingExchanges.map(doc => ({ kind: 'exchange' as const, createdAt: doc.createdAt || '', doc })),
      ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

      for (const entry of chronological) {
        if (entry.kind === 'sale') {
          const sale = entry.doc;
          if (sale.lifecycleStatus && sale.lifecycleStatus !== 'posted') continue;
          const whId = sale.warehouseId || MAIN_WAREHOUSE_ID;
          for (const line of sale.items) {
            const remaining = round6(getWhQty(line.itemId, whId) - line.quantity);
            if (remaining < -0.000001) return blocked('stock');
            stockByItemWarehouse.set(stockKey(line.itemId, whId), remaining);
          }
        } else if (entry.kind === 'return') {
          const ret = entry.doc;
          const orig = ret.originalInvoiceId ? saleById.get(ret.originalInvoiceId) : undefined;
          const whId = ret.warehouseId || orig?.warehouseId || MAIN_WAREHOUSE_ID;
          for (const line of ret.items) {
            const nextQty = round6(getWhQty(line.itemId, whId) + line.quantity);
            stockByItemWarehouse.set(stockKey(line.itemId, whId), nextQty);
          }
        } else {
          const ex = entry.doc;
          const orig = ex.originalInvoiceId ? saleById.get(ex.originalInvoiceId) : undefined;
          const retWhId = ex.returnWarehouseId || ex.warehouseId || orig?.warehouseId || MAIN_WAREHOUSE_ID;
          const repWhId = ex.replacementWarehouseId || ex.warehouseId || retWhId;
          for (const line of ex.returnedItems) {
            const nextQty = round6(getWhQty(line.itemId, retWhId) + line.quantity);
            stockByItemWarehouse.set(stockKey(line.itemId, retWhId), nextQty);
          }
          for (const line of ex.newItems) {
            const remaining = round6(getWhQty(line.itemId, repWhId) - line.quantity);
            if (remaining < -0.000001) return blocked('stock');
            stockByItemWarehouse.set(stockKey(line.itemId, repWhId), remaining);
          }
        }
      }
    }
    const replayed = replay(structuredClone(cloud), renumberedSales, pendingReturns, pendingExchanges);
    const merged = deduplicateMergedJournalNumbers(cloud, replayed);
    const result = rowsById(documents(merged));
    const expected = [...renumberedSales, ...pendingReturns, ...pendingExchanges];
    if (expected.some(row => !sameContent(result.get(row.id), row))) return blocked('rejected');
    for (const sale of renumberedSales) {
      if (sale.lifecycleStatus && sale.lifecycleStatus !== 'posted') continue;
      const journal = (merged.journalEntries ?? []).filter(j => j.sourceId === sale.id && j.sourceType === 'sale');
      if ((sale.tenders ?? []).some(t => merged.transactions.filter(row =>
        row.tenderId === t.id && row.accountId === t.accountId && row.amount === t.amount &&
        row.referenceNumber === sale.invoiceNumber).length !== 1)) return blocked('rejected');
      if (journal.length !== 1 || journal[0].totalDebit !== journal[0].totalCredit) return blocked('rejected');
    }
    summary.merged = totals(merged);
    return { summary, merged };
  } catch {
    return blocked('rejected');
  }
}

function stripScopedCostFields(row: unknown): unknown {
  if (!row || typeof row !== 'object') return row;
  const obj = { ...(row as Record<string, unknown>) };
  delete obj.costPending;
  delete obj.costRedacted;
  delete obj.updatedAt;
  for (const field of ['items', 'returnedItems', 'newItems'] as const) {
    if (Array.isArray(obj[field])) {
      obj[field] = (obj[field] as Array<Record<string, unknown>>).map(line => {
        if (!line || typeof line !== 'object') return line;
        const copy = { ...line };
        delete copy.unitCost;
        return copy;
      });
    }
  }
  return obj;
}

function stripDerivedMasterFields(section: string, row: unknown, redactedCosts: boolean): unknown {
  if (!row || typeof row !== 'object') return row;
  const obj = { ...(row as Record<string, unknown>) };
  delete obj.updatedAt;
  if (section === 'items') {
    delete obj.stockQuantity;
    delete obj.stockByWarehouse;
    if (redactedCosts) {
      delete obj.purchasePrice;
      delete obj.averageCost;
      delete obj.costRedacted;
    }
  } else if (section === 'customers') {
    delete obj.balance;
    delete obj.loyalty;
  } else if (section === 'suppliers' || section === 'treasuryAccounts') {
    delete obj.balance;
  }
  return obj;
}

/**
 * Returns true ONLY when we can mathematically prove `local` contains ZERO
 * unsynced local work that is missing from `cloud` (e.g., the device is merely
 * behind cloud at v139 vs v147, or its local writes already landed on cloud).
 * Never returns true if local has unpushed documents, config edits, or manual
 * adjustments missing from `cloud`.
 */
export function hasNoUnsyncedLocalWork(
  local: AppState,
  cloud: AppState,
  base: AppState | null,
): boolean {
  if (sameContent(local, cloud)) return true;
  if (base && sameContent(local, base)) return true;

  const redactedCosts = (cloud.items ?? []).some(item => item.costRedacted)
    || (cloud.salesInvoices ?? []).some(s => s.costPending);

  const singletonKeys = ['company', 'invoiceDesign', 'sectorProfile', 'lockedTreasuryAccounts'] as const;
  for (const key of singletonKeys) {
    if (base) {
      if (!sameContent(local[key], base[key]) && !sameContent(local[key], cloud[key])) {
        return false;
      }
    } else if (!sameContent(local[key], cloud[key])) {
      return false;
    }
  }

  const documentSections = [
    'salesInvoices', 'returns', 'exchanges', 'purchaseInvoices',
    'customerTransactions', 'customerAdjustments', 'creditDebitNotes', 'paymentAllocations',
    'attendanceRecords', 'payrollRecords', 'employeeAdvances', 'installments',
    'maintenanceReceipts', 'stockTransfers', 'stockCounts', 'bundleAssemblies',
  ] as const;

  let localAddedCommittedDoc = false;

  for (const section of documentSections) {
    const localRows = (local[section] ?? []) as Array<{ id: string }>;
    const cloudRows = (cloud[section] ?? []) as Array<{ id: string }>;
    const baseRows = (base?.[section] ?? []) as Array<{ id: string }>;
    const cloudMap = rowsById(cloudRows);
    const baseMap = rowsById(baseRows);
    const localMap = rowsById(localRows);

    // If section is redacted/empty on cloud and local never modified it relative to base, skip.
    if (base && cloudRows.length === 0 && sameContent(localRows, baseRows)) continue;

    for (const row of localRows) {
      const cloudRow = cloudMap.get(row.id);
      if (base) {
        const baseRow = baseMap.get(row.id);
        if (!baseRow) {
          if (!cloudRow) return false;
          if (!sameContent(stripScopedCostFields(row), stripScopedCostFields(cloudRow))) return false;
          localAddedCommittedDoc = true;
        } else if (!sameContent(baseRow, row)) {
          if (!cloudRow) return false;
          if (!sameContent(stripScopedCostFields(row), stripScopedCostFields(cloudRow))) return false;
          localAddedCommittedDoc = true;
        }
      } else {
        if (!cloudRow) return false;
        if (!sameContent(stripScopedCostFields(row), stripScopedCostFields(cloudRow))) return false;
      }
    }

    if (base) {
      for (const baseRow of baseRows) {
        if (!localMap.has(baseRow.id) && cloudMap.has(baseRow.id)) {
          return false;
        }
      }
    }
  }

  // Transactions: account for scoped views that filter transactions by category/type for non-treasury roles.
  {
    const localTxns = local.transactions ?? [];
    const cloudTxns = cloud.transactions ?? [];
    const baseTxns = base?.transactions ?? [];
    const cloudMap = rowsById(cloudTxns);
    const baseMap = rowsById(baseTxns);
    const localMap = rowsById(localTxns);
    const cloudDocNumbers = new Set<string>([
      ...(cloud.salesInvoices ?? []).map(s => s.invoiceNumber),
      ...(cloud.returns ?? []).map(r => r.returnNumber),
      ...(cloud.exchanges ?? []).map(e => e.exchangeNumber),
    ]);
    const isScopedFilteredTxn = (tx: Transaction) =>
      tx.category !== 'Sales'
      && tx.category !== 'Returns'
      && tx.type !== 'expense'
      && Boolean(tx.referenceNumber && cloudDocNumbers.has(tx.referenceNumber));

    for (const tx of localTxns) {
      const cloudTx = cloudMap.get(tx.id);
      if (base) {
        const baseTx = baseMap.get(tx.id);
        if (!baseTx) {
          if (cloudTx) {
            if (!sameContent(stripScopedCostFields(tx), stripScopedCostFields(cloudTx))) return false;
            localAddedCommittedDoc = true;
          } else if (!isScopedFilteredTxn(tx)) {
            return false;
          }
        } else if (!sameContent(baseTx, tx)) {
          if (!cloudTx || !sameContent(stripScopedCostFields(tx), stripScopedCostFields(cloudTx))) return false;
          localAddedCommittedDoc = true;
        }
      } else if (!cloudTx) {
        if (!isScopedFilteredTxn(tx)) return false;
      } else if (!sameContent(stripScopedCostFields(tx), stripScopedCostFields(cloudTx))) {
        return false;
      }
    }

    if (base) {
      for (const baseTx of baseTxns) {
        if (!localMap.has(baseTx.id) && cloudMap.has(baseTx.id)) return false;
      }
    }
  }

  // Master & derived-balance entities.
  const masterSections = ['items', 'customers', 'suppliers', 'treasuryAccounts'] as const;
  for (const section of masterSections) {
    const localRows = (local[section] ?? []) as Array<{ id: string }>;
    const cloudRows = (cloud[section] ?? []) as Array<{ id: string }>;
    const baseRows = (base?.[section] ?? []) as Array<{ id: string }>;
    const cloudMap = rowsById(cloudRows);
    const baseMap = rowsById(baseRows);
    const localMap = rowsById(localRows);

    if (base && cloudRows.length === 0 && sameContent(localRows, baseRows)) continue;

    for (const row of localRows) {
      const cloudRow = cloudMap.get(row.id);
      if (!cloudRow) return false;
      const localMaster = stripDerivedMasterFields(section, row, redactedCosts);
      const cloudMaster = stripDerivedMasterFields(section, cloudRow, redactedCosts);
      if (base) {
        const baseRow = baseMap.get(row.id);
        if (!baseRow) {
          if (!sameContent(localMaster, cloudMaster)) return false;
        } else if (!sameContent(baseRow, row)) {
          const baseMaster = stripDerivedMasterFields(section, baseRow, redactedCosts);
          if (!sameContent(baseMaster, localMaster) && !sameContent(localMaster, cloudMaster)) {
            return false;
          }
          // If only derived fields (stock/balance) changed locally without any
          // committed local document explaining it, treat it as an unpushed manual edit.
          if (sameContent(baseMaster, localMaster) && !localAddedCommittedDoc && !sameContent(row, cloudRow)) {
            return false;
          }
        }
      } else if (!sameContent(localMaster, cloudMaster)) {
        return false;
      }
    }

    if (base) {
      for (const baseRow of baseRows) {
        if (!localMap.has(baseRow.id) && cloudMap.has(baseRow.id)) return false;
      }
    }
  }

  // Catalog / organizational entities.
  const orgSections = [
    'categories', 'employees', 'fixedAssets', 'warehouses', 'branches', 'branchMemberships', 'warehouseMemberships',
  ] as const;
  for (const section of orgSections) {
    const localRows = (local[section] ?? []) as Array<{ id: string }>;
    const cloudRows = (cloud[section] ?? []) as Array<{ id: string }>;
    const baseRows = (base?.[section] ?? []) as Array<{ id: string }>;
    const cloudMap = rowsById(cloudRows);
    const baseMap = rowsById(baseRows);
    const localMap = rowsById(localRows);

    if (base && cloudRows.length === 0 && sameContent(localRows, baseRows)) continue;
    if (!base && cloudRows.length === 0 && localRows.length > 0) {
      // On scoped views, employees/fixedAssets/categories may be redacted on cloud;
      // only fail if local has rows on a non-redacted section.
      if (section === 'warehouses' || section === 'branches') return false;
      continue;
    }

    for (const row of localRows) {
      const cloudRow = cloudMap.get(row.id);
      if (base) {
        const baseRow = baseMap.get(row.id);
        if (!baseRow) {
          if (!cloudRow || !sameContent(row, cloudRow)) return false;
        } else if (!sameContent(baseRow, row) && (!cloudRow || !sameContent(row, cloudRow))) {
          return false;
        }
      } else if (!cloudRow || !sameContent(row, cloudRow)) {
        return false;
      }
    }

    if (base) {
      for (const baseRow of baseRows) {
        if (!localMap.has(baseRow.id) && cloudMap.has(baseRow.id)) return false;
      }
    }
  }

  // Journal entries (may be redacted to [] for non-admin scoped views).
  {
    const localJournals = local.journalEntries ?? [];
    const cloudJournals = cloud.journalEntries ?? [];
    const baseJournals = base?.journalEntries ?? [];
    const cloudById = rowsById(cloudJournals);
    const baseById = rowsById(baseJournals);
    const cloudPostingKeys = new Set(cloudJournals.map(j => j.postingKey).filter(Boolean));
    const cloudSourceIds = new Set<string>([
      ...(cloud.salesInvoices ?? []).map(s => s.id),
      ...(cloud.returns ?? []).map(r => r.id),
      ...(cloud.exchanges ?? []).map(e => e.id),
      ...(cloud.transactions ?? []).map(t => t.id),
    ]);

    for (const entry of localJournals) {
      if (base && baseById.has(entry.id) && sameContent(baseById.get(entry.id), entry)) continue;
      if (cloudById.has(entry.id)) continue;
      if (entry.postingKey && cloudPostingKeys.has(entry.postingKey)) continue;
      if (cloudJournals.length === 0 && entry.sourceId && cloudSourceIds.has(entry.sourceId)) continue;
      return false;
    }
  }

  // Generic exhaustive fallback over ALL remaining top-level AppState keys
  // (e.g. users, loyaltyTiers, coupons, customerSegments, segmentPriceRules,
  // marginPolicy, teamLicenseKey, customUnits, etc.) so offline edits to any
  // non-document setting/table are never silently discarded.
  const handledKeys = new Set<string>([
    ...singletonKeys,
    ...documentSections,
    ...masterSections,
    ...orgSections,
    'activeBranchId',
    'transactions',
    'journalEntries',
    'notifications',
  ]);
  const localRecord = local as unknown as Record<string, unknown>;
  const cloudRecord = cloud as unknown as Record<string, unknown>;
  const baseRecord = base as unknown as Record<string, unknown> | null;
  const remainingKeys = new Set<string>([
    ...Object.keys(localRecord),
    ...Object.keys(cloudRecord),
    ...(baseRecord ? Object.keys(baseRecord) : []),
  ]);
  for (const key of remainingKeys) {
    if (handledKeys.has(key)) continue;
    const localVal = localRecord[key];
    const cloudVal = cloudRecord[key];
    if (sameContent(localVal, cloudVal)) continue;

    // Non-admin scoped reads intentionally redact teamLicenseKey and auditLogs.
    if (key === 'teamLicenseKey' && cloudVal === undefined) {
      if (baseRecord && !sameContent(localVal, baseRecord[key])) return false;
      continue;
    }
    if (key === 'auditLogs') {
      const cloudAudits = Array.isArray(cloudVal) ? cloudVal : [];
      if (cloudAudits.length === 0) {
        if (baseRecord && !sameContent(localVal, baseRecord[key]) && !localAddedCommittedDoc) return false;
        continue;
      }
      if (baseRecord && sameContent(localVal, baseRecord[key])) continue;
      const cloudAuditMap = rowsById(cloudAudits as Array<{ id: string }>);
      const baseAuditMap = rowsById((Array.isArray(baseRecord?.[key]) ? baseRecord[key] : []) as Array<{ id: string }>);
      const localAudits = Array.isArray(localVal) ? (localVal as Array<{ id: string }>) : [];
      const hasUnsyncedAudit = localAudits.some(row => !baseAuditMap.has(row.id) && !cloudAuditMap.has(row.id));
      if (hasUnsyncedAudit) return false;
      continue;
    }

    if (baseRecord) {
      if (!sameContent(localVal, baseRecord[key])) return false;
    } else {
      return false;
    }
  }

  return true;
}

/**
 * Attempts a strictly verified, zero-data-loss automatic merge for clean
 * concurrent writes (disjoint POS sales/returns/exchanges OR disjoint expenses)
 * when `base` is available. Returns `null` if ANY conflict, oversell, mixed
 * edit, or unverified change is detected so manual conflict review takes over.
 */
export function planAutoMerge(
  local: AppState,
  cloud: AppState,
  base: AppState | null,
  version: number,
  generation: number,
): { merged: AppState; corrections: { from: string; to: string }[] } | null {
  if (!base) return null;

  // 1. Try standard reducer-verified sale / return / exchange replay first.
  //    Never silently renumber an already-issued/printed invoice; if invoice
  //    numbers collided (corrections.length > 0), escalate to Sync Review.
  const salePlan = planSyncReview(local, cloud, base, version, generation);
  if (salePlan.merged && !salePlan.summary.issue && salePlan.summary.corrections.length === 0) {
    return {
      merged: salePlan.merged,
      corrections: [],
    };
  }

  // 2. Try reducer-verified disjoint expense replay (e.g. Accountant saved an
  //    expense while Cashier sold on another device).
  const expenseReplay = getRegisteredExpenseReplayHandler();
  if (!expenseReplay) return null;

  const baseTxIds = new Set((base.transactions ?? []).map(t => t.id));
  const cloudTxIds = new Set((cloud.transactions ?? []).map(t => t.id));
  const localNewTxns = (local.transactions ?? []).filter(t => !baseTxIds.has(t.id));
  if (!localNewTxns.length || localNewTxns.some(t => t.type !== 'expense')) return null;
  const pendingExpenses = localNewTxns.filter(t => !cloudTxIds.has(t.id));
  if (!pendingExpenses.length) return null;

  try {
    // Prove mathematically that the ONLY delta between `base` and `local` was
    // these exact expense transactions (zero other edits would be dropped).
    const reproduced = expenseReplay(structuredClone(base), localNewTxns);
    const reproducedMatches = sameContent(comparable(reproduced, base), comparable(local, base))
      || sameContent(comparable(backfillTreasuryOpeningJournals(reproduced), base), comparable(local, base));
    if (!reproducedMatches) return null;

    // Replay the pending expenses onto `cloud` and deduplicate JV numbers.
    const replayed = expenseReplay(structuredClone(cloud), pendingExpenses);
    const merged = deduplicateMergedJournalNumbers(cloud, replayed);
    const mergedTxMap = rowsById(merged.transactions ?? []);
    if (pendingExpenses.some(exp => !sameContent(mergedTxMap.get(exp.id), exp))) return null;
    for (const exp of pendingExpenses) {
      const journals = (merged.journalEntries ?? []).filter(
        j => j.sourceId === exp.id && j.sourceType === 'payment',
      );
      if (journals.length !== 1 || journals[0].totalDebit !== journals[0].totalCredit) return null;
    }
    return { merged, corrections: [] };
  } catch {
    return null;
  }
}
