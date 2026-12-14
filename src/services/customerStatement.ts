import type { AppState, SaleInvoice } from '@/types';
import { round2 } from '@/lib/money';

export interface StatementEntry {
  customerId: string;
  date: string;
  kind: 'invoice' | 'return' | 'exchange' | 'adjustment' | 'payment' | 'credit' | 'debit';
  ref: string;
  debit: number;
  credit: number;
  note: string;
  inv?: SaleInvoice;
}

/** The same posted ledger drives customer balances, statements and exports. */
export function customerLedger(data: AppState): StatementEntry[] {
  const tenderDays = new Map((data.transactions || []).filter(t => t.tenderId && !t.category?.endsWith('reversal')).map(t => [t.tenderId, t.date]));
  const rows: StatementEntry[] = [];
  const signed = (amount: number) => ({ debit: Math.max(0, amount), credit: Math.max(0, -amount) });

  data.salesInvoices.forEach(inv => {
    if (!inv.customerId) return;
    const status = inv.lifecycleStatus || 'posted';
    const postDate = inv.businessDate || inv.postedAt || inv.createdAt;
    if (status === 'posted') {
      if (inv.tenders?.length) {
        const postDay = postDate.slice(0, 10);
        const initialPaid = inv.tenders
          .filter(t => !t.reversesTenderId && (tenderDays.get(t.id) || t.createdAt.slice(0, 10)) <= postDay)
          .reduce((sum, t) => sum + t.amount, 0);
        const laterCollections = inv.tenders.filter(t => !t.reversesTenderId && (tenderDays.get(t.id) || t.createdAt.slice(0, 10)) > postDay);
        const laterSum = laterCollections.reduce((sum, t) => sum + t.amount, 0);
        const paidAtPosting = round2(Math.max(0, Math.min(inv.paid || 0, Math.max(initialPaid, (inv.paid || 0) - laterSum))));
        rows.push({
          customerId: inv.customerId,
          date: postDate,
          kind: 'invoice',
          ref: inv.invoiceNumber,
          debit: inv.total || 0,
          credit: paidAtPosting,
          note: inv.notes || '',
          inv,
        });
        laterCollections.forEach(t => {
          rows.push({
            customerId: inv.customerId!,
            date: tenderDays.get(t.id) || t.createdAt,
            kind: 'payment',
            ref: inv.invoiceNumber,
            debit: 0,
            credit: t.amount,
            note: inv.notes || '',
          });
        });
      } else {
        rows.push({
          customerId: inv.customerId,
          date: postDate,
          kind: 'invoice',
          ref: inv.invoiceNumber,
          debit: inv.total || 0,
          credit: inv.paid || 0,
          note: inv.notes || '',
          inv,
        });
      }
    } else if (status === 'reversed' && inv.reversedAt) {
      // Preserve historical posting in its original period (fallback to createdAt for legacy invoices)
      const origPostedDate = inv.businessDate || inv.postedAt || inv.createdAt;
      rows.push({
        customerId: inv.customerId,
        date: origPostedDate,
        kind: 'invoice',
        ref: inv.invoiceNumber,
        debit: inv.total || 0,
        credit: inv.paid || 0,
        note: inv.notes || '',
        inv,
      });
      rows.push({
        customerId: inv.customerId,
        date: inv.reversalDate || inv.reversedAt,
        kind: 'credit',
        ref: `REV-${inv.invoiceNumber}`,
        debit: inv.paid || 0,
        credit: inv.total || 0,
        note: inv.reversalReason || '',
      });
    }
  });

  data.returns.forEach(r => {
    if (r.customerId) rows.push({ customerId: r.customerId, date: r.businessDate || r.createdAt, kind: 'return', ref: r.returnNumber, debit: r.refund || 0, credit: r.total || 0, note: r.notes || '' });
  });
  data.exchanges.forEach(e => {
    if (e.customerId) rows.push({ customerId: e.customerId, date: e.businessDate || e.createdAt, kind: 'exchange', ref: e.exchangeNumber, ...signed((e.priceDifference || 0) - (e.paid || 0)), note: e.notes || '' });
  });
  data.customerAdjustments.forEach(a => rows.push({ customerId: a.customerId, date: a.businessDate || a.createdAt, kind: 'adjustment', ref: '-', ...signed(a.amount || 0), note: a.reason || '' }));
  (data.customerTransactions || []).forEach(p => rows.push({ customerId: p.customerId, date: p.businessDate || p.createdAt, kind: p.type === 'payment' ? 'payment' : 'adjustment', ref: p.relatedInvoiceNumber || '-', ...signed(Math.max(0, Number(p.amount) || 0) * (p.direction === 'credit' ? -1 : 1)), note: p.reason || '' }));
  data.creditDebitNotes.filter(n => n.partyType === 'customer' && n.settlementMode !== 'cash').forEach(n => rows.push({ customerId: n.partyId, date: n.businessDate || n.createdAt, kind: n.direction, ref: n.number, ...signed((n.totalInclTax ?? n.amount ?? 0) * (n.direction === 'credit' ? -1 : 1)), note: n.reason || '' }));
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

export function buildCustomerStatement(data: AppState, customerId: string) {
  let balance = 0;
  return customerLedger(data).filter(row => row.customerId === customerId).map(row => {
    balance = round2(balance + row.debit - row.credit);
    return { ...row, balance };
  });
}
