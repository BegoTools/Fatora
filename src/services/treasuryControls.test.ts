import { describe, expect, it } from 'vitest';
import type { AppState } from '@/types';
import { closeTreasuryShift, createTreasuryAccountWithOpeningBalance, getInvoiceEffectiveRemaining, isTreasuryAccountLocked, postPartyVoucher, reopenTreasuryShift, transferTreasuryFunds } from './treasuryControls';

function makeState(): AppState {
  return {
    treasuryAccounts: [{ id: 'safe-1', name: 'Safe', nameAr: 'الخزينة', type: 'safe', balance: 0, isActive: true, createdAt: '2026-01-01T00:00:00.000Z' }],
    customers: [{ id: 'customer-1', name: 'Customer', nameAr: 'عميل', phone: '', email: '', address: '', creditLimit: 0, balance: 0, isActive: true, createdAt: '2026-01-01T00:00:00.000Z' }],
    suppliers: [{ id: 'supplier-1', name: 'Supplier', nameAr: 'مورد', phone: '', email: '', address: '', balance: 0, isActive: true, createdAt: '2026-01-01T00:00:00.000Z' }],
    transactions: [], auditLogs: [], journalEntries: [], customerTransactions: [],
  } as unknown as AppState;
}

describe('treasury controls', () => {
  it('numbers transfers across the journal, both cash movements and audit log without counting old UUIDs', () => {
    const bank = { id: 'bank-1', name: 'Bank', nameAr: 'البنك', type: 'bank' as const, balance: 100, isActive: true, createdAt: new Date().toISOString() };
    const opened = createTreasuryAccountWithOpeningBalance(makeState(), bank, 'Owner');
    const params = { fromAccountId: bank.id, toAccountId: 'safe-1', amount: 10, description: 'Float', createdBy: 'Owner' };
    const legacy = transferTreasuryFunds(opened, { ...params, referenceNumber: 'TV-6598bc85-27e7-4e59-bda9-e07f42d15999' });
    const first = transferTreasuryFunds(legacy.updatedState, params);
    expect(first.transactions.map(tr => tr.referenceNumber)).toEqual(['TV-00001', 'TV-00001']);
    const second = transferTreasuryFunds(first.updatedState, params);
    const entry = second.updatedState.journalEntries?.[0];
    expect(entry?.sourceId).toBe('TV-00002');
    expect(entry?.lines.map(line => line.memo)).toEqual(['TV-00002', 'TV-00002']);
    expect(second.updatedState.auditLogs.some(log => log.entityId === 'TV-00002')).toBe(true);
    expect(second.updatedState.treasuryAccounts.map(a => a.balance)).toEqual([30, 70]);
  });
  it('posts an auditable customer receipt with a balanced journal and customer ledger entry', () => {
    const state = makeState();
    state.customers[0] = { ...state.customers[0], balance: 100 };
    const result = postPartyVoucher(state, { kind: 'receipt', accountId: state.treasuryAccounts[0].id, customerId: state.customers[0].id, amount: 60, referenceNumber: 'RV-100', description: 'Invoice settlement', createdBy: 'Cashier' });
    expect(result.updatedState.transactions.at(-1)?.referenceNumber).toBe('RV-100');
    expect(result.updatedState.journalEntries?.[0].totalDebit).toBe(60);
    expect(result.updatedState.journalEntries?.[0].totalCredit).toBe(60);
    expect(result.updatedState.customerTransactions?.[0]).toMatchObject({ customerId: state.customers[0].id, type: 'payment', direction: 'credit', amount: 60 });
    expect(result.updatedState.auditLogs[0].description).toContain('[RV-100]');
  });

  it('posts supplier payment, rejects duplicate vouchers, and keeps the account non-negative', () => {
    const state = makeState();
    state.treasuryAccounts[0] = { ...state.treasuryAccounts[0], balance: 250 };
    state.suppliers[0] = { ...state.suppliers[0], balance: 180 };
    const result = postPartyVoucher(state, { kind: 'payment', accountId: state.treasuryAccounts[0].id, supplierId: state.suppliers[0].id, amount: 180, referenceNumber: 'PV-100', description: 'PO settlement', createdBy: 'Manager' });
    expect(result.updatedState.treasuryAccounts[0].balance).toBe(70);
    expect(result.updatedState.suppliers[0].balance).toBe(0);
    expect(() => postPartyVoucher(result.updatedState, { kind: 'payment', accountId: state.treasuryAccounts[0].id, supplierId: state.suppliers[0].id, amount: 1, referenceNumber: 'PV-100', description: 'Duplicate', createdBy: 'Manager' })).toThrow('already exists');
  });

  it('locks a balanced close, blocks changes, and only reopens with authorization', () => {
    const state = makeState();
    state.treasuryAccounts[0] = { ...state.treasuryAccounts[0], balance: 75 };
    const closed = closeTreasuryShift(state, { accountId: state.treasuryAccounts[0].id, countedBalance: 75, referenceNumber: 'SC-100', createdBy: 'Cashier' });
    expect(isTreasuryAccountLocked(closed, state.treasuryAccounts[0].id)).toBe(true);
    expect(() => postPartyVoucher(closed, { kind: 'receipt', accountId: state.treasuryAccounts[0].id, amount: 1, referenceNumber: 'RV-101', description: 'Blocked', createdBy: 'Cashier' })).toThrow('closed');
    expect(() => reopenTreasuryShift(closed, { accountId: state.treasuryAccounts[0].id, referenceNumber: 'SR-100', reason: 'Correction', createdBy: 'Cashier', authorized: false })).toThrow('authorized');
    const opened = reopenTreasuryShift(closed, { accountId: state.treasuryAccounts[0].id, referenceNumber: 'SR-100', reason: 'Correction', createdBy: 'Manager', authorized: true });
    expect(isTreasuryAccountLocked(opened, state.treasuryAccounts[0].id)).toBe(false);
  });

  it('creates opening balance and transfer documents as balanced, auditable records', () => {
    const state = makeState();
    const account = { id: 'bank-1', name: 'Bank', nameAr: 'البنك', type: 'bank' as const, balance: 100, isActive: true, createdAt: new Date().toISOString() };
    const opened = createTreasuryAccountWithOpeningBalance(state, account, 'Owner');
    const transferred = transferTreasuryFunds(opened, { fromAccountId: 'bank-1', toAccountId: state.treasuryAccounts[0].id, amount: 40, referenceNumber: 'TV-100', description: 'Float', createdBy: 'Owner' });
    expect(transferred.updatedState.journalEntries?.every(entry => entry.totalDebit === entry.totalCredit)).toBe(true);
    expect(transferred.updatedState.transactions.filter(transaction => transaction.referenceNumber === 'TV-100')).toHaveLength(2);
  });

  it('persists shift locks and allocates party vouchers FIFO across open invoices', () => {
    const state = makeState();
    state.salesInvoices = [
      {
        id: 'sale-old', invoiceNumber: 'INV-1', customerId: 'customer-1', customerName: 'Customer', items: [],
        subtotal: 100, discount: 0, total: 100, paid: 0, remaining: 100, paymentMethod: 'credit', paymentStatus: 'credit',
        notes: '', extraCharges: [], createdAt: '2026-01-01T00:00:00.000Z', createdBy: 'Admin', lifecycleStatus: 'posted',
      },
      {
        id: 'sale-new', invoiceNumber: 'INV-2', customerId: 'customer-1', customerName: 'Customer', items: [],
        subtotal: 80, discount: 0, total: 80, paid: 0, remaining: 80, paymentMethod: 'credit', paymentStatus: 'credit',
        notes: '', extraCharges: [], createdAt: '2026-01-02T00:00:00.000Z', createdBy: 'Admin', lifecycleStatus: 'posted',
      },
    ];
    state.customers[0] = { ...state.customers[0], balance: 180 };

    const afterVoucher = postPartyVoucher(state, {
      kind: 'receipt', accountId: 'safe-1', customerId: 'customer-1',
      amount: 130, referenceNumber: 'RV-FIFO', description: 'Settlement', createdBy: 'Cashier',
    }).updatedState;

    expect(afterVoucher.paymentAllocations).toHaveLength(2);
    expect(getInvoiceEffectiveRemaining(afterVoucher, state.salesInvoices[0])).toBe(0);
    expect(getInvoiceEffectiveRemaining(afterVoucher, state.salesInvoices[1])).toBe(50);

    const closed = closeTreasuryShift(afterVoucher, { accountId: 'safe-1', countedBalance: 130, referenceNumber: 'SC-FIFO', createdBy: 'Cashier' });
    expect(closed.lockedTreasuryAccounts?.['safe-1']).toBeDefined();
    expect(isTreasuryAccountLocked({ ...closed, auditLogs: [] }, 'safe-1')).toBe(true);
  });
});
