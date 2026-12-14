import { businessDay } from '@/services/reporting';
import { saveState } from '@/db';
import type { AppState, SaleInvoice, User } from '@/types';
import { PERMISSION_MODULES, type PermissionAction, type PermissionModule } from '@/types/permissions';
import { appReducer, type Action, type AppContextState } from './appReducer';

type CanFn = (module: PermissionModule, action: PermissionAction) => boolean;

function hasPermission(can: CanFn, module: PermissionModule, action: PermissionAction): boolean {
  return can(module, 'view') && can(module, action);
}

function hasAnyWritePermission(can: CanFn): boolean {
  return PERMISSION_MODULES.some(
    mod => can(mod, 'view') && (can(mod, 'create') || can(mod, 'edit') || can(mod, 'delete')),
  );
}

export function mayDispatchDocument(
  action: Action,
  can: CanFn,
  actor?: User | null,
  stateData?: Pick<AppState, 'branches' | 'branchMemberships' | 'transactions' | 'activeBranchId'>,
): boolean {
  if (actor && !actor.isActive) {
    return action.type === 'SET_MODULE' && action.payload === 'support';
  }

  const has = (module: PermissionModule, perm: PermissionAction) => hasPermission(can, module, perm);
  const isOwner = actor?.role === 'owner';

  switch (action.type) {
    case 'SET_STATE':
      return false;

    case 'COMMIT_STATE':
    case 'RESET_DEMO':
      return isOwner;

    case 'SET_MODULE':
      return action.payload === 'support' || can(action.payload, 'view');

    case 'SET_ACTIVE_BRANCH': {
      const targetBranchId =
        typeof action.payload === 'string' || action.payload === null
          ? action.payload
          : action.payload.branchId;
      if (!actor || actor.role === 'owner') return true;
      const allMemberships = stateData?.branchMemberships || [];
      if (allMemberships.length === 0) return true;
      if (!targetBranchId) return false;
      const isMember = allMemberships.some(
        m => m.userId === actor.id && m.branchId === targetBranchId && m.isActive,
      );
      if (!isMember) return false;
      const branches = stateData?.branches || [];
      if (branches.length > 0 && !branches.some(b => b.id === targetBranchId && b.isActive)) return false;
      return true;
    }

    case 'ADD_ITEM':
    case 'ADD_CATEGORY':
      return has('inventory', 'create');
    case 'UPDATE_ITEM':
    case 'UPDATE_CATEGORY':
    case 'STOCK_RECEIPT':
    case 'STOCK_ISSUE':
    case 'STOCK_DAMAGE':
    case 'STOCK_ADJUST':
    case 'UPDATE_STOCK_TRANSFER':
    case 'UPDATE_STOCK_COUNT':
      return has('inventory', 'edit');
    case 'DELETE_ITEM':
    case 'DELETE_CATEGORY':
      return has('inventory', 'delete');
    case 'CREATE_STOCK_TRANSFER':
    case 'CREATE_STOCK_COUNT':
      return has('inventory', 'create') || has('inventory', 'edit');
    case 'UPDATE_CUSTOM_UNITS':
      return has('inventory', 'edit') || has('settings', 'edit');

    case 'ADD_WAREHOUSE':
      return has('inventory', 'create') || has('settings', 'create');
    case 'UPDATE_WAREHOUSE':
      return has('inventory', 'edit') || has('settings', 'edit');
    case 'DELETE_WAREHOUSE':
      return has('inventory', 'delete') || has('settings', 'delete');
    case 'SET_WAREHOUSE_MEMBERSHIPS':
      return isOwner || has('users', 'edit') || has('settings', 'edit');

    case 'ADD_SUPPLIER':
    case 'ADD_PURCHASE':
      return has('purchases', 'create');
    case 'UPDATE_SUPPLIER':
    case 'UPDATE_PURCHASE':
      return has('purchases', 'edit');
    case 'DELETE_SUPPLIER':
    case 'DELETE_PURCHASE':
      return has('purchases', 'delete');

    case 'ADD_CUSTOMER':
      return has('customers', 'create');
    case 'UPDATE_CUSTOMER':
    case 'ADJUST_CUSTOMER_CRM':
    case 'ADD_CUSTOMER_ADJUSTMENT':
    case 'ADD_CUSTOMER_TRANSACTION':
      return has('customers', 'edit');
    case 'DELETE_CUSTOMER':
      return has('customers', 'delete');
    case 'ADD_CREDIT_DEBIT_NOTE':
      return action.payload.partyType === 'supplier'
        ? has('purchases', 'edit')
        : has('customers', 'edit');

    case 'ADD_SALE':
      if (action.payload.businessDate && !isOwner && !has('sales', 'edit') &&
        action.payload.businessDate !== businessDay(stateData || {}, undefined, action.payload.branchId)) return false;
      return has('sales', 'create');
    case 'UPDATE_SALE':
      return has('sales', 'edit');
    case 'DELETE_SALE':
      return has('sales', 'delete');

    case 'ADD_RETURN':
      return has('returns', 'create');
    case 'ADD_EXCHANGE':
      return has('exchange', 'create');

    case 'ADD_TRANSACTION':
      return action.payload.type === 'expense'
        ? has('expenses', 'create') || has('treasury', 'create')
        : has('treasury', 'create');
    case 'UPDATE_TRANSACTION':
      return action.payload.type === 'expense'
        ? has('expenses', 'edit') || has('treasury', 'edit')
        : has('treasury', 'edit');
    case 'ADD_MULTIPLE_TRANSACTIONS': {
      const allExpenses = action.payload.length > 0 && action.payload.every(tx => tx.type === 'expense');
      return allExpenses
        ? has('expenses', 'create') || has('treasury', 'create')
        : has('treasury', 'create');
    }
    case 'DELETE_TRANSACTION': {
      const existing = stateData?.transactions?.find(tx => tx.id === action.payload);
      if (existing) {
        return existing.type === 'expense'
          ? has('expenses', 'delete') || has('treasury', 'delete')
          : has('treasury', 'delete');
      }
      return has('treasury', 'delete') || has('expenses', 'delete');
    }

    case 'ADD_TREASURY_ACCOUNT':
    case 'TREASURY_CREATE_ACCOUNT':
    case 'TREASURY_PARTY_VOUCHER':
    case 'TREASURY_EQUITY_VOUCHER':
    case 'TREASURY_TRANSFER':
    case 'TREASURY_CLOSE_SHIFT':
    case 'CASH_AUDIT':
      return has('treasury', 'create');
    case 'UPDATE_TREASURY_ACCOUNT':
      return has('treasury', 'edit');
    case 'TREASURY_REOPEN_SHIFT':
      return isOwner && has('treasury', 'edit');

    case 'ADD_EMPLOYEE':
    case 'ADD_ATTENDANCE':
    case 'ADD_PAYROLL':
    case 'ADD_EMPLOYEE_ADVANCE':
      return has('hr', 'create');
    case 'UPDATE_EMPLOYEE':
    case 'UPDATE_ATTENDANCE':
    case 'UPDATE_PAYROLL':
    case 'UPDATE_EMPLOYEE_ADVANCE':
      return has('hr', 'edit');
    case 'DELETE_EMPLOYEE':
    case 'DELETE_ATTENDANCE':
    case 'DELETE_EMPLOYEE_ADVANCE':
      return has('hr', 'delete');

    case 'ADD_INSTALLMENT':
      return has('sales', 'create') || has('customers', 'create') || has('treasury', 'create');
    case 'UPDATE_INSTALLMENT':
      return has('sales', 'edit') || has('customers', 'edit') || has('treasury', 'edit');

    case 'ADD_FIXED_ASSET':
      return has('settings', 'create') || has('treasury', 'create');
    case 'UPDATE_FIXED_ASSET':
      return has('settings', 'edit') || has('treasury', 'edit');
    case 'DELETE_FIXED_ASSET':
      return has('settings', 'delete') || has('treasury', 'delete');

    case 'UPDATE_COMPANY':
    case 'UPDATE_INVOICE_DESIGN':
    case 'SET_SECTOR_PROFILE':
    case 'SET_TEAM_LICENSE_KEY':
      return has('settings', 'edit');

    case 'ADD_BRANCH':
      return has('settings', 'create');
    case 'UPDATE_BRANCH':
      return has('settings', 'edit');
    case 'DELETE_BRANCH':
      return has('settings', 'delete');

    case 'ADD_USER':
      return has('users', 'create');
    case 'UPDATE_USER':
      return has('users', 'edit');
    case 'DELETE_USER':
      return has('users', 'delete');

    case 'ADD_JOURNAL_ENTRY':
      return has('treasury', 'create') || has('reports', 'create');

    case 'ADD_MAINTENANCE_RECEIPT':
      return has('sales', 'create') || has('customers', 'create');
    case 'UPDATE_MAINTENANCE_STATUS':
      return has('sales', 'edit') || has('customers', 'edit');

    case 'ADD_AUDIT_LOG':
    case 'ADD_NOTIFICATION':
      return hasAnyWritePermission(can);

    case 'MARK_NOTIFICATION_READ':
      return true;

    default: {
      const _exhaustive: never = action;
      void _exhaustive;
      return false;
    }
  }
}

// Stage checkout exactly once. Retrying this snapshot must never re-run the
// reducer, allocate another document number or re-create payment movements.
export function stageCheckout(current: AppContextState, invoice: SaleInvoice, actor: User, onJournalFailure?: () => void, postApproved = false) {
  if (!postApproved && actor.id !== invoice.createdById) return null;
  const next = appReducer(current, postApproved
    ? { type: 'UPDATE_SALE', payload: invoice }
    : { type: 'ADD_SALE', payload: invoice }, actor, onJournalFailure);
  if (next === current) return null;
  const accepted = next.data.salesInvoices.find(row => row.id === invoice.id);
  if (!accepted || accepted.total !== invoice.total || accepted.paid !== invoice.paid) return null;
  return { next, accepted };
}

function extractDocumentId(action: Action): string | undefined {
  if (!('payload' in action) || !action.payload || typeof action.payload !== 'object') return undefined;
  const p = action.payload as Record<string, unknown>;
  if (typeof p.id === 'string') return p.id;
  if (typeof p.transferId === 'string') return p.transferId;
  if (typeof p.countId === 'string') return p.countId;
  if (typeof p.referenceNumber === 'string') return p.referenceNumber;
  if (typeof p.accountId === 'string') return p.accountId;
  if (typeof p.itemId === 'string') return p.itemId;
  return undefined;
}

// Only user commands persist. Reducer replays and draft promotion must never
// write intermediate states or enqueue an upload before the final result.
export function commitAction(current: AppContextState, action: Action, actor?: User, onJournalFailure?: () => void): AppContextState {
  const next = appReducer(current, action, actor, onJournalFailure);
  if (next.data !== current.data && action.type !== 'SET_STATE') {
    const documentId = extractDocumentId(action);
    saveState(next.data, { kind: action.type, documentId });
  }
  return next;
}
