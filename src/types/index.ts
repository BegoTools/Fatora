// ============================================================
// Fatora ERP - تعريفات الأنواع (Type Definitions)
// ============================================================

// --- دعم التوسع المستقبلي: إضافة roles/new types هنا ---

// ============================================================
// الصلاحيات المستقبلية (Future Roles)
// ============================================================
// الرتب المدمجة المعروفة (Built-in roles) + دعم رتب مخصّصة (custom string ids)
export type BuiltinRole =
  | 'owner'
  | 'admin'
  | 'manager'
  | 'sales'
  | 'accountant'
  | 'cashier'
  | 'warehouse'
  | 'purchasing'
  | 'customer_service'
  | 'employee';
export type UserRole = BuiltinRole | (string & {});

// ============================================================
// حالات الدفع (Payment Statuses)
// ============================================================
export type PaymentStatus = 'paid' | 'partial' | 'unpaid' | 'credit' | 'returned' | 'partly_returned';
export type PaymentMethod = 'cash' | 'card' | 'installment' | 'wallet' | 'credit';

/**
 * Immutable allocation of a financial document collection/payment.  `credit`
 * has no treasury account; every collected tender must name its exact account.
 * Rows are append-only business evidence, not a UI-only split-payment draft.
 */
export interface TenderAllocation {
  id: string;
  accountId: string | null;
  accountName: string;
  method: PaymentMethod;
  amount: number;
  createdAt: string;
  createdBy: string;
  createdById?: string;
  /** Source tender id when this row is a refund/reversal allocation. */
  reversesTenderId?: string;
}

/** Local-first branch identity.  Membership is deliberately explicit so the
 * same model can be persisted through the existing Supabase branch RLS later. */
export interface Branch {
  timeZone?: string;
  id: string;
  name: string;
  nameAr: string;
  isActive: boolean;
  createdAt: string;
}

export interface BranchMembership {
  branchId: string;
  userId: string;
  role?: UserRole;
  isActive: boolean;
}

export interface Category {
  id: string;
  name: string;
  nameAr: string;
  parentId: string | null;
  color: string;
  createdAt: string;
}

export interface ItemSubUnit {
  name: string;
  factor: number; // number of base units contained in one of this sub-unit (1 carton = 12 pieces => factor 12)
}

export interface Item {
  costRedacted?: boolean;
  id: string;
  barcode: string;
  barcodes: string[]; // additional/scanned barcodes mapped to the same item
  name: string;
  nameAr: string;
  categoryId: string;
  unit: string;
  subUnits: ItemSubUnit[]; // conversion units (carton -> strip -> piece)
  size?: string;
  color?: string;
  batchNumber?: string;
  expiryDate?: string;
  manufacturer?: string; // brand / manufacturing company
  supplierId?: string;
  purchasePrice: number;
  /**
   * Moving weighted-average inventory cost.  It is intentionally separate from
   * purchasePrice, which remains the editable last/expected vendor price.
   * Older backups omit this field and safely fall back to purchasePrice.
   */
  averageCost?: number;
  salePrice: number;
  wholesalePrice: number;
  profitMargin?: number; // percentage used to auto-compute sale price
  stockQuantity: number;
  minStockLevel: number;
  description: string;
  isActive: boolean;
  createdAt: string;
  image?: string;       // base64/blob صورة الصنف (مخزّنة محلياً في الـ DB)
  stockByWarehouse?: import('../services/warehouse').StockByWarehouse[];
  // ── الضريبة (Tax) ──
  taxable?: boolean;            // هل الصنف خاضع للضريبة (افتراضي true)
  taxRateOverride?: number;     // نسبة ضريبة خاصة بهذا الصنف (يتجاوز الإعداد العام)
  pricesIncludeVat?: boolean;  // هل سعر هذا الصنف شامل الضريبة
}

export interface Supplier {
  id: string;
  code?: string;
  name: string;
  nameAr: string;
  phone: string;
  email: string;
  address: string;
  taxId?: string;
  balance: number;
  isActive: boolean;
  createdAt: string;
}

export interface Customer {
  id: string;
  code?: string;
  name: string;
  nameAr: string;
  phone: string;
  email: string;
  address: string;
  taxId?: string;
  creditLimit: number;
  balance: number;
  notes?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt?: string;
  /** Optional branch preserves single-store backups while enforcing scoping for new records. */
  branchId?: string;
  createdById?: string;
  /** Persisted CRM profile. Missing values represent a safe zero-balance legacy profile. */
  loyalty?: Omit<import('../services/loyalty').LoyaltyAccount, 'customerId'>;
  giftCardBalance?: number;
  storeCreditBalance?: number;
  segmentIds?: string[];
}

/**
 * Immutable historical snapshot captured when a financial document is posted.
 * Guarantees original-copy reprints remain identical even if company, party,
 * catalog, or design settings change later. Never stores internal unit costs or profits.
 */
export interface InvoiceIssueSnapshot {
  version: number;
  issuedAt: string;
  businessDate: string;
  language?: 'ar' | 'en';
  templateVersion?: number;
  templateRenderer?: 'universal' | 'spreadsheet';
  currency: string;
  currencySymbol: string;
  company: {
    name: string;
    nameAr: string;
    address: string;
    phone: string;
    email: string;
    commercialRegistration?: string;
    taxId?: string;
    logoRef?: string;
    ownerName1?: string;
    ownerName2?: string;
  };
  branch?: { id: string; name: string; nameAr: string };
  warehouse?: { id: string; name: string; nameAr: string };
  party: {
    kind: 'customer' | 'supplier' | 'walk_in';
    id: string | null;
    code?: string;
    name: string;
    nameAr?: string;
    phone?: string;
    address?: string;
    email?: string;
    taxId?: string;
  };
  items: Array<{
    itemId: string;
    code: string;
    itemName: string;
    itemNameAr?: string;
    unit?: string;
    unitDetail?: string;
    quantity: number;
    unitPrice: number;
    discount: number;
    taxRate?: number;
    taxAmount?: number;
    total: number;
    totalInclTax?: number;
    batchNumber?: string;
    expiryDate?: string;
  }>;
  totals: {
    grossSubtotal: number;
    lineDiscount: number;
    invoiceDiscount: number;
    totalDiscount: number;
    taxableAmount: number;
    taxRate: number;
    taxAmount: number;
    pricesIncludeVat: boolean;
    extraCharges: Array<{ description: string; amount: number }>;
    shippingCost?: number;
    netInvoiceTotal: number;
  };
  paymentAtIssue: {
    paymentMethod: PaymentMethod;
    paymentStatus: PaymentStatus;
    tenderedAmount: number;
    changeAmount: number;
    paidAtIssue: number;
    advanceApplied: number;
    advanceIncludedInPreviousBalance?: boolean;
    tenders: Array<{
      id: string;
      method: PaymentMethod;
      accountName: string;
      amount: number;
      createdAt: string;
    }>;
    invoiceRemainingAtIssue: number;
    previousBalance: number | null;
    previousBalanceKnown: boolean;
    previousBalanceInvoiceRef?: string;
    totalBalanceDueAtIssue: number;
  };
  issuedBy: string;
  dueDate?: string;
  notes?: string;
}

export interface InvoiceShare {
  url: string;
  sha256: string;
  isRTL: boolean;
  number: string;
  version: 1;
}

export interface SaleInvoice {
  pdfShare?: InvoiceShare;
  businessDate?: string;
  reversalDate?: string;
  costPending?: boolean;
  warehouseId?: string;
  id: string;
  invoiceNumber: string;
  customerId: string | null;
  customerName: string;
  items: SaleItem[];
  subtotal: number;
  discount: number;
  total: number;
  paid: number;
  remaining: number;
  /** Exact payment collected upon initial issue (frozen across later collections). */
  paidAtIssue?: number;
  /** Gross amount handed over by the customer at issue (may exceed paid when cash change is returned). */
  tenderedAmount?: number;
  /** Cash change returned to the customer at issue (never counted as paid). */
  changeAmount?: number;
  /** Independent advance/on-account deposit applied to this invoice (distinct from paidAtIssue). */
  advanceApplied?: number;
  /** True when advanceApplied was already deducted from previousBalance to prevent double deduction. */
  advanceIncludedInPreviousBalance?: boolean;
  /** Optional explicit due date (never fabricated from unrelated installments). */
  dueDate?: string;
  previousBalance?: number;
  previousBalanceInvoiceRef?: string; // رقم آخر فاتورة مرتبطة بالرصيد السابق
  downPayment?: number;               // تحت الحساب (مبلغ مقدّم)
  netAmount?: number;                 // الصافي = الإجمالي + حساب سابق - تحت الحساب
  paymentMethod: PaymentMethod;
  /** Immutable posted/collected payment evidence. Old records omit this. */
  tenders?: TenderAllocation[];
  /** Undefined means a legacy, pre-branch record and remains readable. */
  branchId?: string;
  paymentStatus: PaymentStatus;
  notes: string;
  extraCharges: ExtraCharge[];
  createdAt: string;
  createdBy: string;
  /** Stable operator identity; names remain display-only audit text. */
  createdById?: string;
  updatedAt?: string;
  /** Documents created before this workflow existed are interpreted as posted. */
  lifecycleStatus?: FinancialDocumentStatus;
  approvedAt?: string;
  approvedBy?: string;
  postedAt?: string;
  postedBy?: string;
  reversedAt?: string;
  reversedBy?: string;
  reversalReason?: string;
  reversalOf?: string;
  /** Pre-receipt inventory snapshots so reversals restore exact moving average cost. */
  previousAverageCosts?: Record<string, { quantity: number; averageCost: number }>;
  // ── الضريبة (VAT) ──
  pricesIncludeVat?: boolean;  // هل الأسعار شاملة الضريبة في هذه الفاتورة
  taxRate?: number;            // نسبة الضريبة المطبّقة
  taxableAmount?: number;      // صافي القيمة الخاضعة للضريبة (قبل الضريبة)
  taxAmount?: number;          // قيمة الضريبة
  totalInclTax?: number;       // الإجمالي شامل الضريبة
  /** Immutable promotion evidence created at posting, never recomputed from today's rules. */
  promotionOperationId?: string;
  loyaltyRedemptionPoints?: number;
  loyaltyDiscount?: number;
  couponId?: string;
  couponCode?: string;
  couponDiscount?: number;
  managerApprovedBy?: string;
  managerApprovalReason?: string;
  managerApprovedAt?: string;
  /** Frozen historical snapshot captured when this sale is posted for immutable original reprints. */
  issueSnapshot?: InvoiceIssueSnapshot;
}

export interface SaleItem {
  itemId: string;
  itemName: string;
  barcode?: string;
  unit?: string;
  unitDetail?: string;
  quantity: number;
  unitPrice: number;
  /** Cost per unit frozen when the sale is posted; used for auditable COGS. */
  unitCost?: number;
  discount: number;
  total: number;
  // ── الضريبة (VAT) لكل سطر ──
  taxable?: boolean;            // هل السطر خاضع للضريبة
  taxRate?: number;             // نسبة ضريبة السطر (override)
  taxAmount?: number;           // ضريبة السطر
  totalInclTax?: number;        // إجمالي السطر شامل الضريبة
}

export type { WarehouseMembership } from '../services/warehouse';

export interface PurchaseInvoice {
  businessDate?: string;
  reversalDate?: string;
  warehouseId?: string;
  id: string;
  invoiceNumber: string;
  supplierId: string;
  supplierName: string;
  items: PurchaseItem[];
  subtotal: number;
  discount: number;
  shippingCost: number;
  total: number;
  paid: number;
  remaining: number;
  paidAtIssue?: number;
  previousBalance?: number;
  dueDate?: string;
  paymentStatus: PaymentStatus;
  tenders?: TenderAllocation[];
  branchId?: string;
  notes: string;
  extraCharges: ExtraCharge[];
  createdAt: string;
  createdBy: string;
  /** Stable operator identity; names remain display-only audit text. */
  createdById?: string;
  /** Documents created before this workflow existed are interpreted as posted. */
  lifecycleStatus?: FinancialDocumentStatus;
  approvedAt?: string;
  approvedBy?: string;
  postedAt?: string;
  postedBy?: string;
  reversedAt?: string;
  reversedBy?: string;
  reversalReason?: string;
  reversalOf?: string;
  /** Pre-receipt inventory snapshots so reversals restore exact moving average cost. */
  previousAverageCosts?: Record<string, { quantity: number; averageCost: number }>;
  // ── الضريبة (VAT) ──
  pricesIncludeVat?: boolean;
  taxRate?: number;
  taxableAmount?: number;
  taxAmount?: number;
  totalInclTax?: number;
  issueSnapshot?: InvoiceIssueSnapshot;
}

export type FinancialDocumentStatus = 'draft' | 'approved' | 'posted' | 'reversed';

export interface PurchaseItem {
  itemId: string;
  itemName: string;
  barcode?: string;
  unit?: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  total: number;
  batchNumber?: string;
  expiryDate?: string;
  // ── الضريبة (VAT) لكل سطر ──
  taxable?: boolean;
  taxRate?: number;
  taxAmount?: number;
  totalInclTax?: number;
}

export interface ReturnInvoice {
  businessDate?: string;
  costPending?: boolean;
  warehouseId?: string;
  id: string;
  returnNumber: string;
  originalInvoiceId: string | null;
  originalInvoiceNumber: string;
  customerId: string | null;
  customerName: string;
  items: SaleItem[];
  total: number;
  taxAmount?: number;
  refund: number;
  notes: string;
  createdAt: string;
  createdBy: string;
  createdById?: string;
  branchId?: string;
  /** Exact account mapping for cash refunded to the customer. */
  refundTenders?: TenderAllocation[];
  issueSnapshot?: InvoiceIssueSnapshot;
}

export interface ExchangeInvoice {
  businessDate?: string;
  costPending?: boolean;
  warehouseId?: string;
  /** Warehouse receiving the returned items (source sale warehouse). */
  returnWarehouseId?: string;
  /** Warehouse issuing the replacement items. */
  replacementWarehouseId?: string;
  id: string;
  exchangeNumber: string;
  originalInvoiceId: string | null;
  originalInvoiceNumber: string;
  customerId: string | null;
  customerName: string;
  returnedItems: SaleItem[];
  newItems: SaleItem[];
  returnedTotal: number;
  newTotal: number;
  returnedTaxAmount?: number;
  newTaxAmount?: number;
  priceDifference: number;
  paid: number;
  paymentMethod?: PaymentMethod;
  notes: string;
  createdAt: string;
  createdBy: string;
  createdById?: string;
  branchId?: string;
  tenders?: TenderAllocation[];
  issueSnapshot?: InvoiceIssueSnapshot;
}

export interface CustomerAdjustment {
  businessDate?: string;
  id: string;
  customerId: string;
  amount: number;
  reason: string;
  createdAt: string;
  createdBy: string;
}

// ============================================================
// إشعارات الخصم والإضافة (Credit / Debit Notes) — المرحلة 2.6
// - CreditNote: إشعار دائن (يقلل مديونية العميل / يعيد مبلغ) — مرتجع ضريبي
// - DebitNote:  إشعار مدين (يزيد مديونية العميل) — إضافة رسوم/فروقات
// كلاهما مرتبط بطرف (عميل/مورد) وقد يرتبط بفاتورة أصلية.
// ============================================================
export type NotePartyType = 'customer' | 'supplier';
export type NoteDirection = 'credit' | 'debit';

export interface CreditDebitNote {
  businessDate?: string;
  id: string;
  number: string;            // رقم الإشعار
  direction: NoteDirection;  // credit (دائن) | debit (مدين)
  partyType: NotePartyType;  // customer | supplier
  partyId: string;           // معرّف العميل/المورد
  partyName: string;
  originalInvoiceId?: string | null; // فاتورة أصلية مرتبطة (اختياري)
  originalInvoiceNumber?: string;
  reason: string;
  amount: number;            // القيمة الصافية (قبل الضريبة إن وُجدت)
  taxRate?: number;
  taxAmount?: number;
  totalInclTax?: number;
  settlementMode?: 'account' | 'cash';
  treasuryAccountId?: string;
  createdAt: string;
  createdBy: string;
  createdById?: string;
  branchId?: string;
  notes?: string;
}

export interface AuditLogEntry {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  description: string;
  before?: string;
  after?: string;
  createdAt: string;
  createdBy: string;
}

export interface TreasuryAccount {
  id: string;
  name: string;
  nameAr: string;
  type: 'safe' | 'bank' | 'wallet';
  balance: number;
  accountNumber?: string;
  bankName?: string;
  isActive: boolean;
  createdAt: string;
  branchId?: string;
}

export interface Transaction {
  id: string;
  accountId: string;
  accountName: string;
  type: 'income' | 'expense' | 'transfer_in' | 'transfer_out' | 'tax' | 'cheque' | 'loan' | 'drawing' | 'opening_balance';
  amount: number;
  description: string;
  referenceNumber: string;
  category: string;
  date: string;
  createdAt: string;
  createdBy: string;
  /** Stable operator identity for local branch-membership validation. */
  createdById?: string;
  branchId?: string;
  tenderId?: string;
}

export interface Employee {
  id: string;
  employeeNumber: string;
  name: string;
  nameAr: string;
  phone: string;
  email: string;
  address: string;
  jobTitle: string;
  department: string;
  hireDate: string;
  salary: number;
  commissionRate: number;
  isActive: boolean;
  userId?: string;
  createdAt: string;
}

export interface AttendanceRecord {
  id: string;
  employeeId: string;
  employeeName: string;
  date: string;
  checkIn: string;
  checkOut: string;
  status: 'present' | 'absent' | 'late' | 'leave' | 'holiday';
  notes: string;
}

export interface PayrollRecord {
  id: string;
  employeeId: string;
  employeeName: string;
  month: string;
  year: number;
  baseSalary: number;
  commission: number;
  bonus: number;
  deductions: number;
  advanceDeduction?: number;
  socialInsurance: number;
  netSalary: number;
  status: 'draft' | 'approved' | 'paid';
  createdAt: string;
}

export interface EmployeeAdvance {
  id: string;
  employeeId: string;
  employeeName: string;
  date: string;
  amount: number;
  reason: string;
  repaidAmount: number;
  status: 'pending' | 'partial' | 'repaid';
  notes: string;
  createdAt: string;
}

export interface Installment {
  id: string;
  invoiceId: string;
  customerName: string;
  amount: number;
  paidAmount: number;
  dueDate: string;
  installmentNumber: number;
  totalInstallments: number;
  status: 'pending' | 'partial' | 'paid' | 'overdue';
  createdAt: string;
}

export interface FixedAsset {
  id: string;
  name: string;
  nameAr: string;
  category: string;
  purchaseDate: string;
  purchasePrice: number;
  salvageValue: number;
  usefulLife: number;
  depreciationMethod: 'straight_line';
  annualDepreciation: number;
  accumulatedDepreciation: number;
  netBookValue: number;
  isActive: boolean;
}

// ============================================================
// User: تم تحديث الحقل role ليدعم جميع الصلاحيات المستقبلية
// ============================================================
export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  avatar?: string;
  isActive: boolean;
  teamId?: string;
  teamMemberId?: string; // Add this to query permissions
  permissions?: Record<string, { can_view: boolean, can_create: boolean, can_edit: boolean, can_delete: boolean }>;
}

// حساب المصادقة المحلي (يُخزَّن في IndexedDB مع كلمة سر مُشفَّرة)
export interface AuthAccount {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  passwordHash: string;
  salt: string;
  isActive: boolean;
  createdAt: string;
}

export interface CompanySettings {
  name: string;
  nameAr: string;
  address: string;
  phone: string;
  email: string;
  commercialRegistration: string;
  currency: string;
  currencySymbol: string;
  fiscalYearStart: string;
  logo?: string;
  ownerName1?: string;       // اسم المالك/الشريك الأول (يظهر في الفاتورة)
  ownerName2?: string;       // اسم المالك/الشريك الثاني (يظهر في الفاتورة)
  accentColor?: string;      // اللون الأساسي المخصّص للتطبيق (hex)
  // ── الضريبة (Tax) ──
  taxId?: string;            // الرقم الضريبي (EG: VAT registration number)
  vatRate?: number;          // نسبة الضريبة الافتراضية (مصر 0.14)
  taxAuthority?: string;    // جهة الضرائب
  pricesIncludeVat?: boolean; // هل الأسعار شاملة الضريبة افتراضيًا
  socialInsuranceRate?: number; // نسبة التأمينات الاجتماعية (افتراضي 8%)
  commissionBasis?: 'salary' | 'sales'; // أساس احتساب عمولة الموظف
  cashierMaxDiscountPercent?: number; // الحد الأقصى لنسبة خصم الكاشير (%)
  customUnits?: Array<{ value: string; label: string; labelAr: string }>;
}

export interface ExtraCharge {
  id: string;
  description: string;
  amount: number;
}

// ============================================================
// تصميم الفواتير (Invoice Designer)
// إعدادات تُطبَّق تلقائيًا على جميع الفواتير عند الحفظ.
// ============================================================
export type InvoiceType = 'sale' | 'purchase' | 'return' | 'exchange';

export interface InvoiceCustomField {
  labelEn: string;
  labelAr: string;
  value: string;
}

export interface InvoiceSheetCellStyle {
  bold?: boolean;
  italic?: boolean;
  fontFamily?: string;
  fontSize?: number;
  color?: string;
  backgroundColor?: string;
  align?: 'left' | 'center' | 'right';
  verticalAlign?: 'top' | 'middle' | 'bottom';
  border?: boolean;
  borderWidth?: number;
  borderStyle?: 'solid' | 'dashed' | 'dotted';
}

export interface InvoiceSheetCell {
  id: string;
  row: number;
  column: number;
  value: string;
  /** Locally selected logo, signature, seal, or other bitmap for this cell. */
  imageData?: string;
  imageAlt?: string;
  /** Original static content used to create a QR image, so it can be regenerated. */
  qrValue?: string;
  rowSpan?: number;
  columnSpan?: number;
  style?: InvoiceSheetCellStyle;
}

export interface InvoiceSpreadsheetLayout {
  columnWidths: number[];
  rowHeights: number[];
  cells: InvoiceSheetCell[];
}

// نصوص الفاتورة الثابتة القابلة للتعديل (فارغة = استخدام الافتراضي)
export interface InvoiceLabelOverrides {
  saleTitleEn?: string;
  saleTitleAr?: string;
  purchaseTitleEn?: string;
  purchaseTitleAr?: string;
  returnTitleEn?: string;
  returnTitleAr?: string;
  exchangeTitleEn?: string;
  exchangeTitleAr?: string;
  dateTimeEn?: string;
  dateTimeAr?: string;
  dateEn?: string;
  dateAr?: string;
  timeEn?: string;
  timeAr?: string;
  totalDueEn?: string;
  totalDueAr?: string;
  remainingEn?: string;
  remainingAr?: string;
  paidEn?: string;
  paidAr?: string;
  invoiceNoEn?: string;
  invoiceNoAr?: string;
  sellerEn?: string;
  sellerAr?: string;
  managementEn?: string;
  managementAr?: string;
  customerEn?: string;
  customerAr?: string;
  supplierEn?: string;
  supplierAr?: string;
  codeEn?: string;
  codeAr?: string;
  productEn?: string;
  productAr?: string;
  qtyEn?: string;
  qtyAr?: string;
  priceEn?: string;
  priceAr?: string;
  totalEn?: string;
  totalAr?: string;
  subtotalEn?: string;
  subtotalAr?: string;
  previousBalanceEn?: string;
  previousBalanceAr?: string;
  underAccountEn?: string;
  underAccountAr?: string;
  netEn?: string;
  netAr?: string;
  grandTotalEn?: string;
  grandTotalAr?: string;
  discountEn?: string;
  discountAr?: string;
}

export type InvoiceSectionId = 'header' | 'details' | 'items' | 'totals' | 'footer';

export type UniversalTableColumnField =
  | 'index'
  | 'code'
  | 'description'
  | 'unit'
  | 'qty'
  | 'unitPrice'
  | 'discount'
  | 'taxRate'
  | 'taxAmount'
  | 'total'
  | 'batchExpiry';

export type UniversalBlockZone =
  | 'header'
  | 'details'
  | 'before_items'
  | 'side_column'
  | 'after_summary'
  | 'footer';

export type UniversalBlockKind =
  | 'text'
  | 'field'
  | 'image'
  | 'divider'
  | 'notice'
  | 'static_qr';

export type UniversalPageVisibility = 'first' | 'last' | 'every';
export type UniversalLanguageRule = 'all' | 'ar' | 'en';

export type UniversalFieldId =
  | 'storeLogo'
  | 'storeName'
  | 'storeAddressPhone'
  | 'storeCr'
  | 'storeTaxId'
  | 'docBadge'
  | 'docNumber'
  | 'paymentSummary'
  | 'qrCode'
  | 'partyBox'
  | 'partyCode'
  | 'partyAddressPhone'
  | 'partyTaxId'
  | 'issueBox'
  | 'branch'
  | 'dateTime'
  | 'dueDate'
  | 'originalInvoice'
  | 'warehouse'
  | 'salesPerson'
  | 'management'
  | 'subtotal'
  | 'discount'
  | 'shipping'
  | 'extraCharges'
  | 'vat'
  | 'netInvoice'
  | 'paidAtIssue'
  | 'advanceApplied'
  | 'invoiceRemaining'
  | 'previousBalance'
  | 'finalBar'
  | 'tendersCard'
  | 'notesCard'
  | 'thankYou'
  | 'pageNumbers'
  | 'fatoraBrand';

export interface UniversalDisplayRule {
  hideWhenEmpty?: boolean;
  documentTypes?: InvoiceType[];
  languages?: UniversalLanguageRule;
  pageVisibility?: UniversalPageVisibility;
}

export interface UniversalStyleProps {
  align?: 'start' | 'center' | 'end';
  verticalAlign?: 'top' | 'middle' | 'bottom';
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: 400 | 500 | 600 | 700;
  color?: string;
  backgroundColor?: string;
  borderColor?: string;
  borderWidth?: number;
  borderStyle?: 'solid' | 'dashed' | 'dotted' | 'none';
  paddingPx?: number;
  marginTopPx?: number;
}

export interface UniversalSectionConfig {
  visible: boolean;
  backgroundColor?: string;
  textColor?: string;
  borderColor?: string;
  paddingPx?: number;
  align?: 'start' | 'center' | 'end';
  pageVisibility?: UniversalPageVisibility;
}

export interface UniversalFieldConfig {
  visible: boolean;
  labelAr?: string;
  labelEn?: string;
  rules?: UniversalDisplayRule;
  style?: UniversalStyleProps;
}

export interface UniversalTableColumnConfig {
  id: string;
  field: UniversalTableColumnField;
  visible: boolean;
  labelAr: string;
  labelEn: string;
  widthPct: number;
  align: 'start' | 'center' | 'end';
  bold?: boolean;
}

export interface UniversalTableConfig {
  wrapDescription: boolean;
  showUnitInSubline: boolean;
  repeatHeaderOnPages: boolean;
  stripedRows: boolean;
  headerBg: string;
  headerText: string;
  borderColor: string;
  columns: UniversalTableColumnConfig[];
}

export interface UniversalCustomBlock {
  id: string;
  kind: UniversalBlockKind;
  zone: UniversalBlockZone;
  visible: boolean;
  width: 'full' | 'half';
  labelAr: string;
  labelEn: string;
  textAr?: string;
  textEn?: string;
  fieldKey?: string;
  imageData?: string;
  imageRef?: string;
  imageAlt?: string;
  imageWidthPx?: number;
  imageHeightPx?: number;
  qrValue?: string;
  qrImageData?: string;
  style?: UniversalStyleProps;
  rules?: UniversalDisplayRule;
}

export interface UniversalInvoiceTemplateConfig {
  typography: {
    headingFont: string;
    bodyFont: string;
    monoFont: string;
    baseFontSize: number;
    tableFontSize: number;
  };
  colors: {
    accentColor: string;
    partyBoxBg: string;
    summaryMidBg: string;
    borderColor: string;
    textColor: string;
    mutedColor: string;
  };
  page: {
    paddingPx: number;
    sectionGapPx: number;
    logoSizePx: number;
    qrSizePx: number;
  };
  sectionOrder: InvoiceSectionId[];
  sections: Record<InvoiceSectionId, UniversalSectionConfig>;
  fields: Partial<Record<UniversalFieldId, UniversalFieldConfig>>;
  table: UniversalTableConfig;
  blocks: UniversalCustomBlock[];
}

export interface InvoiceDesignRevision {
  version: number;
  savedAt: string;
  savedBy?: string;
  renderer: 'universal' | 'spreadsheet';
  note?: string;
  snapshot: Omit<InvoiceDesign, 'history' | 'logoAssets' | 'legacyBackup'>;
}

export interface InvoiceDesignLegacyBackup {
  capturedAt: string;
  reason: string;
  renderer: 'spreadsheet';
  spreadsheet: InvoiceSpreadsheetLayout;
}

export interface InvoiceLayoutSettings {
  sectionOrder: InvoiceSectionId[];
  fontFamily: string;
  baseFontSize: number;
  headerHeight: number;
  logoWidth: number;
  tableFontSize: number;
  showFooter: boolean;
  tableHeaderColor: string;
  totalsLabelColor: string;
  /** Per-section presentation controls used by the visual invoice designer. */
  sectionStyles?: Partial<Record<InvoiceSectionId, {
    hidden?: boolean;
    width?: number;
    height?: number;
    padding?: number;
    backgroundColor?: string;
    textColor?: string;
    align?: 'start' | 'center' | 'end';
  }>>;
}

export interface InvoiceDesign {
  sharePostedSales?: boolean;
  templateId: 'standard';
  /** Schema version (2 = Universal Click Designer + Rollback History). */
  schemaVersion?: number;
  /** Active invoice layout engine: 'universal' (A4 Fatora ERP design) or legacy 'spreadsheet'. */
  renderer?: 'universal' | 'spreadsheet';
  /** Monotonic version incremented on saved customizations so historical snapshots record template version. */
  version?: number;
  /** Timestamp & actor of last confirmed template save. */
  updatedAt?: string;
  updatedBy?: string;
  accentColor: string;
  logo?: string;
  /** Deduplicated historical logo & designer image asset store keyed by short hash. */
  logoAssets?: Record<string, string>;
  showLogo: boolean;
  showQr?: boolean;
  showManagement: boolean;
  managementName: string;
  showSalesPerson: boolean;
  showPreviousBalance: boolean;
  customField1: InvoiceCustomField;
  customField2: InvoiceCustomField;
  /** User-defined fields; kept separate from the original two fields for backwards compatibility. */
  customFields?: InvoiceCustomField[];
  spreadsheet?: InvoiceSpreadsheetLayout;
  /** Structured configuration for the Universal A4 click-based designer. */
  universal?: UniversalInvoiceTemplateConfig;
  /** Internal rollback history for this single company template (never a multi-template picker). */
  history?: InvoiceDesignRevision[];
  /** Preserved raw legacy spreadsheet template captured before any conversion or upgrade. */
  legacyBackup?: InvoiceDesignLegacyBackup;
  footerTextEn: string;
  footerTextAr: string;
  thankYouEn: string;
  thankYouAr: string;
  labels: InvoiceLabelOverrides;
  layout?: InvoiceLayoutSettings;
}

// ============================================================
// حركات حساب العميل (Customer Transactions) — لكشف الحساب
// ============================================================
export type CustomerTransactionType = 'invoice' | 'payment' | 'adjustment' | 'return' | 'exchange' | 'credit_note' | 'debit_note';

export interface CustomerTransaction {
  businessDate?: string;
  id: string;
  customerId: string;
  type: CustomerTransactionType;
  amount: number;
  direction: 'debit' | 'credit'; // debit = مدين (على العميل)، credit = دائن (له)
  reason?: string;               // سبب الحركة (إجباري للتعديل اليدوي)
  relatedInvoiceId?: string;     // ربط بفاتورة
  relatedInvoiceNumber?: string; // رقم الفاتورة للعرض
  createdAt: string;
  createdBy: string;
}

export interface PaymentAllocation {
  id: string;
  voucherRef: string;
  partyType: 'customer' | 'supplier';
  partyId: string;
  invoiceId: string;
  amount: number;
  createdAt: string;
  createdBy: string;
}

export interface TreasuryShiftLock {
  businessDate?: string;
  closedAt: string;
  referenceNumber: string;
  closedBy: string;
}

export interface AppState {
  company: CompanySettings;
  invoiceDesign: InvoiceDesign;
  categories: Category[];
  items: Item[];
  suppliers: Supplier[];
  customers: Customer[];
  salesInvoices: SaleInvoice[];
  purchaseInvoices: PurchaseInvoice[];
  returns: ReturnInvoice[];
  exchanges: ExchangeInvoice[];
  customerAdjustments: CustomerAdjustment[];
  creditDebitNotes: CreditDebitNote[];
  auditLogs: AuditLogEntry[];
  treasuryAccounts: TreasuryAccount[];
  transactions: Transaction[];
  employees: Employee[];
  attendanceRecords: AttendanceRecord[];
  payrollRecords: PayrollRecord[];
  employeeAdvances: EmployeeAdvance[];
  installments: Installment[];
  fixedAssets: FixedAsset[];
  users: User[];
  notifications: AppNotification[];
  journalEntries?: JournalEntry[];
  sectorProfile?: SectorProfile;
  maintenanceReceipts?: MaintenanceReceipt[];
  customerTransactions?: CustomerTransaction[]; // حركات حساب العملاء
  branches?: Branch[];
  branchMemberships?: BranchMembership[];
  /** Active local operator branch. Undefined preserves legacy single-branch backups. */
  activeBranchId?: string;
  /** Optional CRM catalogues; omitted by legacy backups and initialized lazily. */
  loyaltyTiers?: import('../services/loyalty').LoyaltyTier[];
  coupons?: import('../services/loyalty').Coupon[];
  customerSegments?: import('../services/loyalty').CustomerSegment[];
  segmentPriceRules?: import('../services/loyalty').SegmentPriceRule[];
  marginPolicy?: import('../services/loyalty').MarginPolicy;
  
  // Warehouse State
  warehouses?: import('../services/warehouse').Warehouse[];
  warehouseMemberships?: import('../services/warehouse').WarehouseMembership[];
  stockTransfers?: import('../services/warehouse').StockTransfer[];
  stockCounts?: import('../services/warehouse').StockCount[];
  bundleAssemblies?: import('../services/warehouse').BundleAssembly[];
  paymentAllocations?: PaymentAllocation[];
  lockedTreasuryAccounts?: Record<string, TreasuryShiftLock>;
  /** Shared signed license token synced across all members of the active team. */
  teamLicenseKey?: string;
}

// ============================================================
// قيود اليومية المحاسبية المزدوجة (Double-Entry Journal Entries)
// ============================================================
export interface JournalLine {
  accountId: string;
  accountName: string;
  accountNameAr?: string;
  debit: number;   // مدين
  credit: number;  // دائن
  memo?: string;
}

export interface JournalEntry {
  branchId?: string;
  postingKey?: string;
  tenderIds?: string[];
  costPending?: boolean;
  id: string;
  entryNumber: string;
  sourceType: 'sale' | 'purchase' | 'return' | 'payment' | 'payroll' | 'cash_audit' | 'manual' | 'maintenance' | 'opening' | 'adjustment';
  sourceId: string;
  date: string;
  description: string;
  lines: JournalLine[];
  totalDebit: number;
  totalCredit: number;
  createdAt: string;
  createdBy?: string;
}

// ============================================================
// تهيئة وتخصيص القطاعات (Sector Profiles)
// ============================================================
export type SectorTypeId = 'general' | 'clothing' | 'supermarket' | 'pharmacy' | 'electronics' | 'maintenance' | 'distribution' | 'cosmetics';

export interface SectorProfile {
  id: SectorTypeId;
  name: string;
  nameAr: string;
  descriptionAr: string;
  showColorSize: boolean;
  showWeightScaleBarcode: boolean;
  showSerialTracking: boolean;
  showInstallments: boolean;
  showExpiryDate: boolean;
  showMaintenanceModule: boolean;
  defaultModule: ModuleId;
  allowNegativeStock?: boolean;
  autoItemCoding?: boolean;
}

// ============================================================
// موديول الورش والصيانة (Maintenance & Workshop Receipts)
// ============================================================
export type MaintenanceStatus = 'received' | 'under_inspection' | 'ready' | 'delivered' | 'cancelled';

export interface MaintenanceReceipt {
  id: string;
  receiptNumber: string;
  customerName: string;
  customerPhone: string;
  deviceName: string;
  deviceModel?: string;
  serialNumber?: string;
  reportedFault: string;
  expectedCost: number;
  finalCost?: number;
  depositPaid: number;
  balanceCollected?: number;
  technicianName: string;
  technicianCommission: number; // عمولة أو أجر الفني
  commissionPaid?: boolean;
  status: MaintenanceStatus;
  receivedDate: string;
  expectedDeliveryDate: string;
  deliveredDate?: string;
  settledAt?: string;
  notes?: string;
  footerTerms?: string;
  createdAt: string;
  createdBy: string;
}

// ============================================================
// جرد ومطابقة الخزينة (Cash Audit & Reconciliation)
// ============================================================
export interface CashAuditRecord {
  id: string;
  auditNumber: string;
  treasuryAccountId: string;
  treasuryAccountName: string;
  bookBalance: number;       // الرصيد الدفتري
  actualCashBalance: number; // الرصيد الفعلي في الصندوق
  difference: number;        // الفارق (موجب = زيادة، سالب = عجز)
  status: 'matched' | 'deficit' | 'surplus';
  adjustmentJournalId?: string; // معرّف القيد التسويي لـ postJournalEntry
  notes?: string;
  createdAt: string;
  createdBy: string;
}

export interface AppNotification {
  id: string;
  title: string;
  titleAr: string;
  message: string;
  messageAr: string;
  type: 'info' | 'warning' | 'error' | 'success';
  isRead: boolean;
  createdAt: string;
}

export type ModuleId =
  | 'dashboard'
  | 'inventory'
  | 'sales'
  | 'customers'
  | 'returns'
  | 'exchange'
  | 'purchases'
  | 'expenses'
  | 'treasury'
  | 'reports'
  | 'hr'
  | 'settings'
  | 'support';

export interface NavItem {
  id: ModuleId;
  label: string;
  labelAr: string;
  icon: string;
  badge?: number;
}

// ============================================================
// واجهة مزود الذكاء الاصطناعي (AI Provider Interface)
// تسمح بتبديل مزود الخدمة عبر بوابة Fatora متعددة المزودين
// ============================================================
export interface AIProvider {
  name: string;
  generateResponse(
    prompt: string,
    context?: string,
    image?: { base64: string; mimeType: string },
  ): Promise<string>;
  isAvailable(): boolean;
}

// ============================================================
// واجهة التخزين (Repository Interface)
// تجرد طبقة التخزين (localStorage, IndexedDB, API, SQL...)
// ============================================================
export interface IDataRepository {
  load(): AppState;
  save(state: AppState): void;
  reset(): AppState;
  export(): string;
  import(json: string): boolean;
}
