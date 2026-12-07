import { describe, expect, it } from 'vitest';
import { appReducer } from '@/context/AppContext';
import { getDefaultState } from '@/db';
import { round2, round6, sum2 } from '@/lib/money';
import { roundMoney } from '@/components/pos/posSession';
import { computeInvoiceTax } from '@/services/tax';
import {
  generateBalanceSheet,
  generateIncomeStatement,
  generateTrialBalance,
  generateVatSummary,
} from '@/services/financials';
import { buildSupplierStatement } from '@/services/supplierStatement';
import { buildCustomerStatement } from '@/services/customerStatement';
import { postEquityVoucher, postPartyVoucher } from '@/services/treasuryControls';
import type {
  AppState,
  CreditDebitNote,
  Customer,
  Employee,
  ExchangeInvoice,
  Item,
  PayrollRecord,
  PurchaseInvoice,
  ReturnInvoice,
  SaleInvoice,
  Supplier,
} from '@/types';

const TS = '2026-12-06T12:00:00.000Z';
const DAY = '2026-12-06';

function makeContext(overrides?: Partial<AppState>) {
  const base = getDefaultState();
  return {
    data: {
      ...base,
      journalEntries: [],
      transactions: [],
      salesInvoices: [],
      purchaseInvoices: [],
      returns: [],
      exchanges: [],
      creditDebitNotes: [],
      customerAdjustments: [],
      customerTransactions: [],
      paymentAllocations: [],
      payrollRecords: [],
      employeeAdvances: [],
      treasuryAccounts: base.treasuryAccounts.map(a => ({ ...a, balance: 0 })),
      ...overrides,
    },
    ui: { currentModule: 'dashboard' as const, sidebarOpen: false, isLoading: false, toast: null },
  } as Parameters<typeof appReducer>[0];
}

function makeItem(id: string, stockQuantity: number, purchasePrice: number, salePrice: number, extra?: Partial<Item>): Item {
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
    wholesalePrice: salePrice,
    stockQuantity,
    minStockLevel: 1,
    description: '',
    isActive: true,
    taxable: true,
    createdAt: TS,
    ...extra,
  };
}

function makeCustomer(id: string): Customer {
  return {
    id,
    name: id,
    nameAr: id,
    phone: '01012345678',
    email: `${id}@example.com`,
    address: '',
    creditLimit: 100000,
    balance: 0,
    isActive: true,
    createdAt: TS,
  };
}

function makeSupplier(id: string): Supplier {
  return {
    id,
    name: id,
    nameAr: id,
    phone: '01112345678',
    email: `${id}@example.com`,
    address: '',
    balance: 0,
    isActive: true,
    createdAt: TS,
  };
}

describe('Currency & Piaster Precision Audit Suite', () => {
  it('rounds tricky IEEE-754 half-cent and scientific-notation numbers accurately', () => {
    expect(round2(0.005)).toBe(0.01);
    expect(round2(1.005)).toBe(1.01);
    expect(round2(2.675)).toBe(2.68);
    expect(round2(35.855)).toBe(35.86);
    expect(round2(1234.565)).toBe(1234.57);
    expect(round2(10000.005)).toBe(10000.01);
    expect(round2(1000000.005)).toBe(1000000.01);
    expect(round2(-1.005)).toBe(-1.01);
    expect(round2(-35.855)).toBe(-35.86);
    expect(round2(-1234.565)).toBe(-1234.57);
    expect(Object.is(round2(-0.001), 0)).toBe(true);
    expect(round2(1e-7)).toBe(0);
    expect(Number.isNaN(round2(1e-7))).toBe(false);
    expect(round2(0.1 + 0.2)).toBe(0.3);
    expect(sum2([0.1, 0.2, 35.855, 1234.565])).toBe(1270.72);
    expect(roundMoney(1234.565)).toBe(1234.57);
    expect(round6(100 / 12)).toBe(8.333333);
    expect(round2(round6(100 / 12) * 12)).toBe(100);
  });

  it('reconciles VAT-inclusive multi-line buckets with zero piaster drift', () => {
    const items = Array.from({ length: 10 }, (_, idx) => makeItem(`incl-${idx}`, 50, 0.5, 1.0));
    const res10 = computeInvoiceTax({
      lines: items.map(it => ({ itemId: it.id, quantity: 1, unitPrice: 1.0, discount: 0 })),
      items,
      defaultTaxRate: 0.14,
      pricesIncludeVat: true,
      invoiceDiscount: 0,
    });
    expect(res10.totalInclTax).toBe(10);
    expect(res10.taxableAmount).toBe(8.77);
    expect(res10.taxAmount).toBe(1.23);
    expect(res10.subtotal).toBe(8.77);
    expect(round2(res10.lines.reduce((s, l) => s + l.taxableAmount, 0))).toBe(8.77);
    expect(round2(res10.lines.reduce((s, l) => s + l.taxAmount, 0))).toBe(1.23);
    expect(round2(res10.lines.reduce((s, l) => s + l.totalInclTax, 0))).toBe(10);

    // 50 mixed exclusive, inclusive, and exempt fractional-piaster lines + invoice discount
    const mixedItems: Item[] = Array.from({ length: 50 }, (_, idx) => {
      const mode = idx % 3;
      return makeItem(`mix-${idx}`, 100, 1, 1.05 + idx * 0.13, {
        taxable: mode !== 2,
        pricesIncludeVat: mode === 1,
      });
    });
    const res50 = computeInvoiceTax({
      lines: mixedItems.map((it, idx) => ({
        itemId: it.id,
        quantity: 1 + (idx % 4),
        unitPrice: it.salePrice,
        discount: idx % 5 === 0 ? 0.05 : 0,
      })),
      items: mixedItems,
      defaultTaxRate: 0.14,
      pricesIncludeVat: false,
      invoiceDiscount: 7.35,
    });
    expect(round2(res50.taxableAmount + res50.taxAmount)).toBe(res50.totalInclTax);
    expect(round2(res50.lines.reduce((s, l) => s + l.taxAmount, 0))).toBe(res50.taxAmount);
    expect(round2(res50.lines.reduce((s, l) => s + l.taxableAmount, 0))).toBe(res50.taxableAmount);
  });

  it('preserves exact sub-unit purchase totals without fractional unit truncation', () => {
    const item = makeItem('carton-item', 0, 0, 15);
    const sup = makeSupplier('sup-carton');
    let ctx = makeContext({ items: [item], suppliers: [sup] });

    const safeId = ctx.data.treasuryAccounts.find(a => a.type === 'safe')!.id;
    const cap = postEquityVoucher(ctx.data, {
      kind: 'owner_capital',
      accountId: safeId,
      amount: 20000,
      referenceNumber: 'CAP-CARTON',
      description: 'Capital',
      createdBy: 'Owner',
      date: DAY,
    });
    ctx = { ...ctx, data: cap.updatedState };

    const factor = 12;
    const po1Qty = round2(1 * factor);
    const po1Gross = round2(1 * 100);
    const po1Price = round6(po1Gross / po1Qty);
    const po1: PurchaseInvoice = {
      id: 'po-carton-1',
      invoiceNumber: 'PO-001',
      supplierId: sup.id,
      supplierName: sup.name,
      items: [{ itemId: item.id, itemName: item.name, quantity: po1Qty, unitPrice: po1Price, discount: 0, total: po1Gross }],
      subtotal: 100,
      discount: 0,
      extraCharges: [],
      shippingCost: 0,
      taxRate: 0.14,
      pricesIncludeVat: false,
      total: 114,
      paid: 0,
      remaining: 114,
      paymentStatus: 'unpaid',
      lifecycleStatus: 'posted',
      notes: '',
      createdAt: TS,
      postedAt: TS,
      createdBy: 'Owner',
    };
    ctx = appReducer(ctx, { type: 'ADD_PURCHASE', payload: po1 });
    expect(ctx.data.purchaseInvoices[0].subtotal).toBe(100);
    expect(ctx.data.purchaseInvoices[0].taxAmount).toBe(14);
    expect(ctx.data.purchaseInvoices[0].total).toBe(114);
    expect(ctx.data.suppliers[0].balance).toBe(114);

    // 100 cartons at 100.00 EGP/carton = 10,000.00 net + 1,400.00 VAT = 11,400.00
    const po2Qty = round2(100 * factor);
    const po2Gross = round2(100 * 100);
    const po2Price = round6(po2Gross / po2Qty);
    const po2: PurchaseInvoice = {
      ...po1,
      id: 'po-carton-2',
      invoiceNumber: 'PO-002',
      items: [{ itemId: item.id, itemName: item.name, quantity: po2Qty, unitPrice: po2Price, discount: 0, total: po2Gross }],
      subtotal: 10000,
      total: 11400,
      remaining: 11400,
    };
    ctx = appReducer(ctx, { type: 'ADD_PURCHASE', payload: po2 });
    expect(ctx.data.purchaseInvoices[1].subtotal).toBe(10000);
    expect(ctx.data.purchaseInvoices[1].taxAmount).toBe(1400);
    expect(ctx.data.purchaseInvoices[1].total).toBe(11400);
    expect(ctx.data.suppliers[0].balance).toBe(11514);
  });

  it('reverses exact totals and VAT across 3 sequential partial returns and isolates walk-in refunds', () => {
    const item = makeItem('ret-item', 10, 2, 3.3333);
    const cust = makeCustomer('cust-seq');
    let ctx = makeContext({ items: [item], customers: [cust] });

    const saleTax = computeInvoiceTax({
      lines: [{ itemId: item.id, quantity: 3, unitPrice: 3.333333, discount: 0 }],
      items: [item],
      defaultTaxRate: 0.14,
      pricesIncludeVat: false,
      invoiceDiscount: 0,
    });
    // Force exact 10.00 subtotal credit sale (10.00 + 1.40 VAT = 11.40) via unitPrice 10.00 qty 3 / discount 20.00
    const origSale: SaleInvoice = {
      id: 'sale-seq',
      invoiceNumber: 'INV-SEQ',
      customerId: cust.id,
      customerName: cust.name,
      items: [{ itemId: item.id, itemName: item.name, quantity: 3, unitPrice: 10, discount: 20, total: 10 }],
      subtotal: 30,
      discount: 20,
      taxRate: 0.14,
      taxableAmount: 10,
      taxAmount: 1.4,
      pricesIncludeVat: false,
      total: 11.4,
      paid: 0,
      remaining: 11.4,
      paymentMethod: 'credit',
      paymentStatus: 'unpaid',
      lifecycleStatus: 'posted',
      extraCharges: [],
      notes: '',
      createdAt: TS,
      postedAt: TS,
      createdBy: 'Cashier',
    };
    ctx = appReducer(ctx, { type: 'ADD_SALE', payload: origSale });
    expect(saleTax.taxableAmount).toBe(10);
    expect(ctx.data.customers[0].balance).toBe(11.4);

    for (let i = 1; i <= 3; i++) {
      const ret: ReturnInvoice = {
        id: `ret-seq-${i}`,
        returnNumber: `RET-SEQ-${i}`,
        originalInvoiceId: origSale.id,
        originalInvoiceNumber: origSale.invoiceNumber,
        customerId: cust.id,
        customerName: cust.name,
        items: [{ itemId: item.id, itemName: item.name, quantity: 1, unitPrice: 10, discount: 0, total: 0 }],
        total: 0,
        refund: 0,
        notes: '',
        createdAt: `2026-12-06T12:0${i}:00.000Z`,
        createdBy: 'Cashier',
      };
      ctx = appReducer(ctx, { type: 'ADD_RETURN', payload: ret });
    }

    const totalMerchReturned = round2(ctx.data.returns.reduce((s, r) => s + r.items.reduce((ls, l) => ls + l.total, 0), 0));
    const totalVatReturned = round2(ctx.data.returns.reduce((s, r) => s + (r.taxAmount || 0), 0));
    const totalReturned = round2(ctx.data.returns.reduce((s, r) => s + r.total, 0));
    expect(totalMerchReturned).toBe(10);
    expect(totalVatReturned).toBe(1.4);
    expect(totalReturned).toBe(11.4);
    expect(ctx.data.customers[0].balance).toBe(0);

    const vatSummary = generateVatSummary(ctx.data, DAY, DAY);
    expect(vatSummary.netVatPayable).toBe(0);
    const bs = generateBalanceSheet(ctx.data, DAY);
    expect(bs.totalAssets).toBe(bs.totalLiabilitiesAndEquity);

    // Walk-in partial refund must NOT post negative AR credit on acc-receivable
    const safeId = ctx.data.treasuryAccounts.find(a => a.type === 'safe')!.id;
    const walkInSale: SaleInvoice = {
      id: 'sale-walkin',
      invoiceNumber: 'INV-WI',
      customerId: null,
      customerName: 'Walk-in',
      items: [{ itemId: item.id, itemName: item.name, quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
      subtotal: 100,
      discount: 0,
      taxRate: 0,
      taxAmount: 0,
      total: 100,
      paid: 100,
      remaining: 0,
      paymentMethod: 'cash',
      paymentStatus: 'paid',
      lifecycleStatus: 'posted',
      extraCharges: [],
      tenders: [{ id: 'tnd-wi', accountId: safeId, accountName: 'Safe', method: 'cash', amount: 100, createdAt: TS, createdBy: 'Cashier' }],
      notes: '',
      createdAt: TS,
      postedAt: TS,
      createdBy: 'Cashier',
    };
    ctx = appReducer(ctx, { type: 'ADD_SALE', payload: walkInSale });
    ctx = appReducer(ctx, {
      type: 'ADD_RETURN',
      payload: {
        id: 'ret-walkin-part',
        returnNumber: 'RET-WI-PART',
        originalInvoiceId: walkInSale.id,
        originalInvoiceNumber: walkInSale.invoiceNumber,
        customerId: null,
        customerName: 'Walk-in',
        items: [{ itemId: item.id, itemName: item.name, quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
        total: 100,
        refund: 60,
        notes: '',
        createdAt: TS,
        createdBy: 'Cashier',
      },
    });
    const tb = generateTrialBalance(ctx.data, DAY, DAY);
    const arRow = tb.find(r => r.accountName === 'Accounts Receivable');
    expect(arRow?.netBalance ?? 0).toBe(0);
    const wiCreditLiability = tb.find(r => r.accountName === 'Unrefunded Return Credits Payable');
    expect(wiCreditLiability?.credit).toBe(40);
  });

  it('reconciles supplier statements with treasury vouchers, direct payments, credit notes, and reversed POs', () => {
    const item = makeItem('sup-item', 0, 50, 80);
    const sup = makeSupplier('sup-1');
    let ctx = makeContext({ items: [item], suppliers: [sup] });

    const safeId = ctx.data.treasuryAccounts.find(a => a.type === 'safe')!.id;
    ctx = {
      ...ctx,
      data: postEquityVoucher(ctx.data, {
        kind: 'owner_capital',
        accountId: safeId,
        amount: 5000,
        referenceNumber: 'CAP-SUP',
        description: 'Capital',
        createdBy: 'Owner',
        date: DAY,
      }).updatedState,
    };

    const po1: PurchaseInvoice = {
      id: 'po-sup-1',
      invoiceNumber: 'PO-SUP-1',
      supplierId: sup.id,
      supplierName: sup.name,
      items: [{ itemId: item.id, itemName: item.name, quantity: 10, unitPrice: 50, discount: 0, total: 500 }],
      subtotal: 500,
      discount: 0,
      extraCharges: [],
      shippingCost: 0,
      total: 500,
      paid: 120.25,
      remaining: 379.75,
      paymentStatus: 'partial',
      lifecycleStatus: 'posted',
      notes: '',
      createdAt: '2026-12-06T09:00:00.000Z',
      postedAt: '2026-12-06T09:00:00.000Z',
      createdBy: 'Owner',
    };
    ctx = appReducer(ctx, { type: 'ADD_PURCHASE', payload: po1 });

    // Reversed PO should net to 0 on supplier balance & statement
    const poRev: PurchaseInvoice = {
      ...po1,
      id: 'po-sup-rev',
      invoiceNumber: 'PO-SUP-REV',
      paid: 0,
      remaining: 500,
      paymentStatus: 'unpaid',
      createdAt: '2026-12-06T09:30:00.000Z',
      postedAt: '2026-12-06T09:30:00.000Z',
    };
    ctx = appReducer(ctx, { type: 'ADD_PURCHASE', payload: poRev });
    ctx = appReducer(ctx, {
      type: 'UPDATE_PURCHASE',
      payload: { ...ctx.data.purchaseInvoices[1], lifecycleStatus: 'reversed', reversalReason: 'Mistake' },
    });

    // Treasury supplier payment voucher (allocated against PO-SUP-1)
    const voucherRes = postPartyVoucher(ctx.data, {
      kind: 'payment',
      accountId: safeId,
      amount: 179.75,
      referenceNumber: 'PV-SUP-1',
      description: 'Supplier partial settlement',
      createdBy: 'Owner',
      date: DAY,
      supplierId: sup.id,
    });
    ctx = { ...ctx, data: voucherRes.updatedState };

    // Supplier credit note (account mode) for 50.00
    const note: CreditDebitNote = {
      id: 'cdn-sup-1',
      number: 'CN-SUP-1',
      partyType: 'supplier',
      partyId: sup.id,
      partyName: sup.name,
      direction: 'credit',
      settlementMode: 'account',
      amount: 50,
      taxAmount: 0,
      totalInclTax: 50,
      reason: 'Damaged rebate',
      createdAt: '2026-12-06T14:00:00.000Z',
      createdBy: 'Owner',
    };
    ctx = appReducer(ctx, { type: 'ADD_CREDIT_DEBIT_NOTE', payload: note });

    const stmt = buildSupplierStatement(ctx.data, sup.id);
    expect(ctx.data.suppliers[0].balance).toBe(150);
    expect(stmt.closingBalance).toBe(150);
    expect(stmt.entries.some(e => e.reference === 'PV-SUP-1' && e.debit === 179.75)).toBe(true);
    expect(stmt.entries.some(e => e.reference === 'REV-PO-SUP-REV' && e.debit === 500)).toBe(true);
  });

  it('includes credit/debit note VAT in generateVatSummary matching GL VAT accounts', () => {
    const item = makeItem('vat-item', 20, 40, 100);
    const cust = makeCustomer('cust-vat');
    const sup = makeSupplier('sup-vat');
    let ctx = makeContext({ items: [item], customers: [cust], suppliers: [sup] });

    ctx = appReducer(ctx, {
      type: 'ADD_SALE',
      payload: {
        id: 's-vat',
        invoiceNumber: 'INV-VAT-1',
        customerId: cust.id,
        customerName: cust.name,
        items: [{ itemId: item.id, itemName: item.name, quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
        subtotal: 100,
        discount: 0,
        taxRate: 0.14,
        taxableAmount: 100,
        taxAmount: 14,
        pricesIncludeVat: false,
        total: 114,
        paid: 0,
        remaining: 114,
        paymentMethod: 'credit',
        paymentStatus: 'unpaid',
        lifecycleStatus: 'posted',
        extraCharges: [],
        notes: '',
        createdAt: TS,
        postedAt: TS,
        createdBy: 'Owner',
      },
    });
    ctx = appReducer(ctx, {
      type: 'ADD_PURCHASE',
      payload: {
        id: 'p-vat',
        invoiceNumber: 'PO-VAT-1',
        supplierId: sup.id,
        supplierName: sup.name,
        items: [{ itemId: item.id, itemName: item.name, quantity: 1, unitPrice: 40, discount: 0, total: 40 }],
        subtotal: 40,
        discount: 0,
        extraCharges: [],
        shippingCost: 0,
        taxRate: 0.14,
        pricesIncludeVat: false,
        total: 45.6,
        paid: 0,
        remaining: 45.6,
        paymentStatus: 'unpaid',
        lifecycleStatus: 'posted',
        notes: '',
        createdAt: TS,
        postedAt: TS,
        createdBy: 'Owner',
      },
    });
    ctx = appReducer(ctx, {
      type: 'ADD_CREDIT_DEBIT_NOTE',
      payload: {
        id: 'cn-c-1',
        number: 'CN-C-1',
        partyType: 'customer',
        partyId: cust.id,
        partyName: cust.name,
        direction: 'credit',
        settlementMode: 'account',
        amount: 20,
        taxAmount: 2.8,
        totalInclTax: 22.8,
        reason: 'Allowance',
        createdAt: TS,
        createdBy: 'Owner',
      },
    });
    ctx = appReducer(ctx, {
      type: 'ADD_CREDIT_DEBIT_NOTE',
      payload: {
        id: 'dn-s-1',
        number: 'DN-S-1',
        partyType: 'supplier',
        partyId: sup.id,
        partyName: sup.name,
        direction: 'debit',
        settlementMode: 'account',
        amount: 10,
        taxAmount: 1.4,
        totalInclTax: 11.4,
        reason: 'Additional freight charge',
        createdAt: TS,
        createdBy: 'Owner',
      },
    });

    const vatSummary = generateVatSummary(ctx.data, DAY, DAY);
    expect(vatSummary.netOutputVat).toBe(11.2); // 14.00 - 2.80
    expect(vatSummary.netInputVat).toBe(7.0);   // 5.60 + 1.40
    expect(vatSummary.netVatPayable).toBe(4.2); // 11.20 - 7.00

    const tb = generateTrialBalance(ctx.data, DAY, DAY);
    const glVatOut = -(tb.find(r => r.accountName === 'VAT Output Liability')?.netBalance ?? 0);
    const glVatIn = tb.find(r => r.accountName === 'VAT Input Recoverable')?.netBalance ?? 0;
    expect(round2(glVatOut - glVatIn)).toBe(vatSummary.netVatPayable);
  });

  it('freezes approved payroll totals so accrual matches payment to 0.00 piasters', () => {
    const emp: Employee = {
      id: 'emp-frac',
      employeeNumber: 'E-01',
      name: 'Emp',
      nameAr: 'موظف',
      phone: '01012345678',
      email: 'e@example.com',
      address: '',
      jobTitle: 'Cashier',
      department: 'Sales',
      hireDate: '2026-01-01',
      salary: 3333.33,
      commissionRate: 0,
      isActive: true,
      createdAt: TS,
    };
    const baseSalary = 3333.33;
    const socialInsurance = round2(baseSalary * 0.08); // 266.67
    const netSalary = round2(baseSalary - socialInsurance); // 3066.66
    const payroll: PayrollRecord = {
      id: 'pay-frac',
      employeeId: emp.id,
      employeeName: emp.name,
      month: 'dec',
      year: 2026,
      baseSalary,
      commission: 12.34,
      bonus: 0,
      deductions: 0,
      advanceDeduction: 0,
      socialInsurance,
      netSalary: round2(netSalary + 12.34), // 3079.00
      status: 'draft',
      createdAt: TS,
    };

    let ctx = makeContext({ employees: [emp], payrollRecords: [payroll] });
    const safeId = ctx.data.treasuryAccounts.find(a => a.type === 'safe')!.id;
    ctx = {
      ...ctx,
      data: postEquityVoucher(ctx.data, {
        kind: 'owner_capital',
        accountId: safeId,
        amount: 10000,
        referenceNumber: 'CAP-PAY',
        description: 'Capital',
        createdBy: 'Owner',
        date: DAY,
      }).updatedState,
    };

    ctx = appReducer(ctx, { type: 'UPDATE_PAYROLL', payload: { ...payroll, status: 'approved' } });

    // Mutating bonus/netSalary after accrual approval must be blocked
    const tampered = appReducer(ctx, {
      type: 'UPDATE_PAYROLL',
      payload: { ...payroll, status: 'approved', bonus: 500, netSalary: round2(payroll.netSalary + 500) },
    });
    expect(tampered).toBe(ctx);

    ctx = appReducer(ctx, { type: 'UPDATE_PAYROLL', payload: { ...payroll, status: 'paid' } });
    const tb = generateTrialBalance(ctx.data);
    const salariesPayable = tb.find(r => r.accountName === 'Salaries Payable')?.netBalance ?? 0;
    expect(salariesPayable).toBe(0);
    const bs = generateBalanceSheet(ctx.data);
    expect(bs.totalAssets).toBe(bs.totalLiabilitiesAndEquity);
  });

  it('maintains 0.00 piaster reconciliation across all ledgers and financial statements under stress', () => {
    const itemA = makeItem('stress-a', 20, 10, 19.99);
    const itemB = makeItem('stress-b', 15, 5.5, 1.05, { pricesIncludeVat: true });
    const cust = makeCustomer('stress-cust');
    const sup = makeSupplier('stress-sup');
    let ctx = makeContext({ items: [itemA, itemB], customers: [cust], suppliers: [sup] });

    const safeId = ctx.data.treasuryAccounts.find(a => a.type === 'safe')!.id;
    ctx = {
      ...ctx,
      data: postEquityVoucher(ctx.data, {
        kind: 'owner_capital',
        accountId: safeId,
        amount: 25000,
        referenceNumber: 'CAP-STRESS',
        description: 'Initial Capital',
        createdBy: 'Owner',
        date: DAY,
      }).updatedState,
    };

    // 1. Sub-unit purchase (carton of 12 for 100.00 EGP net + 14% VAT = 114.00, paid 40.35)
    ctx = appReducer(ctx, {
      type: 'ADD_PURCHASE',
      payload: {
        id: 'st-po-1',
        invoiceNumber: 'PO-ST-1',
        supplierId: sup.id,
        supplierName: sup.name,
        items: [{ itemId: itemA.id, itemName: itemA.name, quantity: 12, unitPrice: round6(100 / 12), discount: 0, total: 100 }],
        subtotal: 100,
        discount: 0,
        extraCharges: [],
        shippingCost: 0,
        taxRate: 0.14,
        pricesIncludeVat: false,
        total: 114,
        paid: 40.35,
        remaining: 73.65,
        paymentStatus: 'partial',
        lifecycleStatus: 'posted',
        tenders: [{ id: 'po-t-1', accountId: safeId, accountName: 'Safe', method: 'cash', amount: 40.35, createdAt: TS, createdBy: 'Owner' }],
        notes: '',
        createdAt: TS,
        postedAt: TS,
        createdBy: 'Owner',
      },
    });

    // 2. Mixed exclusive & inclusive VAT sale on credit + cash down payment
    const saleTax = computeInvoiceTax({
      lines: [
        { itemId: itemA.id, quantity: 3, unitPrice: 19.99, discount: 0.12 },
        { itemId: itemB.id, quantity: 5, unitPrice: 1.05, discount: 0 },
      ],
      items: [itemA, itemB],
      defaultTaxRate: 0.14,
      pricesIncludeVat: false,
      invoiceDiscount: 0,
    });
    const sale1: SaleInvoice = {
      id: 'st-sale-1',
      invoiceNumber: 'INV-ST-1',
      customerId: cust.id,
      customerName: cust.name,
      items: [
        { itemId: itemA.id, itemName: itemA.name, quantity: 3, unitPrice: 19.99, discount: 0.12, total: 59.85 },
        { itemId: itemB.id, itemName: itemB.name, quantity: 5, unitPrice: 1.05, discount: 0, total: 5.25 },
      ],
      subtotal: saleTax.subtotal,
      discount: 0.12,
      taxRate: 0.14,
      taxableAmount: saleTax.taxableAmount,
      taxAmount: saleTax.taxAmount,
      pricesIncludeVat: false,
      total: saleTax.totalInclTax,
      paid: 25.17,
      remaining: round2(saleTax.totalInclTax - 25.17),
      paymentMethod: 'credit',
      paymentStatus: 'partial',
      lifecycleStatus: 'posted',
      tenders: [{ id: 's-t-1', accountId: safeId, accountName: 'Safe', method: 'cash', amount: 25.17, createdAt: TS, createdBy: 'Cashier' }],
      extraCharges: [],
      notes: '',
      createdAt: TS,
      postedAt: TS,
      createdBy: 'Cashier',
    };
    ctx = appReducer(ctx, { type: 'ADD_SALE', payload: sale1 });

    // 3. Exchange on sale1
    const ex: ExchangeInvoice = {
      id: 'st-ex-1',
      exchangeNumber: 'EXC-ST-1',
      originalInvoiceId: sale1.id,
      originalInvoiceNumber: sale1.invoiceNumber,
      customerId: cust.id,
      customerName: cust.name,
      returnedItems: [{ itemId: itemB.id, itemName: itemB.name, quantity: 2, unitPrice: 1.05, discount: 0, total: 2.1 }],
      newItems: [{ itemId: itemA.id, itemName: itemA.name, quantity: 1, unitPrice: 19.99, discount: 0, total: 19.99 }],
      returnedTotal: 2.1,
      newTotal: 22.79,
      returnedTaxAmount: 0,
      newTaxAmount: 2.8,
      priceDifference: 20.69,
      paid: 10.69,
      tenders: [{ id: 'ex-t-1', accountId: safeId, accountName: 'Safe', method: 'cash', amount: 10.69, createdAt: TS, createdBy: 'Cashier' }],
      notes: '',
      createdAt: TS,
      createdBy: 'Cashier',
    };
    ctx = appReducer(ctx, { type: 'ADD_EXCHANGE', payload: ex });

    // 4. Fractional piaster operating expense
    ctx = appReducer(ctx, {
      type: 'ADD_TRANSACTION',
      payload: {
        id: 'st-exp-1',
        accountId: safeId,
        accountName: 'Safe',
        type: 'expense',
        amount: 35.86,
        description: 'Electricity fractional bill',
        referenceNumber: 'EXP-ST-1',
        category: 'utilities',
        date: DAY,
        createdAt: TS,
        createdBy: 'Owner',
      },
    });

    // 5. Customer & supplier vouchers
    ctx = {
      ...ctx,
      data: postPartyVoucher(ctx.data, {
        kind: 'receipt',
        accountId: safeId,
        amount: 15.15,
        referenceNumber: 'RV-ST-1',
        description: 'Customer partial receipt',
        createdBy: 'Owner',
        date: DAY,
        customerId: cust.id,
      }).updatedState,
    };
    ctx = {
      ...ctx,
      data: postPartyVoucher(ctx.data, {
        kind: 'payment',
        accountId: safeId,
        amount: 33.65,
        referenceNumber: 'PV-ST-1',
        description: 'Supplier partial payment',
        createdBy: 'Owner',
        date: DAY,
        supplierId: sup.id,
      }).updatedState,
    };

    // Every posted journal entry must balance to 0.00
    for (const j of ctx.data.journalEntries || []) {
      expect(j.totalDebit).toBe(j.totalCredit);
    }

    // Trial Balance Debit === Credit to 0.00
    const tb = generateTrialBalance(ctx.data, DAY, DAY);
    const tbDr = round2(tb.reduce((s, r) => s + r.debit, 0));
    const tbCr = round2(tb.reduce((s, r) => s + r.credit, 0));
    expect(tbDr).toBe(tbCr);

    // Balance Sheet Assets === Liabilities + Equity + Net Income to 0.00
    const pnl = generateIncomeStatement(ctx.data, DAY, `${DAY}T23:59:59.999Z`);
    const bs = generateBalanceSheet(ctx.data, DAY);
    expect(bs.netIncome).toBe(pnl.netProfit);
    expect(bs.totalAssets).toBe(bs.totalLiabilitiesAndEquity);

    // Control accounts must match subsidiary customer / supplier / treasury balances to 0.00
    const glAr = round2(tb.find(r => r.accountName === 'Accounts Receivable')?.netBalance ?? 0);
    const totalCustBal = round2(ctx.data.customers.reduce((s, c) => s + c.balance, 0));
    expect(totalCustBal).toBe(glAr);
    const custStmt = buildCustomerStatement(ctx.data, cust.id);
    expect(custStmt.at(-1)?.balance ?? 0).toBe(ctx.data.customers[0].balance);

    const glAp = round2(-(tb.find(r => r.accountName === 'Accounts Payable')?.netBalance ?? 0));
    const totalSupBal = round2(ctx.data.suppliers.reduce((s, s2) => s + s2.balance, 0));
    expect(totalSupBal).toBe(glAp);
    const supStmt = buildSupplierStatement(ctx.data, sup.id);
    expect(supStmt.closingBalance).toBe(ctx.data.suppliers[0].balance);

    const safe = ctx.data.treasuryAccounts.find(a => a.id === safeId)!;
    const glSafe = round2(tb.find(r => r.accountName === safe.name)?.netBalance ?? 0);
    expect(safe.balance).toBe(glSafe);
  });
});
