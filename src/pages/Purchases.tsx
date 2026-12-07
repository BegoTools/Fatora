import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Plus, Search, Trash2, Edit2, X, ChevronLeft, ChevronRight, Download, DollarSign, Eye, FileText } from 'lucide-react';
import { hasSupplierReferences, useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { generateId, generateInvoiceNumber } from '@/db';
import type { PurchaseInvoice, Supplier, ExtraCharge } from '@/types';
import { InvoiceView } from '@/components/invoice/InvoiceView';
import { exportTableReport } from '@/services/exportReports';
import { getInvoiceEffectiveRemaining, isTreasuryAccountLocked } from '@/services/treasuryControls';
import { computeInvoiceTax, round2 } from '@/services/tax';
import { round6 } from '@/lib/money';
import { buildSupplierStatement } from '@/services/supplierStatement';
import { isValidEmail, isValidPhone } from '@/lib/validation';

export function Purchases() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch } = useApp();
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
  const [paymentAmount, setPaymentAmount] = useState(0);
  const [paymentAccountId, setPaymentAccountId] = useState('');
  const [viewInvoice, setViewInvoice] = useState<PurchaseInvoice | null>(null);
  const [editingOrder, setEditingOrder] = useState<PurchaseInvoice | null>(null);

  const [selectedSupplier, setSelectedSupplier] = useState('');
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

  const formatCurrency = (val: number) => `${round2(val || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;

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
        createdById: editingOrder.createdById || user?.id,
      };
      dispatch({ type: 'UPDATE_PURCHASE', payload: updated });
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
        lifecycleStatus: 'draft',
        notes: '',
        createdAt: new Date().toISOString(),
        createdBy: user?.name || 'System',
        createdById: user?.id,
      };
      dispatch({ type: 'ADD_PURCHASE', payload: newInvoice });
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
    dispatch({ type: 'DELETE_PURCHASE', payload: invoice.id });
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

  const handlePayInvoice = () => {
    if (!payingInvoice || paymentAmount <= 0) return;
    try {
      const effectiveRemaining = getInvoiceEffectiveRemaining(state.data, payingInvoice);
      if (effectiveRemaining <= 0) throw new Error(isRTL ? 'تم سداد هذه الفاتورة بالكامل.' : 'This purchase invoice is already fully settled.');
      const amount = round2(Math.min(paymentAmount, effectiveRemaining));
      const account = branchTreasuryAccounts.find(candidate => candidate.id === paymentAccountId && candidate.isActive && (!payingInvoice.branchId || !candidate.branchId || candidate.branchId === payingInvoice.branchId));
      if (!account) throw new Error('Choose an active treasury account in the purchase branch.');
      if (isTreasuryAccountLocked(state.data, account.id)) throw new Error('The selected treasury account is locked for this closed shift.');
      if (account.balance < amount) throw new Error(isRTL ? 'رصيد الحساب المختار غير كافٍ لتغطية الدفعة.' : 'Insufficient balance in the selected treasury account.');
      const newPaid = round2(payingInvoice.paid + amount);
      const newRemaining = round2(payingInvoice.total - newPaid);
      const method = account.type === 'safe' ? 'cash' : account.type === 'bank' ? 'card' : 'wallet';
      dispatch({ type: 'UPDATE_PURCHASE', payload: { ...payingInvoice, paid: newPaid, remaining: newRemaining, paymentStatus: (newRemaining <= 0 ? 'paid' : 'partial') as PurchaseInvoice['paymentStatus'], createdById: payingInvoice.createdById || user?.id, tenders: [...(payingInvoice.tenders || []), { id: generateId('tnd'), accountId: account.id, accountName: account.name, method, amount, createdAt: new Date().toISOString(), createdBy: user?.name || 'System', createdById: user?.id }] } });
      setPayingInvoice(null); setPaymentAmount(0); setPaymentAccountId(''); toast.success('Payment voucher posted.');
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Payment voucher could not be posted.'); }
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
    dispatch({
      type: 'UPDATE_PURCHASE',
      payload: {
        ...invoice,
        createdById: invoice.createdById || user?.id,
        lifecycleStatus: next,
        ...(next === 'approved' ? { approvedAt: new Date().toISOString(), approvedBy: user?.name || 'System' } : { postedAt: new Date().toISOString(), postedBy: user?.name || 'System' }),
      },
    });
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
      dispatch({ type: 'UPDATE_SUPPLIER', payload: { ...editingSupplier, ...payload } as Supplier });
      toast.success(t('notifications.saved'));
    } else {
      dispatch({ type: 'ADD_SUPPLIER', payload: { ...payload, id: generateId('sup'), createdAt: new Date().toISOString() } as Supplier });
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

  return (
    <div className="space-y-4">
      <div className={`bg-card rounded-xl border border-border p-1 inline-flex ${isRTL ? 'flex-row-reverse' : ''}`}>
        {(['orders', 'suppliers'] as const).map(v => (
          <button
            key={v}
            onClick={() => setView(v)}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${view === v ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}`}
          >{t(`purchases.${v}`)}</button>
        ))}
      </div>
      <div className={`bg-card rounded-xl border border-border p-4 flex flex-wrap items-center gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
        <div className="relative flex-1 min-w-[200px]">
          <Search className={`absolute top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground/60 ${isRTL ? 'right-3' : 'left-3'}`} />
          <input type="text" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} placeholder={t('common.search')} className={`w-full ${isRTL ? 'pr-9 pl-3' : 'pl-9 pr-3'} py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary`} />
        </div>
        <button onClick={handleExportPurchases} className="flex items-center gap-1.5 px-3 py-2 border border-border rounded-lg text-sm text-muted-foreground hover:bg-muted/50">
          <Download size={14} /> <span className="hidden sm:inline">{t('common.export')}</span>
        </button>
        {can('purchases', 'create') && (
          <button onClick={() => {
            if (view === 'orders') {
              setEditingOrder(null); setSelectedSupplier(''); setOrderItems([]); setShippingCost(0); setExtraCharges([]);
              setShowAddModal(true);
            } else {
              setEditingSupplier(null); setSupplierForm({ name: '', nameAr: '', phone: '', email: '', address: '', balance: 0, isActive: true }); setShowSupplierModal(true);
            }
          }} className="flex items-center gap-1.5 px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90">
            <Plus size={16} /> {view === 'orders' ? t('purchases.newOrder') : t('purchases.newSupplier')}
          </button>
        )}
      </div>
      {view === 'orders' && (
        <div className="bg-card rounded-xl border border-border overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50">
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('purchases.orderNumber')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.supplier')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.items')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.total')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.remaining')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.status')}</th>
                <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}></th>
              </tr></thead>
              <tbody className="divide-y divide-border">
                {paginatedInvoices.map(inv => {
                  const effectiveRemaining = getInvoiceEffectiveRemaining(state.data, inv);
                  return (
                  <tr key={inv.id} className="hover:bg-muted/50 transition-colors">
                    <td className="px-4 py-3 font-mono text-primary font-medium">{inv.invoiceNumber}</td>
                    <td className="px-4 py-3">{inv.supplierName}</td>
                    <td className="px-4 py-3 text-muted-foreground">{inv.items.length}</td>
                    <td className="px-4 py-3 font-mono font-medium">{formatCurrency(inv.total)}</td>
                    <td className="px-4 py-3 font-mono font-medium">{effectiveRemaining > 0 ? <span className="text-amber-600 dark:text-amber-400">{formatCurrency(effectiveRemaining)}</span> : <span className="text-emerald-600 dark:text-emerald-400">{formatCurrency(0)}</span>}</td>
                    <td className="px-4 py-3"><div className="flex flex-col gap-1"><span className={`text-xs px-2 py-0.5 rounded-full w-fit ${inv.paymentStatus === 'paid' ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400' : inv.paymentStatus === 'partial' ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400' : 'bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400'}`}>{t(`common.${inv.paymentStatus}`)}</span><span className="text-[11px] text-muted-foreground">{inv.lifecycleStatus || 'posted'}</span></div></td>
                    <td className="px-4 py-3">
                      <div className={`flex items-center gap-1 ${isRTL ? 'flex-row-reverse' : ''}`}>
                        <button onClick={() => setViewInvoice(inv)} className="p-1.5 rounded hover:bg-primary/10 text-primary"><Eye size={14} /></button>
                        {(inv.lifecycleStatus || 'posted') === 'posted' && effectiveRemaining > 0 && can('purchases', 'edit') && (
                          <button onClick={() => { setPayingInvoice(inv); setPaymentAmount(effectiveRemaining); setPaymentAccountId(branchTreasuryAccounts.find(account => account.isActive && !isTreasuryAccountLocked(state.data, account.id))?.id || ''); }} className="flex items-center gap-1 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10 rounded transition-colors">
                            <DollarSign size={14} /> {t('common.pay')}
                          </button>
                        )}
                        {inv.lifecycleStatus === 'draft' && can('purchases', 'edit') && (
                          <button onClick={() => startEditOrder(inv)} title={t('common.edit')} className="p-1.5 rounded hover:bg-primary/10 text-primary"><Edit2 size={14} /></button>
                        )}
                        {inv.lifecycleStatus === 'draft' && can('purchases', 'delete') && (
                          <button onClick={() => handleDeleteDraftOrder(inv)} title={t('common.delete')} className="p-1.5 rounded hover:bg-destructive/10 text-red-600 dark:text-red-400"><Trash2 size={14} /></button>
                        )}
                        {((inv.lifecycleStatus === 'draft') || (inv.lifecycleStatus === 'approved')) && can('purchases', 'edit') && (
                          <button onClick={() => advanceLifecycle(inv)} className="px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10 rounded">
                            {inv.lifecycleStatus === 'draft' ? (isRTL ? 'اعتماد' : 'Approve') : (isRTL ? 'ترحيل' : 'Post')}
                          </button>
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
            <div className={`px-4 py-3 border-t border-border flex justify-center gap-1 ${isRTL ? 'flex-row-reverse' : ''}`}>
              <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1} className="p-1 rounded hover:bg-accent disabled:opacity-30">{isRTL ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}</button>
              <span className="text-xs text-muted-foreground px-2">{currentPage} / {totalPages}</span>
              <button onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages} className="p-1 rounded hover:bg-accent disabled:opacity-30">{isRTL ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}</button>
            </div>
          )}
        </div>
      )}
      {payingInvoice && (() => {
        const payingEffectiveRemaining = getInvoiceEffectiveRemaining(state.data, payingInvoice);
        return (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-sm">
            <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-lg font-semibold text-foreground">{t('common.recordPayment')}</h3>
              <button onClick={() => setPayingInvoice(null)} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-4">
              <div className="space-y-2 text-sm">
                <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">{t('purchases.orderNumber')}</span>
                  <span className="font-mono font-medium text-primary">{payingInvoice.invoiceNumber}</span>
                </div>
                <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">{t('common.total')}</span>
                  <span className="font-mono font-medium">{formatCurrency(payingInvoice.total)}</span>
                </div>
                <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">{t('common.paid')}</span>
                  <span className="font-mono font-medium text-emerald-600 dark:text-emerald-400">{formatCurrency(payingInvoice.paid)}</span>
                </div>
                <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-muted-foreground">{t('common.remaining')}</span>
                  <span className="font-mono font-medium text-amber-600 dark:text-amber-400">{formatCurrency(payingEffectiveRemaining)}</span>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.paymentAmount')}</label>
                <input type="number" value={paymentAmount} onChange={e => setPaymentAmount(Math.min(Number(e.target.value), payingEffectiveRemaining))} min={0} max={payingEffectiveRemaining} step={0.01} className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary" />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">Treasury account</label>
                <select value={paymentAccountId} onChange={e => setPaymentAccountId(e.target.value)} className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card"><option value="">{t('common.select')}...</option>{branchTreasuryAccounts.filter(account => account.isActive && !isTreasuryAccountLocked(state.data, account.id)).map(account => <option key={account.id} value={account.id}>{isRTL ? account.nameAr : account.name} ({formatCurrency(account.balance)})</option>)}</select>
              </div>
              <div className={`flex justify-end gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button onClick={() => setPayingInvoice(null)} className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground">{t('common.cancel')}</button>
                <button onClick={handlePayInvoice} disabled={paymentAmount <= 0 || !paymentAccountId} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50">{t('common.confirm')}</button>
              </div>
            </div>
          </div>
        </div>
        );
      })()}
      {view === 'suppliers' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {suppliers.map(sup => {
            const unpaidCount = supplierUnpaidCounts[sup.id] || 0;
            return (
              <div key={sup.id} className="bg-card rounded-xl border border-border p-4 hover:shadow-md transition-shadow">
                <div className={`flex items-start justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <div>
                    <h4 className="font-medium text-foreground">{isRTL ? sup.nameAr : sup.name}</h4>
                    <p className="text-xs text-muted-foreground">{sup.phone}</p>
                  </div>
                  <div className={`flex gap-1 ${isRTL ? 'flex-row-reverse' : ''}`}>
                    <button
                      onClick={() => { setStatementSupplier(sup); setStmtFrom(''); setStmtTo(''); }}
                      title={isRTL ? 'كشف حساب المورد' : 'Supplier Statement'}
                      className="p-1.5 rounded hover:bg-primary/10 text-primary"
                    >
                      <FileText size={14} />
                    </button>
                    {can('purchases', 'edit') && (
                      <button onClick={() => { setEditingSupplier(sup); setSupplierForm({ ...sup }); setShowSupplierModal(true); }} className="p-1.5 rounded hover:bg-primary/10 text-primary"><Edit2 size={14} /></button>
                    )}
                    {can('purchases', 'delete') && (
                      <button onClick={() => {
                        if (hasSupplierReferences(state.data, sup.id)) {
                          toast.warning(t('notifications.cannotDeleteLinkedRecord'));
                          return;
                        }
                        if (confirm(t('notifications.confirmDelete'))) dispatch({ type: 'DELETE_SUPPLIER', payload: sup.id });
                      }} className="p-1.5 rounded hover:bg-destructive/10 text-red-600 dark:text-red-400"><Trash2 size={14} /></button>
                    )}
                  </div>
                </div>
                <div className="mt-3 pt-3 border-t border-border space-y-1 text-xs">
                  <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}><span className="text-muted-foreground">{t('common.email')}</span><span>{sup.email}</span></div>
                  <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                    <span className="text-muted-foreground">{t('treasury.balance')}</span>
                    <span className={`font-mono font-medium ${sup.balance > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>{formatCurrency(sup.balance)}</span>
                  </div>
                  {unpaidCount > 0 && (
                    <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                      <span className="text-muted-foreground">{t('common.unpaidInvoices')}</span>
                      <span className="font-mono font-medium text-red-600 dark:text-red-400">{unpaidCount}</span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {showAddModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 overflow-y-auto">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-2xl my-8">
            <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-lg font-semibold text-foreground">{t('purchases.newOrder')}</h3>
              <button onClick={() => { setShowAddModal(false); setExtraCharges([]); setNewExtraDesc(''); setNewExtraAmount(0); }} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.supplier')}</label>
                <div className={`flex gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <select value={selectedSupplier} onChange={e => setSelectedSupplier(e.target.value)} className="flex-1 px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-card">
                    <option value="">{t('common.select')}...</option>
                    {suppliers.map(s => <option key={s.id} value={s.id}>{isRTL ? s.nameAr : s.name}</option>)}
                  </select>
                  <button onClick={() => { setEditingSupplier(null); setSupplierForm({ name: '', nameAr: '', phone: '', email: '', address: '', balance: 0, isActive: true }); setShowSupplierModal(true); }} className="flex items-center gap-1.5 px-3 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90">
                    <Plus size={16} />
                  </button>
                </div>
              </div>
              <div className="space-y-2">
                <div className={`flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <label className="text-xs font-medium text-muted-foreground">{t('common.items')}</label>
                  <button onClick={addOrderItem} className="text-xs text-primary hover:underline">+ {t('common.add')}</button>
                </div>
                {orderItems.map((oi, idx) => {
                  const selectedItem = items.find(it => it.id === oi.itemId);
                  return (
                  <div key={idx} className="space-y-1.5 rounded-lg border border-border/60 p-2">
                  <div className="grid grid-cols-12 gap-2 items-end">
                    <div className={selectedItem?.subUnits?.length ? 'col-span-4' : 'col-span-5'}>
                      <select value={oi.itemId} onChange={e => updateOrderItem(idx, 'itemId', e.target.value)} className="w-full px-2 py-2 border border-border rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-primary bg-card">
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
                          className="w-full px-1.5 py-2 border border-border rounded-lg text-xs bg-card"
                        >
                          <option value={1}>{selectedItem.unit}</option>
                          {selectedItem.subUnits.map(su => <option key={su.name} value={su.factor}>{su.name} (×{su.factor})</option>)}
                        </select>
                      </div>
                    ) : null}
                    <div className={selectedItem?.subUnits?.length ? 'col-span-2' : 'col-span-3'}><input type="number" value={oi.quantity} onChange={e => updateOrderItem(idx, 'quantity', Number(e.target.value))} min={1} className="w-full px-2 py-2 border border-border rounded-lg text-xs font-mono" /></div>
                    <div className="col-span-3"><input type="number" value={oi.unitPrice} onChange={e => updateOrderItem(idx, 'unitPrice', Number(e.target.value))} min={0} step={0.01} className="w-full px-2 py-2 border border-border rounded-lg text-xs font-mono" /></div>
                    <div className="col-span-1"><button onClick={() => setOrderItems(orderItems.filter((_, i) => i !== idx))} className="p-2 text-red-600 dark:text-red-400 hover:bg-destructive/10 rounded"><Trash2 size={14} /></button></div>
                  </div>
                  {(showExpiryDate || oi.batchNumber || oi.expiryDate) && (
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={oi.batchNumber || ''}
                        onChange={e => updateOrderItem(idx, 'batchNumber', e.target.value)}
                        placeholder={isRTL ? 'رقم التشغيلة (Batch #)' : 'Batch Number'}
                        className="px-2 py-1.5 border border-border rounded text-xs bg-card"
                      />
                      <input
                        type="date"
                        value={oi.expiryDate || ''}
                        onChange={e => updateOrderItem(idx, 'expiryDate', e.target.value)}
                        aria-label={isRTL ? 'تاريخ الانتهاء' : 'Expiry Date'}
                        className="px-2 py-1.5 border border-border rounded text-xs font-mono bg-card"
                      />
                    </div>
                  )}
                  </div>
                  );
                })}
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('purchases.shippingCost')}</label>
                <input type="number" value={shippingCost} onChange={e => setShippingCost(Number(e.target.value))} min={0} step={0.01} className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono" />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.extraCharges')}</label>
                <div className={`flex gap-2 mb-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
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
                    className="flex-1 px-3 py-2 border border-border rounded-lg text-sm"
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
                    className="w-24 px-3 py-2 border border-border rounded-lg text-sm font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (newExtraAmount > 0) {
                        setExtraCharges([...extraCharges, { id: generateId('ec'), description: newExtraDesc.trim() || (isRTL ? 'رسوم إضافية' : 'Extra Charge'), amount: round2(newExtraAmount) }]);
                        setNewExtraDesc('');
                        setNewExtraAmount(0);
                      }
                    }}
                    className="px-3 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium"
                  >
                    {t('common.add')}
                  </button>
                </div>
                {pendingExtraChargeSum > 0 && (
                  <p className="text-[11px] text-primary mb-1.5">
                    {isRTL ? `سيُحتسب المبلغ (${formatCurrency(pendingExtraChargeSum)}) تلقائيًا مع الإجمالي عند الحفظ.` : `Entered charge (${formatCurrency(pendingExtraChargeSum)}) will be included automatically on save.`}
                  </p>
                )}
                {extraCharges.map((ec, idx) => (
                  <div key={idx} className={`flex items-center justify-between bg-muted/50 rounded px-2 py-1 mb-1 ${isRTL ? 'flex-row-reverse' : ''}`}>
                    <span className="text-sm">{ec.description}</span>
                    <div className={`flex items-center gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                      <span className="text-sm font-mono">{formatCurrency(ec.amount)}</span>
                      <button onClick={() => setExtraCharges(extraCharges.filter((_, i) => i !== idx))} className="p-1 text-red-600 hover:bg-destructive/10 rounded"><X size={14} /></button>
                    </div>
                  </div>
                ))}
              </div>
              <label className={`flex items-center gap-2 text-xs text-foreground cursor-pointer ${isRTL ? 'flex-row-reverse' : ''}`}>
                <input type="checkbox" checked={applyVat} onChange={e => setApplyVat(e.target.checked)} className="rounded border-border" />
                <span>{isRTL ? `تطبيق ضريبة القيمة المضافة (${Math.round((state.data.company?.vatRate ?? 0.14) * 100)}%) — مورد مسجل ضريبياً` : `Apply Input VAT (${Math.round((state.data.company?.vatRate ?? 0.14) * 100)}%)`}</span>
              </label>
              <div className="bg-muted/50 rounded-lg p-3 space-y-1 text-sm">
                <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}><span className="text-muted-foreground">{t('common.subtotal')}</span><span className="font-mono">{formatCurrency(orderTotal)}</span></div>
                {orderTaxAmount > 0 && (
                  <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}><span className="text-muted-foreground">{isRTL ? 'ضريبة المدخلات (VAT)' : 'Input VAT'}</span><span className="font-mono">{formatCurrency(orderTaxAmount)}</span></div>
                )}
                <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}><span className="text-muted-foreground">{t('purchases.shippingCost')}</span><span className="font-mono">{formatCurrency(shippingCost)}</span></div>
                {effectiveExtraChargesSum > 0 && (
                  <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}><span className="text-muted-foreground">{t('common.extraCharges')}</span><span className="font-mono">{formatCurrency(effectiveExtraChargesSum)}</span></div>
                )}
                <div className={`flex justify-between font-bold text-base border-t border-border pt-1 ${isRTL ? 'flex-row-reverse' : ''}`}><span>{t('common.total')}</span><span className="font-mono text-primary">{formatCurrency(grandTotal)}</span></div>
              </div>
              <div className={`flex justify-end gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button onClick={() => { setShowAddModal(false); setExtraCharges([]); setNewExtraDesc(''); setNewExtraAmount(0); }} className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground">{t('common.cancel')}</button>
                <button onClick={handleAddOrder} disabled={!selectedSupplier || orderItems.length === 0} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50">{t('common.save')}</button>
              </div>
            </div>
          </div>
        </div>
      )}
      {showSupplierModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-md">
            <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-lg font-semibold">{editingSupplier ? t('common.edit') : t('purchases.newSupplier')}</h3>
              <button onClick={() => setShowSupplierModal(false)} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-3">
              {editingSupplier && (
                <div className={`p-3 rounded-lg text-sm ${editingSupplier.balance > 0 ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400' : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400'}`}>
                  <div className={`flex justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                    <span>{t('treasury.balance')}</span>
                    <span className="font-mono font-medium">{formatCurrency(editingSupplier.balance)}</span>
                  </div>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div><label className="block text-xs text-muted-foreground mb-1">{t('common.name')} EN</label><input value={supplierForm.name} onChange={e => setSupplierForm({ ...supplierForm, name: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
                <div><label className="block text-xs text-muted-foreground mb-1">{t('common.name')} AR</label><input value={supplierForm.nameAr} onChange={e => setSupplierForm({ ...supplierForm, nameAr: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><label className="block text-xs text-muted-foreground mb-1">{t('common.phone')}</label><input value={supplierForm.phone} onChange={e => setSupplierForm({ ...supplierForm, phone: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
                <div><label className="block text-xs text-muted-foreground mb-1">{t('common.email')}</label><input value={supplierForm.email} onChange={e => setSupplierForm({ ...supplierForm, email: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
              </div>
              <div><label className="block text-xs text-muted-foreground mb-1">{t('common.address')}</label><input value={supplierForm.address} onChange={e => setSupplierForm({ ...supplierForm, address: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
              <div className={`flex justify-end gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button onClick={() => setShowSupplierModal(false)} className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground">{t('common.cancel')}</button>
                <button onClick={handleAddSupplier} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90">{t('common.save')}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {statementSupplier && supplierStatementData && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 overflow-y-auto">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-3xl my-8 overflow-hidden">
            <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <div>
                <h3 className="text-lg font-semibold text-foreground">{isRTL ? 'كشف حساب المورد' : 'Supplier Account Statement'}: {isRTL ? statementSupplier.nameAr : statementSupplier.name}</h3>
                <p className="text-xs text-muted-foreground">{statementSupplier.phone}</p>
              </div>
              <button onClick={() => setStatementSupplier(null)} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-4">
              <div className={`flex flex-wrap gap-3 items-end ${isRTL ? 'flex-row-reverse' : ''}`}>
                <div>
                  <label className="block text-xs text-muted-foreground mb-1">{isRTL ? 'من تاريخ' : 'From'}</label>
                  <input type="date" value={stmtFrom} onChange={e => setStmtFrom(e.target.value)} className="px-3 py-1.5 border border-border rounded-lg text-xs bg-background" />
                </div>
                <div>
                  <label className="block text-xs text-muted-foreground mb-1">{isRTL ? 'إلى تاريخ' : 'To'}</label>
                  <input type="date" value={stmtTo} onChange={e => setStmtTo(e.target.value)} className="px-3 py-1.5 border border-border rounded-lg text-xs bg-background" />
                </div>
                <div className={`grid grid-cols-2 sm:grid-cols-4 gap-2 flex-1 text-xs ${isRTL ? 'text-right' : 'text-left'}`}>
                  <div className="p-2 rounded-lg bg-muted/50"><span className="text-muted-foreground block">{isRTL ? 'أول المدة' : 'Opening'}</span><strong className="font-mono">{formatCurrency(supplierStatementData.openingBalance)}</strong></div>
                  <div className="p-2 rounded-lg bg-muted/50"><span className="text-muted-foreground block">{isRTL ? 'فواتير/دائن' : 'Credit'}</span><strong className="font-mono">{formatCurrency(supplierStatementData.totalCredit)}</strong></div>
                  <div className="p-2 rounded-lg bg-muted/50"><span className="text-muted-foreground block">{isRTL ? 'مدفوعات/مدين' : 'Debit'}</span><strong className="font-mono text-emerald-600">{formatCurrency(supplierStatementData.totalDebit)}</strong></div>
                  <div className="p-2 rounded-lg bg-primary/10"><span className="text-muted-foreground block">{isRTL ? 'الرصيد المستحق' : 'Closing'}</span><strong className="font-mono text-primary">{formatCurrency(supplierStatementData.closingBalance)}</strong></div>
                </div>
              </div>
              <div className="max-h-80 overflow-y-auto border border-border rounded-lg">
                <table className="w-full text-xs">
                  <thead className="bg-muted/50 sticky top-0">
                    <tr>
                      <th className={`px-3 py-2 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.date')}</th>
                      <th className={`px-3 py-2 ${isRTL ? 'text-right' : 'text-left'}`}>{t('treasury.reference')}</th>
                      <th className={`px-3 py-2 ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.description')}</th>
                      <th className="px-3 py-2 text-center">{isRTL ? 'دائن (للمورد)' : 'Credit'}</th>
                      <th className="px-3 py-2 text-center">{isRTL ? 'مدين (سداد)' : 'Debit'}</th>
                      <th className="px-3 py-2 text-center">{t('treasury.balance')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {supplierStatementData.entries.length === 0 ? (
                      <tr><td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">{isRTL ? 'لا توجد حركات في هذه الفترة' : 'No entries in range'}</td></tr>
                    ) : (
                      supplierStatementData.entries.map(row => (
                        <tr key={row.id}>
                          <td className="px-3 py-2 text-muted-foreground">{row.date}</td>
                          <td className="px-3 py-2 font-mono">{row.reference}</td>
                          <td className="px-3 py-2">{row.description}</td>
                          <td className="px-3 py-2 text-center font-mono text-amber-600">{row.credit > 0 ? formatCurrency(row.credit) : '—'}</td>
                          <td className="px-3 py-2 text-center font-mono text-emerald-600">{row.debit > 0 ? formatCurrency(row.debit) : '—'}</td>
                          <td className="px-3 py-2 text-center font-mono font-semibold">{formatCurrency(row.runningBalance)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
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
