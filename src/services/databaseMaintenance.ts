// ============================================================
// Fatora ERP - أدوات صيانة وتنظيف قاعدة البيانات (Section 7.4)
// ------------------------------------------------------------
// 1. مسح وإعادة ضبط الكل (Clear All / Reset to Zero) محليًا وسحابيًا.
// 2. مسح الحركات المالية فقط والإبقاء على بطاقات الأصناف والعملاء والموردين (Clear Transactions Only)
//    لبداية سنة مالية جديدة نظيفة مع خيار ترحيل الأرصدة الافتتاحية.
// ============================================================

import type { AppState, CustomerTransaction, JournalEntry, Transaction } from '@/types';
import { forceOverwriteTenantState, getDefaultState, saveState } from '@/db';
import { getActiveTeamId } from '@/db/fileStore';
import { isSuspendedKeyForTeam } from '@/components/pos/posSession';
import { round2 } from '@/lib/money';
import { toLocalDateKey } from '@/services/reporting';

export interface MaintenanceActorContext {
  isOwner: boolean;
  readOnly?: boolean;
  actorName?: string;
}

function assertMaintenanceAuthorized(actor?: MaintenanceActorContext): void {
  if (actor?.readOnly) {
    throw new Error('التطبيق في وضع القراءة فقط — لا يمكن تنفيذ عمليات الصيانة.');
  }
  if (!actor?.isOwner) {
    throw new Error('صلاحية مالك المتجر مطلوبة لتنفيذ عمليات الصيانة المدمرة.');
  }
}

export function buildCleanCompanyState(
  currentState?: AppState,
  options?: { preserveCompanyProfile?: boolean },
): AppState {
  const fresh = getDefaultState();
  if (currentState?.teamLicenseKey) {
    fresh.teamLicenseKey = currentState.teamLicenseKey;
  }
  if (options?.preserveCompanyProfile && currentState) {
    if (currentState.company) {
      fresh.company = { ...currentState.company };
    }
    if (currentState.invoiceDesign) {
      fresh.invoiceDesign = { ...currentState.invoiceDesign };
    }
    if (currentState.sectorProfile) {
      fresh.sectorProfile = { ...currentState.sectorProfile };
    }
  }
  return fresh;
}

function clearLocalOperationalDrafts(teamId: string | null): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (!k) continue;
      if (isSuspendedKeyForTeam(k, teamId)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    /* ignore storage cleanup errors */
  }
}

/**
 * إعادة تصفير قاعدة البيانات بالكامل (متزامن — للتوافق الخلفي والاختبارات)
 */
export function resetEntireDatabase(actor?: MaintenanceActorContext, currentState?: AppState): AppState {
  assertMaintenanceAuthorized(actor);
  const fresh = buildCleanCompanyState(currentState, { preserveCompanyProfile: false });
  saveState(fresh);
  return fresh;
}

/**
 * إعادة تصفير بيانات الشركة بالكامل محليًا وعلى قاعدة البيانات السحابية Supabase بشكل مؤكد
 * مع الحفاظ التام على الترخيص وحسابات المستخدمين (وخيار الإبقاء على بيانات الشركة وتصميم الفاتورة).
 */
export async function resetCompanyDatabaseAsync(
  currentState: AppState,
  actor?: MaintenanceActorContext,
  options?: { preserveCompanyProfile?: boolean },
): Promise<{ state: AppState; cloudSynced: boolean; cloudError?: string }> {
  assertMaintenanceAuthorized(actor);
  const fresh = buildCleanCompanyState(currentState, options);
  const teamId = getActiveTeamId();
  const syncRes = await forceOverwriteTenantState(fresh, teamId);
  if (!syncRes.ok) throw new Error(syncRes.error || 'Unable to persist reset');
  clearLocalOperationalDrafts(teamId);
  return {
    state: fresh,
    cloudSynced: syncRes.cloudSynced,
    cloudError: syncRes.error,
  };
}

/**
 * مسح جميع الحركات والفواتير والعمليات المالية مع الحفاظ على البطاقات
 * (الأصناف، الفئات، العملاء، الموردين، والموظفين) لبدء دورة مالية جديدة.
 */
export function clearTransactionsOnly(
  state: AppState,
  actor?: MaintenanceActorContext,
  options?: { preserveBalances?: boolean },
): AppState {
  assertMaintenanceAuthorized(actor);
  const preserveBalances = options?.preserveBalances === true;
  const now = new Date().toISOString();
  const today = toLocalDateKey();
  const actorName = actor?.actorName || 'النظام';

  const resetCustomers = state.customers.map(c => ({
    ...c,
    balance: preserveBalances ? round2(Number(c.balance) || 0) : 0,
  }));
  const resetSuppliers = state.suppliers.map(s => ({
    ...s,
    balance: preserveBalances ? round2(Number(s.balance) || 0) : 0,
  }));
  const resetTreasury = state.treasuryAccounts.map(t => ({
    ...t,
    balance: preserveBalances ? round2(Math.max(0, Number(t.balance) || 0)) : 0,
  }));

  const carryForwardCustomerTxns: CustomerTransaction[] = [];
  const carryForwardTreasuryTxns: Transaction[] = [];
  const carryForwardJournals: JournalEntry[] = [];

  if (preserveBalances) {
    let seq = 1;
    for (const c of resetCustomers) {
      if (c.balance === 0) continue;
      carryForwardCustomerTxns.push({
        id: `open-cust-${c.id}-${Date.now()}-${seq++}`,
        customerId: c.id,
        type: 'adjustment',
        direction: c.balance > 0 ? 'debit' : 'credit',
        amount: Math.abs(c.balance),
        reason: 'رصيد افتتاحي مرحل لبداية السنة المالية',
        createdAt: now,
        createdBy: actorName,
      });
    }
    for (const t of resetTreasury) {
      if (t.balance <= 0) continue;
      carryForwardTreasuryTxns.push({
        id: `open-tr-${t.id}-${Date.now()}-${seq++}`,
        accountId: t.id,
        accountName: t.name,
        type: 'opening_balance',
        amount: t.balance,
        description: `رصيد افتتاحي مرحل — ${t.name}`,
        referenceNumber: `OPEN-${t.id}`,
        category: 'Opening Balance',
        date: today,
        createdAt: now,
        createdBy: actorName,
        ...(t.branchId ? { branchId: t.branchId } : {}),
      });
    }
    const arTotal = round2(resetCustomers.reduce((s, c) => s + c.balance, 0));
    const apTotal = round2(resetSuppliers.reduce((s, sup) => s + sup.balance, 0));
    const treasuryTotal = round2(resetTreasury.reduce((s, t) => s + t.balance, 0));
    const inventoryTotal = round2(state.items.reduce((s, i) => s + Math.max(0, Number(i.stockQuantity) || 0) * (Number(i.averageCost) || Number(i.purchasePrice) || 0), 0));
    const debitSum = round2(treasuryTotal + Math.max(0, arTotal) + Math.max(0, -apTotal) + inventoryTotal);
    const creditSum = round2(Math.max(0, apTotal) + Math.max(0, -arTotal));
    const equityBalance = round2(debitSum - creditSum);
    const openingLines = [
      ...resetTreasury.filter(t => t.balance > 0).map(t => ({
        accountId: t.id,
        accountName: t.name,
        debit: t.balance,
        credit: 0,
        memo: 'رصيد افتتاحي مرحل',
      })),
      ...(arTotal > 0 ? [{ accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: arTotal, credit: 0, memo: 'أرصدة العملاء الافتتاحية' }] : []),
      ...(arTotal < 0 ? [{ accountId: 'acc-receivable', accountName: 'Accounts Receivable', accountNameAr: 'الذمم المدينة (العملاء)', debit: 0, credit: Math.abs(arTotal), memo: 'أرصدة العملاء الافتتاحية (دائن)' }] : []),
      ...(inventoryTotal > 0 ? [{ accountId: 'acc-inventory', accountName: 'Inventory Asset', accountNameAr: 'المخزون السلعي', debit: inventoryTotal, credit: 0, memo: 'مخزون أول المدة' }] : []),
      ...(apTotal > 0 ? [{ accountId: 'acc-payable', accountName: 'Accounts Payable', accountNameAr: 'الذمم الدائنة (الموردون)', debit: 0, credit: apTotal, memo: 'أرصدة الموردين الافتتاحية' }] : []),
      ...(apTotal < 0 ? [{ accountId: 'acc-payable', accountName: 'Accounts Payable', accountNameAr: 'الذمم الدائنة (الموردون)', debit: Math.abs(apTotal), credit: 0, memo: 'أرصدة الموردين الافتتاحية (مدين)' }] : []),
      ...(equityBalance > 0 ? [{ accountId: 'acc-capital-equity', accountName: 'Owner Equity', accountNameAr: 'رأس المال والأرصدة الافتتاحية', debit: 0, credit: equityBalance, memo: 'ترحيل الأرصدة الافتتاحية' }] : []),
      ...(equityBalance < 0 ? [{ accountId: 'acc-capital-equity', accountName: 'Owner Equity', accountNameAr: 'رأس المال والأرصدة الافتتاحية', debit: Math.abs(equityBalance), credit: 0, memo: 'ترحيل الأرصدة الافتتاحية' }] : []),
    ];
    if (openingLines.length >= 2) {
      carryForwardJournals.push({
        id: `jr-open-${Date.now()}`,
        entryNumber: 'JR-OPEN-0001',
        date: today,
        description: 'قيد الأرصدة الافتتاحية المرحلة للسنة المالية الجديدة',
        sourceType: 'opening',
        sourceId: `fiscal-rollover-${today}`,
        lines: openingLines,
        totalDebit: round2(openingLines.reduce((s, l) => s + l.debit, 0)),
        totalCredit: round2(openingLines.reduce((s, l) => s + l.credit, 0)),
        createdAt: now,
        createdBy: actorName,
      });
    }
  }

  const cleanedState: AppState = {
    ...state,
    customers: resetCustomers,
    suppliers: resetSuppliers,
    treasuryAccounts: resetTreasury,
    salesInvoices: [],
    purchaseInvoices: [],
    returns: [],
    exchanges: [],
    customerAdjustments: [],
    customerTransactions: carryForwardCustomerTxns,
    creditDebitNotes: [],
    transactions: carryForwardTreasuryTxns,
    attendanceRecords: [],
    payrollRecords: [],
    employeeAdvances: [],
    installments: [],
    journalEntries: carryForwardJournals,
    maintenanceReceipts: [],
    notifications: [],
    paymentAllocations: [],
    lockedTreasuryAccounts: {},
    auditLogs: [
      {
        id: `audit-${Date.now()}`,
        action: 'CLEAR_TRANSACTIONS',
        entityType: 'database',
        entityId: 'all',
        description: preserveBalances
          ? 'تم مسح الحركات المالية مع ترحيل الأرصدة الافتتاحية للسنة المالية الجديدة.'
          : 'تم مسح الحركات المالية لبداية سنة مالية جديدة مع الحفاظ على البيانات الأساسية.',
        createdAt: now,
        createdBy: actorName,
      },
    ],
  };

  // The caller commits this candidate once, after confirmation.
  return cleanedState;
}
