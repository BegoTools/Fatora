import { commitAction } from '@/context/appCommands';
import { describe, expect, it, vi } from 'vitest';
import * as dbModule from '@/db';
import { appReducer, applyWeightedAverageReceipt } from '@/context/AppContext';
import { getDefaultState } from '@/db';
import { parseStrictNumber } from '@/lib/validation';
import { normalizeInvoice } from '@/components/invoice/invoiceModel';
import { BUILTIN_SECTORS } from '@/services/sectors';
import { MAIN_WAREHOUSE_ID } from '@/services/warehouse';
import { generateBalanceSheet, generateIncomeStatement, previewExchangeTotals } from '@/services/financials';
import { generateSequentialNumber, parseSequentialSuffix } from '@/services/idAndNumbering';
import { deduplicateJournalEntryNumbers, nextJournalEntryNumber } from '@/services/journal';
import { computeNextInvoiceNumbers } from '@/services/saleReplay';
import { backfillTreasuryOpeningJournals, getInvoiceEffectiveRemaining, postEquityVoucher } from '@/services/treasuryControls';
import type {
  AppState,
  Customer,
  Employee,
  ExchangeInvoice,
  Item,
  PayrollRecord,
  ReturnInvoice,
  SaleInvoice,
} from '@/types';

const TS = '2026-12-04T10:00:00.000Z';

function makeContext(overrides?: Partial<AppState>) {
  const base = getDefaultState();
  return {
    data: {
      ...base,
      treasuryAccounts: base.treasuryAccounts.map(a => (a.type === 'safe' ? { ...a, balance: 5000 } : a)),
      ...overrides,
    },
    ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
  } as Parameters<typeof appReducer>[0];
}

function makeItem(id: string, stockQuantity = 10, purchasePrice = 40, salePrice = 100): Item {
  return {
    id,
    name: id,
    nameAr: id,
    barcode: `BC-${id}`,
    barcodes: [`BC-${id}`],
    subUnits: [],
    categoryId: '',
    unit: 'piece',
    purchasePrice,
    averageCost: purchasePrice,
    salePrice,
    wholesalePrice: 0,
    stockQuantity,
    minStockLevel: 1,
    description: '',
    isActive: true,
    taxable: true,
    createdAt: TS,
  };
}

function makeCustomer(id: string, balance = 0): Customer {
  return {
    id,
    name: id,
    nameAr: id,
    phone: '01012345678',
    email: 'c@example.com',
    address: '',
    creditLimit: 5000,
    balance,
    isActive: true,
    createdAt: TS,
  };
}

describe('Fatora ERP QA v1.0.6 -> v1.0.7 Regression Suite', () => {
  it('C2: COMMIT_STATE persists changes whereas SET_STATE only hydrates local memory', () => {
    const saveSpy = vi.spyOn(dbModule, 'saveState').mockImplementation(() => undefined);
    try {
      const ctx = makeContext();
      const hydrated = { ...ctx.data, notes: undefined };
      commitAction(ctx, { type: 'SET_STATE', payload: hydrated as AppState });
      expect(saveSpy).not.toHaveBeenCalled();

      appReducer(ctx, { type: 'COMMIT_STATE', payload: hydrated as AppState });
      expect(saveSpy).not.toHaveBeenCalled();
      commitAction(ctx, { type: 'COMMIT_STATE', payload: hydrated as AppState });
      expect(saveSpy).toHaveBeenCalledTimes(1);
    } finally {
      saveSpy.mockRestore();
    }
  });

  it('C1: computeNextInvoiceNumbers re-numbers colliding local sales above cloud max', () => {
    const base = getDefaultState();
    const mkSale = (id: string, invoiceNumber: string, createdAt: string): SaleInvoice => ({
      id,
      invoiceNumber,
      customerId: null,
      customerName: 'Walk-in',
      items: [],
      subtotal: 100,
      discount: 0,
      extraCharges: [],
      total: 100,
      paid: 100,
      remaining: 0,
      paymentMethod: 'cash',
      paymentStatus: 'paid',
      notes: '',
      createdAt,
      createdBy: 'Cashier',
    });

    const cloudState: AppState = {
      ...base,
      salesInvoices: [mkSale('s-1', 'INV-00290', '2026-12-04T09:00:00Z')],
    };
    const localUnsynced = [
      mkSale('s-2', 'INV-00290', '2026-12-04T09:01:00Z'),
      mkSale('s-3', 'INV-00295', '2026-12-04T09:02:00Z'),
    ];

    const { renumberedSales, renamedNumbers } = computeNextInvoiceNumbers(cloudState, localUnsynced);
    expect(renamedNumbers).toEqual([{ from: 'INV-00290', to: 'INV-00291' }]);
    expect(renumberedSales.map(s => s.invoiceNumber)).toEqual(['INV-00291', 'INV-00295']);
  });

  it('H2: previewExchangeTotals applies VAT symmetrically and ADD_EXCHANGE rejects empty returns or walk-in credit', () => {
    const itemA = makeItem('item-a', 10, 50, 100);
    const itemB = makeItem('item-b', 10, 80, 200);
    const ctx = makeContext({ items: [itemA, itemB] });

    const preview = previewExchangeTotals(
      ctx.data,
      { taxRate: 0.14, pricesIncludeVat: false },
      [{ itemId: 'item-a', quantity: 1, unitPrice: 100, discount: 0 }],
      [{ itemId: 'item-b', quantity: 1, unitPrice: 200, discount: 0 }],
    );
    expect(preview.returnedTotal).toBe(114);
    expect(preview.newTotal).toBe(228);
    expect(preview.priceDifference).toBe(114);

    // Reject empty returnedItems
    const emptyRetEx: ExchangeInvoice = {
      id: 'ex-empty',
      exchangeNumber: 'EX-00001',
      originalInvoiceId: 'inv-1',
      originalInvoiceNumber: 'INV-00001',
      customerId: null,
      customerName: 'Walk-in',
      returnedItems: [],
      newItems: [{ itemId: 'item-b', itemName: 'item-b', quantity: 1, unitPrice: 200, discount: 0, total: 200 }],
      returnedTotal: 0,
      newTotal: 200,
      priceDifference: 200,
      paid: 200,
      paymentMethod: 'cash',
      notes: '',
      createdAt: TS,
      createdBy: 'Cashier',
    };
    const afterEmpty = appReducer(ctx, { type: 'ADD_EXCHANGE', payload: emptyRetEx });
    expect(afterEmpty.data.exchanges).toHaveLength(0);

    // Reject walk-in exchange with unpaid positive price difference
    const walkInUnpaid: ExchangeInvoice = {
      ...emptyRetEx,
      id: 'ex-walkin',
      returnedItems: [{ itemId: 'item-a', itemName: 'item-a', quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
      returnedTotal: 100,
      priceDifference: 100,
      paid: 0,
    };
    const afterWalkIn = appReducer(ctx, { type: 'ADD_EXCHANGE', payload: walkInUnpaid });
    expect(afterWalkIn.data.exchanges).toHaveLength(0);
  });

  it('H5: ADD_SALE blocks posted sales with zero or negative total', () => {
    const item = makeItem('item-a', 10, 40, 100);
    const ctx = makeContext({ items: [item] });
    const zeroSale: SaleInvoice = {
      id: 'sale-zero',
      invoiceNumber: 'INV-00001',
      customerId: null,
      customerName: 'Walk-in',
      items: [{ itemId: 'item-a', itemName: 'item-a', quantity: 1, unitPrice: 100, discount: 100, total: 0 }],
      subtotal: 100,
      discount: 100,
      extraCharges: [],
      total: 0,
      paid: 0,
      remaining: 0,
      paymentMethod: 'cash',
      paymentStatus: 'paid',
      lifecycleStatus: 'posted',
      notes: '',
      createdAt: TS,
      createdBy: 'Cashier',
    };
    const next = appReducer(ctx, { type: 'ADD_SALE', payload: zeroSale });
    expect(next.data.salesInvoices).toHaveLength(0);
    expect(next.data.items[0].stockQuantity).toBe(10);
  });

  it('H6: getInvoiceEffectiveRemaining deducts return credits and ADD_RETURN updates original invoice paymentStatus', () => {
    const item = makeItem('item-a', 9, 40, 100);
    const cust = makeCustomer('cust-1', 0);
    const sale: SaleInvoice = {
      id: 'sale-1',
      invoiceNumber: 'INV-00001',
      customerId: cust.id,
      customerName: cust.name,
      items: [{ itemId: item.id, itemName: item.name, quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
      subtotal: 100,
      discount: 0,
      extraCharges: [],
      total: 100,
      paid: 0,
      remaining: 100,
      paymentMethod: 'credit',
      paymentStatus: 'credit',
      lifecycleStatus: 'posted',
      notes: '',
      createdAt: TS,
      createdBy: 'Owner',
    };
    const ctx = makeContext({ items: [item], customers: [cust], salesInvoices: [sale] });
    expect(getInvoiceEffectiveRemaining(ctx.data, sale)).toBe(100);

    const ret: ReturnInvoice = {
      id: 'ret-1',
      returnNumber: 'RET-00001',
      originalInvoiceId: sale.id,
      originalInvoiceNumber: sale.invoiceNumber,
      customerId: cust.id,
      customerName: cust.name,
      items: [{ itemId: item.id, itemName: item.name, quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
      taxAmount: 0,
      total: 100,
      refund: 0,
      notes: '',
      createdAt: TS,
      createdBy: 'Owner',
    };

    const afterRet = appReducer(ctx, { type: 'ADD_RETURN', payload: ret });
    const updatedSale = afterRet.data.salesInvoices.find(s => s.id === sale.id)!;
    expect(updatedSale.remaining).toBe(0);
    expect(updatedSale.paymentStatus).toBe('returned');
    expect(getInvoiceEffectiveRemaining(afterRet.data, updatedSale)).toBe(0);
  });

  it('H3: parseStrictNumber accepts decimal commas and DELETE_ITEM posts opening stock reversal journal', () => {
    expect(parseStrictNumber('12,5')).toEqual({ ok: true, value: 12.5 });
    expect(parseStrictNumber('١٥٫٢٥')).toEqual({ ok: true, value: 15.25 });
    expect(parseStrictNumber('abc').ok).toBe(false);
    expect(parseStrictNumber(-5).ok).toBe(false);

    const ctx = makeContext();
    const item = makeItem('item-open', 5, 20, 50);
    const added = appReducer(ctx, { type: 'ADD_ITEM', payload: item });
    const openJournalCount = (added.data.journalEntries || []).filter(j => j.sourceId === 'open-item:item-open').length;
    expect(openJournalCount).toBe(1);

    const deleted = appReducer(added, { type: 'DELETE_ITEM', payload: item.id });
    expect(deleted.data.items).toHaveLength(0);
    const revJournal = (deleted.data.journalEntries || []).find(j => j.sourceId === 'del-item:item-open');
    expect(revJournal).toBeDefined();
    expect(revJournal?.totalDebit).toBe(100);
    expect(revJournal?.totalCredit).toBe(100);
  });

  it('H4 & N1: IncomeStatement.netProfit equals BalanceSheet.netIncome across payroll accrual/payment and equity vouchers', () => {
    const emp: Employee = {
      id: 'emp-1',
      employeeNumber: 'E-01',
      name: 'Sam',
      nameAr: 'سام',
      phone: '',
      email: '',
      address: '',
      jobTitle: 'Clerk',
      department: 'Sales',
      hireDate: '2026-01-01',
      salary: 1000,
      commissionRate: 0,
      isActive: true,
      createdAt: TS,
    };
    const pay: PayrollRecord = {
      id: 'pay-1',
      employeeId: emp.id,
      employeeName: emp.name,
      month: 'dec',
      year: 2026,
      baseSalary: 1000,
      commission: 0,
      bonus: 0,
      deductions: 0,
      advanceDeduction: 0,
      socialInsurance: 80,
      netSalary: 920,
      status: 'draft',
      createdAt: TS,
    };

    let ctx = makeContext({ employees: [emp], payrollRecords: [pay] });
    // Approve payroll -> posts accrual expense journal (salary 1000)
    ctx = appReducer(ctx, { type: 'UPDATE_PAYROLL', payload: { ...pay, status: 'approved' } });
    // Pay payroll -> settles accrued salaries payable + cash
    ctx = appReducer(ctx, { type: 'UPDATE_PAYROLL', payload: { ...pay, status: 'paid' } });

    // Owner Capital + Owner Drawing via postEquityVoucher should stay in Equity, NOT P&L
    const safeId = ctx.data.treasuryAccounts.find(a => a.type === 'safe')!.id;
    const capRes = postEquityVoucher(ctx.data, {
      kind: 'owner_capital',
      accountId: safeId,
      amount: 3000,
      referenceNumber: 'EQ-CAP-1',
      description: 'Capital injection',
      createdBy: 'Owner',
      date: '2026-12-04',
    });
    const drawRes = postEquityVoucher(capRes.updatedState, {
      kind: 'owner_drawing',
      accountId: safeId,
      amount: 500,
      referenceNumber: 'EQ-DRW-1',
      description: 'Owner draw',
      createdBy: 'Owner',
      date: '2026-12-04',
    });

    const pnl = generateIncomeStatement(drawRes.updatedState, '2026-12-01', '2026-12-31T23:59:59.999Z');
    const bs = generateBalanceSheet(drawRes.updatedState, '2026-12-31');

    expect(pnl.totalSalesRevenue).toBe(0);
    expect(pnl.totalOperatingExpenses).toBe(1000);
    expect(pnl.netProfit).toBe(bs.netIncome);
  });

  it('L2: applyWeightedAverageReceipt updates both averageCost and purchasePrice', () => {
    const item = makeItem('item-wac', 10, 40, 80);
    const updated = applyWeightedAverageReceipt([item], 'item-wac', 10, 60);
    expect(updated[0].stockQuantity).toBe(20);
    expect(updated[0].averageCost).toBe(50);
    expect(updated[0].purchasePrice).toBe(60);
  });

  it('H2: ADD_EXCHANGE rejects a zero-stock replacement item instead of turning the exchange into a return', () => {
    const origItem = makeItem('item-orig', 5, 50, 100);
    const zeroRepl = makeItem('item-zero', 0, 50, 100);
    const origSale: SaleInvoice = {
      id: 'sale-h2',
      invoiceNumber: 'INV-H2',
      customerId: 'cust-1',
      customerName: 'Cust',
      items: [{ itemId: origItem.id, itemName: origItem.name, quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
      subtotal: 100,
      discount: 0,
      extraCharges: [],
      total: 100,
      paid: 100,
      remaining: 0,
      paymentMethod: 'cash',
      paymentStatus: 'paid',
      notes: '',
      createdAt: TS,
      createdBy: 'Admin',
    };
    const ctx = makeContext({ items: [origItem, zeroRepl], salesInvoices: [origSale] });
    const exchange: ExchangeInvoice = {
      id: 'ex-h2',
      exchangeNumber: 'EXC-H2',
      originalInvoiceId: origSale.id,
      originalInvoiceNumber: origSale.invoiceNumber,
      customerId: 'cust-1',
      customerName: 'Cust',
      returnedItems: [{ itemId: origItem.id, itemName: origItem.name, quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
      newItems: [{ itemId: zeroRepl.id, itemName: zeroRepl.name, quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
      returnedTotal: 100,
      newTotal: 100,
      priceDifference: 0,
      paid: 0,
      notes: '',
      createdAt: TS,
      createdBy: 'Admin',
    };

    const next = appReducer(ctx, { type: 'ADD_EXCHANGE', payload: exchange });
    expect(next.data.exchanges).toHaveLength(0);
    expect(next.data.items.find(i => i.id === origItem.id)?.stockQuantity).toBe(5);
  });

  it('H3 & Extra Collection Sync: keeps credit sale partial after downward exchange and settles to paid on full collection', () => {
    const itemA = makeItem('item-a', 5, 3000, 5000);
    const itemB = makeItem('item-b', 5, 2500, 3933);
    const creditSale: SaleInvoice = {
      id: 'sale-h3',
      invoiceNumber: 'INV-H3',
      customerId: 'cust-h3',
      customerName: 'Tarek',
      items: [{ itemId: itemA.id, itemName: itemA.name, quantity: 1, unitPrice: 5000, discount: 0, total: 5000 }],
      subtotal: 5000,
      discount: 0,
      extraCharges: [],
      total: 5000,
      paid: 0,
      remaining: 5000,
      paymentMethod: 'credit',
      paymentStatus: 'unpaid',
      notes: '',
      createdAt: TS,
      createdBy: 'Admin',
    };
    const cust = makeCustomer('cust-h3', 5000);
    const ctx = makeContext({ items: [itemA, itemB], customers: [cust], salesInvoices: [creditSale] });

    const exchange: ExchangeInvoice = {
      id: 'ex-h3',
      exchangeNumber: 'EXC-H3',
      originalInvoiceId: creditSale.id,
      originalInvoiceNumber: creditSale.invoiceNumber,
      customerId: cust.id,
      customerName: cust.name,
      returnedItems: [{ itemId: itemA.id, itemName: itemA.name, quantity: 1, unitPrice: 5000, discount: 0, total: 5000 }],
      newItems: [{ itemId: itemB.id, itemName: itemB.name, quantity: 1, unitPrice: 3933, discount: 0, total: 3933 }],
      returnedTotal: 5000,
      newTotal: 3933,
      priceDifference: -1067,
      paid: 0,
      notes: '',
      createdAt: TS,
      createdBy: 'Admin',
    };

    const afterEx = appReducer(ctx, { type: 'ADD_EXCHANGE', payload: exchange });
    const invAfterEx = afterEx.data.salesInvoices.find(s => s.id === creditSale.id)!;
    expect(invAfterEx.remaining).toBe(3933);
    expect(invAfterEx.paymentStatus).toBe('partial');

    const normalized = normalizeInvoice(invAfterEx, afterEx.data.customers[0], 0, undefined, undefined, {
      exchanges: afterEx.data.exchanges,
    });
    expect(normalized.netAmount).toBe(3933);
    expect(normalized.effectiveRemaining).toBe(3933);

    const afterCollect = appReducer(afterEx, {
      type: 'UPDATE_SALE',
      payload: { ...invAfterEx, paid: 3933, remaining: 0, paymentStatus: 'paid' },
    });
    const settled = afterCollect.data.salesInvoices.find(s => s.id === creditSale.id)!;
    expect(settled.remaining).toBe(0);
    expect(settled.paymentStatus).toBe('paid');
  });

  it('M3: BUILTIN_SECTORS.pharmacy enables expiry tracking without clothing size/color and ADD_PURCHASE propagates batch/expiry', () => {
    expect(BUILTIN_SECTORS.pharmacy.showExpiryDate).toBe(true);
    expect(BUILTIN_SECTORS.pharmacy.showColorSize).toBe(false);
    expect(BUILTIN_SECTORS.pharmacy.allowNegativeStock).toBe(false);

    const med = makeItem('item-med', 10, 20, 35);
    const ctx = makeContext({
      items: [med],
      suppliers: [{
        id: 'sup-1',
        name: 'PharmaDist',
        nameAr: 'فارما ديست',
        phone: '0100000000',
        email: '',
        address: '',
        balance: 0,
        isActive: true,
        createdAt: TS,
      }],
    });
    const next = appReducer(ctx, {
      type: 'ADD_PURCHASE',
      payload: {
        id: 'pur-m3',
        invoiceNumber: 'PO-M3',
        supplierId: 'sup-1',
        supplierName: 'PharmaDist',
        items: [{
          itemId: med.id,
          itemName: med.name,
          quantity: 5,
          unitPrice: 22,
          discount: 0,
          total: 110,
          batchNumber: 'B-2026-09',
          expiryDate: '2027-06-30',
        }],
        subtotal: 110,
        discount: 0,
        shippingCost: 0,
        extraCharges: [],
        total: 110,
        paid: 110,
        remaining: 0,
        paymentStatus: 'paid',
        notes: '',
        createdAt: TS,
        createdBy: 'Admin',
      },
    });
    const updatedMed = next.data.items.find(i => i.id === med.id)!;
    expect(updatedMed.batchNumber).toBe('B-2026-09');
    expect(updatedMed.expiryDate).toBe('2027-06-30');
  });

  it('L5: enforces safe ADD/DELETE guards for warehouses and branches', () => {
    const stockedItem: Item = {
      ...makeItem('item-wh', 4, 10, 20),
      stockByWarehouse: [{ warehouseId: 'wh-branch', quantity: 4 }],
    };
    let ctx = makeContext({
      items: [stockedItem],
      activeBranchId: 'br-active',
      branches: [
        { id: 'br-active', name: 'Main Branch', nameAr: 'الفرع الرئيسي', isActive: true, createdAt: TS },
        { id: 'br-spare', name: 'Spare Branch', nameAr: 'فرع إضافي', isActive: true, createdAt: TS },
      ],
    });

    ctx = appReducer(ctx, {
      type: 'ADD_WAREHOUSE',
      payload: { id: 'wh-branch', name: 'Branch WH', nameAr: 'مخزن الفرع', code: 'WH-2', isMain: false, isActive: true, createdAt: TS },
    });
    ctx = appReducer(ctx, {
      type: 'ADD_WAREHOUSE',
      payload: { id: 'wh-empty', name: 'Empty WH', nameAr: 'مخزن فارغ', code: 'WH-3', isMain: false, isActive: true, createdAt: TS },
    });

    // Cannot delete main warehouse or stocked warehouse
    ctx = appReducer(ctx, { type: 'DELETE_WAREHOUSE', payload: MAIN_WAREHOUSE_ID });
    ctx = appReducer(ctx, { type: 'DELETE_WAREHOUSE', payload: 'wh-branch' });
    expect(ctx.data.warehouses?.some(w => w.id === 'wh-branch')).toBe(true);

    // Can delete empty unreferenced warehouse
    ctx = appReducer(ctx, { type: 'DELETE_WAREHOUSE', payload: 'wh-empty' });
    expect(ctx.data.warehouses?.some(w => w.id === 'wh-empty')).toBe(false);

    // Cannot delete active branch, can delete unused spare branch
    ctx = appReducer(ctx, { type: 'DELETE_BRANCH', payload: 'br-active' });
    ctx = appReducer(ctx, { type: 'DELETE_BRANCH', payload: 'br-spare' });
    expect(ctx.data.branches?.some(b => b.id === 'br-active')).toBe(true);
    expect(ctx.data.branches?.some(b => b.id === 'br-spare')).toBe(false);
  });

  it('F13 & F6 edge cases: deduplicates colliding JV numbers above max, ignores UUID/timestamp suffixes, and skips redacted backfill while handling zero-balance spent opening', () => {
    // 1. parseSequentialSuffix / generateSequentialNumber must ignore UUIDs, Date.now() timestamps, and foreign prefixes
    expect(parseSequentialSuffix('CAP', 'CAP-61ea6b8e-6584-4630-a160-f0370cc69399')).toBe(0);
    expect(parseSequentialSuffix('RV', 'RV-1734567890123')).toBe(0);
    expect(parseSequentialSuffix('JV', 'JR-OPEN-0001')).toBe(0);
    expect(generateSequentialNumber('CAP', ['CAP-61ea6b8e-6584-4630-a160-f0370cc69399', 'CAP-00004'])).toBe('CAP-00005');

    // 2. deduplicateJournalEntryNumbers keeps earliest entry per number and renumbers collisions above max JV-00080
    const mkJv = (id: string, entryNumber: string, createdAt: string) => ({
      id, entryNumber, sourceType: 'sale' as const, sourceId: id, date: '2026-12-04',
      description: id, totalDebit: 10, totalCredit: 10, createdAt,
      lines: [
        { accountId: 'acc-1', accountName: 'Main Safe', debit: 10, credit: 0 },
        { accountId: 'acc-sales-revenue', accountName: 'Sales', debit: 0, credit: 10 },
      ],
    });
    const collided = [
      mkJv('jv-dup-b', 'JV-00001', '2026-12-04T11:00:00Z'),
      mkJv('jv-owner-80', 'JV-00080', '2026-12-04T10:30:00Z'),
      mkJv('jv-orig-1', 'JV-00001', '2026-12-04T09:00:00Z'),
      mkJv('jv-dup-c', 'JV-00001', '2026-12-04T12:00:00Z'),
    ];
    const deduped = deduplicateJournalEntryNumbers(collided);
    expect(deduped.renumbered).toEqual([
      { id: 'jv-dup-b', from: 'JV-00001', to: 'JV-00081' },
      { id: 'jv-dup-c', from: 'JV-00001', to: 'JV-00082' },
    ]);
    expect(deduped.entries.find(e => e.id === 'jv-orig-1')?.entryNumber).toBe('JV-00001');
    expect(new Set(deduped.entries.map(e => e.entryNumber)).size).toBe(4);
    expect(nextJournalEntryNumber(deduped.entries)).toBe('JV-00083');

    // 3. Redacted POS state must NOT receive synthetic opening backfill
    const redacted = getDefaultState();
    redacted.treasuryAccounts[0].balance = 200000;
    redacted.items = [{ ...makeItem('i-red'), costRedacted: true }];
    redacted.journalEntries = [];
    expect(backfillTreasuryOpeningJournals(redacted, { includeEmptyLedger: true }).journalEntries).toEqual([]);

    // 4. Spent-down safe (200,000 opening fully spent -> balance 0, nonOpeningTxNet -200,000) still backfills 200,000
    const spent = getDefaultState();
    spent.treasuryAccounts[0].balance = 0;
    spent.transactions = [{
      id: 'tr-po', accountId: 'acc-1', accountName: 'Main Safe', type: 'expense', amount: 200000,
      description: 'Purchase PO-00001', referenceNumber: 'PO-00001', category: 'Purchases',
      date: '2026-12-04', createdAt: TS, createdBy: 'Owner',
    }];
    spent.journalEntries = [{
      id: 'jv-po', entryNumber: 'JV-00001', sourceType: 'purchase', sourceId: 'po-1',
      date: '2026-12-04', description: 'PO-00001', totalDebit: 200000, totalCredit: 200000, createdAt: TS,
      lines: [
        { accountId: 'acc-inventory', accountName: 'Inventory', debit: 200000, credit: 0 },
        { accountId: 'acc-1', accountName: 'Main Safe', debit: 0, credit: 200000 },
      ],
    }];
    const fixedSpent = backfillTreasuryOpeningJournals(spent);
    const bsSpent = generateBalanceSheet(fixedSpent, '2026-12-31');
    expect(bsSpent.treasuryIntegrity.hasDiscrepancy).toBe(false);
    expect(bsSpent.treasuryIntegrity.totalGlCashBalance).toBe(0);
    expect(bsSpent.totalAssets).toBe(200000);
    expect(bsSpent.totalLiabilitiesAndEquity).toBe(200000);
  });
});
