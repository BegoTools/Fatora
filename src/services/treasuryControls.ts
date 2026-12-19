import { businessDay, validDay } from './reporting';
// ============================================================
// Treasury controls for receipt/payment vouchers and shift closing.
// ============================================================

import type { AppState, AuditLogEntry, CustomerTransaction, JournalEntry, PaymentAllocation, PurchaseInvoice, SaleInvoice, Transaction, TreasuryAccount } from '@/types';
import { generateId } from '@/db';
import { nextJournalEntryNumber, postJournalEntry } from './journal';
import { generateSequentialNumber, parseSequentialSuffix } from './idAndNumbering';
import { round2 } from './tax';

const EPSILON = 0.01;

function now() {
  return new Date().toISOString();
}

function requirePositive(amount: number) {
  const normalized = round2(Number(amount));
  if (!Number.isFinite(normalized) || normalized <= 0) throw new Error('The voucher amount must be greater than zero.');
  return normalized;
}

function requireUniqueReference(state: AppState, referenceNumber: string) {
  const reference = referenceNumber.trim();
  if (!reference) throw new Error('A voucher reference number is required.');
  if (state.transactions.some(transaction => transaction.referenceNumber === reference)
    || state.auditLogs.some(log => log.description.includes(`[${reference}]`))) {
    throw new Error(`Voucher reference ${reference} already exists.`);
  }
  return reference;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Computes the next sequential voucher reference (`<PREFIX>-00001`, `<PREFIX>-00002`, ...)
 * by scanning transactions, journal sourceIds, audit log bracket tokens, and shift locks.
 * Strictly ignores legacy raw UUIDs and millisecond timestamps so numbering is clean and
 * never resets to 1 across reloads.
 */
export function nextVoucherReference(state: Pick<AppState, 'transactions' | 'journalEntries' | 'auditLogs' | 'lockedTreasuryAccounts'>, prefix: string): string {
  const cleanPrefix = prefix.trim().toUpperCase();
  const auditPattern = new RegExp(`\\[(${escapeRegExp(cleanPrefix)}-\\d{1,9})\\]`);
  let highest = 0;
  const used = new Set<string>();

  const consider = (candidate?: string | null) => {
    if (!candidate) return;
    const trimmed = candidate.trim();
    if (!trimmed) return;
    used.add(trimmed);
    const seq = parseSequentialSuffix(cleanPrefix, trimmed);
    if (seq > highest) highest = seq;
  };

  for (const tr of state.transactions || []) consider(tr.referenceNumber);
  for (const entry of state.journalEntries || []) consider(entry.sourceId);
  for (const log of state.auditLogs || []) {
    const match = auditPattern.exec(log.description || '');
    if (match) consider(match[1]);
  }
  for (const lock of Object.values(state.lockedTreasuryAccounts || {})) {
    consider(lock?.referenceNumber);
  }

  let candidate = generateSequentialNumber(cleanPrefix, highest);
  while (used.has(candidate)) {
    highest += 1;
    candidate = generateSequentialNumber(cleanPrefix, highest);
  }
  return candidate;
}

function requireOpenAccount(state: AppState, accountId: string): TreasuryAccount {
  const account = state.treasuryAccounts.find(candidate => candidate.id === accountId && candidate.isActive);
  if (!account) throw new Error('The selected treasury account is unavailable.');
  if (isTreasuryAccountLocked(state, accountId)) throw new Error('The selected treasury account is closed. Reopen the shift with authorization first.');
  return account;
}

function appendAudit(state: AppState, audit: AuditLogEntry): AppState {
  return { ...state, auditLogs: [audit, ...(state.auditLogs || [])].slice(0, 1000) };
}

function updateAccountBalance(state: AppState, accountId: string, delta: number): AppState {
  return {
    ...state,
    treasuryAccounts: state.treasuryAccounts.map(account => account.id === accountId
      ? { ...account, balance: round2(account.balance + delta) }
      : account),
  };
}

/** True when the persistent lock map or latest close/reopen audit says the account is closed. */
export function isTreasuryAccountLocked(state: AppState, accountId: string): boolean {
  if (state.lockedTreasuryAccounts && Object.prototype.hasOwnProperty.call(state.lockedTreasuryAccounts, accountId)) {
    return Boolean(state.lockedTreasuryAccounts[accountId]);
  }
  const events = (state.auditLogs || [])
    .filter(log => log.entityType === 'TreasuryShift' && log.entityId === accountId
      && (log.action === 'treasury.shift.close' || log.action === 'treasury.shift.reopen'))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  return events[0]?.action === 'treasury.shift.close';
}

export function getInvoiceVoucherAllocated(state: AppState, invoiceId: string): number {
  return round2(
    (state.paymentAllocations || [])
      .filter(alloc => alloc.invoiceId === invoiceId)
      .reduce((sum, alloc) => sum + (alloc.amount || 0), 0),
  );
}

export const TREASURY_OUTFLOW_TYPES = new Set([
  'expense',
  'transfer_out',
  'tax',
  'drawing',
]);

export const TREASURY_INFLOW_TYPES = new Set([
  'income',
  'transfer_in',
  'opening_balance',
  'loan',
]);

export function isTreasuryOutflow(type: string): boolean {
  return TREASURY_OUTFLOW_TYPES.has(type);
}

export function getTreasurySignedDelta(type: string, amount: number): number {
  const safeAmount = Number(amount) || 0;
  return isTreasuryOutflow(type) ? -safeAmount : safeAmount;
}

export function isOpeningBalanceTransaction(tr: Pick<Transaction, 'type' | 'category'>): boolean {
  return tr.type === 'opening_balance' && tr.category !== 'Owner Capital';
}

function isRedactedLedgerState(state: AppState): boolean {
  if ((state.items || []).some(item => item.costRedacted)) return true;
  if ((state.salesInvoices || []).some(inv => inv.costPending)) return true;
  return false;
}

function hasAccountOpeningJournal(entries: ReadonlyArray<JournalEntry>, accountId: string): boolean {
  const backfillId = `jv-open-backfill-${accountId}`;
  for (const entry of entries) {
    if (entry.id === backfillId) return true;
    if (
      entry.sourceId === `open:${accountId}`
      || entry.sourceId === `OPEN-${accountId}`
      || entry.sourceId === `opening-backfill:${accountId}`
    ) {
      return true;
    }
    const isOpeningEntry = entry.sourceType === 'opening'
      || (entry.lines || []).some(line => line.accountId === 'acc-opening-equity');
    if (
      isOpeningEntry
      && (entry.lines || []).some(
        line => line.accountId === accountId && round2((Number(line.debit) || 0) - (Number(line.credit) || 0)) > 0,
      )
    ) {
      return true;
    }
  }
  return false;
}

function resolveOpeningBackfillDate(
  state: AppState,
  account: TreasuryAccount,
  accountTxns: Transaction[],
  journals: JournalEntry[],
  openingTx?: Transaction,
): string {
  const txOpeningDay = (openingTx?.date || '').slice(0, 10);
  if (validDay(txOpeningDay)) return txOpeningDay;

  const activityDates: string[] = [];
  for (const tr of accountTxns) {
    const day = (tr.date || tr.createdAt || '').slice(0, 10);
    if (validDay(day)) activityDates.push(day);
  }
  for (const j of journals) {
    if ((j.lines || []).some(l => l.accountId === account.id)) {
      const day = (j.date || '').slice(0, 10);
      if (validDay(day)) activityDates.push(day);
    }
  }
  if (activityDates.length === 0) {
    for (const j of journals) {
      const day = (j.date || '').slice(0, 10);
      if (validDay(day)) activityDates.push(day);
    }
  }
  activityDates.sort();
  const earliestActivity = activityDates[0] || '';

  const rawCreated = (account.createdAt || '').slice(0, 10);
  const accCreated = validDay(rawCreated) ? rawCreated : '';
  const rawFyStart = (state.company?.fiscalYearStart || '').slice(0, 10);
  const fyStart = validDay(rawFyStart) ? rawFyStart : '';

  if (accCreated && fyStart) {
    if (earliestActivity && earliestActivity < fyStart) {
      return accCreated <= earliestActivity ? accCreated : earliestActivity;
    }
    if (accCreated < fyStart) {
      return fyStart;
    }
    return earliestActivity && earliestActivity < accCreated ? earliestActivity : accCreated;
  }
  return [accCreated, earliestActivity, fyStart].filter(Boolean).sort()[0] || '2026-01-01';
}

export interface DerivedTreasuryOpeningBalance {
  account: TreasuryAccount;
  amount: number;
  openingDate: string;
  openingTx?: Transaction;
}

/**
 * Identifies pre-existing treasury accounts that carry a clean pre-ledger opening
 * balance without a corresponding opening journal entry.
 *
 * When `requireCleanLedger` is true (used by Trial Balance / Balance Sheet), an
 * account qualifies ONLY when all of its recorded non-opening transactions match
 * its GL balance (`|glBalance - nonOpeningTxNet| < 0.01`), so genuine unjournaled
 * transactions or GL discrepancies are never masked as Opening Balance Equity.
 */
export function deriveUnjournaledTreasuryOpenings(
  state: AppState,
  options?: { requireCleanLedger?: boolean; includeEmptyLedger?: boolean },
): DerivedTreasuryOpeningBalance[] {
  const accounts = state.treasuryAccounts || [];
  if (accounts.length === 0) return [];
  if (isRedactedLedgerState(state)) return [];

  const existingJournals = state.journalEntries || [];
  const allTransactions = state.transactions || [];
  const hasOpeningTx = allTransactions.some(isOpeningBalanceTransaction);
  const allowEmptyLedger = Boolean(options?.includeEmptyLedger || state.teamLicenseKey);

  if (!allowEmptyLedger && existingJournals.length === 0 && !hasOpeningTx) {
    return [];
  }

  const results: DerivedTreasuryOpeningBalance[] = [];
  for (const account of accounts) {
    if (!account?.id || !Number.isFinite(account.balance) || round2(account.balance) < 0) continue;
    if (hasAccountOpeningJournal(existingJournals, account.id)) continue;

    let glBalance = 0;
    for (const entry of existingJournals) {
      for (const line of entry.lines || []) {
        if (line.accountId === account.id) {
          glBalance = round2(glBalance + (Number(line.debit) || 0) - (Number(line.credit) || 0));
        }
      }
    }

    // If GL already reconciles to the account balance, do not derive an opening balance.
    if (Math.abs(round2(account.balance - glBalance)) < EPSILON) continue;

    const accountTxns = allTransactions.filter(t => t.accountId === account.id);
    const nonOpeningTxNet = round2(
      accountTxns
        .filter(t => !isOpeningBalanceTransaction(t))
        .reduce((sum, t) => sum + getTreasurySignedDelta(t.type, t.amount), 0),
    );
    const derivedOpening = round2(account.balance - nonOpeningTxNet);
    if (derivedOpening <= 0.005) continue;

    if (options?.requireCleanLedger && Math.abs(round2(glBalance - nonOpeningTxNet)) >= EPSILON) {
      continue;
    }

    const openingTx = accountTxns.find(isOpeningBalanceTransaction);
    const openingDate = resolveOpeningBackfillDate(state, account, accountTxns, existingJournals, openingTx);
    results.push({ account, amount: derivedOpening, openingDate, openingTx });
  }
  return results;
}

/**
 * Pure, deterministic, idempotent backfill of opening-balance journal entries
 * (Dr Treasury Account / Cr Opening Balance Equity) for any pre-existing treasury
 * account that carries a positive opening balance (either from an unjournaled
 * opening-balance transaction or an unexplained pre-transaction balance) without
 * a corresponding opening journal entry.
 *
 * Skips redacted non-admin views so scoped sync checks remain intact and never
 * double-posts when an opening journal already exists.
 */
export function backfillTreasuryOpeningJournals(
  state: AppState,
  options?: { includeEmptyLedger?: boolean },
): AppState {
  const candidates = deriveUnjournaledTreasuryOpenings(state, {
    includeEmptyLedger: options?.includeEmptyLedger,
    requireCleanLedger: false,
  });
  if (candidates.length === 0) return state;

  const existingJournals = state.journalEntries || [];
  const workingJournals: JournalEntry[] = existingJournals.slice();
  const backfilled: JournalEntry[] = [];

  for (const { account, amount: derivedOpening, openingDate, openingTx } of candidates) {
    const sourceId = openingTx?.referenceNumber?.trim() || `open:${account.id}`;
    const memo = openingTx?.referenceNumber?.trim() || `Opening Balance — ${account.name}`;
    const entryNumber = nextJournalEntryNumber(workingJournals);
    const entry: JournalEntry = {
      id: `jv-open-backfill-${account.id}`,
      entryNumber,
      postingKey: JSON.stringify(['opening', `open:${account.id}`, []]),
      ...(account.branchId ? { branchId: account.branchId } : {}),
      sourceType: 'opening',
      sourceId,
      date: openingDate,
      description: `Opening balance ${account.name}`,
      lines: [
        {
          accountId: account.id,
          accountName: account.name,
          accountNameAr: account.nameAr || account.name,
          debit: derivedOpening,
          credit: 0,
          memo,
        },
        {
          accountId: 'acc-opening-equity',
          accountName: 'Opening Balance Equity',
          accountNameAr: 'حقوق ملكية الرصيد الافتتاحي',
          debit: 0,
          credit: derivedOpening,
          memo,
        },
      ],
      totalDebit: derivedOpening,
      totalCredit: derivedOpening,
      createdAt: openingTx?.createdAt || account.createdAt || `${openingDate}T00:00:00.000Z`,
      createdBy: 'System',
    };

    workingJournals.push(entry);
    backfilled.push(entry);
  }

  if (backfilled.length === 0) return state;
  return {
    ...state,
    journalEntries: [...existingJournals, ...backfilled],
  };
}

export function getInvoiceEffectiveRemaining(
  state: AppState,
  invoice: Pick<SaleInvoice | PurchaseInvoice, 'id' | 'total' | 'paid'> & { previousBalance?: number },
): number {
  const due = invoice.total;
  const allocated = getInvoiceVoucherAllocated(state, invoice.id);
  const returnCredits = round2(
    (state.returns || [])
      .filter(r => r.originalInvoiceId === invoice.id)
      .reduce((sum, r) => sum + Math.max(0, round2((r.total || 0) - (r.refund || 0))), 0),
  );
  const exchangeCredits = round2(
    (state.exchanges || [])
      .filter(ex => ex.originalInvoiceId === invoice.id)
      .reduce((sum, ex) => sum + Math.max(0, round2(-((ex.priceDifference || 0) - (ex.paid || 0)))), 0),
  );
  return round2(Math.max(0, due - invoice.paid - allocated - returnCredits - exchangeCredits));
}

export function postEquityVoucher(
  state: AppState,
  params: {
    kind: 'owner_capital' | 'owner_drawing';
    accountId: string;
    amount: number;
    referenceNumber?: string;
    description: string;
    createdBy: string;
    date?: string;
  },
): { updatedState: AppState; transaction: Transaction; journalId: string } {
  const amount = requirePositive(params.amount);
  const isCapital = params.kind === 'owner_capital';
  const defaultPrefix = isCapital ? 'CAP' : 'DRW';
  const referenceNumber = requireUniqueReference(
    state,
    params.referenceNumber?.trim() || nextVoucherReference(state, defaultPrefix),
  );
  const account = requireOpenAccount(state, params.accountId);
  if (params.kind === 'owner_drawing' && account.balance + EPSILON < amount) {
    throw new Error('Insufficient treasury balance for owner drawing.');
  }

  const timestamp = now();
  const date = params.date || businessDay(state, timestamp, account.branchId);
  const category = isCapital ? 'Owner Capital' : 'Owner Drawing';
  const label = isCapital ? 'Owner Capital Contribution' : 'Owner Drawing';

  const transaction: Transaction = {
    id: generateId('tr'),
    accountId: account.id,
    accountName: account.name,
    type: isCapital ? 'opening_balance' : 'drawing',
    amount,
    description: `${label}: ${params.description.trim() || category}`,
    referenceNumber,
    category,
    date,
    createdAt: timestamp,
    createdBy: params.createdBy,
    branchId: account.branchId || state.activeBranchId,
  };

  const journal = postJournalEntry(state, {
    sourceType: 'manual',
    sourceId: referenceNumber, branchId: account.branchId,
    description: `${label} ${referenceNumber}: ${params.description.trim() || account.name}`,
    date,
    createdBy: params.createdBy,
    lines: isCapital
      ? [
          { accountId: account.id, accountName: account.name, accountNameAr: account.nameAr, debit: amount, credit: 0, memo: referenceNumber },
          { accountId: 'acc-capital-equity', accountName: 'Owner Equity', accountNameAr: 'رأس المال', debit: 0, credit: amount, memo: referenceNumber },
        ]
      : [
          { accountId: 'acc-capital-equity', accountName: 'Owner Equity', accountNameAr: 'رأس المال', debit: amount, credit: 0, memo: referenceNumber },
          { accountId: account.id, accountName: account.name, accountNameAr: account.nameAr, debit: 0, credit: amount, memo: referenceNumber },
        ],
  });

  let updatedState: AppState = { ...journal.updatedState, transactions: [...state.transactions, transaction] };
  updatedState = updateAccountBalance(updatedState, account.id, isCapital ? amount : -amount);
  updatedState = appendAudit(updatedState, {
    id: generateId('audit'),
    action: isCapital ? 'treasury.equity.capital' : 'treasury.equity.drawing',
    entityType: 'TreasuryVoucher',
    entityId: transaction.id,
    description: `[${referenceNumber}] ${label} ${amount} via ${account.name}`,
    after: JSON.stringify({ transactionId: transaction.id, journalId: journal.entry.id, accountId: account.id }),
    createdAt: timestamp,
    createdBy: params.createdBy,
  });
  return { updatedState, transaction, journalId: journal.entry.id };
}

export function postPartyVoucher(
  state: AppState,
  params: {
    kind: 'receipt' | 'payment';
    accountId: string;
    amount: number;
    referenceNumber?: string;
    description: string;
    createdBy: string;
    date?: string;
    customerId?: string;
    supplierId?: string;
  },
): { updatedState: AppState; transaction: Transaction; journalId: string } {
  if (params.customerId && params.supplierId) throw new Error('A voucher can settle either a customer or a supplier, not both.');
  if (params.kind === 'receipt' && params.supplierId) throw new Error('A supplier settlement must be a payment voucher.');
  if (params.kind === 'payment' && params.customerId) throw new Error('A customer settlement must be a receipt voucher.');

  const amount = requirePositive(params.amount);
  const defaultPrefix = params.kind === 'receipt' ? 'RV' : 'PV';
  const referenceNumber = requireUniqueReference(
    state,
    params.referenceNumber?.trim() || nextVoucherReference(state, defaultPrefix),
  );
  const account = requireOpenAccount(state, params.accountId);
  if (params.kind === 'payment' && account.balance + EPSILON < amount) throw new Error('Insufficient treasury balance for this payment voucher.');

  const customer = params.customerId ? state.customers.find(candidate => candidate.id === params.customerId) : undefined;
  const supplier = params.supplierId ? state.suppliers.find(candidate => candidate.id === params.supplierId) : undefined;
  if (params.customerId && !customer) throw new Error('Customer not found.');
  if (params.supplierId && !supplier) throw new Error('Supplier not found.');
  if (customer && customer.balance + EPSILON < amount) throw new Error('Receipt exceeds the customer outstanding balance.');
  if (supplier && supplier.balance + EPSILON < amount) throw new Error('Payment exceeds the supplier outstanding balance.');

  const timestamp = now();
  const date = params.date || businessDay(state, timestamp, account.branchId);
  const partyName = customer?.name || supplier?.name;
  const kindLabel = params.kind === 'receipt' ? 'Receipt Voucher' : 'Payment Voucher';
  const category = customer
    ? 'Customer Receipt'
    : supplier
      ? 'Supplier Payment'
      : params.kind === 'receipt'
        ? 'Receipt Voucher'
        : 'Payment Voucher';

  const transaction: Transaction = {
    id: generateId('tr'), accountId: account.id, accountName: account.name,
    type: params.kind === 'receipt' ? 'income' : 'expense', amount,
    description: `${kindLabel}${partyName ? ` — ${partyName}` : ''}: ${params.description.trim() || 'No description'}`,
    referenceNumber, category,
    date, createdAt: timestamp, createdBy: params.createdBy,
    branchId: account.branchId || state.activeBranchId,
  };

  const counterparty = customer
    ? { id: 'acc-receivable', name: 'Accounts Receivable', nameAr: 'الذمم المدينة (العملاء)' }
    : supplier
      ? { id: 'acc-payable', name: 'Accounts Payable', nameAr: 'الذمم الدائنة (الموردون)' }
      : params.kind === 'receipt'
        ? { id: 'acc-other-income', name: 'Other Income', nameAr: 'إيرادات أخرى' }
        : { id: 'acc-operating-expense', name: 'Operating Expense', nameAr: 'مصروف تشغيلي' };

  const lineMemo = partyName ? `${referenceNumber} — ${partyName}` : referenceNumber;

  const journal = postJournalEntry(state, {
    sourceType: 'payment', sourceId: referenceNumber, branchId: account.branchId,
    description: `${kindLabel} ${referenceNumber}: ${params.description.trim() || partyName || account.name}`,
    date, createdBy: params.createdBy,
    lines: params.kind === 'receipt'
      ? [
        { accountId: account.id, accountName: account.name, accountNameAr: account.nameAr, debit: amount, credit: 0, memo: lineMemo },
        { accountId: counterparty.id, accountName: counterparty.name, accountNameAr: counterparty.nameAr, debit: 0, credit: amount, memo: lineMemo },
      ]
      : [
        { accountId: counterparty.id, accountName: counterparty.name, accountNameAr: counterparty.nameAr, debit: amount, credit: 0, memo: lineMemo },
        { accountId: account.id, accountName: account.name, accountNameAr: account.nameAr, debit: 0, credit: amount, memo: lineMemo },
      ],
  });

  let updatedState: AppState = { ...journal.updatedState, transactions: [...state.transactions, transaction] };
  updatedState = updateAccountBalance(updatedState, account.id, params.kind === 'receipt' ? amount : -amount);

  const newAllocations: PaymentAllocation[] = [];
  if (customer) {
    let remainingToAllocate = amount;
    const openSales = (updatedState.salesInvoices || [])
      .filter(inv => inv.customerId === customer.id && (inv.lifecycleStatus || 'posted') === 'posted')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    for (const inv of openSales) {
      if (remainingToAllocate <= 0) break;
      const openDue = getInvoiceEffectiveRemaining(updatedState, inv);
      if (openDue <= 0) continue;
      const slice = round2(Math.min(openDue, remainingToAllocate));
      newAllocations.push({
        id: generateId('alloc'),
        voucherRef: referenceNumber,
        partyType: 'customer',
        partyId: customer.id,
        invoiceId: inv.id,
        amount: slice,
        createdAt: timestamp,
        createdBy: params.createdBy,
      });
      remainingToAllocate = round2(remainingToAllocate - slice);
    }

    const customerTransaction: CustomerTransaction = {
      id: generateId('ctx'), businessDate: date, customerId: customer.id, type: 'payment', amount, direction: 'credit',
      reason: `${kindLabel} ${referenceNumber}`, relatedInvoiceNumber: referenceNumber,
      createdAt: timestamp, createdBy: params.createdBy,
    };
    updatedState = {
      ...updatedState,
      customers: updatedState.customers.map(candidate => candidate.id === customer.id
        ? { ...candidate, balance: round2(candidate.balance - amount) }
        : candidate),
      customerTransactions: [...(updatedState.customerTransactions || []), customerTransaction],
      paymentAllocations: [...(updatedState.paymentAllocations || []), ...newAllocations],
    };
  }
  if (supplier) {
    let remainingToAllocate = amount;
    const openPurchases = (updatedState.purchaseInvoices || [])
      .filter(inv => inv.supplierId === supplier.id && (inv.lifecycleStatus || 'posted') === 'posted')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    for (const inv of openPurchases) {
      if (remainingToAllocate <= 0) break;
      const openDue = getInvoiceEffectiveRemaining(updatedState, inv);
      if (openDue <= 0) continue;
      const slice = round2(Math.min(openDue, remainingToAllocate));
      newAllocations.push({
        id: generateId('alloc'),
        voucherRef: referenceNumber,
        partyType: 'supplier',
        partyId: supplier.id,
        invoiceId: inv.id,
        amount: slice,
        createdAt: timestamp,
        createdBy: params.createdBy,
      });
      remainingToAllocate = round2(remainingToAllocate - slice);
    }

    updatedState = {
      ...updatedState,
      suppliers: updatedState.suppliers.map(candidate => candidate.id === supplier.id
        ? { ...candidate, balance: round2(candidate.balance - amount) }
        : candidate),
      paymentAllocations: [...(updatedState.paymentAllocations || []), ...newAllocations],
    };
  }
  updatedState = appendAudit(updatedState, {
    id: generateId('audit'), action: `treasury.voucher.${params.kind}`, entityType: 'TreasuryVoucher', entityId: transaction.id,
    description: `[${referenceNumber}] ${kindLabel} ${amount} via ${account.name}${partyName ? ` for ${partyName}` : ''}`,
    after: JSON.stringify({ transactionId: transaction.id, journalId: journal.entry.id, accountId: account.id, customerId: customer?.id, supplierId: supplier?.id, allocations: newAllocations }),
    createdAt: timestamp, createdBy: params.createdBy,
  });
  return { updatedState, transaction, journalId: journal.entry.id };
}

export function transferTreasuryFunds(state: AppState, params: { fromAccountId: string; toAccountId: string; amount: number; referenceNumber?: string; description: string; createdBy: string; date?: string }) {
  if (params.fromAccountId === params.toAccountId) throw new Error('Source and destination accounts must differ.');
  const amount = requirePositive(params.amount);
  const referenceNumber = requireUniqueReference(state, params.referenceNumber?.trim() || nextVoucherReference(state, 'TV'));
  const from = requireOpenAccount(state, params.fromAccountId);
  const to = requireOpenAccount(state, params.toAccountId);
  if (from.balance + EPSILON < amount) throw new Error('Insufficient treasury balance for this transfer.');
  const timestamp = now();
  const date = params.date || businessDay(state, timestamp, from.branchId);
  const journal = postJournalEntry(state, {
    sourceType: 'manual', sourceId: referenceNumber, branchId: from.branchId, date, createdBy: params.createdBy,
    description: `Treasury transfer ${referenceNumber}: ${from.name} → ${to.name}`,
    lines: [
      { accountId: to.id, accountName: to.name, accountNameAr: to.nameAr, debit: amount, credit: 0, memo: referenceNumber },
      { accountId: from.id, accountName: from.name, accountNameAr: from.nameAr, debit: 0, credit: amount, memo: referenceNumber },
    ],
  });
  const outgoing: Transaction = { id: generateId('tr'), accountId: from.id, accountName: from.name, type: 'transfer_out', amount, description: `Transfer ${referenceNumber} to ${to.name}: ${params.description}`, referenceNumber, category: 'Treasury Transfer', date, createdAt: timestamp, createdBy: params.createdBy, ...(from.branchId ? { branchId: from.branchId } : {}) };
  const incoming: Transaction = { id: generateId('tr'), accountId: to.id, accountName: to.name, type: 'transfer_in', amount, description: `Transfer ${referenceNumber} from ${from.name}: ${params.description}`, referenceNumber, category: 'Treasury Transfer', date, createdAt: timestamp, createdBy: params.createdBy, ...(to.branchId ? { branchId: to.branchId } : {}) };
  let updatedState: AppState = { ...journal.updatedState, transactions: [...state.transactions, outgoing, incoming] };
  updatedState = updateAccountBalance(updateAccountBalance(updatedState, from.id, -amount), to.id, amount);
  updatedState = appendAudit(updatedState, { id: generateId('audit'), action: 'treasury.transfer', entityType: 'TreasuryVoucher', entityId: referenceNumber, description: `[${referenceNumber}] Treasury transfer ${from.name} → ${to.name}: ${amount}`, after: JSON.stringify({ journalId: journal.entry.id, transactionIds: [outgoing.id, incoming.id] }), createdAt: timestamp, createdBy: params.createdBy });
  return { updatedState, transactions: [outgoing, incoming], journalId: journal.entry.id };
}

export function closeTreasuryShift(state: AppState, params: { accountId: string; countedBalance: number; referenceNumber?: string; notes?: string; createdBy: string }) {
  const account = requireOpenAccount(state, params.accountId);
  const counted = round2(Number(params.countedBalance));
  if (!Number.isFinite(counted) || counted < 0) throw new Error('Counted balance must be a valid non-negative amount.');
  if (Math.abs(counted - account.balance) > EPSILON) throw new Error('Cash count differs from the book balance. Reconcile it before closing the shift.');
  const referenceNumber = requireUniqueReference(state, params.referenceNumber?.trim() || nextVoucherReference(state, 'SC'));
  const timestamp = now();
  const nextState: AppState = {
    ...state,
    lockedTreasuryAccounts: {
      ...(state.lockedTreasuryAccounts || {}),
      [account.id]: { businessDate: businessDay(state, timestamp, account.branchId), closedAt: timestamp, referenceNumber, closedBy: params.createdBy },
    },
  };
  return appendAudit(nextState, { id: generateId('audit'), action: 'treasury.shift.close', entityType: 'TreasuryShift', entityId: account.id, description: `[${referenceNumber}] Shift closed for ${account.name}; book/count ${account.balance}. ${params.notes?.trim() || ''}`.trim(), after: JSON.stringify({ referenceNumber, countedBalance: counted }), createdAt: timestamp, createdBy: params.createdBy });
}

export function reopenTreasuryShift(state: AppState, params: { accountId: string; referenceNumber?: string; reason: string; createdBy: string; authorized: boolean }) {
  if (!params.authorized) throw new Error('Only an authorized manager can reopen a closed treasury shift.');
  const account = state.treasuryAccounts.find(candidate => candidate.id === params.accountId);
  if (!account) throw new Error('Treasury account not found.');
  if (!isTreasuryAccountLocked(state, account.id)) throw new Error('Treasury shift is already open.');
  if (!params.reason.trim()) throw new Error('A reopen reason is required.');
  const referenceNumber = requireUniqueReference(state, params.referenceNumber?.trim() || nextVoucherReference(state, 'SR'));
  const timestamp = now();
  const nextLocks = { ...(state.lockedTreasuryAccounts || {}) };
  delete nextLocks[account.id];
  const nextState: AppState = { ...state, lockedTreasuryAccounts: nextLocks };
  return appendAudit(nextState, { id: generateId('audit'), action: 'treasury.shift.reopen', entityType: 'TreasuryShift', entityId: account.id, description: `[${referenceNumber}] Shift reopened for ${account.name}: ${params.reason.trim()}`, after: JSON.stringify({ referenceNumber, reason: params.reason.trim() }), createdAt: timestamp, createdBy: params.createdBy });
}

export function createTreasuryAccountWithOpeningBalance(state: AppState, account: TreasuryAccount, createdBy: string): AppState {
  if (state.treasuryAccounts.some(candidate => candidate.id === account.id)) throw new Error('Treasury account already exists.');
  if (!account.name.trim() || !account.nameAr.trim() || !Number.isFinite(account.balance) || account.balance < 0) throw new Error('Treasury account details are invalid.');
  const timestamp = now();
  let updatedState: AppState = { ...state, treasuryAccounts: [...state.treasuryAccounts, account] };
  let openingRef = `OPEN-${account.id}`;
  if (account.balance > 0) {
    openingRef = nextVoucherReference(updatedState, 'OPEN');
    const transaction: Transaction = {
      id: generateId('tr'),
      accountId: account.id,
      accountName: account.name,
      type: 'opening_balance',
      amount: account.balance,
      description: `Opening balance for ${account.name}`,
      referenceNumber: openingRef,
      category: 'Opening Balance',
      date: businessDay(state, timestamp, account.branchId),
      createdAt: timestamp,
      createdBy,
      ...(account.branchId ? { branchId: account.branchId } : {}),
    };
    const journal = postJournalEntry(updatedState, {
      sourceType: 'opening',
      sourceId: openingRef,
      branchId: account.branchId,
      description: `Opening balance ${account.name}`,
      createdBy,
      lines: [
        { accountId: account.id, accountName: account.name, accountNameAr: account.nameAr, debit: account.balance, credit: 0, memo: openingRef },
        { accountId: 'acc-opening-equity', accountName: 'Opening Balance Equity', accountNameAr: 'حقوق ملكية الرصيد الافتتاحي', debit: 0, credit: account.balance, memo: openingRef },
      ],
    });
    updatedState = { ...journal.updatedState, transactions: [...updatedState.transactions, transaction] };
  }
  return appendAudit(updatedState, {
    id: generateId('audit'),
    action: 'treasury.account.opening_balance',
    entityType: 'TreasuryAccount',
    entityId: account.id,
    description: `[${openingRef}] Treasury account created with opening balance ${account.balance}`,
    after: JSON.stringify({ accountId: account.id, balance: account.balance, referenceNumber: openingRef }),
    createdAt: timestamp,
    createdBy,
  });
}
