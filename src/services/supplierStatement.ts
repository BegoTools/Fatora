// ============================================================
// Fatora ERP - Supplier Account Statement (كشف حساب المورد)
// Builds single source of truth supplier ledger from:
//  - posted purchase invoices (remaining / total / paid)
//  - supplier payment transactions (including voucher-linked & direct PO payments)
//  - supplier credit/debit notes (settlementMode !== 'cash')
// ============================================================

import type { AppState } from '@/types';
import { round2 } from '@/lib/money';
import { getDocumentDate } from '@/services/reporting';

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
  const tenderDays = new Map((state.transactions || []).filter(t => t.tenderId && !t.category?.endsWith('reversal')).map(t => [t.tenderId, t.date]));
  const supplier = state.suppliers.find(s => s.id === supplierId);
  const rawEntries: Array<Omit<SupplierStatementEntry, 'runningBalance'> & { sortStamp: string }> = [];

  // 1. Purchase invoices (posted & reversed) and their direct payments
  for (const inv of state.purchaseInvoices) {
    if (inv.supplierId !== supplierId) continue;
    const status = inv.lifecycleStatus || 'posted';
    const stamp = inv.postedAt || inv.createdAt || '';
    const date = getDocumentDate(inv);
    if (status === 'posted') {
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
        if (inv.tenders?.length) {
          const postDay = date;
          const initialPaid = inv.tenders
            .filter(t => !t.reversesTenderId && (tenderDays.get(t.id) || t.createdAt.slice(0, 10)) <= postDay)
            .reduce((sum, t) => sum + t.amount, 0);
          const laterPayments = inv.tenders.filter(t => !t.reversesTenderId && (tenderDays.get(t.id) || t.createdAt.slice(0, 10)) > postDay);
          const laterSum = laterPayments.reduce((sum, t) => sum + t.amount, 0);
          const paidAtPosting = round2(Math.max(0, Math.min(inv.paid || 0, Math.max(initialPaid, (inv.paid || 0) - laterSum))));
          if (paidAtPosting > 0) {
            rawEntries.push({
              id: `pur-paid-${inv.id}`,
              date,
              sortStamp: stamp ? `${stamp}z` : `${date}z`,
              reference: inv.invoiceNumber,
              type: 'payment',
              description: `سداد فاتورة ${inv.invoiceNumber}`,
              credit: 0,
              debit: paidAtPosting,
            });
          }
          laterPayments.forEach((t, idx) => {
            rawEntries.push({
              id: `pur-tnd-${inv.id}-${t.id || idx}`,
              date: (tenderDays.get(t.id) || t.createdAt.slice(0, 10)),
              sortStamp: t.createdAt,
              reference: inv.invoiceNumber,
              type: 'payment',
              description: `سداد فاتورة ${inv.invoiceNumber}`,
              credit: 0,
              debit: round2(t.amount),
            });
          });
        } else {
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
    } else if (status === 'reversed' && inv.reversedAt) {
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
      const revDate = inv.reversalDate || inv.reversedAt.slice(0, 10);
      rawEntries.push({
        id: `pur-rev-${inv.id}`,
        date: revDate,
        sortStamp: inv.reversedAt,
        reference: `REV-${inv.invoiceNumber}`,
        type: 'credit_note',
        description: `عكس فاتورة مشتريات ${inv.invoiceNumber}${inv.reversalReason ? ` — ${inv.reversalReason}` : ''}`,
        credit: inv.paid > 0 ? round2(inv.paid) : 0,
        debit: round2(inv.total),
      });
    }
  }

  // 2. Treasury supplier payment vouchers (via AuditLogs or PaymentAllocations, deduplicated by voucher ref)
  const seenVoucherRefs = new Set<string>();
  const allocByVoucher = new Map<string, number>();
  for (const alloc of state.paymentAllocations || []) {
    if (alloc.partyType !== 'supplier' || alloc.partyId !== supplierId || !alloc.voucherRef) continue;
    allocByVoucher.set(alloc.voucherRef, round2((allocByVoucher.get(alloc.voucherRef) || 0) + (alloc.amount || 0)));
  }

  for (const log of state.auditLogs || []) {
    if (log.entityType !== 'TreasuryVoucher' || !log.after) continue;
    let parsed: { supplierId?: string; transactionId?: string } | null = null;
    try {
      parsed = JSON.parse(log.after) as { supplierId?: string; transactionId?: string };
    } catch {
      parsed = null;
    }
    if (!parsed || parsed.supplierId !== supplierId) continue;
    const refMatch = log.description.match(/\[([^\]]+)\]/);
    const ref = refMatch?.[1] || parsed.transactionId || log.entityId;
    if (seenVoucherRefs.has(ref)) continue;
    const tx = state.transactions.find(tr => tr.id === parsed?.transactionId || (tr.referenceNumber === ref && tr.type === 'expense'));
    const amount = round2(tx?.amount ?? allocByVoucher.get(ref) ?? 0);
    if (amount <= 0) continue;
    seenVoucherRefs.add(ref);
    rawEntries.push({
      id: `vch-${tx?.id || ref}`,
      date: (tx?.date || log.createdAt).slice(0, 10),
      sortStamp: tx?.createdAt || log.createdAt,
      reference: ref,
      type: 'payment',
      description: tx?.description || `سند صرف للمورد ${ref}`,
      credit: 0,
      debit: amount,
    });
  }

  for (const [voucherRef, allocatedTotal] of allocByVoucher.entries()) {
    if (seenVoucherRefs.has(voucherRef)) continue;
    const tx = state.transactions.find(tr => tr.referenceNumber === voucherRef && tr.type === 'expense');
    const amount = round2(tx?.amount ?? allocatedTotal);
    if (amount <= 0) continue;
    seenVoucherRefs.add(voucherRef);
    const allocStamp = (state.paymentAllocations || []).find(a => a.voucherRef === voucherRef)?.createdAt || '';
    rawEntries.push({
      id: `vch-alloc-${voucherRef}`,
      date: (tx?.date || allocStamp).slice(0, 10),
      sortStamp: tx?.createdAt || allocStamp,
      reference: voucherRef,
      type: 'payment',
      description: tx?.description || `سند صرف للمورد ${voucherRef}`,
      credit: 0,
      debit: amount,
    });
  }

  // 3. Supplier Credit / Debit Notes (account mode only)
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
