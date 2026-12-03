import { describe, expect, it } from 'vitest';
import { appReducer, cashAvailableForSale, purchaseLandedUnitCosts } from '@/context/AppContext';
import { getDefaultState } from '@/db';
import { round2 } from '@/lib/money';
import { buildCustomerStatement } from '@/services/customerStatement';
import { clearTransactionsOnly } from '@/services/databaseMaintenance';
import {
  generateBalanceSheet,
  generateIncomeStatement,
  generateTrialBalance,
  generateVatSummary,
} from '@/services/financials';
import { getTechnicianLedger } from '@/services/maintenance';
import { buildSupplierStatement } from '@/services/supplierStatement';
import { computeInvoiceTax } from '@/services/tax';
import { getInvoiceEffectiveRemaining, getTreasurySignedDelta } from '@/services/treasuryControls';
import { MAIN_WAREHOUSE_ID, approveStockCount, createStockCount, postStockCount } from '@/services/warehouse';
import type {
  AppState,
  CreditDebitNote,
  Customer,
  Employee,
  EmployeeAdvance,
  ExchangeInvoice,
  Item,
  MaintenanceReceipt,
  PayrollRecord,
  PurchaseInvoice,
  ReturnInvoice,
  SaleInvoice,
  Supplier,
  Transaction,
} from '@/types';

const TS = '2026-06-15T10:00:00.000Z';

function makeContext(overrides?: Partial<AppState>) {
  const base = getDefaultState();
  return {
    data: {
      ...base,
      treasuryAccounts: base.treasuryAccounts.map(a => a.type === 'safe' ? { ...a, balance: 2000 } : a),
      ...overrides,
    },
    ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
  } as Parameters<typeof appReducer>[0];
}

function makeItem(id: string, stockQuantity = 20, purchasePrice = 100, salePrice = 150, taxable?: boolean): Item {
  return {
    id,
    name: id,
    nameAr: id,
    barcode: '',
    barcodes: [],
    subUnits: [],
    categoryId: '',
    unit: 'piece',
    purchasePrice,
    averageCost: purchasePrice,
    salePrice,
    wholesalePrice: 0,
    stockQuantity,
    minStockLevel: 0,
    description: '',
    isActive: true,
    createdAt: TS,
    ...(taxable !== undefined ? { taxable } : {}),
  };
}

function makeCustomer(id: string, balance = 0, creditLimit = 0): Customer {
  return {
    id,
    name: id,
    nameAr: id,
    phone: '',
    email: '',
    address: '',
    creditLimit,
    balance,
    isActive: true,
    createdAt: TS,
  };
}

function makeSupplier(id: string, balance = 0): Supplier {
  return {
    id,
    name: id,
    nameAr: id,
    phone: '',
    email: '',
    address: '',
    balance,
    isActive: true,
    createdAt: TS,
  };
}

function makeEmployee(id: string): Employee {
  return {
    id,
    employeeNumber: id,
    name: id,
    nameAr: id,
    phone: '',
    email: '',
    address: '',
    jobTitle: 'Tech',
    department: 'Ops',
    hireDate: '2026-01-01',
    salary: 1000,
    commissionRate: 0,
    isActive: true,
    createdAt: TS,
  };
}

describe('Audit Regression Suite (P0/P1/P2)', () => {
  it('P0-1 & P0-3: rounds negative half-cents symmetrically and allocates invoice discounts across exempt & inclusive VAT lines', () => {
    expect(round2(-1.005)).toBe(-1.01);
    expect(Object.is(round2(-0), 0)).toBe(true);

    const exemptItem = makeItem('exempt-1', 10, 50, 100, false);
    const stdItem = makeItem('std-1', 10, 50, 100, true);

    // Pure exempt + invoice discount
    const exemptRes = computeInvoiceTax({
      lines: [{ itemId: 'exempt-1', quantity: 1, unitPrice: 100, discount: 0 }],
      items: [exemptItem],
      defaultTaxRate: 0.14,
      pricesIncludeVat: false,
      invoiceDiscount: 20,
    });
    expect(exemptRes.lines[0].taxable).toBe(false);
    expect(exemptRes.taxAmount).toBe(0);
    expect(exemptRes.totalExclTax).toBe(80);
    expect(exemptRes.totalInclTax).toBe(80);

    // Mixed exempt (100) + taxable (100) with 20 invoice discount -> 10 discount each
    const mixedRes = computeInvoiceTax({
      lines: [
        { itemId: 'exempt-1', quantity: 1, unitPrice: 100, discount: 0 },
        { itemId: 'std-1', quantity: 1, unitPrice: 100, discount: 0 },
      ],
      items: [exemptItem, stdItem],
      defaultTaxRate: 0.14,
      pricesIncludeVat: false,
      invoiceDiscount: 20,
    });
    expect(mixedRes.lines[0].taxAmount).toBe(0);
    expect(mixedRes.lines[1].taxAmount).toBe(12.6);
    expect(mixedRes.taxAmount).toBe(12.6);
    expect(mixedRes.totalInclTax).toBe(192.6);

    // Inclusive price 114 with 10% (11.40) invoice discount -> 102.60 gross = 90 net + 12.60 tax
    const inclRes = computeInvoiceTax({
      lines: [{ itemId: 'std-1', quantity: 1, unitPrice: 114, discount: 0 }],
      items: [stdItem],
      defaultTaxRate: 0.14,
      pricesIncludeVat: true,
      invoiceDiscount: 11.4,
    });
    expect(inclRes.totalExclTax).toBe(90);
    expect(inclRes.taxAmount).toBe(12.6);
    expect(inclRes.totalInclTax).toBe(102.6);
  });

  it('P0-2: tracks input & output VAT through Purchases, Sales, Returns, Exchanges, and VAT Summary', () => {
    const itm = makeItem('itm-vat', 0, 100, 200);
    let state = makeContext({ items: [itm], suppliers: [makeSupplier('sup-1')], customers: [makeCustomer('cust-1')] });

    // 1. Purchase 10 units @ 100 excl 14% VAT => subtotal 1000, VAT 140, total 1140
    const po: PurchaseInvoice = {
      id: 'po-vat',
      invoiceNumber: 'PO-VAT-1',
      supplierId: 'sup-1',
      supplierName: 'sup-1',
      items: [{ itemId: 'itm-vat', itemName: 'itm-vat', quantity: 10, unitPrice: 100, discount: 0, total: 1000 }],
      subtotal: 1000,
      discount: 0,
      shippingCost: 0,
      taxRate: 0.14,
      pricesIncludeVat: false,
      total: 1140,
      paid: 1140,
      remaining: 0,
      paymentStatus: 'paid',
      notes: '',
      extraCharges: [],
      createdAt: TS,
      createdBy: 'admin',
    };
    expect(purchaseLandedUnitCosts(po).get('itm-vat')).toBe(100);
    state = appReducer(state, { type: 'ADD_PURCHASE', payload: po });
    expect(state.data.items[0].averageCost).toBe(100); // net of recoverable input VAT
    const poJournal = (state.data.journalEntries || []).find(j => j.sourceId === 'po-vat');
    expect(poJournal?.lines.some(l => l.accountId === 'acc-vat-input' && l.debit === 140)).toBe(true);

    // 2. Sale 4 units @ 200 excl 14% VAT => subtotal 800, VAT 112, total 912
    const inv: SaleInvoice = {
      id: 'sale-vat',
      invoiceNumber: 'INV-VAT-1',
      customerId: 'cust-1',
      customerName: 'cust-1',
      items: [{ itemId: 'itm-vat', itemName: 'itm-vat', quantity: 4, unitPrice: 200, discount: 0, total: 800 }],
      subtotal: 800,
      discount: 0,
      taxRate: 0.14,
      pricesIncludeVat: false,
      total: 912,
      paid: 912,
      remaining: 0,
      paymentMethod: 'cash',
      paymentStatus: 'paid',
      notes: '',
      extraCharges: [],
      createdAt: TS,
      createdBy: 'admin',
    };
    state = appReducer(state, { type: 'ADD_SALE', payload: inv });
    expect(state.data.salesInvoices[0]).toMatchObject({ subtotal: 800, taxAmount: 112, total: 912 });
    const saleJournal = (state.data.journalEntries || []).find(j => j.sourceId === 'sale-vat');
    expect(saleJournal?.lines.some(l => l.accountId === 'acc-vat-output' && l.credit === 112)).toBe(true);

    // 3. Return 1 unit => proportional VAT 28, gross refund 228
    const ret: ReturnInvoice = {
      id: 'ret-vat',
      returnNumber: 'RET-VAT-1',
      originalInvoiceId: 'sale-vat',
      originalInvoiceNumber: 'INV-VAT-1',
      customerId: 'cust-1',
      customerName: 'cust-1',
      items: [{ itemId: 'itm-vat', itemName: 'itm-vat', quantity: 1, unitPrice: 200, discount: 0, total: 200 }],
      total: 228,
      refund: 228,
      notes: '',
      createdAt: TS,
      createdBy: 'admin',
    };
    state = appReducer(state, { type: 'ADD_RETURN', payload: ret });
    expect(state.data.returns[0]).toMatchObject({ taxAmount: 28, total: 228, refund: 228 });

    // 4. Exchange 1 returned unit (200 excl) for 1 new unit @ 300 excl -> diff +14 VAT, +114 gross
    const newItem = makeItem('itm-vat-new', 10, 150, 300);
    state = { ...state, data: { ...state.data, items: [...state.data.items, newItem] } };
    const ex: ExchangeInvoice = {
      id: 'ex-vat',
      exchangeNumber: 'EX-VAT-1',
      originalInvoiceId: 'sale-vat',
      originalInvoiceNumber: 'INV-VAT-1',
      customerId: 'cust-1',
      customerName: 'cust-1',
      returnedItems: [{ itemId: 'itm-vat', itemName: 'itm-vat', quantity: 1, unitPrice: 200, discount: 0, total: 200 }],
      newItems: [{ itemId: 'itm-vat-new', itemName: 'itm-vat-new', quantity: 1, unitPrice: 300, discount: 0, total: 300 }],
      returnedTotal: 228,
      newTotal: 342,
      priceDifference: 114,
      paid: 114,
      paymentMethod: 'card',
      notes: '',
      createdAt: TS,
      createdBy: 'admin',
    };
    state = appReducer(state, { type: 'ADD_EXCHANGE', payload: ex });
    expect(state.data.exchanges[0]).toMatchObject({ returnedTaxAmount: 28, newTaxAmount: 42, paymentMethod: 'card' });

    const vatSummary = generateVatSummary(state.data);
    expect(vatSummary.netOutputVat).toBe(98); // 112 sale - 28 return - 28 exReturn + 42 exNew
    expect(vatSummary.netInputVat).toBe(140);
    expect(vatSummary.netVatPayable).toBe(-42);
  });

  it('P0-4 & P1-3: unifies treasury outflow signs and blocks overdrafts across disbursements', () => {
    expect(getTreasurySignedDelta('tax', 50)).toBe(-50);
    expect(getTreasurySignedDelta('drawing', 75)).toBe(-75);
    expect(getTreasurySignedDelta('loan', 100)).toBe(100);
    expect(getTreasurySignedDelta('opening_balance', 250)).toBe(250);

    let state = makeContext({ items: [makeItem('itm', 5, 10, 20)], suppliers: [makeSupplier('sup')], customers: [makeCustomer('c1')] });
    const safeId = state.data.treasuryAccounts[0].id;
    // Seed safe to 100
    state = {
      ...state,
      data: { ...state.data, treasuryAccounts: state.data.treasuryAccounts.map(a => a.id === safeId ? { ...a, balance: 100 } : a) },
    };

    // Tax outflow transaction reduces safe by 40 -> 60
    const taxTx: Transaction = {
      id: 'tx-tax',
      accountId: safeId,
      accountName: 'Main Safe',
      type: 'tax',
      amount: 40,
      description: 'VAT Remittance',
      referenceNumber: 'TAX-1',
      category: 'Tax',
      date: '2026-06-15',
      createdAt: TS,
      createdBy: 'admin',
    };
    state = appReducer(state, { type: 'ADD_TRANSACTION', payload: taxTx });
    expect(state.data.treasuryAccounts[0].balance).toBe(60);

    // Drawing > safe (80 > 60) must be rejected
    const overdraftTx: Transaction = { ...taxTx, id: 'tx-draw-fail', type: 'drawing', amount: 80 };
    expect(appReducer(state, { type: 'ADD_TRANSACTION', payload: overdraftTx })).toBe(state);

    // Purchase cash payment > safe (80 > 60) rejected
    const overPo: PurchaseInvoice = {
      id: 'po-over',
      invoiceNumber: 'PO-OVER',
      supplierId: 'sup',
      supplierName: 'sup',
      items: [{ itemId: 'itm', itemName: 'itm', quantity: 10, unitPrice: 10, discount: 0, total: 100 }],
      subtotal: 100,
      discount: 0,
      shippingCost: 0,
      total: 100,
      paid: 80,
      remaining: 20,
      paymentStatus: 'partial',
      notes: '',
      extraCharges: [],
      createdAt: TS,
      createdBy: 'admin',
    };
    expect(appReducer(state, { type: 'ADD_PURCHASE', payload: overPo })).toBe(state);

    // Cash refund on credit note > safe (80 > 60) rejected
    const overNote: CreditDebitNote = {
      id: 'cdn-over',
      number: 'CDN-OVER',
      direction: 'credit',
      partyType: 'customer',
      partyId: 'c1',
      partyName: 'c1',
      reason: 'Cash Refund',
      amount: 80,
      settlementMode: 'cash',
      treasuryAccountId: safeId,
      createdAt: TS,
      createdBy: 'admin',
    };
    expect(appReducer(state, { type: 'ADD_CREDIT_DEBIT_NOTE', payload: overNote })).toBe(state);
  });

  it('P0-5: handles customer & supplier credit/debit notes across account vs cash modes and supplier statement', () => {
    let state = makeContext({ items: [makeItem('sup-itm', 0, 100, 150)], customers: [makeCustomer('c1')], suppliers: [makeSupplier('sup-1')] });
    const safeId = state.data.treasuryAccounts[0].id;

    // Supplier Purchase 500 unpaid -> supplier balance +500
    state = appReducer(state, {
      type: 'ADD_PURCHASE',
      payload: {
        id: 'po-1',
        invoiceNumber: 'PO-1',
        supplierId: 'sup-1',
        supplierName: 'sup-1',
        items: [{ itemId: 'sup-itm', itemName: 'sup-itm', quantity: 5, unitPrice: 100, discount: 0, total: 500 }],
        subtotal: 500,
        discount: 0,
        shippingCost: 0,
        total: 500,
        paid: 0,
        remaining: 500,
        paymentStatus: 'unpaid',
        notes: '',
        extraCharges: [],
        createdAt: '2026-06-10T10:00:00.000Z',
        createdBy: 'admin',
      },
    });
    expect(state.data.suppliers[0].balance).toBe(500);

    // Supplier Credit Note (discount from vendor, settlementMode = 'account') 100 -> reduces balance to 400
    state = appReducer(state, {
      type: 'ADD_CREDIT_DEBIT_NOTE',
      payload: {
        id: 'sup-cn',
        number: 'CN-S1',
        direction: 'credit',
        partyType: 'supplier',
        partyId: 'sup-1',
        partyName: 'sup-1',
        reason: 'Rebate',
        amount: 100,
        settlementMode: 'account',
        createdAt: '2026-06-12T10:00:00.000Z',
        createdBy: 'admin',
      },
    });
    expect(state.data.suppliers[0].balance).toBe(400);

    const supStmt = buildSupplierStatement(state.data, 'sup-1');
    expect(supStmt.totalCredit).toBe(500);
    expect(supStmt.totalDebit).toBe(100);
    expect(supStmt.closingBalance).toBe(400);

    // Cash Customer Credit Note does not touch AR customer balance or customerStatement, only cash (-50) & sales return/discount GL
    const cashCustNote: CreditDebitNote = {
      id: 'cust-cn-cash',
      number: 'CN-C1',
      direction: 'credit',
      partyType: 'customer',
      partyId: 'c1',
      partyName: 'c1',
      reason: 'Cash Refund',
      amount: 50,
      settlementMode: 'cash',
      treasuryAccountId: safeId,
      createdAt: TS,
      createdBy: 'admin',
    };
    state = appReducer(state, { type: 'ADD_CREDIT_DEBIT_NOTE', payload: cashCustNote });
    expect(state.data.customers[0].balance).toBe(0);
    expect(state.data.treasuryAccounts[0].balance).toBe(1950);
    expect(buildCustomerStatement(state.data, 'c1')).toHaveLength(0);
  });

  it('P0-6 & P0-7: isolates previousBalance from invoice remaining, blocks walk-in credit, and enforces credit limits', () => {
    let state = makeContext({
      items: [makeItem('itm', 20, 50, 100)],
      customers: [makeCustomer('c-limited', 400, 500)],
    });

    // Walk-in credit sale (paid < total) must be rejected
    const walkInCredit: SaleInvoice = {
      id: 'walkin-credit',
      invoiceNumber: 'W-1',
      customerId: null,
      customerName: 'Walk-in',
      items: [{ itemId: 'itm', itemName: 'itm', quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
      subtotal: 100,
      discount: 0,
      total: 100,
      paid: 20,
      remaining: 80,
      paymentMethod: 'credit',
      paymentStatus: 'partial',
      notes: '',
      extraCharges: [],
      createdAt: TS,
      createdBy: 'cashier',
    };
    expect(appReducer(state, { type: 'ADD_SALE', payload: walkInCredit })).toBe(state);

    // Credit limit: balance 400 + new remaining 150 = 550 > limit 500 -> rejected
    const overLimitSale: SaleInvoice = {
      ...walkInCredit,
      id: 'over-limit',
      invoiceNumber: 'INV-OL',
      customerId: 'c-limited',
      customerName: 'c-limited',
      items: [{ itemId: 'itm', itemName: 'itm', quantity: 2, unitPrice: 100, discount: 0, total: 200 }],
      subtotal: 200,
      total: 200,
      paid: 50,
      remaining: 150,
    };
    expect(appReducer(state, { type: 'ADD_SALE', payload: overLimitSale })).toBe(state);

    // Within limit (400 + 80 = 480 <= 500) with previousBalance snapshot 400 -> accepted, remaining = 80 (not 480)
    const okSale: SaleInvoice = {
      ...walkInCredit,
      id: 'ok-limit',
      invoiceNumber: 'INV-OK',
      customerId: 'c-limited',
      customerName: 'c-limited',
      previousBalance: 400,
      paid: 20,
      remaining: 80,
    };
    state = appReducer(state, { type: 'ADD_SALE', payload: okSale });
    const saved = state.data.salesInvoices[0];
    expect(saved).toMatchObject({ total: 100, paid: 20, remaining: 80, previousBalance: 400 });
    expect(getInvoiceEffectiveRemaining(state.data, saved)).toBe(80);
  });

  it('P1-6 & P0-8: settles maintenance delivery & commission without double-counting in Income Statement and reflects inventory damage', () => {
    let state = makeContext({ items: [makeItem('dmg-item', 10, 50, 80)] });
    const receipt: MaintenanceReceipt = {
      id: 'mnt-1',
      receiptNumber: 'MNT-1',
      customerName: 'Maha',
      customerPhone: '010',
      deviceName: 'Laptop',
      reportedFault: 'Screen',
      expectedCost: 500,
      depositPaid: 100,
      technicianName: 'Tech Ali',
      technicianCommission: 80,
      status: 'received',
      receivedDate: '2026-06-15',
      expectedDeliveryDate: '2026-06-16',
      createdAt: TS,
      createdBy: 'admin',
    };
    state = appReducer(state, { type: 'ADD_MAINTENANCE_RECEIPT', payload: receipt });
    expect(state.data.treasuryAccounts[0].balance).toBe(2100); // +100 deposit
    expect(getTechnicianLedger(state.data)[0].totalCommissions).toBe(0); // not delivered yet

    // Deliver with finalCost 600, collect 500 balance, pay commission 80 in cash
    state = appReducer(state, {
      type: 'UPDATE_MAINTENANCE_STATUS',
      payload: {
        id: 'mnt-1',
        status: 'delivered',
        finalCost: 600,
        collectBalance: true,
        payCommission: true,
        paymentMethod: 'cash',
      },
    });
    expect(state.data.treasuryAccounts[0].balance).toBe(2520); // 2100 + 500 - 80
    expect(getTechnicianLedger(state.data)[0].totalCommissions).toBe(80);

    // Damage 2 units @ 50 = 100 expense in journal
    state = appReducer(state, { type: 'STOCK_DAMAGE', payload: { itemId: 'dmg-item', quantity: 2, note: 'Broken' } });

    const pnl = generateIncomeStatement(state.data);
    // Revenue: 600 maintenance revenue (not 600 + 600 from raw txns)
    expect(pnl.otherOperatingIncome).toBe(600);
    // Expenses: 80 commission + 100 damage
    expect(pnl.totalOperatingExpenses).toBe(180);
    expect(pnl.netProfit).toBe(420);
    expect((state.data.journalEntries || []).some(j => j.lines.some(l => l.accountId === 'acc-maintenance-revenue' && l.credit === 600))).toBe(true);
    expect((state.data.journalEntries || []).some(j => j.lines.some(l => l.accountId === 'acc-maintenance-commission-expense' && l.debit === 80))).toBe(true);
    expect((state.data.journalEntries || []).some(j => j.lines.some(l => l.accountId === 'acc-inventory-damage-expense' && l.debit === 100))).toBe(true);

    // Trial Balance & Balance Sheet check
    const bs = generateBalanceSheet(state.data);
    expect(Math.abs(bs.totalAssets - bs.totalLiabilitiesAndEquity)).toBeLessThanOrEqual(0.02);
  });

  it('P1-5, P1-2, P1-1 & P2-3: posts gross payroll + insurance + FIFO advance deduction, stock count variance, rollover opening balances & date-filtered TB', () => {
    let state = makeContext({
      employees: [makeEmployee('emp-1')],
      items: [makeItem('cnt-item', 10, 20, 40)],
      customers: [makeCustomer('c-open')],
      suppliers: [makeSupplier('s-open')],
    });

    // Advance 300 -> safe 1700
    const adv: EmployeeAdvance = {
      id: 'adv-1',
      employeeId: 'emp-1',
      employeeName: 'emp-1',
      date: '2026-06-05',
      amount: 300,
      reason: 'Need',
      repaidAmount: 0,
      status: 'pending',
      notes: '',
      createdAt: TS,
    };
    state = appReducer(state, { type: 'ADD_EMPLOYEE_ADVANCE', payload: adv });
    expect(state.data.treasuryAccounts[0].balance).toBe(1700);

    // Payroll: base 1000 - socialInsurance 100 - advanceDeduction 300 => netSalary 600 paid
    const payroll: PayrollRecord = {
      id: 'pay-1',
      employeeId: 'emp-1',
      employeeName: 'emp-1',
      month: 'June',
      year: 2026,
      baseSalary: 1000,
      commission: 0,
      bonus: 0,
      deductions: 0,
      socialInsurance: 100,
      advanceDeduction: 300,
      netSalary: 600,
      status: 'draft',
      createdAt: TS,
    };
    state = appReducer(state, { type: 'ADD_PAYROLL', payload: payroll });
    state = appReducer(state, { type: 'UPDATE_PAYROLL', payload: { ...payroll, status: 'paid' } });
    expect(state.data.treasuryAccounts[0].balance).toBe(1100);
    expect(state.data.employeeAdvances[0]).toMatchObject({ repaidAmount: 300, status: 'repaid' });

    const payJournal = (state.data.journalEntries || []).find(j => j.sourceId === 'pay-1');
    expect(payJournal?.lines.some(l => l.accountId === 'acc-social-insurance-payable' && l.credit === 100)).toBe(true);

    // Warehouse stock count: counted 8 vs book 10 => -40 variance journal
    const scCreated = createStockCount(state.data, { warehouseId: MAIN_WAREHOUSE_ID, lines: [{ itemId: 'cnt-item', expectedQuantity: 10, countedQuantity: 8 }], date: '2026-06-15', createdBy: 'auditor' });
    const scApproved = approveStockCount(scCreated.updatedState, scCreated.countRecord.id, 'manager');
    const scPosted = postStockCount(scApproved.updatedState, scCreated.countRecord.id, 'manager');
    state = { ...state, data: scPosted.updatedState };
    expect(state.data.items[0].stockQuantity).toBe(8);
    expect((state.data.journalEntries || []).some(j => j.sourceId === `stock-count:${scCreated.countRecord.id}` && j.totalDebit === 40)).toBe(true);

    // Cash available helper on a posted partial credit sale
    const partSaleState = appReducer(state, {
      type: 'ADD_SALE',
      payload: {
        id: 'tmp-part',
        invoiceNumber: 'INV-PART',
        customerId: 'c-open',
        customerName: 'c-open',
        items: [{ itemId: 'cnt-item', itemName: 'cnt-item', quantity: 2, unitPrice: 50, discount: 0, total: 100 }],
        subtotal: 100,
        discount: 0,
        total: 100,
        paid: 25,
        remaining: 75,
        paymentMethod: 'credit',
        paymentStatus: 'partial',
        notes: '',
        extraCharges: [],
        createdAt: TS,
        createdBy: 'admin',
      },
    });
    const cashAvail = cashAvailableForSale(partSaleState.data, partSaleState.data.salesInvoices[0]);
    expect(cashAvail).toBe(25);

    // Date-filtered Trial Balance matches June entries and produces balanced totals
    const tbRows = generateTrialBalance(state.data, '2026-06-01', '2026-06-30');
    const tbDebit = round2(tbRows.reduce((s, r) => s + r.debit, 0));
    const tbCredit = round2(tbRows.reduce((s, r) => s + r.credit, 0));
    expect(tbDebit).toBe(tbCredit);
    expect(tbRows.length).toBeGreaterThan(0);

    // Clear transactions with preserveBalances: true emits opening entries
    const cleared = clearTransactionsOnly(state.data, { isOwner: true, actorName: 'Owner' }, { preserveBalances: true });
    expect(cleared.salesInvoices).toHaveLength(0);
    expect(cleared.treasuryAccounts[0].balance).toBe(1100);
    expect(cleared.transactions.some(t => t.type === 'opening_balance' && t.amount === 1100)).toBe(true);
    expect((cleared.journalEntries || []).some(j => j.sourceType === 'opening')).toBe(true);
  });
});
