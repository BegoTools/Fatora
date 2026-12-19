import type { AppState, JournalEntry, TenderAllocation } from '@/types';
import { isOperatingExpenseTransaction, isOperatingIncomeTransaction } from './financials';
import { round2 } from '@/lib/money';
import { getDocumentDate, inDateRange, isPosted } from './reporting';

// Unassigned legacy entries are attributable only through an unambiguous source.
export function scopeFinancials(state: AppState, branch = state.activeBranchId): AppState {
  if (!branch) return state;
  const belongs = (row: { branchId?: string }) => row.branchId === branch;
  const sources = new Map<string, string | undefined>();
  function link(key: string, id?: string) {
    sources.set(key, sources.has(key) && sources.get(key) !== id ? undefined : id);
  }
  for (const doc of [...state.salesInvoices, ...state.purchaseInvoices]) {
    const type = 'supplierId' in doc ? 'purchase' : 'sale';
    link(type + ':' + doc.id, doc.branchId);
    link(type + ':rev:' + doc.id, doc.branchId);
    link('payment:' + doc.id, doc.branchId);
  }
  for (const doc of [...state.returns, ...state.exchanges]) link('return:' + doc.id, doc.branchId);
  for (const note of state.creditDebitNotes || []) link((note.settlementMode === 'cash' ? 'payment:' : 'adjustment:') + note.id, note.branchId);
  for (const tr of state.transactions) {
    link('payment:' + tr.id, tr.branchId);
    if (tr.referenceNumber) {
      link('payment:' + tr.referenceNumber, tr.branchId);
      link('opening:' + tr.referenceNumber, tr.branchId);
      link('manual:' + tr.referenceNumber, tr.branchId);
    }
  }
  for (const acc of state.treasuryAccounts || []) {
    link('opening:open:' + acc.id, acc.branchId);
    link('opening:OPEN-' + acc.id, acc.branchId);
    link('manual:OPEN-' + acc.id, acc.branchId);
  }
  return {
    ...state, activeBranchId: branch,
    salesInvoices: state.salesInvoices.filter(belongs), purchaseInvoices: state.purchaseInvoices.filter(belongs),
    returns: state.returns.filter(belongs), exchanges: state.exchanges.filter(belongs),
    creditDebitNotes: (state.creditDebitNotes || []).filter(belongs), transactions: state.transactions.filter(belongs),
    journalEntries: (state.journalEntries || []).filter(j => (j.branchId || sources.get(j.sourceType + ':' + j.sourceId)) === branch),
    fixedAssets: state.fixedAssets.filter(a => 'branchId' in a && a.branchId === branch),
    customers: state.customers.filter(belongs), treasuryAccounts: state.treasuryAccounts.filter(belongs),
  };
}

type Status = 'matched' | 'missing' | 'duplicate' | 'different' | 'pending' | 'manual' | 'unlinked' | 'other';
type Balances = Map<string, number>;
function add(lines: Balances, id: string, amount: number) {
  lines.set(id, round2((lines.get(id) || 0) + amount));
}
const cost = (items: { quantity: number; unitCost?: number }[]) =>
  round2(items.reduce((sum, i) => sum + i.quantity * (i.unitCost ?? 0), 0));

export interface DuplicateJournalNumberGroup {
  entryNumber: string;
  count: number;
  entryIds: string[];
}

/** Detects duplicate journal entry voucher numbers across distinct journal entries. */
export function findDuplicateJournalEntryNumbers(
  entries: ReadonlyArray<Pick<JournalEntry, 'id' | 'entryNumber'>> = [],
): DuplicateJournalNumberGroup[] {
  const byNumber = new Map<string, string[]>();
  for (let i = 0; i < entries.length; i += 1) {
    const num = (entries[i]?.entryNumber || '').trim();
    if (!num) continue;
    const list = byNumber.get(num) || [];
    list.push(entries[i]?.id || `idx:${i}`);
    byNumber.set(num, list);
  }
  const duplicates: DuplicateJournalNumberGroup[] = [];
  for (const [entryNumber, entryIds] of byNumber.entries()) {
    if (entryIds.length > 1) {
      duplicates.push({ entryNumber, count: entryIds.length, entryIds });
    }
  }
  return duplicates.sort((a, b) => b.count - a.count || a.entryNumber.localeCompare(b.entryNumber));
}

export function reconcileDocuments(state: AppState, from: string, to: string) {
  const rows: {
    status: Status; ref: string; date: string; type: string; total: number; tax: number; discount: number;
    fees: number; cost: number | null; inventory: number | null; party: number; cash: string; journals: string; differences: string;
  }[] = [];
  const bySource = new Map<string, JournalEntry[]>();
  const byEntryNumber = new Map<string, JournalEntry[]>();
  const used = new Set<JournalEntry>();
  const movements = new Map(state.transactions.filter(t => t.tenderId && !t.category?.endsWith('reversal')).map(t => [t.tenderId, t]));
  const journals = state.journalEntries || [];
  for (const j of journals) {
    const key = j.sourceType + ':' + j.sourceId;
    const group = bySource.get(key) || [];
    group.push(j);
    bySource.set(key, group);
    const num = (j.entryNumber || '').trim();
    if (num) {
      const numGroup = byEntryNumber.get(num) || [];
      numGroup.push(j);
      byEntryNumber.set(num, numGroup);
    }
  }

  function compare(type: string, ref: string, date: string, branch: string | undefined, entries: JournalEntry[],
    expected: Balances, total: number, tax: number, tenders: Pick<TenderAllocation, 'accountName' | 'accountId' | 'amount'>[], pending = false, discount = 0, fees = 0) {
    if (!inDateRange(date, from, to)) return;
    const delta = new Map(expected);
    const issues: string[] = [];
    const seenDupNumbers = new Set<string>();
    let duplicateNumberIssues = 0;
    for (const j of entries) {
      used.add(j);
      const num = (j.entryNumber || '').trim();
      const numPeers = num ? byEntryNumber.get(num) : undefined;
      if (num && numPeers && numPeers.length > 1 && !seenDupNumbers.has(num)) {
        seenDupNumbers.add(num);
        duplicateNumberIssues += 1;
        issues.push(`duplicate-entry-number ${num} (x${numPeers.length})`);
      }
      if (j.date !== date) issues.push(j.date);
      if (j.branchId && branch !== j.branchId) issues.push('branch');
      if (j.totalDebit !== j.totalCredit || j.totalDebit !== round2(j.lines.reduce((s, l) => s + l.debit, 0))
        || j.totalCredit !== round2(j.lines.reduce((s, l) => s + l.credit, 0))) issues.push('balance');
      for (const l of j.lines) add(delta, l.accountId, l.credit - l.debit);
    }
    if (pending) {
      // A missing or duplicate journal still needs its own status. Unknown values must stay unknown.
      delta.delete('acc-cogs');
      delta.delete('acc-inventory');
    }
    for (const [account, difference] of delta) if (difference) issues.push(account + ' ' + difference);
    const hasDuplicateEntryNumber = duplicateNumberIssues > 0;
    const hasNonDupIssues = issues.length > duplicateNumberIssues;
    const status: Status = !entries.length
      ? 'missing'
      : entries.length > 1 || (hasDuplicateEntryNumber && !hasNonDupIssues)
        ? 'duplicate'
        : pending
          ? 'pending'
          : issues.length
            ? 'different'
            : 'matched';
    rows.push({ status, ref, date, type, total, tax, discount, fees, cost: pending ? null : expected.get('acc-cogs') || 0,
      inventory: pending ? null : expected.get('acc-inventory') || 0, party: expected.get('acc-receivable') || expected.get('acc-payable') || expected.get('acc-refund-credits-payable') || 0,
      cash: tenders.map(t => (t.accountName || t.accountId) + ' ' + t.amount).join(', '),
      journals: entries.map(j => j.entryNumber).join(', '), differences: issues.join(', ') });
  }

  for (const doc of [...state.salesInvoices, ...state.purchaseInvoices]) {
    if (!isPosted(doc) && doc.lifecycleStatus !== 'reversed') continue;
    const purchase = 'supplierId' in doc;
    const type = purchase ? 'purchase' : 'sale';
    const party = purchase ? 'acc-payable' : 'acc-receivable';
    const sign = purchase ? -1 : 1;
    const tax = doc.taxAmount || 0;
    const value = purchase ? round2(doc.total - tax) : cost(doc.items);
    const pending = !purchase && (doc.costPending || doc.items.some(i => i.unitCost == null));
    const tenders = doc.tenders || [];
    const payments = bySource.get('payment:' + doc.id) || [];
    const later = new Set(payments.flatMap(j => j.tenderIds || []));
    for (const t of tenders) {
      const movement = movements.get(t.id);
      if (movement && movement.date !== getDocumentDate(doc)) later.add(t.id);
      if (!later.has(t.id)) continue;
      const peers = payments.filter(j => j.tenderIds?.includes(t.id));
      const ids = peers[0]?.tenderIds || [t.id];
      const group = tenders.filter(item => ids.includes(item.id));
      if (t !== group[0]) continue;
      const amounts: Balances = new Map();
      for (const p of group) {
        add(amounts, p.accountId || '?', sign * p.amount);
        add(amounts, party, -sign * p.amount);
      }
      compare('payment', doc.invoiceNumber, movement?.date || t.createdAt.slice(0, 10), doc.branchId, peers, amounts,
        Math.abs(amounts.get(party) || 0), 0, group);
    }
    for (const reverse of [false, true]) {
      if (reverse && (doc.lifecycleStatus !== 'reversed' || !doc.reversedAt)) continue;
      const date = reverse ? doc.reversalDate || doc.reversedAt!.slice(0, 10) : getDocumentDate(doc);
      const multiplier = reverse ? -1 : 1;
      const cash = reverse ? tenders : tenders.filter(t => !later.has(t.id));
      const expected: Balances = new Map();
      for (const t of cash) add(expected, t.accountId || '?', sign * multiplier * t.amount);
      add(expected, party, sign * multiplier * (doc.total - cash.reduce((s, t) => s + t.amount, 0)));
      add(expected, purchase ? 'acc-vat-input' : 'acc-vat-output', -sign * multiplier * tax);
      add(expected, 'acc-inventory', -sign * multiplier * value);
      if (!purchase) {
        add(expected, 'acc-sales-revenue', -multiplier * (doc.total - tax));
        add(expected, 'acc-cogs', multiplier * value);
      }
      const key = type + ':' + (reverse ? 'rev:' : '') + doc.id;
      compare(reverse ? 'rev-' + type : type, doc.invoiceNumber, date, doc.branchId, bySource.get(key) || [],
        expected, multiplier * doc.total, multiplier * tax, cash, pending, doc.discount,
        round2((doc.extraCharges || []).reduce((s, c) => s + c.amount, purchase ? doc.shippingCost || 0 : 0)));
    }
  }
  for (const doc of [...state.returns, ...state.exchanges]) {
    const exchange = 'exchangeNumber' in doc;
    const returned = exchange ? doc.returnedTotal : doc.total;
    const replacement = exchange ? doc.newTotal : 0;
    const tax = (exchange ? doc.returnedTaxAmount : doc.taxAmount) || 0;
    const newTax = exchange ? doc.newTaxAmount || 0 : 0;
    const paid = exchange ? doc.paid : -doc.refund;
    const cash = (exchange ? doc.tenders : doc.refundTenders) || [];
    const value = exchange ? round2(cost(doc.newItems) - cost(doc.returnedItems)) : -cost(doc.items);
    const expected: Balances = new Map();
    add(expected, 'acc-sales-returns', returned - tax);
    add(expected, 'acc-sales-revenue', newTax - replacement);
    add(expected, 'acc-vat-output', tax - newTax);
    add(expected, 'acc-cogs', value);
    add(expected, 'acc-inventory', -value);
    add(expected, doc.customerId ? 'acc-receivable' : 'acc-refund-credits-payable', replacement - returned - paid);
    for (const t of cash) add(expected, t.accountId || '?', Math.sign(paid) * t.amount);
    compare(exchange ? 'exchange' : 'return', exchange ? doc.exchangeNumber : doc.returnNumber, getDocumentDate(doc),
      doc.branchId, bySource.get('return:' + doc.id) || [], expected, round2(replacement - returned), round2(newTax - tax), cash,
      doc.costPending || (exchange ? [...doc.newItems, ...doc.returnedItems] : doc.items).some(line => line.unitCost == null));
  }
  const cashByRef = new Map(state.transactions.map(t => [t.referenceNumber, t]));
  for (const note of state.creditDebitNotes || []) {
    const total = note.totalInclTax ?? note.amount;
    if (!total) continue;
    const tax = note.taxAmount || 0;
    const credit = note.direction === 'credit';
    const customer = note.partyType === 'customer';
    const cash = note.settlementMode === 'cash';
    const party = customer ? 'acc-receivable' : 'acc-payable';
    const factor = customer === credit ? 1 : -1;
    const tr = cashByRef.get(note.number);
    const expected: Balances = new Map();
    add(expected, cash ? tr?.accountId || note.treasuryAccountId || '?' : party, -factor * total);
    add(expected, customer ? 'acc-vat-output' : 'acc-vat-input', factor * tax);
    add(expected, factor < 0 ? 'acc-other-income' : customer ? 'acc-sales-returns' : 'acc-operating-expense', factor * (total-tax));
    compare(note.direction, note.number, getDocumentDate(note), note.branchId,
      bySource.get((cash ? 'payment:' : 'adjustment:') + note.id) || [], expected, total, tax, cash && tr ? [tr] : []);
  }
  for (const tr of state.transactions) {
    const receipt = tr.category === 'Customer Receipt';
    const payment = tr.category === 'Supplier Payment';
    if (tr.tenderId || tr.category === 'Salaries' || (!receipt && !payment &&
        !isOperatingExpenseTransaction(state,tr) && !isOperatingIncomeTransaction(state,tr))) continue;
    const audit = tr.category === 'Cash Shortage' || tr.category === 'Cash Surplus';
    const entries = bySource.get('cash_audit:' + tr.referenceNumber) || bySource.get('payment:' + tr.id) || bySource.get('payment:' + tr.referenceNumber) || [];
    if (entries.some(j => used.has(j))) continue;
    const amount = tr.type === 'income' ? tr.amount : -tr.amount;
    const expected: Balances = new Map();
    add(expected, tr.accountId, amount);
    add(expected, audit ? (amount > 0 ? 'acc-income-surplus' : 'acc-expense-deficit') :
      receipt ? 'acc-receivable' : payment ? 'acc-payable' :
      amount > 0 ? 'acc-other-income' : 'acc-operating-expense', -amount);
    compare(tr.type, tr.referenceNumber || tr.id, tr.date, tr.branchId, entries, expected, tr.amount, 0, [tr]);
  }
  for (const j of journals) {
    if (used.has(j) || !inDateRange(j.date, from, to)) continue;
    const num = (j.entryNumber || '').trim();
    const numPeers = num ? byEntryNumber.get(num) : undefined;
    const isDuplicateNumber = Boolean(num && numPeers && numPeers.length > 1);
    const status: Status = isDuplicateNumber
      ? 'duplicate'
      : j.sourceType === 'manual'
        ? 'manual'
        : ['sale', 'purchase', 'return'].includes(j.sourceType) || j.tenderIds
          ? 'unlinked'
          : 'other';
    const differences = isDuplicateNumber ? `duplicate-entry-number ${num} (x${numPeers!.length})` : '';
    rows.push({ status, ref: j.sourceId, type: j.sourceType, date: j.date, journals: j.entryNumber,
      total: j.totalDebit, tax: 0, discount: 0, fees: 0, cost: 0, inventory: 0, party: 0, cash: '', differences });
  }
  return rows;
}
