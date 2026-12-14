// Phase 00 isolated synthetic test environment & before/after financial comparator.
// Implements Section 6.1 (bullets 3 and 5) of Fatora_ERP_Plan_AR.md.

import { getDefaultState } from '@/db';
import { closeTreasuryShift } from '@/services/treasuryControls';
import { round2 } from '@/services/tax';
import type {
  AppState,
  Branch,
  BranchMembership,
  Customer,
  Item,
  Supplier,
  TreasuryAccount,
  User,
} from '@/types';
import {
  emptyPermissions,
  fullPermissions,
  makePermissions,
  type RolePermissions,
} from '@/types/permissions';

export interface TestClock {
  nowIso: () => string;
  nowDateKey: () => string;
  advanceMs: (ms: number) => string;
  setIso: (iso: string) => void;
}

export function createTestClock(initialIso = '2026-12-13T10:00:00.000Z'): TestClock {
  let currentMs = Date.parse(initialIso);
  if (!Number.isFinite(currentMs)) {
    throw new Error(`Invalid initialIso for createTestClock: ${initialIso}`);
  }
  return {
    nowIso: () => new Date(currentMs).toISOString(),
    nowDateKey: () => new Date(currentMs).toISOString().slice(0, 10),
    advanceMs: (ms: number) => {
      currentMs += ms;
      return new Date(currentMs).toISOString();
    },
    setIso: (iso: string) => {
      const parsed = Date.parse(iso);
      if (!Number.isFinite(parsed)) {
        throw new Error(`Invalid ISO timestamp for TestClock.setIso: ${iso}`);
      }
      currentMs = parsed;
    },
  };
}

export interface Phase00RoleSet {
  owner: User;
  manager: User;
  accountant: User;
  cashier: User;
  reader: User;
  empty: User;
}

function toUserPermissions(perms: RolePermissions): NonNullable<User['permissions']> {
  const out: NonNullable<User['permissions']> = {};
  for (const [mod, flags] of Object.entries(perms)) {
    out[mod] = {
      can_view: flags.view,
      can_create: flags.create,
      can_edit: flags.edit,
      can_delete: flags.delete,
    };
  }
  return out;
}

export function createPhase00Roles(): Phase00RoleSet {
  const ownerPerms = fullPermissions();
  const managerPerms = makePermissions({
    dashboard: { view: true, create: true, edit: true, delete: true },
    inventory: { view: true, create: true, edit: true, delete: true },
    sales: { view: true, create: true, edit: true, delete: true },
    customers: { view: true, create: true, edit: true, delete: true },
    returns: { view: true, create: true, edit: true, delete: true },
    exchange: { view: true, create: true, edit: true, delete: true },
    purchases: { view: true, create: true, edit: true, delete: true },
    expenses: { view: true, create: true, edit: true, delete: true },
    treasury: { view: true, create: true, edit: true, delete: true },
    reports: { view: true, create: true, edit: true, delete: false },
    hr: { view: true, create: true, edit: true, delete: false },
    settings: { view: true, create: false, edit: false, delete: false },
    users: { view: true, create: false, edit: false, delete: false },
  });
  const accountantPerms = makePermissions({
    dashboard: { view: true },
    reports: { view: true, create: true, edit: true },
    treasury: { view: true, create: true, edit: true },
    expenses: { view: true, create: true, edit: true },
    customers: { view: true, create: true, edit: true },
    sales: { view: true },
    purchases: { view: true },
  });
  const cashierPerms = makePermissions({
    sales: { view: true, create: true },
    returns: { view: true, create: true },
    exchange: { view: true, create: true },
    customers: { view: true, create: true },
    inventory: { view: true },
  });
  const readerPerms = makePermissions({
    dashboard: { view: true },
    sales: { view: true },
  });
  const emptyPerms = emptyPermissions();

  return {
    owner: {
      id: 'user-owner',
      name: 'Owner Test',
      email: 'owner@synthetic.local',
      role: 'owner',
      isActive: true,
      permissions: toUserPermissions(ownerPerms),
    },
    manager: {
      id: 'user-manager',
      name: 'Manager Test',
      email: 'manager@synthetic.local',
      role: 'manager',
      isActive: true,
      permissions: toUserPermissions(managerPerms),
    },
    accountant: {
      id: 'user-accountant',
      name: 'Accountant Test',
      email: 'accountant@synthetic.local',
      role: 'accountant',
      isActive: true,
      permissions: toUserPermissions(accountantPerms),
    },
    cashier: {
      id: 'user-cashier',
      name: 'Cashier Test',
      email: 'cashier@synthetic.local',
      role: 'cashier',
      isActive: true,
      permissions: toUserPermissions(cashierPerms),
    },
    reader: {
      id: 'user-reader',
      name: 'Reader Test',
      email: 'reader@synthetic.local',
      role: 'reader',
      isActive: true,
      permissions: toUserPermissions(readerPerms),
    },
    empty: {
      id: 'user-empty',
      name: 'Empty Role Test',
      email: 'empty@synthetic.local',
      role: 'employee',
      isActive: true,
      permissions: toUserPermissions(emptyPerms),
    },
  };
}

export interface Phase00CompanyOptions {
  companyId: 'company-a' | 'company-b';
  allowNegativeStock?: boolean;
  closeMainShift?: boolean;
  clock?: TestClock;
}

export function createPhase00CompanyState(options: Phase00CompanyOptions): AppState {
  const clock = options.clock ?? createTestClock();
  const timestamp = clock.nowIso();
  const base = getDefaultState();
  const roles = createPhase00Roles();
  const users: User[] = Object.values(roles);

  const isA = options.companyId === 'company-a';
  const prefix = isA ? 'a' : 'b';

  const branches: Branch[] = [
    { id: 'branch-main', name: 'Main Branch', nameAr: 'الفرع الرئيسي', isActive: true, createdAt: timestamp },
    { id: 'branch-2', name: 'Second Branch', nameAr: 'الفرع الثاني', isActive: true, createdAt: timestamp },
  ];

  const branchMemberships: BranchMembership[] = users.flatMap(user => [
    { branchId: 'branch-main', userId: user.id, role: user.role, isActive: true },
    ...(user.role === 'owner' || user.role === 'manager'
      ? [{ branchId: 'branch-2', userId: user.id, role: user.role, isActive: true }]
      : []),
  ]);

  const warehouses = [
    {
      id: 'wh-main',
      name: 'Main Warehouse',
      nameAr: 'المخزن الرئيسي',
      code: 'WH-01',
      isMain: true,
      isActive: true,
      createdAt: timestamp,
    },
    {
      id: 'wh-branch',
      name: 'Branch Warehouse',
      nameAr: 'مخزن الفرع',
      code: 'WH-02',
      isMain: false,
      isActive: true,
      createdAt: timestamp,
    },
  ];

  const treasuryAccounts: TreasuryAccount[] = [
    {
      id: 'acc-safe',
      name: 'Main Safe',
      nameAr: 'الخزينة الرئيسية',
      type: 'safe',
      balance: 1000,
      isActive: true,
      createdAt: timestamp,
      branchId: 'branch-main',
    },
    {
      id: 'acc-bank',
      name: 'Main Bank',
      nameAr: 'الحساب البنكي',
      type: 'bank',
      balance: 5000,
      isActive: true,
      createdAt: timestamp,
      branchId: 'branch-main',
    },
    {
      id: 'acc-wallet',
      name: 'Digital Wallet',
      nameAr: 'المحفظة الإلكترونية',
      type: 'wallet',
      balance: 500,
      isActive: true,
      createdAt: timestamp,
      branchId: 'branch-main',
    },
  ];

  const items: Item[] = [
    {
      id: `item-standard-${prefix}`,
      barcode: `100001${isA ? '1' : '2'}`,
      barcodes: [`100001${isA ? '1' : '2'}`],
      name: 'Standard Item',
      nameAr: 'صنف عادي تجريبي',
      categoryId: `cat-${prefix}`,
      unit: 'piece',
      subUnits: [],
      purchasePrice: 60,
      averageCost: 60,
      salePrice: 100,
      wholesalePrice: 85,
      stockQuantity: 10,
      minStockLevel: 2,
      description: 'Synthetic standard unit item',
      isActive: true,
      createdAt: timestamp,
      stockByWarehouse: [
        { warehouseId: 'wh-main', quantity: 6 },
        { warehouseId: 'wh-branch', quantity: 4 },
      ],
    },
    {
      id: `item-weight-${prefix}`,
      barcode: `200001${isA ? '1' : '2'}`,
      barcodes: [`200001${isA ? '1' : '2'}`],
      name: 'Weighted Item',
      nameAr: 'صنف بالوزن تجريبي',
      categoryId: `cat-${prefix}`,
      unit: 'kg',
      subUnits: [],
      purchasePrice: 40,
      averageCost: 40,
      salePrice: 75,
      wholesalePrice: 65,
      stockQuantity: 5.5,
      minStockLevel: 1,
      description: 'Synthetic weight item',
      isActive: true,
      createdAt: timestamp,
      stockByWarehouse: [
        { warehouseId: 'wh-main', quantity: 3.5 },
        { warehouseId: 'wh-branch', quantity: 2.0 },
      ],
    },
  ];

  const customers: Customer[] = [
    {
      id: `cust-credit-${prefix}`,
      name: 'Credit Customer',
      nameAr: 'عميل آجل تجريبي',
      phone: '01000000001',
      email: `credit.${prefix}@synthetic.local`,
      address: 'Test District',
      creditLimit: 5000,
      balance: 2300,
      notes: 'Synthetic customer with credit limit',
      isActive: true,
      createdAt: timestamp,
      branchId: 'branch-main',
      loyalty: {
        points: 50,
        lifetimeEarnedPoints: 50,
        transactions: [],
      },
    },
  ];

  const suppliers: Supplier[] = [
    {
      id: `sup-1-${prefix}`,
      name: 'Synthetic Supplier',
      nameAr: 'مورد تجريبي',
      phone: '01000000002',
      email: `supplier.${prefix}@synthetic.local`,
      address: 'Test Industrial Zone',
      balance: 0,
      isActive: true,
      createdAt: timestamp,
    },
  ];

  let state: AppState = {
    ...base,
    company: {
      ...base.company,
      name: isA ? 'Synthetic Store Alpha' : 'Synthetic Store Beta',
      nameAr: isA ? 'متجر ألفا التجريبي' : 'متجر بيتا التجريبي',
      vatRate: 0.14,
      pricesIncludeVat: false,
      fiscalYearStart: '2026-01-01',
    },
    categories: [
      {
        id: `cat-${prefix}`,
        name: 'General Test',
        nameAr: 'تصنيف تجريبي',
        parentId: null,
        color: '#00377D',
        createdAt: timestamp,
      },
    ],
    items,
    customers,
    customerAdjustments: [
      {
        id: `adj-open-${prefix}`,
        customerId: `cust-credit-${prefix}`,
        amount: 2300,
        reason: 'Opening balance fixture',
        createdAt: timestamp,
        createdBy: roles.owner.name,
      },
    ],
    suppliers,
    treasuryAccounts,
    warehouses,
    branches,
    branchMemberships,
    activeBranchId: 'branch-main',
    users,
    sectorProfile: {
      id: base.sectorProfile?.id ?? 'general',
      name: base.sectorProfile?.name ?? 'General Retail & Wholesale',
      nameAr: base.sectorProfile?.nameAr ?? 'عام / تجارة ومتنوعات',
      descriptionAr: base.sectorProfile?.descriptionAr ?? 'قطاع تجاري عام',
      showColorSize: false,
      showWeightScaleBarcode: true,
      showSerialTracking: false,
      showInstallments: true,
      showExpiryDate: false,
      showMaintenanceModule: false,
      defaultModule: 'dashboard',
      allowNegativeStock: options.allowNegativeStock ?? false,
      autoItemCoding: true,
    },
  };

  if (options.closeMainShift) {
    state = closeTreasuryShift(state, {
      accountId: 'acc-safe',
      countedBalance: 1000,
      referenceNumber: `SHIFT-CLOSE-${prefix.toUpperCase()}`,
      createdBy: roles.manager.name,
    });
  }

  return state;
}

export interface Phase00VirtualDevice {
  deviceId: string;
  teamId: string;
  label: string;
}

export interface Phase00Environment {
  clock: TestClock;
  companies: {
    companyA: {
      teamId: string;
      state: AppState;
      allowNegativeState: AppState;
      closedShiftState: AppState;
    };
    companyB: {
      teamId: string;
      state: AppState;
    };
  };
  devices: {
    deviceA: Phase00VirtualDevice;
    deviceB: Phase00VirtualDevice;
  };
  roles: Phase00RoleSet;
}

export function createPhase00Environment(initialIso = '2026-12-13T10:00:00.000Z'): Phase00Environment {
  const clock = createTestClock(initialIso);
  const roles = createPhase00Roles();
  return {
    clock,
    companies: {
      companyA: {
        teamId: 'team-alpha',
        state: createPhase00CompanyState({ companyId: 'company-a', allowNegativeStock: false, clock }),
        allowNegativeState: createPhase00CompanyState({ companyId: 'company-a', allowNegativeStock: true, clock }),
        closedShiftState: createPhase00CompanyState({ companyId: 'company-a', closeMainShift: true, clock }),
      },
      companyB: {
        teamId: 'team-beta',
        state: createPhase00CompanyState({ companyId: 'company-b', allowNegativeStock: false, clock }),
      },
    },
    devices: {
      deviceA: { deviceId: 'dev-alpha-1', teamId: 'team-alpha', label: 'Device A (Alpha)' },
      deviceB: { deviceId: 'dev-alpha-2', teamId: 'team-alpha', label: 'Device B (Alpha)' },
    },
    roles,
  };
}

export interface ItemStockSnapshot {
  stockQuantity: number;
  averageCost: number | null;
  stockByWarehouse: Record<string, number>;
}

export interface CustomerSnapshot {
  balance: number;
  loyaltyPoints: number;
}

export interface FinancialSnapshot {
  documentCounts: {
    salesInvoices: number;
    purchaseInvoices: number;
    returns: number;
    exchanges: number;
    customerAdjustments: number;
    creditDebitNotes: number;
    stockTransfers: number;
    stockCounts: number;
    transactions: number;
    paymentAllocations: number;
    journalEntries: number;
  };
  documentIds: {
    salesInvoices: string[];
    purchaseInvoices: string[];
    returns: string[];
    exchanges: string[];
    transactions: string[];
    journalEntries: string[];
  };
  salesAggregates: {
    totalLineQuantity: number;
    totalRevenue: number;
    totalTax: number;
    totalCogs: number;
  };
  items: Record<string, ItemStockSnapshot>;
  treasuryBalances: Record<string, number>;
  transactionsByAccountAndType: Record<string, number>;
  customers: Record<string, CustomerSnapshot>;
  journals: {
    count: number;
    totalDebit: number;
    totalCredit: number;
    isBalanced: boolean;
    unbalancedIds: string[];
  };
  persistence: {
    persisted: boolean | null;
    receiptIssued: boolean | null;
    receiptInvoiceId: string | null;
  };
}

export interface SnapshotMeta {
  persisted?: boolean;
  receiptIssued?: boolean;
  receiptInvoiceId?: string | null;
}

export function captureFinancialSnapshot(state: AppState, meta?: SnapshotMeta): FinancialSnapshot {
  const items: Record<string, ItemStockSnapshot> = {};
  for (const item of state.items) {
    const byWh: Record<string, number> = {};
    for (const wh of item.stockByWarehouse ?? []) {
      byWh[wh.warehouseId] = round2(wh.quantity);
    }
    items[item.id] = {
      stockQuantity: round2(item.stockQuantity),
      averageCost: item.averageCost !== undefined ? round2(item.averageCost) : null,
      stockByWarehouse: byWh,
    };
  }

  let totalLineQuantity = 0;
  let totalRevenue = 0;
  let totalTax = 0;
  let totalCogs = 0;

  for (const inv of state.salesInvoices) {
    totalRevenue = round2(totalRevenue + inv.total);
    totalTax = round2(totalTax + (inv.taxAmount ?? 0));
    for (const line of inv.items) {
      totalLineQuantity = round2(totalLineQuantity + line.quantity);
      totalCogs = round2(totalCogs + (line.unitCost ?? 0) * line.quantity);
    }
  }

  const treasuryBalances: Record<string, number> = {};
  for (const acc of state.treasuryAccounts) {
    treasuryBalances[acc.id] = round2(acc.balance);
  }

  const transactionsByAccountAndType: Record<string, number> = {};
  for (const tx of state.transactions) {
    const key = `${tx.accountId}:${tx.type}`;
    transactionsByAccountAndType[key] = round2((transactionsByAccountAndType[key] ?? 0) + tx.amount);
  }

  const customers: Record<string, CustomerSnapshot> = {};
  for (const c of state.customers) {
    customers[c.id] = {
      balance: round2(c.balance),
      loyaltyPoints: c.loyalty?.points ?? 0,
    };
  }

  const journalEntries = state.journalEntries ?? [];
  let totalDebit = 0;
  let totalCredit = 0;
  const unbalancedIds: string[] = [];
  for (const entry of journalEntries) {
    let entryDebit = 0;
    let entryCredit = 0;
    for (const line of entry.lines) {
      entryDebit = round2(entryDebit + line.debit);
      entryCredit = round2(entryCredit + line.credit);
    }
    totalDebit = round2(totalDebit + entryDebit);
    totalCredit = round2(totalCredit + entryCredit);
    if (Math.abs(entryDebit - entryCredit) >= 0.005) {
      unbalancedIds.push(entry.id);
    }
  }

  return {
    documentCounts: {
      salesInvoices: state.salesInvoices.length,
      purchaseInvoices: state.purchaseInvoices.length,
      returns: state.returns.length,
      exchanges: state.exchanges.length,
      customerAdjustments: state.customerAdjustments.length,
      creditDebitNotes: state.creditDebitNotes.length,
      stockTransfers: state.stockTransfers?.length ?? 0,
      stockCounts: state.stockCounts?.length ?? 0,
      transactions: state.transactions.length,
      paymentAllocations: state.paymentAllocations?.length ?? 0,
      journalEntries: journalEntries.length,
    },
    documentIds: {
      salesInvoices: state.salesInvoices.map(x => x.id),
      purchaseInvoices: state.purchaseInvoices.map(x => x.id),
      returns: state.returns.map(x => x.id),
      exchanges: state.exchanges.map(x => x.id),
      transactions: state.transactions.map(x => x.id),
      journalEntries: journalEntries.map(x => x.id),
    },
    salesAggregates: {
      totalLineQuantity,
      totalRevenue,
      totalTax,
      totalCogs,
    },
    items,
    treasuryBalances,
    transactionsByAccountAndType,
    customers,
    journals: {
      count: journalEntries.length,
      totalDebit,
      totalCredit,
      isBalanced: unbalancedIds.length === 0 && Math.abs(totalDebit - totalCredit) < 0.005,
      unbalancedIds,
    },
    persistence: {
      persisted: meta?.persisted ?? null,
      receiptIssued: meta?.receiptIssued ?? null,
      receiptInvoiceId: meta?.receiptInvoiceId ?? null,
    },
  };
}

export interface FinancialSnapshotDiff {
  hasFinancialOrStockChange: boolean;
  changedFields: string[];
  documentCountDeltas: Record<keyof FinancialSnapshot['documentCounts'], number>;
  salesAggregateDeltas: {
    totalLineQuantity: number;
    totalRevenue: number;
    totalTax: number;
    totalCogs: number;
  };
  itemDeltas: Record<string, {
    stockQuantityDelta: number;
    warehouseDeltas: Record<string, number>;
  }>;
  treasuryDeltas: Record<string, number>;
  customerDeltas: Record<string, {
    balanceDelta: number;
    loyaltyPointsDelta: number;
  }>;
  journalDeltas: {
    countDelta: number;
    totalDebitDelta: number;
    totalCreditDelta: number;
  };
}

export function diffFinancialSnapshots(
  before: FinancialSnapshot,
  after: FinancialSnapshot,
): FinancialSnapshotDiff {
  const changedFields: string[] = [];

  const documentCountDeltas = {} as Record<keyof FinancialSnapshot['documentCounts'], number>;
  for (const key of Object.keys(before.documentCounts) as Array<keyof FinancialSnapshot['documentCounts']>) {
    const delta = after.documentCounts[key] - before.documentCounts[key];
    documentCountDeltas[key] = delta;
    if (delta !== 0) {
      changedFields.push(`documentCounts.${key}:${delta}`);
    }
  }

  for (const docKey of Object.keys(before.documentIds) as Array<keyof FinancialSnapshot['documentIds']>) {
    if (JSON.stringify(before.documentIds[docKey]) !== JSON.stringify(after.documentIds[docKey])) {
      changedFields.push(`documentIds.${docKey}`);
    }
  }

  const salesAggregateDeltas = {
    totalLineQuantity: round2(after.salesAggregates.totalLineQuantity - before.salesAggregates.totalLineQuantity),
    totalRevenue: round2(after.salesAggregates.totalRevenue - before.salesAggregates.totalRevenue),
    totalTax: round2(after.salesAggregates.totalTax - before.salesAggregates.totalTax),
    totalCogs: round2(after.salesAggregates.totalCogs - before.salesAggregates.totalCogs),
  };
  for (const [k, v] of Object.entries(salesAggregateDeltas)) {
    if (v !== 0) changedFields.push(`salesAggregates.${k}:${v}`);
  }

  const itemDeltas: FinancialSnapshotDiff['itemDeltas'] = {};
  const allItemIds = new Set([...Object.keys(before.items), ...Object.keys(after.items)]);
  for (const itemId of allItemIds) {
    const bItem = before.items[itemId] ?? { stockQuantity: 0, averageCost: null, stockByWarehouse: {} };
    const aItem = after.items[itemId] ?? { stockQuantity: 0, averageCost: null, stockByWarehouse: {} };
    const stockDelta = round2(aItem.stockQuantity - bItem.stockQuantity);
    const whDeltas: Record<string, number> = {};
    const allWhIds = new Set([
      ...Object.keys(bItem.stockByWarehouse),
      ...Object.keys(aItem.stockByWarehouse),
    ]);
    for (const whId of allWhIds) {
      const whDelta = round2((aItem.stockByWarehouse[whId] ?? 0) - (bItem.stockByWarehouse[whId] ?? 0));
      if (whDelta !== 0) {
        whDeltas[whId] = whDelta;
        changedFields.push(`items.${itemId}.warehouse.${whId}:${whDelta}`);
      }
    }
    if (stockDelta !== 0 || Object.keys(whDeltas).length > 0) {
      itemDeltas[itemId] = { stockQuantityDelta: stockDelta, warehouseDeltas: whDeltas };
      if (stockDelta !== 0) changedFields.push(`items.${itemId}.stockQuantity:${stockDelta}`);
    }
  }

  const treasuryDeltas: Record<string, number> = {};
  const allAccIds = new Set([
    ...Object.keys(before.treasuryBalances),
    ...Object.keys(after.treasuryBalances),
  ]);
  for (const accId of allAccIds) {
    const delta = round2((after.treasuryBalances[accId] ?? 0) - (before.treasuryBalances[accId] ?? 0));
    if (delta !== 0) {
      treasuryDeltas[accId] = delta;
      changedFields.push(`treasury.${accId}:${delta}`);
    }
  }

  const customerDeltas: FinancialSnapshotDiff['customerDeltas'] = {};
  const allCustomerIds = new Set([
    ...Object.keys(before.customers),
    ...Object.keys(after.customers),
  ]);
  for (const custId of allCustomerIds) {
    const bCust = before.customers[custId] ?? { balance: 0, loyaltyPoints: 0 };
    const aCust = after.customers[custId] ?? { balance: 0, loyaltyPoints: 0 };
    const balanceDelta = round2(aCust.balance - bCust.balance);
    const loyaltyPointsDelta = aCust.loyaltyPoints - bCust.loyaltyPoints;
    if (balanceDelta !== 0 || loyaltyPointsDelta !== 0) {
      customerDeltas[custId] = { balanceDelta, loyaltyPointsDelta };
      changedFields.push(`customers.${custId}`);
    }
  }

  const journalDeltas = {
    countDelta: after.journals.count - before.journals.count,
    totalDebitDelta: round2(after.journals.totalDebit - before.journals.totalDebit),
    totalCreditDelta: round2(after.journals.totalCredit - before.journals.totalCredit),
  };
  if (journalDeltas.countDelta !== 0 || journalDeltas.totalDebitDelta !== 0 || journalDeltas.totalCreditDelta !== 0) {
    changedFields.push('journals');
  }

  return {
    hasFinancialOrStockChange: changedFields.length > 0,
    changedFields,
    documentCountDeltas,
    salesAggregateDeltas,
    itemDeltas,
    treasuryDeltas,
    customerDeltas,
    journalDeltas,
  };
}

export function assertZeroFinancialAndStockEffect(
  before: FinancialSnapshot,
  after: FinancialSnapshot,
  contextLabel = 'Rejected command',
): FinancialSnapshotDiff {
  const diff = diffFinancialSnapshots(before, after);
  if (diff.hasFinancialOrStockChange) {
    throw new Error(
      `${contextLabel} mutated financial or stock state: ${diff.changedFields.join(', ')}`,
    );
  }
  return diff;
}
