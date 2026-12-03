// ============================================================
// Fatora ERP - Supplier Account Statement (كشف حساب المورد)
// Builds single source of truth supplier ledger from:
//  - posted purchase invoices (remaining / total / paid)
//  - supplier payment transactions (including voucher-linked & direct PO payments)
//  - supplier credit/debit notes (settlementMode !== 'cash')
// ============================================================

import type { AppState } from '@/types';
import { round2 } from '@/lib/money';
import { getDocumentDate, isPosted } from '@/services/reporting';

export interface SupplierStatementEntry {
  id: string;
  date: string;
  reference: string;
  type: 'purchase' | 'payment' | 'credit_note' | 'debit_note';
  description: string;
  /** Increases what we owe the supplier */
  credit: number;
  /** Decreases what we owe the supplier */
  debit: number;
  runningBalance: number;
}

export interface SupplierStatementResult {
  supplierId: string;
  supplierName: string;
  openingBalance: number;
  totalCredit: number;
  totalDebit: number;
  closingBalance: number;
  entries: SupplierStatementEntry[];
}

export function buildSupplierStatement(
  state: AppState,
  supplierId: string,
  startDate?: string,
  endDate?: string,
): SupplierStatementResult {
  const supplier = state.suppliers.find(s => s.id === supplierId);
  const rawEntries: Array<Omit<SupplierStatementEntry, 'runningBalance'> & { sortStamp: string }> = [];

  // 1. Purchase invoices (credit = unpaid amount? No: show full purchase credit + initial paid debit, OR show unpaid;
  //    showing full invoice credit and full payment debit matches ERP AP ledger practice cleanly!)
  for (const inv of state.purchaseInvoices) {
    if (inv.supplierId !== supplierId || !isPosted(inv)) continue;
    const stamp = inv.postedAt || inv.createdAt || '';
    const date = getDocumentDate(inv);
    rawEntries.push({
      id: `pur-${inv.id}`,
      date,
      sortStamp: stamp || date,
      reference: inv.invoiceNumber,
      type: 'purchase',
      description: `فاتورة مشتريات ${inv.invoiceNumber}`,
      credit: round2(inv.total),
      debit: 0,
    });
    if (inv.paid > 0) {
      rawEntries.push({
        id: `pur-paid-${inv.id}`,
        date,
        sortStamp: stamp ? `${stamp}z` : `${date}z`,
        reference: inv.invoiceNumber,
        type: 'payment',
        description: `سداد فاتورة ${inv.invoiceNumber}`,
        credit: 0,
        debit: round2(inv.paid),
      });
    }
  }

  // 2. Supplier Credit / Debit Notes (account mode only)
  for (const note of state.creditDebitNotes || []) {
    if (note.partyType !== 'supplier' || note.partyId !== supplierId) continue;
    if (note.settlementMode === 'cash') continue;
    const amt = round2(note.totalInclTax ?? note.amount);
    if (amt <= 0) continue;
    const date = getDocumentDate(note);
    const isCredit = note.direction === 'credit';
    rawEntries.push({
      id: `note-${note.id}`,
      date,
      sortStamp: note.createdAt || date,
      reference: note.number,
      type: isCredit ? 'credit_note' : 'debit_note',
      description: `${isCredit ? 'إشعار دائن مورد' : 'إشعار مدين مورد'} ${note.number}${note.reason ? ` — ${note.reason}` : ''}`,
      credit: isCredit ? 0 : amt,
      debit: isCredit ? amt : 0,
    });
  }

  rawEntries.sort((a, b) => a.sortStamp.localeCompare(b.sortStamp));

  let openingBalance = 0;
  const filtered: typeof rawEntries = [];
  for (const entry of rawEntries) {
    if (startDate && entry.date < startDate) {
      openingBalance = round2(openingBalance + entry.credit - entry.debit);
      continue;
    }
    if (endDate && entry.date > endDate) continue;
    filtered.push(entry);
  }

  let running = openingBalance;
  let totalCredit = 0;
  let totalDebit = 0;
  const entries: SupplierStatementEntry[] = filtered.map(({ sortStamp: _s, ...entry }) => {
    running = round2(running + entry.credit - entry.debit);
    totalCredit = round2(totalCredit + entry.credit);
    totalDebit = round2(totalDebit + entry.debit);
    return { ...entry, runningBalance: running };
  });

  return {
    supplierId,
    supplierName: supplier?.name || '',
    openingBalance,
    totalCredit,
    totalDebit,
    closingBalance: running,
    entries,
  };
}
