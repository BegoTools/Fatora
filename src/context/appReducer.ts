import { businessDay } from '@/services/reporting';
import { createInvoiceIssueSnapshot, hashLogoAsset, isSafeInvoiceImageData } from '@/components/invoice/invoiceModel';
import { createDesignRevision, MAX_DESIGN_ASSETS, MAX_DESIGN_HISTORY, validateAndSanitizeInvoiceDesign } from '@/components/invoice/invoiceDesignSchema';
import type { AppState, ModuleId, Item, Category, Supplier, Customer, SaleInvoice, PurchaseInvoice, ReturnInvoice, ExchangeInvoice, CustomerAdjustment, CreditDebitNote, AuditLogEntry, TreasuryAccount, Transaction, Employee, AttendanceRecord, PayrollRecord, EmployeeAdvance, Installment, FixedAsset, CompanySettings, InvoiceDesign, AppNotification, User, JournalEntry, JournalLine, SectorProfile, MaintenanceReceipt, MaintenanceStatus, CustomerTransaction, SaleItem, FinancialDocumentStatus, TenderAllocation, PaymentMethod, Branch } from '@/types';
import { getDefaultState, generateId } from '@/db';
import { round2, computeInvoiceTax } from '@/services/tax';
import { round6 } from '@/lib/money';
import { customerLedger } from '@/services/customerStatement';
import { isTreasuryAccountLocked, getInvoiceEffectiveRemaining, getTreasurySignedDelta, isTreasuryOutflow, nextVoucherReference, postEquityVoucher, postPartyVoucher, transferTreasuryFunds, closeTreasuryShift, reopenTreasuryShift, createTreasuryAccountWithOpeningBalance } from '@/services/treasuryControls';
import { performCashAudit, type AuditCashParams } from '@/services/cashAudit';
import { postJournalEntry, type JournalPostingInput } from '@/services/journal';
import {
  MAIN_WAREHOUSE_ID,
  adjustItemWarehouseStock,
  approveStockCount,
  approveStockTransfer,
  cancelStockCount,
  cancelStockTransfer,
  createStockCount,
  createStockTransfer,
  dispatchStockTransfer,
  getItemInTransitQuantity,
  getItemWarehouseQuantity,
  postStockCount,
  receiveStockTransfer,
  reconcileStockCount,
  recountStockCount,
  resolveDocumentWarehouse,
  resolveLegacyReversalWarehouse,
  roundStock,
  type StockCount,
  type StockTransfer,
  type Warehouse,
  type WarehouseMembership,
} from '@/services/warehouse';
import { approveDiscountedCheckout, consumeCoupon, earnLoyaltyPoints, quoteCoupon, redeemLoyaltyPoints, reverseLoyaltyForSale, type LoyaltyAccount, type LoyaltyTier } from '@/services/loyalty';

// ─── Action Types ──────────────────────────────────────────────

export type Action =
  | { type: 'SET_STATE'; payload: AppState }
  | { type: 'COMMIT_STATE'; payload: AppState }
  | { type: 'SET_MODULE'; payload: ModuleId; salesView?: 'invoices' }
  | { type: 'SET_ACTIVE_BRANCH'; payload: string | null | { branchId: string | null; actorId?: string } }
  | { type: 'ADD_ITEM'; payload: Item }
  | { type: 'UPDATE_ITEM'; payload: Item }
  | { type: 'DELETE_ITEM'; payload: string }
  | { type: 'STOCK_RECEIPT'; payload: { itemId: string; quantity: number; unitCost?: number; note?: string; warehouseId?: string } }
  | { type: 'STOCK_ISSUE'; payload: { itemId: string; quantity: number; note?: string; warehouseId?: string } }
  | { type: 'STOCK_DAMAGE'; payload: { itemId: string; quantity: number; note?: string; warehouseId?: string } }
  | { type: 'STOCK_ADJUST'; payload: { itemId: string; newQuantity: number; note?: string; warehouseId?: string } }
  | { type: 'ADD_CATEGORY'; payload: Category }
  | { type: 'UPDATE_CATEGORY'; payload: Category }
  | { type: 'DELETE_CATEGORY'; payload: string }
  | { type: 'ADD_SUPPLIER'; payload: Supplier }
  | { type: 'UPDATE_SUPPLIER'; payload: Supplier }
  | { type: 'DELETE_SUPPLIER'; payload: string }
  | { type: 'ADD_CUSTOMER'; payload: Customer }
  | { type: 'UPDATE_CUSTOMER'; payload: Customer }
  | { type: 'DELETE_CUSTOMER'; payload: string }
  | { type: 'ADJUST_CUSTOMER_CRM'; payload: { customerId: string; branchId?: string; actorId?: string; pointsDelta?: number; giftCardDelta?: number; storeCreditDelta?: number; segmentIds?: string[]; note: string; operationId: string; actorName: string } }
  | { type: 'ADD_SALE'; payload: SaleInvoice }
  | { type: 'UPDATE_SALE'; payload: SaleInvoice }
  | { type: 'DELETE_SALE'; payload: string }
  | { type: 'ADD_PURCHASE'; payload: PurchaseInvoice }
  | { type: 'UPDATE_PURCHASE'; payload: PurchaseInvoice }
  | { type: 'DELETE_PURCHASE'; payload: string }
  | { type: 'ADD_RETURN'; payload: ReturnInvoice }
  | { type: 'ADD_EXCHANGE'; payload: ExchangeInvoice }
  | { type: 'ADD_CUSTOMER_ADJUSTMENT'; payload: CustomerAdjustment }
  | { type: 'ADD_CREDIT_DEBIT_NOTE'; payload: CreditDebitNote }
  | { type: 'ADD_AUDIT_LOG'; payload: AuditLogEntry }
  | { type: 'ADD_TRANSACTION'; payload: Transaction }
  | { type: 'UPDATE_TRANSACTION'; payload: Transaction }
  | { type: 'ADD_MULTIPLE_TRANSACTIONS'; payload: Transaction[] }
  | { type: 'DELETE_TRANSACTION'; payload: string }
  | { type: 'UPDATE_TREASURY_ACCOUNT'; payload: TreasuryAccount }
  | { type: 'ADD_TREASURY_ACCOUNT'; payload: TreasuryAccount }
  | { type: 'ADD_EMPLOYEE'; payload: Employee }
  | { type: 'UPDATE_EMPLOYEE'; payload: Employee }
  | { type: 'DELETE_EMPLOYEE'; payload: string }
  | { type: 'ADD_ATTENDANCE'; payload: AttendanceRecord }
  | { type: 'UPDATE_ATTENDANCE'; payload: AttendanceRecord }
  | { type: 'DELETE_ATTENDANCE'; payload: string }
  | { type: 'ADD_PAYROLL'; payload: PayrollRecord }
  | { type: 'UPDATE_PAYROLL'; payload: PayrollRecord }
  | { type: 'ADD_EMPLOYEE_ADVANCE'; payload: EmployeeAdvance }
  | { type: 'UPDATE_EMPLOYEE_ADVANCE'; payload: EmployeeAdvance }
  | { type: 'DELETE_EMPLOYEE_ADVANCE'; payload: string }
  | { type: 'ADD_INSTALLMENT'; payload: Installment }
  | { type: 'UPDATE_INSTALLMENT'; payload: Installment }
  | { type: 'ADD_FIXED_ASSET'; payload: FixedAsset }
  | { type: 'UPDATE_FIXED_ASSET'; payload: FixedAsset }
  | { type: 'DELETE_FIXED_ASSET'; payload: string }
  | { type: 'UPDATE_COMPANY'; payload: CompanySettings }
  | { type: 'UPDATE_INVOICE_DESIGN'; payload: InvoiceDesign }
  | { type: 'ADD_NOTIFICATION'; payload: AppNotification }
  | { type: 'MARK_NOTIFICATION_READ'; payload: string }
  | { type: 'UPDATE_USER'; payload: User }
  | { type: 'ADD_USER'; payload: User }
  | { type: 'DELETE_USER'; payload: string }
  | { type: 'SET_SECTOR_PROFILE'; payload: SectorProfile }
  | { type: 'ADD_JOURNAL_ENTRY'; payload: JournalEntry }
  | { type: 'ADD_MAINTENANCE_RECEIPT'; payload: MaintenanceReceipt }
  | { type: 'UPDATE_MAINTENANCE_STATUS'; payload: { id: string; status: MaintenanceStatus; finalCost?: number; collectBalance?: boolean; payCommission?: boolean; paymentMethod?: PaymentMethod } }
  | { type: 'ADD_CUSTOMER_TRANSACTION'; payload: CustomerTransaction }
  | { type: 'SET_TEAM_LICENSE_KEY'; payload: string | undefined }
  | { type: 'ADD_WAREHOUSE'; payload: Warehouse }
  | { type: 'UPDATE_WAREHOUSE'; payload: Warehouse }
  | { type: 'DELETE_WAREHOUSE'; payload: string }
  | { type: 'SET_WAREHOUSE_MEMBERSHIPS'; payload: WarehouseMembership[] }
  | { type: 'CREATE_STOCK_TRANSFER'; payload: Omit<StockTransfer, 'id' | 'transferNumber' | 'createdAt' | 'status'> }
  | { type: 'UPDATE_STOCK_TRANSFER'; payload: { transferId: string; operation: 'approve' | 'dispatch' | 'receive' | 'cancel'; received?: Array<{ itemId: string; quantity: number }>; actorName?: string } }
  | { type: 'CREATE_STOCK_COUNT'; payload: Omit<StockCount, 'id' | 'countNumber' | 'createdAt' | 'status'> }
  | { type: 'UPDATE_STOCK_COUNT'; payload: { countId: string; operation: 'approve' | 'post' | 'cancel' | 'recount' | 'reconcile'; lines?: Array<{ itemId: string; countedQuantity: number; reason?: string }>; reason?: string; notes?: string; actorName?: string } }
  | { type: 'UPDATE_CUSTOM_UNITS'; payload: NonNullable<CompanySettings['customUnits']> }
  | { type: 'TREASURY_PARTY_VOUCHER'; payload: Parameters<typeof postPartyVoucher>[1] }
  | { type: 'TREASURY_EQUITY_VOUCHER'; payload: Parameters<typeof postEquityVoucher>[1] }
  | { type: 'TREASURY_TRANSFER'; payload: Parameters<typeof transferTreasuryFunds>[1] }
  | { type: 'TREASURY_CREATE_ACCOUNT'; payload: { account: TreasuryAccount; createdBy: string } }
  | { type: 'TREASURY_CLOSE_SHIFT'; payload: Parameters<typeof closeTreasuryShift>[1] }
  | { type: 'TREASURY_REOPEN_SHIFT'; payload: Omit<Parameters<typeof reopenTreasuryShift>[1], 'authorized'> & { authorized?: boolean } }
  | { type: 'CASH_AUDIT'; payload: AuditCashParams }
  | { type: 'ADD_BRANCH'; payload: Branch }
  | { type: 'UPDATE_BRANCH'; payload: Branch }
  | { type: 'DELETE_BRANCH'; payload: string }
  | { type: 'RESET_DEMO' };

// ─── State Shape ───────────────────────────────────────────────

interface UIState {
  currentModule: ModuleId;
  salesView?: 'invoices';
  sidebarOpen: boolean;
  isLoading: boolean;
  toast: { message: string; type: 'success' | 'error' | 'warning' | 'info' } | null;
}

export interface AppContextState {
  data: AppState;
  ui: UIState;
}

// ─── Helpers ───────────────────────────────────────────────────

// إعادة حساب رصيد كل عميل من جميع المستندات (فواتير/مرتجعات/استبدال/تعديلات)
// القاعدة: الرصيد = Σ(إجمالي الفاتورة − المدفوع) + Σ(مرتجع) + Σ(استبدال) + Σ(تعديلات يدوية)
export function recalcCustomerBalances(data: AppState): AppState {
  const balances = new Map<string, number>();
  const add = (cid: string | null | undefined, amt: number) => {
    if (!cid) return;
    balances.set(cid, round2((balances.get(cid) ?? 0) + amt));
  };
  customerLedger(data).forEach(row => add(row.customerId, row.debit - row.credit));
  return {
    ...data,
    customers: data.customers.map(c => ({
      ...c,
      balance: round2(balances.get(c.id) ?? 0),
    })),
  };
}

function adjustItemStock(
  items: Item[],
  itemId: string,
  delta: number,
  allowNegative = false,
  warehouseId: string = MAIN_WAREHOUSE_ID,
  state?: Pick<AppState, 'stockTransfers'>,
): Item[] {
  return items.map(item => {
    if (item.id !== itemId) return item;
    const inTransit = state ? getItemInTransitQuantity(state, item.id) : 0;
    return adjustItemWarehouseStock(item, warehouseId, delta, {
      allowNegative,
      inTransitQuantity: inTransit,
    }).item;
  });
}

/** The valuation carried by an item; old backups predate averageCost. */
export function getInventoryUnitCost(item: Pick<Item, 'averageCost' | 'purchasePrice'>): number {
  const averageCost = Number(item.averageCost);
  return Number.isFinite(averageCost) && averageCost >= 0
    ? round2(averageCost)
    : round2(Math.max(0, Number(item.purchasePrice) || 0));
}

/**
 * Receive stock at a known landed unit cost using perpetual moving average.
 * Sales/issues only change quantity: the average of the remaining units is
 * unchanged.  This is deliberately centralised so all receipt paths use the
 * same valuation policy.
 */
export function applyWeightedAverageReceipt(
  items: Item[],
  itemId: string,
  quantity: number,
  unitCost: number,
  warehouseId: string = MAIN_WAREHOUSE_ID,
  state?: Pick<AppState, 'stockTransfers'>,
): Item[] {
  const receivedQuantity = roundStock(Math.max(0, Number(quantity) || 0));
  const receivedUnitCost = Math.max(0, Number(unitCost) || 0);
  if (!receivedQuantity) return items;
  return items.map(item => {
    if (item.id !== itemId) return item;
    const currentQty = Number(item.stockQuantity) || 0;
    const onHandForValuation = Math.max(0, currentQty);
    const inTransit = state ? getItemInTransitQuantity(state, item.id) : 0;
    const adjusted = adjustItemWarehouseStock(item, warehouseId, receivedQuantity, {
      allowNegative: true,
      inTransitQuantity: inTransit,
    });
    const denom = onHandForValuation + receivedQuantity;
    const averageCost = denom > 0
      ? round2(((onHandForValuation * getInventoryUnitCost(item)) + (receivedQuantity * receivedUnitCost)) / denom)
      : getInventoryUnitCost(item);
    return {
      ...adjusted.item,
      averageCost,
      ...(receivedUnitCost > 0 ? { purchasePrice: receivedUnitCost } : {}),
    };
  });
}

function reversePurchaseStockAndCost(
  items: Item[],
  purchase: PurchaseInvoice,
  landedCosts: Map<string, number>,
  allowNegative = false,
  warehouseId: string = MAIN_WAREHOUSE_ID,
  state?: Pick<AppState, 'stockTransfers'>,
): Item[] {
  const reversedQtyByItem = new Map<string, number>();
  purchase.items.forEach(line => {
    reversedQtyByItem.set(line.itemId, roundStock((reversedQtyByItem.get(line.itemId) || 0) + line.quantity));
  });
  return items.map(item => {
    const revQty = reversedQtyByItem.get(item.id);
    if (!revQty) return item;
    const currentQty = Number(item.stockQuantity) || 0;
    const currentAvg = getInventoryUnitCost(item);
    const snapshot = purchase.previousAverageCosts?.[item.id];
    const inTransit = state ? getItemInTransitQuantity(state, item.id) : 0;
    const adjusted = adjustItemWarehouseStock(item, warehouseId, -revQty, {
      allowNegative,
      inTransitQuantity: inTransit,
    });
    const nextQty = adjusted.nextGlobalQty;
    let nextAvg = currentAvg;
    if (snapshot && roundStock(currentQty - revQty) === roundStock(snapshot.quantity)) {
      nextAvg = snapshot.averageCost;
    } else if (nextQty > 0) {
      const revUnitCost = landedCosts.get(item.id) ?? currentAvg;
      const computed = round2(((currentQty * currentAvg) - (revQty * revUnitCost)) / nextQty);
      if (Number.isFinite(computed) && computed >= 0) nextAvg = computed;
    } else if (snapshot) {
      nextAvg = snapshot.averageCost;
    }
    return {
      ...adjusted.item,
      averageCost: nextAvg,
    };
  });
}

function tenderJournalLines(tenders: TenderAllocation[] | undefined, side: 'debit' | 'credit', memo: string): JournalLine[] {
  return (tenders || [])
    .filter(tender => tender.accountId && round2(tender.amount) > 0)
    .map(tender => ({
      accountId: tender.accountId!,
      accountName: tender.accountName || 'Treasury Account',
      debit: side === 'debit' ? round2(tender.amount) : 0,
      credit: side === 'credit' ? round2(tender.amount) : 0,
      memo,
    }));
}

class JournalRejected extends Error {}

function requiredJournal(data: AppState, input: JournalPostingInput): AppState {
  try {
    const lines = input.lines.filter(line => line.debit !== 0 || line.credit !== 0);
    return postJournalEntry(data, { ...input, lines }).updatedState;
  } catch (error) {
    throw new JournalRejected('Journal rejected', { cause: error });
  }
}

/** Allocate freight and other invoice-level costs across received lines by value, net of recoverable input VAT. */
export function purchaseLandedUnitCosts(invoice: PurchaseInvoice): Map<string, number> {
  const merchandiseTotal = invoice.items.reduce((sum, item) => sum + Math.max(0, item.total), 0);
  const invoiceLevelCost = Math.max(0, invoice.shippingCost)
    + (invoice.extraCharges || []).reduce((sum, charge) => sum + Math.max(0, Number(charge.amount) || 0), 0);
  const recoverableVat = Math.max(0, Number(invoice.taxAmount) || 0);
  const netMerchandiseTotal = recoverableVat > 0 && invoice.pricesIncludeVat
    ? Math.max(0, round2(invoice.total - recoverableVat - invoiceLevelCost))
    : merchandiseTotal;
  const merchScale = merchandiseTotal > 0 ? netMerchandiseTotal / merchandiseTotal : 1;
  const costs = new Map<string, { quantity: number; value: number }>();
  invoice.items.forEach(item => {
    const current = costs.get(item.itemId) || { quantity: 0, value: 0 };
    const netItemTotal = round2(Math.max(0, item.total) * merchScale);
    const share = merchandiseTotal > 0 ? invoiceLevelCost * (Math.max(0, item.total) / merchandiseTotal) : 0;
    costs.set(item.itemId, {
      quantity: current.quantity + item.quantity,
      value: current.value + netItemTotal + share,
    });
  });
  return new Map([...costs].map(([itemId, value]) => [itemId, value.quantity > 0 ? round2(value.value / value.quantity) : 0]));
}

/** Financial and master-data history must keep a resolvable party. */
export function hasCustomerReferences(data: AppState, customerId: string): boolean {
  const customer = data.customers.find(candidate => candidate.id === customerId);
  return Boolean(customer?.loyalty?.transactions.length || customer?.giftCardBalance || customer?.storeCreditBalance)
    || data.salesInvoices.some(invoice => invoice.customerId === customerId)
    || (data.returns || []).some(invoice => invoice.customerId === customerId)
    || (data.exchanges || []).some(invoice => invoice.customerId === customerId)
    || (data.customerAdjustments || []).some(adjustment => adjustment.customerId === customerId)
    || (data.creditDebitNotes || []).some(note => note.partyType === 'customer' && note.partyId === customerId)
    || (data.customerTransactions || []).some(transaction => transaction.customerId === customerId);
}

export function hasSupplierReferences(data: AppState, supplierId: string): boolean {
  return data.purchaseInvoices.some(invoice => invoice.supplierId === supplierId)
    || data.items.some(item => item.supplierId === supplierId)
    || (data.creditDebitNotes || []).some(note => note.partyType === 'supplier' && note.partyId === supplierId);
}

/** A product code in a historical document must continue resolving forever. */
export function hasItemReferences(data: AppState, itemId: string): boolean {
  const hasLine = (lines: Array<{ itemId: string }> | undefined) => (lines || []).some(line => line.itemId === itemId);
  return data.salesInvoices.some(invoice => hasLine(invoice.items))
    || data.purchaseInvoices.some(invoice => hasLine(invoice.items))
    || (data.returns || []).some(invoice => hasLine(invoice.items))
    || (data.exchanges || []).some(invoice => hasLine(invoice.returnedItems) || hasLine(invoice.newItems));
}

/** Keep payroll, attendance, and advance records resolvable to their employee card. */
export function hasEmployeeReferences(data: AppState, employeeId: string): boolean {
  return data.attendanceRecords.some(record => record.employeeId === employeeId)
    || data.payrollRecords.some(record => record.employeeId === employeeId)
    || data.employeeAdvances.some(record => record.employeeId === employeeId);
}

/**
 * Persist the cost known at posting time on each sale line. Reports must never
 * recalculate an old sale using the item's current purchase price.
 */
export function snapshotSaleCosts(data: AppState, invoice: SaleInvoice, previous?: SaleInvoice): SaleInvoice {
  const currentCostByItem = new Map(data.items.map(item => [item.id, item.costRedacted ? undefined : getInventoryUnitCost(item)]));
  const pending = previous?.costPending || invoice.items.some(item => currentCostByItem.get(item.itemId) === undefined);
  const previousCostByItem = new Map((previous?.items || []).map(item => [item.itemId, item.unitCost]));
  return {
    ...invoice,
    businessDate: previous ? previous.businessDate : invoice.businessDate || businessDay(data, invoice.postedAt || invoice.createdAt, invoice.branchId),
    costPending: Boolean(pending),
    items: invoice.items.map(item => ({
      ...item,
      unitCost: pending ? undefined : previous ? previousCostByItem.get(item.itemId) : currentCostByItem.get(item.itemId),
    })),
  };
}

/**
 * Never trust a return payload just because the UI already validated it. AI,
 * imports, and future sync handlers can dispatch actions directly. This keeps a
 * return within the quantities actually sold after earlier returns/exchanges.
 */
export function normalizeReturnInvoice(data: AppState, input: ReturnInvoice): ReturnInvoice {
  const original = input.originalInvoiceId ? data.salesInvoices.find(invoice => invoice.id === input.originalInvoiceId) : undefined;
  const requested = input.items.filter(item => Number.isFinite(item.quantity) && item.quantity > 0);
  if (!original) {
    const items = requested.map(item => ({ ...item, quantity: Math.max(0, item.quantity), total: round2(Math.max(0, item.total)) }));
    const total = round2(items.reduce((sum, item) => sum + item.total, 0));
    return { ...input, items, total, refund: round2(Math.max(0, Math.min(total, input.refund || 0))), refundTenders: [] };
  }
  if (documentStatus(original) !== 'posted') return { ...input, items: [], total: 0, refund: 0, refundTenders: [] };

  const sold = new Map<string, { quantity: number; total: number; discount: number; unitPrice: number; itemName: string; unitCost?: number }>();
  original.items.forEach(item => {
    const current = sold.get(item.itemId) || { quantity: 0, total: 0, discount: 0, unitPrice: item.unitPrice, itemName: item.itemName, unitCost: item.unitCost };
    sold.set(item.itemId, {
      quantity: current.quantity + item.quantity,
      total: current.total + item.total,
      discount: current.discount + item.discount,
      unitPrice: item.unitPrice,
      itemName: item.itemName,
      unitCost: item.unitCost,
    });
  });
  allocatePromotionToReturnSources(original, sold);
  const used = new Map<string, number>();
  const usedTotals = new Map<string, number>();
  const usedDiscounts = new Map<string, number>();
  let prevReturnedTax = 0;
  [...(data.returns || []), ...(data.exchanges || [])]
    .filter(document => document.originalInvoiceId === original.id)
    .forEach(document => {
      const rows = 'items' in document ? document.items : document.returnedItems;
      rows.forEach(item => {
        used.set(item.itemId, round2((used.get(item.itemId) || 0) + item.quantity));
        usedTotals.set(item.itemId, round2((usedTotals.get(item.itemId) || 0) + (item.total || 0)));
        usedDiscounts.set(item.itemId, round2((usedDiscounts.get(item.itemId) || 0) + (item.discount || 0)));
      });
      const docTax = 'taxAmount' in document ? document.taxAmount : 'returnedTaxAmount' in document ? document.returnedTaxAmount : 0;
      prevReturnedTax = round2(prevReturnedTax + Math.max(0, Number(docTax) || 0));
    });

  const items: SaleItem[] = [];
  requested.forEach(requestedItem => {
    const source = sold.get(requestedItem.itemId);
    if (!source || source.quantity <= 0) return;
    const prevQty = used.get(requestedItem.itemId) || 0;
    const available = Math.max(0, round2(source.quantity - prevQty));
    const quantity = Math.min(available, requestedItem.quantity);
    if (quantity <= 0) return;
    const prevTotal = usedTotals.get(requestedItem.itemId) || 0;
    const prevDiscount = usedDiscounts.get(requestedItem.itemId) || 0;
    const isFinalForItem = round2(prevQty + quantity) >= round2(source.quantity);
    const lineDiscount = isFinalForItem
      ? round2(Math.max(0, source.discount - prevDiscount))
      : round2((source.discount / source.quantity) * quantity);
    const lineTotal = isFinalForItem
      ? round2(Math.max(0, source.total - prevTotal))
      : round2((source.total / source.quantity) * quantity);
    used.set(requestedItem.itemId, round2(prevQty + quantity));
    usedTotals.set(requestedItem.itemId, round2(prevTotal + lineTotal));
    usedDiscounts.set(requestedItem.itemId, round2(prevDiscount + lineDiscount));
    items.push({
      ...requestedItem,
      itemName: source.itemName,
      unitPrice: source.unitPrice,
      quantity,
      discount: lineDiscount,
      total: lineTotal,
      unitCost: source.unitCost,
    });
  });
  const merchandiseTotal = round2(items.reduce((sum, item) => sum + item.total, 0));
  const origMerchTotal = round2(Math.max(0, original.items.reduce((sum, item) => sum + item.total, 0) - ((original.loyaltyDiscount || 0) + (original.couponDiscount || 0))));
  const origTax = round2(Math.max(0, Number(original.taxAmount) || 0));
  const totalOrigQty = round2(Array.from(sold.values()).reduce((sum, entry) => sum + entry.quantity, 0));
  const totalUsedQtyAfter = round2(Array.from(used.values()).reduce((sum, q) => sum + q, 0));
  const remainingOrigTax = round2(Math.max(0, origTax - prevReturnedTax));
  const isFinalInvoiceReturn = totalOrigQty > 0 && totalUsedQtyAfter >= totalOrigQty;
  const taxAmount = origTax > 0 && origMerchTotal > 0
    ? (isFinalInvoiceReturn
        ? remainingOrigTax
        : round2(Math.min(remainingOrigTax, origTax * (merchandiseTotal / origMerchTotal))))
    : 0;
  const total = origTax > 0 && !original.pricesIncludeVat
    ? round2(merchandiseTotal + taxAmount)
    : merchandiseTotal;
  const availableCash = cashAvailableForSale(data, original);
  const refund = round2(Math.max(0, Math.min(total, availableCash, input.refund || 0)));
  return { ...input, customerId: original.customerId, customerName: original.customerName, items, total, taxAmount, refund, refundTenders: allocateSaleRefundTenders(data, original, refund) };
}

/** Applies the same inventory and money invariants to exchanges before posting them. */
export function normalizeExchangeInvoice(
  data: AppState,
  input: ExchangeInvoice,
  returnWarehouseId: string = MAIN_WAREHOUSE_ID,
  replacementWarehouseId: string = returnWarehouseId,
): ExchangeInvoice {
  const original = input.originalInvoiceId ? data.salesInvoices.find(invoice => invoice.id === input.originalInvoiceId) : undefined;
  if (original && documentStatus(original) !== 'posted') return { ...input, returnedItems: [], newItems: [], returnedTotal: 0, newTotal: 0, priceDifference: 0, paid: 0, tenders: [] };
  const sold = new Map<string, { quantity: number; total: number; discount: number; unitPrice: number; itemName: string; unitCost?: number }>();
  original?.items.forEach(item => {
    const current = sold.get(item.itemId) || { quantity: 0, total: 0, discount: 0, unitPrice: item.unitPrice, itemName: item.itemName, unitCost: item.unitCost };
    sold.set(item.itemId, { quantity: current.quantity + item.quantity, total: current.total + item.total, discount: current.discount + item.discount, unitPrice: item.unitPrice, itemName: item.itemName, unitCost: item.unitCost });
  });
  if (original) allocatePromotionToReturnSources(original, sold);
  const used = new Map<string, number>();
  const usedTotals = new Map<string, number>();
  const usedDiscounts = new Map<string, number>();
  let prevReturnedTax = 0;
  if (original) {
    [...(data.returns || []), ...(data.exchanges || [])]
      .filter(document => document.originalInvoiceId === original.id)
      .forEach(document => {
        const rows = 'items' in document ? document.items : document.returnedItems;
        rows.forEach(item => {
          used.set(item.itemId, round2((used.get(item.itemId) || 0) + item.quantity));
          usedTotals.set(item.itemId, round2((usedTotals.get(item.itemId) || 0) + (item.total || 0)));
          usedDiscounts.set(item.itemId, round2((usedDiscounts.get(item.itemId) || 0) + (item.discount || 0)));
        });
        const docTax = 'taxAmount' in document ? document.taxAmount : 'returnedTaxAmount' in document ? document.returnedTaxAmount : 0;
        prevReturnedTax = round2(prevReturnedTax + Math.max(0, Number(docTax) || 0));
      });
  }
  const returnedItems: SaleItem[] = [];
  input.returnedItems.filter(item => Number.isFinite(item.quantity) && item.quantity > 0).forEach(requested => {
    const source = sold.get(requested.itemId);
    if (!source || source.quantity <= 0) return;
    const prevQty = used.get(requested.itemId) || 0;
    const available = Math.max(0, round2(source.quantity - prevQty));
    const quantity = Math.min(available, requested.quantity);
    if (quantity <= 0) return;
    const prevTotal = usedTotals.get(requested.itemId) || 0;
    const prevDiscount = usedDiscounts.get(requested.itemId) || 0;
    const isFinalForItem = round2(prevQty + quantity) >= round2(source.quantity);
    const lineDiscount = isFinalForItem
      ? round2(Math.max(0, source.discount - prevDiscount))
      : round2((source.discount / source.quantity) * quantity);
    const lineTotal = isFinalForItem
      ? round2(Math.max(0, source.total - prevTotal))
      : round2((source.total / source.quantity) * quantity);
    used.set(requested.itemId, round2(prevQty + quantity));
    usedTotals.set(requested.itemId, round2(prevTotal + lineTotal));
    usedDiscounts.set(requested.itemId, round2(prevDiscount + lineDiscount));
    returnedItems.push({
      ...requested, itemName: source.itemName, unitPrice: source.unitPrice, quantity,
      discount: lineDiscount,
      total: lineTotal,
      unitCost: source.unitCost,
    });
  });

  // Returned stock is available immediately for the replacement part of the same exchange
  // ONLY when returning into the same warehouse that supplies the replacement.
  const availableStock = new Map(
    data.items.map(item => [
      item.id,
      getItemWarehouseQuantity(item, replacementWarehouseId, getItemInTransitQuantity(data, item.id)),
    ]),
  );
  if (returnWarehouseId === replacementWarehouseId) {
    returnedItems.forEach(item => availableStock.set(item.itemId, roundStock((availableStock.get(item.itemId) || 0) + item.quantity)));
  }
  const newItems: SaleItem[] = [];
  input.newItems.filter(item => Number.isFinite(item.quantity) && item.quantity > 0).forEach(requested => {
    const stock = availableStock.get(requested.itemId);
    if (stock === undefined) return;
    const quantity = data.sectorProfile?.allowNegativeStock ? roundStock(requested.quantity) : Math.min(Math.max(0, stock), roundStock(requested.quantity));
    if (quantity <= 0) return;
    availableStock.set(requested.itemId, roundStock(stock - quantity));
    const unitPrice = Math.max(0, requested.unitPrice || 0);
    const discount = Math.min(Math.max(0, requested.discount || 0), unitPrice * quantity);
    // An exchange is a sale of the replacement line. Freeze its cost at the
    // moment it is posted, exactly like a normal sale, so later receipts do
    // not rewrite historical COGS.
    const replacement = data.items.find(item => item.id === requested.itemId);
    if (!replacement) return;
    newItems.push({ ...requested, quantity, unitPrice, unitCost: replacement.costRedacted ? undefined : getInventoryUnitCost(replacement), discount: round2(discount), total: round2(unitPrice * quantity - discount) });
  });

  const returnedMerchTotal = round2(returnedItems.reduce((sum, item) => sum + item.total, 0));
  const origMerchTotal = original
    ? round2(Math.max(0, original.items.reduce((sum, item) => sum + item.total, 0) - ((original.loyaltyDiscount || 0) + (original.couponDiscount || 0))))
    : 0;
  const origTax = round2(Math.max(0, Number(original?.taxAmount) || 0));
  const totalOrigQty = round2(Array.from(sold.values()).reduce((sum, entry) => sum + entry.quantity, 0));
  const totalUsedQtyAfter = round2(Array.from(used.values()).reduce((sum, q) => sum + q, 0));
  const remainingOrigTax = round2(Math.max(0, origTax - prevReturnedTax));
  const isFinalInvoiceReturn = totalOrigQty > 0 && totalUsedQtyAfter >= totalOrigQty;
  const returnedTaxAmount = origTax > 0 && origMerchTotal > 0
    ? (isFinalInvoiceReturn
        ? remainingOrigTax
        : round2(Math.min(remainingOrigTax, origTax * (returnedMerchTotal / origMerchTotal))))
    : 0;
  const returnedTotal = origTax > 0 && !original?.pricesIncludeVat
    ? round2(returnedMerchTotal + returnedTaxAmount)
    : returnedMerchTotal;

  let newTotal = round2(newItems.reduce((sum, item) => sum + item.total, 0));
  let newTaxAmount = 0;
  const shouldTaxNew = Boolean(
    input.newTaxAmount !== undefined
    || (original && (original.taxRate !== undefined || (original.taxAmount || 0) > 0)),
  );
  if (shouldTaxNew && newItems.length > 0) {
    const taxRes = computeInvoiceTax({
      lines: newItems.map(it => ({ itemId: it.itemId, quantity: it.quantity, unitPrice: it.unitPrice, discount: it.discount })),
      items: data.items,
      defaultTaxRate: original?.taxRate !== undefined ? Math.max(0, Number(original.taxRate) || 0) : (data.company?.vatRate ?? 0.14),
      pricesIncludeVat: original?.pricesIncludeVat ?? data.company?.pricesIncludeVat ?? false,
      invoiceDiscount: 0,
    });
    newTaxAmount = taxRes.taxAmount;
    newTotal = taxRes.totalInclTax;
  }

  const priceDifference = round2(newTotal - returnedTotal);
  const rawPaidInput = Number(input.paid) || 0;
  const paid = priceDifference < 0
    ? round2(Math.max(-Math.min(Math.abs(priceDifference), original ? cashAvailableForSale(data, original) : 0), Math.min(0, rawPaidInput)))
    : round2(Math.min(Math.max(0, rawPaidInput), priceDifference));
  const branchId = resolveDocumentBranch(data, input.branchId, input.createdById);
  const refundTenders = paid < 0 && original
    ? allocateSaleRefundTenders(data, original, Math.abs(paid))
    : paid > 0
      ? (normalizeTenders(data, input.tenders, paid, input.paymentMethod || 'cash', branchId || undefined, input.createdBy) || [])
      : [];
  const effectivePaid = paid > 0 && refundTenders.length === 0 ? 0 : paid;
  return { ...input, ...(original ? { customerId: original.customerId, customerName: original.customerName } : {}), returnedItems, newItems, returnedTotal, newTotal, returnedTaxAmount, newTaxAmount, priceDifference, paid: effectivePaid, tenders: refundTenders };
}

function allocatePromotionToReturnSources(sale: SaleInvoice, sources: Map<string, { total: number; discount: number }>): void {
  const merchandise = sale.items.reduce((sum, item) => sum + item.total, 0);
  const promotion = (sale.loyaltyDiscount || 0) + (sale.couponDiscount || 0);
  if (merchandise <= 0 || promotion <= 0) return;
  const effectivePromo = round2(Math.min(merchandise, promotion));
  let remainingPromo = effectivePromo;
  const entries = Array.from(sources.values());
  entries.forEach((source, idx) => {
    const disc = idx === entries.length - 1
      ? round2(Math.min(source.total, Math.max(0, remainingPromo)))
      : round2(Math.min(source.total, effectivePromo * (source.total / merchandise)));
    source.total = round2(source.total - disc);
    source.discount = round2(source.discount + disc);
    remainingPromo = round2(remainingPromo - disc);
  });
}

/**
 * Historical invoices have one payment method but no allocation rows.  Adapt
 * them in-memory to one immutable source row so old backups remain readable
 * while all new refunds are still tied to a concrete account.
 */
function saleCollectionTenders(data: AppState, original: SaleInvoice): TenderAllocation[] {
  if (original.tenders?.length) return original.tenders.filter(tender => tender.amount > 0 && !tender.reversesTenderId);
  if (!(original.paid > 0)) return [];
  const account = defaultTenderAccount(data, original.paymentMethod);
  if (!account) return [];
  return [{ id: `legacy-${original.id}`, accountId: account.id, accountName: account.name, method: original.paymentMethod, amount: round2(original.paid), createdAt: original.createdAt, createdBy: original.createdBy }];
}

/** Pre-allocation purchase documents used the cash account for their payment. */
function purchasePaymentTenders(data: AppState, original: PurchaseInvoice): TenderAllocation[] {
  if (original.tenders?.length) return original.tenders.filter(tender => tender.amount > 0 && !tender.reversesTenderId);
  if (!(original.paid > 0)) return [];
  const account = defaultTenderAccount(data, 'cash');
  if (!account) return [];
  return [{ id: `legacy-${original.id}`, accountId: account.id, accountName: account.name, method: 'cash', amount: round2(original.paid), createdAt: original.createdAt, createdBy: original.createdBy }];
}

/** Return/exchange refund rows already consumed from their exact source rows. */
function refundedBySourceTender(data: AppState, original: SaleInvoice): Map<string, number> {
  const used = new Map<string, number>();
  const add = (rows: TenderAllocation[] | undefined) => (rows || []).forEach(row => {
    if (row.reversesTenderId && row.amount > 0) used.set(row.reversesTenderId, round2((used.get(row.reversesTenderId) || 0) + row.amount));
  });
  (data.returns || []).filter(invoice => invoice.originalInvoiceId === original.id).forEach(invoice => add(invoice.refundTenders));
  (data.exchanges || []).filter(invoice => invoice.originalInvoiceId === original.id && invoice.paid < 0).forEach(invoice => add(invoice.tenders));
  return used;
}

/**
 * Refunds are a deterministic, append-only reversal of the original tender
 * rows.  They are never routed through a generic safe merely because the UI
 * only knows the invoice-level payment method.
 */
function allocateSaleRefundTenders(data: AppState, original: SaleInvoice, requested: number): TenderAllocation[] {
  let remaining = round2(Math.max(0, requested));
  const alreadyRefunded = refundedBySourceTender(data, original);
  const now = new Date().toISOString();
  const rows: TenderAllocation[] = [];
  for (const source of saleCollectionTenders(data, original)) {
    if (!source.accountId || remaining <= 0) continue;
    const available = round2(Math.max(0, source.amount - (alreadyRefunded.get(source.id) || 0)));
    const amount = round2(Math.min(available, remaining));
    if (amount <= 0) continue;
    rows.push({ id: generateId('tnd'), accountId: source.accountId, accountName: source.accountName, method: source.method, amount, createdAt: now, createdBy: 'System', reversesTenderId: source.id });
    remaining = round2(remaining - amount);
  }
  return rows;
}

/**
 * A closed shift is a hard accounting boundary.  The UI uses the same rule,
 * but reducers also enforce it so a stale screen, a sync replay, or a direct
 * dispatch cannot create a post-close treasury movement.
 */
function treasuryAccountIsOpen(data: AppState, account: TreasuryAccount | undefined): boolean {
  return !account || (account.isActive && !isTreasuryAccountLocked(data, account.id));
}

function hasBranchAccess(data: AppState, branchId: string, actorId?: string): boolean {
  const memberships = data.branchMemberships || [];
  // A legacy local-only backup has no membership catalogue.  Do not lock it
  // out merely by adding branch-aware code; once memberships exist, identity
  // is mandatory and the reducer enforces the selected branch.
  if (!memberships.length) return true;
  return Boolean(actorId && memberships.some(member => member.branchId === branchId && member.userId === actorId && member.isActive));
}

function resolveDocumentBranch(data: AppState, requested?: string, actorId?: string): string | undefined | null {
  // No branch setup is a supported legacy single-store installation. Once it is
  // enabled, documents must use exactly the active branch and a real branch id.
  if (!data.activeBranchId && !(data.branches || []).length) return requested;
  const branchId = requested || data.activeBranchId;
  if (!branchId || (data.activeBranchId && branchId !== data.activeBranchId)) return null;
  return data.branches?.some(branch => branch.id === branchId && branch.isActive) && hasBranchAccess(data, branchId, actorId) ? branchId : null;
}

/** An action must be authorized against the persisted document branch, not a
 * branch value supplied by the action itself. */
function canAccessExistingDocumentBranch(data: AppState, branchId: string | undefined, actorId?: string): boolean {
  return resolveDocumentBranch(data, branchId, actorId) !== null;
}

function defaultTenderAccount(data: AppState, method: PaymentMethod): TreasuryAccount | undefined {
  const type = ({ cash: 'safe', card: 'bank', wallet: 'wallet' } as Partial<Record<PaymentMethod, TreasuryAccount['type']>>)[method];
  return type ? data.treasuryAccounts.find(account => account.type === type && account.isActive && (!data.activeBranchId || !account.branchId || account.branchId === data.activeBranchId)) : undefined;
}

/** Validate and freeze tender evidence before a document enters the reducer. */
function normalizeTenders(
  data: AppState,
  input: TenderAllocation[] | undefined,
  paid: number,
  method: PaymentMethod,
  branchId: string | undefined,
  createdBy: string,
): TenderAllocation[] | null {
  const fallbackMethod = method === 'credit' || method === 'installment' ? 'cash' : method;
  const requested = input?.length
    ? input
    : paid > 0 ? [{ id: generateId('tnd'), accountId: defaultTenderAccount(data, fallbackMethod)?.id || null, accountName: '', method: fallbackMethod, amount: paid, createdAt: new Date().toISOString(), createdBy }] : [];
  const normalized: TenderAllocation[] = [];
  const ids = new Set<string>();
  for (const tender of requested) {
    const amount = round2(Number(tender.amount));
    if (!Number.isFinite(amount) || amount <= 0 || tender.method === 'credit' || tender.method === 'installment') return null;
    const account = data.treasuryAccounts.find(candidate => candidate.id === tender.accountId);
    if (!account || !account.isActive || (branchId && account.branchId && account.branchId !== branchId) || ids.has(tender.id)) return null;
    ids.add(tender.id);
    normalized.push({
      id: tender.id || generateId('tnd'), accountId: account.id, accountName: account.name,
      method: tender.method, amount, createdAt: tender.createdAt || new Date().toISOString(),
      createdBy: tender.createdBy || createdBy || 'System', reversesTenderId: tender.reversesTenderId,
    });
  }
  const allocated = round2(normalized.reduce((sum, tender) => sum + tender.amount, 0));
  // A legacy UI may still submit the old rows while raising the paid total.
  // Preserve each old row and append a new, explicit default-account tender;
  // reductions/refunds never mutate or remove an allocation.
  if (allocated < round2(paid)) {
    const account = defaultTenderAccount(data, fallbackMethod);
    if (!account) return null;
    normalized.push({ id: generateId('tnd'), accountId: account.id, accountName: account.name, method: fallbackMethod, amount: round2(paid - allocated), createdAt: new Date().toISOString(), createdBy: createdBy || 'System' });
  }
  return round2(normalized.reduce((sum, tender) => sum + tender.amount, 0)) === round2(paid) ? normalized : null;
}

function financialAccountsAreOpen(data: AppState, tenders: TenderAllocation[] | undefined): boolean {
  return (tenders || []).every(tender => treasuryAccountIsOpen(data, data.treasuryAccounts.find(account => account.id === tender.accountId)));
}

export function cashAvailableForSale(data: AppState, original: SaleInvoice): number {
  if (documentStatus(original) === 'reversed') return 0;
  const source = saleCollectionTenders(data, original);
  const refunded = refundedBySourceTender(data, original);
  return round2(source.reduce((sum, tender) => sum + Math.max(0, tender.amount - (refunded.get(tender.id) || 0)), 0));
}

function hasSufficientTreasuryBalance(accounts: TreasuryAccount[], deltas: Map<string, number>): boolean {
  for (const [accountId, delta] of deltas.entries()) {
    if (round2(delta) >= 0) continue;
    const acc = accounts.find(a => a.id === accountId);
    if (!acc || round2(acc.balance + delta) < 0) return false;
  }
  return true;
}

function tenderDeltasMap(tenders: TenderAllocation[] | undefined, sign: 1 | -1): Map<string, number> {
  const map = new Map<string, number>();
  for (const t of tenders || []) {
    if (!t.accountId) continue;
    map.set(t.accountId, round2((map.get(t.accountId) || 0) + sign * round2(t.amount)));
  }
  return map;
}

function counterAccountForTransaction(tr: Pick<Transaction, 'type'>): { id: string; name: string; nameAr: string; isOutflow: boolean } {
  const outflow = isTreasuryOutflow(tr.type);
  if (tr.type === 'opening_balance') return { id: 'acc-capital-equity', name: 'Owner Equity', nameAr: 'رأس المال', isOutflow: outflow };
  if (tr.type === 'loan') return { id: 'acc-loans-payable', name: 'Loans Payable', nameAr: 'قروض مستحقة', isOutflow: outflow };
  if (tr.type === 'drawing') return { id: 'acc-drawings-equity', name: 'Owner Drawings', nameAr: 'مسحوبات الشركاء', isOutflow: outflow };
  if (tr.type === 'transfer_in' || tr.type === 'transfer_out') return { id: 'acc-transfers', name: 'Inter-Account Transfers', nameAr: 'تحويلات بين الخزائن', isOutflow: outflow };
  if (tr.type === 'tax') return { id: 'acc-tax-expense', name: 'Tax Expense', nameAr: 'مصروفات ضريبية', isOutflow: outflow };
  if (outflow) return { id: 'acc-operating-expense', name: 'Operating Expenses', nameAr: 'مصروفات تشغيلية', isOutflow: outflow };
  return { id: 'acc-other-income', name: 'Other Operating Income', nameAr: 'إيرادات أخرى', isOutflow: outflow };
}

function hasPostedSaleDescendants(data: AppState, saleId: string): boolean {
  return (data.returns || []).some(document => document.originalInvoiceId === saleId)
    || (data.exchanges || []).some(document => document.originalInvoiceId === saleId);
}

/** Reversing a receipt after stock has moved downstream corrupts perpetual inventory. */
function hasPurchaseDownstreamDocuments(data: AppState, purchase: PurchaseInvoice): boolean {
  const purchasedItemIds = new Set(purchase.items.map(item => item.itemId));
  const overlaps = (lines: Array<{ itemId: string }>) => lines.some(line => purchasedItemIds.has(line.itemId));
  const afterPurchase = (createdAt: string) => new Date(createdAt).getTime() >= new Date(purchase.createdAt).getTime();
  return data.salesInvoices.some(sale => documentStatus(sale) === 'posted' && afterPurchase(sale.createdAt) && overlaps(sale.items))
    || (data.returns || []).some(document => afterPurchase(document.createdAt) && overlaps(document.items))
    || (data.exchanges || []).some(document => afterPurchase(document.createdAt) && (overlaps(document.returnedItems) || overlaps(document.newItems)));
}

// ─── Reducer ───────────────────────────────────────────────────

function isAutomaticSalePayment(transaction: Transaction, invoice: Pick<SaleInvoice, 'invoiceNumber'>): boolean {
  return transaction.category === 'Sales'
    && transaction.referenceNumber === invoice.invoiceNumber
    && transaction.description === `Sale ${invoice.invoiceNumber}`;
}

function isAutomaticPurchasePayment(transaction: Transaction, invoice: Pick<PurchaseInvoice, 'invoiceNumber' | 'supplierName'>): boolean {
  return transaction.category === 'Purchases'
    && transaction.referenceNumber === invoice.invoiceNumber
    && transaction.description === `Payment to ${invoice.supplierName} — PO ${invoice.invoiceNumber}`;
}

function isAutomaticAdvanceDisbursement(transaction: Transaction, advance: Pick<EmployeeAdvance, 'id' | 'employeeName'>): boolean {
  return transaction.category === 'Advances'
    && transaction.description === `Advance to ${advance.employeeName}`
    && (transaction.id === `tr-adv-disb-${advance.id}` || transaction.referenceNumber === advance.id);
}

function isAutomaticAdvanceRepayment(transaction: Transaction, advance: Pick<EmployeeAdvance, 'id' | 'employeeName'>): boolean {
  return transaction.category === 'Advances'
    && transaction.description === `Advance Repayment from ${advance.employeeName}`
    && (transaction.id === `tr-adv-rep-${advance.id}` || transaction.referenceNumber === advance.id);
}

function isAutomaticPayrollPayment(transaction: Transaction, payroll: Pick<PayrollRecord, 'id' | 'employeeName' | 'month' | 'year'>): boolean {
  return transaction.category === 'Salaries'
    && transaction.description === `Payroll for ${payroll.employeeName} (${payroll.month} ${payroll.year})`
    && (transaction.id === `tr-pay-${payroll.id}` || transaction.referenceNumber === payroll.id);
}

function isAutomaticReturnRefund(transaction: Transaction, invoice: Pick<ReturnInvoice, 'returnNumber'>): boolean {
  return transaction.category === 'Returns'
    && transaction.referenceNumber === invoice.returnNumber
    && transaction.description === `Return ${invoice.returnNumber}`;
}

function isAutomaticExchangePayment(transaction: Transaction, invoice: Pick<ExchangeInvoice, 'exchangeNumber'>): boolean {
  return transaction.category === 'Exchange'
    && transaction.referenceNumber === invoice.exchangeNumber
    && transaction.description === `Exchange ${invoice.exchangeNumber}`;
}

function isAutomaticCreditDebitNotePayment(transaction: Transaction, note: Pick<CreditDebitNote, 'number' | 'direction'>): boolean {
  return transaction.category === 'Notes'
    && transaction.referenceNumber === note.number
    && transaction.description === `${note.direction === 'credit' ? 'Credit Note' : 'Debit Note'} ${note.number}`;
}

/** Automatic transaction rows are projections of their source document, not standalone editable cash entries. */
export function isManagedFinancialTransaction(data: AppState, transaction: Transaction): boolean {
  return data.salesInvoices.some(invoice => isAutomaticSalePayment(transaction, invoice))
    || data.purchaseInvoices.some(invoice => isAutomaticPurchasePayment(transaction, invoice))
    || (data.returns || []).some(invoice => isAutomaticReturnRefund(transaction, invoice))
    || (data.exchanges || []).some(invoice => isAutomaticExchangePayment(transaction, invoice))
    || data.employeeAdvances.some(advance => isAutomaticAdvanceDisbursement(transaction, advance) || isAutomaticAdvanceRepayment(transaction, advance))
    || data.payrollRecords.some(payroll => isAutomaticPayrollPayment(transaction, payroll))
    || (data.creditDebitNotes || []).some(note => isAutomaticCreditDebitNotePayment(transaction, note));
}

function normalizeEmployeeAdvance(input: EmployeeAdvance): EmployeeAdvance {
  const amount = round2(Math.max(0, Number(input.amount) || 0));
  const repaidAmount = round2(Math.min(amount, Math.max(0, Number(input.repaidAmount) || 0)));
  const status: EmployeeAdvance['status'] = repaidAmount >= amount && amount > 0
    ? 'repaid'
    : repaidAmount > 0 ? 'partial' : 'pending';
  return { ...input, amount, repaidAmount, status };
}

const TREASURY_TRANSACTION_TYPES = new Set<Transaction['type']>([
  'income', 'expense', 'transfer_in', 'transfer_out', 'tax', 'cheque', 'loan', 'drawing', 'opening_balance',
]);
const TREASURY_ACCOUNT_TYPES = new Set<TreasuryAccount['type']>(['safe', 'bank', 'wallet']);

function normalizeTreasuryAccount(input: TreasuryAccount): TreasuryAccount | null {
  const name = input.name.trim().slice(0, 160);
  const nameAr = input.nameAr.trim().slice(0, 160);
  const balance = round2(Number(input.balance));
  if (!name || !nameAr || !TREASURY_ACCOUNT_TYPES.has(input.type) || !Number.isFinite(balance) || balance < 0) return null;
  return { ...input, name, nameAr, balance };
}

function normalizeTreasuryTransaction(data: AppState, input: Transaction): Transaction | null {
  const amount = round2(Number(input.amount));
  const account = data.treasuryAccounts.find(existing => existing.id === input.accountId);
  const branchId = resolveDocumentBranch(data, input.branchId, input.createdById);
  if (!account || branchId === null || (branchId && account.branchId && account.branchId !== branchId) || !Number.isFinite(amount) || amount <= 0 || !TREASURY_TRANSACTION_TYPES.has(input.type)) return null;
  // اسم الحساب مشتق من البطاقة الفعلية، لا من نص قادم من import أو مزامنة.
  return { ...input, amount, date: input.date || businessDay(data, input.createdAt, branchId), accountName: account.name, branchId: branchId || account.branchId };
}

function normalizePurchaseInvoice(data: AppState, input: PurchaseInvoice): PurchaseInvoice {
  const supplier = data.suppliers.find(candidate => candidate.id === input.supplierId);
  const items: PurchaseInvoice['items'] = [];
  for (const requested of input.items) {
    const source = data.items.find(item => item.id === requested.itemId);
    const quantity = Number(requested.quantity);
    if (!source || !Number.isFinite(quantity) || quantity <= 0) continue;
    const unitPrice = round6(Math.max(0, Number(requested.unitPrice) || 0));
    const lineGross = round2(unitPrice * quantity);
    const discount = round2(Math.min(lineGross, Math.max(0, Number(requested.discount) || 0)));
    items.push({ ...requested, itemName: source.name, quantity, unitPrice, discount, total: round2(lineGross - discount) });
  }
  const shippingCost = round2(Math.max(0, Number(input.shippingCost) || 0));
  const extraCharges = (input.extraCharges || []).flatMap(charge => {
    const amount = round2(Number(charge.amount));
    return Number.isFinite(amount) && amount > 0
      ? [{ ...charge, description: String(charge.description || '').slice(0, 300), amount }]
      : [];
  });
  const subtotal = round2(items.reduce((sum, item) => sum + round2(item.unitPrice * item.quantity), 0));
  const discount = round2(items.reduce((sum, item) => sum + item.discount, 0));
  const extraChargesSum = round2(extraCharges.reduce((sum, charge) => sum + charge.amount, 0));
  const hasTaxInput = input.taxRate !== undefined || input.pricesIncludeVat !== undefined || (input.taxAmount !== undefined && Number(input.taxAmount) > 0);
  const taxRate = hasTaxInput
    ? Math.max(0, Number(input.taxRate ?? data.company?.vatRate ?? 0.14) || 0)
    : 0;
  const pricesIncludeVat = Boolean(input.pricesIncludeVat ?? data.company?.pricesIncludeVat ?? false);
  const taxResult = hasTaxInput
    ? computeInvoiceTax({
        lines: items.map(item => ({ itemId: item.itemId, quantity: item.quantity, unitPrice: item.unitPrice, discount: item.discount })),
        items: data.items,
        defaultTaxRate: taxRate,
        pricesIncludeVat,
        invoiceDiscount: 0,
      })
    : null;
  const taxableAmount = taxResult ? taxResult.taxableAmount : round2(subtotal - discount);
  const taxAmount = taxResult ? taxResult.taxAmount : 0;
  const total = taxResult
    ? round2(taxResult.totalInclTax + shippingCost + extraChargesSum)
    : round2(subtotal - discount + shippingCost + extraChargesSum);
  const requestedPaid = round2(Math.min(total, Math.max(0, Number(input.paid) || 0)));
  const branchId = resolveDocumentBranch(data, input.branchId, input.createdById);
  const previous = data.purchaseInvoices.find(invoice => invoice.id === input.id);
  const tenderInput = previous && documentStatus(previous) === 'posted' && !previous.tenders?.length
    ? [...purchasePaymentTenders(data, previous), ...(input.tenders || [])]
    : input.tenders;
  const tenders = branchId === null ? null : normalizeTenders(data, tenderInput, requestedPaid, 'cash', branchId, input.createdBy);
  // An invalid injected tender/branch must never turn into a cash movement.
  const paid = tenders ? requestedPaid : 0;
  const remaining = round2(total - paid);
  const paymentStatus: PurchaseInvoice['paymentStatus'] = remaining <= 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid';
  return { ...input, lifecycleStatus: documentStatus(input), supplierId: supplier?.id || '', supplierName: supplier?.name || input.supplierName, items, subtotal, discount, shippingCost, extraCharges, ...(hasTaxInput ? { taxRate, taxableAmount, taxAmount, pricesIncludeVat } : {}), total, paid, remaining, paymentStatus, ...(branchId ? { branchId } : {}), tenders: tenders || [] };
}

function normalizeSaleInvoice(data: AppState, input: SaleInvoice, previous?: SaleInvoice, trustedActor?: User): SaleInvoice | null {
  const hadItemLines = input.items.length > 0;
  const branchId = resolveDocumentBranch(data, input.branchId, trustedActor?.id || input.createdById);
  if (branchId === null) return null;
  const actor = trustedActor ?? input.createdById;
  const warehouseId = previous && documentStatus(previous) === 'posted' && previous.warehouseId
    ? (input.warehouseId && input.warehouseId !== previous.warehouseId ? null : previous.warehouseId)
    : resolveDocumentWarehouse(data, input.warehouseId, actor, branchId || undefined);
  if (!warehouseId) return null;

  const availableStock = new Map(
    data.items.map(item => [
      item.id,
      getItemWarehouseQuantity(item, warehouseId, getItemInTransitQuantity(data, item.id)),
    ]),
  );
  // While editing, the old invoice is already deducted from inventory and is
  // therefore available to be put back before applying the replacement lines.
  if (previous && documentStatus(previous) === 'posted' && (previous.warehouseId || MAIN_WAREHOUSE_ID) === warehouseId) {
    previous.items.forEach(item => availableStock.set(item.itemId, roundStock((availableStock.get(item.itemId) || 0) + Math.max(0, Number(item.quantity) || 0))));
  }
  const allowNegativeStock = data.sectorProfile?.allowNegativeStock === true;
  const items: SaleItem[] = [];
  for (const requested of input.items) {
    const source = data.items.find(item => item.id === requested.itemId);
    if (!source || (!source.isActive && !previous?.items.some(item => item.itemId === source.id))) return null;
    const requestedQuantity = roundStock(Number(requested.quantity));
    if (!Number.isFinite(requestedQuantity) || requestedQuantity <= 0) return null;
    const stock = availableStock.get(source.id) ?? 0;
    if (!allowNegativeStock && requestedQuantity > roundStock(stock) + 1e-6) return null;
    const quantity = requestedQuantity;
    const unitPrice = round2(Math.max(0, Number(requested.unitPrice) || 0));
    const discount = round2(Math.min(unitPrice * quantity, Math.max(0, Number(requested.discount) || 0)));
    availableStock.set(source.id, roundStock(stock - quantity));
    items.push({
      ...requested,
      itemName: source.name,
      barcode: requested.barcode || source.barcode || undefined,
      unit: requested.unit || source.unit || undefined,
      quantity,
      unitPrice,
      discount,
      total: round2(unitPrice * quantity - discount),
    });
  }
  const extraCharges = (input.extraCharges || []).flatMap(charge => {
    const amount = round2(Number(charge.amount));
    return Number.isFinite(amount) && amount > 0
      ? [{ ...charge, description: String(charge.description || '').slice(0, 300), amount }]
      : [];
  });
  const subtotal = hadItemLines ? round2(items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0)) : round2(Math.max(0, Number(input.subtotal) || 0));
  const lineDiscount = hadItemLines ? round2(items.reduce((sum, item) => sum + item.discount, 0)) : 0;
  const customer = input.customerId ? data.customers.find(candidate => candidate.id === input.customerId) : undefined;
  let loyaltyDiscount = 0;
  let couponDiscount = 0;
  if (previous && documentStatus(previous) === 'posted') {
    loyaltyDiscount = previous.loyaltyDiscount || 0;
    couponDiscount = previous.couponDiscount || 0;
  } else {
    try {
      const eligibleSubtotal = round2(subtotal - lineDiscount);
      if (input.loyaltyRedemptionPoints) {
        if (!customer?.loyalty) return null;
        loyaltyDiscount = redeemLoyaltyPoints(
          { ...customer.loyalty, customerId: customer.id }, data.loyaltyTiers?.length ? data.loyaltyTiers : defaultLoyaltyTiers,
          input.loyaltyRedemptionPoints, eligibleSubtotal, `sale-promo-${input.id}:redeem`, new Date().toISOString(),
        ).discount;
      }
      if (input.couponId) {
        const coupon = data.coupons?.find(candidate => candidate.id === input.couponId);
        if (!customer || !coupon || coupon.code !== input.couponCode) return null;
        couponDiscount = quoteCoupon(coupon, eligibleSubtotal - loyaltyDiscount, new Date().toISOString()).discount;
      }
    } catch { return null; }
  }
  const promotionDiscount = round2(loyaltyDiscount + couponDiscount);
  const discount = hadItemLines ? round2(Math.min(subtotal, lineDiscount + promotionDiscount)) : round2(Math.min(subtotal, Math.max(0, Number(input.discount) || 0)));
  const extraChargesSum = round2(extraCharges.reduce((sum, charge) => sum + charge.amount, 0));
  const hasTaxInput = input.taxRate !== undefined || input.pricesIncludeVat !== undefined || (input.taxAmount !== undefined && Number(input.taxAmount) > 0);
  const taxRate = hasTaxInput
    ? Math.max(0, Number(input.taxRate ?? data.company?.vatRate ?? 0.14) || 0)
    : 0;
  const pricesIncludeVat = Boolean(input.pricesIncludeVat ?? data.company?.pricesIncludeVat ?? false);
  const taxResult = hadItemLines && hasTaxInput
    ? computeInvoiceTax({
        lines: items.map(item => ({ itemId: item.itemId, quantity: item.quantity, unitPrice: item.unitPrice, discount: item.discount })),
        items: data.items,
        defaultTaxRate: taxRate,
        pricesIncludeVat,
        invoiceDiscount: promotionDiscount,
      })
    : null;
  const total = hadItemLines
    ? (taxResult ? round2(taxResult.totalInclTax + extraChargesSum) : round2(subtotal - discount + extraChargesSum))
    : round2(Math.max(0, Number(input.total) || 0));
  const taxableAmount = taxResult ? taxResult.taxableAmount : round2(Math.max(0, Number(input.taxableAmount ?? (total - (Number(input.taxAmount) || 0)))));
  const taxAmount = taxResult ? taxResult.taxAmount : round2(Math.max(0, Number(input.taxAmount) || 0));
  // previousBalance is strictly an informational customer balance snapshot and never alters invoice total or remaining.
  const isPostedPrevious = Boolean(previous && documentStatus(previous) === 'posted');
  const previousBalance = isPostedPrevious
    ? previous!.previousBalance
    : customer
      ? (typeof input.previousBalance === 'number' && Number.isFinite(input.previousBalance)
          ? round2(input.previousBalance)
          : round2(customer.balance || 0))
      : undefined;
  const amountDue = round2(Math.max(0, total));
  const requestedPaid = round2(Math.min(amountDue, Math.max(0, Number(input.paid) || 0)));
  const tenderInput = isPostedPrevious && !previous!.tenders?.length
    ? [...saleCollectionTenders(data, previous!), ...(input.tenders || [])]
    : input.tenders;
  const tenders = normalizeTenders(data, tenderInput, requestedPaid, input.paymentMethod, branchId, input.createdBy);
  const paid = tenders ? requestedPaid : 0;
  const paidAtIssue = isPostedPrevious
    ? (previous!.paidAtIssue ?? previous!.paid)
    : (typeof input.paidAtIssue === 'number' && Number.isFinite(input.paidAtIssue) ? round2(Math.min(paid, Math.max(0, input.paidAtIssue))) : paid);
  const remaining = round2(amountDue - paid);
  const paymentStatus: SaleInvoice['paymentStatus'] = remaining <= 0 ? 'paid' : paid > 0 ? 'partial' : 'credit';
  return {
    ...input,
    warehouseId,
    loyaltyDiscount,
    couponDiscount,
    promotionOperationId: previous?.promotionOperationId,
    lifecycleStatus: documentStatus(input),
    customerId: customer ? customer.id : null,
    customerName: customer?.name || input.customerName,
    items,
    subtotal,
    discount,
    extraCharges,
    ...(hasTaxInput ? { taxRate, taxableAmount, taxAmount, pricesIncludeVat } : {}),
    total,
    ...(previousBalance !== undefined ? { previousBalance } : {}),
    paid,
    paidAtIssue,
    remaining,
    paymentStatus,
    downPayment: paid,
    netAmount: remaining,
    ...(branchId ? { branchId } : {}),
    tenders: tenders || [],
    ...(isPostedPrevious && previous?.issueSnapshot ? { issueSnapshot: previous.issueSnapshot } : {}),
  };
}

const defaultLoyaltyTiers: LoyaltyTier[] = [{ id: 'standard', name: 'Standard', minimumLifetimePoints: 0, earnPointsPerCurrency: 0.1, redeemCurrencyPerPoint: 1, maximumRedemptionPercent: 25 }];
function applyPostedSalePromotions(data: AppState, sale: SaleInvoice, trustedActor?: User): AppState | null {
  if (sale.costPending && data.marginPolicy) return null;
  if (!sale.costPending && (data.marginPolicy || sale.loyaltyDiscount || sale.couponDiscount)) {
    try {
      const net = sale.subtotal - sale.items.reduce((sum, item) => sum + item.discount, 0);
      const factor = net > 0 ? Math.max(0, net - (sale.loyaltyDiscount || 0) - (sale.couponDiscount || 0)) / net : 0;
      // Approval names in a submitted invoice are not proof of authority.
      const manager = trustedActor?.isActive && ['owner', 'admin', 'manager'].includes(trustedActor.role) ? trustedActor : undefined;
      const approval = manager && sale.managerApprovedBy === manager.id && sale.managerApprovalReason?.trim() ? manager.id : undefined;
      approveDiscountedCheckout(sale.items.map(item => ({ itemId: item.itemId, quantity: item.quantity, unitCost: item.unitCost || 0, listUnitPrice: item.unitPrice, requestedUnitPrice: (item.unitPrice - item.discount / item.quantity) * factor })), data.marginPolicy || { minimumMarginPercent: 0 }, approval);
    } catch { return null; }
  }
  if (!sale.customerId || sale.promotionOperationId) return data;
  const customer = data.customers.find(candidate => candidate.id === sale.customerId);
  if (!customer || !canAccessExistingDocumentBranch(data, customer.branchId, sale.createdById)) return null;
  const operationId = `sale-promo-${sale.id}`;
  const tiers = data.loyaltyTiers?.length ? data.loyaltyTiers : defaultLoyaltyTiers;
  let account: LoyaltyAccount = customer.loyalty
    ? { ...customer.loyalty, customerId: customer.id, transactions: [...customer.loyalty.transactions] }
    : { customerId: customer.id, points: 0, lifetimeEarnedPoints: 0, transactions: [] };
  try {
    if (sale.loyaltyRedemptionPoints) account = redeemLoyaltyPoints(account, tiers, sale.loyaltyRedemptionPoints, sale.subtotal, `${operationId}:redeem`, sale.createdAt).account;
    if (sale.couponId) {
      const coupon = (data.coupons || []).find(candidate => candidate.id === sale.couponId);
      if (!coupon || coupon.code !== sale.couponCode) return null;
      const consumed = consumeCoupon(coupon, `${operationId}:coupon`, new Date().toISOString());
      data = { ...data, coupons: (data.coupons || []).map(candidate => candidate.id === coupon.id ? consumed : candidate) };
    }
    account = earnLoyaltyPoints(account, tiers, Math.max(0, sale.total), `${operationId}:earn`, sale.createdAt);
  } catch { return null; }
  const stamped = { ...sale, promotionOperationId: operationId, ...(trustedActor && sale.managerApprovedBy === trustedActor.id ? { managerApprovedAt: new Date().toISOString() } : {}) };
  return {
    ...data,
    salesInvoices: data.salesInvoices.map(invoice => invoice.id === sale.id ? stamped : invoice),
    customers: data.customers.map(candidate => candidate.id === customer.id ? { ...candidate, loyalty: { ...account, transactions: [...account.transactions] }, updatedAt: new Date().toISOString() } : candidate),
    auditLogs: [{ id: generateId('audit'), action: 'sale.promotions_posted', entityType: 'SaleInvoice', entityId: sale.id, description: `Posted CRM promotions for sale ${sale.invoiceNumber}`, after: JSON.stringify({ loyaltyRedemptionPoints: sale.loyaltyRedemptionPoints || 0, couponCode: sale.couponCode, earnedPoints: account.transactions.at(-1)?.points || 0 }), createdAt: new Date().toISOString(), createdBy: sale.createdBy || 'System' }, ...(data.auditLogs || [])].slice(0, 1000),
  };
}

function reverseSaleLoyalty(data: AppState, sale: SaleInvoice, operationId: string, full = false): AppState {
  const customer = data.customers.find(candidate => candidate.id === sale.customerId);
  if (!customer?.loyalty || !sale.promotionOperationId) return data;
  const quantity = sale.items.reduce((sum, item) => sum + item.quantity, 0);
  const value = sale.items.reduce((sum, item) => sum + item.total, 0);
  const returned = new Map<string, number>();
  [...data.returns, ...data.exchanges].filter(document => document.originalInvoiceId === sale.id).forEach(document => {
    ('items' in document ? document.items : document.returnedItems).forEach(item => returned.set(item.itemId, (returned.get(item.itemId) || 0) + item.quantity));
  });
  let proportion = 0;
  for (const item of sale.items) {
    const count = Math.min(item.quantity, returned.get(item.itemId) || 0);
    returned.set(item.itemId, Math.max(0, (returned.get(item.itemId) || 0) - count));
    proportion += value > 0 ? item.total / value * count / item.quantity : count / quantity;
  }
  const loyalty = reverseLoyaltyForSale({ ...customer.loyalty, customerId: customer.id }, data.loyaltyTiers?.length ? data.loyaltyTiers : defaultLoyaltyTiers,
    sale.promotionOperationId, full ? 1 : Math.min(1, proportion), operationId, new Date().toISOString());
  return { ...data, customers: data.customers.map(candidate => candidate.id === customer.id ? { ...candidate, loyalty } : candidate) };
}

/** Missing status is the migration-safe representation of a historical posted document. */
function documentStatus(document: Pick<SaleInvoice | PurchaseInvoice, 'lifecycleStatus'>): FinancialDocumentStatus {
  return document.lifecycleStatus || 'posted';
}

function canTransitionDocument(from: FinancialDocumentStatus, to: FinancialDocumentStatus): boolean {
  return (from === 'draft' && (to === 'draft' || to === 'approved'))
    || (from === 'approved' && to === 'posted')
    || (from === 'posted' && to === 'reversed');
}

/** A posted sale may only accept a later collection; its commercial content is frozen. */
function isSafeSaleCollectionUpdate(original: SaleInvoice, candidate: SaleInvoice): boolean {
  const allowed = new Set(['paid', 'remaining', 'paymentStatus', 'downPayment', 'netAmount', 'updatedAt', 'tenders']);
  const originalFields = original as unknown as Record<string, unknown>;
  if (!Object.entries(candidate).every(([key, value]) => allowed.has(key) || JSON.stringify(value) === JSON.stringify(originalFields[key]))) return false;
  const previous = new Map((original.tenders || []).map(tender => [tender.id, tender]));
  return (candidate.tenders || []).every(tender => !previous.has(tender.id) || JSON.stringify(tender) === JSON.stringify(previous.get(tender.id)));
}

function isSafePurchasePaymentUpdate(original: PurchaseInvoice, candidate: PurchaseInvoice): boolean {
  const allowed = new Set(['paid', 'remaining', 'paymentStatus', 'tenders']);
  const originalFields = original as unknown as Record<string, unknown>;
  if (!Object.entries(candidate).every(([key, value]) => allowed.has(key) || JSON.stringify(value) === JSON.stringify(originalFields[key]))) return false;
  const previous = new Map((original.tenders || []).map(tender => [tender.id, tender]));
  return (candidate.tenders || []).every(tender => !previous.has(tender.id) || JSON.stringify(tender) === JSON.stringify(previous.get(tender.id)));
}

function appendDocumentAudit(data: AppState, action: string, entityType: 'sale_invoice' | 'purchase_invoice', entityId: string, description: string, createdBy: string): AppState {
  const audit: AuditLogEntry = {
    id: generateId('audit'), action, entityType, entityId, description,
    createdAt: new Date().toISOString(), createdBy: createdBy || 'System',
  };
  return { ...data, auditLogs: [audit, ...(data.auditLogs || [])].slice(0, 1000) };
}

function syncOriginalSaleAfterReturnOrExchange(data: AppState, originalInvoiceId: string | null | undefined): AppState {
  if (!originalInvoiceId) return data;
  const orig = data.salesInvoices.find(inv => inv.id === originalInvoiceId);
  if (!orig || documentStatus(orig) !== 'posted') return data;

  const updatedRemaining = getInvoiceEffectiveRemaining(data, orig);
  const origQty = orig.items.reduce((sum, line) => sum + line.quantity, 0);
  const returnedQty = [...(data.returns || []), ...(data.exchanges || [])]
    .filter(doc => doc.originalInvoiceId === orig.id)
    .reduce((sum, doc) => {
      const lines = 'items' in doc ? doc.items : doc.returnedItems;
      return sum + lines.reduce((ls, l) => ls + l.quantity, 0);
    }, 0);

  const hasLinkedExchanges = (data.exchanges || []).some(ex => ex.originalInvoiceId === orig.id);
  let nextStatus: SaleInvoice['paymentStatus'] = orig.paymentStatus;
  if (origQty > 0 && returnedQty >= origQty - 0.0001) {
    nextStatus = updatedRemaining <= 0.01 ? (hasLinkedExchanges ? 'paid' : 'returned') : 'partial';
  } else if (returnedQty > 0) {
    nextStatus = updatedRemaining <= 0.01 ? (hasLinkedExchanges ? 'paid' : 'partly_returned') : 'partial';
  } else if (updatedRemaining <= 0.01) {
    nextStatus = 'paid';
  }

  return {
    ...data,
    salesInvoices: data.salesInvoices.map(inv =>
      inv.id === orig.id
        ? { ...inv, remaining: updatedRemaining, netAmount: updatedRemaining, paymentStatus: nextStatus }
        : inv,
    ),
  };
}

export function appReducer(state: AppContextState, action: Action, trustedActor?: User, onJournalFailure?: () => void): AppContextState {
  try {
    return reduceCommand(state, action, trustedActor);
  } catch (error) {
    if (!(error instanceof JournalRejected)) throw error;
    onJournalFailure?.();
    return state;
  }
}

function reduceCommand(state: AppContextState, action: Action, trustedActor?: User): AppContextState {
  // Production supplies identity from AuthContext, never from an invoice or webhook.
  if (trustedActor) {
    if (!trustedActor.isActive && !['SET_MODULE', 'SET_STATE'].includes(action.type)) return state;
    if ('payload' in action && action.payload && typeof action.payload === 'object' && !Array.isArray(action.payload)
      && ['ADD_SALE', 'ADD_PURCHASE', 'ADD_RETURN', 'ADD_EXCHANGE', 'ADD_CUSTOMER', 'UPDATE_CUSTOMER', 'ADD_TRANSACTION', 'UPDATE_TRANSACTION'].includes(action.type)) {
      action = { ...action, payload: { ...action.payload, createdById: trustedActor.id } } as Action;
    }
  }
  let newData: AppState;

  switch (action.type) {
    case 'SET_STATE':
      return { ...state, data: recalcCustomerBalances(action.payload) };

    case 'COMMIT_STATE': {
      if (trustedActor && trustedActor.role !== 'owner') return state;
      newData = recalcCustomerBalances(action.payload);
      return { ...state, data: newData };
    }

    case 'SET_MODULE':
      return { ...state, ui: { ...state.ui, currentModule: action.payload, salesView: action.salesView } };

    case 'SET_ACTIVE_BRANCH': {
      const branchId = (typeof action.payload === 'string' ? action.payload : action.payload?.branchId) || undefined;
      const actorId = trustedActor?.id ?? (typeof action.payload === 'object' && action.payload ? action.payload.actorId : undefined);
      const isOwnerActor = trustedActor?.role === 'owner'
        || Boolean(actorId && state.data.users.find(u => u.id === actorId)?.role === 'owner');
      const memberships = state.data.branchMemberships || [];
      if (!branchId && memberships.length > 0 && !isOwnerActor) return state;
      if (branchId && (!state.data.branches?.some(branch => branch.id === branchId && branch.isActive) || (!isOwnerActor && !hasBranchAccess(state.data, branchId, actorId)))) return state;
      newData = { ...state.data, activeBranchId: branchId };
      return { ...state, data: newData };
    }

    case 'ADD_ITEM': {
      const openingValue = round2(Math.max(0, Number(action.payload.stockQuantity) || 0) * getInventoryUnitCost(action.payload));
      newData = { ...state.data, items: [...state.data.items, action.payload] };
      if (openingValue > 0) {
        newData = requiredJournal(newData, {
          sourceType: 'opening',
          sourceId: `open-item:${action.payload.id}`,
          description: `Opening Inventory — ${action.payload.name}`,
          date: businessDay(state.data, action.payload.createdAt),
          createdBy: 'System',
          lines: [
            { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: openingValue, credit: 0, memo: `Opening Stock — ${action.payload.name}` },
            { accountId: 'acc-capital-equity', accountName: 'Owner Equity', accountNameAr: 'رأس المال', debit: 0, credit: openingValue, memo: `Opening Stock — ${action.payload.name}` },
          ],
        });
      }
      return { ...state, data: newData };
    }

    case 'UPDATE_ITEM': {
      const prevItem = state.data.items.find(i => i.id === action.payload.id);
      let updatedItem = action.payload;
      if (prevItem) {
        const deltaQty = roundStock((Number(updatedItem.stockQuantity) || 0) - (Number(prevItem.stockQuantity) || 0));
        if (deltaQty !== 0 && !action.payload.stockByWarehouse && prevItem.stockByWarehouse?.length) {
          const inTransit = getItemInTransitQuantity(state.data, prevItem.id);
          const adjusted = adjustItemWarehouseStock(prevItem, MAIN_WAREHOUSE_ID, deltaQty, {
            allowNegative: state.data.sectorProfile?.allowNegativeStock === true,
            inTransitQuantity: inTransit,
          });
          updatedItem = { ...updatedItem, stockQuantity: adjusted.nextGlobalQty, stockByWarehouse: adjusted.item.stockByWarehouse };
        }
      }
      newData = { ...state.data, items: state.data.items.map(i => i.id === updatedItem.id ? updatedItem : i) };
      if (prevItem) {
        const deltaQty = roundStock((Number(updatedItem.stockQuantity) || 0) - (Number(prevItem.stockQuantity) || 0));
        if (deltaQty !== 0) {
          const adjVal = round2(Math.abs(deltaQty) * getInventoryUnitCost(updatedItem));
          const seq = (newData.journalEntries || []).filter(j => j.sourceId.startsWith(`item-edit-adj:${updatedItem.id}:`)).length + 1;
          if (adjVal > 0) {
            newData = requiredJournal(newData, {
              sourceType: 'adjustment',
              sourceId: `item-edit-adj:${updatedItem.id}:${seq}`,
              description: `Stock Update via Item Edit — ${updatedItem.name}`,
              date: businessDay(state.data),
              createdBy: trustedActor?.name || 'System',
              lines: deltaQty > 0
                ? [
                    { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: adjVal, credit: 0, memo: updatedItem.name },
                    { accountId: 'acc-inventory-adjustment', accountName: 'Inventory Adjustment', accountNameAr: 'تسويات جردية', debit: 0, credit: adjVal, memo: updatedItem.name },
                  ]
                : [
                    { accountId: 'acc-inventory-adjustment', accountName: 'Inventory Adjustment', accountNameAr: 'تسويات جردية', debit: adjVal, credit: 0, memo: updatedItem.name },
                    { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: 0, credit: adjVal, memo: updatedItem.name },
                  ],
            });
          }
          newData = appendDocumentAudit(newData, 'ITEM_STOCK_EDIT', 'sale_invoice', updatedItem.id, `Item ${updatedItem.name} stock edited ${prevItem.stockQuantity} -> ${updatedItem.stockQuantity}`, trustedActor?.name || 'System');
        }
      }
      return { ...state, data: newData };
    }

    case 'STOCK_RECEIPT': {
      const targetItem = state.data.items.find(i => i.id === action.payload.itemId);
      if (!targetItem || !Number.isFinite(action.payload.quantity) || action.payload.quantity <= 0) return state;
      const targetWarehouseId = resolveDocumentWarehouse(state.data, action.payload.warehouseId, trustedActor, state.data.activeBranchId);
      if (!targetWarehouseId) return state;
      const qty = roundStock(action.payload.quantity);
      const unitCost = action.payload.unitCost !== undefined && Number.isFinite(action.payload.unitCost) && action.payload.unitCost >= 0
        ? round2(action.payload.unitCost)
        : getInventoryUnitCost(targetItem);
      const nextItems = action.payload.unitCost !== undefined
        ? applyWeightedAverageReceipt(state.data.items, action.payload.itemId, qty, unitCost, targetWarehouseId, state.data)
        : adjustItemStock(state.data.items, action.payload.itemId, qty, false, targetWarehouseId, state.data);
      const rcptVal = round2(qty * unitCost);
      const seq = (state.data.journalEntries || []).filter(j => j.sourceId.startsWith(`stock-rcpt:${targetItem.id}:`)).length + 1;
      newData = { ...state.data, items: nextItems };
      if (rcptVal > 0) {
        newData = requiredJournal(newData, {
          sourceType: 'adjustment',
          sourceId: `stock-rcpt:${targetItem.id}:${seq}`,
          description: `Stock Receipt — ${targetItem.name} (${targetWarehouseId})${action.payload.note ? ` (${action.payload.note})` : ''}`,
          date: businessDay(state.data),
          createdBy: trustedActor?.name || 'System',
          lines: [
            { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: rcptVal, credit: 0, memo: targetItem.name },
            { accountId: 'acc-inventory-adjustment', accountName: 'Inventory Adjustment', accountNameAr: 'تسويات جردية', debit: 0, credit: rcptVal, memo: targetItem.name },
          ],
        });
      }
      return { ...state, data: newData };
    }

    case 'STOCK_ISSUE': {
      const targetItem = state.data.items.find(i => i.id === action.payload.itemId);
      if (!targetItem || !Number.isFinite(action.payload.quantity) || action.payload.quantity <= 0) return state;
      const targetWarehouseId = resolveDocumentWarehouse(state.data, action.payload.warehouseId, trustedActor, state.data.activeBranchId);
      if (!targetWarehouseId) return state;
      const allowNegative = state.data.sectorProfile?.allowNegativeStock === true;
      const qty = roundStock(action.payload.quantity);
      const prevWhQty = getItemWarehouseQuantity(targetItem, targetWarehouseId, getItemInTransitQuantity(state.data, targetItem.id));
      const prevQty = Number(targetItem.stockQuantity) || 0;
      if (!allowNegative && qty > prevWhQty + 1e-6) return state;
      const nextItems = adjustItemStock(state.data.items, action.payload.itemId, -qty, allowNegative, targetWarehouseId, state.data);
      const updated = nextItems.find(i => i.id === action.payload.itemId);
      const actualIssued = roundStock(Math.max(0, prevQty - (Number(updated?.stockQuantity) || 0)));
      const issueVal = round2(actualIssued * getInventoryUnitCost(targetItem));
      const seq = (state.data.journalEntries || []).filter(j => j.sourceId.startsWith(`stock-issue:${targetItem.id}:`)).length + 1;
      newData = { ...state.data, items: nextItems };
      if (issueVal > 0) {
        newData = requiredJournal(newData, {
          sourceType: 'adjustment',
          sourceId: `stock-issue:${targetItem.id}:${seq}`,
          description: `Stock Issue — ${targetItem.name} (${targetWarehouseId})${action.payload.note ? ` (${action.payload.note})` : ''}`,
          date: businessDay(state.data),
          createdBy: trustedActor?.name || 'System',
          lines: [
            { accountId: 'acc-inventory-adjustment', accountName: 'Inventory Adjustment', accountNameAr: 'تسويات جردية', debit: issueVal, credit: 0, memo: targetItem.name },
            { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: 0, credit: issueVal, memo: targetItem.name },
          ],
        });
      }
      return { ...state, data: newData };
    }

    case 'STOCK_DAMAGE': {
      const targetItem = state.data.items.find(i => i.id === action.payload.itemId);
      if (!targetItem || !Number.isFinite(action.payload.quantity) || action.payload.quantity <= 0) return state;
      const targetWarehouseId = resolveDocumentWarehouse(state.data, action.payload.warehouseId, trustedActor, state.data.activeBranchId);
      if (!targetWarehouseId) return state;
      const allowNegative = state.data.sectorProfile?.allowNegativeStock === true;
      const qty = roundStock(action.payload.quantity);
      const prevWhQty = getItemWarehouseQuantity(targetItem, targetWarehouseId, getItemInTransitQuantity(state.data, targetItem.id));
      const prevQty = Number(targetItem.stockQuantity) || 0;
      if (!allowNegative && qty > prevWhQty + 1e-6) return state;
      const nextItems = adjustItemStock(state.data.items, action.payload.itemId, -qty, allowNegative, targetWarehouseId, state.data);
      const updated = nextItems.find(i => i.id === action.payload.itemId);
      const actualDamaged = roundStock(Math.max(0, prevQty - (Number(updated?.stockQuantity) || 0)));
      const dmgVal = round2(actualDamaged * getInventoryUnitCost(targetItem));
      const seq = (state.data.journalEntries || []).filter(j => j.sourceId.startsWith(`stock-dmg:${targetItem.id}:`)).length + 1;
      newData = { ...state.data, items: nextItems };
      if (dmgVal > 0) {
        newData = requiredJournal(newData, {
          sourceType: 'adjustment',
          sourceId: `stock-dmg:${targetItem.id}:${seq}`,
          description: `Stock Damage — ${targetItem.name} (${targetWarehouseId})${action.payload.note ? ` (${action.payload.note})` : ''}`,
          date: businessDay(state.data),
          createdBy: trustedActor?.name || 'System',
          lines: [
            { accountId: 'acc-inventory-damage-expense', accountName: 'Inventory Damage Expense', accountNameAr: 'مصروف تلف وهالك المخزون', debit: dmgVal, credit: 0, memo: targetItem.name },
            { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: 0, credit: dmgVal, memo: targetItem.name },
          ],
        });
      }
      return { ...state, data: newData };
    }

    case 'STOCK_ADJUST': {
      const target = state.data.items.find(i => i.id === action.payload.itemId);
      if (!target || !Number.isFinite(action.payload.newQuantity)) return state;
      const targetWarehouseId = resolveDocumentWarehouse(state.data, action.payload.warehouseId, trustedActor, state.data.activeBranchId);
      if (!targetWarehouseId) return state;
      const allowNegative = state.data.sectorProfile?.allowNegativeStock === true;
      const newWhQty = allowNegative
        ? roundStock(action.payload.newQuantity)
        : Math.max(0, roundStock(action.payload.newQuantity));
      const inTransit = getItemInTransitQuantity(state.data, target.id);
      const currentWhQty = getItemWarehouseQuantity(target, targetWarehouseId, inTransit);
      const delta = roundStock(newWhQty - currentWhQty);
      const nextGlobal = roundStock((Number(target.stockQuantity) || 0) + delta);
      if (!allowNegative && nextGlobal < 0) return state;
      const adjVal = round2(Math.abs(delta) * getInventoryUnitCost(target));
      const seq = (state.data.journalEntries || []).filter(j => j.sourceId.startsWith(`stock-adj:${target.id}:`)).length + 1;
      newData = {
        ...state.data,
        items: adjustItemStock(state.data.items, action.payload.itemId, delta, allowNegative, targetWarehouseId, state.data),
      };
      if (delta !== 0 && adjVal > 0) {
        newData = requiredJournal(newData, {
          sourceType: 'adjustment',
          sourceId: `stock-adj:${target.id}:${seq}`,
          description: `Stock Adjustment — ${target.name} (${targetWarehouseId})${action.payload.note ? ` (${action.payload.note})` : ''}`,
          date: businessDay(state.data),
          createdBy: trustedActor?.name || 'System',
          lines: delta > 0
            ? [
                { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: adjVal, credit: 0, memo: target.name },
                { accountId: 'acc-inventory-adjustment', accountName: 'Inventory Adjustment', accountNameAr: 'تسويات جردية', debit: 0, credit: adjVal, memo: target.name },
              ]
            : [
                { accountId: 'acc-inventory-adjustment', accountName: 'Inventory Adjustment', accountNameAr: 'تسويات جردية', debit: adjVal, credit: 0, memo: target.name },
                { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: 0, credit: adjVal, memo: target.name },
              ],
        });
      }
      return { ...state, data: newData };
    }

    case 'DELETE_ITEM': {
      if (hasItemReferences(state.data, action.payload)) return state;
      const deleting = state.data.items.find(i => i.id === action.payload);
      newData = { ...state.data, items: state.data.items.filter(i => i.id !== action.payload) };
      if (deleting) {
        const remainingVal = round2(Math.max(0, Number(deleting.stockQuantity) || 0) * getInventoryUnitCost(deleting));
        if (remainingVal > 0) {
          newData = requiredJournal(newData, {
            sourceType: 'adjustment',
            sourceId: `del-item:${deleting.id}`,
            description: `Delete Item Reversal — ${deleting.name}`,
            date: businessDay(state.data),
            createdBy: trustedActor?.name || 'System',
            lines: [
              { accountId: 'acc-capital-equity', accountName: 'Owner Equity', accountNameAr: 'رأس المال', debit: remainingVal, credit: 0, memo: `Remove Item — ${deleting.name}` },
              { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: 0, credit: remainingVal, memo: `Remove Item — ${deleting.name}` },
            ],
          });
        }
      }
      return { ...state, data: newData };
    }

    case 'ADD_CATEGORY':
      newData = { ...state.data, categories: [...state.data.categories, action.payload] };
      return { ...state, data: newData };

    case 'UPDATE_CATEGORY':
      newData = { ...state.data, categories: state.data.categories.map(c => c.id === action.payload.id ? action.payload : c) };
      return { ...state, data: newData };

    case 'DELETE_CATEGORY':
      newData = { ...state.data, categories: state.data.categories.filter(c => c.id !== action.payload) };
      return { ...state, data: newData };

    case 'ADD_SUPPLIER':
      newData = { ...state.data, suppliers: [...state.data.suppliers, action.payload] };
      return { ...state, data: newData };

    case 'UPDATE_SUPPLIER':
      newData = { ...state.data, suppliers: state.data.suppliers.map(s => s.id === action.payload.id ? action.payload : s) };
      return { ...state, data: newData };

    case 'DELETE_SUPPLIER':
      if (hasSupplierReferences(state.data, action.payload)) return state;
      newData = { ...state.data, suppliers: state.data.suppliers.filter(s => s.id !== action.payload) };
      return { ...state, data: newData };

    case 'ADD_CUSTOMER':
      if (state.data.customers.some(customer => customer.id === action.payload.id)) return state;
      if (resolveDocumentBranch(state.data, action.payload.branchId, action.payload.createdById) === null) return state;
      newData = { ...state.data, customers: [...state.data.customers, { ...action.payload, balance: 0, loyalty: undefined, giftCardBalance: 0, storeCreditBalance: 0, segmentIds: [] }] };
      return { ...state, data: newData };

    case 'UPDATE_CUSTOMER': {
      const original = state.data.customers.find(customer => customer.id === action.payload.id);
      if (!original || !canAccessExistingDocumentBranch(state.data, original.branchId, action.payload.createdById)
        || action.payload.branchId !== original.branchId) return state;
      newData = { ...state.data, customers: state.data.customers.map(c => c.id === original.id ? { ...action.payload, balance: original.balance, loyalty: original.loyalty, giftCardBalance: original.giftCardBalance, storeCreditBalance: original.storeCreditBalance, segmentIds: original.segmentIds } : c) };
      return { ...state, data: newData };
    }

    case 'DELETE_CUSTOMER':
      if (hasCustomerReferences(state.data, action.payload)) return state;
      newData = { ...state.data, customers: state.data.customers.filter(c => c.id !== action.payload) };
      return { ...state, data: newData };

    case 'ADD_SALE': {
      if (state.data.salesInvoices.some(invoice => invoice.id === action.payload.id || invoice.invoiceNumber === action.payload.invoiceNumber)) return state;
      if (resolveDocumentBranch(state.data, action.payload.branchId, action.payload.createdById) === null) return state;
      const normalized = normalizeSaleInvoice(state.data, action.payload, undefined, trustedActor);
      if (!normalized) return state;
      if (action.payload.items.length > 0 && normalized.items.length === 0) return state;
      const saleBase = snapshotSaleCosts(state.data, normalized);
      const sale: SaleInvoice = saleBase.lifecycleStatus === 'posted'
        ? {
            ...saleBase,
            paidAtIssue: saleBase.paidAtIssue ?? saleBase.paid,
            issueSnapshot: saleBase.issueSnapshot ?? createInvoiceIssueSnapshot(state.data, saleBase, 'sale'),
          }
        : saleBase;
      if (sale.lifecycleStatus === 'reversed') return state;
      if (sale.lifecycleStatus === 'posted' && sale.total <= 0) return state;
      const submittedSalePaid = round2(Math.min(Math.max(0, Number(action.payload.paid) || 0), sale.total));
      if (sale.paid !== submittedSalePaid || (sale.paid > 0 && !financialAccountsAreOpen(state.data, sale.tenders))) return state;
      if (sale.lifecycleStatus !== 'posted') {
        newData = { ...state.data, salesInvoices: [...state.data.salesInvoices, sale] };
        newData = appendDocumentAudit(newData, sale.lifecycleStatus === 'approved' ? 'APPROVE' : 'CREATE_DRAFT', 'sale_invoice', sale.id, `Sale ${sale.invoiceNumber} ${sale.lifecycleStatus} (${sale.warehouseId})`, sale.createdBy);
        return { ...state, data: newData };
      }
      // Walk-in customers cannot hold unpaid credit balances; credit customers must stay within creditLimit if configured.
      if (!sale.customerId && sale.remaining > 0) return state;
      if (sale.customerId && sale.remaining > 0) {
        const customer = state.data.customers.find(candidate => candidate.id === sale.customerId);
        if (customer && Number(customer.creditLimit) > 0 && round2((Number(customer.balance) || 0) + sale.remaining) > customer.creditLimit) {
          return state;
        }
      }
      newData = { ...state.data, salesInvoices: [...state.data.salesInvoices, sale] };
      const promotedData = applyPostedSalePromotions(newData, sale, trustedActor);
      if (!promotedData) return state;
      newData = promotedData;
      // Update item stock in the resolved sale warehouse (honoring allowNegativeStock & keeping stockByWarehouse synced)
      const allowNegativeStock = newData.sectorProfile?.allowNegativeStock === true;
      const saleWarehouseId = sale.warehouseId || MAIN_WAREHOUSE_ID;
      sale.items.forEach(soldItem => {
        newData.items = adjustItemStock(newData.items, soldItem.itemId, -soldItem.quantity, allowNegativeStock, saleWarehouseId, newData);
      });
      // Update treasury
      const saleStamp = sale.postedAt || sale.createdAt || new Date().toISOString();
      const saleDate = sale.businessDate!;
      for (const tender of sale.tenders || []) {
        const account = newData.treasuryAccounts.find(candidate => candidate.id === tender.accountId)!;
        newData.treasuryAccounts = newData.treasuryAccounts.map(candidate => candidate.id === account.id ? { ...candidate, balance: round2(candidate.balance + tender.amount) } : candidate);
        newData.transactions = [...newData.transactions, { id: generateId('tr'), accountId: account.id, accountName: account.name, type: 'income', amount: tender.amount, description: `Sale ${sale.invoiceNumber}`, referenceNumber: sale.invoiceNumber, category: 'Sales', date: saleDate, createdAt: saleStamp, createdBy: sale.createdBy || 'System', branchId: sale.branchId, tenderId: tender.id }];
      }
      newData = recalcCustomerBalances(newData);
      const saleTaxAmt = round2(Math.min(sale.total, Math.max(0, Number(sale.taxAmount) || 0)));
      const netSalesRevenue = round2(sale.total - saleTaxAmt);
      const arDelta = round2(sale.total - sale.paid);
      const saleCogs = round2(sale.items.reduce((sum, item) => sum + item.quantity * (item.unitCost ?? 0), 0));
      const saleJournalLines: JournalLine[] = [
        ...tenderJournalLines(sale.tenders, 'debit', `Sale ${sale.invoiceNumber}`),
        ...(arDelta > 0 ? [{ accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: arDelta, credit: 0, memo: `Sale ${sale.invoiceNumber}` }] : []),
        ...(arDelta < 0 ? [{ accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: 0, credit: Math.abs(arDelta), memo: `Prior Balance Settled — Sale ${sale.invoiceNumber}` }] : []),
        ...(netSalesRevenue > 0 ? [{ accountId: 'acc-sales-revenue', accountName: 'Sales Revenue', accountNameAr: 'إيرادات المبيعات', debit: 0, credit: netSalesRevenue, memo: `Sale ${sale.invoiceNumber}` }] : []),
        ...(saleTaxAmt > 0 ? [{ accountId: 'acc-vat-output', accountName: 'VAT Output Liability', accountNameAr: 'ضريبة القيمة المضافة المستحقة', debit: 0, credit: saleTaxAmt, memo: `VAT — Sale ${sale.invoiceNumber}` }] : []),
        ...(saleCogs > 0 ? [
          { accountId: 'acc-cogs', accountName: 'Cost of Goods Sold', accountNameAr: 'تكلفة البضاعة المباعة', debit: saleCogs, credit: 0, memo: `COGS — Sale ${sale.invoiceNumber}` },
          { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: 0, credit: saleCogs, memo: `Inventory Out — Sale ${sale.invoiceNumber}` },
        ] : []),
      ];
      newData = requiredJournal(newData, {
        sourceType: 'sale',
        sourceId: sale.id, branchId: sale.branchId, costPending: sale.costPending,
        description: `Sale ${sale.invoiceNumber}`,
        date: saleDate,
        createdBy: sale.createdBy || 'System',
        lines: saleJournalLines,
      });
      return { ...state, data: newData };
    }

    case 'UPDATE_SALE': {
      const oldInv = state.data.salesInvoices.find(s => s.id === action.payload.id)!;
      if (!oldInv) return state;
      if (!canAccessExistingDocumentBranch(state.data, oldInv.branchId, trustedActor?.id || action.payload.createdById)) return state;
      if (resolveDocumentBranch(state.data, action.payload.branchId, trustedActor?.id || action.payload.createdById) === null) return state;
      const from = documentStatus(oldInv);
      const requestedTo = documentStatus(action.payload);
      if (from === 'posted' && requestedTo === 'reversed') {
        // Reversal of a posted sale: resolve exact source warehouse (or require documented warehouse for multi-warehouse legacy sales).
        const reversalWarehouseId = resolveLegacyReversalWarehouse(
          state.data,
          oldInv.warehouseId,
          action.payload.warehouseId,
          trustedActor ?? action.payload.createdById,
          oldInv.branchId,
        );
        if (!reversalWarehouseId) return state;
        if (hasPostedSaleDescendants(state.data, oldInv.id)) return state;
        const reversalTenders = saleCollectionTenders(state.data, oldInv);
        if (oldInv.paid > 0 && (!financialAccountsAreOpen(state.data, reversalTenders) || !hasSufficientTreasuryBalance(state.data.treasuryAccounts, tenderDeltasMap(reversalTenders, -1)))) return state;
        const now = new Date().toISOString();
        const reversedBy = action.payload.reversedBy || trustedActor?.name || action.payload.createdBy || 'System';
        const reversed: SaleInvoice = {
          ...oldInv,
          warehouseId: reversalWarehouseId,
          postedAt: oldInv.postedAt || oldInv.createdAt,
          lifecycleStatus: 'reversed',
          reversedAt: now, reversalDate: businessDay(state.data, now, oldInv.branchId),
          reversedBy,
          reversalReason: String(action.payload.reversalReason || '').slice(0, 500),
          reversalOf: oldInv.id,
        };
        newData = { ...state.data, salesInvoices: state.data.salesInvoices.map(invoice => invoice.id === oldInv.id ? reversed : invoice) };
        newData = reverseSaleLoyalty(newData, oldInv, `sale-reversal:${oldInv.id}`, true);
        oldInv.items.forEach(item => {
          const existingItem = newData.items.find(candidate => candidate.id === item.itemId);
          const unitCost = item.unitCost ?? (existingItem ? getInventoryUnitCost(existingItem) : 0);
          newData.items = applyWeightedAverageReceipt(newData.items, item.itemId, item.quantity, unitCost, reversalWarehouseId, newData);
        });
        for (const tender of reversalTenders) {
          const account = newData.treasuryAccounts.find(item => item.id === tender.accountId)!;
          newData.treasuryAccounts = newData.treasuryAccounts.map(item => item.id === account.id ? { ...item, balance: round2(item.balance - tender.amount) } : item);
          newData.transactions = [...newData.transactions, { id: generateId('tr'), accountId: account.id, accountName: account.name, type: 'expense', amount: tender.amount, description: `Reversal of sale ${oldInv.invoiceNumber}`, referenceNumber: `REV-${oldInv.invoiceNumber}`, category: 'Sales reversal', date: reversed.reversalDate!, createdAt: now, createdBy: reversedBy, branchId: oldInv.branchId, tenderId: tender.id }];
        }
        newData = recalcCustomerBalances(newData);
        const revTaxAmt = round2(Math.min(oldInv.total, Math.max(0, Number(oldInv.taxAmount) || 0)));
        const revNetRevenue = round2(oldInv.total - revTaxAmt);
        const revArDelta = round2(oldInv.total - oldInv.paid);
        const revCogs = round2(oldInv.items.reduce((sum, item) => sum + item.quantity * (item.unitCost ?? 0), 0));
        newData = requiredJournal(newData, {
          sourceType: 'sale',
          sourceId: `rev:${oldInv.id}`, branchId: oldInv.branchId,
          description: `Reversal of Sale ${oldInv.invoiceNumber}`,
          date: reversed.reversalDate!,
          createdBy: reversedBy,
          lines: [
            ...(revNetRevenue > 0 ? [{ accountId: 'acc-sales-revenue', accountName: 'Sales Revenue', accountNameAr: 'إيرادات المبيعات', debit: revNetRevenue, credit: 0, memo: `Reversal — Sale ${oldInv.invoiceNumber}` }] : []),
            ...(revTaxAmt > 0 ? [{ accountId: 'acc-vat-output', accountName: 'VAT Output Liability', accountNameAr: 'ضريبة القيمة المضافة المستحقة', debit: revTaxAmt, credit: 0, memo: `VAT Reversal — Sale ${oldInv.invoiceNumber}` }] : []),
            ...(revArDelta < 0 ? [{ accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: Math.abs(revArDelta), credit: 0, memo: `AR Reversal — Sale ${oldInv.invoiceNumber}` }] : []),
            ...tenderJournalLines(reversalTenders, 'credit', `Reversal — Sale ${oldInv.invoiceNumber}`),
            ...(revArDelta > 0 ? [{ accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: 0, credit: revArDelta, memo: `AR Reversal — Sale ${oldInv.invoiceNumber}` }] : []),
            ...(revCogs > 0 ? [
              { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: revCogs, credit: 0, memo: `Inventory Return — Sale ${oldInv.invoiceNumber}` },
              { accountId: 'acc-cogs', accountName: 'Cost of Goods Sold', accountNameAr: 'تكلفة البضاعة المباعة', debit: 0, credit: revCogs, memo: `COGS Reversal — Sale ${oldInv.invoiceNumber}` },
            ] : []),
          ],
        });
        newData = appendDocumentAudit(newData, 'REVERSE', 'sale_invoice', oldInv.id, `Sale ${oldInv.invoiceNumber} reversed (${reversalWarehouseId}): ${reversed.reversalReason || 'No reason supplied'}`, reversedBy);
        return { ...state, data: newData };
      }
      const normalized = normalizeSaleInvoice(state.data, action.payload, oldInv, trustedActor);
      if (!normalized) return state;
      if (action.payload.items.length > 0 && normalized.items.length === 0) return state;
      const to = documentStatus(normalized);
      if (from === 'posted' && to === 'posted' && isSafeSaleCollectionUpdate({ ...oldInv, lifecycleStatus: 'posted' }, { ...action.payload, lifecycleStatus: documentStatus(action.payload) })) {
        const sale = snapshotSaleCosts(state.data, normalized, oldInv);
        const difference = round2(sale.paid - oldInv.paid);
        const effectiveRemaining = getInvoiceEffectiveRemaining(state.data, oldInv);
        const submittedSalePaid = round2(Math.min(Math.max(0, Number(action.payload.paid) || 0), sale.total));
        if (sale.paid !== submittedSalePaid || difference < 0 || difference > effectiveRemaining || !financialAccountsAreOpen(state.data, sale.tenders)) return state;
        const oldTenderIds = new Set(saleCollectionTenders(state.data, oldInv).map(tender => tender.id));
        const addedTenders = (sale.tenders || []).filter(tender => !oldTenderIds.has(tender.id));
        if (round2(addedTenders.reduce((sum, tender) => sum + tender.amount, 0)) !== difference) return state;
        newData = { ...state.data, salesInvoices: state.data.salesInvoices.map(invoice => invoice.id === oldInv.id ? sale : invoice) };
        const collectionStamp = new Date().toISOString();
        const operatorName = trustedActor?.name || sale.createdBy || 'System';
        for (const tender of addedTenders) {
          const account = newData.treasuryAccounts.find(item => item.id === tender.accountId)!;
          newData.treasuryAccounts = newData.treasuryAccounts.map(item => item.id === account.id ? { ...item, balance: round2(item.balance + tender.amount) } : item);
          newData.transactions = [...newData.transactions, { id: generateId('tr'), accountId: account.id, accountName: account.name, type: 'income', amount: tender.amount, description: `Sale ${sale.invoiceNumber}`, referenceNumber: sale.invoiceNumber, category: 'Sales', date: businessDay(state.data, collectionStamp, oldInv.branchId), createdAt: collectionStamp, createdBy: operatorName, branchId: sale.branchId, tenderId: tender.id }];
        }
        newData = syncOriginalSaleAfterReturnOrExchange(newData, oldInv.id);
        newData = recalcCustomerBalances(newData);
        if (difference > 0) {
          newData = requiredJournal(newData, {
            sourceType: 'payment',
            sourceId: oldInv.id, branchId: oldInv.branchId, tenderIds: addedTenders.map(t => t.id),
            description: `Collection for Sale ${oldInv.invoiceNumber}`,
            date: businessDay(state.data, collectionStamp, oldInv.branchId),
            createdBy: operatorName,
            lines: [
              ...tenderJournalLines(addedTenders, 'debit', `Collection — Sale ${oldInv.invoiceNumber}`),
              { accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: 0, credit: difference, memo: `Collection — Sale ${oldInv.invoiceNumber}` },
            ],
          });
        }
        newData = appendDocumentAudit(newData, 'COLLECTION', 'sale_invoice', oldInv.id, `Collected ${difference} for posted sale ${oldInv.invoiceNumber}`, operatorName);
        return { ...state, data: newData };
      }
      if (!canTransitionDocument(from, to)) return state;
      if (from === 'draft' && to !== 'posted') {
        newData = { ...state.data, salesInvoices: state.data.salesInvoices.map(invoice => invoice.id === oldInv.id ? normalized : invoice) };
        newData = appendDocumentAudit(newData, to === 'approved' ? 'APPROVE' : 'UPDATE_DRAFT', 'sale_invoice', oldInv.id, `Sale ${oldInv.invoiceNumber} ${to}`, normalized.createdBy);
        return { ...state, data: newData };
      }
      if (from === 'approved' && to === 'posted') {
        const posted = { ...normalized, postedAt: normalized.postedAt || new Date().toISOString(), postedBy: normalized.postedBy || normalized.createdBy };
        const withoutDraft = { ...state, data: { ...state.data, salesInvoices: state.data.salesInvoices.filter(invoice => invoice.id !== oldInv.id) } };
        const result = reduceCommand(withoutDraft, { type: 'ADD_SALE', payload: posted }, trustedActor);
        if (result === withoutDraft) return state;
        const data = appendDocumentAudit(result.data, 'POST', 'sale_invoice', oldInv.id, `Sale ${oldInv.invoiceNumber} posted (${posted.warehouseId})`, posted.postedBy || posted.createdBy);
        return { ...result, data };
      }
      return state;
    }

    case 'DELETE_SALE': {
      const inv = state.data.salesInvoices.find(s => s.id === action.payload);
      if (!inv || documentStatus(inv) !== 'draft') return state;
      newData = { ...state.data, salesInvoices: state.data.salesInvoices.filter(s => s.id !== action.payload) };
      // Drafts have never touched inventory, receivables, or treasury. Deleting
      // one is therefore a document-only operation.
      newData = appendDocumentAudit(newData, 'DELETE_DRAFT', 'sale_invoice', inv.id, `Sale draft ${inv.invoiceNumber} deleted`, inv.createdBy);
      return { ...state, data: newData };
    }

    case 'ADD_RETURN': {
      if (state.data.returns.some(document => document.id === action.payload.id || document.returnNumber === action.payload.returnNumber)) return state;
      let r = normalizeReturnInvoice(state.data, action.payload);
      if (r.items.length === 0) return state;
      const returnOriginal = r.originalInvoiceId ? state.data.salesInvoices.find(invoice => invoice.id === r.originalInvoiceId) : undefined;
      const returnBranchId = returnOriginal?.branchId || resolveDocumentBranch(state.data, r.branchId, r.createdById);
      if (returnBranchId === null || (returnOriginal && !canAccessExistingDocumentBranch(state.data, returnOriginal.branchId, r.createdById)) || (returnOriginal?.branchId && r.branchId && r.branchId !== returnOriginal.branchId)) return state;
      const returnActor = trustedActor ?? r.createdById;
      const returnWarehouseId = returnOriginal
        ? resolveLegacyReversalWarehouse(state.data, returnOriginal.warehouseId, r.warehouseId, returnActor, returnBranchId || undefined)
        : resolveDocumentWarehouse(state.data, r.warehouseId, returnActor, returnBranchId || undefined);
      if (!returnWarehouseId) return state;
      const pendingReturnCost = returnOriginal?.costPending || r.items.some(line => state.data.items.some(item => item.id === line.itemId && item.costRedacted));
      if (pendingReturnCost) r.items = r.items.map(line => ({ ...line, unitCost: undefined }));
      r = {
        ...r,
        businessDate: r.businessDate || businessDay(state.data, r.createdAt, returnBranchId),
        costPending: pendingReturnCost,
        warehouseId: returnWarehouseId,
        ...(returnBranchId ? { branchId: returnBranchId } : {}),
      };
      r = {
        ...r,
        issueSnapshot: r.issueSnapshot ?? createInvoiceIssueSnapshot(state.data, r, 'return'),
      };
      newData = { ...state.data, returns: [...(state.data.returns || []), r] };
      if (returnOriginal) newData = reverseSaleLoyalty(newData, returnOriginal, `return-loyalty:${r.id}`);
      // المرتجع يعيد الأصناف إلى مخزن المصدر
      r.items.forEach(it => {
        const existingItem = newData.items.find(candidate => candidate.id === it.itemId);
        const unitCost = it.unitCost ?? (existingItem ? getInventoryUnitCost(existingItem) : 0);
        newData.items = applyWeightedAverageReceipt(newData.items, it.itemId, it.quantity, unitCost, returnWarehouseId, newData);
      });
      // Refund only into the account that collected the original sale. A card
      // or wallet receipt must never drain the physical safe.
      if (r.refund > 0 && round2((r.refundTenders || []).reduce((sum, tender) => sum + tender.amount, 0)) !== r.refund) return state;
      if ((r.refundTenders || []).some(tender => !treasuryAccountIsOpen(state.data, state.data.treasuryAccounts.find(account => account.id === tender.accountId)))) return state;
      if (r.refund > 0 && !hasSufficientTreasuryBalance(state.data.treasuryAccounts, tenderDeltasMap(r.refundTenders, -1))) return state;
      const returnStamp = r.createdAt || new Date().toISOString();
      for (const tender of r.refundTenders || []) {
        const account = newData.treasuryAccounts.find(candidate => candidate.id === tender.accountId);
        if (!account) return state;
        newData.treasuryAccounts = newData.treasuryAccounts.map(candidate => candidate.id === account.id ? { ...candidate, balance: round2(candidate.balance - tender.amount) } : candidate);
        newData.transactions = [...newData.transactions, {
          id: generateId('tr'), accountId: account.id, accountName: account.name, type: 'expense', amount: tender.amount,
          description: `Return ${r.returnNumber}`, referenceNumber: r.returnNumber, category: 'Returns', date: r.businessDate!,
          createdAt: returnStamp, createdBy: r.createdBy || 'System', branchId: r.branchId, tenderId: tender.id,
        }];
      }
      newData = syncOriginalSaleAfterReturnOrExchange(newData, r.originalInvoiceId);
      newData = recalcCustomerBalances(newData);
      const returnTaxAmt = round2(Math.min(r.total, Math.max(0, Number(r.taxAmount) || 0)));
      const netReturnAmount = round2(r.total - returnTaxAmt);
      const returnArCredit = round2(Math.max(0, r.total - r.refund));
      const returnCogs = round2(r.items.reduce((sum, it) => sum + it.quantity * (it.unitCost ?? 0), 0));
      newData = requiredJournal(newData, {
        sourceType: 'return',
        sourceId: r.id, branchId: r.branchId, costPending: r.costPending,
        description: `Sales Return ${r.returnNumber}`,
        date: r.businessDate!,
        createdBy: r.createdBy || 'System',
        lines: [
          ...(netReturnAmount > 0 ? [{ accountId: 'acc-sales-returns', accountName: 'Sales Returns', accountNameAr: 'مردودات المبيعات', debit: netReturnAmount, credit: 0, memo: `Return ${r.returnNumber}` }] : []),
          ...(returnTaxAmt > 0 ? [{ accountId: 'acc-vat-output', accountName: 'VAT Output Liability', accountNameAr: 'ضريبة القيمة المضافة المستحقة', debit: returnTaxAmt, credit: 0, memo: `VAT Return — ${r.returnNumber}` }] : []),
          ...tenderJournalLines(r.refundTenders, 'credit', `Refund — Return ${r.returnNumber}`),
          ...(returnArCredit > 0
            ? (r.customerId
                ? [{ accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: 0, credit: returnArCredit, memo: `Credit — Return ${r.returnNumber}` }]
                : [{ accountId: 'acc-refund-credits-payable', accountName: 'Unrefunded Return Credits Payable', accountNameAr: 'مستحقات مرتجعات غير مصروفة', debit: 0, credit: returnArCredit, memo: `Walk-in Unrefunded Return ${r.returnNumber}` }])
            : []),
          ...(returnCogs > 0 ? [
            { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: returnCogs, credit: 0, memo: `Inventory Return — ${r.returnNumber}` },
            { accountId: 'acc-cogs', accountName: 'Cost of Goods Sold', accountNameAr: 'تكلفة البضاعة المباعة', debit: 0, credit: returnCogs, memo: `COGS Return — ${r.returnNumber}` },
          ] : []),
        ],
      });
      return { ...state, data: newData };
    }

    case 'ADD_EXCHANGE': {
      if (state.data.exchanges.some(document => document.id === action.payload.id || document.exchangeNumber === action.payload.exchangeNumber)) return state;
      const exchangeOriginal = action.payload.originalInvoiceId ? state.data.salesInvoices.find(invoice => invoice.id === action.payload.originalInvoiceId) : undefined;
      const exchangeBranchId = exchangeOriginal?.branchId || resolveDocumentBranch(state.data, action.payload.branchId, action.payload.createdById);
      if (exchangeBranchId === null || (exchangeOriginal && !canAccessExistingDocumentBranch(state.data, exchangeOriginal.branchId, action.payload.createdById)) || (exchangeOriginal?.branchId && action.payload.branchId && action.payload.branchId !== exchangeOriginal.branchId)) return state;
      const exchangeActor = trustedActor ?? action.payload.createdById;
      const returnWarehouseId = exchangeOriginal
        ? resolveLegacyReversalWarehouse(state.data, exchangeOriginal.warehouseId, action.payload.returnWarehouseId ?? action.payload.warehouseId, exchangeActor, exchangeBranchId || undefined)
        : resolveDocumentWarehouse(state.data, action.payload.returnWarehouseId ?? action.payload.warehouseId, exchangeActor, exchangeBranchId || undefined);
      if (!returnWarehouseId) return state;
      const replacementWarehouseId = resolveDocumentWarehouse(
        state.data,
        action.payload.replacementWarehouseId ?? action.payload.warehouseId ?? returnWarehouseId,
        exchangeActor,
        exchangeBranchId || undefined,
      );
      if (!replacementWarehouseId) return state;
      let ex = normalizeExchangeInvoice(state.data, action.payload, returnWarehouseId, replacementWarehouseId);
      if (ex.returnedItems.length === 0) return state;
      const requestedReplacementLines = (action.payload.newItems || []).filter(item => Number.isFinite(item.quantity) && item.quantity > 0);
      if (requestedReplacementLines.length > 0) {
        const fulfilledByItem = new Map<string, number>();
        ex.newItems.forEach(item => fulfilledByItem.set(item.itemId, roundStock((fulfilledByItem.get(item.itemId) || 0) + item.quantity)));
        const requestedByItem = new Map<string, number>();
        requestedReplacementLines.forEach(item => requestedByItem.set(item.itemId, roundStock((requestedByItem.get(item.itemId) || 0) + item.quantity)));
        for (const [itemId, reqQty] of requestedByItem.entries()) {
          if ((fulfilledByItem.get(itemId) || 0) + 0.0001 < reqQty) {
            return state;
          }
        }
      }
      if (!ex.customerId && Math.abs((ex.paid || 0) - (ex.priceDifference || 0)) >= 0.01) return state;
      ex = {
        ...ex,
        businessDate: ex.businessDate || businessDay(state.data, ex.createdAt, exchangeBranchId),
        costPending: exchangeOriginal?.costPending || ex.newItems.some(line => state.data.items.some(i => i.id === line.itemId && i.costRedacted)),
        warehouseId: replacementWarehouseId,
        returnWarehouseId,
        replacementWarehouseId,
        ...(exchangeBranchId ? { branchId: exchangeBranchId } : {}),
      };
      ex = {
        ...ex,
        issueSnapshot: ex.issueSnapshot ?? createInvoiceIssueSnapshot(state.data, ex, 'exchange'),
      };
      newData = { ...state.data, exchanges: [...(state.data.exchanges || []), ex] };
      if (exchangeOriginal) newData = reverseSaleLoyalty(newData, exchangeOriginal, `exchange-loyalty:${ex.id}`);
      // الأصناف المرتجعة تعود لمخزن الراجع، والبديلة تُخصم من مخزن البديل
      const exchangeAllowNegative = newData.sectorProfile?.allowNegativeStock === true;
      ex.returnedItems.forEach(it => {
        const existingItem = newData.items.find(candidate => candidate.id === it.itemId);
        const unitCost = it.unitCost ?? (existingItem ? getInventoryUnitCost(existingItem) : 0);
        newData.items = applyWeightedAverageReceipt(newData.items, it.itemId, it.quantity, unitCost, returnWarehouseId, newData);
      });
      const newExCogs = round2(ex.newItems.reduce((sum, it) => {
        const existingItem = newData.items.find(candidate => candidate.id === it.itemId);
        return sum + it.quantity * (it.unitCost ?? (existingItem ? getInventoryUnitCost(existingItem) : 0));
      }, 0));
      ex.newItems.forEach(it => { newData.items = adjustItemStock(newData.items, it.itemId, -it.quantity, exchangeAllowNegative, replacementWarehouseId, newData); });
      // A positive difference is a new collection into its tender account(s). A negative difference
      // is refunded only from the original collection account(s).
      const exStamp = ex.createdAt || new Date().toISOString();
      if (ex.paid < 0) {
        if (round2((ex.tenders || []).reduce((sum, tender) => sum + tender.amount, 0)) !== Math.abs(ex.paid)) return state;
        if ((ex.tenders || []).some(tender => !treasuryAccountIsOpen(state.data, state.data.treasuryAccounts.find(account => account.id === tender.accountId)))) return state;
        if (!hasSufficientTreasuryBalance(state.data.treasuryAccounts, tenderDeltasMap(ex.tenders, -1))) return state;
        for (const tender of ex.tenders || []) {
          const account = newData.treasuryAccounts.find(candidate => candidate.id === tender.accountId);
          if (!account) return state;
          newData.treasuryAccounts = newData.treasuryAccounts.map(candidate => candidate.id === account.id ? { ...candidate, balance: round2(candidate.balance - tender.amount) } : candidate);
          newData.transactions = [...newData.transactions, { id: generateId('tr'), accountId: account.id, accountName: account.name, type: 'expense', amount: tender.amount, description: `Exchange ${ex.exchangeNumber}`, referenceNumber: ex.exchangeNumber, category: 'Exchange', date: ex.businessDate!, createdAt: exStamp, createdBy: ex.createdBy || 'System', branchId: ex.branchId, tenderId: tender.id }];
        }
      } else if (ex.paid > 0) {
        if (round2((ex.tenders || []).reduce((sum, tender) => sum + tender.amount, 0)) !== ex.paid) return state;
        if (!financialAccountsAreOpen(state.data, ex.tenders)) return state;
        for (const tender of ex.tenders || []) {
          const account = newData.treasuryAccounts.find(candidate => candidate.id === tender.accountId);
          if (!account) return state;
          newData.treasuryAccounts = newData.treasuryAccounts.map(candidate => candidate.id === account.id ? { ...candidate, balance: round2(candidate.balance + tender.amount) } : candidate);
          newData.transactions = [...newData.transactions, { id: generateId('tr'), accountId: account.id, accountName: account.name, type: 'income', amount: tender.amount, description: `Exchange ${ex.exchangeNumber}`, referenceNumber: ex.exchangeNumber, category: 'Exchange', date: ex.businessDate!, createdAt: exStamp, createdBy: ex.createdBy || 'System', branchId: ex.branchId, tenderId: tender.id }];
        }
      }
      newData = syncOriginalSaleAfterReturnOrExchange(newData, ex.originalInvoiceId);
      newData = recalcCustomerBalances(newData);
      const returnedExTax = round2(Math.min(ex.returnedTotal, Math.max(0, Number(ex.returnedTaxAmount) || 0)));
      const netReturnedEx = round2(ex.returnedTotal - returnedExTax);
      const newExTax = round2(Math.min(ex.newTotal, Math.max(0, Number(ex.newTaxAmount) || 0)));
      const netNewEx = round2(ex.newTotal - newExTax);
      const netExRevenue = round2(ex.newTotal - ex.returnedTotal);
      const exArChange = round2(netExRevenue - ex.paid);
      const retExCogs = round2(ex.returnedItems.reduce((sum, it) => sum + it.quantity * (it.unitCost ?? 0), 0));
      const netExCogs = ex.costPending ? 0 : round2(newExCogs - retExCogs);
      newData = requiredJournal(newData, {
        sourceType: 'return',
        sourceId: ex.id, branchId: ex.branchId, costPending: ex.costPending,
        description: `Exchange ${ex.exchangeNumber}`,
        date: ex.businessDate!,
        createdBy: ex.createdBy || 'System',
        lines: [
          ...(netReturnedEx > 0 ? [{ accountId: 'acc-sales-returns', accountName: 'Sales Returns', accountNameAr: 'مردودات المبيعات', debit: netReturnedEx, credit: 0, memo: `Returned — Exchange ${ex.exchangeNumber}` }] : []),
          ...(returnedExTax > 0 ? [{ accountId: 'acc-vat-output', accountName: 'VAT Output Liability', accountNameAr: 'ضريبة القيمة المضافة المستحقة', debit: returnedExTax, credit: 0, memo: `VAT Return — Exchange ${ex.exchangeNumber}` }] : []),
          ...(netNewEx > 0 ? [{ accountId: 'acc-sales-revenue', accountName: 'Sales Revenue', accountNameAr: 'إيرادات المبيعات', debit: 0, credit: netNewEx, memo: `New Items — Exchange ${ex.exchangeNumber}` }] : []),
          ...(newExTax > 0 ? [{ accountId: 'acc-vat-output', accountName: 'VAT Output Liability', accountNameAr: 'ضريبة القيمة المضافة المستحقة', debit: 0, credit: newExTax, memo: `VAT Output — Exchange ${ex.exchangeNumber}` }] : []),
          ...(ex.paid > 0 ? tenderJournalLines(ex.tenders, 'debit', `Collection — Exchange ${ex.exchangeNumber}`) : []),
          ...(ex.paid < 0 ? tenderJournalLines(ex.tenders, 'credit', `Refund — Exchange ${ex.exchangeNumber}`) : []),
          ...(exArChange > 0 ? [{ accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: exArChange, credit: 0, memo: `AR Debit — Exchange ${ex.exchangeNumber}` }] : []),
          ...(exArChange < 0 ? [{ accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: 0, credit: Math.abs(exArChange), memo: `AR Credit — Exchange ${ex.exchangeNumber}` }] : []),
          ...(netExCogs > 0 ? [
            { accountId: 'acc-cogs', accountName: 'Cost of Goods Sold', accountNameAr: 'تكلفة البضاعة المباعة', debit: netExCogs, credit: 0, memo: `Net COGS — Exchange ${ex.exchangeNumber}` },
            { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: 0, credit: netExCogs, memo: `Net Inventory — Exchange ${ex.exchangeNumber}` },
          ] : []),
          ...(netExCogs < 0 ? [
            { accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: Math.abs(netExCogs), credit: 0, memo: `Net Inventory Return — Exchange ${ex.exchangeNumber}` },
            { accountId: 'acc-cogs', accountName: 'Cost of Goods Sold', accountNameAr: 'تكلفة البضاعة المباعة', debit: 0, credit: Math.abs(netExCogs), memo: `Net COGS Reversal — Exchange ${ex.exchangeNumber}` },
          ] : []),
        ],
      });
      return { ...state, data: newData };
    }

    case 'ADD_CUSTOMER_ADJUSTMENT': {
      newData = { ...state.data, customerAdjustments: [...(state.data.customerAdjustments || []), { ...action.payload, businessDate: businessDay(state.data, action.payload.createdAt) }] };
      newData = recalcCustomerBalances(newData);
      const adjAmt = round2(Number(action.payload.amount) || 0);
      if (adjAmt !== 0) {
        const absAdj = Math.abs(adjAmt);
        newData = requiredJournal(newData, {
          sourceType: 'adjustment',
          sourceId: `cust-adj:${action.payload.id}`,
          description: `Customer Adjustment — ${action.payload.reason || action.payload.customerId}`,
          date: businessDay(state.data, action.payload.createdAt),
          createdBy: action.payload.createdBy || 'System',
          lines: adjAmt > 0
            ? [
                { accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: absAdj, credit: 0, memo: action.payload.reason },
                { accountId: 'acc-other-income', accountName: 'Other Operating Income', accountNameAr: 'إيرادات تشغيلية أخرى', debit: 0, credit: absAdj, memo: action.payload.reason },
              ]
            : [
                { accountId: 'acc-sales-returns', accountName: 'Sales Returns', accountNameAr: 'مردودات المبيعات', debit: absAdj, credit: 0, memo: action.payload.reason },
                { accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: 0, credit: absAdj, memo: action.payload.reason },
              ],
        });
      }
      return { ...state, data: newData };
    }

    case 'ADD_CREDIT_DEBIT_NOTE': {
      const rawNote = action.payload;
      if ((state.data.creditDebitNotes || []).some(existing => existing.id === rawNote.id || existing.number === rawNote.number)) return state;
      const noteBranchId = resolveDocumentBranch(state.data, rawNote.branchId, trustedActor?.id || rawNote.createdById);
      if (noteBranchId === null) return state;
      const netAmount = round2(Math.max(0, Number(rawNote.amount) || 0));
      const taxAmount = round2(Math.max(0, Number(rawNote.taxAmount) || 0));
      const total = round2(Math.max(0, Number(rawNote.totalInclTax ?? (netAmount + taxAmount)) || 0));
      const settlementMode: 'account' | 'cash' = rawNote.settlementMode === 'cash' ? 'cash' : 'account';
      const note: CreditDebitNote = {
        ...rawNote,
        businessDate: businessDay(state.data, rawNote.createdAt, noteBranchId),
        amount: netAmount,
        taxAmount,
        totalInclTax: total,
        settlementMode,
        ...(noteBranchId ? { branchId: noteBranchId } : {}),
      };
      const isCredit = note.direction === 'credit';
      const targetSafe = settlementMode === 'cash' && total > 0
        ? (rawNote.treasuryAccountId
            ? state.data.treasuryAccounts.find(a => a.id === rawNote.treasuryAccountId && a.isActive && (!noteBranchId || !a.branchId || a.branchId === noteBranchId))
            : state.data.treasuryAccounts.find(a => a.type === 'safe' && a.isActive && (!noteBranchId || !a.branchId || a.branchId === noteBranchId)))
        : undefined;
      if (settlementMode === 'cash' && total > 0) {
        if (!targetSafe || isTreasuryAccountLocked(state.data, targetSafe.id)) return state;
        const cashOutflow = (note.partyType === 'customer' && isCredit) || (note.partyType === 'supplier' && !isCredit);
        if (cashOutflow && round2(targetSafe.balance - total) < 0) return state;
      }

      newData = { ...state.data, creditDebitNotes: [...(state.data.creditDebitNotes || []), note] };
      const noteDate = note.businessDate!;
      const noteStamp = note.createdAt || new Date().toISOString();
      const baseNet = round2(Math.max(0, total - taxAmount));

      if (settlementMode === 'cash' && targetSafe && total > 0) {
        const cashDelta = note.partyType === 'customer' ? (isCredit ? -total : total) : (isCredit ? total : -total);
        newData.treasuryAccounts = newData.treasuryAccounts.map(a =>
          a.id === targetSafe.id ? { ...a, balance: round2(a.balance + cashDelta) } : a,
        );
        newData.transactions = [...newData.transactions, {
          id: generateId('tr'),
          accountId: targetSafe.id,
          accountName: targetSafe.name,
          type: cashDelta >= 0 ? 'income' : 'expense',
          amount: total,
          description: `${isCredit ? 'Credit Note' : 'Debit Note'} ${note.number}`,
          referenceNumber: note.number,
          category: 'Notes',
          date: noteDate,
          createdAt: noteStamp,
          createdBy: note.createdBy || 'System',
          branchId: note.branchId,
        }];
        if (note.partyType === 'customer') {
          newData = requiredJournal(newData, {
            sourceType: 'payment',
            sourceId: note.id, branchId: note.branchId,
            description: `Customer ${isCredit ? 'Credit Note' : 'Debit Note'} (Cash) ${note.number}`,
            date: noteDate,
            createdBy: note.createdBy || 'System',
            lines: isCredit
              ? [
                  ...(baseNet > 0 ? [{ accountId: 'acc-sales-returns', accountName: 'Sales Returns', accountNameAr: 'مردودات المبيعات', debit: baseNet, credit: 0, memo: `Credit Note ${note.number}` }] : []),
                  ...(taxAmount > 0 ? [{ accountId: 'acc-vat-output', accountName: 'VAT Output Liability', accountNameAr: 'ضريبة القيمة المضافة المستحقة', debit: taxAmount, credit: 0, memo: `VAT — Credit Note ${note.number}` }] : []),
                  { accountId: targetSafe.id, accountName: targetSafe.name, debit: 0, credit: total, memo: `Credit Note ${note.number}` },
                ]
              : [
                  { accountId: targetSafe.id, accountName: targetSafe.name, debit: total, credit: 0, memo: `Debit Note ${note.number}` },
                  ...(baseNet > 0 ? [{ accountId: 'acc-other-income', accountName: 'Other Operating Income', accountNameAr: 'إيرادات تشغيلية أخرى', debit: 0, credit: baseNet, memo: `Debit Note ${note.number}` }] : []),
                  ...(taxAmount > 0 ? [{ accountId: 'acc-vat-output', accountName: 'VAT Output Liability', accountNameAr: 'ضريبة القيمة المضافة المستحقة', debit: 0, credit: taxAmount, memo: `VAT — Debit Note ${note.number}` }] : []),
                ],
          });
        } else {
          newData = requiredJournal(newData, {
            sourceType: 'payment',
            sourceId: note.id, branchId: note.branchId,
            description: `Supplier ${isCredit ? 'Credit Note' : 'Debit Note'} (Cash) ${note.number}`,
            date: noteDate,
            createdBy: note.createdBy || 'System',
            lines: isCredit
              ? [
                  { accountId: targetSafe.id, accountName: targetSafe.name, debit: total, credit: 0, memo: `Supplier Credit Note ${note.number}` },
                  ...(baseNet > 0 ? [{ accountId: 'acc-other-income', accountName: 'Other Operating Income', accountNameAr: 'إيرادات تشغيلية أخرى', debit: 0, credit: baseNet, memo: `Supplier Credit Note ${note.number}` }] : []),
                  ...(taxAmount > 0 ? [{ accountId: 'acc-vat-input', accountName: 'VAT Input Recoverable', accountNameAr: 'ضريبة القيمة المضافة (مدخلات)', debit: 0, credit: taxAmount, memo: `VAT — Supplier Credit Note ${note.number}` }] : []),
                ]
              : [
                  ...(baseNet > 0 ? [{ accountId: 'acc-operating-expense', accountName: 'Operating Expense', accountNameAr: 'مصروفات تشغيلية', debit: baseNet, credit: 0, memo: `Supplier Debit Note ${note.number}` }] : []),
                  ...(taxAmount > 0 ? [{ accountId: 'acc-vat-input', accountName: 'VAT Input Recoverable', accountNameAr: 'ضريبة القيمة المضافة (مدخلات)', debit: taxAmount, credit: 0, memo: `VAT — Supplier Debit Note ${note.number}` }] : []),
                  { accountId: targetSafe.id, accountName: targetSafe.name, debit: 0, credit: total, memo: `Supplier Debit Note ${note.number}` },
                ],
          });
        }
      } else if (total > 0) {
        if (note.partyType === 'customer') {
          newData = requiredJournal(newData, {
            sourceType: 'adjustment',
            sourceId: note.id, branchId: note.branchId,
            description: `Customer ${isCredit ? 'Credit Note' : 'Debit Note'} ${note.number}`,
            date: noteDate,
            createdBy: note.createdBy || 'System',
            lines: isCredit
              ? [
                  ...(baseNet > 0 ? [{ accountId: 'acc-sales-returns', accountName: 'Sales Returns', accountNameAr: 'مردودات المبيعات', debit: baseNet, credit: 0, memo: `Credit Note ${note.number}` }] : []),
                  ...(taxAmount > 0 ? [{ accountId: 'acc-vat-output', accountName: 'VAT Output Liability', accountNameAr: 'ضريبة القيمة المضافة المستحقة', debit: taxAmount, credit: 0, memo: `VAT — Credit Note ${note.number}` }] : []),
                  { accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: 0, credit: total, memo: `Credit Note ${note.number}` },
                ]
              : [
                  { accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: total, credit: 0, memo: `Debit Note ${note.number}` },
                  ...(baseNet > 0 ? [{ accountId: 'acc-other-income', accountName: 'Other Operating Income', accountNameAr: 'إيرادات تشغيلية أخرى', debit: 0, credit: baseNet, memo: `Debit Note ${note.number}` }] : []),
                  ...(taxAmount > 0 ? [{ accountId: 'acc-vat-output', accountName: 'VAT Output Liability', accountNameAr: 'ضريبة القيمة المضافة المستحقة', debit: 0, credit: taxAmount, memo: `VAT — Debit Note ${note.number}` }] : []),
                ],
          });
        } else {
          // Account-mode supplier credit reduces AP; supplier debit increases AP.
          const apDelta = isCredit ? -total : total;
          newData.suppliers = newData.suppliers.map(supplier =>
            supplier.id === note.partyId ? { ...supplier, balance: round2(supplier.balance + apDelta) } : supplier,
          );
          newData = requiredJournal(newData, {
            sourceType: 'adjustment',
            sourceId: note.id, branchId: note.branchId,
            description: `Supplier ${isCredit ? 'Credit Note' : 'Debit Note'} ${note.number}`,
            date: noteDate,
            createdBy: note.createdBy || 'System',
            lines: isCredit
              ? [
                  { accountId: 'acc-payable', accountName: 'Accounts Payable', accountNameAr: 'الذمم الدائنة (الموردون)', debit: total, credit: 0, memo: `Supplier Credit Note ${note.number}` },
                  ...(baseNet > 0 ? [{ accountId: 'acc-other-income', accountName: 'Other Operating Income', accountNameAr: 'إيرادات تشغيلية أخرى', debit: 0, credit: baseNet, memo: `Supplier Credit Note ${note.number}` }] : []),
                  ...(taxAmount > 0 ? [{ accountId: 'acc-vat-input', accountName: 'VAT Input Recoverable', accountNameAr: 'ضريبة القيمة المضافة (مدخلات)', debit: 0, credit: taxAmount, memo: `VAT — Supplier Credit Note ${note.number}` }] : []),
                ]
              : [
                  ...(baseNet > 0 ? [{ accountId: 'acc-operating-expense', accountName: 'Operating Expense', accountNameAr: 'مصروفات تشغيلية', debit: baseNet, credit: 0, memo: `Supplier Debit Note ${note.number}` }] : []),
                  ...(taxAmount > 0 ? [{ accountId: 'acc-vat-input', accountName: 'VAT Input Recoverable', accountNameAr: 'ضريبة القيمة المضافة (مدخلات)', debit: taxAmount, credit: 0, memo: `VAT — Supplier Debit Note ${note.number}` }] : []),
                  { accountId: 'acc-payable', accountName: 'Accounts Payable', accountNameAr: 'الذمم الدائنة (الموردون)', debit: 0, credit: total, memo: `Supplier Debit Note ${note.number}` },
                ],
          });
        }
      }
      newData = recalcCustomerBalances(newData);
      return { ...state, data: newData };
    }

    case 'ADD_AUDIT_LOG':
      newData = { ...state.data, auditLogs: [action.payload, ...(state.data.auditLogs || [])].slice(0, 1000) };
      return { ...state, data: newData };

    case 'ADD_PURCHASE': {
      if (state.data.purchaseInvoices.some(invoice => invoice.id === action.payload.id || invoice.invoiceNumber === action.payload.invoiceNumber)) return state;
      const purchaseBranchId = resolveDocumentBranch(state.data, action.payload.branchId, action.payload.createdById);
      if (purchaseBranchId === null) return state;
      const purchaseWarehouseId = resolveDocumentWarehouse(
        state.data,
        action.payload.warehouseId,
        trustedActor ?? action.payload.createdById,
        purchaseBranchId || undefined,
      );
      if (!purchaseWarehouseId) return state;
      const purchase = { ...normalizePurchaseInvoice(state.data, action.payload), warehouseId: purchaseWarehouseId };
      if (!purchase.supplierId || purchase.items.length === 0) return state;
      if (purchase.lifecycleStatus === 'reversed') return state;
      const submittedPurchasePaid = round2(Math.min(Math.max(0, Number(action.payload.paid) || 0), purchase.total));
      if (purchase.paid !== submittedPurchasePaid || (purchase.paid > 0 && !financialAccountsAreOpen(state.data, purchase.tenders))) return state;
      if (purchase.lifecycleStatus !== 'posted') {
        newData = { ...state.data, purchaseInvoices: [...state.data.purchaseInvoices, purchase] };
        newData = appendDocumentAudit(newData, purchase.lifecycleStatus === 'approved' ? 'APPROVE' : 'CREATE_DRAFT', 'purchase_invoice', purchase.id, `Purchase ${purchase.invoiceNumber} ${purchase.lifecycleStatus} (${purchaseWarehouseId})`, purchase.createdBy);
        return { ...state, data: newData };
      }
      if (purchase.paid > 0 && !hasSufficientTreasuryBalance(state.data.treasuryAccounts, tenderDeltasMap(purchase.tenders, -1))) return state;
      // Snapshot prior quantity and weighted average cost before updating stock so reversals restore exact cost.
      const previousAverageCosts: Record<string, { quantity: number; averageCost: number }> = {};
      for (const purchasedItem of purchase.items) {
        if (!previousAverageCosts[purchasedItem.itemId]) {
          const current = state.data.items.find(item => item.id === purchasedItem.itemId);
          if (current) {
            previousAverageCosts[purchasedItem.itemId] = {
              quantity: Number(current.stockQuantity) || 0,
              averageCost: getInventoryUnitCost(current),
            };
          }
        }
      }
      const supplierBefore = state.data.suppliers.find(s => s.id === purchase.supplierId);
      const purchaseWithPrev: PurchaseInvoice = {
        ...purchase,
        businessDate: purchase.businessDate || businessDay(state.data, purchase.postedAt || purchase.createdAt, purchase.branchId),
        previousBalance: typeof purchase.previousBalance === 'number' ? purchase.previousBalance : (supplierBefore ? round2(supplierBefore.balance) : 0),
        paidAtIssue: purchase.paidAtIssue ?? purchase.paid,
        previousAverageCosts,
      };
      const purchaseWithSnapshot: PurchaseInvoice = {
        ...purchaseWithPrev,
        issueSnapshot: purchaseWithPrev.issueSnapshot ?? createInvoiceIssueSnapshot(state.data, purchaseWithPrev, 'purchase'),
      };
      newData = { ...state.data, purchaseInvoices: [...state.data.purchaseInvoices, purchaseWithSnapshot] };
      // Update item stock & optional batch/expiry metadata in target warehouse
      const landedCosts = purchaseLandedUnitCosts(purchaseWithSnapshot);
      purchaseWithSnapshot.items.forEach(purchasedItem => {
        newData.items = applyWeightedAverageReceipt(
          newData.items,
          purchasedItem.itemId,
          purchasedItem.quantity,
          landedCosts.get(purchasedItem.itemId) ?? purchasedItem.unitPrice,
          purchaseWarehouseId,
          newData,
        );
        if (purchasedItem.batchNumber || purchasedItem.expiryDate) {
          newData.items = newData.items.map(item =>
            item.id === purchasedItem.itemId
              ? {
                  ...item,
                  ...(purchasedItem.batchNumber ? { batchNumber: purchasedItem.batchNumber } : {}),
                  ...(purchasedItem.expiryDate ? { expiryDate: purchasedItem.expiryDate } : {}),
                }
              : item,
          );
        }
      });
      // المورد يُسجّل عليه المتبقي فقط، وليس إجمالي فاتورة تم دفع جزء منها.
      newData.suppliers = newData.suppliers.map(supplier =>
        supplier.id === purchaseWithSnapshot.supplierId
          ? { ...supplier, balance: round2(supplier.balance + purchaseWithSnapshot.remaining) }
          : supplier,
      );
      // Deduct from treasury if paid > 0
      const purchaseStamp = purchaseWithSnapshot.postedAt || purchaseWithSnapshot.createdAt || new Date().toISOString();
      const purchaseDate = purchaseWithSnapshot.businessDate!;
      for (const tender of purchaseWithSnapshot.tenders || []) {
        const account = newData.treasuryAccounts.find(candidate => candidate.id === tender.accountId)!;
        newData.treasuryAccounts = newData.treasuryAccounts.map(candidate => candidate.id === account.id ? { ...candidate, balance: round2(candidate.balance - tender.amount) } : candidate);
        newData.transactions = [...newData.transactions, { id: generateId('tr'), accountId: account.id, accountName: account.name, type: 'expense', amount: tender.amount, description: `Payment to ${purchaseWithSnapshot.supplierName} — PO ${purchaseWithSnapshot.invoiceNumber}`, referenceNumber: purchaseWithSnapshot.invoiceNumber, category: 'Purchases', date: purchaseDate, createdAt: purchaseStamp, createdBy: purchaseWithSnapshot.createdBy || 'System', branchId: purchaseWithSnapshot.branchId, tenderId: tender.id }];
      }
      const purchaseVatAmt = round2(Math.min(purchaseWithSnapshot.total, Math.max(0, Number(purchaseWithSnapshot.taxAmount) || 0)));
      const purchaseInventoryAmt = round2(purchaseWithSnapshot.total - purchaseVatAmt);
      newData = requiredJournal(newData, {
        sourceType: 'purchase',
        sourceId: purchaseWithSnapshot.id, branchId: purchaseWithSnapshot.branchId,
        description: `Purchase ${purchaseWithSnapshot.invoiceNumber}`,
        date: purchaseDate,
        createdBy: purchaseWithSnapshot.createdBy || 'System',
        lines: [
          ...(purchaseInventoryAmt > 0 ? [{ accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: purchaseInventoryAmt, credit: 0, memo: `Purchase ${purchaseWithSnapshot.invoiceNumber}` }] : []),
          ...(purchaseVatAmt > 0 ? [{ accountId: 'acc-vat-input', accountName: 'VAT Input Recoverable', accountNameAr: 'ضريبة القيمة المضافة (مدخلات)', debit: purchaseVatAmt, credit: 0, memo: `VAT Input — PO ${purchaseWithSnapshot.invoiceNumber}` }] : []),
          ...tenderJournalLines(purchaseWithSnapshot.tenders, 'credit', `Purchase ${purchaseWithSnapshot.invoiceNumber}`),
          ...(purchaseWithSnapshot.remaining > 0 ? [{ accountId: 'acc-payable', accountName: 'Accounts Payable', accountNameAr: 'الذمم الدائنة (الموردون)', debit: 0, credit: purchaseWithSnapshot.remaining, memo: `Purchase ${purchaseWithSnapshot.invoiceNumber}` }] : []),
        ],
      });
      return { ...state, data: newData };
    }

    case 'UPDATE_PURCHASE': {
      const oldInv = state.data.purchaseInvoices.find(purchase => purchase.id === action.payload.id)!;
      if (!oldInv) return state;
      if (!canAccessExistingDocumentBranch(state.data, oldInv.branchId, trustedActor?.id || action.payload.createdById)) return state;
      if (resolveDocumentBranch(state.data, action.payload.branchId, trustedActor?.id || action.payload.createdById) === null) return state;
      const purchase = normalizePurchaseInvoice(state.data, action.payload);
      if (!purchase.supplierId || purchase.items.length === 0) return state;
      const from = documentStatus(oldInv);
      const to = documentStatus(purchase);
      if (from === 'posted' && to === 'posted' && isSafePurchasePaymentUpdate({ ...oldInv, lifecycleStatus: 'posted' }, { ...action.payload, lifecycleStatus: documentStatus(action.payload) })) {
        const difference = round2(purchase.paid - oldInv.paid);
        const effectiveRemaining = getInvoiceEffectiveRemaining(state.data, oldInv);
        const submittedPurchasePaid = round2(Math.min(Math.max(0, Number(action.payload.paid) || 0), purchase.total));
        if (purchase.paid !== submittedPurchasePaid || difference < 0 || difference > effectiveRemaining || !financialAccountsAreOpen(state.data, purchase.tenders)) return state;
        const oldTenderIds = new Set(purchasePaymentTenders(state.data, oldInv).map(tender => tender.id));
        const addedTenders = (purchase.tenders || []).filter(tender => !oldTenderIds.has(tender.id));
        if (round2(addedTenders.reduce((sum, tender) => sum + tender.amount, 0)) !== difference) return state;
        if (difference > 0 && !hasSufficientTreasuryBalance(state.data.treasuryAccounts, tenderDeltasMap(addedTenders, -1))) return state;
        const updatedPurchase: PurchaseInvoice = { ...purchase, previousAverageCosts: oldInv.previousAverageCosts };
        newData = { ...state.data, purchaseInvoices: state.data.purchaseInvoices.map(invoice => invoice.id === oldInv.id ? updatedPurchase : invoice) };
        const payStamp = new Date().toISOString();
        for (const tender of addedTenders) {
          const account = newData.treasuryAccounts.find(candidate => candidate.id === tender.accountId)!;
          newData.treasuryAccounts = newData.treasuryAccounts.map(candidate => candidate.id === account.id ? { ...candidate, balance: round2(candidate.balance - tender.amount) } : candidate);
          newData.transactions = [...newData.transactions, { id: generateId('tr'), accountId: account.id, accountName: account.name, type: 'expense', amount: tender.amount, description: `Payment to ${updatedPurchase.supplierName} — PO ${updatedPurchase.invoiceNumber}`, referenceNumber: updatedPurchase.invoiceNumber, category: 'Purchases', date: businessDay(state.data, payStamp, oldInv.branchId), createdAt: payStamp, createdBy: updatedPurchase.createdBy || 'System', branchId: updatedPurchase.branchId, tenderId: tender.id }];
        }
        newData.suppliers = newData.suppliers.map(supplier => supplier.id === oldInv.supplierId ? { ...supplier, balance: round2(supplier.balance - difference) } : supplier);
        if (difference > 0) {
          newData = requiredJournal(newData, {
            sourceType: 'payment',
            sourceId: oldInv.id, branchId: oldInv.branchId, tenderIds: addedTenders.map(t => t.id),
            description: `Supplier Payment for PO ${oldInv.invoiceNumber}`,
            date: businessDay(state.data, payStamp, oldInv.branchId),
            createdBy: updatedPurchase.createdBy || 'System',
            lines: [
              { accountId: 'acc-payable', accountName: 'Accounts Payable', accountNameAr: 'الذمم الدائنة (الموردون)', debit: difference, credit: 0, memo: `PO ${oldInv.invoiceNumber}` },
              ...tenderJournalLines(addedTenders, 'credit', `PO ${oldInv.invoiceNumber}`),
            ],
          });
        }
        newData = appendDocumentAudit(newData, 'PAY_SUPPLIER', 'purchase_invoice', oldInv.id, `Paid ${difference} for posted purchase ${oldInv.invoiceNumber}`, updatedPurchase.createdBy);
        return { ...state, data: newData };
      }
      if (!canTransitionDocument(from, to)) return state;
      if (from === 'draft' && to !== 'posted') {
        const draftWarehouseId = resolveDocumentWarehouse(
          state.data,
          action.payload.warehouseId ?? oldInv.warehouseId,
          trustedActor ?? action.payload.createdById,
          purchase.branchId,
        );
        if (!draftWarehouseId) return state;
        const nextPurchase: PurchaseInvoice = { ...purchase, warehouseId: draftWarehouseId };
        newData = { ...state.data, purchaseInvoices: state.data.purchaseInvoices.map(invoice => invoice.id === oldInv.id ? nextPurchase : invoice) };
        newData = appendDocumentAudit(newData, to === 'approved' ? 'APPROVE' : 'UPDATE_DRAFT', 'purchase_invoice', oldInv.id, `Purchase ${oldInv.invoiceNumber} ${to}`, nextPurchase.createdBy);
        return { ...state, data: newData };
      }
      if (from === 'approved' && to === 'posted') {
        const postedWarehouseId = resolveDocumentWarehouse(
          state.data,
          action.payload.warehouseId ?? oldInv.warehouseId,
          trustedActor ?? action.payload.createdById,
          purchase.branchId,
        );
        if (!postedWarehouseId) return state;
        const posted: PurchaseInvoice = { ...purchase, warehouseId: postedWarehouseId, postedAt: purchase.postedAt || new Date().toISOString(), postedBy: purchase.postedBy || purchase.createdBy };
        const withoutDraft = { ...state, data: { ...state.data, purchaseInvoices: state.data.purchaseInvoices.filter(invoice => invoice.id !== oldInv.id) } };
        const result = reduceCommand(withoutDraft, { type: 'ADD_PURCHASE', payload: posted }, trustedActor);
        if (result === withoutDraft) return state;
        const data = appendDocumentAudit(result.data, 'POST', 'purchase_invoice', oldInv.id, `Purchase ${oldInv.invoiceNumber} posted`, posted.postedBy || posted.createdBy);
        return { ...result, data };
      }
      if (hasPurchaseDownstreamDocuments(state.data, oldInv)) return state;
      const reversalWarehouseId = resolveLegacyReversalWarehouse(
        state.data,
        oldInv.warehouseId,
        action.payload.warehouseId,
        trustedActor ?? action.payload.createdById,
        oldInv.branchId,
      );
      if (!reversalWarehouseId) return state;
      const allowNegPurchaseRev = state.data.sectorProfile?.allowNegativeStock === true;
      if (!allowNegPurchaseRev) {
        const revNeedByItem = new Map<string, number>();
        oldInv.items.forEach(line => revNeedByItem.set(line.itemId, roundStock((revNeedByItem.get(line.itemId) || 0) + line.quantity)));
        for (const [itemId, need] of revNeedByItem.entries()) {
          const found = state.data.items.find(candidate => candidate.id === itemId);
          const avail = found ? getItemWarehouseQuantity(found, reversalWarehouseId, getItemInTransitQuantity(state.data, itemId)) : 0;
          if (need > avail + 1e-6) return state;
        }
      }
      const reversalTenders = purchasePaymentTenders(state.data, oldInv);
      if (oldInv.paid > 0 && !financialAccountsAreOpen(state.data, reversalTenders)) return state;
      const now = new Date().toISOString();
      const reversed = { ...oldInv, warehouseId: reversalWarehouseId, lifecycleStatus: 'reversed' as const, reversedAt: now, reversalDate: businessDay(state.data, now, oldInv.branchId), reversedBy: purchase.reversedBy || purchase.createdBy || 'System', reversalReason: String(purchase.reversalReason || '').slice(0, 500), reversalOf: oldInv.id };
      newData = { ...state.data, purchaseInvoices: state.data.purchaseInvoices.map(invoice => invoice.id === oldInv.id ? reversed : invoice) };
      newData.items = reversePurchaseStockAndCost(
        newData.items,
        oldInv,
        purchaseLandedUnitCosts(oldInv),
        allowNegPurchaseRev,
        reversalWarehouseId,
        newData,
      );
      newData.suppliers = newData.suppliers.map(supplier => supplier.id === oldInv.supplierId ? { ...supplier, balance: round2(supplier.balance - oldInv.remaining) } : supplier);
      for (const tender of reversalTenders) {
        const account = newData.treasuryAccounts.find(candidate => candidate.id === tender.accountId)!;
        newData.treasuryAccounts = newData.treasuryAccounts.map(candidate => candidate.id === account.id ? { ...candidate, balance: round2(candidate.balance + tender.amount) } : candidate);
        newData.transactions = [...newData.transactions, { id: generateId('tr'), accountId: account.id, accountName: account.name, type: 'income', amount: tender.amount, description: `Reversal of purchase ${oldInv.invoiceNumber}`, referenceNumber: `REV-${oldInv.invoiceNumber}`, category: 'Purchase reversal', date: reversed.reversalDate!, createdAt: now, createdBy: reversed.reversedBy, branchId: oldInv.branchId, tenderId: tender.id }];
      }
      const revPurchaseVatAmt = round2(Math.min(oldInv.total, Math.max(0, Number(oldInv.taxAmount) || 0)));
      const revPurchaseInvAmt = round2(oldInv.total - revPurchaseVatAmt);
      newData = requiredJournal(newData, {
        sourceType: 'purchase',
        sourceId: `rev:${oldInv.id}`, branchId: oldInv.branchId,
        description: `Reversal of Purchase ${oldInv.invoiceNumber}`,
        date: reversed.reversalDate!,
        createdBy: reversed.reversedBy,
        lines: [
          ...tenderJournalLines(reversalTenders, 'debit', `Reversal — PO ${oldInv.invoiceNumber}`),
          ...(oldInv.remaining > 0 ? [{ accountId: 'acc-payable', accountName: 'Accounts Payable', accountNameAr: 'الذمم الدائنة (الموردون)', debit: oldInv.remaining, credit: 0, memo: `Reversal — PO ${oldInv.invoiceNumber}` }] : []),
          ...(revPurchaseInvAmt > 0 ? [{ accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: 0, credit: revPurchaseInvAmt, memo: `Reversal — PO ${oldInv.invoiceNumber}` }] : []),
          ...(revPurchaseVatAmt > 0 ? [{ accountId: 'acc-vat-input', accountName: 'VAT Input Recoverable', accountNameAr: 'ضريبة القيمة المضافة (مدخلات)', debit: 0, credit: revPurchaseVatAmt, memo: `VAT Reversal — PO ${oldInv.invoiceNumber}` }] : []),
        ],
      });
      newData = appendDocumentAudit(newData, 'REVERSE', 'purchase_invoice', oldInv.id, `Purchase ${oldInv.invoiceNumber} reversed: ${reversed.reversalReason || 'No reason supplied'}`, reversed.reversedBy);
      return { ...state, data: newData };
    }

    case 'DELETE_PURCHASE': {
      const invoice = state.data.purchaseInvoices.find(existing => existing.id === action.payload);
      if (!invoice || documentStatus(invoice) !== 'draft') return state;
      newData = { ...state.data, purchaseInvoices: state.data.purchaseInvoices.filter(existing => existing.id !== invoice.id) };
      newData = appendDocumentAudit(newData, 'DELETE_DRAFT', 'purchase_invoice', invoice.id, `Purchase draft ${invoice.invoiceNumber} deleted`, invoice.createdBy);
      return { ...state, data: newData };
    }

    case 'ADD_TRANSACTION': {
      const transaction = normalizeTreasuryTransaction(state.data, action.payload);
      if (!transaction || state.data.transactions.some(t => t.id === transaction.id)) return state;
      const targetAccount = state.data.treasuryAccounts.find(account => account.id === transaction.accountId);
      if (!targetAccount || !treasuryAccountIsOpen(state.data, targetAccount)) return state;
      const delta = round2(getTreasurySignedDelta(transaction.type, transaction.amount));
      if (delta < 0 && !hasSufficientTreasuryBalance(state.data.treasuryAccounts, new Map([[targetAccount.id, delta]]))) return state;
      newData = { ...state.data, transactions: [...state.data.transactions, transaction] };
      newData.treasuryAccounts = newData.treasuryAccounts.map(a =>
        a.id === targetAccount.id ? { ...a, balance: round2(a.balance + delta) } : a
      );
      if (isManagedFinancialTransaction(newData, transaction)) return state;
      const counterAccount = counterAccountForTransaction(transaction);
      newData = requiredJournal(newData, {
        sourceType: 'payment',
        sourceId: transaction.id, branchId: transaction.branchId,
        description: transaction.description || `${transaction.category} (${transaction.type})`,
        date: transaction.date || businessDay(state.data),
        createdBy: transaction.createdBy || 'System',
        lines: counterAccount.isOutflow
          ? [
              { accountId: counterAccount.id, accountName: counterAccount.name, accountNameAr: counterAccount.nameAr, debit: transaction.amount, credit: 0, memo: transaction.description },
              { accountId: targetAccount.id, accountName: targetAccount.name, debit: 0, credit: transaction.amount, memo: transaction.description },
            ]
          : [
              { accountId: targetAccount.id, accountName: targetAccount.name, debit: transaction.amount, credit: 0, memo: transaction.description },
              { accountId: counterAccount.id, accountName: counterAccount.name, accountNameAr: counterAccount.nameAr, debit: 0, credit: transaction.amount, memo: transaction.description },
            ],
      });
      return { ...state, data: newData };
    }

    case 'ADD_MULTIPLE_TRANSACTIONS': {
      const transactions = action.payload.map(transaction => normalizeTreasuryTransaction(state.data, trustedActor ? { ...transaction, createdById: trustedActor.id } : transaction));
      if (transactions.length === 0 || transactions.some(transaction => transaction === null)) return state;
      const validTransactions = transactions as Transaction[];
      if (validTransactions.some(transaction => !treasuryAccountIsOpen(state.data, state.data.treasuryAccounts.find(account => account.id === transaction.accountId)))) return state;
      const ids = new Set(state.data.transactions.map(t => t.id));
      for (const tr of validTransactions) {
        if (ids.has(tr.id)) return state;
        ids.add(tr.id);
      }
      const accountDeltas = new Map<string, number>();
      validTransactions.forEach(tr => {
        const delta = round2(getTreasurySignedDelta(tr.type, tr.amount));
        accountDeltas.set(tr.accountId, round2((accountDeltas.get(tr.accountId) || 0) + delta));
      });
      if (!hasSufficientTreasuryBalance(state.data.treasuryAccounts, accountDeltas)) return state;
      newData = { ...state.data, transactions: [...state.data.transactions, ...validTransactions] };
      newData.treasuryAccounts = newData.treasuryAccounts.map(a => {
        const d = accountDeltas.get(a.id);
        return d !== undefined ? { ...a, balance: round2(a.balance + d) } : a;
      });
      for (const tr of validTransactions) {
        const acc = newData.treasuryAccounts.find(a => a.id === tr.accountId);
        if (!acc || isManagedFinancialTransaction(newData, tr)) return state;
        const counterAccount = counterAccountForTransaction(tr);
        newData = requiredJournal(newData, {
          sourceType: 'payment',
          sourceId: tr.id, branchId: tr.branchId,
          description: tr.description || `${tr.category} (${tr.type})`,
          date: tr.date || businessDay(state.data),
          createdBy: tr.createdBy || 'System',
          lines: counterAccount.isOutflow
            ? [
                { accountId: counterAccount.id, accountName: counterAccount.name, accountNameAr: counterAccount.nameAr, debit: tr.amount, credit: 0, memo: tr.description },
                { accountId: acc.id, accountName: acc.name, debit: 0, credit: tr.amount, memo: tr.description },
              ]
            : [
                { accountId: acc.id, accountName: acc.name, debit: tr.amount, credit: 0, memo: tr.description },
                { accountId: counterAccount.id, accountName: counterAccount.name, accountNameAr: counterAccount.nameAr, debit: 0, credit: tr.amount, memo: tr.description },
              ],
        });
      }
      return { ...state, data: newData };
    }

    case 'UPDATE_TRANSACTION': {
      const transaction = normalizeTreasuryTransaction(state.data, action.payload);
      if (!transaction) return state;
      const oldTr = state.data.transactions.find(t => t.id === transaction.id);
      if (!oldTr) return state;
      if (isManagedFinancialTransaction(state.data, oldTr)) return state;
      const oldAcc = state.data.treasuryAccounts.find(account => account.id === oldTr.accountId);
      const newAcc = state.data.treasuryAccounts.find(account => account.id === transaction.accountId);
      if (!treasuryAccountIsOpen(state.data, oldAcc) || !treasuryAccountIsOpen(state.data, newAcc)) return state;

      const accountDeltas = new Map<string, number>();
      const reverseOldDelta = round2(-getTreasurySignedDelta(oldTr.type, oldTr.amount));
      const newDelta = round2(getTreasurySignedDelta(transaction.type, transaction.amount));
      accountDeltas.set(oldTr.accountId, round2((accountDeltas.get(oldTr.accountId) || 0) + reverseOldDelta));
      accountDeltas.set(transaction.accountId, round2((accountDeltas.get(transaction.accountId) || 0) + newDelta));
      if (!hasSufficientTreasuryBalance(state.data.treasuryAccounts, accountDeltas)) return state;

      newData = { ...state.data, transactions: state.data.transactions.map(t => t.id === transaction.id ? transaction : t) };
      newData.treasuryAccounts = newData.treasuryAccounts.map(a => {
        const d = accountDeltas.get(a.id);
        return d !== undefined ? { ...a, balance: round2(a.balance + d) } : a;
      });
      if (oldAcc && newAcc) {
        const oldCounter = counterAccountForTransaction(oldTr);
        const newCounter = counterAccountForTransaction(transaction);
        const updSeq = (newData.journalEntries || []).filter(j => j.sourceId.startsWith(`${oldTr.id}:upd:`)).length + 1;
        newData = requiredJournal(newData, {
          sourceType: 'payment',
          sourceId: `${oldTr.id}:upd:${updSeq}`, branchId: transaction.branchId,
          description: `Update Transaction — ${transaction.description || oldTr.description}`,
          date: transaction.date || businessDay(state.data),
          createdBy: transaction.createdBy || 'System',
          lines: [
            ...(oldCounter.isOutflow
              ? [
                  { accountId: oldAcc.id, accountName: oldAcc.name, debit: oldTr.amount, credit: 0, memo: `Reverse — ${oldTr.description}` },
                  { accountId: oldCounter.id, accountName: oldCounter.name, accountNameAr: oldCounter.nameAr, debit: 0, credit: oldTr.amount, memo: `Reverse — ${oldTr.description}` },
                ]
              : [
                  { accountId: oldCounter.id, accountName: oldCounter.name, accountNameAr: oldCounter.nameAr, debit: oldTr.amount, credit: 0, memo: `Reverse — ${oldTr.description}` },
                  { accountId: oldAcc.id, accountName: oldAcc.name, debit: 0, credit: oldTr.amount, memo: `Reverse — ${oldTr.description}` },
                ]),
            ...(newCounter.isOutflow
              ? [
                  { accountId: newCounter.id, accountName: newCounter.name, accountNameAr: newCounter.nameAr, debit: transaction.amount, credit: 0, memo: transaction.description },
                  { accountId: newAcc.id, accountName: newAcc.name, debit: 0, credit: transaction.amount, memo: transaction.description },
                ]
              : [
                  { accountId: newAcc.id, accountName: newAcc.name, debit: transaction.amount, credit: 0, memo: transaction.description },
                  { accountId: newCounter.id, accountName: newCounter.name, accountNameAr: newCounter.nameAr, debit: 0, credit: transaction.amount, memo: transaction.description },
                ]),
          ],
        });
      }
      return { ...state, data: newData };
    }

    case 'DELETE_TRANSACTION': {
      const target = state.data.transactions.find(t => t.id === action.payload);
      if (!target) return state;
      if (isManagedFinancialTransaction(state.data, target)) return state;
      const account = state.data.treasuryAccounts.find(a => a.id === target.accountId);
      if (!treasuryAccountIsOpen(state.data, account)) return state;
      const reverseDelta = round2(-getTreasurySignedDelta(target.type, target.amount));
      if (reverseDelta < 0 && !hasSufficientTreasuryBalance(state.data.treasuryAccounts, new Map([[target.accountId, reverseDelta]]))) return state;

      newData = { ...state.data, transactions: state.data.transactions.filter(t => t.id !== action.payload) };
      if (account) {
        newData.treasuryAccounts = newData.treasuryAccounts.map(a =>
          a.id === account.id ? { ...a, balance: round2(a.balance + reverseDelta) } : a
        );
        const counter = counterAccountForTransaction(target);
        newData = requiredJournal(newData, {
          sourceType: 'payment',
          sourceId: `${target.id}:del`, branchId: target.branchId,
          description: `Delete Transaction — ${target.description || target.category}`,
          date: businessDay(state.data),
          createdBy: target.createdBy || 'System',
          lines: counter.isOutflow
            ? [
                { accountId: account.id, accountName: account.name, debit: target.amount, credit: 0, memo: `Reverse — ${target.description}` },
                { accountId: counter.id, accountName: counter.name, accountNameAr: counter.nameAr, debit: 0, credit: target.amount, memo: `Reverse — ${target.description}` },
              ]
            : [
                { accountId: counter.id, accountName: counter.name, accountNameAr: counter.nameAr, debit: target.amount, credit: 0, memo: `Reverse — ${target.description}` },
                { accountId: account.id, accountName: account.name, debit: 0, credit: target.amount, memo: `Reverse — ${target.description}` },
              ],
        });
      }
      return { ...state, data: newData };
    }

    case 'UPDATE_TREASURY_ACCOUNT': {
      const existing = state.data.treasuryAccounts.find(account => account.id === action.payload.id);
      if (!existing) return state;
      // Account metadata can be corrected, but the running balance is derived
      // only from transactions and must never be overwritten by a form payload.
      const account = normalizeTreasuryAccount({ ...action.payload, balance: existing.balance });
      if (!account) return state;
      newData = { ...state.data, treasuryAccounts: state.data.treasuryAccounts.map(existingAccount => existingAccount.id === account.id ? account : existingAccount) };
      return { ...state, data: newData };
    }

    case 'ADD_TREASURY_ACCOUNT': {
      const account = normalizeTreasuryAccount(action.payload);
      if (!account || state.data.treasuryAccounts.some(existing => existing.id === account.id)) return state;
      newData = { ...state.data, treasuryAccounts: [...state.data.treasuryAccounts, account] };
      if (account.balance > 0) {
        const createdAt = new Date().toISOString();
        const txDate = businessDay(state.data, createdAt, account.branchId);
        const openingRef = nextVoucherReference(newData, 'OPEN');
        newData.transactions = [...newData.transactions, {
          id: generateId('tr'), accountId: account.id, accountName: account.name, type: 'opening_balance', amount: account.balance,
          description: `Opening balance for ${account.name}`, referenceNumber: openingRef, category: 'Opening Balance',
          date: txDate, createdAt, createdBy: 'System', ...(account.branchId ? { branchId: account.branchId } : {}),
        }];
        newData = requiredJournal(newData, {
          sourceType: 'opening',
          sourceId: openingRef, branchId: account.branchId,
          description: `Opening balance for ${account.name}`,
          date: txDate,
          createdBy: 'System',
          lines: [
            { accountId: account.id, accountName: account.name, accountNameAr: account.nameAr, debit: account.balance, credit: 0, memo: openingRef },
            { accountId: 'acc-opening-equity', accountName: 'Opening Balance Equity', accountNameAr: 'حقوق ملكية الرصيد الافتتاحي', debit: 0, credit: account.balance, memo: openingRef },
          ],
        });
      }
      return { ...state, data: newData };
    }

    case 'ADD_EMPLOYEE':
      newData = { ...state.data, employees: [...state.data.employees, action.payload] };
      return { ...state, data: newData };

    case 'UPDATE_EMPLOYEE':
      newData = { ...state.data, employees: state.data.employees.map(e => e.id === action.payload.id ? action.payload : e) };
      return { ...state, data: newData };

    case 'DELETE_EMPLOYEE':
      if (hasEmployeeReferences(state.data, action.payload)) return state;
      newData = { ...state.data, employees: state.data.employees.filter(e => e.id !== action.payload) };
      return { ...state, data: newData };

    case 'ADD_ATTENDANCE':
      newData = { ...state.data, attendanceRecords: [...state.data.attendanceRecords, action.payload] };
      return { ...state, data: newData };

    case 'UPDATE_ATTENDANCE':
      newData = { ...state.data, attendanceRecords: state.data.attendanceRecords.map(a => a.id === action.payload.id ? action.payload : a) };
      return { ...state, data: newData };

    case 'DELETE_ATTENDANCE':
      newData = { ...state.data, attendanceRecords: state.data.attendanceRecords.filter(a => a.id !== action.payload) };
      return { ...state, data: newData };

    case 'ADD_PAYROLL':
      newData = { ...state.data, payrollRecords: [...state.data.payrollRecords, action.payload] };
      return { ...state, data: newData };

    case 'UPDATE_PAYROLL': {
      const oldPayroll = state.data.payrollRecords.find(payroll => payroll.id === action.payload.id);
      const payroll = action.payload;
      const alreadyAccrued = (state.data.journalEntries || []).some(j => j.sourceId === `${payroll.id}:accrual`);
      if (oldPayroll && alreadyAccrued && oldPayroll.status === 'approved') {
        const approvedTotalsChanged =
          round2(payroll.baseSalary || 0) !== round2(oldPayroll.baseSalary || 0)
          || round2(payroll.commission || 0) !== round2(oldPayroll.commission || 0)
          || round2(payroll.bonus || 0) !== round2(oldPayroll.bonus || 0)
          || round2(payroll.deductions || 0) !== round2(oldPayroll.deductions || 0)
          || round2(payroll.advanceDeduction || 0) !== round2(oldPayroll.advanceDeduction || 0)
          || round2(payroll.socialInsurance || 0) !== round2(oldPayroll.socialInsurance || 0)
          || round2(payroll.netSalary || 0) !== round2(oldPayroll.netSalary || 0);
        if (approvedTotalsChanged) return state;
      }
      newData = { ...state.data, payrollRecords: state.data.payrollRecords.map(existing => existing.id === payroll.id ? payroll : existing) };
      if (oldPayroll) {
        const payDate = businessDay(state.data);
        const accrualSourceId = `${payroll.id}:accrual`;

        // H4: Accrue gross salaries, social insurance payable, and advance deductions on approval
        if (oldPayroll.status === 'draft' && payroll.status === 'approved' && !alreadyAccrued) {
          const insuranceAmt = round2(Math.max(0, payroll.socialInsurance || 0));
          const netPayable = round2(Math.max(0, payroll.netSalary || 0));
          const advDeduction = round2(Math.max(0, payroll.advanceDeduction || 0));
          const grossCost = round2(netPayable + insuranceAmt + advDeduction);
          if (grossCost > 0) {
            newData = requiredJournal(newData, {
              sourceType: 'payroll',
              sourceId: accrualSourceId,
              description: `Payroll Approval Accrual — ${payroll.employeeName} (${payroll.month} ${payroll.year})`,
              date: payDate,
              createdBy: trustedActor?.name || 'System',
              lines: [
                { accountId: 'acc-salaries-expense', accountName: 'Salaries & Wages Expense', accountNameAr: 'مصروف الرواتب والأجور', debit: grossCost, credit: 0, memo: `Payroll Accrual ${payroll.employeeName}` },
                ...(netPayable > 0 ? [{ accountId: 'acc-salaries-payable', accountName: 'Salaries Payable', accountNameAr: 'رواتب مستحقة الدفع', debit: 0, credit: netPayable, memo: `Net Salary Payable ${payroll.employeeName}` }] : []),
                ...(insuranceAmt > 0 ? [{ accountId: 'acc-social-insurance-payable', accountName: 'Social Insurance Payable', accountNameAr: 'تأمينات اجتماعية مستحقة', debit: 0, credit: insuranceAmt, memo: `Insurance ${payroll.employeeName}` }] : []),
                ...(advDeduction > 0 ? [{ accountId: 'acc-employee-advances', accountName: 'Employee Advances Receivable', accountNameAr: 'سلف الموظفين', debit: 0, credit: advDeduction, memo: `Advance Deduction ${payroll.employeeName}` }] : []),
              ],
            });
          }
        }

        const oldPayment = oldPayroll.status === 'paid' ? round2(Math.max(0, oldPayroll.netSalary || 0)) : 0;
        const newPayment = payroll.status === 'paid' ? round2(Math.max(0, payroll.netSalary || 0)) : 0;
        const netOutflow = round2(newPayment - oldPayment);
        if (oldPayment !== newPayment || newPayment > 0) {
          const safe = newData.treasuryAccounts.find(account =>
            account.type === 'safe' && account.isActive && (!state.data.activeBranchId || !account.branchId || account.branchId === state.data.activeBranchId),
          );
          if (!safe || isTreasuryAccountLocked(state.data, safe.id)) return state;
          if (netOutflow > 0 && round2(safe.balance - netOutflow) < 0) return state;
          const branchId = safe.branchId || state.data.activeBranchId;
          newData.treasuryAccounts = newData.treasuryAccounts.map(account =>
            account.id === safe.id ? { ...account, balance: round2(account.balance - netOutflow) } : account
          );
          const previousAutoPayment = newData.transactions.find(transaction => isAutomaticPayrollPayment(transaction, oldPayroll));
          const payrollRef = previousAutoPayment && /^PAY-\d{1,9}$/.test(previousAutoPayment.referenceNumber)
            ? previousAutoPayment.referenceNumber
            : nextVoucherReference(newData, 'PAY');
          newData.transactions = newData.transactions.filter(transaction => !isAutomaticPayrollPayment(transaction, oldPayroll));
          const effectivePayDate = previousAutoPayment?.date || payDate;
          if (newPayment > 0) {
            newData.transactions = [...newData.transactions, {
              id: previousAutoPayment?.id || `tr-pay-${payroll.id}`, accountId: safe.id, accountName: safe.name,
              type: 'expense', amount: newPayment, category: 'Salaries',
              description: `Payroll for ${payroll.employeeName} (${payroll.month} ${payroll.year})`, referenceNumber: payrollRef,
              date: effectivePayDate,
              createdAt: previousAutoPayment?.createdAt || new Date().toISOString(),
              createdBy: previousAutoPayment?.createdBy || trustedActor?.name || 'System',
              ...(branchId ? { branchId } : {}),
            }];
          }
          // Auto-repay open employee advances FIFO when transitioning into paid status
          let appliedAdvanceRepay = 0;
          if (oldPayroll.status !== 'paid' && payroll.status === 'paid' && (payroll.advanceDeduction || 0) > 0) {
            let remainingToRepay = round2(Math.max(0, payroll.advanceDeduction || 0));
            newData.employeeAdvances = newData.employeeAdvances.map(adv => {
              if (adv.employeeId !== payroll.employeeId || remainingToRepay <= 0 || adv.status === 'repaid') return adv;
              const owe = round2(Math.max(0, adv.amount - adv.repaidAmount));
              if (owe <= 0) return adv;
              const applyAmt = round2(Math.min(owe, remainingToRepay));
              remainingToRepay = round2(remainingToRepay - applyAmt);
              appliedAdvanceRepay = round2(appliedAdvanceRepay + applyAmt);
              const nextRepaid = round2(adv.repaidAmount + applyAmt);
              return normalizeEmployeeAdvance({ ...adv, repaidAmount: nextRepaid });
            });
          }
          if (netOutflow !== 0) {
            const insuranceAmt = payroll.status === 'paid' ? round2(Math.max(0, payroll.socialInsurance || 0)) : 0;
            const grossExpense = round2(Math.max(0, (payroll.baseSalary || 0) + (payroll.commission || 0) + (payroll.bonus || 0) - (payroll.deductions || 0)));
            const creditTotal = round2(netOutflow + insuranceAmt + appliedAdvanceRepay);
            const useDetailedGross = netOutflow > 0 && Math.abs(grossExpense - creditTotal) < 0.02;
            const payrollSeq = (newData.journalEntries || []).filter(j => j.sourceId.startsWith(payroll.id) && j.sourceId !== accrualSourceId).length;
            const payrollSourceId = payrollSeq > 0 ? `${payroll.id}:${payrollSeq + 1}` : payroll.id;
            newData = requiredJournal(newData, {
              sourceType: 'payroll',
              sourceId: payrollSourceId,
              description: `Payroll ${netOutflow > 0 ? 'Payment' : 'Reversal'} — ${payroll.employeeName} (${payroll.month} ${payroll.year})`,
              date: effectivePayDate,
              createdBy: trustedActor?.name || 'System',
              lines: netOutflow > 0
                ? (alreadyAccrued
                    ? [
                        { accountId: 'acc-salaries-payable', accountName: 'Salaries Payable', accountNameAr: 'رواتب مستحقة الدفع', debit: netOutflow, credit: 0, memo: `Settle Net Salary ${payroll.employeeName}` },
                        { accountId: safe.id, accountName: safe.name, debit: 0, credit: netOutflow, memo: `Net Cash Payroll ${payroll.employeeName}` },
                      ]
                    : (useDetailedGross
                        ? [
                            { accountId: 'acc-salaries-expense', accountName: 'Salaries & Wages Expense', accountNameAr: 'مصروف الرواتب والأجور', debit: creditTotal, credit: 0, memo: `Gross Payroll ${payroll.employeeName}` },
                            { accountId: safe.id, accountName: safe.name, debit: 0, credit: netOutflow, memo: `Net Cash Payroll ${payroll.employeeName}` },
                            ...(insuranceAmt > 0 ? [{ accountId: 'acc-social-insurance-payable', accountName: 'Social Insurance Payable', accountNameAr: 'تأمينات اجتماعية مستحقة', debit: 0, credit: insuranceAmt, memo: `Insurance ${payroll.employeeName}` }] : []),
                            ...(appliedAdvanceRepay > 0 ? [{ accountId: 'acc-employee-advances', accountName: 'Employee Advances Receivable', accountNameAr: 'سلف الموظفين', debit: 0, credit: appliedAdvanceRepay, memo: `Advance Deduction ${payroll.employeeName}` }] : []),
                          ]
                        : [
                            { accountId: 'acc-salaries-expense', accountName: 'Salaries & Wages Expense', accountNameAr: 'مصروف الرواتب والأجور', debit: netOutflow, credit: 0, memo: `Payroll ${payroll.employeeName}` },
                            { accountId: safe.id, accountName: safe.name, debit: 0, credit: netOutflow, memo: `Payroll ${payroll.employeeName}` },
                          ]))
                : [
                    { accountId: safe.id, accountName: safe.name, debit: Math.abs(netOutflow), credit: 0, memo: `Payroll Reversal ${payroll.employeeName}` },
                    { accountId: alreadyAccrued ? 'acc-salaries-payable' : 'acc-salaries-expense', accountName: alreadyAccrued ? 'Salaries Payable' : 'Salaries & Wages Expense', accountNameAr: alreadyAccrued ? 'رواتب مستحقة الدفع' : 'مصروف الرواتب والأجور', debit: 0, credit: Math.abs(netOutflow), memo: `Payroll Reversal ${payroll.employeeName}` },
                  ],
            });
          }
        }
      }
      return { ...state, data: newData };
    }

    case 'ADD_EMPLOYEE_ADVANCE': {
      const advance = normalizeEmployeeAdvance(action.payload);
      newData = { ...state.data, employeeAdvances: [...state.data.employeeAdvances, advance] };
      if (advance.amount > 0 || advance.repaidAmount > 0) {
        const safe = newData.treasuryAccounts.find(account =>
          account.type === 'safe' && account.isActive && (!state.data.activeBranchId || !account.branchId || account.branchId === state.data.activeBranchId),
        );
        if (!safe || isTreasuryAccountLocked(state.data, safe.id)) return state;
        const netAdvanceDelta = round2(-advance.amount + advance.repaidAmount);
        if (netAdvanceDelta < 0 && round2(safe.balance + netAdvanceDelta) < 0) return state;
        const branchId = safe.branchId || state.data.activeBranchId;
        newData.treasuryAccounts = newData.treasuryAccounts.map(account =>
          account.id === safe.id
            ? { ...account, balance: round2(account.balance - advance.amount + advance.repaidAmount) }
            : account
        );
        const createdAt = new Date().toISOString();
        const date = advance.date || businessDay(state.data, createdAt);
        const advanceRef = nextVoucherReference(newData, 'ADV');
        if (advance.amount > 0) {
          newData.transactions = [...newData.transactions, {
            id: `tr-adv-disb-${advance.id}`, accountId: safe.id, accountName: safe.name, type: 'expense', amount: advance.amount,
            category: 'Advances', description: `Advance to ${advance.employeeName}`, referenceNumber: advanceRef,
            date, createdAt, createdBy: 'System', ...(branchId ? { branchId } : {}),
          }];
          newData = requiredJournal(newData, {
            sourceType: 'payroll',
            sourceId: `${advance.id}:disburse`,
            description: `Employee Advance ${advanceRef} to ${advance.employeeName}`,
            date,
            createdBy: 'System',
            lines: [
              { accountId: 'acc-employee-advances', accountName: 'Employee Advances Receivable', accountNameAr: 'سلف الموظفين', debit: advance.amount, credit: 0, memo: `${advanceRef} — Advance to ${advance.employeeName}` },
              { accountId: safe.id, accountName: safe.name, accountNameAr: safe.nameAr, debit: 0, credit: advance.amount, memo: `${advanceRef} — Advance to ${advance.employeeName}` },
            ],
          });
        }
        if (advance.repaidAmount > 0) {
          newData.transactions = [...newData.transactions, {
            id: `tr-adv-rep-${advance.id}`, accountId: safe.id, accountName: safe.name, type: 'income', amount: advance.repaidAmount,
            category: 'Advances', description: `Advance Repayment from ${advance.employeeName}`, referenceNumber: advanceRef,
            date, createdAt, createdBy: 'System', ...(branchId ? { branchId } : {}),
          }];
          newData = requiredJournal(newData, {
            sourceType: 'payroll',
            sourceId: `${advance.id}:repay`,
            description: `Advance Repayment ${advanceRef} from ${advance.employeeName}`,
            date,
            createdBy: 'System',
            lines: [
              { accountId: safe.id, accountName: safe.name, accountNameAr: safe.nameAr, debit: advance.repaidAmount, credit: 0, memo: `${advanceRef} — Repayment from ${advance.employeeName}` },
              { accountId: 'acc-employee-advances', accountName: 'Employee Advances Receivable', accountNameAr: 'سلف الموظفين', debit: 0, credit: advance.repaidAmount, memo: `${advanceRef} — Repayment from ${advance.employeeName}` },
            ],
          });
        }
      }
      return { ...state, data: newData };
    }

    case 'UPDATE_EMPLOYEE_ADVANCE': {
      const oldAdvance = state.data.employeeAdvances.find(advance => advance.id === action.payload.id);
      const advance = normalizeEmployeeAdvance(action.payload);
      newData = { ...state.data, employeeAdvances: state.data.employeeAdvances.map(existing => existing.id === advance.id ? advance : existing) };
      if (oldAdvance) {
        const netCashDelta = round2(oldAdvance.amount - oldAdvance.repaidAmount - advance.amount + advance.repaidAmount);
        if (oldAdvance.amount !== advance.amount || oldAdvance.repaidAmount !== advance.repaidAmount) {
          const safe = newData.treasuryAccounts.find(account =>
            account.type === 'safe' && account.isActive && (!state.data.activeBranchId || !account.branchId || account.branchId === state.data.activeBranchId),
          );
          if (!safe || isTreasuryAccountLocked(state.data, safe.id)) return state;
          if (netCashDelta < 0 && round2(safe.balance + netCashDelta) < 0) return state;
          const branchId = safe.branchId || state.data.activeBranchId;
          newData.treasuryAccounts = newData.treasuryAccounts.map(account =>
            account.id === safe.id
              ? { ...account, balance: round2(account.balance + netCashDelta) }
              : account
          );
          const previousDisbursement = newData.transactions.find(transaction => isAutomaticAdvanceDisbursement(transaction, oldAdvance));
          const previousRepayment = newData.transactions.find(transaction => isAutomaticAdvanceRepayment(transaction, oldAdvance));
          const existingAdvRef = [previousDisbursement?.referenceNumber, previousRepayment?.referenceNumber]
            .find(ref => ref && /^ADV-\d{1,9}$/.test(ref));
          const advanceRef = existingAdvRef || nextVoucherReference(newData, 'ADV');
          newData.transactions = newData.transactions.filter(transaction =>
            !isAutomaticAdvanceDisbursement(transaction, oldAdvance) && !isAutomaticAdvanceRepayment(transaction, oldAdvance)
          );
          const fallbackDate = advance.date || businessDay(state.data);
          if (advance.amount > 0) {
            newData.transactions = [...newData.transactions, {
              id: previousDisbursement?.id || `tr-adv-disb-${advance.id}`, accountId: safe.id, accountName: safe.name, type: 'expense', amount: advance.amount,
              category: 'Advances', description: `Advance to ${advance.employeeName}`, referenceNumber: advanceRef,
              date: previousDisbursement?.date || fallbackDate, createdAt: previousDisbursement?.createdAt || new Date().toISOString(),
              createdBy: previousDisbursement?.createdBy || 'System', ...(branchId ? { branchId } : {}),
            }];
          }
          if (advance.repaidAmount > 0) {
            newData.transactions = [...newData.transactions, {
              id: previousRepayment?.id || `tr-adv-rep-${advance.id}`, accountId: safe.id, accountName: safe.name, type: 'income', amount: advance.repaidAmount,
              category: 'Advances', description: `Advance Repayment from ${advance.employeeName}`, referenceNumber: advanceRef,
              date: previousRepayment?.date || fallbackDate, createdAt: previousRepayment?.createdAt || new Date().toISOString(),
              createdBy: previousRepayment?.createdBy || 'System', ...(branchId ? { branchId } : {}),
            }];
          }
          if (netCashDelta !== 0) {
            newData = requiredJournal(newData, {
              sourceType: 'payroll',
              sourceId: `${advance.id}:update:${newData.journalEntries?.length || 0}`,
              description: `Advance Adjustment — ${advance.employeeName}`,
              date: fallbackDate,
              createdBy: 'System',
              lines: netCashDelta < 0
                ? [
                    { accountId: 'acc-employee-advances', accountName: 'Employee Advances Receivable', accountNameAr: 'سلف الموظفين', debit: Math.abs(netCashDelta), credit: 0, memo: `Advance ${advance.employeeName}` },
                    { accountId: safe.id, accountName: safe.name, debit: 0, credit: Math.abs(netCashDelta), memo: `Advance ${advance.employeeName}` },
                  ]
                : [
                    { accountId: safe.id, accountName: safe.name, debit: netCashDelta, credit: 0, memo: `Advance Repayment ${advance.employeeName}` },
                    { accountId: 'acc-employee-advances', accountName: 'Employee Advances Receivable', accountNameAr: 'سلف الموظفين', debit: 0, credit: netCashDelta, memo: `Advance Repayment ${advance.employeeName}` },
                  ],
            });
          }
        }
      }
      return { ...state, data: newData };
    }

    case 'DELETE_EMPLOYEE_ADVANCE': {
      const advance = state.data.employeeAdvances.find(existing => existing.id === action.payload);
      newData = { ...state.data, employeeAdvances: state.data.employeeAdvances.filter(existing => existing.id !== action.payload) };
      if (advance) {
        const netCashDelta = round2(advance.amount - advance.repaidAmount);
        if (netCashDelta !== 0) {
          const safe = newData.treasuryAccounts.find(account =>
            account.type === 'safe' && account.isActive && (!state.data.activeBranchId || !account.branchId || account.branchId === state.data.activeBranchId),
          );
          if (!safe || isTreasuryAccountLocked(state.data, safe.id)) return state;
          newData.treasuryAccounts = newData.treasuryAccounts.map(account =>
            account.id === safe.id
              ? { ...account, balance: round2(account.balance + netCashDelta) }
              : account
          );
          newData = requiredJournal(newData, {
            sourceType: 'payroll',
            sourceId: `${advance.id}:delete`,
            description: `Reversal of Employee Advance — ${advance.employeeName}`,
            date: businessDay(state.data),
            createdBy: 'System',
            lines: netCashDelta > 0
              ? [
                  { accountId: safe.id, accountName: safe.name, debit: netCashDelta, credit: 0, memo: `Deleted Advance ${advance.employeeName}` },
                  { accountId: 'acc-employee-advances', accountName: 'Employee Advances Receivable', accountNameAr: 'سلف الموظفين', debit: 0, credit: netCashDelta, memo: `Deleted Advance ${advance.employeeName}` },
                ]
              : [
                  { accountId: 'acc-employee-advances', accountName: 'Employee Advances Receivable', accountNameAr: 'سلف الموظفين', debit: Math.abs(netCashDelta), credit: 0, memo: `Deleted Advance ${advance.employeeName}` },
                  { accountId: safe.id, accountName: safe.name, debit: 0, credit: Math.abs(netCashDelta), memo: `Deleted Advance ${advance.employeeName}` },
                ],
          });
        }
        newData.transactions = newData.transactions.filter(transaction =>
          !isAutomaticAdvanceDisbursement(transaction, advance) && !isAutomaticAdvanceRepayment(transaction, advance)
        );
      }
      return { ...state, data: newData };
    }

    case 'ADD_INSTALLMENT':
      newData = { ...state.data, installments: [...state.data.installments, action.payload] };
      return { ...state, data: newData };

    case 'UPDATE_INSTALLMENT':
      newData = { ...state.data, installments: state.data.installments.map(i => i.id === action.payload.id ? action.payload : i) };
      return { ...state, data: newData };

    case 'ADD_FIXED_ASSET':
      newData = { ...state.data, fixedAssets: [...state.data.fixedAssets, action.payload] };
      return { ...state, data: newData };

    case 'UPDATE_FIXED_ASSET':
      newData = { ...state.data, fixedAssets: state.data.fixedAssets.map(f => f.id === action.payload.id ? action.payload : f) };
      return { ...state, data: newData };

    case 'DELETE_FIXED_ASSET':
      newData = { ...state.data, fixedAssets: state.data.fixedAssets.filter(f => f.id !== action.payload) };
      return { ...state, data: newData };

    case 'UPDATE_COMPANY': {
      const prevLogo = state.data.company.logo;
      const nextLogoAssets = { ...(state.data.invoiceDesign.logoAssets || {}) };
      if (prevLogo && prevLogo !== action.payload.logo && isSafeInvoiceImageData(prevLogo)) {
        const key = hashLogoAsset(prevLogo);
        if (key) {
          nextLogoAssets[key] = prevLogo;
          const keys = Object.keys(nextLogoAssets);
          while (keys.length > 5) {
            const oldest = keys.shift();
            if (oldest) delete nextLogoAssets[oldest];
          }
        }
      }
      newData = {
        ...state.data,
        company: action.payload,
        ...(Object.keys(nextLogoAssets).length > 0
          ? { invoiceDesign: { ...state.data.invoiceDesign, logoAssets: nextLogoAssets } }
          : {}),
      };
      return { ...state, data: newData };
    }

    case 'UPDATE_INVOICE_DESIGN': {
      const prevDesign = state.data.invoiceDesign;
      const validation = validateAndSanitizeInvoiceDesign(action.payload);
      if (!validation.valid) {
        return state;
      }
      const sanitized = validation.design;
      const nextLogoAssets: Record<string, string> = {
        ...(prevDesign.logoAssets || {}),
        ...(sanitized.logoAssets || {}),
      };
      if (prevDesign.logo && prevDesign.logo !== sanitized.logo && isSafeInvoiceImageData(prevDesign.logo)) {
        const key = hashLogoAsset(prevDesign.logo);
        if (key) nextLogoAssets[key] = prevDesign.logo;
      }
      if (sanitized.logo && isSafeInvoiceImageData(sanitized.logo)) {
        const key = hashLogoAsset(sanitized.logo);
        if (key) nextLogoAssets[key] = sanitized.logo;
      }
      const assetKeys = Object.keys(nextLogoAssets);
      const activeRefs = new Set<string>();
      if (sanitized.logo && isSafeInvoiceImageData(sanitized.logo)) {
        const k = hashLogoAsset(sanitized.logo);
        if (k) activeRefs.add(k);
      }
      sanitized.universal?.blocks.forEach(b => { if (b.imageRef) activeRefs.add(b.imageRef); });
      while (assetKeys.length > MAX_DESIGN_ASSETS) {
        const removable = assetKeys.findIndex(k => !activeRefs.has(k));
        const idx = removable >= 0 ? removable : 0;
        const [oldest] = assetKeys.splice(idx, 1);
        if (oldest) delete nextLogoAssets[oldest];
      }

      const nextVersion = Math.max((prevDesign.version || 1) + 1, sanitized.version || 1);
      const prevRevision = createDesignRevision(prevDesign, trustedActor?.name);
      const existingHistory = Array.isArray(prevDesign.history) ? prevDesign.history : [];
      const mergedHistory = [
        ...existingHistory.filter(h => h.version !== prevRevision.version),
        prevRevision,
      ].slice(-MAX_DESIGN_HISTORY);

      newData = {
        ...state.data,
        invoiceDesign: {
          ...sanitized,
          version: nextVersion,
          updatedAt: new Date().toISOString(),
          updatedBy: trustedActor?.name || sanitized.updatedBy || 'User',
          history: mergedHistory,
          legacyBackup: sanitized.legacyBackup ?? prevDesign.legacyBackup,
          ...(Object.keys(nextLogoAssets).length > 0 ? { logoAssets: nextLogoAssets } : {}),
        },
      };
      return { ...state, data: newData };
    }

    case 'ADD_NOTIFICATION':
      newData = { ...state.data, notifications: [action.payload, ...state.data.notifications] };
      return { ...state, data: newData };

    case 'MARK_NOTIFICATION_READ':
      newData = { ...state.data, notifications: state.data.notifications.map(n => n.id === action.payload ? { ...n, isRead: true } : n) };
      return { ...state, data: newData };

    case 'ADD_USER':
      newData = { ...state.data, users: [...state.data.users, action.payload] };
      return { ...state, data: newData };

    case 'UPDATE_USER':
      newData = { ...state.data, users: state.data.users.map(u => u.id === action.payload.id ? action.payload : u) };
      return { ...state, data: newData };

    case 'DELETE_USER':
      newData = { ...state.data, users: state.data.users.filter(u => u.id !== action.payload) };
      return { ...state, data: newData };

    case 'SET_SECTOR_PROFILE':
      newData = { ...state.data, sectorProfile: action.payload };
      return { ...state, data: newData };

    case 'ADD_JOURNAL_ENTRY': {
      if (action.payload.sourceType !== 'manual' || (state.data.activeBranchId && action.payload.branchId && action.payload.branchId !== state.data.activeBranchId)) return state;
      newData = requiredJournal(state.data, { ...action.payload, tenderIds: undefined });
      return { ...state, data: newData };
    }

    case 'ADD_MAINTENANCE_RECEIPT': {
      const receipt = action.payload;
      if ((state.data.maintenanceReceipts || []).some(existing => existing.id === receipt.id)) return state;
      const deposit = round2(Math.max(0, Number(receipt.depositPaid) || 0));
      newData = { ...state.data, maintenanceReceipts: [receipt, ...(state.data.maintenanceReceipts || [])] };
      if (deposit > 0) {
        const safe = newData.treasuryAccounts.find(account =>
          account.type === 'safe' && account.isActive && (!state.data.activeBranchId || !account.branchId || account.branchId === state.data.activeBranchId),
        );
        if (!safe || isTreasuryAccountLocked(state.data, safe.id)) return state;
        const stamp = receipt.createdAt || new Date().toISOString();
        const txDate = receipt.receivedDate || businessDay(state.data, stamp);
        const branchId = safe.branchId || state.data.activeBranchId;
        newData.treasuryAccounts = newData.treasuryAccounts.map(account =>
          account.id === safe.id ? { ...account, balance: round2(account.balance + deposit) } : account,
        );
        newData.transactions = [...newData.transactions, {
          id: generateId('tr'),
          accountId: safe.id,
          accountName: safe.name,
          type: 'income',
          amount: deposit,
          category: 'Maintenance Deposit',
          description: `Maintenance Deposit — ${receipt.receiptNumber} (${receipt.customerName})`,
          referenceNumber: receipt.receiptNumber,
          date: txDate,
          createdAt: stamp,
          createdBy: receipt.createdBy || 'System',
          ...(branchId ? { branchId } : {}),
        }];
        newData = requiredJournal(newData, {
          sourceType: 'maintenance',
          sourceId: receipt.id,
          description: `Maintenance Deposit ${receipt.receiptNumber}`,
          date: txDate,
          createdBy: receipt.createdBy || 'System',
          lines: [
            { accountId: safe.id, accountName: safe.name, debit: deposit, credit: 0, memo: `Deposit ${receipt.receiptNumber}` },
            { accountId: 'acc-maintenance-deposits-liability', accountName: 'Maintenance Deposits Liability', accountNameAr: 'أمانات وعربون الصيانة', debit: 0, credit: deposit, memo: `Deposit ${receipt.receiptNumber}` },
          ],
        });
      }
      return { ...state, data: newData };
    }

    case 'UPDATE_MAINTENANCE_STATUS': {
      const receipt = (state.data.maintenanceReceipts || []).find(r => r.id === action.payload.id);
      if (!receipt || receipt.status === action.payload.status) return state;
      const nextStatus = action.payload.status;
      if (receipt.status === 'delivered' || receipt.status === 'cancelled') return state;

      const stamp = new Date().toISOString();
      const txDate = businessDay(state.data, stamp);
      const deposit = round2(Math.max(0, Number(receipt.depositPaid) || 0));
      newData = { ...state.data };

      if (nextStatus === 'delivered') {
        const finalCost = round2(Math.max(0, Number(action.payload.finalCost ?? receipt.finalCost ?? receipt.expectedCost) || 0));
        const collectBalance = action.payload.collectBalance !== false;
        const balanceRemaining = round2(Math.max(0, finalCost - deposit));
        const balanceCollected = collectBalance ? balanceRemaining : 0;
        const uncollectedAr = round2(balanceRemaining - balanceCollected);
        const overDepositRefund = round2(Math.max(0, deposit - finalCost));
        const commission = round2(Math.max(0, Number(receipt.technicianCommission) || 0));
        const payCommission = action.payload.payCommission === true && commission > 0;

        const targetAcc = defaultTenderAccount(newData, action.payload.paymentMethod || 'cash')
          || newData.treasuryAccounts.find(a => a.type === 'safe' && a.isActive && (!state.data.activeBranchId || !a.branchId || a.branchId === state.data.activeBranchId));
        const safe = newData.treasuryAccounts.find(a => a.type === 'safe' && a.isActive && (!state.data.activeBranchId || !a.branchId || a.branchId === state.data.activeBranchId));

        if ((balanceCollected > 0 || overDepositRefund > 0) && (!targetAcc || !treasuryAccountIsOpen(newData, targetAcc))) return state;
        if (overDepositRefund > 0 && targetAcc && round2(targetAcc.balance - overDepositRefund) < 0) return state;
        if (payCommission) {
          if (!safe || !treasuryAccountIsOpen(newData, safe)) return state;
          const postBalance = safe.id === targetAcc?.id
            ? round2(safe.balance + balanceCollected - overDepositRefund)
            : safe.balance;
          if (round2(postBalance - commission) < 0) return state;
        }

        if (targetAcc && balanceCollected > 0) {
          const branchId = targetAcc.branchId || state.data.activeBranchId;
          newData.treasuryAccounts = newData.treasuryAccounts.map(a =>
            a.id === targetAcc.id ? { ...a, balance: round2(a.balance + balanceCollected) } : a,
          );
          newData.transactions = [...newData.transactions, {
            id: generateId('tr'), accountId: targetAcc.id, accountName: targetAcc.name, type: 'income',
            amount: balanceCollected, category: 'Maintenance Settlement',
            description: `Maintenance Settlement — ${receipt.receiptNumber} (${receipt.customerName})`,
            referenceNumber: receipt.receiptNumber, date: txDate, createdAt: stamp,
            createdBy: receipt.createdBy || 'System', ...(branchId ? { branchId } : {}),
          }];
        }
        if (targetAcc && overDepositRefund > 0) {
          const branchId = targetAcc.branchId || state.data.activeBranchId;
          newData.treasuryAccounts = newData.treasuryAccounts.map(a =>
            a.id === targetAcc.id ? { ...a, balance: round2(a.balance - overDepositRefund) } : a,
          );
          newData.transactions = [...newData.transactions, {
            id: generateId('tr'), accountId: targetAcc.id, accountName: targetAcc.name, type: 'expense',
            amount: overDepositRefund, category: 'Maintenance Deposit Refund',
            description: `Maintenance Excess Deposit Refund — ${receipt.receiptNumber}`,
            referenceNumber: receipt.receiptNumber, date: txDate, createdAt: stamp,
            createdBy: receipt.createdBy || 'System', ...(branchId ? { branchId } : {}),
          }];
        }
        if (finalCost > 0 || deposit > 0) {
          newData = requiredJournal(newData, {
            sourceType: 'maintenance',
            sourceId: `${receipt.id}:deliver`,
            description: `Maintenance Delivery ${receipt.receiptNumber}`,
            date: txDate,
            createdBy: receipt.createdBy || 'System',
            lines: [
              ...(deposit > 0 ? [{ accountId: 'acc-maintenance-deposits-liability', accountName: 'Maintenance Deposits Liability', accountNameAr: 'أمانات وعربون الصيانة', debit: deposit, credit: 0, memo: `Settle Deposit ${receipt.receiptNumber}` }] : []),
              ...(balanceCollected > 0 && targetAcc ? [{ accountId: targetAcc.id, accountName: targetAcc.name, debit: balanceCollected, credit: 0, memo: `Settlement ${receipt.receiptNumber}` }] : []),
              ...(uncollectedAr > 0 ? [{ accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: uncollectedAr, credit: 0, memo: `Credit Delivery ${receipt.receiptNumber}` }] : []),
              ...(finalCost > 0 ? [{ accountId: 'acc-maintenance-revenue', accountName: 'Maintenance Revenue', accountNameAr: 'إيرادات الصيانة والورش', debit: 0, credit: finalCost, memo: `Revenue ${receipt.receiptNumber}` }] : []),
              ...(overDepositRefund > 0 && targetAcc ? [{ accountId: targetAcc.id, accountName: targetAcc.name, debit: 0, credit: overDepositRefund, memo: `Refund Excess Deposit ${receipt.receiptNumber}` }] : []),
            ],
          });
        }
        if (commission > 0) {
          if (payCommission && safe) {
            const branchId = safe.branchId || state.data.activeBranchId;
            newData.treasuryAccounts = newData.treasuryAccounts.map(a =>
              a.id === safe.id ? { ...a, balance: round2(a.balance - commission) } : a,
            );
            newData.transactions = [...newData.transactions, {
              id: generateId('tr'), accountId: safe.id, accountName: safe.name, type: 'expense',
              amount: commission, category: 'Maintenance Commission',
              description: `Technician Commission — ${receipt.receiptNumber} (${receipt.technicianName})`,
              referenceNumber: receipt.receiptNumber, date: txDate, createdAt: stamp,
              createdBy: receipt.createdBy || 'System', ...(branchId ? { branchId } : {}),
            }];
            newData = requiredJournal(newData, {
              sourceType: 'maintenance',
              sourceId: `${receipt.id}:comm`,
              description: `Maintenance Commission Paid ${receipt.receiptNumber}`,
              date: txDate,
              createdBy: receipt.createdBy || 'System',
              lines: [
                { accountId: 'acc-maintenance-commission-expense', accountName: 'Maintenance Commission Expense', accountNameAr: 'عمولات فنيي الصيانة', debit: commission, credit: 0, memo: receipt.technicianName },
                { accountId: safe.id, accountName: safe.name, debit: 0, credit: commission, memo: receipt.technicianName },
              ],
            });
          } else {
            newData = requiredJournal(newData, {
              sourceType: 'maintenance',
              sourceId: `${receipt.id}:comm`,
              description: `Maintenance Commission Accrued ${receipt.receiptNumber}`,
              date: txDate,
              createdBy: receipt.createdBy || 'System',
              lines: [
                { accountId: 'acc-maintenance-commission-expense', accountName: 'Maintenance Commission Expense', accountNameAr: 'عمولات فنيي الصيانة', debit: commission, credit: 0, memo: receipt.technicianName },
                { accountId: 'acc-accrued-commissions', accountName: 'Accrued Technician Commissions', accountNameAr: 'عمولات فنيين مستحقة', debit: 0, credit: commission, memo: receipt.technicianName },
              ],
            });
          }
        }
        newData.maintenanceReceipts = (newData.maintenanceReceipts || []).map(r =>
          r.id === receipt.id
            ? {
                ...r,
                status: 'delivered',
                finalCost,
                balanceCollected,
                deliveredDate: r.deliveredDate || txDate,
                settledAt: stamp,
                commissionPaid: payCommission,
              }
            : r,
        );
      } else if (nextStatus === 'cancelled') {
        if (deposit > 0) {
          const safe = newData.treasuryAccounts.find(a => a.type === 'safe' && a.isActive && (!state.data.activeBranchId || !a.branchId || a.branchId === state.data.activeBranchId));
          if (!safe || !treasuryAccountIsOpen(newData, safe) || round2(safe.balance - deposit) < 0) return state;
          const branchId = safe.branchId || state.data.activeBranchId;
          newData.treasuryAccounts = newData.treasuryAccounts.map(a =>
            a.id === safe.id ? { ...a, balance: round2(a.balance - deposit) } : a,
          );
          newData.transactions = [...newData.transactions, {
            id: generateId('tr'), accountId: safe.id, accountName: safe.name, type: 'expense',
            amount: deposit, category: 'Maintenance Deposit Refund',
            description: `Maintenance Deposit Refund — ${receipt.receiptNumber}`,
            referenceNumber: receipt.receiptNumber, date: txDate, createdAt: stamp,
            createdBy: receipt.createdBy || 'System', ...(branchId ? { branchId } : {}),
          }];
          newData = requiredJournal(newData, {
            sourceType: 'maintenance',
            sourceId: `${receipt.id}:cancel`,
            description: `Maintenance Cancellation Refund ${receipt.receiptNumber}`,
            date: txDate,
            createdBy: receipt.createdBy || 'System',
            lines: [
              { accountId: 'acc-maintenance-deposits-liability', accountName: 'Maintenance Deposits Liability', accountNameAr: 'أمانات وعربون الصيانة', debit: deposit, credit: 0, memo: `Refund Deposit ${receipt.receiptNumber}` },
              { accountId: safe.id, accountName: safe.name, debit: 0, credit: deposit, memo: `Refund Deposit ${receipt.receiptNumber}` },
            ],
          });
        }
        newData.maintenanceReceipts = (newData.maintenanceReceipts || []).map(r =>
          r.id === receipt.id ? { ...r, status: 'cancelled' } : r,
        );
      } else {
        newData.maintenanceReceipts = (newData.maintenanceReceipts || []).map(r =>
          r.id === receipt.id ? { ...r, status: nextStatus } : r,
        );
      }
      return { ...state, data: newData };
    }

    case 'ADD_CUSTOMER_TRANSACTION': {
      const transaction = action.payload;
      const amount = round2(Number(transaction.amount));
      const hasCustomer = state.data.customers.some(customer => customer.id === transaction.customerId);
      if (!hasCustomer || !Number.isFinite(amount) || amount <= 0 || !['debit', 'credit'].includes(transaction.direction)) return state;
      newData = {
        ...state.data,
        customerTransactions: [...(state.data.customerTransactions || []), { ...transaction, amount, businessDate: businessDay(state.data, transaction.createdAt) }],
      };
      newData = recalcCustomerBalances(newData);
      newData = requiredJournal(newData, {
        sourceType: 'adjustment',
        sourceId: `cust-tr:${transaction.id}`,
        description: `Customer ${transaction.direction === 'debit' ? 'Debit' : 'Credit'} — ${transaction.reason || transaction.customerId}`,
        date: businessDay(state.data, transaction.createdAt),
        createdBy: transaction.createdBy || 'System',
        lines: transaction.direction === 'debit'
          ? [
              { accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: amount, credit: 0, memo: transaction.reason },
              { accountId: 'acc-other-income', accountName: 'Other Operating Income', accountNameAr: 'إيرادات تشغيلية أخرى', debit: 0, credit: amount, memo: transaction.reason },
            ]
          : [
              { accountId: 'acc-sales-returns', accountName: 'Sales Returns', accountNameAr: 'مردودات المبيعات', debit: amount, credit: 0, memo: transaction.reason },
              { accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: 0, credit: amount, memo: transaction.reason },
            ],
      });
      return { ...state, data: newData };
    }

    case 'SET_TEAM_LICENSE_KEY': {
      newData = {
        ...state.data,
        teamLicenseKey: action.payload,
      };
      return { ...state, data: newData };
    }

    case 'ADD_WAREHOUSE': {
      const existing = state.data.warehouses || [];
      if (existing.some(w => w.id === action.payload.id)) return state;
      newData = { ...state.data, warehouses: [...existing, action.payload] };
      return { ...state, data: newData };
    }

    case 'UPDATE_WAREHOUSE': {
      const existing = state.data.warehouses || [];
      newData = {
        ...state.data,
        warehouses: existing.map(w => (w.id === action.payload.id ? { ...w, ...action.payload } : w)),
      };
      return { ...state, data: newData };
    }

    case 'DELETE_WAREHOUSE': {
      if (action.payload === MAIN_WAREHOUSE_ID) return state;
      const hasStock = state.data.items.some(item =>
        (item.stockByWarehouse || []).some(entry => entry.warehouseId === action.payload && Math.abs(entry.quantity) > 1e-6),
      );
      const hasTransfers = (state.data.stockTransfers || []).some(
        tr => tr.fromWarehouseId === action.payload || tr.toWarehouseId === action.payload,
      );
      const hasCounts = (state.data.stockCounts || []).some(cnt => cnt.warehouseId === action.payload);
      const hasSales = state.data.salesInvoices.some(s => s.warehouseId === action.payload);
      const hasPurchases = state.data.purchaseInvoices.some(p => p.warehouseId === action.payload);
      const hasReturns = state.data.returns.some(r => r.warehouseId === action.payload);
      const hasExchanges = state.data.exchanges.some(
        ex => ex.warehouseId === action.payload || ex.returnWarehouseId === action.payload || ex.replacementWarehouseId === action.payload,
      );
      if (hasStock || hasTransfers || hasCounts || hasSales || hasPurchases || hasReturns || hasExchanges) return state;
      newData = {
        ...state.data,
        warehouses: (state.data.warehouses || []).filter(w => w.id !== action.payload),
        warehouseMemberships: (state.data.warehouseMemberships || []).filter(m => m.warehouseId !== action.payload),
      };
      return { ...state, data: newData };
    }

    case 'SET_WAREHOUSE_MEMBERSHIPS': {
      const seen = new Set<string>();
      const validWarehouseIds = new Set((state.data.warehouses || []).map(w => w.id));
      const validUserIds = new Set((state.data.users || []).map(u => u.id));
      const sanitized: WarehouseMembership[] = [];
      for (const m of action.payload || []) {
        if (!m?.userId || !m?.warehouseId) continue;
        if (validWarehouseIds.size > 0 && !validWarehouseIds.has(m.warehouseId)) continue;
        if (validUserIds.size > 0 && !validUserIds.has(m.userId)) continue;
        const key = `${m.userId}:${m.warehouseId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        sanitized.push({
          userId: m.userId,
          warehouseId: m.warehouseId,
          ...(m.branchId ? { branchId: m.branchId } : {}),
          isActive: m.isActive !== false,
        });
      }
      newData = {
        ...state.data,
        warehouseMemberships: sanitized,
      };
      return { ...state, data: newData };
    }

    case 'CREATE_STOCK_TRANSFER': {
      try {
        const res = createStockTransfer(
          state.data,
          {
            ...action.payload,
            createdBy: trustedActor?.name || action.payload.createdBy || 'System',
            createdById: trustedActor?.id || action.payload.createdById,
          },
          trustedActor,
        );
        return { ...state, data: res.updatedState };
      } catch {
        return state;
      }
    }

    case 'UPDATE_STOCK_TRANSFER': {
      try {
        const actorName = trustedActor?.name || action.payload.actorName || 'System';
        if (action.payload.operation === 'approve') {
          const res = approveStockTransfer(state.data, action.payload.transferId, actorName, trustedActor);
          return { ...state, data: res.updatedState };
        }
        if (action.payload.operation === 'dispatch') {
          const res = dispatchStockTransfer(state.data, action.payload.transferId, actorName, trustedActor);
          return { ...state, data: res.updatedState };
        }
        if (action.payload.operation === 'receive') {
          const res = receiveStockTransfer(state.data, action.payload.transferId, action.payload.received || [], actorName, trustedActor);
          return { ...state, data: res.updatedState };
        }
        if (action.payload.operation === 'cancel') {
          const res = cancelStockTransfer(state.data, action.payload.transferId, actorName, trustedActor);
          return { ...state, data: res.updatedState };
        }
        return state;
      } catch {
        return state;
      }
    }

    case 'CREATE_STOCK_COUNT': {
      try {
        const res = createStockCount(
          state.data,
          {
            ...action.payload,
            createdBy: trustedActor?.name || action.payload.createdBy || 'System',
            createdById: trustedActor?.id || action.payload.createdById,
          },
          trustedActor,
        );
        return { ...state, data: res.updatedState };
      } catch {
        return state;
      }
    }

    case 'UPDATE_STOCK_COUNT': {
      try {
        const actorName = trustedActor?.name || action.payload.actorName || 'System';
        if (action.payload.operation === 'approve') {
          const res = approveStockCount(state.data, action.payload.countId, actorName, trustedActor);
          return { ...state, data: res.updatedState };
        }
        if (action.payload.operation === 'post') {
          const res = postStockCount(state.data, action.payload.countId, actorName, trustedActor);
          return { ...state, data: res.updatedState };
        }
        if (action.payload.operation === 'cancel') {
          const res = cancelStockCount(state.data, action.payload.countId, actorName, action.payload.reason, trustedActor);
          return { ...state, data: res.updatedState };
        }
        if (action.payload.operation === 'recount') {
          const res = recountStockCount(state.data, action.payload.countId, action.payload.lines || [], actorName, action.payload.notes, trustedActor);
          return { ...state, data: res.updatedState };
        }
        if (action.payload.operation === 'reconcile') {
          const res = reconcileStockCount(state.data, action.payload.countId, action.payload.lines || [], actorName, action.payload.reason || '', trustedActor);
          return { ...state, data: res.updatedState };
        }
        return state;
      } catch {
        return state;
      }
    }

    case 'UPDATE_CUSTOM_UNITS': {
      newData = {
        ...state.data,
        company: {
          ...state.data.company,
          customUnits: action.payload,
        },
      };
      return { ...state, data: newData };
    }

    case 'TREASURY_PARTY_VOUCHER': {
      try {
        const res = postPartyVoucher(state.data, {
          ...action.payload,
          createdBy: trustedActor?.name || action.payload.createdBy || 'System',
        });
        return { ...state, data: res.updatedState };
      } catch {
        return state;
      }
    }

    case 'TREASURY_EQUITY_VOUCHER': {
      try {
        const res = postEquityVoucher(state.data, {
          ...action.payload,
          createdBy: trustedActor?.name || action.payload.createdBy || 'System',
        });
        return { ...state, data: res.updatedState };
      } catch {
        return state;
      }
    }

    case 'TREASURY_TRANSFER': {
      try {
        const res = transferTreasuryFunds(state.data, {
          ...action.payload,
          createdBy: trustedActor?.name || action.payload.createdBy || 'System',
        });
        return { ...state, data: res.updatedState };
      } catch {
        return state;
      }
    }

    case 'TREASURY_CREATE_ACCOUNT': {
      try {
        const updated = createTreasuryAccountWithOpeningBalance(
          state.data,
          action.payload.account,
          trustedActor?.name || action.payload.createdBy || 'System',
        );
        return { ...state, data: updated };
      } catch {
        return state;
      }
    }

    case 'TREASURY_CLOSE_SHIFT': {
      try {
        const updated = closeTreasuryShift(state.data, {
          ...action.payload,
          createdBy: trustedActor?.name || action.payload.createdBy || 'System',
        });
        return { ...state, data: updated };
      } catch {
        return state;
      }
    }

    case 'TREASURY_REOPEN_SHIFT': {
      if (trustedActor && trustedActor.role !== 'owner') return state;
      try {
        const authorized = trustedActor ? trustedActor.role === 'owner' : Boolean(action.payload.authorized);
        const updated = reopenTreasuryShift(state.data, {
          ...action.payload,
          createdBy: trustedActor?.name || action.payload.createdBy || 'System',
          authorized,
        });
        return { ...state, data: updated };
      } catch {
        return state;
      }
    }

    case 'CASH_AUDIT': {
      try {
        const liveAccount = state.data.treasuryAccounts.find(a => a.id === action.payload.treasuryAccount.id);
        if (!liveAccount) return state;
        const res = performCashAudit(state.data, {
          ...action.payload,
          treasuryAccount: liveAccount,
          createdBy: trustedActor?.name || action.payload.createdBy || 'Cashier',
        });
        return { ...state, data: res.updatedState };
      } catch {
        return state;
      }
    }

    case 'ADD_BRANCH': {
      const existing = state.data.branches || [];
      if (existing.some(b => b.id === action.payload.id)) return state;
      newData = { ...state.data, branches: [...existing, action.payload] };
      return { ...state, data: newData };
    }

    case 'UPDATE_BRANCH': {
      const existing = state.data.branches || [];
      const updatedBranches = existing.map(b => (b.id === action.payload.id ? { ...b, ...action.payload } : b));
      const deactivatedActive = state.data.activeBranchId === action.payload.id && !action.payload.isActive;
      newData = {
        ...state.data,
        branches: updatedBranches,
        ...(deactivatedActive ? { activeBranchId: undefined } : {}),
      };
      return { ...state, data: newData };
    }

    case 'DELETE_BRANCH': {
      if (state.data.activeBranchId === action.payload) return state;
      const inUse =
        state.data.salesInvoices.some(s => s.branchId === action.payload)
        || state.data.purchaseInvoices.some(p => p.branchId === action.payload)
        || state.data.treasuryAccounts.some(a => a.branchId === action.payload);
      if (inUse) return state;
      newData = {
        ...state.data,
        branches: (state.data.branches || []).filter(b => b.id !== action.payload),
      };
      return { ...state, data: newData };
    }

    case 'RESET_DEMO': {
      if (trustedActor && trustedActor.role !== 'owner') return state;
      const fresh = getDefaultState();
      return { ...state, data: fresh };
    }

    default:
      return state;
  }
}
