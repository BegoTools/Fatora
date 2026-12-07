import { useState, useMemo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, Search, Trash2, Printer, CreditCard, Banknote, Wallet, Receipt, ShoppingCart, Minus, ChevronRight, ChevronLeft, Eye, Package, ArrowLeftRight, DollarSign, X, Pencil } from 'lucide-react';
import { toast } from 'sonner';
import { printDocument } from '@/services/printDocument';

import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { generateId, generateInvoiceNumber, awaitLatestCloudSync, getKnownRemoteVersion, getRemoteTenantVersion, pullLatestFromCloud } from '@/db';
import { round2, computeInvoiceTax } from '@/services/tax';
import { getInvoiceEffectiveRemaining, getInvoiceVoucherAllocated, isTreasuryAccountLocked } from '@/services/treasuryControls';
import { verifyManagerOverride } from '@/services/auth';
import { isValidEmail, isValidPhone } from '@/lib/validation';
import { toLocalDateKey } from '@/services/reporting';
import type { Item, SaleInvoice, ExtraCharge, Customer, AuditLogEntry, TenderAllocation } from '@/types';
import { InvoiceView } from '@/components/invoice/InvoiceView';
import { buildInvoicePrintHtml } from '@/components/invoice/invoicePrint';
import { normalizeInvoice } from '@/components/invoice/invoiceModel';
import { POSShortcutGuide } from '@/components/pos/POSShortcutGuide';
import { SplitTenderPanel } from '@/components/pos/SplitTenderPanel';
import {
  beginCheckout,
  clearPreUpdatePosDraft,
  endCheckout,
  readPreUpdatePosDraft,
  readSuspendedSales,
  removeSuspendedSale,
  savePreUpdatePosDraft,
  validateSplitTender,
  writeSuspendedSales,
  type PosSessionScope,
  type PosSplitTender,
  type PreUpdatePosDraft,
  type SuspendedSale,
} from '@/components/pos/posSession';
import { registerPreUpdateWorkProvider } from '@/services/preUpdateGuard';

type POSView = 'terminal' | 'invoices' | 'customers';
type PaymentMethod = 'cash' | 'card' | 'wallet' | 'credit';

interface CartItem {
  item: Item;
  quantity: number;
  unitPrice: number;
  discount: number;
  unitFactor?: number;
  unitName?: string;
}

export function Sales() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch } = useApp();
  const { user, can, isOwner } = useAuth();
  const maxDiscountPct = (isOwner || user?.role === 'admin' || user?.role === 'manager' || can('settings', 'edit'))
    ? 100
    : Math.max(0, Math.min(100, Number(state.data.company.cashierMaxDiscountPercent ?? 10)));
  const canEditInvoiceDate = isOwner || can('sales', 'edit');
  const { items, salesInvoices, customers, treasuryAccounts, activeBranchId } = state.data;
  const branchSalesInvoices = useMemo(() => salesInvoices.filter(invoice => !activeBranchId || !invoice.branchId || invoice.branchId === activeBranchId), [salesInvoices, activeBranchId]);

  const [view, setView] = useState<POSView>('terminal');
  const [searchQuery, setSearchQuery] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [amountPaid, setAmountPaid] = useState('');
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
  const [invoiceDate, setInvoiceDate] = useState<string>(() => toLocalDateKey());
  const [managerApproval, setManagerApproval] = useState<{ approverName: string; reason: string; approvedAt: string } | null>(null);
  const [showApprovalModal, setShowApprovalModal] = useState(false);
  const [approvalForm, setApprovalForm] = useState({ email: '', password: '', reason: '' });
  const [approvalError, setApprovalError] = useState('');
  const [verifyingApproval, setVerifyingApproval] = useState(false);
  const [lastInvoiceScope, setLastInvoiceScope] = useState<'global' | 'customer'>('global');
  const [splitTenders, setSplitTenders] = useState<PosSplitTender[]>([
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
  const preUpdateRestoredRef = useRef(false);

  const itemsPerPage = 8;

  const activeItems = items.filter(i => i.isActive && i.stockQuantity > 0);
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

  useEffect(() => {
    if (editingInvoiceId) return;
    if (!selectedCustomer && paymentMethod === 'credit') {
      setPaymentMethod('cash');
      setAmountPaidManuallyEdited(false);
      toast.info(isRTL ? 'العميل النقدي لا يقبل البيع الآجل — تم التحويل إلى الدفع النقدي.' : 'Walk-in customers cannot use credit — switched payment to cash.');
      return;
    }
    if (amountPaidManuallyEdited) return;
    if (paymentMethod === 'credit' && selectedCustomer) {
      setAmountPaid('0');
      setSplitTenders(prev => prev.map(t => ({ ...t, amount: t.method === 'credit' ? grandTotalDue : 0 })));
      return;
    }
    setAmountPaid(grandTotalDue > 0 ? String(grandTotalDue) : '');
    setSplitTenders(prev => prev.map(t => ({ ...t, amount: t.method === paymentMethod ? grandTotalDue : 0 })));
  }, [grandTotalDue, selectedCustomer, paymentMethod, editingInvoiceId, amountPaidManuallyEdited, isRTL]);

  const paidAmount = Number(amountPaid) || 0;
  const checkoutPayment = paidAmount;
  const currentSplitSummary = validateSplitTender(splitTenders, grandTotalDue);
  const change = currentSplitSummary.change > 0
    ? currentSplitSummary.change
    : Math.max(0, round2(paidAmount - grandTotalDue));

  const allowNegStock = state.data.sectorProfile?.allowNegativeStock === true;

  const addToCart = (item: Item) => {
    const existing = cart.find(ci => ci.item.id === item.id);
    if (existing) {
      const nextQty = round2(existing.quantity + 1);
      if (!allowNegStock && nextQty > item.stockQuantity) {
        toast.warning(isRTL ? `المتوفر بالمخزون من ${item.nameAr} هو ${item.stockQuantity} فقط` : `Only ${item.stockQuantity} in stock for ${item.name}`);
        return;
      }
      setCart(cart.map(ci =>
        ci.item.id === item.id ? { ...ci, quantity: nextQty } : ci
      ));
    } else {
      setCart([...cart, { item, quantity: 1, unitPrice: item.salePrice, discount: 0 }]);
    }
  };

  const updateQuantity = (itemId: string, delta: number) => {
    setCart(cart.map(ci => {
      if (ci.item.id === itemId) {
        const minQty = isFractionalItem(ci.item) ? 0.01 : 1;
        const newQty = Math.max(minQty, round2(ci.quantity + delta));
        if (!allowNegStock && delta > 0 && newQty > ci.item.stockQuantity) {
          toast.warning(isRTL ? `لا توجد كمية إضافية متاحة (${ci.item.stockQuantity})` : `Max available stock is ${ci.item.stockQuantity}`);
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
    if (!allowNegStock && value > target.item.stockQuantity) {
      toast.error(isRTL ? `الكمية المتاحة بالمخزون هي ${target.item.stockQuantity} فقط` : `Requested quantity exceeds stock (${target.item.stockQuantity})`);
      return;
    }
    const qty = isFractionalItem(target.item) ? round2(value) : Math.floor(value);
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

  const removeFromCart = (itemId: string) => {
    setCart(cart.filter(ci => ci.item.id !== itemId));
  };

  const clearCart = () => {
    // Clearing/suspending is an operation too. Keep the previous cart from
    // being posted by a rapid F9/click before React commits this reset.
    beginCheckout(checkoutGuard.current);
    setCart([]);
    setAmountPaid('');
    setAmountPaidManuallyEdited(false);
    setExtraCharges([]);
    setExtraChargeDesc('');
    setExtraChargeAmount('');
    setManagerApproval(null);
    setInvoiceDate(toLocalDateKey());
    setSplitTenders([{ method: 'cash', amount: 0 }, { method: 'card', amount: 0 }, { method: 'wallet', amount: 0 }, { method: 'credit', amount: 0 }]);
  };

  const cancelEdit = () => {
    setEditingInvoiceId(null);
    clearCart();
    setSelectedCustomer('');
    setExtraCharges([]);
    setExtraChargeDesc('');
    setExtraChargeAmount('');
    setPaymentMethod('cash');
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
    if (cart.length === 0) return;
    if (!beginCheckout(checkoutGuard.current)) return;

    // H5: Block 0.00 or negative invoices on posting
    if (targetStatus === 'posted' && grandTotalDue <= 0) {
      toast.error(isRTL ? 'لا يمكن ترحيل فاتورة بإجمالي صفر أو أقل.' : 'Cannot post an invoice with a zero total.');
      endCheckout(checkoutGuard.current);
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
        endCheckout(checkoutGuard.current);
        return;
      }
    }

    const splitValidation = validateSplitTender(splitTenders, grandTotalDue);
    if (splitValidation.error === 'over-total') {
      toast.error(isRTL ? 'إجمالي الدفعات غير النقدية لا يجوز أن يتجاوز المستحق.' : 'Non-cash tenders cannot exceed the amount due.');
      endCheckout(checkoutGuard.current);
      return;
    }

    const cust = customers.find(c => c.id === selectedCustomer);
    const customerName = cust?.name || t('sales.walkInCustomer');
    const oldInv = editingInvoiceId ? salesInvoices.find(s => s.id === editingInvoiceId) : undefined;
    const previousInvoice = selectedCustomer
      ? [...salesInvoices]
        .filter(invoice => invoice.customerId === selectedCustomer && invoice.id !== editingInvoiceId && ((invoice.lifecycleStatus || 'posted') === 'posted') && getInvoiceEffectiveRemaining(state.data, invoice) > 0)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
      : undefined;

    if (state.data.sectorProfile?.allowNegativeStock !== true) {
      const stockNeeded = new Map<string, number>();
      cart.forEach(ci => stockNeeded.set(ci.item.id, round2((stockNeeded.get(ci.item.id) || 0) + ci.quantity)));
      const releasedQty = new Map<string, number>();
      if (oldInv && (oldInv.lifecycleStatus || 'posted') === 'posted') {
        oldInv.items.forEach(line => releasedQty.set(line.itemId, round2((releasedQty.get(line.itemId) || 0) + line.quantity)));
      }
      for (const [itemId, needed] of stockNeeded) {
        const dbItem = items.find(candidate => candidate.id === itemId);
        const available = round2((dbItem?.stockQuantity || 0) + (releasedQty.get(itemId) || 0));
        if (!dbItem || needed > available) {
          toast.error(isRTL ? `الكمية المتوفرة من ${dbItem?.nameAr || dbItem?.name || itemId} غير كافية.` : `Insufficient stock for ${dbItem?.name || itemId}.`);
          endCheckout(checkoutGuard.current);
          return;
        }
      }
    }

    const fallbackPaid = round2(Math.max(0, Math.min(paidAmount, grandTotalDue)));
    const paid = paymentMethod === 'credit' && splitValidation.tendered === 0
      ? 0
      : (splitValidation.tendered > 0 ? splitValidation.paid : fallbackPaid);
    const remaining = round2(grandTotalDue - paid);
    const paymentStatus: 'paid' | 'partial' | 'unpaid' | 'credit' =
      remaining <= 0 ? 'paid' : paid > 0 ? 'partial' : 'credit';

    if (!selectedCustomer && remaining > 0) {
      toast.error(isRTL ? 'العميل النقدي يجب أن يسدد كامل الفاتورة — اختر عميلاً مسجلاً للبيع الآجل.' : 'Walk-in customers must pay in full. Select a customer for credit sales.');
      endCheckout(checkoutGuard.current);
      return;
    }

    if (remaining > 0 && cust && cust.creditLimit > 0) {
      const openDraftDebt = salesInvoices
        .filter(inv => inv.customerId === cust.id && inv.id !== editingInvoiceId && (inv.lifecycleStatus === 'draft' || inv.lifecycleStatus === 'approved'))
        .reduce((s, inv) => s + Math.max(0, round2(inv.total - inv.paid)), 0);
      if (round2(previousBalance + openDraftDebt + remaining) > cust.creditLimit) {
        toast.error(t('sales.creditLimitExceeded') || 'الرصيد المتبقي يتجاوز الحد الائتماني للعميل!');
        endCheckout(checkoutGuard.current);
        return;
      }
    }

    const lineItems = cart.map(ci => ({
      itemId: ci.item.id,
      itemName: isRTL ? ci.item.nameAr : ci.item.name,
      quantity: ci.quantity,
      unitPrice: ci.unitPrice,
      discount: ci.discount,
      total: round2((ci.unitPrice * ci.quantity) - ci.discount),
    }));
    const nowObj = new Date();
    const chosenDay = invoiceDate && /^\d{4}-\d{2}-\d{2}$/.test(invoiceDate) ? invoiceDate : toLocalDateKey(nowObj);
    const now = chosenDay === toLocalDateKey(nowObj)
      ? nowObj.toISOString()
      : `${chosenDay}T${nowObj.toISOString().slice(11)}`;
    let cashChangeToTrim = splitValidation.change;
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
      if (!account || isTreasuryAccountLocked(state.data, account.id)) {
        toast.error(isRTL ? 'حساب الخزينة أو الوردية لهذا الدفع مغلق أو غير متاح.' : 'Treasury account or shift for this tender is locked or unavailable.');
        endCheckout(checkoutGuard.current);
        return;
      }
      tenders.push({ id: generateId('tnd'), accountId: account.id, accountName: account.name, method: tender.method, amount: netAmount, createdAt: now, createdBy: user?.name || 'System', createdById: user?.id });
    }
    if (paid > 0 && tenders.length === 0) {
      const accountType = paymentMethod === 'card' ? 'bank' : paymentMethod === 'wallet' ? 'wallet' : 'safe';
      const account = treasuryAccounts.find(candidate => candidate.type === accountType && candidate.isActive && (!activeBranchId || !candidate.branchId || candidate.branchId === activeBranchId));
      if (!account || isTreasuryAccountLocked(state.data, account.id)) {
        toast.error(isRTL ? 'لا يوجد حساب خزينة نشط ومفتوح لطريقة الدفع المختارة.' : 'No active unlocked treasury account exists for this payment method.');
        endCheckout(checkoutGuard.current);
        return;
      }
      const fallbackMethod = paymentMethod === 'credit' ? 'cash' : paymentMethod;
      tenders.push({ id: generateId('tnd'), accountId: account.id, accountName: account.name, method: fallbackMethod, amount: paid, createdAt: now, createdBy: user?.name || 'System', createdById: user?.id });
    }

    if (Number(extraChargeAmount) < 0) {
      toast.error(isRTL ? 'الرسوم الإضافية لا يمكن أن تكون سالبة.' : 'Extra charge amount cannot be negative.');
      endCheckout(checkoutGuard.current);
      return;
    }
    const checkoutExtraCharges: ExtraCharge[] = pendingExtraChargeAmount > 0
      ? [
          ...extraCharges,
          {
            id: generateId('ec'),
            description: extraChargeDesc.trim() || (isRTL ? 'رسوم إضافية' : 'Extra Charge'),
            amount: pendingExtraChargeAmount,
          },
        ]
      : extraCharges;

    if (editingInvoiceId && oldInv) {
      const updated: SaleInvoice = {
        ...oldInv,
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
        remaining,
        previousBalance,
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
      dispatch({ type: 'UPDATE_SALE', payload: updated });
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
      return;
    }

    // C1: Check remote cloud version before numbering & committing to catch concurrent registers early
    let activeSalesList = salesInvoices;
    if (user?.teamId && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      const remoteVer = await getRemoteTenantVersion(user.teamId);
      const localVer = getKnownRemoteVersion();
      if (remoteVer !== null && localVer !== null && remoteVer > localVer) {
        const pullRes = await pullLatestFromCloud(user.teamId);
        if (pullRes.status === 'updated') {
          activeSalesList = pullRes.state.salesInvoices || salesInvoices;
        } else if (pullRes.status === 'conflict') {
          toast.error(isRTL ? 'تم تعديل البيانات من جهاز آخر — اضغط شارة المزامنة لإعادة ترحيل مبيعاتك بأرقام جديدة.' : 'Another register saved concurrently — click the sync badge to merge your sales safely.');
          endCheckout(checkoutGuard.current);
          return;
        }
      }
    }

    const nextInvoiceNumber = generateInvoiceNumber('INV', activeSalesList.map(i => i.invoiceNumber));
    const newInvoice: SaleInvoice = {
      id: generateId('sale'),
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
      remaining,
      previousBalance,
      previousBalanceInvoiceRef: previousInvoice?.invoiceNumber,
      downPayment: paid,
      netAmount: remaining,
      paymentMethod,
      tenders,
      branchId: activeBranchId,
      paymentStatus,
      lifecycleStatus: targetStatus,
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

    dispatch({ type: 'ADD_SALE', payload: newInvoice });
    // Flush reducer-computed state & check cloud optimistic lock if signed in
    const saveOutcome = await awaitLatestCloudSync();
    if (saveOutcome.conflict) {
      toast.error(isRTL ? 'تم الحفظ من جهاز آخر في نفس اللحظة! الفاتورة محفوظة محليًا — اضغط شارة المزامنة لإعادة ترحيلها برقم جديد.' : 'Another register saved simultaneously! Click the sync badge to re-post with a new invoice number.');
    } else if (!saveOutcome.cloudOk) {
      toast.warning(isRTL ? 'تم حفظ الفاتورة محليًا وهي في انتظار المزامنة السحابية.' : 'Invoice saved locally; pending cloud sync.');
    } else if (targetStatus === 'posted') {
      toast.success(isRTL ? 'تم ترحيل الفاتورة ومزامنتها سحابيًا بنجاح.' : 'Invoice posted and synced to cloud.');
    } else {
      toast.info(isRTL ? 'حُفظت الفاتورة كمسودة دون أثر مالي حتى يتم اعتمادها وترحيلها.' : 'Invoice saved as a draft with no financial impact until approved and posted.');
    }
    if (targetStatus === 'posted') {
      setLastInvoice(newInvoice);
      setShowReceipt(true);
    }
    clearCart();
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

  const suspendCurrentSale = () => {
    if (cart.length === 0) return;
    if (!beginCheckout(checkoutGuard.current)) return;
    const suspended: SuspendedSale = {
      id: generateId('suspended-sale'), savedAt: new Date().toISOString(), customerId: selectedCustomer,
      lines: cart.map(line => ({ itemId: line.item.id, quantity: line.quantity, unitPrice: line.unitPrice, discount: line.discount })),
      extraCharges, paymentMethod, amountPaid, splitTenders,
    };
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
    setSelectedCustomer('');
    toast.success(isRTL ? 'تم تعليق الفاتورة محليًا.' : 'Sale suspended locally.');
  };

  const resumeSuspendedSale = (suspended: SuspendedSale) => {
    if (cart.length > 0) {
      toast.error(isRTL ? 'علّق أو أفرغ الفاتورة الحالية أولًا.' : 'Suspend or clear the current sale before resuming another one.');
      return;
    }
    const restored = suspended.lines.flatMap(line => {
      const item = items.find(candidate => candidate.id === line.itemId);
      return item ? [{ item, quantity: line.quantity, unitPrice: line.unitPrice, discount: line.discount }] : [];
    });
    if (restored.length !== suspended.lines.length) {
      toast.error(isRTL ? 'تعذر استئناف الفاتورة لأن صنفًا لم يعد موجودًا.' : 'Cannot resume: one or more products are no longer available.');
      return;
    }
    setCart(restored);
    setSelectedCustomer(suspended.customerId);
    setExtraCharges(suspended.extraCharges);
    setPaymentMethod(suspended.paymentMethod);
    setAmountPaid(suspended.amountPaid);
    setSplitTenders(
      suspended.splitTenders?.length
        ? suspended.splitTenders
        : [
            { method: 'cash', amount: suspended.paymentMethod === 'cash' ? Number(suspended.amountPaid) || 0 : 0 },
            { method: 'card', amount: suspended.paymentMethod === 'card' ? Number(suspended.amountPaid) || 0 : 0 },
            { method: 'wallet', amount: suspended.paymentMethod === 'wallet' ? Number(suspended.amountPaid) || 0 : 0 },
            { method: 'credit', amount: 0 },
          ],
    );
    setSuspendedSales(
      removeSuspendedSale(
        typeof window === 'undefined' ? undefined : window.localStorage,
        suspended.id,
        posSessionScope,
      ),
    );
    toast.success(isRTL ? 'تم استئناف الفاتورة.' : 'Sale resumed.');
  };

  const posSnapshotRef = useRef({
    cart,
    selectedCustomer,
    extraCharges,
    paymentMethod,
    amountPaid,
    splitTenders,
    editingInvoiceId,
    collectTargetInvoice,
    collectAmount,
    showCustomerModal,
    posSessionScope,
  });
  useEffect(() => {
    posSnapshotRef.current = {
      cart,
      selectedCustomer,
      extraCharges,
      paymentMethod,
      amountPaid,
      splitTenders,
      editingInvoiceId,
      collectTargetInvoice,
      collectAmount,
      showCustomerModal,
      posSessionScope,
    };
  });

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
        const draftId = generateId('preupd-pos');
        const draft: PreUpdatePosDraft = {
          id: draftId,
          savedAt: new Date().toISOString(),
          teamId: snap.posSessionScope.teamId ?? null,
          userId: snap.posSessionScope.userId ?? null,
          customerId: snap.selectedCustomer,
          lines: snap.cart.map(line => ({
            itemId: line.item.id,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            discount: line.discount,
          })),
          extraCharges: snap.extraCharges,
          paymentMethod: snap.paymentMethod,
          amountPaid: snap.amountPaid,
          splitTenders: snap.splitTenders,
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
      if (draft.lines.length > 0) {
        const restoredLines: CartItem[] = draft.lines.map(line => {
          const found = items.find(candidate => candidate.id === line.itemId);
          const fallbackItem: Item = found ?? {
            id: line.itemId,
            barcode: '',
            barcodes: [],
            subUnits: [],
            name: line.itemId,
            nameAr: line.itemId,
            categoryId: '',
            unit: '',
            purchasePrice: 0,
            salePrice: line.unitPrice,
            wholesalePrice: 0,
            stockQuantity: 0,
            minStockLevel: 0,
            description: '',
            isActive: true,
            createdAt: draft.savedAt,
          };
          return {
            item: fallbackItem,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            discount: line.discount,
          };
        });
        setCart(restoredLines);
      }
      setSelectedCustomer(draft.customerId || '');
      setExtraCharges(draft.extraCharges || []);
      setPaymentMethod(draft.paymentMethod || 'cash');
      setAmountPaid(draft.amountPaid || '');
      if (draft.splitTenders?.length) {
        setSplitTenders(draft.splitTenders);
      }
      if (draft.editingInvoiceId) {
        setEditingInvoiceId(draft.editingInvoiceId);
      }
      if (draft.collectTargetInvoiceId) {
        const target = salesInvoices.find(inv => inv.id === draft.collectTargetInvoiceId) ?? null;
        if (target) {
          setCollectTargetInvoice(target);
          setCollectAmount(draft.collectAmount || '');
        }
      }
      void clearPreUpdatePosDraft(posSessionScope);
      toast.success(isRTL ? 'تمت استعادة مسودة الفاتورة المحفوظة قبل التحديث.' : 'Restored POS draft saved before the update.');
    });
    return () => { cancelled = true; };
  }, [items, salesInvoices, cart.length, posSessionScope, isRTL]);

  useEffect(() => {
    // Keep the checkout lock through React's next render. Releasing it in the
    // click handler left a small window where a second F9/click still saw the
    // previous cart and could submit it a second time.
    if (cart.length === 0) endCheckout(checkoutGuard.current);
  }, [cart.length]);

  useEffect(() => {
    if (view !== 'terminal') return;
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, cart, selectedCustomer, amountPaid, paymentMethod, extraCharges, editingInvoiceId, splitTenders]);

  const startEditInvoice = (inv: SaleInvoice) => {
    const cartItems: CartItem[] = inv.items.map(li => {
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

    dispatch({
      type: 'UPDATE_SALE',
      payload: {
        ...collectTargetInvoice,
        paid: newPaid,
        remaining: newRemaining,
        paymentStatus: newPaymentStatus as 'paid' | 'partial' | 'unpaid' | 'credit',
        createdById: collectTargetInvoice.createdById || user?.id,
        tenders: [...(collectTargetInvoice.tenders || []), { id: generateId('tnd'), accountId: account.id, accountName: account.name, method, amount: round2(newPaid - collectTargetInvoice.paid), createdAt: new Date().toISOString(), createdBy: user?.name || 'System', createdById: user?.id }],
      },
    });

    setCollectTargetInvoice(null);
    setCollectAmount('');
  };

  const advanceLifecycle = (invoice: SaleInvoice) => {
    const next = invoice.lifecycleStatus === 'draft' ? 'approved' : invoice.lifecycleStatus === 'approved' ? 'posted' : null;
    if (!next) return;
    dispatch({
      type: 'UPDATE_SALE',
      payload: {
        ...invoice,
        createdById: invoice.createdById || user?.id,
        lifecycleStatus: next,
        ...(next === 'approved' ? { approvedAt: new Date().toISOString(), approvedBy: user?.name || 'System' } : { postedAt: new Date().toISOString(), postedBy: user?.name || 'System' }),
      },
    });
  };

  const openAddCustomer = () => {
    setCustomerForm({ name: '', nameAr: '', phone: '', email: '', address: '', creditLimit: 0 });
    setShowCustomerModal(true);
  };

  const handleSaveCustomer = () => {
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
    dispatch({ type: 'ADD_CUSTOMER', payload: customer });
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

  // ─── آخر فاتورة بيع في النظام (لزر طباعة آخر فاتورة) ───
  const lastSaleInvoice = useMemo(() => {
    const scoped = lastInvoiceScope === 'customer' && selectedCustomer
      ? branchSalesInvoices.filter(invoice => invoice.customerId === selectedCustomer)
      : branchSalesInvoices;
    if (scoped.length === 0) return null;
    return [...scoped].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  }, [branchSalesInvoices, lastInvoiceScope, selectedCustomer]);

  const printLastInvoice = () => {
    if (!lastSaleInvoice) return;
    const cust = customers.find(c => c.id === lastSaleInvoice.customerId);
    const norm = normalizeInvoice(
      lastSaleInvoice,
      cust,
      lastSaleInvoice.previousBalance,
      { ownerName1: state.data.company.ownerName1, ownerName2: state.data.company.ownerName2 },
      state.data.items,
      {
        returns: state.data.returns,
        exchanges: state.data.exchanges,
        paymentAllocations: state.data.paymentAllocations,
      },
    );
    const html = buildInvoicePrintHtml(norm, state.data.company, state.data.invoiceDesign, 'sale', isRTL);
    printDocument(html);
  };

  const formatCurrency = (val: number) => `${val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;

  return (
    <div className="space-y-4">
      <div className={`flex items-center gap-3 flex-wrap ${isRTL ? 'flex-row-reverse' : ''}`}>
        <div className={`bg-card rounded-xl border border-border p-1 inline-flex ${isRTL ? 'flex-row-reverse' : ''}`}>
          {(['terminal', 'invoices', 'customers'] as POSView[]).map(v => (
            <button
              key={v}
              onClick={() => setView(v)}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${view === v ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'
                }`}
            >
              {t(`sales.${v}`)}
            </button>
          ))}
        </div>
        {/* ── زر طباعة آخر فاتورة ── */}
        <button
          onClick={printLastInvoice}
          disabled={!lastSaleInvoice}
          title={lastSaleInvoice ? `${isRTL ? 'طباعة آخر فاتورة' : 'Print Last Invoice'}: ${lastSaleInvoice.invoiceNumber}` : ''}
          className="flex items-center gap-1.5 px-3 py-2 border border-border rounded-lg text-sm text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Printer size={14} />
          <span className="hidden sm:inline">{isRTL ? 'طباعة آخر فاتورة' : 'Print Last Invoice'}</span>
        </button>
        <select
          value={lastInvoiceScope}
          onChange={event => setLastInvoiceScope(event.target.value as 'global' | 'customer')}
          className="px-2 py-2 border border-border rounded-lg text-xs bg-card text-muted-foreground"
          title={isRTL ? 'نطاق آخر فاتورة' : 'Last invoice scope'}
        >
          <option value="global">{isRTL ? 'آخر فاتورة بالنظام' : 'Latest system invoice'}</option>
          <option value="customer" disabled={!selectedCustomer}>{isRTL ? 'آخر فاتورة للعميل المختار' : 'Latest selected-customer invoice'}</option>
        </select>
      </div>

      {view === 'terminal' && (
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
          <div className="lg:col-span-3 space-y-4">
            <POSShortcutGuide isRTL={isRTL} />
            <div className="bg-card rounded-xl border border-border p-4">
              <div className="relative">
                <Search className={`absolute top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground/60 ${isRTL ? 'right-3' : 'left-3'}`} />
                <input
                  id="pos-search-input"
                  type="text"
                  value={searchQuery}
                  onChange={e => { setSearchQuery(e.target.value); setCurrentPage(1); }}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      const code = searchQuery.trim().toLowerCase();
                      if (!code) return;
                      const exact = activeItems.find(it =>
                        it.barcode.toLowerCase() === code || (it.barcodes || []).some(b => b.toLowerCase() === code)
                      );
                      if (exact) {
                        e.preventDefault();
                        addToCart(exact);
                        setSearchQuery('');
                        setCurrentPage(1);
                      }
                    }
                  }}
                  placeholder={`${t('sales.productSearch')} (F2)`}
                  className={`w-full ${isRTL ? 'pr-9 pl-3' : 'pl-9 pr-3'} py-2.5 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent bg-card text-foreground`}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {paginatedProducts.map(item => (
                <button
                  key={item.id}
                  onClick={() => addToCart(item)}
                  className="bg-card rounded-xl border border-border p-3 hover:shadow-md hover:border-primary transition-all active:scale-95 text-left"
                >
                  <div className="w-full h-20 bg-muted/30 rounded-lg mb-2 flex items-center justify-center overflow-hidden">
                    {item.image ? (
                      <img
                        src={item.image}
                        alt={isRTL ? item.nameAr || item.name : item.name}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Package size={28} className="text-muted-foreground/60" />
                    )}
                  </div>
                  <p className="text-xs font-medium text-foreground truncate">{isRTL ? item.nameAr : item.name}</p>
                  <p className="text-xs text-muted-foreground/60 truncate">{item.barcode}</p>
                  <p className="text-sm font-bold text-primary font-mono mt-1">{formatCurrency(item.salePrice)}</p>
                  <p className="text-[10px] text-muted-foreground/60">{t('common.stock')}: {item.stockQuantity}</p>
                </button>
              ))}
            </div>

            {productPages > 1 && (
              <div className={`flex items-center justify-center gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1} className="p-1 rounded hover:bg-accent disabled:opacity-30">
                  {isRTL ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
                </button>
                <span className="text-xs text-muted-foreground">{currentPage} / {productPages}</span>
                <button onClick={() => setCurrentPage(p => Math.min(productPages, p + 1))} disabled={currentPage === productPages} className="p-1 rounded hover:bg-accent disabled:opacity-30">
                  {isRTL ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
                </button>
              </div>
            )}
          </div>

          <div className="lg:col-span-2 bg-card rounded-xl border border-border flex flex-col h-fit sticky top-20">
            <div className={`p-4 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="font-semibold text-foreground flex items-center gap-2">
                <ShoppingCart size={18} /> {t('sales.cart')}
              </h3>
              <span className="text-xs text-muted-foreground">{cart.length} {t('common.items')}</span>
            </div>

            <div className="flex-1 max-h-80 overflow-y-auto p-4 space-y-3">
              {cart.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground/60">
                  <ShoppingCart size={40} className="mx-auto mb-2 opacity-30" />
                  <p className="text-sm">{t('sales.cart')} {t('common.empty')}</p>
                </div>
              ) : (
                cart.map(ci => (
                  <div key={ci.item.id} className={`flex items-center gap-3 p-2 rounded-lg bg-muted/30 ${isRTL ? 'flex-row-reverse' : ''}`}>
                    {ci.item.image ? (
                      <img
                        src={ci.item.image}
                        alt={isRTL ? ci.item.nameAr || ci.item.name : ci.item.name}
                        className="w-10 h-10 rounded-lg object-cover border border-border flex-shrink-0"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-lg bg-muted/60 border border-border flex items-center justify-center flex-shrink-0">
                        <Package size={16} className="text-muted-foreground/50" />
                      </div>
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-foreground truncate">{isRTL ? ci.item.nameAr : ci.item.name}</p>
                      <div className={`flex flex-wrap items-center gap-1 mt-0.5 ${isRTL ? 'flex-row-reverse' : ''}`}>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={ci.unitPrice}
                          onChange={e => setPrice(ci.item.id, Number(e.target.value))}
                          onFocus={e => e.target.select()}
                          title={t('sales.editPriceHint')}
                          className="w-16 text-xs font-mono text-primary bg-card border border-border rounded px-1.5 py-0.5 focus:ring-2 focus:ring-primary focus:outline-none"
                        />
                        <span className="text-[10px] text-muted-foreground/60 mx-0.5">-</span>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={ci.discount}
                          onChange={e => setDiscount(ci.item.id, Number(e.target.value))}
                          onFocus={e => e.target.select()}
                          title={t('common.discount')}
                          className="w-16 text-xs font-mono text-destructive bg-card border border-border rounded px-1.5 py-0.5 focus:ring-2 focus:ring-destructive focus:outline-none"
                        />
                        <span className="text-[10px] text-muted-foreground/60">{state.data.company.currencySymbol}</span>
                        {ci.item.subUnits && ci.item.subUnits.length > 0 && (
                          <select
                            value={ci.unitFactor || 1}
                            onChange={e => {
                              const newFactor = Math.max(1, Number(e.target.value) || 1);
                              const oldFactor = ci.unitFactor || 1;
                              const unitQty = Math.max(1, Math.round(ci.quantity / oldFactor));
                              setCart(cart.map(row => row.item.id === ci.item.id ? { ...row, unitFactor: newFactor, quantity: round2(unitQty * newFactor) } : row));
                            }}
                            title={isRTL ? 'وحدة التعبئة' : 'Pack Unit'}
                            className="text-[10px] bg-card border border-border rounded px-1 py-0.5 text-muted-foreground"
                          >
                            <option value={1}>{ci.item.unit}</option>
                            {ci.item.subUnits.map(su => (
                              <option key={su.name} value={su.factor}>{su.name} (×{su.factor})</option>
                            ))}
                          </select>
                        )}
                      </div>
                    </div>
                    <div className={`flex items-center gap-1 ${isRTL ? 'flex-row-reverse' : ''}`}>
                      <button onClick={() => updateQuantity(ci.item.id, -(ci.unitFactor || 1))} className="w-6 h-6 rounded-full bg-card border border-border flex items-center justify-center hover:bg-accent">
                        <Minus size={12} />
                      </button>
                      <input
                        type="number"
                        min={isFractionalItem(ci.item) ? 0.01 : 1}
                        step={isFractionalItem(ci.item) ? '0.01' : '1'}
                        value={ci.quantity}
                        onChange={e => setQuantity(ci.item.id, Number(e.target.value))}
                        onFocus={e => e.target.select()}
                        className="w-14 text-center text-sm font-mono font-medium bg-card border border-border rounded-md py-1 focus:ring-2 focus:ring-primary focus:outline-none"
                      />
                      <button onClick={() => updateQuantity(ci.item.id, ci.unitFactor || 1)} className="w-6 h-6 rounded-full bg-card border border-border flex items-center justify-center hover:bg-accent">
                        <Plus size={12} />
                      </button>
                    </div>
                    <div className={`text-right ${isRTL ? 'text-left' : 'text-right'}`}>
                      <p className="text-sm font-mono font-medium">{formatCurrency(round2(ci.unitPrice * ci.quantity - (ci.discount || 0)))}</p>
                    </div>
                    <button onClick={() => removeFromCart(ci.item.id)} className="p-1 text-muted-foreground/60 hover:text-destructive">
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="px-4 py-2 border-t border-border space-y-2">
              {canEditInvoiceDate && (
                <div className={`flex items-center justify-between gap-2 text-xs ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <label className="text-muted-foreground">{t('common.date')}</label>
                  <input
                    type="date"
                    max={toLocalDateKey()}
                    value={invoiceDate}
                    onChange={e => setInvoiceDate(e.target.value)}
                    className="px-2 py-1 border border-border rounded bg-card font-mono text-xs"
                  />
                </div>
              )}
              {maxDiscountPct < 100 && (
                <div className={`flex items-center justify-between gap-2 text-[11px] ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">
                    {managerApproval
                      ? (isRTL ? `معتمد بواسطة: ${managerApproval.approverName}` : `Override by: ${managerApproval.approverName}`)
                      : (isRTL ? `حد الخصم: ${maxDiscountPct}%` : `Max discount: ${maxDiscountPct}%`)}
                  </span>
                  {!managerApproval && (
                    <button type="button" onClick={() => { setApprovalError(''); setShowApprovalModal(true); }} className="text-primary hover:underline font-medium">
                      {isRTL ? 'اعتماد مدير لخصم أعلى' : 'Manager Override'}
                    </button>
                  )}
                </div>
              )}
              <select
                value={selectedCustomer}
                onChange={e => setSelectedCustomer(e.target.value)}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground"
              >
                <option value="">{t('sales.walkInCustomer')}</option>
                {customers.map(c => (
                  <option key={c.id} value={c.id}>{c.name} - {c.phone}</option>
                ))}
              </select>
            </div>

            <div className="px-4 py-3 border-t border-border space-y-2">
              <div className={`flex justify-between text-sm ${isRTL ? 'flex-row-reverse' : ''}`}>
                <span className="text-muted-foreground">{t('sales.subtotal')}</span>
                <span className="font-mono">{formatCurrency(cartSubtotal)}</span>
              </div>
              {cartDiscount > 0 && (
                <div className={`flex justify-between text-sm ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">{t('common.discount')}</span>
                  <span className="font-mono text-destructive">-{formatCurrency(cartDiscount)}</span>
                </div>
              )}
              {cartTaxAmount > 0 && (
                <>
                  <div className={`flex justify-between text-xs text-muted-foreground ${isRTL ? 'flex-row-reverse' : ''}`}>
                    <span>{isRTL ? 'الصافي الخاضع للضريبة' : 'Taxable Amount'}</span>
                    <span className="font-mono">{formatCurrency(cartTaxableAmount)}</span>
                  </div>
                  <div className={`flex justify-between text-xs text-muted-foreground ${isRTL ? 'flex-row-reverse' : ''}`}>
                    <span>{isRTL ? `ضريبة القيمة المضافة (${Math.round(defaultTaxRate * 100)}%)` : `VAT (${Math.round(defaultTaxRate * 100)}%)`}</span>
                    <span className="font-mono">{formatCurrency(cartTaxAmount)}</span>
                  </div>
                </>
              )}
              <div className={`flex justify-between text-base font-bold border-t border-border pt-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <span className="text-foreground">{t('invoice.totalDue')}</span>
                <span className="font-mono text-primary">{formatCurrency(grandTotalDue)}</span>
              </div>
              {selectedCustomer && previousBalance !== 0 && (
                <div className={`flex justify-between text-xs pt-1 ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">{t('invoice.previousBalance')} ({isRTL ? 'للعلم فقط' : 'Info'})</span>
                  <span className={`font-mono ${previousBalance > 0 ? 'text-destructive' : 'text-emerald-600'}`}>{formatCurrency(previousBalance)}</span>
                </div>
              )}
            </div>

            <div className="px-4 py-2 border-t border-border space-y-2">
              <p className="text-xs text-muted-foreground">{t('sales.extraCharges', 'Extra Charges')}</p>
              {extraCharges.map((ec) => (
                <div key={ec.id} className={`flex justify-between text-sm ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">{ec.description}</span>
                  <span className="font-mono text-primary">{formatCurrency(ec.amount)}</span>
                </div>
              ))}
              <div className={`flex gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <input
                  type="text"
                  value={extraChargeDesc}
                  onChange={e => setExtraChargeDesc(e.target.value)}
                  placeholder={t('sales.extraChargeDesc', 'Description')}
                  className="flex-1 px-2 py-1.5 border border-border rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground"
                />
                <input
                  type="number"
                  value={extraChargeAmount}
                  onChange={e => setExtraChargeAmount(e.target.value)}
                  placeholder="0"
                  className="w-20 px-2 py-1.5 border border-border rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground"
                />
                <button
                  onClick={() => {
                    if (extraChargeDesc && Number(extraChargeAmount) > 0) {
                      setExtraCharges([...extraCharges, { id: generateId('ec'), description: extraChargeDesc, amount: Number(extraChargeAmount) }]);
                      setExtraChargeDesc('');
                      setExtraChargeAmount('');
                    }
                  }}
                  className="px-2 py-1.5 bg-primary text-primary-foreground rounded-lg text-xs font-medium hover:bg-primary/90"
                >
                  {t('common.add', 'Add')}
                </button>
              </div>
            </div>

            <div className="px-4 py-2 border-t border-border">
              <p className="text-xs text-muted-foreground mb-2">{t('sales.paymentMethod')}</p>
              <div className="grid grid-cols-4 gap-2">
                {(['cash', 'card', 'wallet', 'credit'] as PaymentMethod[]).map(pm => {
                  const creditDisabled = pm === 'credit' && !selectedCustomer;
                  return (
                    <button
                      key={pm}
                      type="button"
                      disabled={creditDisabled}
                      title={creditDisabled ? (isRTL ? 'اختر عميلاً مسجلاً أولاً للبيع الآجل' : 'Select a registered customer first for credit sales') : undefined}
                      onClick={() => {
                        if (creditDisabled) {
                          toast.error(isRTL ? 'اختر عميلاً مسجلاً للبيع الآجل' : 'Select a registered customer for credit sales');
                          return;
                        }
                        setPaymentMethod(pm);
                        setAmountPaidManuallyEdited(false);
                        const next = splitTenders.map(tender => ({ ...tender, amount: tender.method === pm && pm !== 'credit' ? cartTotal : 0 }));
                        setSplitTenders(next);
                        setAmountPaid(pm === 'credit' ? '0' : (cartTotal > 0 ? String(cartTotal) : ''));
                      }}
                      className={`flex flex-col items-center gap-1 p-2 rounded-lg border text-xs font-medium transition-colors ${paymentMethod === pm
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border text-muted-foreground hover:bg-muted/50'
                        } disabled:opacity-40 disabled:cursor-not-allowed`}
                    >
                      {pm === 'cash' && <Banknote size={18} />}
                      {pm === 'card' && <CreditCard size={18} />}
                      {pm === 'wallet' && <Wallet size={18} />}
                      {pm === 'credit' && <ArrowLeftRight size={18} />}
                      {t(`common.${pm}`, pm.charAt(0).toUpperCase() + pm.slice(1))}
                    </button>
                  );
                })}
              </div>
              {!selectedCustomer && (
                <p className="text-[11px] text-muted-foreground mt-1.5">
                  {isRTL ? 'البيع الآجل متاح فقط عند اختيار عميل مسجل (العميل النقدي يسدد بالكامل).' : 'Credit sales require selecting a registered customer (walk-in pays in full).'}
                </p>
              )}
            </div>

            <div className="px-4 py-2 border-t border-border">
                <div className={`flex justify-between text-sm mb-1 ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">{paymentMethod === 'credit' ? t('sales.creditAmount', 'Credit Amount') : t('sales.amountPaid')}</span>
                  {paymentMethod === 'cash' && (
                    <span className="font-mono text-emerald-600 dark:text-emerald-400">{change >= 0 ? `${t('sales.change')}: ${formatCurrency(change)}` : ''}</span>
                  )}
                </div>
                {paymentMethod !== 'credit' && <input
                  id="pos-amount-paid-input"
                  type="number"
                  min={0}
                  step="0.01"
                  value={amountPaid}
                  onChange={e => {
                    const nextValue = e.target.value;
                    const numeric = Math.max(0, Number(nextValue) || 0);
                    setAmountPaidManuallyEdited(true);
                    setAmountPaid(nextValue);
                    setSplitTenders(splitTenders.map(tender => ({ ...tender, amount: tender.method === paymentMethod ? numeric : 0 })));
                  }}
                  placeholder={formatCurrency(grandTotalDue)}
                  className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground"
                />}
                <div className={`mt-2 space-y-1 text-xs ${isRTL ? 'text-right' : 'text-left'}`}>
                  <div className="flex justify-between"><span className="text-muted-foreground">{isRTL ? 'تحت الحساب' : 'Under account'}</span><span className="font-mono text-emerald-600">{formatCurrency(Math.min(checkoutPayment, grandTotalDue))}</span></div>
                  <div className="flex justify-between font-semibold"><span>{isRTL ? 'الصافي المستحق' : 'Net due'}</span><span className="font-mono text-primary">{formatCurrency(Math.max(0, grandTotalDue - checkoutPayment))}</span></div>
                </div>
                <div className="mt-3 border-t border-border pt-3">
                  <SplitTenderPanel isRTL={isRTL} totalDue={grandTotalDue} tenders={splitTenders} onChange={setSplitTenderAmounts} formatCurrency={formatCurrency} />
                </div>
              </div>

            <div className="p-4 border-t border-border">
              {editingInvoiceId && (
                <p className="text-xs text-amber-600 dark:text-amber-400 mb-2 text-center font-medium">{t('sales.editingInvoice')}</p>
              )}
              {editingInvoiceId ? (
                <button
                  onClick={() => void handleCheckout('draft')}
                  disabled={!can('sales', 'edit') || cart.length === 0}
                  className="w-full py-3 bg-primary text-primary-foreground rounded-lg font-medium hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  <Receipt size={18} /> {t('sales.saveInvoice')}
                </button>
              ) : (
                <div className="space-y-2">
                  <button
                    onClick={() => void handleCheckout('posted')}
                    disabled={!can('sales', 'create') || cart.length === 0}
                    className="w-full py-3 bg-primary text-primary-foreground rounded-lg font-medium hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    <Receipt size={18} /> {isRTL ? 'ترحيل فوري وطباعة (F9)' : 'Post & Checkout (F9)'}
                  </button>
                  <button
                    onClick={() => void handleCheckout('draft')}
                    disabled={!can('sales', 'create') || cart.length === 0}
                    className="w-full py-2 border border-border text-foreground rounded-lg text-sm font-medium hover:bg-accent transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isRTL ? 'حفظ كمسودة بدون ترحيل' : 'Save as Draft'}
                  </button>
                </div>
              )}
              {editingInvoiceId ? (
                <button onClick={cancelEdit} className="w-full mt-2 py-2 text-sm text-muted-foreground hover:bg-accent rounded-lg transition-colors">
                  {t('sales.cancelEdit')}
                </button>
              ) : cart.length > 0 && (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button onClick={suspendCurrentSale} className="py-2 text-sm text-primary hover:bg-primary/10 rounded-lg transition-colors">
                    {isRTL ? 'تعليق (F8)' : 'Suspend (F8)'}
                  </button>
                  <button onClick={clearCart} className="py-2 text-sm text-destructive hover:bg-destructive/10 rounded-lg transition-colors">
                    {t('sales.clearCart')}
                  </button>
                </div>
              )}
              {suspendedSales.length > 0 && (
                <div className="mt-3 border-t border-border pt-3">
                  <p className="mb-2 text-xs font-medium text-muted-foreground">{isRTL ? 'فواتير معلقة محليًا' : 'Locally suspended sales'}</p>
                  <div className="space-y-1">
                    {suspendedSales.map(suspended => (
                      <button key={suspended.id} onClick={() => resumeSuspendedSale(suspended)} className="flex w-full items-center justify-between rounded border border-border px-2 py-1.5 text-xs hover:bg-accent">
                        <span>{new Date(suspended.savedAt).toLocaleTimeString()}</span><span>{suspended.lines.length} {isRTL ? 'أصناف — استئناف' : 'items — Resume'}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {view === 'invoices' && (
        <div className="bg-card rounded-xl border border-border overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-muted/30">
                  <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('sales.invoiceNumber')}</th>
                  <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.customer')}</th>
                  <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.items')}</th>
                  <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.total')}</th>
                  <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.payment')}</th>
                  <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.status')}</th>
                  <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {paginatedInvoices.map(inv => {
                  const linkedReturns = (state.data.returns || []).filter(r => r.originalInvoiceId === inv.id);
                  const linkedExchanges = (state.data.exchanges || []).filter(ex => ex.originalInvoiceId === inv.id);
                  const hasAdjustments = linkedReturns.length > 0 || linkedExchanges.length > 0;
                  const effectiveRem = getInvoiceEffectiveRemaining(state.data, inv);
                  const returnOrExchangeCredit = round2(
                    linkedReturns.reduce((s, r) => s + Math.max(0, round2((r.total || 0) - (r.refund || 0))), 0)
                    + linkedExchanges.reduce((s, ex) => s + Math.max(0, round2(-((ex.priceDifference || 0) - (ex.paid || 0)))), 0),
                  );
                  const netInvoiceTotal = round2(Math.max(0, inv.total - returnOrExchangeCredit));
                  const displayPaymentStatus = !hasAdjustments && effectiveRem <= 0.01 && (inv.lifecycleStatus || 'posted') === 'posted'
                    ? 'paid'
                    : inv.paymentStatus;
                  return (
                  <tr key={inv.id} className="hover:bg-muted/50 transition-colors">
                    <td className="px-4 py-3 font-mono text-primary font-medium">{inv.invoiceNumber}</td>
                    <td className="px-4 py-3">{inv.customerName}</td>
                    <td className="px-4 py-3 text-muted-foreground">{inv.items.length}</td>
                    <td className="px-4 py-3">
                      <p className="font-mono font-medium">{formatCurrency(hasAdjustments ? netInvoiceTotal : inv.total)}</p>
                      {hasAdjustments && (
                        <div className="flex flex-col gap-0.5 mt-0.5">
                          <span className="text-[11px] font-mono text-muted-foreground">
                            {isRTL ? 'الأصل:' : 'Orig:'} {formatCurrency(inv.total)}
                          </span>
                          <span className="inline-block w-fit text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300">
                            {linkedExchanges.length > 0 ? (isRTL ? 'مُستبدَلة' : 'Exchanged') : (isRTL ? 'مرتجع' : 'Returned')}
                          </span>
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className="text-xs px-2 py-0.5 rounded-full bg-primary/10 text-primary">{t(`common.${inv.paymentMethod}`)}</span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-col gap-1">
                        <span className={`text-xs px-2 py-0.5 rounded-full inline-block w-fit ${displayPaymentStatus === 'paid'
                            ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400'
                            : 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400'
                          }`}>
                          {t(`common.${displayPaymentStatus}`)}
                        </span>
                        <span className="text-[11px] text-muted-foreground">{inv.lifecycleStatus || 'posted'}</span>
                        {effectiveRem > 0 && (
                          <span className="text-xs font-mono text-destructive">
                            {t('common.remaining', 'Remaining')}: {formatCurrency(effectiveRem)}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        {(inv.lifecycleStatus || 'posted') === 'posted' && effectiveRem > 0 && can('sales', 'edit') && (
                          <button
                            onClick={() => { setCollectTargetInvoice(inv); setCollectAmount(''); }}
                            title={t('sales.collectPayment')}
                            className="p-1.5 rounded hover:bg-primary/10 text-primary"
                          >
                            <DollarSign size={14} />
                          </button>
                        )}
                        {(inv.lifecycleStatus || 'posted') === 'draft' && can('sales', 'edit') && (
                          <button onClick={() => startEditInvoice(inv)} title={t('sales.editInvoice')} className="p-1.5 rounded hover:bg-primary/10 text-primary">
                            <Pencil size={14} />
                          </button>
                        )}
                        {((inv.lifecycleStatus === 'draft') || (inv.lifecycleStatus === 'approved')) && can('sales', 'edit') && (
                          <button onClick={() => advanceLifecycle(inv)} className="px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10 rounded">
                            {inv.lifecycleStatus === 'draft' ? (isRTL ? 'اعتماد' : 'Approve') : (isRTL ? 'ترحيل' : 'Post')}
                          </button>
                        )}
                        <button onClick={() => setViewInvoice(inv)} title={t('invoice.view')} className="p-1.5 rounded hover:bg-primary/10 text-primary">
                          <Eye size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <div className={`px-4 py-3 border-t border-border flex justify-center gap-1 ${isRTL ? 'flex-row-reverse' : ''}`}>
              <button onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))} disabled={currentPage === 1} className="px-3 py-1 rounded text-sm hover:bg-accent disabled:opacity-50">«</button>
              {Array.from({ length: totalPages }).map((_, i) => (
                <button key={i} onClick={() => setCurrentPage(i + 1)} className={`px-3 py-1 rounded text-sm ${currentPage === i + 1 ? 'bg-primary text-primary-foreground' : 'hover:bg-accent'}`}>{i + 1}</button>
              ))}
              <button onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))} disabled={currentPage === totalPages} className="px-3 py-1 rounded text-sm hover:bg-accent disabled:opacity-50">»</button>
            </div>
          )}
        </div>
      )}

      {showReceipt && lastInvoice && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-sm p-6">
            <div className="text-center mb-4">
              <h3 className="text-lg font-bold text-foreground">{state.data.company.name}</h3>
              <p className="text-xs text-muted-foreground">{state.data.company.address}</p>

            </div>
            <div className="border-t border-b border-dashed border-border py-3 space-y-1 text-sm">
              <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                <span className="text-muted-foreground">{t('sales.invoiceNumber')}</span>
                <span className="font-mono font-medium">{lastInvoice.invoiceNumber}</span>
              </div>
              <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                <span className="text-muted-foreground">{t('common.date')}</span>
                <span>{new Date(lastInvoice.createdAt).toLocaleString()}</span>
              </div>
              <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                <span className="text-muted-foreground">{t('common.customer')}</span>
                <span>{lastInvoice.customerName}</span>
              </div>
              <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                <span className="text-muted-foreground">{t('sales.paymentMethod')}</span>
                <span>{t(`common.${lastInvoice.paymentMethod}`)}</span>
              </div>
            </div>
            <div className="py-3 space-y-2">
              {lastInvoice.items.map((item, idx) => (
                <div key={idx} className={`flex justify-between text-sm ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <div className={`flex-1 ${isRTL ? 'text-right' : ''}`}>
                    <p className="text-foreground">{item.itemName}</p>
                    <p className="text-xs text-muted-foreground/60">
                      {item.quantity} x {formatCurrency(item.unitPrice)}
                      {(item.discount || 0) > 0 ? ` (-${formatCurrency(item.discount)})` : ''}
                    </p>
                  </div>
                  <span className="font-mono">{formatCurrency(item.total)}</span>
                </div>
              ))}
            </div>
            <div className="border-t border-dashed border-border pt-3 space-y-1">
              <div className={`flex justify-between text-sm ${isRTL ? 'flex-row-reverse' : ''}`}>
                <span className="text-muted-foreground">{t('sales.subtotal')}</span>
                <span className="font-mono">{formatCurrency(lastInvoice.subtotal)}</span>
              </div>
              {(lastInvoice.discount || 0) > 0 && (
                <div className={`flex justify-between text-sm text-destructive ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span>{t('common.discount')}</span>
                  <span className="font-mono">-{formatCurrency(lastInvoice.discount)}</span>
                </div>
              )}
              {(lastInvoice.taxAmount || 0) > 0 && (
                <div className={`flex justify-between text-xs text-muted-foreground ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span>{isRTL ? 'ضريبة القيمة المضافة' : 'VAT'}</span>
                  <span className="font-mono">{formatCurrency(lastInvoice.taxAmount || 0)}</span>
                </div>
              )}
              <div className={`flex justify-between text-lg font-bold ${isRTL ? 'flex-row-reverse' : ''}`}>
                <span>{t('sales.total')}</span>
                <span className="font-mono text-primary">{formatCurrency(lastInvoice.total)}</span>
              </div>
            </div>
            <div className="mt-4 flex gap-2">
              <button onClick={() => { setShowReceipt(false); setViewInvoice(lastInvoice); }} className="flex-1 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 flex items-center justify-center gap-1">
                <Printer size={14} /> {t('sales.printReceipt')}
              </button>
              <button onClick={() => setShowReceipt(false)} className="flex-1 py-2 border border-border rounded-lg text-sm text-muted-foreground hover:bg-accent">
                {t('common.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {view === 'customers' && (
        <div className="bg-card rounded-xl border border-border p-6">
          <div className={`flex items-center justify-between gap-3 mb-4 ${isRTL ? 'flex-row-reverse' : ''}`}>
            <p className="text-sm text-muted-foreground">{t('sales.customersCount', { count: customers.length })}</p>
            {can('sales', 'create') && (
              <button onClick={openAddCustomer} className="flex items-center gap-1.5 px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90">
                <Plus size={16} /> {t('sales.addCustomer')}
              </button>
            )}
          </div>
          {customers.length === 0 && (
            <p className="text-center text-sm text-muted-foreground py-8">{t('sales.noCustomers')}</p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {customers.map(cust => {
              const totalRemaining = cust.balance || 0;
              const creditLimit = cust.creditLimit || 0;
              const usagePercent = creditLimit > 0 ? (totalRemaining / creditLimit) * 100 : 0;
              const isOverLimit = totalRemaining > creditLimit && creditLimit > 0;
              const isApproachingLimit = usagePercent >= 80 && usagePercent <= 100 && !isOverLimit;
              return (
                <div key={cust.id} className="border border-border rounded-lg p-4 hover:shadow-md transition-shadow">
                  <div className={`flex items-start justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                    <div>
                      <h4 className="font-medium text-foreground">{isRTL ? cust.nameAr : cust.name}</h4>
                      <p className="text-xs text-muted-foreground">{cust.phone}</p>
                    </div>
                    <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center">
                      <span className="text-xs font-bold text-primary">{cust.name.charAt(0)}</span>
                    </div>
                  </div>
                  <div className="mt-3 pt-3 border-t border-border space-y-2">
                    <div className="flex justify-between text-xs">
                      <span className="text-muted-foreground">{t('common.balance')}</span>
                      <span className={`font-mono font-medium ${totalRemaining > 0
                          ? isOverLimit
                            ? 'text-destructive'
                            : isApproachingLimit
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-primary'
                          : 'text-muted-foreground'
                        }`}>
                        {formatCurrency(totalRemaining)}
                      </span>
                    </div>
                    <div className="flex justify-between text-xs">
                      <span className="text-muted-foreground">{t('common.creditLimit', 'Credit Limit')}</span>
                      <span className="font-mono font-medium text-foreground">{formatCurrency(creditLimit)}</span>
                    </div>
                    {creditLimit > 0 && (
                      <div className="w-full h-1.5 bg-muted/30 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${isOverLimit ? 'bg-destructive' : isApproachingLimit ? 'bg-amber-600 dark:bg-amber-400' : 'bg-primary'
                            }`}
                          style={{ width: `${Math.min(usagePercent, 100)}%` }}
                        />
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {collectTargetInvoice && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-sm p-6">
            <h3 className="text-lg font-bold text-foreground mb-4">{t('sales.collectPayment', 'Collect Payment')}</h3>
            <p className="text-sm text-muted-foreground mb-2">
              {t('sales.invoiceNumber')}: <span className="font-mono font-medium text-foreground">{collectTargetInvoice.invoiceNumber}</span>
            </p>
            {(collectTargetInvoice.previousBalance || 0) !== 0 && (
              <div className="flex justify-between text-sm mb-1">
                <span className="text-muted-foreground">{t('invoice.previousBalance')}</span>
                <span className="font-mono font-medium text-foreground">{formatCurrency(collectTargetInvoice.previousBalance || 0)}</span>
              </div>
            )}
            <div className="flex justify-between text-sm mb-1">
              <span className="text-muted-foreground">{t('invoice.totalDue')}</span>
              <span className="font-mono font-medium text-foreground">{formatCurrency(collectTargetInvoice.total)}</span>
            </div>
            {(() => {
              const adjCredit = round2(
                (state.data.returns || []).filter(r => r.originalInvoiceId === collectTargetInvoice.id).reduce((s, r) => s + Math.max(0, round2((r.total || 0) - (r.refund || 0))), 0)
                + (state.data.exchanges || []).filter(ex => ex.originalInvoiceId === collectTargetInvoice.id).reduce((s, ex) => s + Math.max(0, round2(-((ex.priceDifference || 0) - (ex.paid || 0)))), 0),
              );
              const voucherPaid = getInvoiceVoucherAllocated(state.data, collectTargetInvoice.id);
              return (
                <>
                  {adjCredit > 0 && (
                    <div className="flex justify-between text-sm mb-1">
                      <span className="text-muted-foreground">{isRTL ? 'تسوية استبدال / مرتجع' : 'Exchanges / Returns Credit'}</span>
                      <span className="font-mono font-medium text-indigo-600 dark:text-indigo-400">-{formatCurrency(adjCredit)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-sm mb-1">
                    <span className="text-muted-foreground">{t('common.paid')}</span>
                    <span className="font-mono font-medium text-emerald-600 dark:text-emerald-400">{formatCurrency(round2(collectTargetInvoice.paid + voucherPaid))}</span>
                  </div>
                </>
              );
            })()}
            <div className="flex justify-between text-sm mb-4">
              <span className="text-muted-foreground">{t('common.remaining', 'Remaining')}</span>
              <span className="font-mono font-medium text-destructive">{formatCurrency(getInvoiceEffectiveRemaining(state.data, collectTargetInvoice))}</span>
            </div>
            <input
              type="number"
              value={collectAmount}
              onChange={e => setCollectAmount(e.target.value)}
              placeholder={formatCurrency(getInvoiceEffectiveRemaining(state.data, collectTargetInvoice))}
              className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground mb-4"
            />
            <div className="flex gap-2">
              <button
                onClick={handleCollectPayment}
                disabled={!collectAmount || Number(collectAmount) <= 0}
                className="flex-1 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {t('common.submit')}
              </button>
              <button
                onClick={() => { setCollectTargetInvoice(null); setCollectAmount(''); }}
                className="flex-1 py-2 border border-border rounded-lg text-sm text-muted-foreground hover:bg-accent"
              >
                {t('common.cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showApprovalModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-sm p-5 space-y-3">
            <div className={`flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-base font-bold text-foreground">{isRTL ? 'اعتماد خصم إضافي من المدير' : 'Manager Discount Approval'}</h3>
              <button onClick={() => setShowApprovalModal(false)} className="p-1 rounded hover:bg-accent"><X size={16} /></button>
            </div>
            <p className="text-xs text-muted-foreground">
              {isRTL ? `حد الخصم المسموح للكاشير هو ${maxDiscountPct}%. أدخل بيانات حساب المدير أو المالك للاعتماد.` : `Cashier discount limit is ${maxDiscountPct}%. Enter manager or owner credentials to approve.`}
            </p>
            <input type="email" value={approvalForm.email} onChange={e => setApprovalForm({ ...approvalForm, email: e.target.value })} placeholder={t('common.email')} dir="ltr" className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-background" />
            <input type="password" value={approvalForm.password} onChange={e => setApprovalForm({ ...approvalForm, password: e.target.value })} placeholder={t('settings.password')} dir="ltr" className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-background" />
            <input type="text" value={approvalForm.reason} onChange={e => setApprovalForm({ ...approvalForm, reason: e.target.value })} placeholder={isRTL ? 'سبب الخصم' : 'Reason for override'} className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-background" />
            {approvalError && <p className="text-xs text-destructive">{approvalError}</p>}
            <div className={`flex gap-2 justify-end ${isRTL ? 'flex-row-reverse' : ''}`}>
              <button onClick={() => setShowApprovalModal(false)} className="px-3 py-1.5 border border-border rounded-lg text-sm">{t('common.cancel')}</button>
              <button onClick={() => void handleVerifyManagerApproval()} disabled={verifyingApproval} className="px-4 py-1.5 bg-primary text-primary-foreground rounded-lg text-sm font-medium disabled:opacity-50">
                {verifyingApproval ? (isRTL ? 'جارٍ التحقق...' : 'Verifying...') : t('common.confirm')}
              </button>
            </div>
          </div>
        </div>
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
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-md">
            <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-lg font-semibold text-foreground">{t('sales.addCustomer')}</h3>
              <button onClick={() => setShowCustomerModal(false)} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div><label className="block text-xs text-muted-foreground mb-1">{t('common.name')} EN</label><input value={customerForm.name} onChange={e => setCustomerForm({ ...customerForm, name: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
                <div><label className="block text-xs text-muted-foreground mb-1">{t('common.name')} AR</label><input value={customerForm.nameAr} onChange={e => setCustomerForm({ ...customerForm, nameAr: e.target.value })} dir="rtl" className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
                <div><label className="block text-xs text-muted-foreground mb-1">{t('common.phone')}</label><input value={customerForm.phone} onChange={e => setCustomerForm({ ...customerForm, phone: e.target.value })} dir="ltr" className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
                <div><label className="block text-xs text-muted-foreground mb-1">{t('common.email')}</label><input value={customerForm.email} onChange={e => setCustomerForm({ ...customerForm, email: e.target.value })} dir="ltr" className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
              </div>
              <div><label className="block text-xs text-muted-foreground mb-1">{t('common.address')}</label><input value={customerForm.address} onChange={e => setCustomerForm({ ...customerForm, address: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
              <div><label className="block text-xs text-muted-foreground mb-1">{t('common.creditLimit', 'Credit Limit')}</label><input type="number" value={customerForm.creditLimit} onChange={e => setCustomerForm({ ...customerForm, creditLimit: Number(e.target.value) })} className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono focus:ring-2 focus:ring-primary" /></div>
              <div className={`flex justify-end gap-3 pt-1 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button onClick={() => setShowCustomerModal(false)} className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground">{t('common.cancel')}</button>
                <button onClick={handleSaveCustomer} disabled={!customerForm.name.trim()} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50">{t('common.save')}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
