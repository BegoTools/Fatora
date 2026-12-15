import { describe, expect, it } from 'vitest';
import { appReducer, type AppContextState } from '@/context/appReducer';
import { getDefaultInvoiceDesign, getDefaultState, migrate } from '@/db';
import { createPhase00CompanyState } from '@/test-utils/phase00BaselineHarness';
import { createInvoiceSpreadsheetTemplate, resolveInvoiceSpreadsheetTemplate } from './invoiceSpreadsheetTemplate';
import {
  buildUnifiedInvoiceModel,
  hashLogoAsset,
  resolveInvoiceRenderer,
  selectLastPrintableSaleInvoice,
} from './invoiceModel';
import { paginateInvoiceDocument } from './invoicePagination';
import { createDesignerSampleInvoice } from './invoiceDesignSchema';
import { buildInvoicePrintHtml } from './invoicePrint';
import { generateInvoicePdf } from './invoicePdf';
import { getInvoiceEffectiveRemaining, postPartyVoucher } from '@/services/treasuryControls';
import { customerLedger } from '@/services/customerStatement';
import type { ExchangeInvoice, PurchaseInvoice, ReturnInvoice, SaleInvoice } from '@/types';

const PNG_1PX_A = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PNG_1PX_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function makeReferenceState() {
  const state = createPhase00CompanyState({ companyId: 'company-a' });
  state.company.name = 'Al-Madar Modern Trading Co.';
  state.company.nameAr = 'شركة المدار للتجارة الحديثة';
  state.company.address = 'الرياض — حي العليا، طريق الملك فهد';
  state.company.phone = '0114829000';
  state.company.commercialRegistration = '1010482910';
  state.company.taxId = '310482910400003';
  state.company.vatRate = 0.15;
  state.company.currency = 'SAR';
  state.company.currencySymbol = 'ر.س';
  state.invoiceDesign = getDefaultInvoiceDesign();
  state.customers[0].code = 'CUST-1042';
  state.customers[0].taxId = '300194827100003';
  state.customers[0].name = 'Al-Ufuq Services & Supplies Est.';
  state.customers[0].nameAr = 'مؤسسة الأفق للخدمات والتجهيزات';
  state.customers[0].balance = 2300;
  return state;
}

function makeReferenceSale(overrides: Partial<SaleInvoice> = {}): SaleInvoice {
  return {
    id: 'sale-ref-0418',
    invoiceNumber: 'INV-2026-0418',
    warehouseId: 'wh-main',
    branchId: 'branch-main',
    customerId: 'cust-credit-a',
    customerName: 'Al-Ufuq Services & Supplies Est.',
    items: [
      { itemId: 'item-standard-a', itemName: 'POS Terminal', barcode: 'PRD-1042', unit: 'Device', quantity: 2, unitPrice: 3200, discount: 400, total: 6000 },
      { itemId: 'item-weight-a', itemName: 'Thermal Printer', barcode: 'PRD-2085', unit: 'Piece', quantity: 3, unitPrice: 650, discount: 0, total: 1950 },
      { itemId: 'item-standard-a', itemName: 'Thermal Rolls', barcode: 'SUP-0410', unit: 'Box', quantity: 10, unitPrice: 120, discount: 100, total: 1100 },
      { itemId: 'item-weight-a', itemName: 'Installation & Training', barcode: 'SRV-9001', unit: 'Service', quantity: 1, unitPrice: 950, discount: 0, total: 950 },
    ],
    subtotal: 10500,
    discount: 500,
    taxRate: 0.15,
    taxableAmount: 10000,
    taxAmount: 1500,
    pricesIncludeVat: false,
    total: 11500,
    paid: 5000,
    paidAtIssue: 5000,
    remaining: 6500,
    previousBalance: 2300,
    advanceApplied: 1500,
    downPayment: 5000,
    netAmount: 7300,
    paymentMethod: 'cash',
    paymentStatus: 'partial',
    lifecycleStatus: 'posted',
    businessDate: '2026-12-12',
    createdAt: '2026-12-12T12:45:00.000Z',
    postedAt: '2026-12-12T12:45:00.000Z',
    createdBy: 'خالد السبيعي',
    extraCharges: [],
    notes: '',
    tenders: [
      { id: 'tnd-1', accountId: 'acc-safe', accountName: 'Main Safe', method: 'cash', amount: 5000, createdAt: '2026-12-12T12:45:00.000Z', createdBy: 'خالد السبيعي' },
    ],
    ...overrides,
  };
}

describe('Phase 07.1 — Unified Invoice Model, P01 Anti-Double-Deduction & Snapshot Immutability', () => {
  it('marks every page of the 18-item sample and isolates it from real sales with blank registration data', async () => {
    const state = createPhase00CompanyState({ companyId: 'company-a' });
    const company = { ...state.company, name: 'Delta Shop', address: '', commercialRegistration: '', taxId: '' };
    state.company = company;
    const design = getDefaultInvoiceDesign();
    const sample = createDesignerSampleInvoice(company, 'sale', 'long', false);
    const html = buildInvoicePrintHtml(sample, company, design, 'sale', false);
    const pages = html.match(/class="invoice-page"/g)?.length ?? 0;
    expect(pages).toBeGreaterThan(1);
    expect(html.match(/class="sample-watermark"/g)).toHaveLength(pages);
    expect(sample.items).toHaveLength(18);
    expect(html).toContain('Delta Shop');
    expect(html).not.toMatch(/1010482910|310482910400003|Riyadh/);
    const pdf = await generateInvoicePdf(sample, company, design, 'sale', false);
    expect(pdf.pageCount).toBe(pages);
    const sale = makeReferenceSale({ customerId: state.customers[0].id, customerName: 'Customer One' });
    const actual = buildUnifiedInvoiceModel(state, sale, 'sale', { mode: 'original', isRTL: false });
    const printed = buildInvoicePrintHtml(actual, company, design, 'sale', false);
    expect(printed).toContain('Delta Shop');
    expect(printed).not.toMatch(/Al-Ufuq|SAMPLE PREVIEW|1010482910|310482910400003|class="sample-watermark"/);
  });
  it('T25/§8.2 Case A: matches the exact reference invoice numbers (10,500 - 500 + 1,500 VAT = 11,500; paid 5,000 + advance 1,500 + prev 2,300 => 5,000 invoice remaining, 7,300 total due)', () => {
    const state = makeReferenceState();
    const sale = makeReferenceSale();
    const model = buildUnifiedInvoiceModel(state, sale, 'sale', { mode: 'original', isRTL: true });

    expect(model.totals.grossSubtotal).toBe(10500);
    expect(model.totals.totalDiscount).toBe(500);
    expect(model.totals.taxableAmount).toBe(10000);
    expect(model.totals.taxAmount).toBe(1500);
    expect(model.totals.total).toBe(11500);
    expect(model.payments.paidAtIssue).toBe(5000);
    expect(model.payments.advanceApplied).toBe(1500);
    expect(model.payments.invoiceRemaining).toBe(5000);
    expect(model.payments.previousBalance).toBe(2300);
    expect(model.payments.previousBalanceKnown).toBe(true);
    expect(model.payments.totalBalanceDue).toBe(7300);

    const htmlAr = buildInvoicePrintHtml(model, state.company, state.invoiceDesign, 'sale', true);
    const htmlEn = buildInvoicePrintHtml(model, state.company, state.invoiceDesign, 'sale', false);
    expect(htmlAr).toContain('10,500.00 ر.س');
    expect(htmlAr).toContain('11,500.00 ر.س');
    expect(htmlAr).toContain('5,000.00 ر.س');
    expect(htmlAr).toContain('7,300.00 ر.س');
    expect(htmlAr).toContain('solid-fill-bg'); // printBackground=false white-text protection
    expect(htmlEn).toContain('7,300.00 ر.س');
    expect(htmlEn).toContain('Sales Invoice');
  });

  it('T25/§8.2 Case B & C (P01): never double-deducts downPayment mirroring paid or advance already deducted in previousBalance', () => {
    const state = makeReferenceState();

    // Case B: legacy sale where paid=6500 and downPayment=6500 (same payment stored in both fields)
    const legacyMirrored = makeReferenceSale({
      paid: 6500,
      paidAtIssue: undefined,
      downPayment: 6500,
      advanceApplied: undefined,
      remaining: 5000,
      tenders: [{ id: 'tnd-b', accountId: 'acc-safe', accountName: 'Main Safe', method: 'cash', amount: 6500, createdAt: '2026-12-12T12:45:00.000Z', createdBy: 'Cashier' }],
    });
    const modelB = buildUnifiedInvoiceModel(state, legacyMirrored, 'sale', { mode: 'original', isRTL: true });
    expect(modelB.payments.paidAtIssue).toBe(6500);
    expect(modelB.payments.advanceApplied).toBe(0);
    expect(modelB.payments.invoiceRemaining).toBe(5000);
    expect(modelB.payments.totalBalanceDue).toBe(7300);

    // Case C: advance 1,500 already deducted from previousBalance (2300 - 1500 = 800)
    const advanceInPrev = makeReferenceSale({
      paid: 5000,
      paidAtIssue: 5000,
      advanceApplied: 1500,
      advanceIncludedInPreviousBalance: true,
      previousBalance: 800,
    });
    const modelC = buildUnifiedInvoiceModel(state, advanceInPrev, 'sale', { mode: 'original', isRTL: true });
    expect(modelC.payments.invoiceRemaining).toBe(6500);
    expect(modelC.payments.totalBalanceDue).toBe(7300);
  });

  it('T25: handles VAT-inclusive, VAT-exclusive, zero-VAT, extra charges, cash change, walk-in, and negative credit balance', () => {
    const state = makeReferenceState();

    // VAT-inclusive walk-in with extra charges & cash change (tendered 200 for 130 total -> change 70 never counted as paid)
    const walkInIncl = makeReferenceSale({
      customerId: null,
      customerName: 'عميل نقدي',
      items: [{ itemId: 'item-standard-a', itemName: 'Product A', quantity: 1, unitPrice: 115, discount: 0, total: 115 }],
      subtotal: 115,
      discount: 0,
      taxRate: 0.15,
      taxableAmount: 100,
      taxAmount: 15,
      pricesIncludeVat: true,
      extraCharges: [{ id: 'ec-1', description: 'تغليف هدية', amount: 15 }],
      total: 130,
      paid: 130,
      paidAtIssue: 130,
      tenderedAmount: 200,
      changeAmount: 70,
      remaining: 0,
      advanceApplied: 0,
      previousBalance: 9999, // Must be ignored for walk-in
      paymentStatus: 'paid',
    });
    const mWalkIn = buildUnifiedInvoiceModel(state, walkInIncl, 'sale', { mode: 'original', isRTL: true });
    expect(mWalkIn.party.kind).toBe('walk_in');
    expect(mWalkIn.payments.previousBalance).toBeNull();
    expect(mWalkIn.payments.previousBalanceKnown).toBe(false);
    expect(mWalkIn.payments.tenderedAmount).toBe(200);
    expect(mWalkIn.payments.changeAmount).toBe(70);
    expect(mWalkIn.payments.paidAtIssue).toBe(130);
    expect(mWalkIn.payments.invoiceRemaining).toBe(0);
    expect(mWalkIn.payments.totalBalanceDue).toBe(0);
    const htmlWalkIn = buildInvoicePrintHtml(mWalkIn, state.company, state.invoiceDesign, 'sale', true);
    expect(htmlWalkIn).toContain('تغليف هدية');
    expect(htmlWalkIn).toContain('مشمولة');
    expect(htmlWalkIn).not.toContain('9,999.00');

    // Negative customer balance (credit in customer's favor) + zero VAT
    const creditFavor = makeReferenceSale({
      taxRate: 0,
      taxAmount: 0,
      items: [{ itemId: 'item-standard-a', itemName: 'Exempt Item', quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
      subtotal: 100,
      discount: 0,
      total: 100,
      paid: 100,
      paidAtIssue: 100,
      advanceApplied: 0,
      remaining: 0,
      previousBalance: -450,
      paymentStatus: 'paid',
    });
    const mCredit = buildUnifiedInvoiceModel(state, creditFavor, 'sale', { mode: 'original', isRTL: true });
    expect(mCredit.payments.previousBalanceDirection).toBe('credit');
    expect(mCredit.payments.totalBalanceDue).toBe(-450);
    expect(mCredit.payments.totalBalanceDirection).toBe('credit');
    const htmlCredit = buildInvoicePrintHtml(mCredit, state.company, state.invoiceDesign, 'sale', true);
    expect(htmlCredit).toContain('رصيد لصالح العميل');
    expect(htmlCredit).toContain('450.00 ر.س');
  });

  it('P01/T07/T26: freezes immutable issueSnapshot on ADD_SALE (without cost leakage), preserves original across logo/company/collection/voucher/return edits, and reconciles Updated Statement with ledger', () => {
    const initial = makeReferenceState();
    initial.invoiceDesign.logo = PNG_1PX_A;
    // Fixture customer starts with 2,300 prior ledger balance (opening adjustment)
    const ownerId = initial.users[0]?.id;
    let ctx: AppContextState = {
      data: initial,
      ui: { currentModule: 'sales', sidebarOpen: false, isLoading: false, toast: null },
    };
    const saleInput: SaleInvoice = {
      id: 'sale-snap-1',
      invoiceNumber: 'INV-2026-0701',
      warehouseId: 'wh-main',
      branchId: 'branch-main',
      customerId: 'cust-credit-a',
      customerName: 'Al-Ufuq Services & Supplies Est.',
      items: [{ itemId: 'item-standard-a', itemName: 'Standard Item', quantity: 5, unitPrice: 100, discount: 0, total: 500 }],
      subtotal: 500,
      discount: 0,
      taxRate: 0,
      taxAmount: 0,
      total: 500,
      paid: 100,
      paidAtIssue: 100,
      remaining: 400,
      previousBalance: 2300,
      paymentMethod: 'cash',
      paymentStatus: 'partial',
      lifecycleStatus: 'posted',
      businessDate: '2026-12-10',
      createdAt: '2026-12-10T10:00:00.000Z',
      postedAt: '2026-12-10T10:00:00.000Z',
      createdBy: 'Owner',
      createdById: ownerId,
      extraCharges: [],
      notes: 'Original issue note',
      tenders: [{ id: 'tnd-orig', accountId: 'acc-safe', accountName: 'Main Safe', method: 'cash', amount: 100, createdAt: '2026-12-10T10:00:00.000Z', createdBy: 'Owner', createdById: ownerId }],
    };

    ctx = appReducer(ctx, { type: 'ADD_SALE', payload: saleInput });
    const postedSale = ctx.data.salesInvoices.find(s => s.id === 'sale-snap-1')!;
    expect(postedSale.issueSnapshot).toBeDefined();
    expect(postedSale.issueSnapshot!.company.logoRef).toBe(hashLogoAsset(PNG_1PX_A));
    // Verify zero internal cost/profit leakage inside snapshot
    expect(JSON.stringify(postedSale.issueSnapshot)).not.toContain('unitCost');
    expect(JSON.stringify(postedSale.issueSnapshot)).not.toContain('purchasePrice');

    // Mutate company name & change design logo + template version AFTER issue
    ctx = appReducer(ctx, {
      type: 'UPDATE_COMPANY',
      payload: { ...ctx.data.company, name: 'RENAMED CORP', nameAr: 'شركة باسم جديد' },
    });
    ctx = appReducer(ctx, {
      type: 'UPDATE_INVOICE_DESIGN',
      payload: { ...ctx.data.invoiceDesign, logo: PNG_1PX_B },
    });
    expect(ctx.data.invoiceDesign.version).toBe(2);
    expect(ctx.data.invoiceDesign.logoAssets?.[hashLogoAsset(PNG_1PX_A)!]).toBe(PNG_1PX_A);

    // Post later collection (+100), receipt voucher (+80), and partial return (100 credit)
    const afterCollect = appReducer(ctx, {
      type: 'UPDATE_SALE',
      payload: {
        ...postedSale,
        paid: 200,
        remaining: 300,
        tenders: [
          ...(postedSale.tenders || []),
          { id: 'tnd-later', accountId: 'acc-safe', accountName: 'Main Safe', method: 'cash', amount: 100, createdAt: '2026-12-11T12:00:00.000Z', createdBy: 'Owner' },
        ],
      },
    });
    const afterVoucher = postPartyVoucher(afterCollect.data, {
      kind: 'receipt',
      accountId: 'acc-safe',
      amount: 80,
      referenceNumber: 'RV-701',
      description: 'Partial settlement',
      createdBy: 'Owner',
      date: '2026-12-12',
      customerId: 'cust-credit-a',
    }).updatedState;

    const retPayload: ReturnInvoice = {
      id: 'ret-701',
      returnNumber: 'RET-701',
      originalInvoiceId: 'sale-snap-1',
      originalInvoiceNumber: 'INV-2026-0701',
      customerId: 'cust-credit-a',
      customerName: 'Al-Ufuq Services & Supplies Est.',
      warehouseId: 'wh-main',
      branchId: 'branch-main',
      items: [{ itemId: 'item-standard-a', itemName: 'Standard Item', quantity: 1, unitPrice: 100, discount: 0, total: 100 }],
      total: 100,
      refund: 0,
      notes: '',
      businessDate: '2026-12-13',
      createdAt: '2026-12-13T09:00:00.000Z',
      createdBy: 'Owner',
      createdById: ownerId,
    };
    const finalState = appReducer(
      { data: afterVoucher, ui: { currentModule: 'returns', sidebarOpen: false, isLoading: false, toast: null } },
      { type: 'ADD_RETURN', payload: retPayload },
    ).data;
    const updatedSale = finalState.salesInvoices.find(s => s.id === 'sale-snap-1')!;

    // 1. Original Copy stays 100% frozen (original company name, old logo resolved via archive, paid=100, remaining=400, totalDue=2700)
    const origModel = buildUnifiedInvoiceModel(finalState, updatedSale, 'sale', { mode: 'original', isRTL: true, qrImageData: PNG_1PX_A });
    expect(origModel.isHistoricalSnapshot).toBe(true);
    expect(origModel.companySnapshot?.nameAr).toBe('شركة المدار للتجارة الحديثة');
    expect(origModel.companySnapshot?.logo).toBe(PNG_1PX_A);
    expect(origModel.payments.paidAtIssue).toBe(100);
    expect(origModel.payments.invoiceRemaining).toBe(400);
    expect(origModel.payments.totalBalanceDue).toBe(2700);
    expect(origModel.qrImageData).toBe(PNG_1PX_A);

    // 2. Updated Statement reconciles identically with getInvoiceEffectiveRemaining (120) & customerLedger (2300 + 120 = 2420)
    const stmtModel = buildUnifiedInvoiceModel(finalState, updatedSale, 'sale', {
      mode: 'statement',
      isRTL: true,
      qrImageData: PNG_1PX_A, // Must be suppressed on statement!
      statementGeneratedAt: '2026-12-13T15:00:00.000Z',
    });
    const expectedRem = getInvoiceEffectiveRemaining(finalState, updatedSale);
    const ledgerBal = customerLedger(finalState)
      .filter(r => r.customerId === 'cust-credit-a')
      .reduce((s, r) => s + r.debit - r.credit, 0);
    expect(expectedRem).toBe(120);
    expect(ledgerBal).toBe(2420);
    expect(stmtModel.payments.invoiceRemaining).toBe(120);
    expect(stmtModel.payments.totalBalanceDue).toBe(2420);
    expect(stmtModel.payments.voucherAllocated).toBe(80);
    expect(stmtModel.payments.adjustmentsCredit).toBe(100);
    expect(stmtModel.adjustmentLines?.map(a => a.ref)).toEqual(['RET-701']);
    expect(stmtModel.qrImageData).toBeUndefined(); // Never reuse original QR on updated statement
  });

  it('§8.2: legacy invoice without stored previousBalance never fabricates balance from live party.balance', () => {
    const state = makeReferenceState();
    state.customers[0].balance = 8888;
    const legacySale = makeReferenceSale({
      previousBalance: undefined,
      issueSnapshot: undefined,
    });
    const model = buildUnifiedInvoiceModel(state, legacySale, 'sale', { mode: 'original', isRTL: true });
    expect(model.isReconstructedLegacy).toBe(true);
    expect(model.payments.previousBalanceKnown).toBe(false);
    expect(model.payments.previousBalance).toBeNull();
    expect(model.payments.totalBalanceDue).toBe(5000); // invoice remaining only, not 8888 + 5000
  });

  it('§8.3: selectLastPrintableSaleInvoice picks newest POSTED sale in scope and ignores drafts, approved, and reversed', () => {
    const olderPosted = makeReferenceSale({ id: 's-1', invoiceNumber: 'INV-001', lifecycleStatus: 'posted', postedAt: '2026-12-10T10:00:00Z', createdAt: '2026-12-10T10:00:00Z' });
    const newestPosted = makeReferenceSale({ id: 's-2', invoiceNumber: 'INV-002', lifecycleStatus: 'posted', postedAt: '2026-12-11T10:00:00Z', createdAt: '2026-12-11T10:00:00Z' });
    const newerDraft = makeReferenceSale({ id: 's-3', invoiceNumber: 'INV-003', lifecycleStatus: 'draft', createdAt: '2026-12-12T10:00:00Z', postedAt: undefined });
    const newerApproved = makeReferenceSale({ id: 's-4', invoiceNumber: 'INV-004', lifecycleStatus: 'approved', createdAt: '2026-12-12T11:00:00Z', postedAt: undefined });
    const newerReversed = makeReferenceSale({ id: 's-5', invoiceNumber: 'INV-005', lifecycleStatus: 'reversed', postedAt: '2026-12-12T12:00:00Z', createdAt: '2026-12-12T12:00:00Z' });
    const otherBranchPosted = makeReferenceSale({ id: 's-6', invoiceNumber: 'INV-006', branchId: 'branch-second', lifecycleStatus: 'posted', postedAt: '2026-12-13T10:00:00Z', createdAt: '2026-12-13T10:00:00Z' });

    const picked = selectLastPrintableSaleInvoice(
      [olderPosted, newestPosted, newerDraft, newerApproved, newerReversed, otherBranchPosted],
      { branchId: 'branch-main', scope: 'global' },
    );
    expect(picked?.invoiceNumber).toBe('INV-002');
  });

  it('T26: handles Purchase (no customer text), Return, Exchange, and Reversed banners properly', () => {
    const state = makeReferenceState();
    state.suppliers = [{
      id: 'sup-1', code: 'SUP-301', name: 'Gulf Supply', nameAr: 'شركة الخليج للتوريد',
      phone: '011223344', email: 'sup@gulf.local', address: 'الدمام', taxId: '310998877',
      balance: 4000, isActive: true, createdAt: '2026-01-01T00:00:00Z',
    }];
    const purchase: PurchaseInvoice = {
      id: 'pur-1', invoiceNumber: 'PUR-100', supplierId: 'sup-1', supplierName: 'شركة الخليج للتوريد',
      warehouseId: 'wh-main', branchId: 'branch-main',
      items: [{ itemId: 'item-standard-a', itemName: 'Widget', quantity: 10, unitPrice: 100, discount: 0, total: 1000 }],
      subtotal: 1000, discount: 0, shippingCost: 50, taxRate: 0.15, taxableAmount: 1000, taxAmount: 150,
      total: 1200, paid: 500, remaining: 700, previousBalance: 4000, paymentStatus: 'partial',
      lifecycleStatus: 'posted', createdAt: '2026-12-12T08:00:00Z', createdBy: 'Admin', extraCharges: [], notes: '',
    };
    const purModel = buildUnifiedInvoiceModel(state, purchase, 'purchase', { mode: 'original', isRTL: true });
    expect(purModel.party.kind).toBe('supplier');
    const purHtml = buildInvoicePrintHtml(purModel, state.company, state.invoiceDesign, 'purchase', true);
    expect(purHtml).toContain('بيانات المورد');
    expect(purHtml).toContain('شركة الخليج للتوريد');
    expect(purHtml).not.toContain('بيانات العميل');

    const retDoc: ReturnInvoice = {
      id: 'ret-1', returnNumber: 'RET-100', originalInvoiceId: 'sale-ref-0418', originalInvoiceNumber: 'INV-2026-0418',
      customerId: 'cust-credit-a', customerName: 'مؤسسة الأفق', warehouseId: 'wh-main', branchId: 'branch-main',
      items: [{ itemId: 'item-standard-a', itemName: 'POS Terminal', quantity: 1, unitPrice: 3200, discount: 0, total: 3200 }],
      total: 3200, refund: 1000, notes: 'Defective', createdAt: '2026-12-12T15:00:00Z', createdBy: 'Admin',
    };
    const retModel = buildUnifiedInvoiceModel(state, retDoc, 'return', { isRTL: true });
    expect(retModel.returnDetails?.refundedCash).toBe(1000);
    expect(retModel.returnDetails?.creditedToAccount).toBe(2200);
    const retHtml = buildInvoicePrintHtml(retModel, state.company, state.invoiceDesign, 'return', true);
    expect(retHtml).toContain('فاتورة مرتجع');
    expect(retHtml).toContain('INV-2026-0418');

    const exDoc: ExchangeInvoice = {
      id: 'ex-1', exchangeNumber: 'EXC-100', originalInvoiceId: 'sale-ref-0418', originalInvoiceNumber: 'INV-2026-0418',
      customerId: 'cust-credit-a', customerName: 'مؤسسة الأفق',
      returnedItems: [{ itemId: 'item-weight-a', itemName: 'Printer', quantity: 1, unitPrice: 650, discount: 0, total: 650 }],
      newItems: [{ itemId: 'item-standard-a', itemName: 'Scanner', quantity: 1, unitPrice: 900, discount: 0, total: 900 }],
      returnedTotal: 650, newTotal: 900, priceDifference: 250, paid: 250, notes: '', createdAt: '2026-12-12T16:00:00Z', createdBy: 'Admin',
    };
    const exModel = buildUnifiedInvoiceModel(state, exDoc, 'exchange', { isRTL: true });
    expect(exModel.exchangeDetails?.priceDifference).toBe(250);
    const exHtml = buildInvoicePrintHtml(exModel, state.company, state.invoiceDesign, 'exchange', true);
    expect(exHtml).toContain('سند استبدال');
    expect(exHtml).toContain('الأصناف المرتجعة من العميل');
    expect(exHtml).toContain('الأصناف البديلة المُسلَّمة');

    const reversedSale = makeReferenceSale({
      lifecycleStatus: 'reversed',
      reversedAt: '2026-12-13T11:00:00Z',
      reversedBy: 'Manager',
      reversalReason: 'Duplicate entry',
    });
    const revModel = buildUnifiedInvoiceModel(state, reversedSale, 'sale', { mode: 'original', isRTL: true, qrImageData: PNG_1PX_A });
    expect(revModel.qrImageData).toBeUndefined();
    const revHtml = buildInvoicePrintHtml(revModel, state.company, state.invoiceDesign, 'sale', true);
    expect(revHtml).toContain('مستند معكوس');
    expect(revHtml).toContain('Duplicate entry');
  });

  it('T26/§8.3: paginates 1, 14, 15, 16, 31, and 100 items (+ long names & extra charges) cleanly with single final summary, repeated headers, zero blank pages, and valid offline PDFs', async () => {
    const state = makeReferenceState();
    const counts = [1, 14, 15, 16, 31, 100];

    for (const count of counts) {
      const items = Array.from({ length: count }, (_, idx) => ({
        itemId: `IT-${idx + 1}`,
        barcode: `SKU-${String(idx + 1).padStart(4, '0')}`,
        unit: 'قطعة',
        itemName: idx === 0
          ? 'صنف بوصف طويل جداً لاختبار التفاف الأسطر المتعددة داخل جدول الفاتورة الموحدة دون قص أو تداخل مع الأعمدة المجاورة أو تجاوز حدود صفحة الطباعة A4 باللغتين العربية والإنجليزية'
          : `منتج تجريبي رقم ${idx + 1}`,
        quantity: 1,
        unitPrice: 100,
        discount: idx % 3 === 0 ? 10 : 0,
        total: idx % 3 === 0 ? 90 : 100,
      }));
      const totalDisc = items.reduce((s, i) => s + i.discount, 0);
      const net = items.reduce((s, i) => s + i.total, 0);
      const sale = makeReferenceSale({
        id: `sale-len-${count}`,
        invoiceNumber: `INV-LEN-${count}`,
        items,
        subtotal: count * 100,
        discount: totalDisc,
        taxRate: 0.15,
        taxableAmount: net,
        taxAmount: +(net * 0.15).toFixed(2),
        extraCharges: [
          { id: 'c1', description: 'رسوم شحن سريع', amount: 50 },
          { id: 'c2', description: 'رسوم تركيب', amount: 75 },
        ],
        total: +(net * 1.15 + 125).toFixed(2),
        paid: 0,
        paidAtIssue: 0,
        advanceApplied: 0,
        remaining: +(net * 1.15 + 125).toFixed(2),
      });

      const model = buildUnifiedInvoiceModel(state, sale, 'sale', { mode: 'original', isRTL: true });
      const plan = paginateInvoiceDocument(model, true);

      // Every item appears exactly once in strict order 1..count
      const flatIndices = plan.pages.flatMap(p => p.rows.map(r => r.index));
      expect(flatIndices).toHaveLength(count);
      expect(flatIndices[0]).toBe(1);
      expect(flatIndices[count - 1]).toBe(count);

      // Summary appears exactly ONCE on the last page
      const summaryPages = plan.pages.filter(p => p.showSummary);
      expect(summaryPages).toHaveLength(1);
      expect(summaryPages[0].isLastPage).toBe(true);

      // No empty page (every page has either rows or the summary)
      expect(plan.pages.every(p => p.rows.length > 0 || p.showSummary)).toBe(true);

      // Print HTML has exact matching page sections & single summary-grid
      const html = buildInvoicePrintHtml(model, state.company, state.invoiceDesign, 'sale', true);
      expect(html.match(/class="invoice-page"/g)).toHaveLength(plan.totalPages);
      expect(html.match(/class="summary-grid"/g)).toHaveLength(1);

      // Local offline PDF generation produces real PDF bytes & SHA-256 fingerprint
      if (count === 1 || count === 16 || count === 100) {
        const pdf = await generateInvoicePdf(model, state.company, state.invoiceDesign, 'sale', true);
        expect(pdf.pageCount).toBe(plan.totalPages);
        expect(new TextDecoder().decode(pdf.bytes.slice(0, 5))).toBe('%PDF-');
        expect(pdf.sha256).toMatch(/^[a-f0-9]{64}$/);
      }
    }
  });

  it('preserves customized legacy spreadsheets on migrate() while upgrading unmodified defaults to universal', () => {
    const base = getDefaultState();
    const unmodifiedLegacy = migrate({
      ...base,
      invoiceDesign: {
        ...base.invoiceDesign,
        renderer: undefined,
        spreadsheet: createInvoiceSpreadsheetTemplate(),
      },
    });
    expect(unmodifiedLegacy.invoiceDesign.renderer).toBe('universal');
    expect(resolveInvoiceRenderer(unmodifiedLegacy.invoiceDesign)).toBe('universal');

    const customSheet = createInvoiceSpreadsheetTemplate();
    customSheet.cells = customSheet.cells.map(c =>
      c.value === '{{company.name}}' ? { ...c, style: { ...c.style, backgroundColor: '#123456' } } : c,
    );
    const customizedLegacy = migrate({
      ...base,
      invoiceDesign: {
        ...base.invoiceDesign,
        renderer: undefined,
        spreadsheet: customSheet,
      },
    });
    expect(customizedLegacy.invoiceDesign.renderer).toBe('spreadsheet');
    expect(resolveInvoiceRenderer(customizedLegacy.invoiceDesign)).toBe('spreadsheet');
  });

  it('recognizes synced defaults even after a previous migration persisted grid mode', () => {
    const design = getDefaultInvoiceDesign();
    // A jsonb round trip reorders object keys at every level, including cell styles.
    const spreadsheet = JSON.parse(JSON.stringify(design.spreadsheet, (_, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).reverse())
        : value));
    for (const renderer of [undefined, 'spreadsheet'] as const) {
      const original = { ...design, spreadsheet, renderer };
      const migrated = migrate({ invoiceDesign: original });
      expect(migrated.invoiceDesign.renderer).toBe('universal');
      expect(migrate(migrated).invoiceDesign).toEqual(migrated.invoiceDesign);
      expect(original.renderer).toBe(renderer);
      expect(migrated.invoiceDesign.spreadsheet).toEqual(spreadsheet);
      const model = buildUnifiedInvoiceModel(makeReferenceState(), makeReferenceSale(), 'sale', { mode: 'original', isRTL: true });
      expect(buildInvoicePrintHtml(model, migrated.company, migrated.invoiceDesign, 'sale', true)).toContain('class="invoice-page"');
    }
  });

  it('preserves explicit grid saves, imports, custom dimensions and sharing settings', () => {
    const grid = { ...getDefaultInvoiceDesign(), renderer: 'spreadsheet' as const };
    const sheet = createInvoiceSpreadsheetTemplate();
    const resized = { ...sheet, columnWidths: [133, 161, 66, 151, 192] };
    for (const invoiceDesign of [
      { ...grid, version: 2 },
      { ...grid, updatedAt: '2026-12-14T00:00:00Z' },
      { ...grid, legacyBackup: { renderer: 'spreadsheet' as const, reason: 'imported', capturedAt: '', spreadsheet: sheet } },
      { ...grid, sharePostedSales: true },
      { ...grid, spreadsheet: resized },
      { ...grid, renderer: undefined, spreadsheet: resized },
    ]) {
      const migrated = migrate({ invoiceDesign });
      expect(migrated.invoiceDesign.renderer).toBe('spreadsheet');
      expect(migrated.invoiceDesign.spreadsheet).toEqual(invoiceDesign.spreadsheet);
      expect(migrate(migrated).invoiceDesign.renderer).toBe('spreadsheet');
    }
    expect(migrate({ invoiceDesign: { ...grid, renderer: 'universal', spreadsheet: resized } }).invoiceDesign.renderer).toBe('universal');
  });

  it('keeps a customized 33-row grid with the old phone footer intact on load and preview', () => {
    const spreadsheet = {
      columnWidths: [116, 118, 34, 122, 122],
      rowHeights: Array(33).fill(24),
      cells: [
        { id: '2:4', row: 2, column: 4, value: '{{company.logo}}' },
        { id: '7:1', row: 7, column: 1, value: 'Custom store heading' },
        { id: '32:2', row: 32, column: 2, value: '{{company.phone}}' },
      ],
    };
    const { invoiceDesign } = migrate({ invoiceDesign: { ...getDefaultInvoiceDesign(), renderer: undefined, spreadsheet } });
    expect(invoiceDesign.renderer).toBe('spreadsheet');
    expect(resolveInvoiceSpreadsheetTemplate(invoiceDesign.spreadsheet)).toEqual(spreadsheet);
  });
});
