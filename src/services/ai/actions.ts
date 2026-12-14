import type { AIAction, AIActionType } from '@/types/ai';
import type { PermissionAction, PermissionModule } from '@/types/permissions';
import type {
  AppState,
  Category,
  CompanySettings,
  Customer,
  Employee,
  ExchangeInvoice,
  FixedAsset,
  Item,
  JournalEntry,
  PaymentMethod,
  PurchaseInvoice,
  PurchaseItem,
  ReturnInvoice,
  SaleInvoice,
  SaleItem,
  SectorProfile,
  Supplier,
  Transaction,
} from '@/types';
import { getDocumentDate, businessDay, inDateRange, isPosted } from '@/services/reporting';
import { generateIncomeStatement } from '@/services/financials';
import { computeInvoiceTax, round2 } from '@/services/tax';
import { isTreasuryAccountLocked } from '@/services/treasuryControls';
import {
  MAIN_WAREHOUSE_ID,
  getActiveWarehouses,
  getItemInTransitQuantity,
  getItemWarehouseQuantity,
  resolveDocumentWarehouse,
  roundStock,
  type StockTransfer,
  type Warehouse,
  type WarehouseMembership,
} from '@/services/warehouse';

const AI_ACTION_PERMISSION_MAP: Record<AIActionType, { module: PermissionModule; action: PermissionAction } | null> = {
  ADD_ITEM: { module: 'inventory', action: 'create' },
  ADD_SUPPLIER: { module: 'purchases', action: 'create' },
  ADD_CUSTOMER: { module: 'customers', action: 'create' },
  CREATE_SALE: { module: 'sales', action: 'create' },
  CREATE_PURCHASE: { module: 'purchases', action: 'create' },
  ADD_TRANSACTION: { module: 'treasury', action: 'create' },
  ADD_EMPLOYEE: { module: 'hr', action: 'create' },
  GENERATE_REPORT: { module: 'reports', action: 'view' },
  NAVIGATE: null,
};

const ALLOWED_MODULES = new Set([
  'dashboard',
  'inventory',
  'sales',
  'customers',
  'returns',
  'exchange',
  'purchases',
  'expenses',
  'treasury',
  'reports',
  'hr',
  'settings',
  'support',
]);

export type AIReportType = 'sales' | 'purchases' | 'inventory' | 'customer_debts' | 'profit_summary';

export type PermissionCheck = (module: PermissionModule, action?: PermissionAction) => boolean;

export interface ActionExecutionResult {
  success: boolean;
  message: string;
  payload?: unknown;
}

export type ActionDispatcher = (action: {
  type: string;
  payload: unknown;
}) => void;

const safeString = (value: unknown, maxLen = 160): string =>
  typeof value === 'string' ? value.trim().slice(0, maxLen) : '';

const nonNegativeNumber = (value: unknown, fallback = 0): number => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

const getNextId = (prefix: string, items: { id: string }[]): string => {
  const maxNum = items.reduce((max, item) => {
    const num = parseInt(item.id.replace(`${prefix}-`, ''), 10);
    return isNaN(num) ? max : Math.max(max, num);
  }, 0);
  return `${prefix}-${maxNum + 1}`;
};

const actionHandlers: Record<
  AIActionType,
  (data: Record<string, unknown>, dispatch: ActionDispatcher, context: unknown) => ActionExecutionResult
> = {
  ADD_ITEM: (data, dispatch, context) => {
    const ctx = context as { items?: Item[]; categories?: Category[] };
    const items = ctx.items || [];
    const categories = ctx.categories || [];
    const name = safeString(data.name || data.nameAr, 140);
    const nameAr = safeString(data.nameAr || data.name, 140);
    if (!name) {
      return { success: false, message: 'Item name is required' };
    }

    let categoryId = safeString(data.categoryId, 80);
    if (!categoryId && data.categoryName) {
      const catQuery = safeString(data.categoryName, 100).toLowerCase();
      const matched = categories.find(
        (c) => c.name.toLowerCase() === catQuery || c.nameAr.toLowerCase() === catQuery,
      );
      if (matched) categoryId = matched.id;
    }

    const newItem: Item = {
      id: getNextId('item', items),
      barcode: safeString(data.barcode, 64) || `AI-${Date.now()}`,
      barcodes: [],
      subUnits: [],
      name,
      nameAr: nameAr || name,
      categoryId,
      unit: safeString(data.unit, 40) || 'piece',
      purchasePrice: nonNegativeNumber(data.purchasePrice, 0),
      salePrice: nonNegativeNumber(data.salePrice, 0),
      wholesalePrice: nonNegativeNumber(data.wholesalePrice, 0),
      stockQuantity: nonNegativeNumber(data.stockQuantity, 0),
      minStockLevel: nonNegativeNumber(data.minStockLevel, 0),
      description: safeString(data.description, 400),
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    dispatch({ type: 'ADD_ITEM', payload: newItem });
    return { success: true, message: `تمت إضافة الصنف '${newItem.nameAr || newItem.name}' بنجاح`, payload: newItem };
  },

  ADD_SUPPLIER: (data, dispatch, context) => {
    const { suppliers = [] } = context as { suppliers?: Supplier[] };
    const name = safeString(data.name || data.nameAr, 140);
    if (!name) return { success: false, message: 'Supplier name is required' };
    const newSupplier: Supplier = {
      id: getNextId('sup', suppliers),
      name,
      nameAr: safeString(data.nameAr || data.name, 140) || name,
      phone: safeString(data.phone, 40),
      email: safeString(data.email, 120),
      address: safeString(data.address, 240),
      balance: 0,
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    dispatch({ type: 'ADD_SUPPLIER', payload: newSupplier });
    return { success: true, message: `تمت إضافة المورد '${newSupplier.nameAr || newSupplier.name}'`, payload: newSupplier };
  },

  ADD_CUSTOMER: (data, dispatch, context) => {
    const { customers = [] } = context as { customers?: Customer[] };
    const name = safeString(data.name || data.nameAr, 140);
    if (!name) return { success: false, message: 'Customer name is required' };
    const newCustomer: Customer = {
      id: getNextId('cust', customers),
      name,
      nameAr: safeString(data.nameAr || data.name, 140) || name,
      phone: safeString(data.phone, 40),
      email: safeString(data.email, 120),
      address: safeString(data.address, 240),
      creditLimit: nonNegativeNumber(data.creditLimit, 0),
      balance: 0,
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    dispatch({ type: 'ADD_CUSTOMER', payload: newCustomer });
    return { success: true, message: `تمت إضافة العميل '${newCustomer.nameAr || newCustomer.name}'`, payload: newCustomer };
  },

  CREATE_PURCHASE: (data, dispatch, context) => {
    const ctx = context as {
      items?: Item[];
      suppliers?: Supplier[];
      company?: Partial<CompanySettings>;
      warehouses?: Warehouse[];
      warehouseMemberships?: WarehouseMembership[];
      branches?: AppState['branches'];
      branchMemberships?: AppState['branchMemberships'];
      activeBranchId?: string;
      users?: AppState['users'];
    };
    const requestedWarehouseId = safeString(data.warehouseId, 80) || undefined;
    const actor = (ctx as { currentUser?: AppState['users'][number]; user?: AppState['users'][number] }).currentUser
      ?? (ctx as { user?: AppState['users'][number] }).user;
    const activeWarehouses = getActiveWarehouses(
      { warehouses: ctx.warehouses, activeBranchId: ctx.activeBranchId },
      ctx.activeBranchId,
    );
    const resolvedWarehouseId = actor
      ? resolveDocumentWarehouse(
          {
            warehouses: ctx.warehouses,
            warehouseMemberships: ctx.warehouseMemberships,
            branches: ctx.branches,
            branchMemberships: ctx.branchMemberships,
            activeBranchId: ctx.activeBranchId,
            users: ctx.users || [],
          },
          requestedWarehouseId,
          actor,
          ctx.activeBranchId,
        )
      : (requestedWarehouseId
          ? (activeWarehouses.some(w => w.id === requestedWarehouseId) ? requestedWarehouseId : null)
          : (activeWarehouses.find(w => w.id === MAIN_WAREHOUSE_ID)?.id || activeWarehouses[0]?.id || MAIN_WAREHOUSE_ID));
    if (!resolvedWarehouseId) {
      return { success: false, message: 'المخزن المحدد غير صالح أو غير مصرح به لفاتورة الشراء' };
    }
    const workingItems = [...(ctx.items || [])];
    const workingSuppliers = [...(ctx.suppliers || [])];
    const createdItems: Item[] = [];

    const requestedSupplierId = safeString(data.supplierId, 80);
    const requestedSupplierName = safeString(data.supplierName, 140) || 'مورد نقدي';
    let supplier = requestedSupplierId
      ? workingSuppliers.find(s => s.id === requestedSupplierId)
      : workingSuppliers.find(s => s.name.toLowerCase() === requestedSupplierName.toLowerCase() || s.nameAr === requestedSupplierName);
    if (!supplier) {
      const createdSupplier: Supplier = {
        id: requestedSupplierId || getNextId('sup', workingSuppliers),
        name: requestedSupplierName,
        nameAr: requestedSupplierName,
        phone: safeString(data.supplierPhone, 40) || '',
        email: '',
        address: '',
        balance: 0,
        isActive: true,
        createdAt: new Date().toISOString(),
      };
      dispatch({ type: 'ADD_SUPPLIER', payload: createdSupplier });
      supplier = createdSupplier;
    }

    const rawLines = (data.items as Record<string, unknown>[]) || [];
    if (!Array.isArray(rawLines) || rawLines.length === 0) {
      return { success: false, message: 'No items specified for the purchase' };
    }

    const purchaseItems: PurchaseItem[] = [];
    for (const line of rawLines) {
      const lineName = safeString(line.name || line.itemName || line.nameAr, 140);
      if (!lineName && !line.itemId) {
        return { success: false, message: 'Each purchase line requires an item name' };
      }
      let item = workingItems.find((i) =>
        (line.itemId && i.id === line.itemId) ||
        (!!lineName && (i.name.toLowerCase() === lineName.toLowerCase() || i.nameAr === lineName)),
      );
      const unitPrice = nonNegativeNumber(line.unitPrice ?? line.purchasePrice, item ? item.purchasePrice : 0);
      if (!item) {
        const newItem: Item = {
          id: getNextId('item', workingItems),
          barcode: safeString(line.barcode, 64) || `AI-${Date.now()}-${workingItems.length}`,
          barcodes: [],
          subUnits: [],
          name: lineName,
          nameAr: safeString(line.nameAr, 140) || lineName,
          categoryId: safeString(line.categoryId, 80),
          unit: safeString(line.unit, 40) || 'piece',
          purchasePrice: nonNegativeNumber(line.purchasePrice ?? line.unitPrice, 0),
          salePrice: nonNegativeNumber(line.salePrice, 0),
          wholesalePrice: nonNegativeNumber(line.wholesalePrice, 0),
          stockQuantity: 0,
          minStockLevel: nonNegativeNumber(line.minStockLevel, 0),
          description: '',
          isActive: true,
          createdAt: new Date().toISOString(),
        };
        dispatch({ type: 'ADD_ITEM', payload: newItem });
        workingItems.push(newItem);
        createdItems.push(newItem);
        item = newItem;
      }
      const qty = nonNegativeNumber(line.quantity, 0);
      if (qty <= 0) {
        return { success: false, message: `Invalid quantity for ${item.name}` };
      }
      purchaseItems.push({
        itemId: item.id,
        itemName: item.name,
        quantity: qty,
        unitPrice,
        discount: 0,
        total: qty * unitPrice,
      });
    }

    const subtotal = round2(purchaseItems.reduce((s, l) => s + l.total, 0));
    const discount = nonNegativeNumber(data.discount, 0);
    const shippingCost = nonNegativeNumber(data.shippingCost, 0);
    const configuredRate = ctx.company?.vatRate;
    const taxRate = data.taxRate !== undefined
      ? Math.max(0, Number(data.taxRate) || 0)
      : (configuredRate !== undefined ? Math.max(0, Number(configuredRate) || 0) : undefined);
    const pricesIncludeVat = Boolean(data.pricesIncludeVat ?? ctx.company?.pricesIncludeVat ?? false);
    const taxRes = taxRate !== undefined && taxRate > 0
      ? computeInvoiceTax({
          lines: purchaseItems.map(l => ({ itemId: l.itemId, quantity: l.quantity, unitPrice: l.unitPrice, discount: l.discount })),
          items: workingItems,
          defaultTaxRate: taxRate,
          pricesIncludeVat,
          invoiceDiscount: discount,
        })
      : null;
    const total = taxRes
      ? round2(taxRes.totalInclTax + shippingCost)
      : round2(Math.max(0, subtotal - discount + shippingCost));
    const paid = data.paid !== undefined ? Math.min(total, nonNegativeNumber(data.paid, total)) : total;
    const remaining = round2(total - paid);

    const invoice: PurchaseInvoice = {
      id: `pur-${Date.now()}`,
      invoiceNumber: `PUR-${Date.now()}`,
      supplierId: supplier.id,
      supplierName: supplier.nameAr || supplier.name || requestedSupplierName,
      items: purchaseItems,
      subtotal,
      discount,
      shippingCost,
      ...(taxRate !== undefined ? { taxRate, taxableAmount: taxRes ? taxRes.taxableAmount : round2(Math.max(0, subtotal - discount)), taxAmount: taxRes ? taxRes.taxAmount : 0, pricesIncludeVat } : {}),
      total,
      paid,
      remaining,
      paymentStatus: remaining <= 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid',
      notes: safeString(data.notes, 300) || 'أُنشئت بواسطة المساعد الذكي',
      extraCharges: [],
      warehouseId: resolvedWarehouseId,
      ...(ctx.activeBranchId ? { branchId: ctx.activeBranchId } : {}),
      createdAt: new Date().toISOString(),
      createdBy: 'AI Assistant',
    };
    dispatch({ type: 'ADD_PURCHASE', payload: invoice });
    const names = purchaseItems.map((l) => `${l.itemName} (${l.quantity})`).join(', ');
    return { success: true, message: `تم إنشاء فاتورة الشراء وتحديث المخزون: ${names}`, payload: { invoice, createdItems } };
  },

  CREATE_SALE: (data, dispatch, context) => {
    const ctx = context as {
      items?: Item[];
      company?: Partial<CompanySettings>;
      sectorProfile?: Partial<SectorProfile>;
      warehouses?: Warehouse[];
      warehouseMemberships?: WarehouseMembership[];
      stockTransfers?: StockTransfer[];
      branches?: AppState['branches'];
      branchMemberships?: AppState['branchMemberships'];
      activeBranchId?: string;
      users?: AppState['users'];
    };
    const workingItems = [...(ctx.items || [])];
    const allowNegativeStock = ctx.sectorProfile?.allowNegativeStock === true;
    const requestedWarehouseId = safeString(data.warehouseId, 80) || undefined;
    const actor = (ctx as { currentUser?: AppState['users'][number]; user?: AppState['users'][number] }).currentUser
      ?? (ctx as { user?: AppState['users'][number] }).user;
    const activeWarehouses = getActiveWarehouses(
      { warehouses: ctx.warehouses, activeBranchId: ctx.activeBranchId },
      ctx.activeBranchId,
    );
    const resolvedWarehouseId = actor
      ? resolveDocumentWarehouse(
          {
            warehouses: ctx.warehouses,
            warehouseMemberships: ctx.warehouseMemberships,
            branches: ctx.branches,
            branchMemberships: ctx.branchMemberships,
            activeBranchId: ctx.activeBranchId,
            users: ctx.users || [],
          },
          requestedWarehouseId,
          actor,
          ctx.activeBranchId,
        )
      : (requestedWarehouseId
          ? (activeWarehouses.some(w => w.id === requestedWarehouseId) ? requestedWarehouseId : null)
          : (activeWarehouses.find(w => w.id === MAIN_WAREHOUSE_ID)?.id || activeWarehouses[0]?.id || MAIN_WAREHOUSE_ID));
    if (!resolvedWarehouseId) {
      return { success: false, message: 'المخزن المحدد غير صالح أو غير مصرح به لفاتورة البيع' };
    }

    const rawLines = (data.items as Record<string, unknown>[]) || [];
    if (!Array.isArray(rawLines) || rawLines.length === 0) {
      return { success: false, message: 'No items specified for the sale' };
    }

    const requestedQtyByItem = new Map<string, number>();
    const saleItems: SaleItem[] = [];
    for (const line of rawLines) {
      const lineName = safeString(line.name || line.itemName || line.nameAr, 140);
      const item = workingItems.find((i) =>
        (line.itemId && i.id === line.itemId) ||
        (!!lineName && (i.name.toLowerCase() === lineName.toLowerCase() || i.nameAr === lineName)),
      );
      if (!item) {
        return { success: false, message: `Item not found for sale: ${lineName}` };
      }
      const qty = nonNegativeNumber(line.quantity, 0);
      if (qty <= 0) {
        return { success: false, message: `Invalid quantity for ${item.name}` };
      }
      const nextRequestedQty = roundStock((requestedQtyByItem.get(item.id) || 0) + qty);
      const inTransit = getItemInTransitQuantity({ stockTransfers: ctx.stockTransfers }, item.id);
      const availableInWh = getItemWarehouseQuantity(item, resolvedWarehouseId, inTransit);
      if (!allowNegativeStock && nextRequestedQty > availableInWh + 1e-6) {
        return { success: false, message: `الكمية المطلوبة غير متوفرة في المخزون للصنف: ${item.nameAr || item.name}` };
      }
      requestedQtyByItem.set(item.id, nextRequestedQty);
      const unitPrice = nonNegativeNumber(line.unitPrice ?? line.salePrice, item.salePrice);
      const lineDiscount = Math.min(qty * unitPrice, nonNegativeNumber(line.discount, 0));
      saleItems.push({
        itemId: item.id,
        itemName: item.name,
        quantity: qty,
        unitPrice,
        discount: round2(lineDiscount),
        total: round2(qty * unitPrice - lineDiscount),
      });
    }

    const subtotal = round2(saleItems.reduce((s, l) => s + l.unitPrice * l.quantity, 0));
    const existingLineDiscounts = round2(saleItems.reduce((s, l) => s + l.discount, 0));
    const requestedDiscount = nonNegativeNumber(data.discount, 0);
    // Distribute invoice-level discount proportionally across lines so normalization keeps exact net total.
    if (requestedDiscount > 0) {
      const baseSum = round2(saleItems.reduce((s, l) => s + l.total, 0));
      const extraToAllocate = round2(Math.min(baseSum, Math.max(0, requestedDiscount)));
      if (extraToAllocate > 0 && baseSum > 0) {
        let rem = extraToAllocate;
        saleItems.forEach((line, idx) => {
          const share = idx === saleItems.length - 1 ? rem : round2(extraToAllocate * (line.total / baseSum));
          const applied = round2(Math.min(line.total, Math.max(0, share)));
          line.discount = round2(line.discount + applied);
          line.total = round2(line.total - applied);
          rem = round2(rem - applied);
        });
      }
    }
    const discount = round2(existingLineDiscounts + requestedDiscount);
    const configuredRate = ctx.company?.vatRate;
    const taxRate = data.taxRate !== undefined
      ? Math.max(0, Number(data.taxRate) || 0)
      : (configuredRate !== undefined ? Math.max(0, Number(configuredRate) || 0) : undefined);
    const pricesIncludeVat = Boolean(data.pricesIncludeVat ?? ctx.company?.pricesIncludeVat ?? false);
    const taxRes = taxRate !== undefined && taxRate > 0
      ? computeInvoiceTax({
          lines: saleItems.map(l => ({ itemId: l.itemId, quantity: l.quantity, unitPrice: l.unitPrice, discount: l.discount })),
          items: workingItems,
          defaultTaxRate: taxRate,
          pricesIncludeVat,
          invoiceDiscount: 0,
        })
      : null;
    const netItemsTotal = round2(saleItems.reduce((s, l) => s + l.total, 0));
    const total = taxRes ? taxRes.totalInclTax : netItemsTotal;
    const customerId = safeString(data.customerId, 80) || null;
    const paid = data.paid !== undefined ? Math.min(total, nonNegativeNumber(data.paid, total)) : total;
    const remaining = round2(total - paid);
    if (!customerId && remaining > 0) {
      return { success: false, message: 'لا يمكن تسجيل فاتورة آجلة للعميل النقدي — يجب تحديد العميل أو تحصيل كامل المبلغ' };
    }
    const paymentMethod = (['cash', 'card', 'installment', 'wallet', 'credit'].includes(String(data.paymentMethod))
      ? data.paymentMethod
      : 'cash') as PaymentMethod;

    const invoice: SaleInvoice = {
      id: `sale-${Date.now()}`,
      invoiceNumber: `INV-${Date.now()}`,
      customerId,
      customerName: safeString(data.customerName, 140) || 'عميل نقدي',
      items: saleItems,
      subtotal,
      discount,
      ...(taxRate !== undefined ? { taxRate, taxableAmount: taxRes ? taxRes.taxableAmount : netItemsTotal, taxAmount: taxRes ? taxRes.taxAmount : 0, pricesIncludeVat } : {}),
      total,
      paid,
      remaining,
      paymentMethod,
      paymentStatus: remaining <= 0 ? 'paid' : paid > 0 ? 'partial' : 'credit',
      notes: safeString(data.notes, 300) || 'أُنشئت بواسطة المساعد الذكي',
      extraCharges: [],
      warehouseId: resolvedWarehouseId || MAIN_WAREHOUSE_ID,
      ...(ctx.activeBranchId ? { branchId: ctx.activeBranchId } : {}),
      createdAt: new Date().toISOString(),
      createdBy: 'AI Assistant',
    };
    dispatch({ type: 'ADD_SALE', payload: invoice });
    const names = saleItems.map((l) => `${l.itemName} (${l.quantity})`).join(', ');
    return { success: true, message: `تم إنشاء فاتورة المبيعات وتحديث المخزون: ${names}`, payload: { invoice } };
  },

  ADD_TRANSACTION: (data, dispatch, context) => {
    const { treasuryAccounts = [], lockedTreasuryAccounts } = context as {
      treasuryAccounts?: AppState['treasuryAccounts'];
      lockedTreasuryAccounts?: AppState['lockedTreasuryAccounts'];
    };
    const accountId = safeString(data.accountId, 80);
    const account = accountId
      ? treasuryAccounts.find((a) => a.id === accountId)
      : treasuryAccounts.find((a) => a.type === 'safe') || treasuryAccounts[0];
    if (!account) return { success: false, message: 'No treasury account found' };
    if (isTreasuryAccountLocked({ lockedTreasuryAccounts } as AppState, account.id)) {
      return { success: false, message: 'الحساب المالي مغلق حالياً لجرد/إقفال الوردية' };
    }

    const amount = nonNegativeNumber(data.amount, 0);
    if (amount <= 0) return { success: false, message: 'Transaction amount must be positive' };

    const txType = data.type === 'expense' ? 'expense' : 'income';
    if (txType === 'expense' && (Number(account.balance) || 0) < amount) {
      return { success: false, message: 'رصيد الخزينة أو الحساب غير كافٍ لتنفيذ المصروف' };
    }
    const newTransaction: Transaction = {
      id: `tr-${Date.now()}`,
      accountId: account.id,
      accountName: account.name,
      type: txType,
      amount,
      description: safeString(data.description, 240),
      referenceNumber: `AI-${Date.now()}`,
      category: safeString(data.category, 80) || 'Other',
      date: businessDay(context as AppState, undefined, account.branchId),
      createdAt: new Date().toISOString(),
      createdBy: 'AI Assistant',
    };
    dispatch({ type: 'ADD_TRANSACTION', payload: newTransaction });
    return { success: true, message: `تم تسجيل المعاملة المالية: ${newTransaction.description || newTransaction.amount}`, payload: newTransaction };
  },

  ADD_EMPLOYEE: (data, dispatch, context) => {
    const { employees = [] } = context as { employees?: Employee[] };
    const name = safeString(data.name || data.nameAr, 140);
    if (!name) return { success: false, message: 'Employee name is required' };
    const newEmployee: Employee = {
      id: getNextId('emp', employees),
      employeeNumber: `EMP-${Date.now()}`,
      name,
      nameAr: safeString(data.nameAr || data.name, 140) || name,
      phone: safeString(data.phone, 40),
      email: safeString(data.email, 120),
      address: safeString(data.address, 240),
      jobTitle: safeString(data.jobTitle, 100),
      department: safeString(data.department, 100),
      hireDate: new Date().toISOString().split('T')[0],
      salary: nonNegativeNumber(data.salary, 0),
      commissionRate: nonNegativeNumber(data.commissionRate, 0),
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    dispatch({ type: 'ADD_EMPLOYEE', payload: newEmployee });
    return { success: true, message: `تمت إضافة الموظف '${newEmployee.nameAr || newEmployee.name}'`, payload: newEmployee };
  },

  GENERATE_REPORT: (data, _dispatch, context) => {
    const ctx = context as {
      activeBranchId?: string;
      company?: { currencySymbol?: string };
      items?: Item[];
      customers?: Customer[];
      salesInvoices?: SaleInvoice[];
      purchaseInvoices?: PurchaseInvoice[];
      returns?: ReturnInvoice[];
      exchanges?: ExchangeInvoice[];
      transactions?: Transaction[];
      fixedAssets?: FixedAsset[];
      journalEntries?: JournalEntry[];
      paymentAllocations?: AppState['paymentAllocations'];
      auditLogs?: AppState['auditLogs'];
    };
    const branchId = ctx.activeBranchId;
    const inBranch = <T extends { branchId?: string }>(row: T) =>
      !branchId || row.branchId === branchId;

    const today = businessDay(ctx as AppState);
    const monthStart = `${today.slice(0, 8)}01`;
    const from = safeString(data.from, 20) || monthStart;
    const to = safeString(data.to, 20) || today;
    const currency = ctx.company?.currencySymbol || 'ج.م';

    const rawType = safeString(data.reportType, 40) as AIReportType;
    const reportType: AIReportType = ['sales', 'purchases', 'inventory', 'customer_debts', 'profit_summary'].includes(rawType)
      ? rawType
      : 'sales';

    const sales = (ctx.salesInvoices || []).filter(
      (inv) => isPosted(inv) && inBranch(inv) && inDateRange(getDocumentDate(inv), from, to),
    );
    const purchases = (ctx.purchaseInvoices || []).filter(
      (inv) => isPosted(inv) && inBranch(inv) && inDateRange(getDocumentDate(inv), from, to),
    );
    const items = ctx.items || [];
    const customers = (ctx.customers || []).filter(inBranch);

    let summary = '';
    if (reportType === 'sales') {
      const total = sales.reduce((s, i) => s + i.total, 0);
      const paid = sales.reduce((s, i) => s + i.paid, 0);
      const remaining = sales.reduce((s, i) => s + i.remaining, 0);
      summary = `تقرير المبيعات (${from} إلى ${to}): ${sales.length} فاتورة | الإجمالي: ${total.toLocaleString()} ${currency} | المحصّل: ${paid.toLocaleString()} ${currency} | المتبقي: ${remaining.toLocaleString()} ${currency}`;
    } else if (reportType === 'purchases') {
      const total = purchases.reduce((s, i) => s + i.total, 0);
      const paid = purchases.reduce((s, i) => s + i.paid, 0);
      summary = `تقرير المشتريات (${from} إلى ${to}): ${purchases.length} فاتورة | الإجمالي: ${total.toLocaleString()} ${currency} | المدفوع: ${paid.toLocaleString()} ${currency}`;
    } else if (reportType === 'inventory') {
      const low = items.filter((i) => i.stockQuantity > 0 && i.stockQuantity <= i.minStockLevel).length;
      const out = items.filter((i) => i.stockQuantity === 0).length;
      const stockValue = items.reduce((s, i) => s + (i.averageCost ?? i.purchasePrice) * i.stockQuantity, 0);
      summary = `تقرير المخزون: ${items.length} صنف | منخفض: ${low} | نافد: ${out} | قيمة المخزون: ${Math.round(stockValue).toLocaleString()} ${currency}`;
    } else if (reportType === 'customer_debts') {
      const debtors = customers.filter((c) => c.balance > 0);
      const totalDebt = debtors.reduce((s, c) => s + c.balance, 0);
      summary = `تقرير مديونيات العملاء: ${debtors.length} عميل مدين | إجمالي المديونية: ${totalDebt.toLocaleString()} ${currency}`;
    } else {
      const scopedState = {
        items,
        customers,
        salesInvoices: (ctx.salesInvoices || []).filter(inBranch),
        purchaseInvoices: (ctx.purchaseInvoices || []).filter(inBranch),
        returns: (ctx.returns || []).filter(inBranch),
        exchanges: (ctx.exchanges || []).filter(inBranch),
        transactions: (ctx.transactions || []).filter(inBranch),
        fixedAssets: branchId ? [] : ctx.fixedAssets || [],
        journalEntries: (ctx.journalEntries || []).filter(inBranch),
        creditDebitNotes: ((context as AppState).creditDebitNotes || []).filter(inBranch),
        paymentAllocations: ctx.paymentAllocations || [],
        auditLogs: ctx.auditLogs || [],
      } as unknown as AppState;
      const stmt = generateIncomeStatement(scopedState, from, to);
      summary = stmt.costPending ? 'الربح بانتظار التحقق من التكلفة' : `ملخص الأرباح (${from} إلى ${to}): صافي المبيعات ${stmt.totalSalesRevenue.toLocaleString()} ${currency} | تكلفة المبيعات ${stmt.costOfGoodsSold.toLocaleString()} ${currency} | المصروفات التشغيلية ${stmt.totalOperatingExpenses.toLocaleString()} ${currency} | صافي الربح ${stmt.netProfit.toLocaleString()} ${currency}`;
    }

    return {
      success: true,
      message: summary,
      payload: {
        reportType,
        range: { from, to },
        summary,
        exportExcel: data.exportExcel !== false,
      },
    };
  },

  NAVIGATE: (data) => {
    const module = safeString(data.module, 40);
    if (module && ALLOWED_MODULES.has(module)) {
      return { success: true, message: `الانتقال إلى ${module}`, payload: { navigate: module } };
    }
    return { success: false, message: 'No valid target module specified' };
  },
};

export function executeAction(
  action: AIAction,
  dispatch: ActionDispatcher,
  context: unknown,
  can?: PermissionCheck,
): ActionExecutionResult {
  if ((action.type as string) === 'UPDATE_ITEM') {
    return {
      success: false,
      message: 'Forbidden: modifying existing records through AI is disabled for security',
    };
  }
  const required = AI_ACTION_PERMISSION_MAP[action.type];
  if (required && can && !can(required.module, required.action)) {
    return { success: false, message: `Forbidden: missing ${required.module}.${required.action} permission` };
  }
  if (action.type === 'NAVIGATE') {
    const target = safeString(action.data?.module, 40);
    if (!target || !ALLOWED_MODULES.has(target)) {
      return { success: false, message: 'No valid target module specified' };
    }
    if (target !== 'support' && can && !can(target as PermissionModule, 'view')) {
      return { success: false, message: `Forbidden: missing ${target}.view permission` };
    }
  }
  const handler = actionHandlers[action.type];
  if (!handler) {
    return { success: false, message: `Unknown action type: ${action.type}` };
  }
  return handler(action.data || {}, dispatch, context);
}

interface PlanWorkingContext {
  items: Item[];
  categories?: Category[];
  suppliers: Supplier[];
  customers: Customer[];
  employees: Employee[];
  treasuryAccounts: { id: string; name: string; type: string; balance: number }[];
  [key: string]: unknown;
}

export interface PlanStepResult extends ActionExecutionResult {
  action: AIAction;
}

export function executeActionPlan(
  actions: AIAction[],
  dispatch: ActionDispatcher,
  context: unknown,
  can?: PermissionCheck,
): { results: PlanStepResult[]; navigate?: string } {
  const ctx = context as PlanWorkingContext;
  const working: PlanWorkingContext = {
    ...ctx,
    items: [...(ctx.items || [])],
    categories: [...(ctx.categories || [])],
    suppliers: [...(ctx.suppliers || [])],
    customers: [...(ctx.customers || [])],
    employees: [...(ctx.employees || [])],
    treasuryAccounts: [...(ctx.treasuryAccounts || [])],
  };

  const results: PlanStepResult[] = [];
  let navigate: string | undefined;

  for (const action of actions) {
    const result = executeAction(action, dispatch, working, can);
    results.push({ ...result, action });

    if (result.success && result.payload) {
      const payload = result.payload as Record<string, unknown>;
      switch (action.type) {
        case 'ADD_ITEM':
          working.items.push(payload as unknown as Item);
          break;
        case 'ADD_SUPPLIER':
          working.suppliers.push(payload as unknown as Supplier);
          break;
        case 'ADD_CUSTOMER':
          working.customers.push(payload as unknown as Customer);
          break;
        case 'ADD_EMPLOYEE':
          working.employees.push(payload as unknown as Employee);
          break;
        case 'CREATE_PURCHASE':
          if (Array.isArray(payload.createdItems)) {
            working.items.push(...(payload.createdItems as Item[]));
          }
          break;
        case 'NAVIGATE':
          if (payload.navigate) navigate = payload.navigate as string;
          break;
      }
    }
  }

  return { results, navigate };
}
