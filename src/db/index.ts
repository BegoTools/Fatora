// ============================================================
// Fatora ERP - إدارة البيانات المحلية (Local Data Management)
// ------------------------------------------------------------
// التخزين الأساسي ملف JSON ذري على القرص عبر Tauri fs في سطح المكتب
// (مع نسخ احتياطي يومي)، أو عبر IndexedDB مع مزامنة Supabase في الويب.
// نحتفظ بنسخة في الذاكرة لتوفير واجهة متزامنة (sync) للمكوّنات.
// ============================================================

import type { User, AppState, CompanySettings, TreasuryAccount, InvoiceDesign } from '@/types';
import { createInvoiceSpreadsheetTemplate, isCustomizedInvoiceSpreadsheet } from '@/components/invoice/invoiceSpreadsheetTemplate';
import { createDefaultUniversalConfig, INVOICE_DESIGN_SCHEMA_VERSION, resolveUniversalConfig } from '@/components/invoice/invoiceDesignSchema';
import { idbGet, idbSet } from './idb';
import {
  loadFromFile,
  saveToFile,
  saveStateNow,
  awaitLatestCloudSync,
  getKnownRemoteVersion,
  getRemoteTenantVersion,
  inspectTenantSyncConflict,
  resolveTenantSyncConflict,
  pullLatestFromCloud,
  getFileCache,
  setFileCache,
  isTauri,
  clearFileStore,
  clearTenantLocalCache,
  setActiveTeamId,
  getActiveTeamId,
  flushDurableLocalState,
  forceOverwriteTenantState,
} from './fileStore';
import { z } from 'zod';
import { getDefaultWarehouses } from '@/services/warehouse';

const defaultCompany: CompanySettings = {
  name: 'My Store',
  nameAr: 'متجري',
  address: '',
  phone: '',
  email: '',
  commercialRegistration: '',
  currency: 'EGP',
  currencySymbol: 'ج.م',
  fiscalYearStart: `${new Date().getFullYear()}-01-01`,
  // ضريبة افتراضية (مصر: 14%)
  vatRate: 0.14,
  pricesIncludeVat: false,
};

// إعدادات تصميم الفواتير الافتراضية
export function getDefaultInvoiceDesign(): InvoiceDesign {
  const baseDesign: InvoiceDesign = {
    templateId: 'standard',
    schemaVersion: INVOICE_DESIGN_SCHEMA_VERSION,
    renderer: 'universal',
    version: 1,
    accentColor: '#00377D',
    logo: '',
    showLogo: true,
    showQr: true,
    showManagement: true,
    managementName: '',
    showSalesPerson: true,
    showPreviousBalance: true,
    customField1: { labelEn: '', labelAr: '', value: '' },
    customField2: { labelEn: '', labelAr: '', value: '' },
    footerTextEn: '',
    footerTextAr: '',
    thankYouEn: 'Thank you for your business • We are always glad to serve you',
    thankYouAr: 'شكراً لتعاملكم معنا • تسعدنا خدمتكم دائماً',
    labels: {},
    // Legacy workbook retained for backwards compatibility with customized spreadsheet templates.
    spreadsheet: createInvoiceSpreadsheetTemplate(),
    layout: {
      sectionOrder: ['header', 'details', 'items', 'totals', 'footer'],
      fontFamily: 'IBM Plex Sans Arabic, Arial, sans-serif',
      baseFontSize: 14,
      headerHeight: 112,
      logoWidth: 56,
      tableFontSize: 14,
      showFooter: true,
      tableHeaderColor: '#F3F3FB',
      totalsLabelColor: '#434752',
    },
  };
  baseDesign.universal = createDefaultUniversalConfig(baseDesign);
  return baseDesign;
}

// خزينة رئيسية واحدة برصيد صفر حتى يعمل النظام من البداية
function defaultTreasuryAccounts(): TreasuryAccount[] {
  return [
    {
      id: 'acc-1',
      name: 'Main Safe',
      nameAr: 'الخزينة الرئيسية',
      type: 'safe',
      balance: 0,
      isActive: true,
      createdAt: new Date().toISOString(),
    },
  ];
}

// ============================================================
// الحالة الافتراضية = فارغة تمامًا (بداية نظيفة لمستخدم جديد)
// ============================================================
export function getDefaultState(): AppState {
  return {
    company: { ...defaultCompany },
    invoiceDesign: getDefaultInvoiceDesign(),
    categories: [],
    items: [],
    suppliers: [],
    customers: [],
    salesInvoices: [],
    purchaseInvoices: [],
    returns: [],
    exchanges: [],
    customerAdjustments: [],
    creditDebitNotes: [],
    auditLogs: [],
    treasuryAccounts: defaultTreasuryAccounts(),
    transactions: [],
    employees: [],
    attendanceRecords: [],
    payrollRecords: [],
    employeeAdvances: [],
    installments: [],
    fixedAssets: [],
    users: [],
    notifications: [],
    journalEntries: [],
    customerTransactions: [],
    sectorProfile: {
      id: 'general',
      name: 'General Retail & Wholesale',
      nameAr: 'عام / تجارة ومتنوعات',
      descriptionAr: 'قطاع تجاري عام يناسب المتاجر المتنوعة والأنشطة العامة',
      showColorSize: false,
      showWeightScaleBarcode: false,
      showSerialTracking: false,
      showInstallments: true,
      showExpiryDate: false,
      showMaintenanceModule: false,
      defaultModule: 'dashboard',
      allowNegativeStock: false,
      autoItemCoding: true,
    },
    maintenanceReceipts: [],
    warehouses: getDefaultWarehouses(),
    warehouseMemberships: [],
    stockTransfers: [],
    stockCounts: [],
    bundleAssemblies: [],
  };
}

// حالة فارغة (نفس الافتراضية) — للتصفير الكامل
export function getEmptyState(): AppState {
  return getDefaultState();
}

// ============================================================
// واجهة متزامنة (تعتمد على النسخة المخزّنة في الذاكرة)
// ============================================================
export function loadState(): AppState {
  return getFileCache() ?? getDefaultState();
}

/**
 * حفظ الحالة. يستخدم طبقة تخزين الملف الذرية في الإنتاج (Tauri fs)
 * مع fallback لـ IndexedDB في وضع المتصفح. الكتابة متسلسلة وآمنة.
 * يُعيد Promise يمكن للمستدعي انتظاره لضمان الاستمرارية.
 */
export function saveState(state: AppState, operation?: import('./syncLedger').OperationRef): void {
  setFileCache(state);
  // الكتابة للملف بشكل ذرّي ومتسلسل (fire-and-forget آمن: يُسلسل في طابور)
  void saveToFile(state, undefined, operation);
}

export async function saveStateDurable(
  state: AppState,
): Promise<{ ok: true; pendingCloudSync: boolean; verifiedAt: string } | { ok: false; errorCode: string }> {
  setFileCache(state);
  await saveToFile(state);
  return flushDurableLocalState(state);
}

export {
  flushDurableLocalState,
  forceOverwriteTenantState,
  clearTenantLocalCache,
  saveStateNow,
  awaitLatestCloudSync,
  getKnownRemoteVersion,
  getRemoteTenantVersion,
  inspectTenantSyncConflict,
  resolveTenantSyncConflict,
  pullLatestFromCloud,
};

// ============================================================
// التحميل غير المتزامن من طبقة التخزين عند بدء التطبيق.
// يتضمن ترحيلًا تلقائيًا للبيانات القديمة من IndexedDB إلى ملف القرص
// عند أول إقلاع تحت Tauri (1.3): قراءة من IndexedDB → كتابة للملف
// → تعليم الترحيل تمّ.
// ============================================================
const MIGRATION_FLAG = 'fatora_migrated_to_file';
const LEGACY_MIGRATION_FLAG = 'easy_store_migrated_to_file';

export async function loadStateAsync(expectedTeamId?: string | null, actor?: User): Promise<AppState> {
  if (expectedTeamId !== undefined) {
    setActiveTeamId(expectedTeamId);
  }
  const resolvedTeamId = expectedTeamId !== undefined ? expectedTeamId : getActiveTeamId();
  const scopedKey = `state:${resolvedTeamId || 'local'}`;

  // 1. اقرأ من الملف (طبقة fileStore / Supabase) أولًا — لا نبتلع أخطاء السحابة
  const fromFile = await loadFromFile(resolvedTeamId, actor);
  if (resolvedTeamId !== getActiveTeamId()) throw new Error('Company session changed');
  if (fromFile) {
    const migrated = migrate(fromFile);
    setFileCache(migrated);
    return migrated;
  }

  // 2. ترحيل من IndexedDB القديم عند أول إقلاع تحت Tauri (للمثبّت الفردي فقط)
  if (isTauri() && !resolvedTeamId) {
    try {
      const migratedFlag = localStorage.getItem(MIGRATION_FLAG) || localStorage.getItem(LEGACY_MIGRATION_FLAG);
      const stored = (await idbGet<AppState>(scopedKey)) ?? (await idbGet<AppState>('state'));
      if (stored && !migratedFlag) {
        const migrated = migrate(stored);
        setFileCache(migrated);
        await saveToFile(migrated, resolvedTeamId);
        localStorage.setItem(MIGRATION_FLAG, new Date().toISOString());
        console.info('Fatora ERP: تم ترحيل البيانات من IndexedDB إلى ملف القرص بنجاح.');
        return migrated;
      }
    } catch {
      /* تجاهل — نكمل بالحالة الافتراضية */
    }
  } else if (!resolvedTeamId) {
    try {
      const stored = (await idbGet<AppState>(scopedKey)) ?? (await idbGet<AppState>('state'));
      if (stored) {
        const migrated = migrate(stored);
        setFileCache(migrated);
        void idbSet(scopedKey, migrated).catch(() => {});
        return migrated;
      }
    } catch {
      /* تجاهل */
    }
  }

  // 3. بداية نظيفة لحساب جديد فارغ
  const fresh = getDefaultState();
  setFileCache(fresh);
  void saveToFile(fresh, resolvedTeamId);
  return fresh;
}

// دمج أي حقول ناقصة مع الحالة الافتراضية (توافق مع الإصدارات الأقدم)
export function migrate(state: Partial<AppState>): AppState {
  const base = getDefaultState();
  const migrated: AppState = {
    ...base,
    ...state,
    company: { ...base.company, ...(state.company || {}) },
    invoiceDesign: (() => {
      const mergedDesign: InvoiceDesign = {
        ...base.invoiceDesign,
        ...(state.invoiceDesign || {}),
        schemaVersion: state.invoiceDesign?.schemaVersion ?? INVOICE_DESIGN_SCHEMA_VERSION,
        renderer:
          state.invoiceDesign?.renderer
          ?? (isCustomizedInvoiceSpreadsheet(state.invoiceDesign?.spreadsheet) ? 'spreadsheet' : 'universal'),
        customField1: { ...base.invoiceDesign.customField1, ...(state.invoiceDesign?.customField1 || {}) },
        customField2: { ...base.invoiceDesign.customField2, ...(state.invoiceDesign?.customField2 || {}) },
        labels: { ...base.invoiceDesign.labels, ...(state.invoiceDesign?.labels || {}) },
      };
      mergedDesign.universal = resolveUniversalConfig(mergedDesign);
      return mergedDesign;
    })(),
  };
  // Normalize items so newly-added fields exist on old data
  migrated.items = (state.items || []).map(it => ({
    ...it,
    barcodes: it.barcodes || [],
    subUnits: it.subUnits || [],
    taxable: it.taxable ?? true,
  }));
  migrated.employeeAdvances = state.employeeAdvances || [];
  migrated.creditDebitNotes = state.creditDebitNotes || [];
  migrated.journalEntries = state.journalEntries || [];
  migrated.maintenanceReceipts = state.maintenanceReceipts || [];
  migrated.customerTransactions = state.customerTransactions || [];
  migrated.warehouses = state.warehouses || getDefaultWarehouses();
  migrated.warehouseMemberships = state.warehouseMemberships || [];
  migrated.stockTransfers = state.stockTransfers || [];
  migrated.stockCounts = state.stockCounts || [];
  migrated.branches = state.branches || [];
  migrated.bundleAssemblies = state.bundleAssemblies || [];
  migrated.sectorProfile = state.sectorProfile || base.sectorProfile;
  return migrated;
}

export function resetState(): AppState {
  const fresh = getDefaultState();
  saveState(fresh);
  return fresh;
}

export function resetToZero(): AppState {
  const fresh = getEmptyState();
  saveState(fresh);
  return fresh;
}

export async function clearDatabase(): Promise<void> {
  await clearFileStore();
}

// ============================================================
// تصدير / استيراد البيانات
// ============================================================
export function exportState(): string {
  return JSON.stringify(loadState(), null, 2);
}

const MAX_IMPORT_JSON_BYTES = 25 * 1024 * 1024;

const entityRecordSchema = z.object({
  id: z.string().min(1),
}).passthrough();

const itemImportSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  stockQuantity: z.number().finite(),
  purchasePrice: z.number().finite().nonnegative(),
  salePrice: z.number().finite().nonnegative(),
}).passthrough();

const treasuryAccountImportSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: z.enum(['safe', 'bank', 'wallet']),
  balance: z.number().finite(),
}).passthrough();

const importSchema = z.object({
  company: z.object({
    name: z.string().min(1),
  }).passthrough().optional(),
  invoiceDesign: z.record(z.string(), z.unknown()).optional(),
  categories: z.array(entityRecordSchema).optional(),
  items: z.array(itemImportSchema).optional(),
  suppliers: z.array(entityRecordSchema).optional(),
  customers: z.array(entityRecordSchema).optional(),
  sales: z.array(entityRecordSchema).optional(),
  salesInvoices: z.array(entityRecordSchema).optional(),
  purchases: z.array(entityRecordSchema).optional(),
  purchaseInvoices: z.array(entityRecordSchema).optional(),
  returns: z.array(entityRecordSchema).optional(),
  exchanges: z.array(entityRecordSchema).optional(),
  customerAdjustments: z.array(entityRecordSchema).optional(),
  creditDebitNotes: z.array(entityRecordSchema).optional(),
  auditLogs: z.array(entityRecordSchema).optional(),
  treasuryAccounts: z.array(treasuryAccountImportSchema).optional(),
  transactions: z.array(entityRecordSchema).optional(),
  employees: z.array(entityRecordSchema).optional(),
  attendanceRecords: z.array(entityRecordSchema).optional(),
  payrollRecords: z.array(entityRecordSchema).optional(),
  employeeAdvances: z.array(entityRecordSchema).optional(),
  installments: z.array(entityRecordSchema).optional(),
  fixedAssets: z.array(entityRecordSchema).optional(),
  users: z.array(entityRecordSchema).optional(),
  notifications: z.array(entityRecordSchema).optional(),
  journalEntries: z.array(entityRecordSchema).optional(),
  customerTransactions: z.array(entityRecordSchema).optional(),
  sectorProfile: z.record(z.string(), z.unknown()).optional(),
  maintenanceReceipts: z.array(entityRecordSchema).optional(),
  warehouses: z.array(entityRecordSchema).optional(),
  warehouseMemberships: z.array(z.record(z.string(), z.unknown())).optional(),
  stockTransfers: z.array(entityRecordSchema).optional(),
  bundleAssemblies: z.array(entityRecordSchema).optional(),
  branches: z.array(entityRecordSchema).optional(),
  branchMemberships: z.array(z.record(z.string(), z.unknown())).optional(),
  loyaltyTiers: z.array(entityRecordSchema).optional(),
  coupons: z.array(entityRecordSchema).optional(),
  customerSegments: z.array(entityRecordSchema).optional(),
  segmentPriceRules: z.array(entityRecordSchema).optional(),
  paymentAllocations: z.array(entityRecordSchema).optional(),
  stockCounts: z.array(entityRecordSchema).optional(),
}).passthrough().superRefine((data, ctx) => {
  const hasKnownSection = Boolean(
    data.company
    || data.items
    || data.customers
    || data.suppliers
    || data.salesInvoices
    || data.sales
    || data.purchaseInvoices
    || data.purchases
    || data.treasuryAccounts,
  );
  if (!hasKnownSection) {
    ctx.addIssue({ code: 'custom', message: 'Backup JSON contains no recognizable ERP sections' });
  }
});

export function parseAndMigrateBackupState(json: string): AppState | null {
  try {
    if (!json || json.length > MAX_IMPORT_JSON_BYTES) return null;
    const parsed = JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

    const validationResult = importSchema.safeParse(parsed);
    if (!validationResult.success) {
      console.error('Import validation failed:', validationResult.error);
      return null;
    }
    const safeData = validationResult.data as Record<string, unknown>;

    const state: Record<string, unknown> = {};
    const arrayKeys = [
      'items', 'customers', 'suppliers', 'categories', 'returns', 'exchanges', 'customerAdjustments', 'creditDebitNotes',
      'auditLogs', 'treasuryAccounts', 'transactions', 'employees', 'attendanceRecords', 'payrollRecords', 'employeeAdvances',
      'installments', 'maintenanceReceipts', 'fixedAssets',
      'users', 'notifications', 'journalEntries', 'customerTransactions', 'warehouses', 'warehouseMemberships', 'stockTransfers', 'bundleAssemblies',
      'branches', 'branchMemberships', 'loyaltyTiers', 'coupons', 'customerSegments', 'segmentPriceRules', 'paymentAllocations', 'stockCounts',
    ];

    for (const key of arrayKeys) {
      state[key] = Array.isArray(safeData[key]) ? safeData[key] : [];
    }

    state.salesInvoices = Array.isArray(safeData.salesInvoices) ? safeData.salesInvoices : (Array.isArray(safeData.sales) ? safeData.sales : []);
    state.purchaseInvoices = Array.isArray(safeData.purchaseInvoices) ? safeData.purchaseInvoices : (Array.isArray(safeData.purchases) ? safeData.purchases : []);

    state.company = typeof safeData.company === 'object' && safeData.company !== null ? safeData.company : {};
    state.invoiceDesign = typeof safeData.invoiceDesign === 'object' && safeData.invoiceDesign !== null ? safeData.invoiceDesign : {};
    state.sectorProfile = typeof safeData.sectorProfile === 'object' && safeData.sectorProfile !== null ? safeData.sectorProfile : getDefaultState().sectorProfile;
    if (typeof safeData.activeBranchId === 'string') state.activeBranchId = safeData.activeBranchId;
    if (typeof safeData.marginPolicy === 'object' && safeData.marginPolicy !== null) state.marginPolicy = safeData.marginPolicy;
    if (typeof safeData.lockedTreasuryAccounts === 'object' && safeData.lockedTreasuryAccounts !== null) state.lockedTreasuryAccounts = safeData.lockedTreasuryAccounts;

    return migrate(state as unknown as AppState);
  } catch {
    return null;
  }
}

export function importState(json: string): boolean {
  const migrated = parseAndMigrateBackupState(json);
  if (!migrated) return false;
  saveState(migrated);
  return true;
}

// ============================================================
// أدوات مساعدة
// ============================================================
export function generateId(prefix: string): string {
  try {
    return `${prefix}-${crypto.randomUUID()}`;
  } catch {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
  }
}

export function generateInvoiceNumber(prefix: string, existingNumbers: string[] | number): string {
  let count = 0;
  if (Array.isArray(existingNumbers)) {
    if (existingNumbers.length === 0) {
      count = 0;
    } else {
      const numbers = existingNumbers.map(n => {
        const match = n.match(/\d+$/);
        return match ? parseInt(match[0], 10) : 0;
      });
      count = Math.max(...numbers);
    }
  } else {
    count = existingNumbers;
  }
  return `${prefix}-${String(count + 1).padStart(5, '0')}`;
}
