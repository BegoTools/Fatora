import type { AppState, Item, SaleInvoice, ExchangeInvoice, ReturnInvoice } from '@/types';
import { sameContent } from '@/db/syncLedger';
import { round6 } from '@/lib/money';
import { generateSequentialNumber } from './idAndNumbering';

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

let registeredReplayHandler: SaleReplayHandler | null = null;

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
    if (!sameContent(comparable(reproduced, base), comparable(local, base))) return blocked('other_changes');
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
    const merged = replay(structuredClone(cloud), renumberedSales, pendingReturns, pendingExchanges);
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
