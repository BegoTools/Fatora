import { mayDispatchDocument } from '@/context/appCommands';
import { businessDay } from './reporting';
import { customerLedger } from './customerStatement';
import { findDuplicateJournalEntryNumbers, reconcileDocuments, scopeFinancials } from './reconciliation';
import { backfillTreasuryOpeningJournals, closeTreasuryShift, createTreasuryAccountWithOpeningBalance, reopenTreasuryShift, postPartyVoucher } from './treasuryControls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appReducer, type AppContextState } from '@/context/appReducer';
import { migrate } from '@/db';
import { createPhase00Environment } from '@/test-utils/phase00BaselineHarness';
import type { SaleInvoice } from '@/types';
import * as journal from './journal';
import { checkTreasuryGlIntegrity, generateBalanceSheet, generateIncomeStatement, generateTrialBalance } from './financials';
import { dailyNetSales } from './dashboard';

const stamp = '2026-12-31T22:01:00.000Z';
function setup() {
  const { companies, roles } = createPhase00Environment(stamp);
  const data = companies.companyA.state;
  Object.assign(data.branches!.find(b => b.id === 'branch-main')!, { timeZone: 'Africa/Cairo' });
  const ctx: AppContextState = { data, ui: { currentModule: 'sales', sidebarOpen: true, isLoading: false, toast: null } };
  const sale: SaleInvoice = {
    id: 's04', invoiceNumber: 'INV-004', customerId: data.customers[0].id, customerName: data.customers[0].name,
    items: [{ itemId: data.items[0].id, itemName: 'Standard', quantity: 1, unitPrice: 100, total: 100, discount: 0 }],
    subtotal: 100, discount: 0, total: 100, paid: 70, remaining: 30, paymentMethod: 'cash', paymentStatus: 'partial',
    lifecycleStatus: 'posted', notes: '', extraCharges: [], createdAt: stamp, createdBy: roles.owner.name,
    createdById: roles.owner.id, branchId: 'branch-main', warehouseId: 'wh-main',
  };
  const post = () => appReducer(ctx, { type: 'ADD_SALE', payload: sale }, roles.owner);
  return { ctx, data, sale, post, roles };
}
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
describe('Phase 04', () => {
  it('T15 rolls back all state if posting throws', () => {
    const { ctx, post } = setup();
    const before = structuredClone(ctx);
    vi.spyOn(journal, 'postJournalEntry').mockImplementationOnce(() => { throw Error('fault'); });
    expect(post() === ctx).toBe(true);
    expect(ctx).toEqual(before);
  });
  it('T16 reconciles cash, AR, stock and COGS', () => {
    const { data, post } = setup();
    const result = post().data;
    expect(result.items[0].stockQuantity).toBe(9);
    expect(result.customers[0].balance - data.customers[0].balance).toBe(30);
    expect(result.treasuryAccounts[0].balance - data.treasuryAccounts[0].balance).toBe(70);
    const j = result.journalEntries![0];
    expect([j.totalDebit, j.totalCredit]).toEqual([160, 160]);
    expect(Object.fromEntries(j.lines.map(l => [l.accountId, l.debit - l.credit]))).toEqual({
      [result.treasuryAccounts[0].id]: 70, 'acc-receivable': 30, 'acc-sales-revenue': -100, 'acc-cogs': 60, 'acc-inventory': -60,
    });
    expect(generateIncomeStatement(result).netProfit).toBe(40);
    expect(generateBalanceSheet(result).netIncome).toBe(40);
    expect(generateTrialBalance(result).reduce((s, r) => s + r.netBalance, 0)).toBe(0);
    expect(j).toMatchObject({ branchId: 'branch-main' });
  });
  it('T17 keeps legacy sales with only an expense journal', () => {
    const { sale, post } = setup();
    sale.items[0].unitPrice = sale.items[0].total = sale.subtotal = sale.total = 1000;
    const result = post().data;
    result.journalEntries = [];
    const { updatedState } = journal.postJournalEntry(result, { sourceId: 'rent', sourceType: 'manual', description: 'rent', lines: [
      { accountId: 'acc-expense', accountName: 'Expense', debit: 10, credit: 0 },
      { accountId: 'cash', accountName: 'Cash', debit: 0, credit: 10 },
    ] });
    expect(generateIncomeStatement(updatedState).totalSalesRevenue).toBe(1000);
  });
  it('T18 distinguishes redaction from actual zero', () => {
    const { data, post } = setup();
    Object.assign(data.items[0], { costRedacted: true, averageCost: 0, purchasePrice: 0 });
    const result = post().data;
    expect(result.salesInvoices[0].items[0].unitCost).toBeUndefined();
    expect(result.salesInvoices[0]).toMatchObject({ costPending: true });
    expect(generateIncomeStatement(result)).toMatchObject({ costPending: true });
    expect(reconcileDocuments(result, '', '')[0]).toMatchObject({ status:'pending', cost:null, inventory:null });
    expect(reconcileDocuments({ ...result, journalEntries:[] }, '', '')[0]).toMatchObject({
      status:'missing', cost:null, inventory:null,
    });
  });
  it('T19 uses the Cairo business day across the year boundary', () => {
    const result = setup().post().data;
    expect(result.transactions.at(-1)?.date).toBe('2027-01-01');
    expect(result.journalEntries![0].date).toBe('2027-01-01');
    expect(dailyNetSales(result).get('2027-01-01')).toBe(100);
    expect(generateIncomeStatement(result, '2027-01-01').totalSalesRevenue).toBe(100);
    expect(result.salesInvoices[0].createdAt).toBe(stamp);
  });

  it('T15 rejects missing accounts, invalid amounts and an unbalanced final posting', () => {
    const { ctx, data, post, roles } = setup();
    const before = structuredClone(ctx);
    const accountId = data.treasuryAccounts[0].id;
    const trx = { ...post().data.transactions[0], accountId, category: 'Other', description: 'Income', amount: 20 };
    const original = journal.postJournalEntry;
    const spy = vi.spyOn(journal, 'postJournalEntry').mockImplementationOnce(original)
      .mockImplementationOnce((state, input) => original(state, { ...input, lines: input.lines.map((l, index) => index ? l : { ...l, debit: 30 }) }));
    const result = appReducer(ctx, { type: 'ADD_MULTIPLE_TRANSACTIONS', payload: [trx, { ...trx, id: 'second' }] }, roles.owner);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(result).toBe(ctx);
    expect(ctx).toEqual(before);
    for (const failure of [{accountId: ''}, {debit: -1}, {credit: NaN}]) {
      spy.mockImplementationOnce((state, input) => original(state, { ...input, lines: input.lines.map((l, index) => index ? l : { ...l, ...failure }) }));
      expect(post()).toBe(ctx);
    }
    expect(ctx).toEqual(before);
  });

  it('T15 rejects repeated effects but allows drafts with no posting', () => {
    const { ctx, post, sale } = setup();
    ctx.data.journalEntries = post().data.journalEntries;
    expect(post()).toBe(ctx);
    sale.lifecycleStatus = 'draft';
    const draft = post().data;
    expect(draft.salesInvoices).toHaveLength(1);
    expect(draft.journalEntries).toHaveLength(1);
    expect(draft.transactions).toHaveLength(0);
  });

  it('T16/19 closure preserves all reports and rejects a sale and collection until reopened', () => {
    vi.useFakeTimers().setSystemTime(new Date(stamp));
    const { post, sale } = setup();
    const posted = post();
    const account = posted.data.treasuryAccounts[0];
    const params = { accountId: account.id, referenceNumber: 'CLOSE-04', createdBy: 'owner' };
    const reports = (s: typeof posted.data) => [generateTrialBalance(s), generateBalanceSheet(s), generateIncomeStatement(s), reconcileDocuments(s, '', '')];
    const before = reports(posted.data);
    const closed = closeTreasuryShift(posted.data, { ...params, countedBalance: account.balance });
    expect(closed.lockedTreasuryAccounts![account.id].businessDate).toBe('2027-01-01');
    expect(reports(closed)).toEqual(before);
    const locked = { ...posted, data: closed };
    expect(appReducer(locked, { type: 'ADD_SALE', payload: { ...sale, id: 's2', invoiceNumber: 'INV-2' } })).toBe(locked);
    const collect = (s: AppContextState, paid: number) => appReducer(s, { type: 'UPDATE_SALE', payload: { ...s.data.salesInvoices[0], paid, remaining: 100-paid } });
    expect(collect(locked,80)).toBe(locked);
    expect(() => postPartyVoucher(closed, { ...params, referenceNumber: 'REC', amount: 5, kind: 'receipt', description: 'Receipt' })).toThrow(/closed/);
    const open = reopenTreasuryShift(closed, { ...params, referenceNumber: 'OPEN-04', authorized: true, reason: 'test' });
    expect(reports(open)).toEqual(before);
    const sameDay = collect({ ...posted, data: open },80);
    vi.setSystemTime(new Date('2027-01-01T22:01:00Z'));
    const next = collect(sameDay,90).data;
    const payments = next.journalEntries!.filter(j => j.sourceType === 'payment');
    expect(payments.map(j => j.date)).toEqual(['2027-01-02','2027-01-01']);
    expect(new Set(payments.map(j => j.postingKey)).size).toBe(2);
    expect(reconcileDocuments(next, '', '').map(row => row.status)).toEqual(['matched','matched','matched']);
    expect(customerLedger(next).filter(r => r.ref === sale.invoiceNumber).map(r => [r.date, r.credit])).toEqual([['2027-01-01',80],['2027-01-02',10]]);
    expect(generateIncomeStatement(next).netProfit).toBe(40);
  });

  it('T17 isolates branch sources, legacy, missing, mismatched, reversed and duplicate entries', () => {
    const { post } = setup();
    const posted = post();
    const j = posted.data.journalEntries![0];
    const other = { ...j, id: 'other', branchId: 'branch-2', sourceId: 'other' };
    const orphan = { ...j, id: 'orphan', branchId: undefined, sourceId: 'orphan' };
    const legacy = { ...j, branchId: undefined };
    const scoped = scopeFinancials({ ...posted.data, journalEntries: [other, legacy, orphan] },'branch-main');
    expect(scoped.journalEntries).toEqual([legacy]);
    expect(generateBalanceSheet(scoped).netIncome).toBe(40);
    const match = (...entries: typeof j[]) => reconcileDocuments({ ...scoped, journalEntries: entries }, '', '')[0].status;
    expect(match(legacy)).toBe('matched');
    expect(match()).toBe('missing');
    expect(match(j, legacy)).toBe('duplicate');
    expect(match({ ...j, lines: j.lines.map((l,i) => i ? l : { ...l, accountId: 'wrong' }) })).toBe('different');
    expect(generateTrialBalance(scoped, '2028-01-01')).toEqual([]);
    vi.useFakeTimers().setSystemTime(new Date('2027-01-02T22:01:00Z'));
    const reversed = appReducer(posted, { type:'UPDATE_SALE', payload: { ...scoped.salesInvoices[0], lifecycleStatus: 'reversed' } }).data;
    expect(reconcileDocuments(reversed, '', '').map(r => [r.type, r.status])).toEqual([['sale','matched'],['rev-sale','matched']]);
    expect(generateIncomeStatement(reversed,'2027-01-03').totalSalesRevenue).toBe(-100);
    expect(generateBalanceSheet(reversed).netIncome).toBe(0);
  });

  it('T18 accepts a known zero cost, with no pending flag', () => {
    const { data, post } = setup();
    data.items[0].averageCost = 0;
    const result = post().data;
    expect(result.salesInvoices[0].items[0].unitCost).toBe(0);
    expect(generateIncomeStatement(result)).toMatchObject({ costPending:false, netProfit:100 });
  });

  it('T19 separates manual dates from instants, and respects summer and winter offsets', () => {
    const { data, post, sale } = setup();
    expect(businessDay(data, '2026-12-31T21:59:00Z','branch-main')).toBe('2026-12-31');
    expect(businessDay(data, '2026-07-31T20:59:00Z','branch-main')).toBe('2026-07-31');
    expect(businessDay(data, '2026-07-31T21:01:00Z','branch-main')).toBe('2026-08-01');
    sale.businessDate = '2026-11-30';
    const posted = post().data;
    expect(posted.transactions[0]).toMatchObject({createdAt:stamp, date:sale.businessDate});
    expect(posted.journalEntries![0].date).toBe(sale.businessDate);
    expect(generateIncomeStatement(posted,'2026-11-30','2026-11-30').netProfit).toBe(40);
    expect(dailyNetSales(posted).get('2026-11-30')).toBe(100);
  });

  it('T17 distinguishes an uncovered expense from a posted voucher and never counts either twice', () => {
    const { post, sale } = setup();
    const posted = post().data;
    const voucher = postPartyVoucher(posted, { kind:'receipt', accountId:posted.treasuryAccounts[0].id,
      amount:10, customerId:sale.customerId!, date:'2027-01-01', referenceNumber:'V-1', createdBy:'owner', description:'test' });
    const data = voucher.updatedState;
    expect(reconcileDocuments(data, '', '').map(r => r.status)).toEqual(['matched','matched']);
    expect(generateIncomeStatement(data).netProfit).toBe(40);
    data.transactions.push({ ...voucher.transaction, id:'rent', referenceNumber:'rent', category:'Rent', type:'expense' });
    expect(generateIncomeStatement(data)).toMatchObject({ netProfit:30, ledger:{netProfit:40} });
    expect(reconcileDocuments(data, '', '').find(row => row.ref === 'rent')?.status).toBe('missing');
  });

  it('T18 evaluates live cashier permissions and never approves a margin from redacted prices', () => {
    const { sale, data, roles, ctx } = setup();
    vi.useFakeTimers().setSystemTime(new Date(stamp));
    sale.createdById = roles.cashier.id;
    const action = { type:'ADD_SALE' as const, payload:sale };
    const can = (module: string, permission: string) => module === 'sales' && ['view','create'].includes(permission);
    sale.businessDate = '2026-12-31';
    expect(mayDispatchDocument(action,can,roles.cashier,data)).toBe(false);
    sale.businessDate = '2027-01-01';
    expect(mayDispatchDocument(action,can,roles.cashier,data)).toBe(true);
    expect(mayDispatchDocument(action,() => false,roles.cashier,data)).toBe(false);
    Object.assign(data.items[0], { costRedacted:true, averageCost:0, purchasePrice:0 });
    data.marginPolicy = { minimumMarginPercent:10 };
    expect(appReducer(ctx,action,roles.cashier)).toBe(ctx);
    delete data.marginPolicy;
    expect(appReducer(ctx,action,roles.cashier).data.salesInvoices[0].costPending).toBe(true);
  });

  it('F6: includes clean pre-ledger safe opening balances in statements without mutating migrate(), backfills idempotently on demand, and flags real Treasury vs GL mismatches', () => {
    const { post } = setup();
    // Main Safe starts with 1000 pre-existing opening balance (no opening journal); sale adds +70 cash -> 1070 in Treasury, 70 in raw GL
    let state = post().data;
    // Create a new CIB Bank with 50,000 opening balance (properly posted to Opening Balance Equity)
    state = createTreasuryAccountWithOpeningBalance(state, {
      id: 'acc-cib', name: 'CIB Bank', nameAr: 'بنك CIB', type: 'bank', balance: 50000,
      isActive: true, createdAt: stamp, branchId: 'branch-main',
    }, 'owner');

    // migrate() must NOT silently inject synthetic entries into state.journalEntries
    const migrated = migrate(state);
    expect(migrated.journalEntries).toHaveLength(state.journalEntries!.length);

    // Financial statements incorporate the clean pre-ledger opening balances without double-posting CIB Bank
    const bsClean = generateBalanceSheet(migrated, '2027-01-31');
    expect(bsClean.treasuryIntegrity.hasDiscrepancy).toBe(false);
    expect(bsClean.treasuryIntegrity.totalDifference).toBe(0);
    expect(bsClean.totalAssets).toBe(bsClean.totalLiabilitiesAndEquity);
    expect(bsClean.assets.find(a => a.accountName === 'Main Safe')?.netBalance).toBe(1070);
    expect(bsClean.assets.find(a => a.accountName === 'CIB Bank')?.netBalance).toBe(50000);

    // Explicit backfillTreasuryOpeningJournals materializes opening journals idempotently without double-posting CIB Bank
    const backfilled = backfillTreasuryOpeningJournals(migrated);
    const cibOpeningCount = (backfilled.journalEntries || []).filter(
      j => j.lines.some(l => l.accountId === 'acc-cib' && l.debit > 0),
    ).length;
    expect(cibOpeningCount).toBe(1);
    expect(backfillTreasuryOpeningJournals(backfilled).journalEntries).toEqual(backfilled.journalEntries);
    const bsBackfilled = generateBalanceSheet(backfilled, '2027-01-31');
    expect(bsBackfilled.assets.find(a => a.accountName === 'Main Safe')?.netBalance).toBe(1070);
    expect(bsBackfilled.assets.find(a => a.accountName === 'CIB Bank')?.netBalance).toBe(50000);
    expect(bsBackfilled.treasuryIntegrity.hasDiscrepancy).toBe(false);

    // A REAL Treasury vs GL mismatch (unjournaled cash expense reducing Main Safe by 250) MUST be flagged
    const corrupted = structuredClone(migrated);
    corrupted.treasuryAccounts = corrupted.treasuryAccounts.map(a =>
      a.id === 'acc-safe' ? { ...a, balance: a.balance - 250 } : a,
    );
    corrupted.transactions.push({
      id: 'tr-unjournaled-rent', accountId: 'acc-safe', accountName: 'Main Safe', type: 'expense',
      amount: 250, description: 'Unjournaled rent', referenceNumber: 'EXP-UNJ', category: 'Rent',
      date: '2027-01-01', createdAt: stamp, createdBy: 'owner', branchId: 'branch-main',
    });
    const bsCorrupted = generateBalanceSheet(corrupted, '2027-01-31');
    expect(bsCorrupted.treasuryIntegrity.hasDiscrepancy).toBe(true);
    expect(bsCorrupted.treasuryIntegrity.mismatchedAccounts.map(a => a.accountId)).toContain('acc-safe');
    expect(checkTreasuryGlIntegrity(corrupted, '2027-01-31').hasDiscrepancy).toBe(true);
  });

  it('F13: assigns JV numbers from max existing suffix (never resets to 1), avoids redacted-cashier JV-00001 collisions, and flags duplicate JV numbers in reconciliation', () => {
    const { data, post } = setup();
    // Pre-seed ledger with high JV-00080 (only 1 entry in array -> length+1 would wrongly emit JV-00002)
    data.journalEntries = [{
      id: 'jv-owner-80', entryNumber: 'JV-00080', sourceType: 'manual', sourceId: 'seed-80',
      date: '2026-12-30', description: 'Seed', totalDebit: 10, totalCredit: 10, createdAt: '2026-12-30T10:00:00Z',
      branchId: 'branch-main',
      lines: [
        { accountId: 'acc-safe', accountName: 'Main Safe', debit: 10, credit: 0 },
        { accountId: 'acc-capital-equity', accountName: 'Owner Equity', debit: 0, credit: 10 },
      ],
    }];
    const afterSale = post().data;
    expect(afterSale.journalEntries![0].entryNumber).toBe('JV-00081');

    // Redacted POS session (costRedacted + empty journalEntries) must NOT emit colliding JV-00001
    const redactedSetup = setup();
    Object.assign(redactedSetup.data.items[0], { costRedacted: true, averageCost: 0, purchasePrice: 0 });
    redactedSetup.data.journalEntries = [];
    const redactedSale = redactedSetup.post().data;
    expect(redactedSale.journalEntries![0].entryNumber).not.toBe('JV-00001');
    expect(redactedSale.journalEntries![0].entryNumber).toBe('JV-INV-004');

    // Duplicate JV entry numbers across distinct entries MUST be detected and NEVER silently marked "matched"
    const s1 = setup().post().data;
    const dupState = {
      ...s1,
      journalEntries: [
        { ...s1.journalEntries![0], id: 'jv-a', entryNumber: 'JV-00001' },
        {
          id: 'jv-b', entryNumber: 'JV-00001', sourceType: 'manual' as const, sourceId: 'manual-dup',
          date: '2027-01-01', description: 'Colliding entry', totalDebit: 50, totalCredit: 50,
          createdAt: '2027-01-01T12:00:00Z', branchId: 'branch-main',
          lines: [
            { accountId: 'acc-safe', accountName: 'Main Safe', debit: 50, credit: 0 },
            { accountId: 'acc-capital-equity', accountName: 'Owner Equity', debit: 0, credit: 50 },
          ],
        },
      ],
    };
    const dupGroups = findDuplicateJournalEntryNumbers(dupState.journalEntries);
    expect(dupGroups).toEqual([{ entryNumber: 'JV-00001', count: 2, entryIds: ['jv-a', 'jv-b'] }]);

    const reconciled = reconcileDocuments(dupState, '', '');
    const saleRow = reconciled.find(r => r.ref === 'INV-004');
    const manualRow = reconciled.find(r => r.ref === 'manual-dup');
    expect(saleRow?.status).toBe('duplicate');
    expect(saleRow?.differences).toContain('duplicate-entry-number JV-00001 (x2)');
    expect(manualRow?.status).toBe('duplicate');
    expect(manualRow?.differences).toContain('duplicate-entry-number JV-00001 (x2)');
  });
});
