import { displayLocale } from '@/lib/displayLocale';
import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  Plus,
  Search,
  Trash2,
  Edit2,
  X,
  ChevronLeft,
  ChevronRight,
  Download,
  DollarSign,
  Eye,
  FileText,
  ShoppingBag,
  Wallet,
  Building2,
} from 'lucide-react';
import { hasSupplierReferences, useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { generateId, generateInvoiceNumber } from '@/db';
import type { PurchaseInvoice, Supplier, ExtraCharge } from '@/types';
import { InvoiceView } from '@/components/invoice/InvoiceView';
import { exportTableReport } from '@/services/exportReports';
import { getInvoiceEffectiveRemaining, getInvoiceVoucherAllocated, isTreasuryAccountLocked, postPartyVoucher } from '@/services/treasuryControls';
import { computeInvoiceTax, round2 } from '@/services/tax';
import { round6 } from '@/lib/money';
import { buildSupplierStatement } from '@/services/supplierStatement';
import { MAIN_WAREHOUSE_ID, getAuthorizedWarehouses, hasWarehouseAccess } from '@/services/warehouse';
import { isValidEmail, isValidPhone } from '@/lib/validation';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { StateFeedback } from '@/components/ui/StateFeedback';
import { CodeToken } from '@/components/ui/CodeToken';
import { Button } from '@/components/ui/button';
import { ModalShell } from '@/components/ui/ModalShell';

export function nextSupplierPaymentVoucherRef(
  transactions: Array<{ referenceNumber?: string }>,
  auditLogs: Array<{ description?: string }>,
): string {
  let highest = 0;
  const consider = (ref?: string) => {
    const match = /^PV-(\d+)$/.exec(ref || '');
    if (match && Number.isSafeInteger(Number(match[1]))) {
      highest = Math.max(highest, Number(match[1]));
    }
  };
  for (const tx of transactions || []) consider(tx.referenceNumber);
  for (const log of auditLogs || []) {
    const bracketMatch = /\[(PV-\d+)\]/.exec(log.description || '');
    if (bracketMatch) consider(bracketMatch[1]);
  }
  return `PV-${String(highest + 1).padStart(5, '0')}`;
}

export function Purchases() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, tryCommit } = useApp();
  const { user, can } = useAuth();
  const { purchaseInvoices, suppliers, items, treasuryAccounts, activeBranchId } = state.data;
  const branchPurchaseInvoices = useMemo(() => purchaseInvoices.filter(invoice => !activeBranchId || !invoice.branchId || invoice.branchId === activeBranchId), [purchaseInvoices, activeBranchId]);
  const branchTreasuryAccounts = useMemo(() => treasuryAccounts.filter(account => !activeBranchId || !account.branchId || account.branchId === activeBranchId), [treasuryAccounts, activeBranchId]);

  const [view, setView] = useState<'orders' | 'suppliers'>('orders');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [showSupplierModal, setShowSupplierModal] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 8;

  const [payingInvoice, setPayingInvoice] = useState<PurchaseInvoice | null>(null);
  const [paymentAmountInput, setPaymentAmountInput] = useState('');
  const [paymentAccountId, setPaymentAccountId] = useState('');
  const [payingSupplier, setPayingSupplier] = useState<Supplier | null>(null);
  const [supplierPayAmountInput, setSupplierPayAmountInput] = useState('');
  const [supplierPayAccountId, setSupplierPayAccountId] = useState('');
  const [supplierPayNote, setSupplierPayNote] = useState('');
  const [viewInvoice, setViewInvoice] = useState<PurchaseInvoice | null>(null);
  const [editingOrder, setEditingOrder] = useState<PurchaseInvoice | null>(null);

  const [selectedSupplier, setSelectedSupplier] = useState('');
  const authorizedWarehouses = useMemo(
    () => getAuthorizedWarehouses(state.data, user, activeBranchId),
    [state.data, user, activeBranchId],
  );
  const defaultWarehouseId = authorizedWarehouses.find(w => w.id === MAIN_WAREHOUSE_ID)?.id || authorizedWarehouses[0]?.id || '';
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string>(defaultWarehouseId);
  const warehouseLabel = (whId?: string) => {
    if (!whId) return '—';
    const wh = (state.data.warehouses || []).find(w => w.id === whId);
    if (!wh) return whId;
    return isRTL ? (wh.nameAr || wh.name) : (wh.name || wh.nameAr);
  };
  const [orderItems, setOrderItems] = useState<{ itemId: string; quantity: number; unitPrice: number; unitFactor?: number; batchNumber?: string; expiryDate?: string }[]>([]);
  const [shippingCost, setShippingCost] = useState(0);
  const [extraCharges, setExtraCharges] = useState<ExtraCharge[]>([]);
  const [newExtraDesc, setNewExtraDesc] = useState('');
  const [newExtraAmount, setNewExtraAmount] = useState(0);
  const showExpiryDate = Boolean(state.data.sectorProfile?.showExpiryDate);
  const [applyVat, setApplyVat] = useState(() => (state.data.company?.vatRate ?? 0.14) > 0);
  const [statementSupplier, setStatementSupplier] = useState<Supplier | null>(null);
  const [stmtFrom, setStmtFrom] = useState('');
  const [stmtTo, setStmtTo] = useState('');

  const [supplierForm, setSupplierForm] = useState<Partial<Supplier>>({
    name: '', nameAr: '', phone: '', email: '', address: '', balance: 0, isActive: true,
  });

  const formatCurrency = (val: number) => `${round2(val || 0).toLocaleString(displayLocale(isRTL), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;

  const filteredInvoices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return branchPurchaseInvoices;
    return branchPurchaseInvoices.filter(inv =>
      inv.invoiceNumber.toLowerCase().includes(q) ||
      inv.supplierName.toLowerCase().includes(q)
    );
  }, [branchPurchaseInvoices, searchQuery]);

  const totalPages = Math.ceil(filteredInvoices.length / itemsPerPage);
  const paginatedInvoices = filteredInvoices.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  const handleAddOrder = () => {
    if (!selectedSupplier) {
      toast.error(isRTL ? 'اختر المورد أولاً.' : 'Please select a supplier.');
      return;
    }
    const targetWarehouseId = selectedWarehouseId || defaultWarehouseId;
    if (!targetWarehouseId || !hasWarehouseAccess(state.data, targetWarehouseId, user, activeBranchId)) {
      toast.error(isRTL ? 'اختر مخزن استلام مصرحاً به لأمر الشراء.' : 'Select an authorized receiving warehouse for this purchase order.');
      return;
    }
    if (orderItems.length === 0) {
      toast.error(isRTL ? 'أضف صنفاً واحداً على الأقل.' : 'Please add at least one item line.');
      return;
    }
    if (orderItems.some(oi => !oi.itemId || !Number.isFinite(oi.quantity) || oi.quantity <= 0 || !Number.isFinite(oi.unitPrice) || oi.unitPrice < 0)) {
      toast.error(isRTL ? 'تأكد من صحة الكميات (> 0) والأسعار (>= 0) لكل سطر.' : 'Ensure every line has quantity > 0 and unit price >= 0.');
      return;
    }
    if (!Number.isFinite(newExtraAmount) || newExtraAmount < 0) {
      toast.error(isRTL ? 'الرسوم الإضافية يجب أن تكون قيمة غير سالبة.' : 'Extra charges cannot be negative.');
      return;
    }
    const pendingExtraCharge: ExtraCharge[] = newExtraAmount > 0
      ? [{ id: generateId('ec'), description: newExtraDesc.trim() || (isRTL ? 'رسوم إضافية' : 'Extra Charge'), amount: round2(newExtraAmount) }]
      : [];
    const effectiveExtraCharges = [...extraCharges, ...pendingExtraCharge];
    if (!Number.isFinite(shippingCost) || shippingCost < 0 || effectiveExtraCharges.some(ec => !Number.isFinite(ec.amount) || ec.amount < 0)) {
      toast.error(isRTL ? 'مصاريف الشحن والمصاريف الإضافية يجب أن تكون قيماً غير سالبة.' : 'Shipping and extra charges cannot be negative.');
      return;
    }
    const supplier = suppliers.find(s => s.id === selectedSupplier);
    if (!supplier) {
      toast.error(isRTL ? 'المورد غير موجود.' : 'Selected supplier not found.');
      return;
    }

    const mappedItems = orderItems.map(oi => {
      const item = items.find(i => i.id === oi.itemId);
      const factor = Math.max(1, oi.unitFactor || 1);
      const baseQty = round2(oi.quantity * factor);
      const lineGross = round2(oi.quantity * oi.unitPrice);
      const basePrice = factor > 1 && baseQty > 0 ? round6(lineGross / baseQty) : round2(oi.unitPrice);
      return {
        itemId: oi.itemId,
        itemName: item?.name || '',
        quantity: baseQty,
        unitPrice: basePrice,
        discount: 0,
        total: factor > 1 ? lineGross : round2(baseQty * basePrice),
        ...(oi.batchNumber?.trim() ? { batchNumber: oi.batchNumber.trim() } : {}),
        ...(oi.expiryDate?.trim() ? { expiryDate: oi.expiryDate.trim() } : {}),
      };
    });
    const subtotal = round2(mappedItems.reduce((sum, l) => sum + l.total, 0));
    const vatRate = applyVat ? (state.data.company?.vatRate ?? 0.14) : 0;
    const pricesIncludeVat = Boolean(state.data.company?.pricesIncludeVat);
    const taxRes = computeInvoiceTax({
      lines: mappedItems.map(l => ({ itemId: l.itemId, quantity: l.quantity, unitPrice: l.unitPrice, discount: l.discount })),
      items,
      defaultTaxRate: vatRate,
      pricesIncludeVat,
      invoiceDiscount: 0,
    });
    const extraChargesSum = round2(effectiveExtraCharges.reduce((sum, ec) => sum + ec.amount, 0));
    const total = round2(taxRes.totalInclTax + shippingCost + extraChargesSum);

    if (editingOrder) {
      const updated: PurchaseInvoice = {
        ...editingOrder,
        supplierId: supplier.id,
        supplierName: supplier.name,
        items: mappedItems,
        subtotal,
        discount: 0,
        extraCharges: effectiveExtraCharges,
        shippingCost,
        taxRate: vatRate,
        taxableAmount: taxRes.taxableAmount,
        taxAmount: taxRes.taxAmount,
        pricesIncludeVat,
        total,
        remaining: Math.max(0, round2(total - editingOrder.paid)),
        warehouseId: targetWarehouseId,
        createdById: editingOrder.createdById || user?.id,
      };
      if (!tryCommit({ type: 'UPDATE_PURCHASE', payload: updated })) return;
      toast.success(isRTL ? 'تم تحديث مسودة الشراء.' : 'Purchase draft updated.');
    } else {
      const newInvoice: PurchaseInvoice = {
        id: generateId('pur'),
        invoiceNumber: generateInvoiceNumber('PO', purchaseInvoices.map(i => i.invoiceNumber)),
        supplierId: supplier.id,
        supplierName: supplier.name,
        items: mappedItems,
        subtotal,
        discount: 0,
        extraCharges: effectiveExtraCharges,
        shippingCost,
        taxRate: vatRate,
        taxableAmount: taxRes.taxableAmount,
        taxAmount: taxRes.taxAmount,
        pricesIncludeVat,
        total,
        paid: 0,
        remaining: total,
        paymentStatus: 'unpaid',
        tenders: [],
        branchId: activeBranchId,
        warehouseId: targetWarehouseId,
        lifecycleStatus: 'draft',
        notes: '',
        createdAt: new Date().toISOString(),
        createdBy: user?.name || 'System',
        createdById: user?.id,
      };
      if (!tryCommit({ type: 'ADD_PURCHASE', payload: newInvoice })) return;
      toast.success(isRTL ? `تم إنشاء مسودة أمر الشراء #${newInvoice.invoiceNumber}.` : `Purchase order draft #${newInvoice.invoiceNumber} created.`);
    }

    setShowAddModal(false);
    setEditingOrder(null);
    setSelectedSupplier('');
    setOrderItems([]);
    setShippingCost(0);
    setExtraCharges([]);
    setNewExtraDesc('');
    setNewExtraAmount(0);
  };

  const startEditOrder = (invoice: PurchaseInvoice) => {
    setEditingOrder(invoice);
    setSelectedSupplier(invoice.supplierId);
    setSelectedWarehouseId(invoice.warehouseId || defaultWarehouseId);
    setOrderItems(invoice.items.map(it => ({
      itemId: it.itemId,
      quantity: it.quantity,
      unitPrice: it.unitPrice,
      ...(it.batchNumber ? { batchNumber: it.batchNumber } : {}),
      ...(it.expiryDate ? { expiryDate: it.expiryDate } : {}),
    })));
    setShippingCost(invoice.shippingCost || 0);
    setExtraCharges(invoice.extraCharges || []);
    setNewExtraDesc('');
    setNewExtraAmount(0);
    setShowAddModal(true);
  };

  const handleDeleteDraftOrder = (invoice: PurchaseInvoice) => {
    if ((invoice.lifecycleStatus || 'posted') !== 'draft') return;
    if (!confirm(t('notifications.confirmDelete'))) return;
    if (!tryCommit({ type: 'DELETE_PURCHASE', payload: invoice.id })) return;
    toast.success(isRTL ? 'تم حذف مسودة الشراء.' : 'Purchase draft deleted.');
  };

  const handleExportPurchases = () => {
    if (view === 'orders') {
      exportTableReport(
        {
          title: t('purchases.orders'),
          columns: [t('purchases.orderNumber'), t('common.supplier'), t('common.items'), t('common.total'), t('common.remaining'), t('common.status')],
          rows: filteredInvoices.map(inv => [inv.invoiceNumber, inv.supplierName, inv.items.length, inv.total, getInvoiceEffectiveRemaining(state.data, inv), inv.lifecycleStatus || 'posted']),
        },
        `purchases_orders_${new Date().toISOString().slice(0, 10)}.xlsx`,
      );
    } else {
      exportTableReport(
        {
          title: t('purchases.suppliers'),
          columns: [t('common.name'), t('common.phone'), t('common.email'), t('treasury.balance')],
          rows: suppliers.map(s => [isRTL ? s.nameAr : s.name, s.phone, s.email, s.balance]),
        },
        `suppliers_${new Date().toISOString().slice(0, 10)}.xlsx`,
      );
    }
  };

  const canPaySuppliers = can('purchases', 'edit') || can('treasury', 'create');
  const firstOpenTreasuryAccountId = () =>
    branchTreasuryAccounts.find(account => account.isActive && !isTreasuryAccountLocked(state.data, account.id))?.id || '';

  const openPayInvoiceModal = (inv: PurchaseInvoice) => {
    const rem = getInvoiceEffectiveRemaining(state.data, inv);
    setPayingInvoice(inv);
    setPaymentAmountInput(rem > 0 ? String(rem) : '');
    setPaymentAccountId(firstOpenTreasuryAccountId());
  };

  const openPaySupplierModal = (sup: Supplier) => {
    if (can('treasury', 'create')) {
      setPayingSupplier(sup);
      setSupplierPayAmountInput(sup.balance > 0 ? String(round2(sup.balance)) : '');
      setSupplierPayAccountId(firstOpenTreasuryAccountId());
      setSupplierPayNote('');
      return;
    }
    const oldestOpenPo = branchPurchaseInvoices
      .filter(inv => inv.supplierId === sup.id && (inv.lifecycleStatus || 'posted') === 'posted' && getInvoiceEffectiveRemaining(state.data, inv) > 0)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (oldestOpenPo) {
      openPayInvoiceModal(oldestOpenPo);
    } else {
      toast.info(isRTL ? 'لا توجد أوامر شراء مفتوحة لهذا المورد.' : 'No open posted purchase orders found for this supplier.');
    }
  };

  const handlePayInvoice = () => {
    if (!payingInvoice) return;
    const requestedAmount = round2(Number(paymentAmountInput) || 0);
    if (requestedAmount <= 0) {
      toast.error(isRTL ? 'أدخل مبلغ سداد أكبر من صفر.' : 'Enter a payment amount greater than zero.');
      return;
    }
    try {
      const effectiveRemaining = getInvoiceEffectiveRemaining(state.data, payingInvoice);
      if (effectiveRemaining <= 0) throw new Error(isRTL ? 'تم سداد هذه الفاتورة بالكامل.' : 'This purchase invoice is already fully settled.');
      if (requestedAmount > effectiveRemaining + 0.005) {
        throw new Error(isRTL ? 'مبلغ السداد يتجاوز المتبقي على أمر الشراء.' : 'Payment amount exceeds the remaining purchase order balance.');
      }
      const amount = round2(Math.min(requestedAmount, effectiveRemaining));
      const account = branchTreasuryAccounts.find(candidate => candidate.id === paymentAccountId && candidate.isActive && (!payingInvoice.branchId || !candidate.branchId || candidate.branchId === payingInvoice.branchId));
      if (!account) throw new Error(isRTL ? 'اختر حساب خزينة نشطاً في فرع الشراء.' : 'Choose an active treasury account in the purchase branch.');
      if (isTreasuryAccountLocked(state.data, account.id)) throw new Error(isRTL ? 'حساب الخزينة المختار مغلق لهذه الوردية.' : 'The selected treasury account is locked for this closed shift.');
      if (account.balance < amount) throw new Error(isRTL ? 'رصيد الحساب المختار غير كافٍ لتغطية الدفعة.' : 'Insufficient balance in the selected treasury account.');

      const remainingAfter = round2(Math.max(0, effectiveRemaining - amount));
      if (can('purchases', 'edit')) {
        const newPaid = round2(payingInvoice.paid + amount);
        const newRemaining = round2(Math.max(0, payingInvoice.total - newPaid));
        const method = account.type === 'safe' ? 'cash' : account.type === 'bank' ? 'card' : 'wallet';
        if (!tryCommit({
          type: 'UPDATE_PURCHASE',
          payload: {
            ...payingInvoice,
            paid: newPaid,
            remaining: newRemaining,
            paymentStatus: (remainingAfter <= 0.005 ? 'paid' : 'partial') as PurchaseInvoice['paymentStatus'],
            createdById: payingInvoice.createdById || user?.id,
            tenders: [
              ...(payingInvoice.tenders || []),
              {
                id: generateId('tnd'),
                accountId: account.id,
                accountName: account.name,
                method,
                amount,
                createdAt: new Date().toISOString(),
                createdBy: user?.name || 'System',
                createdById: user?.id,
              },
            ],
          },
        })) return;
      } else if (can('treasury', 'create')) {
        const refNum = nextSupplierPaymentVoucherRef(state.data.transactions, state.data.auditLogs);
        const payload = {
          kind: 'payment' as const,
          accountId: account.id,
          amount,
          referenceNumber: refNum,
          description: isRTL
            ? `سداد ${remainingAfter > 0.005 ? 'جزئي' : 'كامل'} لأمر الشراء #${payingInvoice.invoiceNumber}`
            : `${remainingAfter > 0.005 ? 'Partial' : 'Full'} payment for PO #${payingInvoice.invoiceNumber}`,
          createdBy: user?.name || 'System',
          supplierId: payingInvoice.supplierId,
        };
        postPartyVoucher(state.data, payload);
        if (!tryCommit({ type: 'TREASURY_PARTY_VOUCHER', payload })) return;
      } else {
        throw new Error(isRTL ? 'ليست لديك صلاحية تسجيل مدفوعات الموردين.' : 'You do not have permission to record supplier payments.');
      }

      setPayingInvoice(null);
      setPaymentAmountInput('');
      setPaymentAccountId('');
      toast.success(
        remainingAfter > 0.005
          ? (isRTL
              ? `تم تسجيل سداد جزئي بقيمة ${formatCurrency(amount)}. المتبقي: ${formatCurrency(remainingAfter)}`
              : `Partial payment of ${formatCurrency(amount)} posted. Remaining: ${formatCurrency(remainingAfter)}`)
          : (isRTL ? 'تم سداد أمر الشراء بالكامل بنجاح.' : 'Purchase order settled in full.'),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : (isRTL ? 'تعذّر تسجيل سند الصرف.' : 'Payment voucher could not be posted.'));
    }
  };

  const handlePaySupplier = () => {
    if (!payingSupplier) return;
    const requestedAmount = round2(Number(supplierPayAmountInput) || 0);
    if (requestedAmount <= 0) {
      toast.error(isRTL ? 'أدخل مبلغ سداد أكبر من صفر.' : 'Enter a payment amount greater than zero.');
      return;
    }
    try {
      const outstanding = round2(Math.max(0, payingSupplier.balance || 0));
      if (outstanding <= 0) throw new Error(isRTL ? 'لا يوجد رصيد مستحق لهذا المورد.' : 'This supplier has no outstanding balance.');
      if (requestedAmount > outstanding + 0.005) {
        throw new Error(isRTL ? 'مبلغ السداد يتجاوز الرصيد المستحق للمورد.' : 'Payment amount exceeds the supplier outstanding balance.');
      }
      const amount = round2(Math.min(requestedAmount, outstanding));
      const account = branchTreasuryAccounts.find(candidate => candidate.id === supplierPayAccountId && candidate.isActive);
      if (!account) throw new Error(isRTL ? 'اختر حساب خزينة نشطاً.' : 'Choose an active treasury account.');
      if (isTreasuryAccountLocked(state.data, account.id)) throw new Error(isRTL ? 'حساب الخزينة المختار مغلق لهذه الوردية.' : 'The selected treasury account is locked for this closed shift.');
      if (account.balance < amount) throw new Error(isRTL ? 'رصيد الحساب المختار غير كافٍ لتغطية الدفعة.' : 'Insufficient balance in the selected treasury account.');

      const remainingAfter = round2(Math.max(0, outstanding - amount));
      const refNum = nextSupplierPaymentVoucherRef(state.data.transactions, state.data.auditLogs);
      const payload = {
        kind: 'payment' as const,
        accountId: account.id,
        amount,
        referenceNumber: refNum,
        description: supplierPayNote.trim() || (
          isRTL
            ? `${remainingAfter > 0.005 ? 'سداد جزئي' : 'سداد كامل'} لحساب المورد ${payingSupplier.nameAr || payingSupplier.name}`
            : `${remainingAfter > 0.005 ? 'Partial' : 'Full'} payment to ${payingSupplier.name}`
        ),
        createdBy: user?.name || 'System',
        supplierId: payingSupplier.id,
      };
      postPartyVoucher(state.data, payload);
      if (!tryCommit({ type: 'TREASURY_PARTY_VOUCHER', payload })) return;
      setPayingSupplier(null);
      setSupplierPayAmountInput('');
      setSupplierPayAccountId('');
      setSupplierPayNote('');
      toast.success(
        remainingAfter > 0.005
          ? (isRTL
              ? `تم تسجيل سداد جزئي بقيمة ${formatCurrency(amount)} (${refNum}). المتبقي: ${formatCurrency(remainingAfter)}`
              : `Partial supplier payment of ${formatCurrency(amount)} posted (${refNum}). Remaining: ${formatCurrency(remainingAfter)}`)
          : (isRTL ? `تم سداد رصيد المورد بالكامل (${refNum}).` : `Supplier balance settled in full (${refNum}).`),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : (isRTL ? 'تعذّر تسجيل دفعة المورد.' : 'Supplier payment could not be posted.'));
    }
  };

  const advanceLifecycle = (invoice: PurchaseInvoice) => {
    const next = invoice.lifecycleStatus === 'draft' ? 'approved' : invoice.lifecycleStatus === 'approved' ? 'posted' : null;
    if (!next) return;
    if (next === 'posted') {
      const ok = window.confirm(
        isRTL
          ? `ترحيل أمر الشراء #${invoice.invoiceNumber} بمبلغ ${formatCurrency(invoice.total)}؟ سيتم تحديث المخزون وحساب المورد.`
          : `Post purchase order #${invoice.invoiceNumber} for ${formatCurrency(invoice.total)}? This will update stock and supplier balance.`,
      );
      if (!ok) return;
    }
    if (!tryCommit({
      type: 'UPDATE_PURCHASE',
      payload: {
        ...invoice,
        createdById: invoice.createdById || user?.id,
        lifecycleStatus: next,
        ...(next === 'approved' ? { approvedAt: new Date().toISOString(), approvedBy: user?.name || 'System' } : { postedAt: new Date().toISOString(), postedBy: user?.name || 'System' }),
      },
    })) return;
    toast.success(
      next === 'approved'
        ? (isRTL ? `تم اعتماد أمر الشراء #${invoice.invoiceNumber}.` : `Purchase order #${invoice.invoiceNumber} approved.`)
        : (isRTL ? `تم ترحيل أمر الشراء #${invoice.invoiceNumber} وتحديث المخزون.` : `Purchase order #${invoice.invoiceNumber} posted and stock updated.`),
    );
  };

  const handleAddSupplier = () => {
    const cleanName = (supplierForm.name || '').trim();
    const cleanNameAr = (supplierForm.nameAr || '').trim() || cleanName;
    if (!cleanName) {
      toast.error(isRTL ? 'اسم المورد مطلوب.' : 'Supplier name is required.');
      return;
    }
    const dupSupplier = suppliers.some(s =>
      s.id !== editingSupplier?.id &&
      (s.name.trim().toLowerCase() === cleanName.toLowerCase() || (s.nameAr && s.nameAr.trim().toLowerCase() === cleanNameAr.toLowerCase())),
    );
    if (dupSupplier) {
      toast.error(isRTL ? 'يوجد مورد بنفس الاسم بالفعل.' : 'A supplier with this name already exists.');
      return;
    }
    if (!isValidPhone(supplierForm.phone || '')) {
      toast.error(isRTL ? 'رقم هاتف المورد غير صالح (7 إلى 20 رقماً).' : 'Invalid supplier phone number.');
      return;
    }
    if (!isValidEmail(supplierForm.email || '')) {
      toast.error(isRTL ? 'البريد الإلكتروني للمورد غير صالح.' : 'Invalid supplier email address.');
      return;
    }
    const payload = {
      ...supplierForm,
      name: cleanName,
      nameAr: cleanNameAr,
      phone: (supplierForm.phone || '').trim(),
      email: (supplierForm.email || '').trim(),
    };
    if (editingSupplier) {
      if (!dispatch({ type: 'UPDATE_SUPPLIER', payload: { ...editingSupplier, ...payload } as Supplier })) return;
      toast.success(t('notifications.saved'));
    } else {
      if (!dispatch({ type: 'ADD_SUPPLIER', payload: { ...payload, id: generateId('sup'), createdAt: new Date().toISOString() } as Supplier })) return;
      toast.success(isRTL ? 'تمت إضافة المورد بنجاح.' : 'Supplier added successfully.');
    }
    setShowSupplierModal(false);
    setEditingSupplier(null);
    setSupplierForm({ name: '', nameAr: '', phone: '', email: '', address: '', balance: 0, isActive: true });
  };

  const addOrderItem = () => {
    const firstItem = items[0];
    setOrderItems([
      ...orderItems,
      { itemId: firstItem?.id || '', quantity: 1, unitPrice: firstItem?.purchasePrice || firstItem?.averageCost || 0 },
    ]);
  };

  const updateOrderItem = (index: number, field: string, value: string | number) => {
    setOrderItems(orderItems.map((oi, i) => {
      if (i === index) {
        if (field === 'itemId') {
          const item = items.find(it => it.id === value);
          return { ...oi, itemId: value as string, unitFactor: 1, unitPrice: item?.purchasePrice || item?.averageCost || 0 };
        }
        return { ...oi, [field]: value };
      }
      return oi;
    }));
  };

  const companyVatRate = state.data.company?.vatRate ?? 0.14;
  const companyPricesIncludeVat = Boolean(state.data.company?.pricesIncludeVat);

  const orderTaxResult = useMemo(() => {
    const vatRate = applyVat ? companyVatRate : 0;
    return computeInvoiceTax({
      lines: orderItems.map(oi => {
        const factor = Math.max(1, oi.unitFactor || 1);
        const baseQty = round2(oi.quantity * factor);
        const lineGross = round2(oi.quantity * oi.unitPrice);
        const basePrice = factor > 1 && baseQty > 0 ? round6(lineGross / baseQty) : round2(oi.unitPrice);
        return { itemId: oi.itemId, quantity: baseQty, unitPrice: basePrice, discount: 0 };
      }),
      items,
      defaultTaxRate: vatRate,
      pricesIncludeVat: companyPricesIncludeVat,
      invoiceDiscount: 0,
    });
  }, [orderItems, items, applyVat, companyVatRate, companyPricesIncludeVat]);

  const orderTotal = orderTaxResult.subtotal;
  const orderTaxAmount = orderTaxResult.taxAmount;
  const pendingExtraChargeSum = Number.isFinite(newExtraAmount) && newExtraAmount > 0 ? round2(newExtraAmount) : 0;
  const effectiveExtraChargesSum = round2(extraCharges.reduce((sum, ec) => sum + ec.amount, 0) + pendingExtraChargeSum);
  const grandTotal = round2(orderTaxResult.totalInclTax + shippingCost + effectiveExtraChargesSum);

  const supplierStatementData = useMemo(
    () => (statementSupplier ? buildSupplierStatement(state.data, statementSupplier.id, stmtFrom || undefined, stmtTo || undefined) : null),
    [state.data, statementSupplier, stmtFrom, stmtTo],
  );

  const supplierUnpaidCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    branchPurchaseInvoices.forEach(inv => {
      if ((inv.lifecycleStatus || 'posted') === 'posted' && getInvoiceEffectiveRemaining(state.data, inv) > 0) {
        counts[inv.supplierId] = (counts[inv.supplierId] || 0) + 1;
      }
    });
    return counts;
  }, [branchPurchaseInvoices, state.data]);

  const totalPurchasesValue = useMemo(
    () =>
      round2(
        branchPurchaseInvoices.reduce(
          (sum, inv) => sum + ((inv.lifecycleStatus || 'posted') !== 'draft' ? inv.total || 0 : 0),
          0,
        ),
      ),
    [branchPurchaseInvoices],
  );

  const totalPayables = useMemo(
    () =>
      round2(
        branchPurchaseInvoices.reduce(
          (sum, inv) =>
            sum + ((inv.lifecycleStatus || 'posted') === 'posted' ? getInvoiceEffectiveRemaining(state.data, inv) : 0),
          0,
        ),
      ),
    [branchPurchaseInvoices, state.data],
  );

  const filteredSuppliers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return suppliers;
    return suppliers.filter(
      sup =>
        sup.name.toLowerCase().includes(q) ||
        (sup.nameAr || '').toLowerCase().includes(q) ||
        (sup.phone || '').toLowerCase().includes(q) ||
        (sup.email || '').toLowerCase().includes(q),
    );
  }, [suppliers, searchQuery]);

  const inputClassName =
    'w-full px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30';

  const openCreateModal = () => {
    if (view === 'orders') {
      setEditingOrder(null);
      setSelectedSupplier('');
      setSelectedWarehouseId(defaultWarehouseId);
      setOrderItems([]);
      setShippingCost(0);
      setExtraCharges([]);
      setShowAddModal(true);
    } else {
      setEditingSupplier(null);
      setSupplierForm({ name: '', nameAr: '', phone: '', email: '', address: '', balance: 0, isActive: true });
      setShowSupplierModal(true);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('nav.purchases')}
        subtitle={
          isRTL
            ? 'إدارة فواتير الشراء، المستحقات، وسجلات وكشوف حساب الموردين'
            : 'Manage purchase orders, supplier payables, and account statements'
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={handleExportPurchases} className="gap-1.5">
              <Download size={15} />
              <span>{t('common.export')}</span>
            </Button>
            {can('purchases', 'create') && (
              <Button size="sm" onClick={openCreateModal} className="gap-1.5">
                <Plus size={16} />
                <span>{view === 'orders' ? t('purchases.newOrder') : t('purchases.newSupplier')}</span>
              </Button>
            )}
          </div>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard
          title={t('purchases.orders')}
          value={<bdi dir="ltr" className="bidi-isolate font-mono">{branchPurchaseInvoices.length}</bdi>}
          icon={<ShoppingBag size={18} />}
          iconTone="primary"
          meta={<bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(totalPurchasesValue)}</bdi>}
        />
        <StatCard
          title={t('common.remaining')}
          value={<bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(totalPayables)}</bdi>}
          icon={<Wallet size={18} />}
          iconTone={totalPayables > 0 ? 'warning' : 'success'}
          meta={isRTL ? 'مستحقات الموردين القائمة' : 'Open supplier payables'}
        />
        <StatCard
          title={t('purchases.suppliers')}
          value={<bdi dir="ltr" className="bidi-isolate font-mono">{suppliers.length}</bdi>}
          icon={<Building2 size={18} />}
          iconTone="neutral"
          meta={
            isRTL
              ? `${Object.keys(supplierUnpaidCounts).length} مورد برصيد مفتوح`
              : `${Object.keys(supplierUnpaidCounts).length} with open invoices`
          }
        />
      </div>

      <div className="bg-card rounded-xl border border-border p-4 flex flex-wrap items-center gap-3">
        <div className="bg-surface-container-low rounded-xl border border-border/70 p-1 inline-flex gap-1">
          {(['orders', 'suppliers'] as const).map(v => (
            <button
              key={v}
              type="button"
              onClick={() => {
                setView(v);
                setCurrentPage(1);
              }}
              className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                view === v
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground hover:bg-card'
              }`}
            >
              {t(`purchases.${v}`)}
            </button>
          ))}
        </div>
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => {
              setSearchQuery(e.target.value);
              setCurrentPage(1);
            }}
            placeholder={t('common.search')}
            className={`${inputClassName} ps-9`}
          />
        </div>
      </div>

      {view === 'orders' && (
        <div className="bg-card rounded-xl border border-border overflow-hidden">
          {paginatedInvoices.length === 0 ? (
            <StateFeedback
              state={searchQuery.trim() ? 'no-results' : 'empty'}
              title={
                searchQuery.trim()
                  ? isRTL
                    ? 'لا توجد فواتير شراء مطابقة'
                    : 'No matching purchase orders'
                  : isRTL
                    ? 'لا توجد فواتير شراء مسجلة'
                    : 'No purchase orders yet'
              }
              description={
                searchQuery.trim()
                  ? isRTL
                    ? 'جرب البحث برقم الفاتورة أو اسم المورد.'
                    : 'Try searching with another invoice number or supplier name.'
                  : isRTL
                    ? 'أنشئ أمر شراء جديداً لاستلام البضاعة وتحديث المخزون والمستحقات.'
                    : 'Create a purchase order to receive stock and track supplier payables.'
              }
              actionLabel={
                searchQuery.trim()
                  ? isRTL
                    ? 'مسح البحث'
                    : 'Clear search'
                  : can('purchases', 'create')
                    ? t('purchases.newOrder')
                    : undefined
              }
              onAction={
                searchQuery.trim()
                  ? () => setSearchQuery('')
                  : can('purchases', 'create')
                    ? openCreateModal
                    : undefined
              }
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-surface-container-low border-b border-border">
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('purchases.orderNumber')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.supplier')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{isRTL ? 'المخزن' : 'Warehouse'}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.items')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.total')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.remaining')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.status')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-end"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {paginatedInvoices.map(inv => {
                      const effectiveRemaining = getInvoiceEffectiveRemaining(state.data, inv);
                      const effectivePaid = round2(inv.paid + getInvoiceVoucherAllocated(state.data, inv.id));
                      const lifecycle = inv.lifecycleStatus || 'posted';
                      const displayPaymentStatus = lifecycle === 'posted'
                        ? (effectiveRemaining <= 0.005 ? 'paid' : effectivePaid > 0 ? 'partial' : 'unpaid')
                        : inv.paymentStatus;
                      return (
                        <tr key={inv.id} className="hover:bg-surface-container-low transition-colors">
                          <td className="px-4 py-3">
                            <CodeToken className="text-primary">{inv.invoiceNumber}</CodeToken>
                          </td>
                          <td className="px-4 py-3 font-medium text-foreground">{inv.supplierName}</td>
                          <td className="px-4 py-3 text-xs text-muted-foreground">{warehouseLabel(inv.warehouseId)}</td>
                          <td className="px-4 py-3 text-muted-foreground font-mono">
                            <bdi dir="ltr" className="bidi-isolate">{inv.items.length}</bdi>
                          </td>
                          <td className="px-4 py-3 font-mono font-medium">
                            <bdi dir="ltr" className="bidi-isolate">{formatCurrency(inv.total)}</bdi>
                          </td>
                          <td className="px-4 py-3 font-mono font-medium">
                            <bdi
                              dir="ltr"
                              className={`bidi-isolate ${
                                effectiveRemaining > 0
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-emerald-600 dark:text-emerald-400'
                              }`}
                            >
                              {formatCurrency(effectiveRemaining)}
                            </bdi>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex flex-col gap-1 items-start">
                              <StatusBadge
                                tone={
                                  displayPaymentStatus === 'paid'
                                    ? 'success'
                                    : displayPaymentStatus === 'partial'
                                      ? 'warning'
                                      : 'error'
                                }
                                label={t(`common.${displayPaymentStatus}`)}
                              />
                              <span className="text-[11px] font-mono text-muted-foreground">{lifecycle}</span>
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-primary hover:bg-primary/10"
                                aria-label={isRTL ? 'عرض الفاتورة' : 'View invoice'}
                                onClick={() => setViewInvoice(inv)}
                              >
                                <Eye size={14} />
                              </Button>
                              {lifecycle === 'posted' && effectiveRemaining > 0 && canPaySuppliers && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  data-testid={`pay-po-${inv.invoiceNumber}`}
                                  className="h-7 px-2 text-xs text-primary hover:bg-primary/10 gap-1"
                                  onClick={() => openPayInvoiceModal(inv)}
                                >
                                  <DollarSign size={14} /> {t('common.pay')}
                                </Button>
                              )}
                              {inv.lifecycleStatus === 'draft' && can('purchases', 'edit') && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8 text-primary hover:bg-primary/10"
                                  onClick={() => startEditOrder(inv)}
                                  title={t('common.edit')}
                                  aria-label={t('common.edit')}
                                >
                                  <Edit2 size={14} />
                                </Button>
                              )}
                              {inv.lifecycleStatus === 'draft' && can('purchases', 'delete') && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8 text-destructive hover:bg-destructive/10"
                                  onClick={() => handleDeleteDraftOrder(inv)}
                                  title={t('common.delete')}
                                  aria-label={t('common.delete')}
                                >
                                  <Trash2 size={14} />
                                </Button>
                              )}
                              {(inv.lifecycleStatus === 'draft' || inv.lifecycleStatus === 'approved') &&
                                can('purchases', 'edit') && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-7 px-2 text-xs text-primary hover:bg-primary/10"
                                    onClick={() => advanceLifecycle(inv)}
                                  >
                                    {inv.lifecycleStatus === 'draft'
                                      ? isRTL
                                        ? 'اعتماد'
                                        : 'Approve'
                                      : isRTL
                                        ? 'ترحيل'
                                        : 'Post'}
                                  </Button>
                                )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 && (
                <div className="px-4 py-3 border-t border-border flex items-center justify-center gap-2">
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    aria-label={isRTL ? 'الصفحة السابقة' : 'Previous page'}
                  >
                    {isRTL ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
                  </Button>
                  <span className="text-xs font-mono text-muted-foreground px-2">
                    <bdi dir="ltr" className="bidi-isolate">
                      {currentPage} / {totalPages}
                    </bdi>
                  </span>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                    disabled={currentPage === totalPages}
                    aria-label={isRTL ? 'الصفحة التالية' : 'Next page'}
                  >
                    {isRTL ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {payingInvoice && (() => {
        const payingEffectiveRemaining = getInvoiceEffectiveRemaining(state.data, payingInvoice);
        const payingEffectivePaid = round2(payingInvoice.paid + getInvoiceVoucherAllocated(state.data, payingInvoice.id));
        const parsedPayAmount = round2(Number(paymentAmountInput) || 0);
        const isPartialPay = parsedPayAmount > 0 && parsedPayAmount < payingEffectiveRemaining - 0.005;
        const remainingAfterPay = round2(Math.max(0, payingEffectiveRemaining - Math.max(0, parsedPayAmount)));
        const exceedsRemaining = parsedPayAmount > payingEffectiveRemaining + 0.005;
        return (
          <ModalShell
            open
            onClose={() => setPayingInvoice(null)}
            size="sm"
            title={t('common.recordPayment')}
            icon={<DollarSign size={18} className="text-primary" />}
            footer={
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setPayingInvoice(null)}>
                  {t('common.cancel')}
                </Button>
                <Button
                  onClick={handlePayInvoice}
                  disabled={parsedPayAmount <= 0 || exceedsRemaining || !paymentAccountId}
                >
                  {t('common.confirm')}
                </Button>
              </div>
            }
          >
            <div className="space-y-4">
              <div className="rounded-lg bg-surface-container-low border border-border/70 p-3 space-y-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">{t('purchases.orderNumber')}</span>
                  <CodeToken className="text-primary">{payingInvoice.invoiceNumber}</CodeToken>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">{t('common.total')}</span>
                  <bdi dir="ltr" className="bidi-isolate font-mono font-medium">
                    {formatCurrency(payingInvoice.total)}
                  </bdi>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">{t('common.paid')}</span>
                  <bdi dir="ltr" className="bidi-isolate font-mono font-medium text-emerald-600 dark:text-emerald-400">
                    {formatCurrency(payingEffectivePaid)}
                  </bdi>
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
                  <span className="text-muted-foreground">{t('common.remaining')}</span>
                  <bdi dir="ltr" className="bidi-isolate font-mono font-semibold text-amber-600 dark:text-amber-400">
                    {formatCurrency(payingEffectiveRemaining)}
                  </bdi>
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="text-xs font-medium text-muted-foreground">{t('common.paymentAmount')}</label>
                  <span className="text-[11px] text-muted-foreground">
                    {isRTL ? 'يمكن السداد الجزئي أو الكامل' : 'Partial or full payment supported'}
                  </span>
                </div>
                <input
                  type="number"
                  data-testid="po-payment-amount-input"
                  value={paymentAmountInput}
                  onChange={e => setPaymentAmountInput(e.target.value)}
                  min={0}
                  max={payingEffectiveRemaining}
                  step={0.01}
                  placeholder={String(payingEffectiveRemaining)}
                  className={`${inputClassName} font-mono`}
                />
                <div className="flex items-center gap-1.5 mt-2">
                  {[
                    { label: '25%', value: round2(payingEffectiveRemaining * 0.25) },
                    { label: '50%', value: round2(payingEffectiveRemaining * 0.5) },
                    { label: isRTL ? 'بالكامل' : 'Full', value: payingEffectiveRemaining },
                  ].map(preset => (
                    <Button
                      key={preset.label}
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 px-2.5 text-xs flex-1"
                      onClick={() => setPaymentAmountInput(String(preset.value))}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>
                {exceedsRemaining && (
                  <p role="alert" className="mt-1.5 text-xs text-destructive">
                    {isRTL ? 'المبلغ المدخل أكبر من المتبقي على الفاتورة.' : 'Entered amount exceeds remaining invoice balance.'}
                  </p>
                )}
                {!exceedsRemaining && parsedPayAmount > 0 && (
                  <div className="mt-2 flex items-center justify-between text-xs rounded-lg border border-border/60 bg-surface-container-low px-2.5 py-1.5">
                    <span className="text-muted-foreground">
                      {isPartialPay
                        ? (isRTL ? 'دفع جزئي · المتبقي بعد السداد' : 'Partial payment · Remaining after')
                        : (isRTL ? 'سداد كامل · المتبقي بعد السداد' : 'Full settlement · Remaining after')}
                    </span>
                    <bdi dir="ltr" className="bidi-isolate font-mono font-semibold text-foreground">
                      {formatCurrency(remainingAfterPay)}
                    </bdi>
                  </div>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  {isRTL ? 'حساب الخزينة' : 'Treasury account'}
                </label>
                <select value={paymentAccountId} onChange={e => setPaymentAccountId(e.target.value)} className={inputClassName}>
                  <option value="">{t('common.select')}...</option>
                  {branchTreasuryAccounts
                    .filter(account => account.isActive && !isTreasuryAccountLocked(state.data, account.id))
                    .map(account => (
                      <option key={account.id} value={account.id}>
                        {isRTL ? account.nameAr : account.name} ({formatCurrency(account.balance)})
                      </option>
                    ))}
                </select>
              </div>
              {!can('purchases', 'edit') && can('treasury', 'create') && (
                <p className="text-[11px] text-muted-foreground">
                  {isRTL
                    ? 'سيُرحَّل السداد كسند صرف من الخزينة ويُخصم تلقائياً من أرصدة المورد والفواتير المفتوحة.'
                    : 'Posts as a Treasury payment voucher and allocates automatically against the supplier open orders.'}
                </p>
              )}
            </div>
          </ModalShell>
        );
      })()}

      {payingSupplier && (() => {
        const supplierBalance = round2(Math.max(0, payingSupplier.balance || 0));
        const parsedAmount = round2(Number(supplierPayAmountInput) || 0);
        const isPartialPay = parsedAmount > 0 && parsedAmount < supplierBalance - 0.005;
        const remainingAfter = round2(Math.max(0, supplierBalance - Math.max(0, parsedAmount)));
        const exceedsBalance = parsedAmount > supplierBalance + 0.005;
        return (
          <ModalShell
            open
            onClose={() => setPayingSupplier(null)}
            size="sm"
            title={isRTL ? 'سداد دفعة للمورد' : 'Pay Supplier'}
            subtitle={isRTL ? (payingSupplier.nameAr || payingSupplier.name) : payingSupplier.name}
            icon={<DollarSign size={18} className="text-primary" />}
            footer={
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setPayingSupplier(null)}>
                  {t('common.cancel')}
                </Button>
                <Button
                  onClick={handlePaySupplier}
                  disabled={parsedAmount <= 0 || exceedsBalance || !supplierPayAccountId}
                >
                  {t('common.confirm')}
                </Button>
              </div>
            }
          >
            <div className="space-y-4">
              <div className="rounded-lg bg-surface-container-low border border-border/70 p-3 space-y-1.5 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">{t('treasury.balance')}</span>
                  <bdi dir="ltr" className="bidi-isolate font-mono font-semibold text-amber-600 dark:text-amber-400">
                    {formatCurrency(supplierBalance)}
                  </bdi>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-muted-foreground">{t('common.unpaidInvoices')}</span>
                  <span className="font-mono font-medium">{supplierUnpaidCounts[payingSupplier.id] || 0}</span>
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="text-xs font-medium text-muted-foreground">{t('common.paymentAmount')}</label>
                  <span className="text-[11px] text-muted-foreground">
                    {isRTL ? 'يمكن السداد الجزئي أو الكامل' : 'Partial or full payment supported'}
                  </span>
                </div>
                <input
                  type="number"
                  data-testid="supplier-payment-amount-input"
                  value={supplierPayAmountInput}
                  onChange={e => setSupplierPayAmountInput(e.target.value)}
                  min={0}
                  max={supplierBalance}
                  step={0.01}
                  placeholder={String(supplierBalance)}
                  className={`${inputClassName} font-mono`}
                />
                <div className="flex items-center gap-1.5 mt-2">
                  {[
                    { label: '25%', value: round2(supplierBalance * 0.25) },
                    { label: '50%', value: round2(supplierBalance * 0.5) },
                    { label: isRTL ? 'بالكامل' : 'Full', value: supplierBalance },
                  ].map(preset => (
                    <Button
                      key={preset.label}
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 px-2.5 text-xs flex-1"
                      onClick={() => setSupplierPayAmountInput(String(preset.value))}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>
                {exceedsBalance && (
                  <p role="alert" className="mt-1.5 text-xs text-destructive">
                    {isRTL ? 'المبلغ المدخل أكبر من رصيد المورد المستحق.' : 'Entered amount exceeds supplier balance.'}
                  </p>
                )}
                {!exceedsBalance && parsedAmount > 0 && (
                  <div className="mt-2 flex items-center justify-between text-xs rounded-lg border border-border/60 bg-surface-container-low px-2.5 py-1.5">
                    <span className="text-muted-foreground">
                      {isPartialPay
                        ? (isRTL ? 'دفع جزئي · الرصيد المتبقي' : 'Partial payment · Balance after')
                        : (isRTL ? 'سداد كامل · الرصيد المتبقي' : 'Full settlement · Balance after')}
                    </span>
                    <bdi dir="ltr" className="bidi-isolate font-mono font-semibold text-foreground">
                      {formatCurrency(remainingAfter)}
                    </bdi>
                  </div>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  {isRTL ? 'حساب الخزينة' : 'Treasury account'}
                </label>
                <select value={supplierPayAccountId} onChange={e => setSupplierPayAccountId(e.target.value)} className={inputClassName}>
                  <option value="">{t('common.select')}...</option>
                  {branchTreasuryAccounts
                    .filter(account => account.isActive && !isTreasuryAccountLocked(state.data, account.id))
                    .map(account => (
                      <option key={account.id} value={account.id}>
                        {isRTL ? account.nameAr : account.name} ({formatCurrency(account.balance)})
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.notes')}</label>
                <input
                  type="text"
                  value={supplierPayNote}
                  onChange={e => setSupplierPayNote(e.target.value)}
                  placeholder={isRTL ? 'ملاحظة اختيارية لسند الصرف...' : 'Optional payment voucher note...'}
                  className={inputClassName}
                />
              </div>
            </div>
          </ModalShell>
        );
      })()}

      {view === 'suppliers' && (
        filteredSuppliers.length === 0 ? (
          <div className="bg-card rounded-xl border border-border">
            <StateFeedback
              state={searchQuery.trim() ? 'no-results' : 'empty'}
              title={
                searchQuery.trim()
                  ? isRTL
                    ? 'لا يوجد موردون مطابقون'
                    : 'No matching suppliers'
                  : isRTL
                    ? 'لا يوجد موردون مسجلون'
                    : 'No suppliers added yet'
              }
              description={
                searchQuery.trim()
                  ? isRTL
                    ? 'عدّل كلمة البحث لعرض جميع الموردين.'
                    : 'Adjust your search query to view all suppliers.'
                  : isRTL
                    ? 'أضف أول مورد لبدء تسجيل أوامر الشراء وكشوف الحساب.'
                    : 'Add your first supplier to create purchase orders and track balances.'
              }
              actionLabel={
                searchQuery.trim()
                  ? isRTL
                    ? 'مسح البحث'
                    : 'Clear search'
                  : can('purchases', 'create')
                    ? t('purchases.newSupplier')
                    : undefined
              }
              onAction={
                searchQuery.trim()
                  ? () => setSearchQuery('')
                  : can('purchases', 'create')
                    ? openCreateModal
                    : undefined
              }
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredSuppliers.map(sup => {
              const unpaidCount = supplierUnpaidCounts[sup.id] || 0;
              return (
                <div key={sup.id} className="bg-card rounded-xl border border-border p-4 hover:shadow-md transition-shadow">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h4 className="font-semibold text-foreground truncate">{isRTL ? sup.nameAr : sup.name}</h4>
                      <p className="text-xs font-mono text-muted-foreground mt-0.5">
                        <bdi dir="ltr" className="bidi-isolate">{sup.phone || '—'}</bdi>
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-primary hover:bg-primary/10"
                        onClick={() => {
                          setStatementSupplier(sup);
                          setStmtFrom('');
                          setStmtTo('');
                        }}
                        title={isRTL ? 'كشف حساب المورد' : 'Supplier Statement'}
                        aria-label={isRTL ? 'كشف حساب المورد' : 'Supplier Statement'}
                      >
                        <FileText size={14} />
                      </Button>
                      {can('purchases', 'edit') && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-primary hover:bg-primary/10"
                          onClick={() => {
                            setEditingSupplier(sup);
                            setSupplierForm({ ...sup });
                            setShowSupplierModal(true);
                          }}
                          title={t('common.edit')}
                          aria-label={t('common.edit')}
                        >
                          <Edit2 size={14} />
                        </Button>
                      )}
                      {can('purchases', 'delete') && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-destructive hover:bg-destructive/10"
                          aria-label={isRTL ? 'حذف المورد' : 'Delete supplier'}
                          onClick={() => {
                            if (hasSupplierReferences(state.data, sup.id)) {
                              toast.warning(t('notifications.cannotDeleteLinkedRecord'));
                              return;
                            }
                            if (confirm(t('notifications.confirmDelete'))) {
                              dispatch({ type: 'DELETE_SUPPLIER', payload: sup.id });
                            }
                          }}
                        >
                          <Trash2 size={14} />
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 pt-3 border-t border-border space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">{t('common.email')}</span>
                      <span className="truncate">{sup.email || '—'}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">{t('treasury.balance')}</span>
                      <bdi
                        dir="ltr"
                        className={`bidi-isolate font-mono font-semibold ${
                          sup.balance > 0
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {formatCurrency(sup.balance)}
                      </bdi>
                    </div>
                    {unpaidCount > 0 && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-muted-foreground">{t('common.unpaidInvoices')}</span>
                        <StatusBadge tone="error" label={String(unpaidCount)} />
                      </div>
                    )}
                    {sup.balance > 0 && canPaySuppliers && (
                      <div className="pt-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-testid={`pay-supplier-${sup.id}`}
                          className="w-full h-8 text-xs gap-1.5 text-primary border-primary/30 hover:bg-primary/10"
                          onClick={() => openPaySupplierModal(sup)}
                        >
                          <DollarSign size={14} />
                          <span>{isRTL ? 'سداد للمورد (جزئي / كامل)' : 'Pay Supplier (Partial / Full)'}</span>
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )
      )}

      {showAddModal && (
        <ModalShell
          open
          onClose={() => {
            setShowAddModal(false);
            setExtraCharges([]);
            setNewExtraDesc('');
            setNewExtraAmount(0);
          }}
          size="2xl"
          title={editingOrder ? t('common.edit') : t('purchases.newOrder')}
          icon={<ShoppingBag size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setShowAddModal(false);
                  setExtraCharges([]);
                  setNewExtraDesc('');
                  setNewExtraAmount(0);
                }}
              >
                {t('common.cancel')}
              </Button>
              <Button onClick={handleAddOrder} disabled={!selectedSupplier || orderItems.length === 0}>
                {t('common.save')}
              </Button>
            </div>
          }
        >
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.supplier')}</label>
              <div className="flex gap-2">
                <select value={selectedSupplier} onChange={e => setSelectedSupplier(e.target.value)} className={`${inputClassName} flex-1`}>
                  <option value="">{t('common.select')}...</option>
                  {suppliers.map(s => <option key={s.id} value={s.id}>{isRTL ? s.nameAr : s.name}</option>)}
                </select>
                <Button
                  type="button"
                  size="icon"
                  aria-label={isRTL ? 'إضافة مورد' : 'Add supplier'}
                  onClick={() => {
                    setEditingSupplier(null);
                    setSupplierForm({ name: '', nameAr: '', phone: '', email: '', address: '', balance: 0, isActive: true });
                    setShowSupplierModal(true);
                  }}
                >
                  <Plus size={16} />
                </Button>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'مخزن الاستلام' : 'Receiving Warehouse'}</label>
              {authorizedWarehouses.length === 0 ? (
                <div className="px-3 py-2 rounded-lg border border-destructive/40 bg-destructive/10 text-destructive text-xs">
                  {isRTL ? 'لا يوجد مخزن مصرح به لتسجيل الشراء.' : 'No authorized warehouse available for purchase receipt.'}
                </div>
              ) : (
                <select
                  value={selectedWarehouseId || defaultWarehouseId}
                  onChange={e => setSelectedWarehouseId(e.target.value)}
                  className={inputClassName}
                >
                  {authorizedWarehouses.map(wh => (
                    <option key={wh.id} value={wh.id}>{isRTL ? (wh.nameAr || wh.name) : (wh.name || wh.nameAr)}</option>
                  ))}
                </select>
              )}
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-muted-foreground">{t('common.items')}</label>
                <Button type="button" variant="ghost" size="sm" onClick={addOrderItem} className="h-7 px-2 text-xs text-primary">
                  + {t('common.add')}
                </Button>
              </div>
              {orderItems.map((oi, idx) => {
                const selectedItem = items.find(it => it.id === oi.itemId);
                return (
                  <div key={idx} className="space-y-1.5 rounded-lg border border-border/70 bg-surface-container-low p-2.5">
                    <div className="grid grid-cols-12 gap-2 items-end">
                      <div className={selectedItem?.subUnits?.length ? 'col-span-4' : 'col-span-5'}>
                        <select value={oi.itemId} onChange={e => updateOrderItem(idx, 'itemId', e.target.value)} className="w-full px-2 py-2 border border-border rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-primary/30 bg-card text-foreground">
                          {items.map(it => <option key={it.id} value={it.id}>{isRTL ? it.nameAr : it.name}</option>)}
                        </select>
                      </div>
                      {selectedItem?.subUnits?.length ? (
                        <div className="col-span-2">
                          <select
                            value={oi.unitFactor || 1}
                            onChange={e => {
                              const nextFactor = Math.max(1, Number(e.target.value) || 1);
                              const prevFactor = oi.unitFactor || 1;
                              const basePrice = prevFactor > 1 ? oi.unitPrice / prevFactor : oi.unitPrice;
                              setOrderItems(orderItems.map((row, i) => i === idx ? { ...row, unitFactor: nextFactor, unitPrice: round2(basePrice * nextFactor) } : row));
                            }}
                            className="w-full px-1.5 py-2 border border-border rounded-lg text-xs bg-card text-foreground"
                          >
                            <option value={1}>{selectedItem.unit}</option>
                            {selectedItem.subUnits.map(su => <option key={su.name} value={su.factor}>{su.name} (×{su.factor})</option>)}
                          </select>
                        </div>
                      ) : null}
                      <div className={selectedItem?.subUnits?.length ? 'col-span-2' : 'col-span-3'}>
                        <input type="number" value={oi.quantity} onChange={e => updateOrderItem(idx, 'quantity', Number(e.target.value))} min={1} className="w-full px-2 py-2 border border-border rounded-lg text-xs font-mono bg-card text-foreground" />
                      </div>
                      <div className="col-span-3">
                        <input type="number" value={oi.unitPrice} onChange={e => updateOrderItem(idx, 'unitPrice', Number(e.target.value))} min={0} step={0.01} className="w-full px-2 py-2 border border-border rounded-lg text-xs font-mono bg-card text-foreground" />
                      </div>
                      <div className="col-span-1 flex justify-end">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-destructive hover:bg-destructive/10"
                          aria-label={isRTL ? 'إزالة بند الشراء' : 'Remove purchase line'}
                          onClick={() => setOrderItems(orderItems.filter((_, i) => i !== idx))}
                        >
                          <Trash2 size={14} />
                        </Button>
                      </div>
                    </div>
                    {(showExpiryDate || oi.batchNumber || oi.expiryDate) && (
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={oi.batchNumber || ''}
                          onChange={e => updateOrderItem(idx, 'batchNumber', e.target.value)}
                          placeholder={isRTL ? 'رقم التشغيلة (Batch #)' : 'Batch Number'}
                          className="px-2 py-1.5 border border-border rounded text-xs bg-card text-foreground"
                        />
                        <input
                          type="date"
                          value={oi.expiryDate || ''}
                          onChange={e => updateOrderItem(idx, 'expiryDate', e.target.value)}
                          aria-label={isRTL ? 'تاريخ الانتهاء' : 'Expiry Date'}
                          className="px-2 py-1.5 border border-border rounded text-xs font-mono bg-card text-foreground"
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('purchases.shippingCost')}</label>
              <input type="number" value={shippingCost} onChange={e => setShippingCost(Number(e.target.value))} min={0} step={0.01} className={`${inputClassName} font-mono`} />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.extraCharges')}</label>
              <div className="flex gap-2 mb-2">
                <input
                  type="text"
                  value={newExtraDesc}
                  onChange={e => setNewExtraDesc(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && newExtraAmount > 0) {
                      e.preventDefault();
                      setExtraCharges([...extraCharges, { id: generateId('ec'), description: newExtraDesc.trim() || (isRTL ? 'رسوم إضافية' : 'Extra Charge'), amount: round2(newExtraAmount) }]);
                      setNewExtraDesc('');
                      setNewExtraAmount(0);
                    }
                  }}
                  placeholder={t('common.description')}
                  className={`${inputClassName} flex-1`}
                />
                <input
                  type="number"
                  value={newExtraAmount}
                  onChange={e => setNewExtraAmount(Number(e.target.value))}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && newExtraAmount > 0) {
                      e.preventDefault();
                      setExtraCharges([...extraCharges, { id: generateId('ec'), description: newExtraDesc.trim() || (isRTL ? 'رسوم إضافية' : 'Extra Charge'), amount: round2(newExtraAmount) }]);
                      setNewExtraDesc('');
                      setNewExtraAmount(0);
                    }
                  }}
                  min={0}
                  step={0.01}
                  className={`${inputClassName} w-24 font-mono`}
                />
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    if (newExtraAmount > 0) {
                      setExtraCharges([...extraCharges, { id: generateId('ec'), description: newExtraDesc.trim() || (isRTL ? 'رسوم إضافية' : 'Extra Charge'), amount: round2(newExtraAmount) }]);
                      setNewExtraDesc('');
                      setNewExtraAmount(0);
                    }
                  }}
                >
                  {t('common.add')}
                </Button>
              </div>
              {pendingExtraChargeSum > 0 && (
                <p className="text-[11px] text-primary mb-1.5">
                  {isRTL ? `سيُحتسب المبلغ (${formatCurrency(pendingExtraChargeSum)}) تلقائيًا مع الإجمالي عند الحفظ.` : `Entered charge (${formatCurrency(pendingExtraChargeSum)}) will be included automatically on save.`}
                </p>
              )}
              {extraCharges.map((ec, idx) => (
                <div key={idx} className="flex items-center justify-between bg-surface-container-low border border-border/60 rounded-lg px-2.5 py-1.5 mb-1">
                  <span className="text-sm">{ec.description}</span>
                  <div className="flex items-center gap-2">
                    <bdi dir="ltr" className="bidi-isolate text-sm font-mono">{formatCurrency(ec.amount)}</bdi>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-destructive hover:bg-destructive/10"
                      aria-label={isRTL ? 'إزالة الرسوم' : 'Remove extra charge'}
                      onClick={() => setExtraCharges(extraCharges.filter((_, i) => i !== idx))}
                    >
                      <X size={14} />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
              <input type="checkbox" checked={applyVat} onChange={e => setApplyVat(e.target.checked)} className="rounded border-border" />
              <span>{isRTL ? `تطبيق ضريبة القيمة المضافة (${Math.round((state.data.company?.vatRate ?? 0.14) * 100)}%) — مورد مسجل ضريبياً` : `Apply Input VAT (${Math.round((state.data.company?.vatRate ?? 0.14) * 100)}%)`}</span>
            </label>
            <div className="bg-surface-container-low border border-border/70 rounded-xl p-3 space-y-1.5 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">{t('common.subtotal')}</span>
                <bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(orderTotal)}</bdi>
              </div>
              {orderTaxAmount > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">{isRTL ? 'ضريبة المدخلات (VAT)' : 'Input VAT'}</span>
                  <bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(orderTaxAmount)}</bdi>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">{t('purchases.shippingCost')}</span>
                <bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(shippingCost)}</bdi>
              </div>
              {effectiveExtraChargesSum > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">{t('common.extraCharges')}</span>
                  <bdi dir="ltr" className="bidi-isolate font-mono">{formatCurrency(effectiveExtraChargesSum)}</bdi>
                </div>
              )}
              <div className="flex items-center justify-between gap-2 font-bold text-base border-t border-border pt-2">
                <span>{t('common.total')}</span>
                <bdi dir="ltr" className="bidi-isolate font-mono text-primary">{formatCurrency(grandTotal)}</bdi>
              </div>
            </div>
          </div>
        </ModalShell>
      )}

      {showSupplierModal && (
        <ModalShell
          open
          onClose={() => setShowSupplierModal(false)}
          size="md"
          title={editingSupplier ? t('common.edit') : t('purchases.newSupplier')}
          icon={<Building2 size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowSupplierModal(false)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={handleAddSupplier}>
                {t('common.save')}
              </Button>
            </div>
          }
        >
          <div className="space-y-3">
            {editingSupplier && (
              <div
                className={`p-3 rounded-lg text-sm border ${
                  editingSupplier.balance > 0
                    ? 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300'
                    : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span>{t('treasury.balance')}</span>
                  <bdi dir="ltr" className="bidi-isolate font-mono font-semibold">
                    {formatCurrency(editingSupplier.balance)}
                  </bdi>
                </div>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div><label className="block text-xs text-muted-foreground mb-1">{t('common.name')} EN</label><input value={supplierForm.name} onChange={e => setSupplierForm({ ...supplierForm, name: e.target.value })} className={inputClassName} /></div>
              <div><label className="block text-xs text-muted-foreground mb-1">{t('common.name')} AR</label><input value={supplierForm.nameAr} onChange={e => setSupplierForm({ ...supplierForm, nameAr: e.target.value })} className={inputClassName} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="block text-xs text-muted-foreground mb-1">{t('common.phone')}</label><input value={supplierForm.phone} onChange={e => setSupplierForm({ ...supplierForm, phone: e.target.value })} className={`${inputClassName} font-mono`} /></div>
              <div><label className="block text-xs text-muted-foreground mb-1">{t('common.email')}</label><input value={supplierForm.email} onChange={e => setSupplierForm({ ...supplierForm, email: e.target.value })} className={inputClassName} /></div>
            </div>
            <div><label className="block text-xs text-muted-foreground mb-1">{t('common.address')}</label><input value={supplierForm.address} onChange={e => setSupplierForm({ ...supplierForm, address: e.target.value })} className={inputClassName} /></div>
          </div>
        </ModalShell>
      )}

      {statementSupplier && supplierStatementData && (
        <ModalShell
          open
          onClose={() => setStatementSupplier(null)}
          size="3xl"
          title={`${isRTL ? 'كشف حساب المورد' : 'Supplier Account Statement'}: ${isRTL ? statementSupplier.nameAr : statementSupplier.name}`}
          subtitle={statementSupplier.phone ? <bdi dir="ltr" className="bidi-isolate font-mono">{statementSupplier.phone}</bdi> : undefined}
          icon={<FileText size={18} className="text-primary" />}
        >
          <div className="space-y-4">
            <div className="flex flex-wrap gap-3 items-end">
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{isRTL ? 'من تاريخ' : 'From'}</label>
                <input type="date" value={stmtFrom} onChange={e => setStmtFrom(e.target.value)} className="px-3 py-1.5 border border-border rounded-lg text-xs bg-card text-foreground" />
              </div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{isRTL ? 'إلى تاريخ' : 'To'}</label>
                <input type="date" value={stmtTo} onChange={e => setStmtTo(e.target.value)} className="px-3 py-1.5 border border-border rounded-lg text-xs bg-card text-foreground" />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 flex-1 text-xs">
                <div className="p-2.5 rounded-lg bg-surface-container-low border border-border/60"><span className="text-muted-foreground block">{isRTL ? 'أول المدة' : 'Opening'}</span><bdi dir="ltr" className="bidi-isolate font-mono font-bold">{formatCurrency(supplierStatementData.openingBalance)}</bdi></div>
                <div className="p-2.5 rounded-lg bg-surface-container-low border border-border/60"><span className="text-muted-foreground block">{isRTL ? 'فواتير/دائن' : 'Credit'}</span><bdi dir="ltr" className="bidi-isolate font-mono font-bold">{formatCurrency(supplierStatementData.totalCredit)}</bdi></div>
                <div className="p-2.5 rounded-lg bg-surface-container-low border border-border/60"><span className="text-muted-foreground block">{isRTL ? 'مدفوعات/مدين' : 'Debit'}</span><bdi dir="ltr" className="bidi-isolate font-mono font-bold text-emerald-600 dark:text-emerald-400">{formatCurrency(supplierStatementData.totalDebit)}</bdi></div>
                <div className="p-2.5 rounded-lg bg-primary/10 border border-primary/20"><span className="text-muted-foreground block">{isRTL ? 'الرصيد المستحق' : 'Closing'}</span><bdi dir="ltr" className="bidi-isolate font-mono font-bold text-primary">{formatCurrency(supplierStatementData.closingBalance)}</bdi></div>
              </div>
            </div>
            <div className="max-h-80 overflow-y-auto border border-border rounded-lg">
              <table className="w-full text-xs">
                <thead className="bg-surface-container-low sticky top-0 border-b border-border">
                  <tr>
                    <th className="px-3 py-2 text-start">{t('common.date')}</th>
                    <th className="px-3 py-2 text-start">{t('treasury.reference')}</th>
                    <th className="px-3 py-2 text-start">{t('common.description')}</th>
                    <th className="px-3 py-2 text-center">{isRTL ? 'دائن (للمورد)' : 'Credit'}</th>
                    <th className="px-3 py-2 text-center">{isRTL ? 'مدين (سداد)' : 'Debit'}</th>
                    <th className="px-3 py-2 text-center">{t('treasury.balance')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {supplierStatementData.entries.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">
                        {isRTL ? 'لا توجد حركات في هذه الفترة' : 'No entries in range'}
                      </td>
                    </tr>
                  ) : (
                    supplierStatementData.entries.map(row => (
                      <tr key={row.id} className="hover:bg-surface-container-low">
                        <td className="px-3 py-2 text-muted-foreground font-mono"><bdi dir="ltr" className="bidi-isolate">{row.date}</bdi></td>
                        <td className="px-3 py-2"><CodeToken>{row.reference}</CodeToken></td>
                        <td className="px-3 py-2">{row.description}</td>
                        <td className="px-3 py-2 text-center font-mono text-amber-600 dark:text-amber-400">
                          {row.credit > 0 ? <bdi dir="ltr" className="bidi-isolate">{formatCurrency(row.credit)}</bdi> : '—'}
                        </td>
                        <td className="px-3 py-2 text-center font-mono text-emerald-600 dark:text-emerald-400">
                          {row.debit > 0 ? <bdi dir="ltr" className="bidi-isolate">{formatCurrency(row.debit)}</bdi> : '—'}
                        </td>
                        <td className="px-3 py-2 text-center font-mono font-semibold">
                          <bdi dir="ltr" className="bidi-isolate">{formatCurrency(row.runningBalance)}</bdi>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </ModalShell>
      )}

      {viewInvoice && (
        <InvoiceView
          invoice={viewInvoice}
          type="purchase"
          party={suppliers.find(s => s.id === viewInvoice.supplierId)}
          onClose={() => setViewInvoice(null)}
        />
      )}
    </div>
  );
}
