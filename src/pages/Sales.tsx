import { displayLocale } from '@/lib/displayLocale';
import { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Printer } from 'lucide-react';
import { toast } from 'sonner';

import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { generateId, generateInvoiceNumber } from '@/db';
import { checkCheckoutVersion, getStoreSession, getSyncStatus, watchCheckoutUpload } from '@/db/fileStore';
import {
  MAIN_WAREHOUSE_ID,
  getAuthorizedWarehouses,
  getItemInTransitQuantity,
  getItemWarehouseQuantity,
  hasWarehouseAccess,
  isItemSellableInWarehouse,
  roundStock,
} from '@/services/warehouse';
import { round2, computeInvoiceTax } from '@/services/tax';
import { getInvoiceEffectiveRemaining, isTreasuryAccountLocked } from '@/services/treasuryControls';
import { verifyManagerOverride } from '@/services/auth';
import { isValidEmail, isValidPhone } from '@/lib/validation';
import { businessDay } from '@/services/reporting';
import type { Item, SaleInvoice, ExtraCharge, Customer, AuditLogEntry, TenderAllocation } from '@/types';
import { InvoiceView } from '@/components/invoice/InvoiceView';
import { buildInvoicePrintHtml, printInvoice } from '@/components/invoice/invoicePrint';
import { buildUnifiedInvoiceModel, selectLastPrintableSaleInvoice } from '@/components/invoice/invoiceModel';
import { PosProductCatalog } from '@/components/pos/PosProductCatalog';
import { PosCartPanel, type PosCartItem } from '@/components/pos/PosCartPanel';
import { PosReceiptModal } from '@/components/pos/PosReceiptModal';
import { PosInvoicesTab } from '@/components/pos/PosInvoicesTab';
import { PosCustomersTab } from '@/components/pos/PosCustomersTab';
import { CollectPaymentModal, ManagerApprovalModal, QuickAddCustomerModal } from '@/components/pos/PosModals';
import {
  beginCheckout,
  clearPreUpdatePosDraft,
  computePosPaymentSummary,
  endCheckout,
  readPreUpdatePosDraft,
  readSuspendedSales,
  restoredPayment,
  validCartSnapshot,
  savePreUpdatePosDraft,
  writeSuspendedSales,
  type PosSessionScope,
  type PosSplitTender,
  type PreUpdatePosDraft,
  type SuspendedSale,
} from '@/components/pos/posSession';
import { registerPreUpdateWorkProvider } from '@/services/preUpdateGuard';

type POSView = 'terminal' | 'invoices' | 'customers';
type PaymentMethod = 'cash' | 'card' | 'wallet' | 'credit';

export function Sales() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, tryCommit, checkout, getLatestData, readOnly, mandatoryUpdateLock } = useApp();
  const { user, can, isOwner } = useAuth();
  const maxDiscountPct = (isOwner || user?.role === 'admin' || user?.role === 'manager' || can('settings', 'edit'))
    ? 100
    : Math.max(0, Math.min(100, Number(state.data.company.cashierMaxDiscountPercent ?? 10)));
  const canEditInvoiceDate = isOwner || can('sales', 'edit');
  const { items, salesInvoices, customers, treasuryAccounts, activeBranchId } = state.data;
  const branchSalesInvoices = useMemo(() => salesInvoices.filter(invoice => !activeBranchId || !invoice.branchId || invoice.branchId === activeBranchId), [salesInvoices, activeBranchId]);

  const canCreateSale = can('sales', 'create');
  const canEditSale = can('sales', 'edit');
  const [searchQuery, setSearchQuery] = useState('');
  const [view, setView] = useState<POSView>(state.ui.salesView ?? (canCreateSale ? 'terminal' : 'invoices'));
  useEffect(() => {
    const openTerminal = () => {
      if (!can('sales', 'create')) {
        toast.error(isRTL
          ? 'ليست لديك صلاحية إنشاء فواتير بيع. صلاحيتك في قسم المبيعات للعرض فقط.'
          : 'You do not have permission to create sales invoices. Your role has view-only access to Sales.');
        setView('invoices');
        return;
      }
      setSearchQuery('');
      setView('terminal');
    };
    window.addEventListener('pos-open-terminal', openTerminal);
    return () => window.removeEventListener('pos-open-terminal', openTerminal);
  }, [can, isRTL]);

  const [cart, setCart] = useState<PosCartItem[]>([]);
  const [cartBranchId, setCartBranchId] = useState<string | undefined>(activeBranchId);
  const authorizedWarehouses = useMemo(
    () => getAuthorizedWarehouses(state.data, user, activeBranchId),
    [state.data, user, activeBranchId],
  );
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string>(() => {
    const initial = getAuthorizedWarehouses(state.data, user, activeBranchId);
    return initial.find(w => w.id === MAIN_WAREHOUSE_ID)?.id || initial[0]?.id || '';
  });
  useEffect(() => {
    if (authorizedWarehouses.length === 0) {
      if (selectedWarehouseId !== '') setSelectedWarehouseId('');
      return;
    }
    if (!authorizedWarehouses.some(w => w.id === selectedWarehouseId)) {
      const fallback = authorizedWarehouses.find(w => w.id === MAIN_WAREHOUSE_ID)?.id || authorizedWarehouses[0].id;
      setSelectedWarehouseId(fallback);
    }
  }, [authorizedWarehouses, selectedWarehouseId]);
  useEffect(() => {
    if (cartBranchId !== activeBranchId) {
      if (cart.length > 0) {
        toast.warning(isRTL
          ? 'تغيّر الفرع النشط أثناء وجود أصناف في السلة — راجع المخزن والأرصدة قبل الترحيل.'
          : 'Active branch changed while cart has items — review warehouse and stock before checkout.');
      }
      setCartBranchId(activeBranchId);
    }
  }, [activeBranchId, cart.length, cartBranchId, isRTL]);
  const selectedWarehouse = useMemo(
    () => authorizedWarehouses.find(w => w.id === selectedWarehouseId) || null,
    [authorizedWarehouses, selectedWarehouseId],
  );
  const selectedWarehouseLabel = selectedWarehouse
    ? (isRTL ? (selectedWarehouse.nameAr || selectedWarehouse.name) : (selectedWarehouse.name || selectedWarehouse.nameAr))
    : '';
  const [selectedCustomer, setSelectedCustomer] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [enteredAmount, setAmountPaid] = useState('');
  const [amountPaidManuallyEdited, setAmountPaidManuallyEdited] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);
  const [lastInvoice, setLastInvoice] = useState<SaleInvoice | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [collectTargetInvoice, setCollectTargetInvoice] = useState<SaleInvoice | null>(null);
  const [collectAmount, setCollectAmount] = useState('');
  const [viewInvoice, setViewInvoice] = useState<SaleInvoice | null>(null);
  const [showCustomerModal, setShowCustomerModal] = useState(false);
  const [customerForm, setCustomerForm] = useState({ name: '', nameAr: '', phone: '', email: '', address: '', creditLimit: 0 });
  const [extraCharges, setExtraCharges] = useState<ExtraCharge[]>([]);
  const [extraChargeDesc, setExtraChargeDesc] = useState('');
  const [extraChargeAmount, setExtraChargeAmount] = useState('');
  const [editingInvoiceId, setEditingInvoiceId] = useState<string | null>(null);
  const canOpenTerminal = canCreateSale || Boolean(editingInvoiceId && canEditSale) || cart.length > 0;
  const visibleTabs: POSView[] = canOpenTerminal
    ? ['terminal', 'invoices', 'customers']
    : ['invoices', 'customers'];
  useEffect(() => {
    if (view === 'terminal' && !canOpenTerminal) {
      setView('invoices');
    }
  }, [view, canOpenTerminal]);
  const [invoiceDate, setInvoiceDate] = useState<string>('');
  const [managerApproval, setManagerApproval] = useState<{ approverName: string; reason: string; approvedAt: string } | null>(null);
  const [showApprovalModal, setShowApprovalModal] = useState(false);
  const [approvalForm, setApprovalForm] = useState({ email: '', password: '', reason: '' });
  const [approvalError, setApprovalError] = useState('');
  const [verifyingApproval, setVerifyingApproval] = useState(false);
  const [lastInvoiceScope, setLastInvoiceScope] = useState<'global' | 'customer'>('global');
  const [enteredTenders, setSplitTenders] = useState<PosSplitTender[]>([
    { method: 'cash', amount: 0 }, { method: 'card', amount: 0 }, { method: 'wallet', amount: 0 }, { method: 'credit', amount: 0 },
  ]);
  const posSessionScope = useMemo<PosSessionScope>(
    () => ({ teamId: user?.teamId ?? null, userId: user?.id ?? null }),
    [user?.teamId, user?.id],
  );
  const [suspendedSales, setSuspendedSales] = useState<SuspendedSale[]>(() =>
    readSuspendedSales(typeof window === 'undefined' ? undefined : window.localStorage, {
      teamId: user?.teamId ?? null,
      userId: user?.id ?? null,
    }),
  );
  const checkoutGuard = useRef({ busy: false });
  const [checkingOut, setCheckingOut] = useState(false);
  const [receiptStatus, setReceiptStatus] = useState<'local' | 'pending' | 'synced' | 'conflict'>('local');
  const [saveReadiness, setSaveReadiness] = useState<'ready' | 'offline' | 'conflict'>(() => {
    if (getSyncStatus() === 'conflict') return 'conflict';
    return typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'ready';
  });
  useEffect(() => {
    const syncReadiness = () => {
      if (getSyncStatus() === 'conflict') setSaveReadiness('conflict');
      else if (typeof navigator !== 'undefined' && !navigator.onLine) setSaveReadiness('offline');
      else setSaveReadiness('ready');
    };
    syncReadiness();
    window.addEventListener('sync-status', syncReadiness);
    window.addEventListener('online', syncReadiness);
    window.addEventListener('offline', syncReadiness);
    return () => {
      window.removeEventListener('sync-status', syncReadiness);
      window.removeEventListener('online', syncReadiness);
      window.removeEventListener('offline', syncReadiness);
    };
  }, []);

  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const receiptId = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (showReceipt && lastInvoice && receiptStatus === 'pending') {
      return watchCheckoutUpload(lastInvoice, setReceiptStatus);
    }
  }, [showReceipt, lastInvoice, receiptStatus]);
  const preUpdateRestoredRef = useRef(false);

  const itemsPerPage = 8;

  const itemWarehouseQty = useCallback(
    (item: Item, whId = selectedWarehouseId) =>
      whId ? getItemWarehouseQuantity(item, whId, getItemInTransitQuantity(state.data, item.id)) : 0,
    [selectedWarehouseId, state.data],
  );

  const activeItems = useMemo(
    () => (selectedWarehouseId ? items.filter(i => isItemSellableInWarehouse(state.data, i, selectedWarehouseId)) : []),
    [items, selectedWarehouseId, state.data],
  );
  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeItems;
    return activeItems.filter(i =>
      i.name.toLowerCase().includes(q) ||
      i.nameAr.toLowerCase().includes(q) ||
      i.barcode.toLowerCase().includes(q) ||
      (i.barcodes || []).some(b => b.toLowerCase().includes(q))
    );
  }, [activeItems, searchQuery]);

  const productPages = Math.ceil(filteredProducts.length / itemsPerPage);
  const paginatedProducts = filteredProducts.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  const defaultTaxRate = state.data.company?.vatRate ?? 0.14;
  const defaultPricesIncludeVat = Boolean(state.data.company?.pricesIncludeVat);

  const taxResult = useMemo(
    () =>
      computeInvoiceTax({
        lines: cart.map(ci => ({
          itemId: ci.item.id,
          quantity: ci.quantity,
          unitPrice: ci.unitPrice,
          discount: ci.discount ?? 0,
        })),
        items,
        defaultTaxRate,
        pricesIncludeVat: defaultPricesIncludeVat,
        invoiceDiscount: 0,
      }),
    [cart, items, defaultTaxRate, defaultPricesIncludeVat],
  );

  const cartSubtotal = round2(cart.reduce((sum, ci) => sum + (ci.unitPrice * ci.quantity), 0));
  const cartDiscount = round2(cart.reduce((sum, ci) => sum + (ci.discount ?? 0), 0));
  const pendingExtraChargeAmount = Number(extraChargeAmount) > 0 ? round2(Number(extraChargeAmount)) : 0;
  const effectiveExtraCharges = useMemo<ExtraCharge[]>(() => {
    if (pendingExtraChargeAmount <= 0) return extraCharges;
    return [
      ...extraCharges,
      {
        id: 'pending-extra-charge',
        description: extraChargeDesc.trim() || (isRTL ? 'رسوم إضافية' : 'Extra Charge'),
        amount: pendingExtraChargeAmount,
      },
    ];
  }, [extraCharges, extraChargeDesc, pendingExtraChargeAmount, isRTL]);
  const snapshotCharges = () => effectiveExtraCharges.map(charge =>
    charge.id === 'pending-extra-charge' ? { ...charge, id: generateId('ec') } : charge);
  const invalidCharge = !Number.isFinite(Number(extraChargeAmount)) || Number(extraChargeAmount) < 0;
  const extraChargesSum = round2(effectiveExtraCharges.reduce((sum, ec) => sum + (ec.amount ?? 0), 0));
  const cartTaxableAmount = taxResult.taxableAmount;
  const cartTaxAmount = taxResult.taxAmount;
  const cartTotal = round2(taxResult.totalInclTax + extraChargesSum);

  // الحساب السابق = رصيد العميل الحالي قبل أثر هذه الفاتورة (للعرض الإرشادي فقط ولا يدخل في صافي الفاتورة)
  const previousBalance = useMemo(() => {
    const cust = customers.find(c => c.id === selectedCustomer);
    let bal = cust?.balance ?? 0;
    if (editingInvoiceId) {
      const old = salesInvoices.find(s => s.id === editingInvoiceId);
      if (old && old.customerId === (selectedCustomer || null)) bal -= (old.total - old.paid);
    }
    return round2(bal);
  }, [customers, selectedCustomer, editingInvoiceId, salesInvoices]);

  const isFractionalItem = (item: Item) =>
    Boolean(state.data.sectorProfile?.showWeightScaleBarcode) ||
    ['kg', 'g', 'gram', 'kilogram', 'l', 'liter', 'ml', 'm', 'meter', 'كيلو', 'جرام', 'لتر', 'متر'].includes(
      (item.unit || '').trim().toLowerCase(),
    );

  // المستحق على الفاتورة الحالية فقط (معزول عن الحساب السابق)
  const grandTotalDue = cartTotal;

  // Derive automatic payment in the same render as the total, including rapid clicks and F9.
  const automatic = !editingInvoiceId && !amountPaidManuallyEdited;
  const automaticMethod = paymentMethod === 'credit' && !selectedCustomer ? 'cash' : paymentMethod;
  const amountPaid = !automatic ? enteredAmount
    : automaticMethod === 'credit' ? '0' : grandTotalDue > 0 ? String(grandTotalDue) : '';
  const splitTenders = automatic
    ? enteredTenders.map(tender => ({ ...tender, amount: tender.method === automaticMethod ? grandTotalDue : 0 }))
    : enteredTenders;

  useLayoutEffect(() => {
    if (!editingInvoiceId && !selectedCustomer && paymentMethod === 'credit') {
      setPaymentMethod('cash');
      setAmountPaidManuallyEdited(false);
      toast.info(isRTL ? 'العميل النقدي لا يقبل البيع الآجل — تم التحويل إلى الدفع النقدي.' : 'Walk-in customers cannot use credit — switched payment to cash.');
    }
  }, [selectedCustomer, paymentMethod, editingInvoiceId, isRTL]);

  const paymentSummary = computePosPaymentSummary({
    totalDue: grandTotalDue,
    paymentMethod,
    amountPaid,
    splitTenders,
  });
  const checkoutPayment = paymentSummary.paid;
  const change = paymentSummary.change;

  const allowNegStock = state.data.sectorProfile?.allowNegativeStock === true;

  const cartShortfalls = useMemo(() => {
    if (allowNegStock || !selectedWarehouseId) return [];
    const oldInv = editingInvoiceId ? salesInvoices.find(s => s.id === editingInvoiceId) : undefined;
    const releasedQty = new Map<string, number>();
    if (oldInv && (oldInv.lifecycleStatus || 'posted') === 'posted' && (oldInv.warehouseId || MAIN_WAREHOUSE_ID) === selectedWarehouseId) {
      oldInv.items.forEach(line => releasedQty.set(line.itemId, roundStock((releasedQty.get(line.itemId) || 0) + line.quantity)));
    }
    const neededByItem = new Map<string, { item: Item; needed: number }>();
    for (const ci of cart) {
      const prev = neededByItem.get(ci.item.id);
      neededByItem.set(ci.item.id, { item: ci.item, needed: roundStock((prev?.needed || 0) + ci.quantity) });
    }
    const list: Array<{ itemId: string; name: string; needed: number; available: number }> = [];
    for (const [itemId, { item, needed }] of neededByItem) {
      const liveItem = items.find(candidate => candidate.id === itemId) ?? item;
      const available = roundStock(itemWarehouseQty(liveItem, selectedWarehouseId) + (releasedQty.get(itemId) || 0));
      if (!liveItem.isActive || needed > available + 1e-6) {
        list.push({
          itemId,
          name: isRTL ? (liveItem.nameAr || liveItem.name) : (liveItem.name || liveItem.nameAr),
          needed,
          available: liveItem.isActive ? available : 0,
        });
      }
    }
    return list;
  }, [allowNegStock, cart, editingInvoiceId, isRTL, itemWarehouseQty, items, salesInvoices, selectedWarehouseId]);

  const addToCart = (item: Item) => {
    if (!can('sales', editingInvoiceId ? 'edit' : 'create')) {
      toast.error(isRTL
        ? 'ليست لديك صلاحية إنشاء أو تعديل فواتير البيع. دورك الحالي للعرض فقط.'
        : 'You do not have permission to create or edit sales invoices. Your role has view-only access.');
      return;
    }
    if (!selectedWarehouseId) {
      toast.error(isRTL ? 'لا يوجد مخزن مصرح به لتنفيذ البيع.' : 'No authorized warehouse is selected for this sale.');
      return;
    }
    const available = itemWarehouseQty(item, selectedWarehouseId);
    const existing = cart.find(ci => ci.item.id === item.id);
    if (existing) {
      const step = existing.unitFactor || 1;
      const nextQty = roundStock(existing.quantity + step);
      if (!allowNegStock && nextQty > available + 1e-6) {
        toast.warning(isRTL
          ? `المتوفر في ${selectedWarehouseLabel} من ${item.nameAr || item.name} هو ${available} فقط`
          : `Only ${available} in stock in ${selectedWarehouseLabel} for ${item.name}`);
        return;
      }
      setCart(cart.map(ci =>
        ci.item.id === item.id ? { ...ci, quantity: nextQty } : ci
      ));
    } else {
      if (!allowNegStock && available < 1 - 1e-6) {
        toast.warning(isRTL
          ? `الصنف ${item.nameAr || item.name} غير متوفر في ${selectedWarehouseLabel} (المتاح: ${available})`
          : `${item.name} is out of stock in ${selectedWarehouseLabel} (available: ${available})`);
        return;
      }
      setCartBranchId(activeBranchId);
      setCart([...cart, { item, quantity: 1, unitPrice: item.salePrice, discount: 0 }]);
    }
  };

  const handleBarcodeEnter = (code: string) => {
    const exact = activeItems.find(it =>
      it.barcode.toLowerCase() === code || (it.barcodes || []).some(b => b.toLowerCase() === code)
    );
    if (exact) {
      addToCart(exact);
      setSearchQuery('');
      setCurrentPage(1);
    } else {
      const existingInactiveOrEmpty = items.find(it =>
        it.isActive && (it.barcode.toLowerCase() === code || (it.barcodes || []).some(b => b.toLowerCase() === code))
      );
      if (existingInactiveOrEmpty) {
        toast.warning(isRTL
          ? `الصنف ${existingInactiveOrEmpty.nameAr || existingInactiveOrEmpty.name} غير متوفر في ${selectedWarehouseLabel || 'المخزن المختار'}`
          : `${existingInactiveOrEmpty.name} is not available in ${selectedWarehouseLabel || 'the selected warehouse'}`);
      }
    }
  };

  const updateQuantity = (itemId: string, delta: number) => {
    setCart(cart.map(ci => {
      if (ci.item.id === itemId) {
        const minQty = isFractionalItem(ci.item) ? 0.001 : 1;
        const newQty = Math.max(minQty, roundStock(ci.quantity + delta));
        const liveItem = items.find(candidate => candidate.id === ci.item.id) ?? ci.item;
        const available = itemWarehouseQty(liveItem, selectedWarehouseId);
        if (!allowNegStock && delta > 0 && newQty > available + 1e-6) {
          toast.warning(isRTL
            ? `لا توجد كمية إضافية متاحة في ${selectedWarehouseLabel} (${available})`
            : `Max available stock in ${selectedWarehouseLabel} is ${available}`);
          return ci;
        }
        const maxDisc = round2(ci.unitPrice * newQty);
        return { ...ci, quantity: newQty, discount: Math.min(ci.discount, maxDisc) };
      }
      return ci;
    }).filter(ci => ci.quantity > 0));
  };

  const setQuantity = (itemId: string, value: number) => {
    if (!Number.isFinite(value) || value <= 0) {
      toast.error(isRTL ? 'يجب أن تكون الكمية أكبر من صفر' : 'Quantity must be greater than zero');
      return;
    }
    const target = cart.find(ci => ci.item.id === itemId);
    if (!target) return;
    if (!isFractionalItem(target.item) && !Number.isInteger(value)) {
      toast.error(isRTL ? 'هذا الصنف يُباع بأعداد صحيحة فقط' : 'Quantity must be a whole number for this item');
      return;
    }
    const qty = isFractionalItem(target.item) ? roundStock(value) : Math.floor(value);
    const liveItem = items.find(candidate => candidate.id === target.item.id) ?? target.item;
    const available = itemWarehouseQty(liveItem, selectedWarehouseId);
    if (!allowNegStock && qty > available + 1e-6) {
      toast.error(isRTL
        ? `الكمية المتاحة في ${selectedWarehouseLabel} هي ${available} فقط`
        : `Requested quantity exceeds stock in ${selectedWarehouseLabel} (${available})`);
      return;
    }
    setCart(cart.map(ci => (ci.item.id === itemId ? { ...ci, quantity: qty, discount: Math.min(ci.discount, round2(ci.unitPrice * qty)) } : ci)));
  };

  // تعديل سعر البيع داخل الفاتورة فقط (لا يؤثر على سعر المنتج بالمخزون)
  const setPrice = (itemId: string, value: number) => {
    if (!Number.isFinite(value) || value < 0) {
      toast.error(isRTL ? 'لا يمكن أن يكون سعر البيع سالباً' : 'Unit price cannot be negative');
      return;
    }
    const price = round2(value);
    setCart(cart.map(ci => (ci.item.id === itemId ? { ...ci, unitPrice: price, discount: Math.min(ci.discount, round2(price * ci.quantity)) } : ci)));
  };

  const setDiscount = (itemId: string, value: number) => {
    if (!Number.isFinite(value) || value < 0) {
      toast.error(isRTL ? 'لا يمكن أن يكون الخصم سالباً' : 'Discount cannot be negative');
      return;
    }
    const target = cart.find(ci => ci.item.id === itemId);
    if (!target) return;
    const lineGross = round2(target.unitPrice * target.quantity);
    const requested = round2(Math.min(value, lineGross));
    const maxAllowed = managerApproval ? lineGross : round2(lineGross * (maxDiscountPct / 100));
    if (requested > maxAllowed + 0.001) {
      toast.warning(
        isRTL
          ? `الحد الأقصى لخصم الكاشير هو ${maxDiscountPct}%. يلزم اعتماد المدير للخصم الأعلى.`
          : `Cashier discount cap is ${maxDiscountPct}%. Manager approval required above this limit.`,
      );
      setCart(cart.map(ci => (ci.item.id === itemId ? { ...ci, discount: maxAllowed } : ci)));
      return;
    }
    setCart(cart.map(ci => (ci.item.id === itemId ? { ...ci, discount: requested } : ci)));
  };

  const handlePackUnitChange = (itemId: string, newFactor: number, nextQty: number) => {
    const row = cart.find(c => c.item.id === itemId);
    if (!row) return;
    const liveItem = items.find(candidate => candidate.id === itemId) ?? row.item;
    const available = itemWarehouseQty(liveItem, selectedWarehouseId);
    if (nextQty < 0) {
      const oldFactor = row.unitFactor || 1;
      const unitQty = Math.max(1, Math.round(row.quantity / oldFactor));
      const attempted = roundStock(unitQty * newFactor);
      toast.warning(isRTL
        ? `الكمية المطلوبة (${attempted}) تتجاوز المتاح في ${selectedWarehouseLabel} (${available})`
        : `Requested pack quantity (${attempted}) exceeds available stock in ${selectedWarehouseLabel} (${available})`);
      return;
    }
    setCart(cart.map(c => c.item.id === itemId ? { ...c, unitFactor: newFactor, quantity: nextQty } : c));
  };

  const removeFromCart = (itemId: string) => {
    setCart(cart.filter(ci => ci.item.id !== itemId));
  };

  const clearCart = () => {
    beginCheckout(checkoutGuard.current);
    setCart([]);
    setSelectedCustomer('');
    setPaymentMethod('cash');
    setLastInvoiceScope('global');
    setAmountPaid('');
    setAmountPaidManuallyEdited(false);
    setExtraCharges([]);
    setExtraChargeDesc('');
    setExtraChargeAmount('');
    setManagerApproval(null);
    setInvoiceDate('');
    setSplitTenders([{ method: 'cash', amount: 0 }, { method: 'card', amount: 0 }, { method: 'wallet', amount: 0 }, { method: 'credit', amount: 0 }]);
  };

  const cancelEdit = () => {
    setEditingInvoiceId(null);
    clearCart();
  };

  const handleVerifyManagerApproval = async () => {
    if (verifyingApproval) return;
    setApprovalError('');
    if (!approvalForm.email.trim() || !approvalForm.password) {
      setApprovalError(isRTL ? 'أدخل بريد وكلمة سر المدير أو المالك' : 'Enter manager or owner email and password');
      return;
    }
    setVerifyingApproval(true);
    try {
      const res = await verifyManagerOverride(approvalForm.email, approvalForm.password);
      if (!res.ok) {
        setApprovalError(isRTL ? 'بيانات الاعتماد غير صحيحة أو الحساب ليس مديراً/مالكاً' : 'Invalid credentials or insufficient role');
        return;
      }
      setManagerApproval({
        approverName: res.approverName,
        reason: approvalForm.reason.trim() || 'Discount override approved',
        approvedAt: new Date().toISOString(),
      });
      setShowApprovalModal(false);
      setApprovalForm({ email: '', password: '', reason: '' });
      toast.success(isRTL ? `تم اعتماد تجاوز الخصم بواسطة ${res.approverName}` : `Discount override approved by ${res.approverName}`);
    } finally {
      setVerifyingApproval(false);
    }
  };

  const handleCheckout = async (targetStatus: 'posted' | 'draft' = 'posted') => {
    if (!can('sales', editingInvoiceId ? 'edit' : 'create')) {
      toast.error(isRTL
        ? 'ليست لديك صلاحية إنشاء أو تعديل فواتير البيع. تواصل مع المالك لتحديث صلاحيات دورك.'
        : 'You do not have permission to create or edit sales invoices. Ask the owner to update your role permissions.');
      return;
    }
    if (cart.length === 0) return;
    if (!beginCheckout(checkoutGuard.current)) return;

    setCheckingOut(true);
    let accepted = false;
    try {
      accepted = !!await submitCheckout(targetStatus);
    } finally {
      if (!accepted) endCheckout(checkoutGuard.current);
      setCheckingOut(false);
    }
  };

  const submitCheckout = async (targetStatus: 'posted' | 'draft') => {
    const session = getStoreSession();
    const verification = await checkCheckoutVersion(user?.teamId ?? null);
    if (!mounted.current || getStoreSession() !== session || verification === 'session_changed') return;
    if (verification === 'conflict' || verification === 'stale') {
      toast.error(verification === 'conflict'
        ? (isRTL ? 'يوجد تعارض مزامنة. راجع شارة المزامنة قبل ترحيل البيع.' : 'Sync conflict. Review the sync badge before posting.')
        : (isRTL ? 'فيه نسخة أحدث وتعذّر تحميلها. السلة محفوظة على الشاشة. أعد المحاولة بعد الاتصال.' : 'A newer version could not be loaded. Your cart is unchanged. Reconnect and retry.'));
      return;
    }
    const current = getLatestData();
    const { items, salesInvoices, customers, treasuryAccounts } = current;
    if (activeBranchId !== current.activeBranchId || !can('sales', editingInvoiceId ? 'edit' : 'create')) {
      toast.error(isRTL ? 'تغيّر الفرع أو الصلاحيات. راجع السلة.' : 'Branch or permissions changed. Review the cart.');
      return;
    }
    if (!selectedWarehouseId || !hasWarehouseAccess(current, selectedWarehouseId, user, current.activeBranchId)) {
      toast.error(isRTL
        ? 'ليست لديك صلاحية البيع من المخزن المختار أو لم يعد نشطاً.'
        : 'Selected warehouse is unauthorized or no longer active.');
      return;
    }
    const liveWarehouse = (current.warehouses || []).find(w => w.id === selectedWarehouseId);
    const liveWarehouseLabel = liveWarehouse
      ? (isRTL ? (liveWarehouse.nameAr || liveWarehouse.name) : (liveWarehouse.name || liveWarehouse.nameAr))
      : selectedWarehouseId;

    // H5: Block 0.00 or negative invoices on posting
    if (targetStatus === 'posted' && grandTotalDue <= 0) {
      toast.error(isRTL ? 'لا يمكن ترحيل فاتورة بإجمالي صفر أو أقل.' : 'Cannot post an invoice with a zero total.');
      return;
    }

    // H5: Enforce role discount limit unless Manager/Owner approved
    if (!managerApproval && maxDiscountPct < 100) {
      const hasExcessDiscount = cart.some(ci => {
        const gross = round2(ci.unitPrice * ci.quantity);
        return ci.discount > round2(gross * (maxDiscountPct / 100)) + 0.01;
      });
      if (hasExcessDiscount) {
        toast.error(isRTL ? `يوجد خصم يتجاوز حد الكاشير (${maxDiscountPct}%). اطلب اعتماد المدير أولاً.` : `Discount exceeds cashier limit (${maxDiscountPct}%). Request manager approval.`);
        return;
      }
    }

    const rawEnteredPaid = amountPaid === '' ? 0 : Number(amountPaid);
    if (!Number.isFinite(rawEnteredPaid) || rawEnteredPaid < 0 || splitTenders.some(row => !Number.isFinite(row.amount) || row.amount < 0)) {
      toast.error(isRTL ? 'راجع مبالغ الدفع.' : 'Check payment amounts.');
      return;
    }
    const checkoutSummary = computePosPaymentSummary({
      totalDue: grandTotalDue,
      paymentMethod,
      amountPaid,
      splitTenders,
    });
    if (checkoutSummary.error === 'over-total') {
      toast.error(isRTL ? 'إجمالي الدفعات غير النقدية لا يجوز أن يتجاوز المستحق.' : 'Non-cash tenders cannot exceed the amount due.');
      return;
    }

    const cust = customers.find(c => c.id === selectedCustomer);
    if (selectedCustomer && !cust?.isActive) {
      toast.error(isRTL ? 'العميل غير متاح. راجع السلة.' : 'Customer unavailable. Review the cart.');
      return;
    }
    const customerName = cust?.name || t('sales.walkInCustomer');
    const oldInv = editingInvoiceId ? salesInvoices.find(s => s.id === editingInvoiceId) : undefined;
    if (editingInvoiceId && !oldInv) {
      toast.error(isRTL ? 'المسودة لم تعد موجودة. راجع الفواتير قبل المتابعة.' : 'Draft is no longer available. Check invoices before continuing.');
      return;
    }
    const previousInvoice = selectedCustomer
      ? [...salesInvoices]
        .filter(invoice => invoice.customerId === selectedCustomer && invoice.id !== editingInvoiceId && ((invoice.lifecycleStatus || 'posted') === 'posted') && getInvoiceEffectiveRemaining(current, invoice) > 0)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
      : undefined;

    {
      const stockNeeded = new Map<string, number>();
      cart.forEach(ci => stockNeeded.set(ci.item.id, roundStock((stockNeeded.get(ci.item.id) || 0) + ci.quantity)));
      const releasedQty = new Map<string, number>();
      if (oldInv && (oldInv.lifecycleStatus || 'posted') === 'posted' && (oldInv.warehouseId || MAIN_WAREHOUSE_ID) === selectedWarehouseId) {
        oldInv.items.forEach(line => releasedQty.set(line.itemId, roundStock((releasedQty.get(line.itemId) || 0) + line.quantity)));
      }
      for (const [itemId, needed] of stockNeeded) {
        const dbItem = items.find(candidate => candidate.id === itemId);
        const inTransit = dbItem ? getItemInTransitQuantity(current, dbItem.id) : 0;
        const whAvailable = dbItem ? getItemWarehouseQuantity(dbItem, selectedWarehouseId, inTransit) : 0;
        const available = roundStock(whAvailable + (releasedQty.get(itemId) || 0));
        if (!dbItem?.isActive || (current.sectorProfile?.allowNegativeStock !== true && needed > available + 1e-6)) {
          const product = dbItem ?? cart.find(line => line.item.id === itemId)?.item;
          const availableNow = dbItem?.isActive ? available : 0;
          toast.error(isRTL
            ? `${liveWarehouseLabel} · ${product?.nameAr || product?.name || itemId} · المطلوب ${needed} والمتاح ${availableNow}`
            : `Insufficient stock for ${product?.name || itemId} · ${liveWarehouseLabel} · requested ${needed}, available ${availableNow}`);
          return;
        }
      }
    }

    if (current !== state.data) {
      const tax = computeInvoiceTax({
        lines: cart.map(ci => ({ itemId: ci.item.id, quantity: ci.quantity, unitPrice: ci.unitPrice, discount: ci.discount })),
        items, defaultTaxRate: current.company.vatRate ?? 0.14,
        pricesIncludeVat: Boolean(current.company.pricesIncludeVat), invoiceDiscount: 0,
      });
      if (tax.taxAmount !== cartTaxAmount || round2(tax.totalInclTax + extraChargesSum) !== cartTotal
          || current.company.vatRate !== state.data.company.vatRate
          || current.company.pricesIncludeVat !== state.data.company.pricesIncludeVat
          || current.company.cashierMaxDiscountPercent !== state.data.company.cashierMaxDiscountPercent) {
        toast.error(isRTL ? 'تغيّرت إعدادات الفاتورة. راجع المبالغ وأعد التأكيد.' : 'Invoice settings changed. Check amounts and confirm again.');
        return;
      }
    }
    const previousBalance = round2((cust?.balance ?? 0) - (oldInv && oldInv.customerId === selectedCustomer ? oldInv.total - oldInv.paid : 0));
    const paid = checkoutSummary.paid;
    const remaining = checkoutSummary.remaining;
    const paymentStatus: 'paid' | 'partial' | 'unpaid' | 'credit' = checkoutSummary.paymentStatus;

    if (!selectedCustomer && remaining > 0) {
      toast.error(isRTL ? 'العميل النقدي يجب أن يسدد كامل الفاتورة — اختر عميلاً مسجلاً للبيع الآجل.' : 'Walk-in customers must pay in full. Select a customer for credit sales.');
      return;
    }

    if (remaining > 0 && cust && cust.creditLimit > 0) {
      const openDraftDebt = salesInvoices
        .filter(inv => inv.customerId === cust.id && inv.id !== editingInvoiceId && (inv.lifecycleStatus === 'draft' || inv.lifecycleStatus === 'approved'))
        .reduce((s, inv) => s + Math.max(0, round2(inv.total - inv.paid)), 0);
      if (round2(previousBalance + openDraftDebt + remaining) > cust.creditLimit) {
        toast.error(t('sales.creditLimitExceeded') || 'الرصيد المتبقي يتجاوز الحد الائتماني للعميل!');
        return;
      }
    }

    const lineItems = cart.map(ci => ({
      itemId: ci.item.id,
      itemName: isRTL ? ci.item.nameAr : ci.item.name,
      barcode: ci.item.barcode || undefined,
      unit: ci.unitName || ci.item.unit || undefined,
      quantity: ci.quantity,
      unitPrice: ci.unitPrice,
      discount: ci.discount,
      total: round2((ci.unitPrice * ci.quantity) - ci.discount),
    }));
    const nowObj = new Date();
    const now = nowObj.toISOString();
    const chosenDay = canEditInvoiceDate && invoiceDate ? invoiceDate : businessDay(current, now);
    let cashChangeToTrim = checkoutSummary.change;
    const tenders: TenderAllocation[] = [];
    for (const tender of splitTenders) {
      if (tender.method === 'credit' || tender.amount <= 0) continue;
      let netAmount = round2(tender.amount);
      if (tender.method === 'cash' && cashChangeToTrim > 0) {
        const trimmed = round2(Math.min(netAmount, cashChangeToTrim));
        netAmount = round2(netAmount - trimmed);
        cashChangeToTrim = round2(cashChangeToTrim - trimmed);
      }
      if (netAmount <= 0) continue;
      const accountType = tender.method === 'cash' ? 'safe' : tender.method === 'card' ? 'bank' : 'wallet';
      const account = treasuryAccounts.find(candidate => candidate.type === accountType && candidate.isActive && (!activeBranchId || !candidate.branchId || candidate.branchId === activeBranchId));
      if (!account || isTreasuryAccountLocked(current, account.id)) {
        toast.error(isRTL ? 'حساب الخزينة أو الوردية لهذا الدفع مغلق أو غير متاح.' : 'Treasury account or shift for this tender is locked or unavailable.');
        return;
      }
      tenders.push({ id: generateId('tnd'), accountId: account.id, accountName: account.name, method: tender.method, amount: netAmount, createdAt: now, createdBy: user?.name || 'System', createdById: user?.id });
    }
    if (paid > 0 && tenders.length === 0) {
      const accountType = paymentMethod === 'card' ? 'bank' : paymentMethod === 'wallet' ? 'wallet' : 'safe';
      const account = treasuryAccounts.find(candidate => candidate.type === accountType && candidate.isActive && (!activeBranchId || !candidate.branchId || candidate.branchId === activeBranchId));
      if (!account || isTreasuryAccountLocked(current, account.id)) {
        toast.error(isRTL ? 'لا يوجد حساب خزينة نشط ومفتوح لطريقة الدفع المختارة.' : 'No active unlocked treasury account exists for this payment method.');
        return;
      }
      const fallbackMethod = paymentMethod === 'credit' ? 'cash' : paymentMethod;
      tenders.push({ id: generateId('tnd'), accountId: account.id, accountName: account.name, method: fallbackMethod, amount: paid, createdAt: now, createdBy: user?.name || 'System', createdById: user?.id });
    }

    if (invalidCharge) {
      toast.error(isRTL ? 'الرسوم الإضافية لا يمكن أن تكون سالبة.' : 'Extra charge amount cannot be negative.');
      return;
    }
    if (targetStatus === 'posted' && current.marginPolicy && lineItems.some(line =>
      current.items.some(item => item.id === line.itemId && item.costRedacted))) {
      toast.error(isRTL ? 'يلزم التحقق من التكلفة لتطبيق سياسة هامش الربح. اطلب من مسؤول مخوّل ترحيل البيع.' :
        'Margin checks require verified costs. Ask an authorized manager to post this sale.');
      return;
    }
    const checkoutExtraCharges = snapshotCharges();

    if (editingInvoiceId && oldInv) {
      const updated: SaleInvoice = {
        ...oldInv,
        businessDate: chosenDay,
        warehouseId: selectedWarehouseId,
        customerId: selectedCustomer || null,
        customerName,
        items: lineItems,
        subtotal: cartSubtotal,
        discount: cartDiscount,
        taxRate: defaultTaxRate,
        taxableAmount: cartTaxableAmount,
        taxAmount: cartTaxAmount,
        pricesIncludeVat: defaultPricesIncludeVat,
        total: cartTotal,
        extraCharges: checkoutExtraCharges,
        paid,
        paidAtIssue: paid,
        tenderedAmount: checkoutSummary.tendered > 0 ? checkoutSummary.tendered : paid,
        changeAmount: checkoutSummary.change,
        remaining,
        previousBalance: selectedCustomer ? previousBalance : undefined,
        previousBalanceInvoiceRef: previousInvoice?.invoiceNumber,
        downPayment: paid,
        netAmount: remaining,
        paymentMethod,
        tenders,
        branchId: oldInv.branchId || activeBranchId,
        createdById: oldInv.createdById || user?.id,
        paymentStatus,
        updatedAt: new Date().toISOString(),
      };
      if (!tryCommit({ type: 'UPDATE_SALE', payload: updated })) {
        return;
      }
      const audit: AuditLogEntry = {
        id: generateId('audit'),
        action: 'sale.update',
        entityType: 'SaleInvoice',
        entityId: updated.id,
        description: `${t('sales.editInvoice')} #${updated.invoiceNumber}`,
        before: JSON.stringify(oldInv),
        after: JSON.stringify(updated),
        createdAt: new Date().toISOString(),
        createdBy: user?.name || 'System',
      };
      dispatch({ type: 'ADD_AUDIT_LOG', payload: audit });
      cancelEdit();
      setView('invoices');
      return true;
    }

    const nextInvoiceNumber = generateInvoiceNumber('INV', salesInvoices.map(i => i.invoiceNumber));
    const newInvoice: SaleInvoice = {
      id: generateId('sale'),
      warehouseId: selectedWarehouseId,
      invoiceNumber: nextInvoiceNumber,
      customerId: selectedCustomer || null,
      customerName,
      items: lineItems,
      subtotal: cartSubtotal,
      discount: cartDiscount,
      taxRate: defaultTaxRate,
      taxableAmount: cartTaxableAmount,
      taxAmount: cartTaxAmount,
      pricesIncludeVat: defaultPricesIncludeVat,
      total: cartTotal,
      extraCharges: checkoutExtraCharges,
      paid,
      paidAtIssue: paid,
      tenderedAmount: checkoutSummary.tendered > 0 ? checkoutSummary.tendered : paid,
      changeAmount: checkoutSummary.change,
      remaining,
      previousBalance: selectedCustomer ? previousBalance : undefined,
      previousBalanceInvoiceRef: previousInvoice?.invoiceNumber,
      downPayment: paid,
      netAmount: remaining,
      paymentMethod,
      tenders,
      branchId: activeBranchId,
      paymentStatus,
      lifecycleStatus: targetStatus,
      businessDate: chosenDay,
      ...(targetStatus === 'posted' ? { postedAt: now, postedBy: user?.name || 'System' } : {}),
      ...(managerApproval ? {
        managerApprovedBy: managerApproval.approverName,
        managerApprovalReason: managerApproval.reason,
        managerApprovedAt: managerApproval.approvedAt,
      } : {}),
      notes: '',
      createdAt: now,
      createdBy: user?.name || 'System',
      createdById: user?.id,
    };

    const write = await checkout(newInvoice);
    if (!mounted.current || session !== getStoreSession()) return;
    if (!write) {
      if (!readOnly && !mandatoryUpdateLock) {
        toast.error(isRTL ? 'لم تُسجّل العملية. راجع الصلاحيات والمخزون والأرصدة.' : 'Operation declined. Check permissions, stock and balances.');
      }
      return;
    }
    clearCart();
    const { invoice } = write;
    if (targetStatus === 'posted') {
      receiptId.current = invoice.id;
      setLastInvoice(invoice);
      setReceiptStatus(write.teamId ? 'pending' : 'local');
      setShowReceipt(true);
    } else {
      toast.info(isRTL ? 'حُفظت الفاتورة كمسودة على الجهاز دون أثر مالي.' : 'Draft saved on this device with no financial impact.');
    }
    if (verification === 'unverified') {
      toast.warning(isRTL ? 'تعذّر التحقق من السحابة. تم الحفظ على الجهاز في انتظار المزامنة.' : 'Cloud unavailable. Saved on this device pending sync.');
    }
    if (write.teamId) void write.cloud.then(outcome => {
      if (!mounted.current || write.session !== getStoreSession()) return;
      if (receiptId.current === invoice.id && outcome !== 'pending') setReceiptStatus(outcome);
      if (outcome === 'conflict') {
        toast.error(isRTL ? `الفاتورة ${invoice.invoiceNumber} محفوظة على الجهاز وتحتاج مراجعة تعارض المزامنة.`
          : `Invoice ${invoice.invoiceNumber} saved on this device. Review the sync conflict.`);
      }
    });
    return true;
  };

  const setSplitTenderAmounts = (next: PosSplitTender[]) => {
    setSplitTenders(next);
    const collected = next.filter(tender => tender.method !== 'credit' && tender.amount > 0);
    const firstMethod = collected[0]?.method;
    if (firstMethod) setPaymentMethod(firstMethod);
    const paid = collected.reduce((sum, tender) => sum + tender.amount, 0);
    setAmountPaidManuallyEdited(true);
    setAmountPaid(paid ? String(paid) : '');
  };

  const cartSnapshot = (id: string): SuspendedSale => ({
    id, savedAt: new Date().toISOString(), customerId: selectedCustomer,
    lines: cart.map(({ item, ...line }) => ({
      ...line, itemId: item.id,
      unitName: item.subUnits?.find(unit => unit.factor === line.unitFactor)?.name ?? item.unit,
    })),
    extraCharges: snapshotCharges(), paymentMethod, amountPaid, splitTenders,
    manualPayment: amountPaidManuallyEdited, invoiceDate,
    branchId: activeBranchId ?? null, warehouseId: selectedWarehouseId || undefined,
  });

  const suspendCurrentSale = () => {
    if (!can('sales', 'create')) {
      toast.error(isRTL
        ? 'ليست لديك صلاحية تعليق أو إنشاء فواتير البيع.'
        : 'You do not have permission to suspend or create sales invoices.');
      return;
    }
    if (!cart.length || editingInvoiceId) return;
    const suspended = cartSnapshot(generateId('suspended-sale'));
    if (invalidCharge || !validCartSnapshot(suspended)) {
      toast.error(isRTL ? 'راجع المبالغ قبل التعليق.' : 'Check amounts before suspending.');
      return;
    }
    if (!beginCheckout(checkoutGuard.current)) return;
    const next = [...suspendedSales, suspended];
    const writeResult = writeSuspendedSales(
      typeof window === 'undefined' ? undefined : window.localStorage,
      next,
      posSessionScope,
    );
    if (!writeResult.ok) {
      endCheckout(checkoutGuard.current);
      toast.error(isRTL ? 'تعذر حفظ الفاتورة المعلقة محليًا. لم يتم مسح السلة.' : 'Could not persist suspended sale locally. Cart was preserved.');
      return;
    }
    setSuspendedSales(next);
    clearCart();
    toast.success(isRTL ? 'تم تعليق الفاتورة محليًا.' : 'Sale suspended locally.');
  };

  const [restoreCompleted, setRestoreCompleted] = useState<{ id: string; update: boolean } | null>(null);
  const restoreCart = useCallback((saved: SuspendedSale, editing = false) => {
    const customer = customers.find(row => row.id === saved.customerId);
    const targetWh = saved.warehouseId || selectedWarehouseId;
    if (!validCartSnapshot(saved) || !can('sales', editing ? 'edit' : 'create')
        || (saved.branchId !== undefined && saved.branchId !== (activeBranchId ?? null))
        || !targetWh
        || !hasWarehouseAccess(state.data, targetWh, user, activeBranchId)
        || (saved.customerId && !customer?.isActive)
        || (saved.invoiceDate && saved.invoiceDate !== businessDay(state.data) && !canEditInvoiceDate)) {
      toast.error(isRTL ? 'راجع الفرع والمخزن والعميل والصلاحيات. احتفظنا بالسلة المحفوظة.' : 'Check branch, warehouse, customer and permissions. Saved cart retained.');
      return false;
    }
    const restored: PosCartItem[] = [];
    for (const { itemId, ...line } of saved.lines) {
      const item = items.find(candidate => candidate.id === itemId);
      const unitName = item?.subUnits?.find(unit => unit.factor === line.unitFactor)?.name ?? item?.unit;
      const availableInWh = item ? getItemWarehouseQuantity(item, targetWh, getItemInTransitQuantity(state.data, item.id)) : 0;
      if (!item?.isActive || (line.unitName && unitName !== line.unitName) || (!allowNegStock && line.quantity > availableInWh + 1e-6)
          || (line.unitFactor && line.unitFactor !== 1 && !item.subUnits?.some(unit => unit.factor === line.unitFactor))) {
        toast.error(isRTL ? 'صنف أو وحدة أو كمية غير متاحة في المخزن المختار. احتفظنا بالسلة.' : 'Product, pack or quantity unavailable in selected warehouse. Saved cart retained.');
        return false;
      }
      restored.push({ item, ...line });
    }
    const { tenders, manual } = restoredPayment(saved);
    setSelectedWarehouseId(targetWh);
    setCartBranchId(activeBranchId);
    setCart(restored);
    setManagerApproval(null);
    setSelectedCustomer(saved.customerId);
    setExtraCharges(saved.extraCharges);
    setExtraChargeDesc('');
    setExtraChargeAmount('');
    setInvoiceDate(saved.invoiceDate || '');
    setPaymentMethod(saved.paymentMethod);
    setAmountPaidManuallyEdited(manual);
    setAmountPaid(saved.amountPaid);
    setSplitTenders(tenders);
    return true;
  }, [activeBranchId, allowNegStock, can, canEditInvoiceDate, customers, isRTL, items, selectedWarehouseId, state.data, user]);

  const resumeSuspendedSale = (suspended: SuspendedSale) => {
    if (cart.length > 0 || checkoutGuard.current.busy) {
      toast.error(isRTL ? 'علّق أو أفرغ الفاتورة الحالية أولًا.' : 'Suspend or clear the current sale before resuming another one.');
      return;
    }
    if (!suspended.lines.length || !restoreCart(suspended)) return;
    setRestoreCompleted({ id: suspended.id, update: false });
  };

  // Delete the previous copy only after the restored form has rendered.
  useEffect(() => {
    if (!restoreCompleted) return;
    setRestoreCompleted(null);
    if (restoreCompleted.update) {
      void clearPreUpdatePosDraft(posSessionScope);
      toast.success(isRTL ? 'تمت استعادة مسودة الفاتورة المحفوظة قبل التحديث.' : 'Restored POS draft saved before the update.');
      return;
    }
    const remaining = readSuspendedSales(window.localStorage, posSessionScope).filter(sale => sale.id !== restoreCompleted.id);
    if (!writeSuspendedSales(window.localStorage, remaining, posSessionScope).ok) {
      toast.warning(isRTL ? 'استُعيدت السلة، وتعذّر حذف النسخة المعلقة. لا تكرر البيع.' : 'Cart restored but the suspended copy remains. Do not repeat the sale.');
      return;
    }
    setSuspendedSales(remaining);
    toast.success(isRTL ? 'تم استئناف الفاتورة.' : 'Sale resumed.');
  }, [restoreCompleted, isRTL, posSessionScope]);

  const snapshot = { cart, cartSnapshot, invalidCharge, editingInvoiceId, collectTargetInvoice, collectAmount, showCustomerModal, posSessionScope };
  const posSnapshotRef = useRef(snapshot);
  useLayoutEffect(() => { posSnapshotRef.current = snapshot; });

  useEffect(() => {
    setSuspendedSales(
      readSuspendedSales(typeof window === 'undefined' ? undefined : window.localStorage, posSessionScope),
    );
    preUpdateRestoredRef.current = false;
  }, [posSessionScope]);

  useEffect(() => {
    return registerPreUpdateWorkProvider('pos-sales', {
      inspect: () => {
        const snap = posSnapshotRef.current;
        const hasActiveCart = snap.cart.length > 0;
        const hasUnsavedForm = snap.showCustomerModal;
        const hasPendingCollection = Boolean(snap.collectTargetInvoice);
        return {
          hasOpenWork: hasActiveCart || hasUnsavedForm || hasPendingCollection,
          hasActiveCart,
          hasUnsavedForm,
          hasPendingCollection,
          checkoutBusy: checkoutGuard.current.busy,
          summaryKey: hasActiveCart ? 'updates.openWork.posCart' : hasPendingCollection ? 'updates.openWork.collection' : 'updates.openWork.form',
        };
      },
      saveDraft: async () => {
        const snap = posSnapshotRef.current;
        if (snap.cart.length === 0 && !snap.collectTargetInvoice) {
          return { ok: true };
        }
        if (snap.invalidCharge) return { ok: false, errorCode: 'invalid_pos_draft' };
        const draftId = generateId('preupd-pos');
        const draft: PreUpdatePosDraft = {
          ...snap.cartSnapshot(draftId),
          teamId: snap.posSessionScope.teamId ?? null,
          userId: snap.posSessionScope.userId ?? null,
          editingInvoiceId: snap.editingInvoiceId,
          collectTargetInvoiceId: snap.collectTargetInvoice?.id ?? null,
          collectAmount: snap.collectAmount,
        };
        const result = await savePreUpdatePosDraft(draft);
        if (!result.ok) {
          return { ok: false, errorCode: result.error };
        }
        return { ok: true, savedDraftId: draftId };
      },
    });
  }, []);

  useEffect(() => {
    if (preUpdateRestoredRef.current || cart.length > 0 || items.length === 0) return;
    let cancelled = false;
    void readPreUpdatePosDraft(posSessionScope).then(draft => {
      if (cancelled || !draft) return;
      preUpdateRestoredRef.current = true;
      const collect = salesInvoices.find(inv => inv.id === draft.collectTargetInvoiceId);
      if (draft.teamId !== posSessionScope.teamId || draft.userId !== posSessionScope.userId
          || (draft.editingInvoiceId && !salesInvoices.some(inv => inv.id === draft.editingInvoiceId))
          || (draft.collectTargetInvoiceId && !collect)) {
        toast.error(isRTL ? 'تعذّر استعادة المسودة. تم الاحتفاظ بها للمراجعة.' : 'Unable to restore draft. Kept for review.');
        return;
      }
      if (draft.lines.length && !restoreCart(draft, !!draft.editingInvoiceId)) return;
      setEditingInvoiceId(draft.editingInvoiceId ?? null);
      if (collect) {
        setCollectTargetInvoice(collect);
        setCollectAmount(draft.collectAmount || '');
      }
      setRestoreCompleted({ id: draft.id, update: true });
    });
    return () => { cancelled = true; };
  }, [items, salesInvoices, cart.length, posSessionScope, isRTL, restoreCart]);

  useLayoutEffect(() => {
    if (cart.length === 0) endCheckout(checkoutGuard.current);
  }, [cart.length]);

  useLayoutEffect(() => {
    if (checkingOut || view !== 'terminal' || showReceipt || showCustomerModal || showApprovalModal || viewInvoice || collectTargetInvoice) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        document.getElementById('pos-search-input')?.focus();
      } else if (e.key === 'F4') {
        e.preventDefault();
        document.getElementById('pos-amount-paid-input')?.focus();
      } else if (e.key === 'F9') {
        e.preventDefault();
        void handleCheckout();
      } else if (e.key === 'F8') {
        e.preventDefault();
        suspendCurrentSale();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  const startEditInvoice = (inv: SaleInvoice) => {
    const cartItems: PosCartItem[] = inv.items.map(li => {
      const found = items.find(i => i.id === li.itemId);
      const item: Item = found ?? {
        id: li.itemId, barcode: '', barcodes: [], subUnits: [], name: li.itemName, nameAr: li.itemName,
        categoryId: '', unit: '', purchasePrice: 0, salePrice: li.unitPrice,
        wholesalePrice: 0, stockQuantity: 0, minStockLevel: 0,
        description: '', isActive: true, createdAt: new Date().toISOString(),
      };
      return { item, quantity: li.quantity, unitPrice: li.unitPrice, discount: li.discount };
    });
    setCart(cartItems);
    setInvoiceDate(inv.businessDate || '');
    if (inv.warehouseId && hasWarehouseAccess(state.data, inv.warehouseId, user, activeBranchId)) {
      setSelectedWarehouseId(inv.warehouseId);
    }
    setSelectedCustomer(inv.customerId || '');
    setExtraCharges(inv.extraCharges || []);
    const pm = (['cash', 'card', 'wallet', 'credit'] as PaymentMethod[]).includes(inv.paymentMethod as PaymentMethod)
      ? (inv.paymentMethod as PaymentMethod) : 'credit';
    setPaymentMethod(pm);
    setAmountPaid(String(inv.paid || ''));
    const restoredSplit: PosSplitTender[] = ['cash', 'card', 'wallet', 'credit'].map(method => {
      const tenderSum = (inv.tenders || [])
        .filter(t => t.method === method)
        .reduce((sum, t) => sum + t.amount, 0);
      return {
        method: method as PosSplitTender['method'],
        amount: inv.tenders?.length ? round2(tenderSum) : (pm === method && method !== 'credit' ? round2(inv.paid || 0) : 0),
      };
    });
    setSplitTenders(restoredSplit);
    setEditingInvoiceId(inv.id);
    setView('terminal');
  };

  const handleCollectPayment = () => {
    if (!collectTargetInvoice || !collectAmount) return;
    const collectValue = round2(Number(collectAmount));
    if (collectValue <= 0) return;

    const effectiveRemaining = getInvoiceEffectiveRemaining(state.data, collectTargetInvoice);
    if (effectiveRemaining <= 0) {
      toast.info(isRTL ? 'تم سداد هذه الفاتورة بالكامل عبر الفاتورة أو سندات القبض.' : 'This invoice is already fully settled across invoices and vouchers.');
      return;
    }
    const cappedCollect = round2(Math.min(collectValue, effectiveRemaining));
    const dueTotal = collectTargetInvoice.total;
    const newPaid = round2(Math.min(collectTargetInvoice.paid + cappedCollect, dueTotal));
    const newRemaining = round2(Math.max(0, dueTotal - newPaid));
    const newPaymentStatus = newRemaining <= 0 ? 'paid' : 'partial';
    const method = collectTargetInvoice.paymentMethod === 'credit' ? 'cash' : collectTargetInvoice.paymentMethod;
    const accountType = method === 'cash' ? 'safe' : method === 'card' ? 'bank' : 'wallet';
    const account = treasuryAccounts.find(candidate => candidate.type === accountType && candidate.isActive && (!collectTargetInvoice.branchId || !candidate.branchId || candidate.branchId === collectTargetInvoice.branchId));
    if (!account || isTreasuryAccountLocked(state.data, account.id)) {
      toast.error(isRTL ? 'لا يوجد حساب خزينة نشط ومفتوح للتحصيل.' : 'No active unlocked treasury account exists for this collection.');
      return;
    }

    if (!tryCommit({
      type: 'UPDATE_SALE',
      payload: {
        ...collectTargetInvoice,
        paid: newPaid,
        remaining: newRemaining,
        paymentStatus: newPaymentStatus as 'paid' | 'partial' | 'unpaid' | 'credit',
        createdById: collectTargetInvoice.createdById || user?.id,
        tenders: [...(collectTargetInvoice.tenders || []), { id: generateId('tnd'), accountId: account.id, accountName: account.name, method, amount: round2(newPaid - collectTargetInvoice.paid), createdAt: new Date().toISOString(), createdBy: user?.name || 'System', createdById: user?.id }],
      },
    })) return;

    setCollectTargetInvoice(null);
    setCollectAmount('');
  };

  const advanceLifecycle = (invoice: SaleInvoice) => {
    const next = invoice.lifecycleStatus === 'draft' ? 'approved' : invoice.lifecycleStatus === 'approved' ? 'posted' : null;
    if (!next) return;
    if (next === 'posted' && state.data.invoiceDesign.sharePostedSales && can('sales', 'create')) {
      void checkout({
        ...invoice, lifecycleStatus: 'posted', postedAt: new Date().toISOString(), postedBy: user?.name || 'System',
      }, true).then(write => {
        if (!write && !readOnly && !mandatoryUpdateLock) toast.error(isRTL ? 'تعذّر ترحيل الفاتورة' : 'Could not post invoice');
      });
      return;
    }
    if (!tryCommit({
      type: 'UPDATE_SALE',
      payload: {
        ...invoice,
        createdById: invoice.createdById || user?.id,
        lifecycleStatus: next,
        ...(next === 'approved' ? { approvedAt: new Date().toISOString(), approvedBy: user?.name || 'System' } : { postedAt: new Date().toISOString(), postedBy: user?.name || 'System' }),
      },
    })) return;
  };

  const openAddCustomer = () => {
    setCustomerForm({ name: '', nameAr: '', phone: '', email: '', address: '', creditLimit: 0 });
    setShowCustomerModal(true);
  };

  const handleSaveCustomer = () => {
    if (!can('customers', 'create')) {
      toast.error(isRTL ? 'ليست لديك صلاحية إضافة عميل جديد.' : 'You do not have permission to create customers.');
      return;
    }
    if (!customerForm.name.trim()) {
      toast.error(isRTL ? 'أدخل اسم العميل' : 'Customer name is required');
      return;
    }
    if (!isValidPhone(customerForm.phone)) {
      toast.error(isRTL ? 'رقم الهاتف غير صالح' : 'Please enter a valid phone number');
      return;
    }
    if (!isValidEmail(customerForm.email)) {
      toast.error(isRTL ? 'صيغة البريد الإلكتروني غير صالحة' : 'Please enter a valid email address');
      return;
    }
    const customer: Customer = {
      id: generateId('cust'),
      name: customerForm.name.trim(),
      nameAr: customerForm.nameAr.trim() || customerForm.name.trim(),
      phone: customerForm.phone.trim(),
      email: customerForm.email.trim(),
      address: customerForm.address.trim(),
      creditLimit: Number(customerForm.creditLimit) || 0,
      balance: 0,
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    if (!tryCommit({ type: 'ADD_CUSTOMER', payload: customer })) return;
    setShowCustomerModal(false);
  };

  const invoicesPerPage = 10;
  const filteredInvoices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return branchSalesInvoices;
    return branchSalesInvoices.filter(i =>
      i.invoiceNumber.toLowerCase().includes(q) ||
      i.customerName?.toLowerCase().includes(q)
    );
  }, [branchSalesInvoices, searchQuery]);

  const totalPages = Math.ceil(filteredInvoices.length / invoicesPerPage);
  const paginatedInvoices = filteredInvoices.slice().reverse().slice((currentPage - 1) * invoicesPerPage, currentPage * invoicesPerPage);

  // ─── آخر فاتورة بيع مُرحّلة في النطاق المسموح (تستبعد المسودات والمعكوسة — §8.3) ───
  const lastSaleInvoice = useMemo(
    () =>
      selectLastPrintableSaleInvoice(branchSalesInvoices, {
        branchId: activeBranchId,
        customerId: selectedCustomer || null,
        scope: lastInvoiceScope,
      }),
    [branchSalesInvoices, activeBranchId, lastInvoiceScope, selectedCustomer],
  );

  const printLastInvoice = () => {
    if (!lastSaleInvoice) return;
    if (lastSaleInvoice.pdfShare) {
      setViewInvoice(lastSaleInvoice);
      return;
    }
    const cust = customers.find(c => c.id === lastSaleInvoice.customerId);
    const norm = buildUnifiedInvoiceModel(state.data, lastSaleInvoice, 'sale', {
      mode: 'original',
      party: cust,
      isRTL,
    });
    const html = buildInvoicePrintHtml(norm, state.data.company, state.data.invoiceDesign, 'sale', isRTL);
    printInvoice(html, {
      onSavePdf: async () => {
        const { downloadInvoicePdf } = await import('@/components/invoice/invoicePdf');
        await downloadInvoicePdf(norm, state.data.company, state.data.invoiceDesign, 'sale', isRTL);
      },
    });
  };

  const formatCurrency = (val: number) => `${val.toLocaleString(displayLocale(isRTL), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;

  return (
    <>
      {checkingOut && (
        <p role="status" className="fixed top-16 left-1/2 z-50 -translate-x-1/2 rounded-xl border border-border bg-card px-4 py-2 text-sm font-medium shadow-md">
          {isRTL ? 'جارٍ التحقق وحفظ الفاتورة…' : 'Checking and saving invoice…'}
        </p>
      )}
      <div className="space-y-4 pb-16" inert={checkingOut} aria-busy={checkingOut}>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3 flex-wrap">
            <div className="bg-surface-container-low rounded-xl border border-border p-1 inline-flex gap-1">
              {visibleTabs.map(v => (
                <button
                  key={v}
                  type="button"
                  onClick={() => { setView(v); setCurrentPage(1); }}
                  className={`px-4 py-2 rounded-[10px] text-sm font-medium transition-colors ${
                    view === v
                      ? 'bg-primary text-primary-foreground shadow-xs font-semibold'
                      : 'text-muted-foreground hover:text-foreground hover:bg-card/70'
                  }`}
                >
                  {t(`sales.${v}`)}
                </button>
              ))}
            </div>
            {!canCreateSale && !canEditSale && (
              <span
                data-testid="sales-view-only-badge"
                className="inline-flex items-center rounded-full border border-border bg-surface-container-low px-3 py-1 text-xs font-medium text-muted-foreground"
              >
                {isRTL ? 'عرض فقط — إنشاء الفواتير غير متاح لدورك' : 'View only — invoice creation restricted for your role'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={printLastInvoice}
              disabled={!lastSaleInvoice}
              title={lastSaleInvoice ? `${isRTL ? 'طباعة آخر فاتورة' : 'Print Last Invoice'}: ${lastSaleInvoice.invoiceNumber}` : ''}
              className="inline-flex items-center gap-1.5 h-10 px-3.5 border border-border bg-card rounded-[10px] text-sm font-medium text-foreground hover:bg-surface-container-low transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Printer size={15} />
              <span className="hidden sm:inline">{isRTL ? 'طباعة آخر فاتورة' : 'Print Last Invoice'}</span>
            </button>
            <select
              value={lastInvoiceScope}
              onChange={event => setLastInvoiceScope(event.target.value as 'global' | 'customer')}
              className="h-10 px-3 border border-border rounded-[10px] text-xs font-medium bg-card text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary"
              title={isRTL ? 'نطاق آخر فاتورة' : 'Last invoice scope'}
            >
              <option value="global">{isRTL ? 'آخر فاتورة بالنظام' : 'Latest system invoice'}</option>
              <option value="customer" disabled={!selectedCustomer}>{isRTL ? 'آخر فاتورة للعميل المختار' : 'Latest selected-customer invoice'}</option>
            </select>
          </div>
        </div>

        {view === 'terminal' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <PosProductCatalog
              isRTL={isRTL}
              searchQuery={searchQuery}
              onSearchChange={value => { setSearchQuery(value); setCurrentPage(1); }}
              onBarcodeEnter={handleBarcodeEnter}
              authorizedWarehouses={authorizedWarehouses}
              selectedWarehouseId={selectedWarehouseId}
              selectedWarehouseLabel={selectedWarehouseLabel}
              onSelectWarehouse={nextWhId => { setSelectedWarehouseId(nextWhId); setCurrentPage(1); }}
              paginatedProducts={paginatedProducts}
              totalFilteredCount={filteredProducts.length}
              currentPage={currentPage}
              productPages={productPages}
              onPageChange={setCurrentPage}
              itemWarehouseQty={itemWarehouseQty}
              onAddToCart={addToCart}
              formatCurrency={formatCurrency}
            />

            <PosCartPanel
              isRTL={isRTL}
              currencySymbol={state.data.company.currencySymbol}
              cart={cart}
              suspendedSales={suspendedSales}
              onResumeSuspended={resumeSuspendedSale}
              items={items}
              selectedWarehouseId={selectedWarehouseId}
              selectedWarehouseLabel={selectedWarehouseLabel}
              allowNegStock={allowNegStock}
              itemWarehouseQty={itemWarehouseQty}
              isFractionalItem={isFractionalItem}
              onUpdateQuantity={updateQuantity}
              onSetQuantity={setQuantity}
              onSetPrice={setPrice}
              onSetDiscount={setDiscount}
              onChangePackUnit={handlePackUnitChange}
              onRemoveFromCart={removeFromCart}
              canEditInvoiceDate={canEditInvoiceDate}
              maxBusinessDay={businessDay(state.data)}
              invoiceDate={invoiceDate}
              onInvoiceDateChange={setInvoiceDate}
              maxDiscountPct={maxDiscountPct}
              managerApproval={managerApproval}
              onOpenApprovalModal={() => { setApprovalError(''); setShowApprovalModal(true); }}
              selectedCustomer={selectedCustomer}
              onSelectCustomer={setSelectedCustomer}
              customers={customers}
              cartSubtotal={cartSubtotal}
              cartDiscount={cartDiscount}
              cartTaxAmount={cartTaxAmount}
              cartTaxableAmount={cartTaxableAmount}
              defaultTaxRate={defaultTaxRate}
              grandTotalDue={grandTotalDue}
              previousBalance={previousBalance}
              extraCharges={extraCharges}
              extraChargeDesc={extraChargeDesc}
              extraChargeAmount={extraChargeAmount}
              onExtraChargeDescChange={setExtraChargeDesc}
              onExtraChargeAmountChange={setExtraChargeAmount}
              onAddExtraCharge={() => {
                if (pendingExtraChargeAmount > 0 && !invalidCharge) {
                  setExtraCharges(snapshotCharges());
                  setExtraChargeDesc('');
                  setExtraChargeAmount('');
                }
              }}
              paymentMethod={paymentMethod}
              onSelectPaymentMethod={pm => {
                if (pm === 'credit' && !selectedCustomer) {
                  toast.error(isRTL ? 'اختر عميلاً مسجلاً للبيع الآجل' : 'Select a registered customer for credit sales');
                  return;
                }
                setPaymentMethod(pm);
                setAmountPaidManuallyEdited(false);
                setSplitTenders(splitTenders.map(tender => ({ ...tender, amount: tender.method === pm && pm !== 'credit' ? cartTotal : 0 })));
                setAmountPaid(pm === 'credit' ? '0' : (cartTotal > 0 ? String(cartTotal) : ''));
              }}
              amountPaid={amountPaid}
              onAmountPaidChange={nextValue => {
                const numeric = Math.max(0, Number(nextValue) || 0);
                setAmountPaidManuallyEdited(true);
                setAmountPaid(nextValue);
                setSplitTenders(splitTenders.map(tender => ({ ...tender, amount: tender.method === paymentMethod && paymentMethod !== 'credit' ? numeric : 0 })));
              }}
              change={change}
              checkoutPayment={checkoutPayment}
              paymentSummary={paymentSummary}
              splitTenders={splitTenders}
              onSplitTendersChange={setSplitTenderAmounts}
              cartShortfalls={cartShortfalls}
              editingInvoiceId={editingInvoiceId}
              canCreateSale={canCreateSale}
              canEditSale={canEditSale}
              onCheckout={targetStatus => void handleCheckout(targetStatus)}
              onCancelEdit={cancelEdit}
              onSuspend={suspendCurrentSale}
              onClearCart={clearCart}
              saveReadiness={saveReadiness}
              formatCurrency={formatCurrency}
            />
          </div>
        )}

        {view === 'invoices' && (
          <PosInvoicesTab
            isRTL={isRTL}
            appData={state.data}
            searchQuery={searchQuery}
            onSearchChange={val => { setSearchQuery(val); setCurrentPage(1); }}
            paginatedInvoices={paginatedInvoices}
            totalCount={filteredInvoices.length}
            currentPage={currentPage}
            totalPages={totalPages}
            onPageChange={setCurrentPage}
            canEditSales={can('sales', 'edit')}
            onCollect={inv => { setCollectTargetInvoice(inv); setCollectAmount(''); }}
            onEdit={startEditInvoice}
            onAdvanceLifecycle={advanceLifecycle}
            onView={setViewInvoice}
            formatCurrency={formatCurrency}
          />
        )}

        {view === 'customers' && (
          <PosCustomersTab
            isRTL={isRTL}
            customers={customers}
            canCreate={can('customers', 'create')}
            onAddCustomer={openAddCustomer}
            formatCurrency={formatCurrency}
          />
        )}

        {showReceipt && lastInvoice && (
          <PosReceiptModal
            isRTL={isRTL}
            invoice={lastInvoice}
            companyName={state.data.company.name}
            companyAddress={state.data.company.address}
            receiptStatus={receiptStatus}
            formatCurrency={formatCurrency}
            onPrintFull={() => { setShowReceipt(false); setViewInvoice(lastInvoice); }}
            onClose={() => setShowReceipt(false)}
          />
        )}

        {collectTargetInvoice && (
          <CollectPaymentModal
            isRTL={isRTL}
            appData={state.data}
            invoice={collectTargetInvoice}
            collectAmount={collectAmount}
            onCollectAmountChange={setCollectAmount}
            onSubmit={handleCollectPayment}
            onClose={() => { setCollectTargetInvoice(null); setCollectAmount(''); }}
            formatCurrency={formatCurrency}
          />
        )}

        {showApprovalModal && (
          <ManagerApprovalModal
            isRTL={isRTL}
            maxDiscountPct={maxDiscountPct}
            form={approvalForm}
            error={approvalError}
            verifying={verifyingApproval}
            onChange={setApprovalForm}
            onConfirm={() => void handleVerifyManagerApproval()}
            onClose={() => setShowApprovalModal(false)}
          />
        )}

        {viewInvoice && (
          <InvoiceView
            invoice={viewInvoice}
            type="sale"
            party={customers.find(c => c.id === viewInvoice.customerId)}
            onClose={() => setViewInvoice(null)}
          />
        )}

        {showCustomerModal && (
          <QuickAddCustomerModal
            isRTL={isRTL}
            form={customerForm}
            onChange={setCustomerForm}
            onSave={handleSaveCustomer}
            onClose={() => setShowCustomerModal(false)}
          />
        )}
      </div>
    </>
  );
}
