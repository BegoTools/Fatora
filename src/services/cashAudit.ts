import { businessDay } from './reporting';
// ============================================================
// Fatora ERP - خدمة جرد ومطابقة الخزينة (Cash Audit & Reconciliation)
// ------------------------------------------------------------
// - مقارنة الرصيد النظري الدفتري بالرصيد الفعلي في الصندوق.
// - اكتشاف حالات العجز والزيادة.
// - إنشاء قيد تسوية تلقائي عبر محرك القيود المركزي postJournalEntry.
// ============================================================

import type { AppState, CashAuditRecord, TreasuryAccount } from '@/types';
import { generateId } from '@/db';
import { postJournalEntry } from './journal';
import { round2 } from './tax';
import { isTreasuryAccountLocked } from './treasuryControls';

export interface AuditCashParams {
  treasuryAccount: TreasuryAccount;
  actualCashBalance: number;
  notes?: string;
  createdBy?: string;
}

export function performCashAudit(
  state: AppState,
  params: AuditCashParams
): { updatedState: AppState; auditRecord: CashAuditRecord } {
  if (isTreasuryAccountLocked(state, params.treasuryAccount.id)) {
    throw new Error('The treasury account is closed. Reopen the shift with authorization before auditing it.');
  }
  const bookBalance = round2(params.treasuryAccount.balance);
  const actualCashBalance = round2(params.actualCashBalance);
  const difference = round2(actualCashBalance - bookBalance);

  let status: CashAuditRecord['status'] = 'matched';
  if (difference < -0.01) {
    status = 'deficit';
  } else if (difference > 0.01) {
    status = 'surplus';
  }

  let currentState = state;
  let journalId: string | undefined;
  const auditNumber = `AUD-${Date.now().toString().slice(-6)}`;
  const timestamp = new Date().toISOString();

  // في حال وجود عجز أو زيادة، يتم تشغيل قيد تسوية تلقائي وحركة خزينة مقابلة
  if (status !== 'matched') {
    const isDeficit = difference < 0;
    const absDiff = Math.abs(difference);

    const journalRes = postJournalEntry(currentState, {
      sourceType: 'cash_audit',
      sourceId: auditNumber, branchId: params.treasuryAccount.branchId, date: businessDay(state, timestamp, params.treasuryAccount.branchId),
      description: isDeficit
        ? `قيد تسوية عجز خزينة: ${params.treasuryAccount.nameAr || params.treasuryAccount.name}`
        : `قيد تسوية زيادة خزينة: ${params.treasuryAccount.nameAr || params.treasuryAccount.name}`,
      lines: [
        {
          accountId: isDeficit ? 'acc-expense-deficit' : params.treasuryAccount.id,
          accountName: isDeficit ? 'Cash Shortage Expense' : params.treasuryAccount.name,
          accountNameAr: isDeficit ? 'مصروف عجز الخزينة' : params.treasuryAccount.nameAr,
          debit: absDiff,
          credit: 0,
          memo: isDeficit ? 'تسوية عجز صندوق' : 'إيداع فائض صندوق',
        },
        {
          accountId: isDeficit ? params.treasuryAccount.id : 'acc-income-surplus',
          accountName: isDeficit ? params.treasuryAccount.name : 'Cash Surplus Income',
          accountNameAr: isDeficit ? params.treasuryAccount.nameAr : 'إيراد زيادة الخزينة',
          debit: 0,
          credit: absDiff,
          memo: isDeficit ? 'خصم من الخزينة' : 'تسوية زيادة صندوق',
        },
      ],
      createdBy: params.createdBy,
    });

    currentState = journalRes.updatedState;
    journalId = journalRes.entry.id;

    // تحديث رصيد الخزينة وإضافة حركة خزينة موثقة
    const updatedTreasuries = currentState.treasuryAccounts.map(a =>
      a.id === params.treasuryAccount.id ? { ...a, balance: actualCashBalance } : a
    );
    currentState = {
      ...currentState,
      treasuryAccounts: updatedTreasuries,
      transactions: [
        ...currentState.transactions,
        {
          id: generateId('tr'),
          accountId: params.treasuryAccount.id,
          accountName: params.treasuryAccount.name,
          type: isDeficit ? 'expense' : 'income',
          amount: absDiff,
          description: isDeficit
            ? `Cash shortage adjustment (${auditNumber})`
            : `Cash surplus adjustment (${auditNumber})`,
          referenceNumber: auditNumber,
          category: isDeficit ? 'Cash Shortage' : 'Cash Surplus',
          date: businessDay(state, timestamp, params.treasuryAccount.branchId),
          createdAt: timestamp,
          createdBy: params.createdBy || 'Cashier',
          ...(params.treasuryAccount.branchId ? { branchId: params.treasuryAccount.branchId } : {}),
        },
      ],
    };
  }

  const auditRecord: CashAuditRecord = {
    id: generateId('ca'),
    auditNumber,
    treasuryAccountId: params.treasuryAccount.id,
    treasuryAccountName: params.treasuryAccount.nameAr || params.treasuryAccount.name,
    bookBalance,
    actualCashBalance,
    difference,
    status,
    adjustmentJournalId: journalId,
    notes: params.notes,
    createdAt: timestamp,
    createdBy: params.createdBy || 'Cashier',
  };

  return {
    updatedState: {
      ...currentState,
      auditLogs: [{
        id: generateId('audit'), action: 'treasury.cash_audit', entityType: 'TreasuryAudit', entityId: auditRecord.id,
        description: `[${auditRecord.auditNumber}] Cash audit for ${auditRecord.treasuryAccountName}: book ${bookBalance}, actual ${actualCashBalance}, difference ${difference}`,
        after: JSON.stringify(auditRecord), createdAt: auditRecord.createdAt, createdBy: auditRecord.createdBy,
      }, ...(currentState.auditLogs || [])].slice(0, 1000),
    },
    auditRecord,
  };
}
