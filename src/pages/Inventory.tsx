import { displayLocale } from '@/lib/displayLocale';
import { businessDay } from '@/services/reporting';
import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  Plus, Search, Edit2, Trash2, Package, AlertTriangle, X, ChevronRight, ChevronLeft,
  Download, Upload, Layers, Tag, Ruler, Boxes, Printer,
  Warehouse as WarehouseIcon, ArrowLeftRight, ClipboardList,
} from 'lucide-react';
import { hasItemReferences, useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { generateId } from '@/db';
import type { Item, Category, ItemSubUnit } from '@/types';
import {
  MAIN_WAREHOUSE_ID,
  approveStockCount,
  approveStockTransfer,
  cancelStockCount,
  cancelStockTransfer,
  createStockCount,
  createStockTransfer,
  dispatchStockTransfer,
  getAuthorizedWarehouses,
  getItemInTransitQuantity,
  getItemWarehouseLines,
  getItemWarehouseQuantity,
  hasWarehouseAccess,
  postStockCount,
  receiveStockTransfer,
  recountStockCount,
  roundStock,
  type StockCount,
  type StockTransfer,
  type WarehouseMembership,
} from '@/services/warehouse';
import { PageAIInput } from '@/components/ai/PageAIInput';
import { exportInventoryToExcel } from '@/services/exportInventory';
import { MAX_IMPORT_ROWS, sanitizeWorkbookRows } from '@/services/excel';
import { parseStrictNumber } from '@/lib/validation';
import { round2 } from '@/lib/money';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { CodeToken } from '@/components/ui/CodeToken';
import { StateFeedback } from '@/components/ui/StateFeedback';
import { InventoryWarehousesTab } from '@/components/inventory/InventoryWarehousesTab';
import { InventoryTransfersTab } from '@/components/inventory/InventoryTransfersTab';
import { InventoryCountsTab } from '@/components/inventory/InventoryCountsTab';
import { InventoryCatalogTab } from '@/components/inventory/InventoryCatalogTab';
import { InventoryModals, type StockAction, type ValidatedImportRow } from '@/components/inventory/InventoryModals';

const NEW_CATEGORY_VALUE = '__new__';
const CATEGORY_COLORS = ['#00377D', '#0A4DA6', '#006C47', '#D97706', '#BA1A1A', '#434752', '#01A870'];
const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;

type FilterStatus = 'all' | 'in_stock' | 'low_stock' | 'out_of_stock';
type InventoryTab = 'items' | 'warehouses' | 'transfers' | 'counts' | 'catalog';

const emptyForm = (defaultCat: string): Partial<Item> => ({
  name: '', nameAr: '', barcode: '', barcodes: [], categoryId: defaultCat,
  unit: 'piece', purchasePrice: 0, salePrice: 0, wholesalePrice: 0,
  stockQuantity: 0, minStockLevel: 0, description: '', isActive: true,
  subUnits: [], size: '', color: '', manufacturer: '', profitMargin: 0, supplierId: '',
  batchNumber: '', expiryDate: '',
});

const inp =
  'px-3 py-2 border border-border rounded-[10px] text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground';

export function Inventory() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, tryCommit } = useApp();
  const { user, can, isOwner } = useAuth();
  const { items, categories, suppliers, warehouses = [], warehouseMemberships = [], branches = [], users = [], stockTransfers = [], stockCounts = [], activeBranchId } = state.data;
  const authorizedWarehouses = useMemo(
    () => getAuthorizedWarehouses(state.data, user, activeBranchId),
    [state.data, user, activeBranchId],
  );
  const defaultWarehouseId = authorizedWarehouses.find(w => w.id === MAIN_WAREHOUSE_ID)?.id || authorizedWarehouses[0]?.id || MAIN_WAREHOUSE_ID;
  const canManageWarehousePermissions = isOwner || can('users', 'edit') || can('settings', 'edit');
  const currency = state.data.company.currencySymbol || '';
  const showColorSize = Boolean(state.data.sectorProfile?.showColorSize);
  const showExpiryDate = Boolean(state.data.sectorProfile?.showExpiryDate);

  const [activeTab, setActiveTab] = useState<InventoryTab>('items');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [filterStatus, setFilterStatus] = useState<FilterStatus>('all');
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingItem, setEditingItem] = useState<Item | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;

  const [formData, setFormData] = useState<Partial<Item>>(emptyForm(categories[0]?.id || NEW_CATEGORY_VALUE));
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newCategoryNameAr, setNewCategoryNameAr] = useState('');

  // stock operations
  const [stockModal, setStockModal] = useState<{ action: StockAction; item: Item | null }>({ action: 'receipt', item: null });
  const [stockWarehouseId, setStockWarehouseId] = useState(defaultWarehouseId);
  const [stockQty, setStockQty] = useState('');
  const [stockUnitCost, setStockUnitCost] = useState('');
  const [stockNote, setStockNote] = useState('');

  // bulk variants & price
  const [variantsModal, setVariantsModal] = useState<Item | null>(null);
  const [variantSizes, setVariantSizes] = useState('');
  const [variantColors, setVariantColors] = useState('');
  const [priceModal, setPriceModal] = useState(false);
  const [priceValue, setPriceValue] = useState('');
  const [priceMode, setPriceMode] = useState<'margin' | 'increase'>('margin');
  const [priceCategory, setPriceCategory] = useState<string>('all');
  const [pricePreviewConfirm, setPricePreviewConfirm] = useState(false);

  // excel import & barcode printing
  const [importModal, setImportModal] = useState(false);
  const [importRows, setImportRows] = useState<ValidatedImportRow[]>([]);
  const [importPostOpeningJournal, setImportPostOpeningJournal] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [barcodeModal, setBarcodeModal] = useState(false);

  // warehouses, transfers, counts, catalog state
  const [whName, setWhName] = useState('');
  const [whNameAr, setWhNameAr] = useState('');
  const [whCode, setWhCode] = useState('');
  const [whAddress, setWhAddress] = useState('');
  const [whBranchId, setWhBranchId] = useState('');
  const [editingWarehouseId, setEditingWarehouseId] = useState<string | null>(null);

  const [trFrom, setTrFrom] = useState(defaultWarehouseId);
  const [trTo, setTrTo] = useState('');
  const [trItemId, setTrItemId] = useState('');
  const [trQty, setTrQty] = useState('1');
  const [trLines, setTrLines] = useState<{ itemId: string; quantity: number }[]>([]);
  const [trNotes, setTrNotes] = useState('');
  const [receivingTransfer, setReceivingTransfer] = useState<StockTransfer | null>(null);
  const [receiveQtys, setReceiveQtys] = useState<Record<string, string>>({});

  const [cntWarehouseId, setCntWarehouseId] = useState(defaultWarehouseId);
  const [cntItemId, setCntItemId] = useState('');
  const [cntQty, setCntQty] = useState('');
  const [cntReason, setCntReason] = useState('');
  const [cntLines, setCntLines] = useState<{ itemId: string; expectedQuantity: number; countedQuantity: number; reason?: string }[]>([]);
  const [cntNotes, setCntNotes] = useState('');
  const [recountingCount, setRecountingCount] = useState<StockCount | null>(null);
  const [recountQtys, setRecountQtys] = useState<Record<string, string>>({});
  const [recountNotes, setRecountNotes] = useState('');

  const [catName, setCatName] = useState('');
  const [catNameAr, setCatNameAr] = useState('');
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [newCustomUnit, setNewCustomUnit] = useState('');

  const rootCategories = categories.filter(c => !c.parentId);
  const getCategoryName = (catId: string) => {
    const cat = categories.find(c => c.id === catId);
    if (!cat) return isRTL ? 'بدون فئة' : 'Uncategorized';
    return isRTL ? cat.nameAr : cat.name;
  };

  const baseUnitOptions = [
    { value: 'piece', label: isRTL ? 'قطعة' : 'Piece' },
    { value: 'box', label: isRTL ? 'صندوق' : 'Box' },
    { value: 'kg', label: isRTL ? 'كيلو جرام' : 'Kilogram' },
    { value: 'liter', label: isRTL ? 'لتر' : 'Liter' },
    { value: 'meter', label: isRTL ? 'متر' : 'Meter' },
    { value: 'carton', label: isRTL ? 'كرتونة' : 'Carton' },
  ];
  const customUnits = state.data.company.customUnits || [];
  const unitOptions = [
    ...baseUnitOptions,
    ...customUnits
      .filter(u => !baseUnitOptions.some(b => b.value.toLowerCase() === u.value.toLowerCase()))
      .map(u => ({ value: u.value, label: isRTL ? (u.labelAr || u.label) : (u.label || u.labelAr) })),
  ];

  const filteredItems = useMemo(() => {
    let result = [...items];
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      result = result.filter(i =>
        i.name.toLowerCase().includes(q) ||
        i.nameAr.toLowerCase().includes(q) ||
        i.barcode.toLowerCase().includes(q) ||
        (i.barcodes || []).some(b => b.toLowerCase().includes(q)),
      );
    }
    if (selectedCategory !== 'all') {
      const catIds = [selectedCategory, ...categories.filter(c => c.parentId === selectedCategory).map(c => c.id)];
      result = result.filter(i => catIds.includes(i.categoryId));
    }
    if (filterStatus !== 'all') {
      result = result.filter(i => {
        if (filterStatus === 'in_stock') return i.stockQuantity > i.minStockLevel;
        if (filterStatus === 'low_stock') return i.stockQuantity > 0 && i.stockQuantity <= i.minStockLevel;
        if (filterStatus === 'out_of_stock') return i.stockQuantity === 0;
        return true;
      });
    }
    return result;
  }, [items, searchQuery, selectedCategory, filterStatus, categories]);

  const totalPages = Math.ceil(filteredItems.length / itemsPerPage);
  const paginatedItems = filteredItems.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  const totalItems = items.length;
  const lowStockCount = items.filter(i => i.stockQuantity > 0 && i.stockQuantity <= i.minStockLevel).length;
  const outOfStockCount = items.filter(i => i.stockQuantity === 0).length;
  const inventoryValue = items.reduce((sum, i) => sum + ((i.averageCost ?? i.purchasePrice) * i.stockQuantity), 0);

  const formatMoney = (n: number) =>
    `${currency} ${n.toLocaleString(displayLocale(isRTL), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const canViewCost = isOwner || can('inventory', 'edit');
  const canImportInventory = isOwner || can('inventory', 'create');
  const canBulkPrice = isOwner || can('inventory', 'edit');
  const operatorName = user?.name || 'System';

  const getItemWarehouseQty = (item: Item, warehouseId: string): number =>
    getItemWarehouseQuantity(item, warehouseId, getItemInTransitQuantity(state.data, item.id));

  const getWarehouseStock = (warehouseId: string, itemId: string): number => {
    const item = items.find(i => i.id === itemId);
    return item ? getItemWarehouseQty(item, warehouseId) : 0;
  };

  const getItemNameById = (itemId: string) => {
    const it = items.find(i => i.id === itemId);
    return it ? (isRTL ? it.nameAr : it.name) : itemId;
  };

  const getWarehouseNameById = (warehouseId: string) => {
    const wh = warehouses.find(w => w.id === warehouseId);
    if (!wh) return warehouseId === MAIN_WAREHOUSE_ID ? (isRTL ? 'المخزن الرئيسي' : 'Main Warehouse') : warehouseId;
    return isRTL ? wh.nameAr : wh.name;
  };

  const handleAdd = () => {
    setEditingItem(null);
    setNewCategoryName('');
    setNewCategoryNameAr('');
    setFormData(emptyForm(categories[0]?.id || NEW_CATEGORY_VALUE));
    setShowAddModal(true);
  };

  const handleEdit = (item: Item) => {
    setEditingItem(item);
    setNewCategoryName('');
    setNewCategoryNameAr('');
    setFormData({ ...emptyForm(''), ...item, barcodes: item.barcodes || [], subUnits: item.subUnits || [] });
    setShowAddModal(true);
  };

  const handleDelete = (itemId: string) => {
    if (hasItemReferences(state.data, itemId)) {
      toast.warning(isRTL ? 'لا يمكن حذف صنف له حركة بيع أو شراء أو مرتجع. عطّله بدلًا من ذلك.' : 'This item has sales, purchases, or returns. Deactivate it instead.');
      return;
    }
    if (window.confirm(t('notifications.confirmDelete'))) {
      dispatch({ type: 'DELETE_ITEM', payload: itemId });
    }
  };

  const resolveCategoryId = (): string => {
    if (formData.categoryId !== NEW_CATEGORY_VALUE) return formData.categoryId || '';
    const en = newCategoryName.trim();
    const ar = newCategoryNameAr.trim();
    if (!en && !ar) return '';
    const newCategory: Category = {
      id: generateId('cat'),
      name: en || ar,
      nameAr: ar || en,
      parentId: null,
      color: CATEGORY_COLORS[categories.length % CATEGORY_COLORS.length],
      createdAt: new Date().toISOString(),
    };
    dispatch({ type: 'ADD_CATEGORY', payload: newCategory });
    return newCategory.id;
  };

  const applyMargin = () => {
    const m = Number(formData.profitMargin) || 0;
    const pp = Number(formData.purchasePrice) || 0;
    setFormData({ ...formData, salePrice: Math.round(pp * (1 + m / 100) * 100) / 100 });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = (formData.name || '').trim();
    const cleanBarcode = (formData.barcode || '').trim();
    if (!cleanName || !cleanBarcode) {
      toast.error(isRTL ? 'اسم الصنف والباركود مطلوبان' : 'Item name and barcode are required');
      return;
    }
    if ((Number(formData.purchasePrice) || 0) < 0 || (Number(formData.salePrice) || 0) < 0 || (Number(formData.stockQuantity) || 0) < 0) {
      toast.error(isRTL ? 'الأسعار والمخزون يجب أن تكون قيماً غير سالبة' : 'Prices and stock cannot be negative');
      return;
    }
    const extraBarcodes = (formData.barcodes || []).map(b => b.trim()).filter(Boolean);
    const allCandidateCodes = new Set([cleanBarcode.toLowerCase(), ...extraBarcodes.map(b => b.toLowerCase())]);
    const duplicate = items.find(existing => {
      if (editingItem && existing.id === editingItem.id) return false;
      if (allCandidateCodes.has((existing.barcode || '').trim().toLowerCase())) return true;
      return (existing.barcodes || []).some(b => allCandidateCodes.has(b.trim().toLowerCase()));
    });
    if (duplicate) {
      toast.error(isRTL ? `الباركود مستخدم بالفعل للصنف: ${duplicate.nameAr || duplicate.name}` : `Barcode already exists on item: ${duplicate.name}`);
      return;
    }
    if (formData.categoryId === NEW_CATEGORY_VALUE && !newCategoryName.trim() && !newCategoryNameAr.trim()) {
      toast.warning(isRTL ? 'يرجى كتابة اسم الفئة الجديدة' : 'Please enter the new category name');
      return;
    }
    const categoryId = resolveCategoryId();
    const payload: Item = {
      ...emptyForm(categoryId),
      ...formData,
      name: cleanName,
      nameAr: (formData.nameAr || cleanName).trim(),
      barcode: cleanBarcode,
      categoryId,
      barcodes: extraBarcodes,
      subUnits: formData.subUnits || [],
      batchNumber: (formData.batchNumber || '').trim() || undefined,
      expiryDate: (formData.expiryDate || '').trim() || undefined,
    } as Item;
    if (editingItem) {
      if (!tryCommit({ type: 'UPDATE_ITEM', payload: { ...editingItem, ...payload, stockQuantity: editingItem.stockQuantity } })) return;
      toast.success(isRTL ? 'تم تحديث بيانات الصنف بنجاح' : 'Item updated successfully');
    } else {
      if (!tryCommit({ type: 'ADD_ITEM', payload: { ...payload, id: generateId('item'), createdAt: new Date().toISOString() } })) return;
      toast.success(isRTL ? 'تمت إضافة الصنف بنجاح' : 'Item added successfully');
    }
    setShowAddModal(false);
  };

  const handleGenerateBarcode = () => {
    const random = Math.floor(Math.random() * 9000000000000) + 1000000000000;
    setFormData({ ...formData, barcode: random.toString() });
  };

  const addSubUnit = () => setFormData({ ...formData, subUnits: [...(formData.subUnits || []), { name: '', factor: 1 }] });
  const updateSubUnit = (idx: number, patch: Partial<ItemSubUnit>) =>
    setFormData({ ...formData, subUnits: (formData.subUnits || []).map((s, i) => i === idx ? { ...s, ...patch } : s) });
  const removeSubUnit = (idx: number) => setFormData({ ...formData, subUnits: (formData.subUnits || []).filter((_, i) => i !== idx) });

  const addBarcode = () => setFormData({ ...formData, barcodes: [...(formData.barcodes || []), ''] });
  const updateBarcode = (idx: number, val: string) =>
    setFormData({ ...formData, barcodes: (formData.barcodes || []).map((b, i) => i === idx ? val : b) });
  const removeBarcode = (idx: number) => setFormData({ ...formData, barcodes: (formData.barcodes || []).filter((_, i) => i !== idx) });

  const openStock = (action: StockAction, item: Item) => {
    setStockModal({ action, item });
    setStockWarehouseId(defaultWarehouseId);
    setStockQty('');
    setStockUnitCost(String(item.averageCost ?? item.purchasePrice ?? ''));
    setStockNote('');
  };

  const submitStock = () => {
    const rawQty = Number(stockQty);
    if (!stockModal.item || stockQty.trim() === '' || !Number.isFinite(rawQty) || (stockModal.action === 'adjust' ? rawQty < 0 : rawQty <= 0)) {
      toast.error(isRTL ? 'أدخل كمية صالحة' : 'Enter a valid quantity');
      return;
    }
    const targetWh = stockWarehouseId || defaultWarehouseId;
    if (!targetWh || !hasWarehouseAccess(state.data, targetWh, user, activeBranchId)) {
      toast.error(isRTL ? 'اختر مخزناً مصرحاً به لتنفيذ حركة المخزون.' : 'Select an authorized warehouse for this stock movement.');
      return;
    }
    const qty = roundStock(rawQty);
    const { action, item } = stockModal;
    const allowNegative = state.data.sectorProfile?.allowNegativeStock === true;
    const currentWhQty = getItemWarehouseQuantity(item, targetWh, getItemInTransitQuantity(state.data, item.id));
    if ((action === 'issue' || action === 'damage') && !allowNegative && qty > currentWhQty + 1e-6) {
      toast.error(isRTL ? `الكمية المطلوبة تتجاوز الرصيد المتاح في المخزن المختار (${currentWhQty})` : `Quantity exceeds available stock in selected warehouse (${currentWhQty})`);
      return;
    }
    const parsedCost = Number(stockUnitCost);
    if (action === 'receipt' && stockUnitCost.trim() && (!Number.isFinite(parsedCost) || parsedCost < 0)) {
      toast.error(isRTL ? 'أدخل تكلفة صالحة أو اترك الحقل فارغًا.' : 'Enter a valid cost or leave it empty.');
      return;
    }
    const payload = { itemId: item.id, quantity: qty, note: stockNote, warehouseId: targetWh };
    const saved = action === 'adjust'
      ? tryCommit({ type: 'STOCK_ADJUST', payload: { itemId: item.id, newQuantity: qty, note: stockNote, warehouseId: targetWh } })
      : action === 'receipt'
        ? tryCommit({ type: 'STOCK_RECEIPT', payload: { ...payload, unitCost: stockUnitCost.trim() ? parsedCost : undefined } })
        : tryCommit({ type: action === 'issue' ? 'STOCK_ISSUE' : 'STOCK_DAMAGE', payload });
    if (!saved) return;
    toast.success(isRTL ? 'تم تنفيذ حركة المخزون بنجاح' : 'Stock operation completed');
    setStockModal({ action: 'receipt', item: null });
  };

  const generateVariants = () => {
    if (!variantsModal) return;
    const base = variantsModal;
    const sizes = variantSizes.split(/[,\n]/).map(s => s.trim()).filter(Boolean);
    const colors = variantColors.split(/[,\n]/).map(s => s.trim()).filter(Boolean);
    const combos: { size?: string; color?: string }[] = [];
    if (sizes.length && colors.length) sizes.forEach(s => colors.forEach(c => combos.push({ size: s, color: c })));
    else if (sizes.length) sizes.forEach(s => combos.push({ size: s }));
    else if (colors.length) colors.forEach(c => combos.push({ color: c }));
    if (combos.length === 0) {
      toast.warning(isRTL ? 'أدخل مقاسات أو ألواناً لإنشاء المتغيرات' : 'Enter sizes or colors to generate variants');
      return;
    }
    for (const combo of combos) {
      const name = [base.name, combo.size, combo.color].filter(Boolean).join(' ');
      const nameAr = [base.nameAr, combo.size, combo.color].filter(Boolean).join(' ');
      const newItem: Item = {
        ...emptyForm(base.categoryId),
        ...base,
        id: generateId('item'),
        name, nameAr,
        size: combo.size, color: combo.color,
        stockQuantity: 0,
        stockByWarehouse: undefined,
        barcode: Math.floor(Math.random() * 9000000000000 + 1000000000000).toString(),
        barcodes: [], subUnits: base.subUnits || [],
        createdAt: new Date().toISOString(),
      };
      if (!tryCommit({ type: 'ADD_ITEM', payload: newItem })) return;
    }
    toast.success(isRTL ? `تم إنشاء ${combos.length} متغير بنجاح` : `Generated ${combos.length} variant(s)`);
    setVariantsModal(null);
    setVariantSizes('');
    setVariantColors('');
  };

  const bulkPricePreview = useMemo(() => {
    const val = Number(priceValue);
    if (!Number.isFinite(val) || val <= 0) return [];
    const targets = items.filter(i => priceCategory === 'all' || i.categoryId === priceCategory);
    return targets.map(item => {
      const nextPrice = priceMode === 'margin'
        ? Math.round((item.purchasePrice || 0) * (1 + val / 100) * 100) / 100
        : Math.round(((item.salePrice || 0) + val) * 100) / 100;
      return { item, currentPrice: item.salePrice || 0, nextPrice };
    });
  }, [items, priceCategory, priceMode, priceValue]);

  const applyBulkPrice = () => {
    if (!canBulkPrice) {
      toast.error(t('settings.errForbidden'));
      return;
    }
    const val = Number(priceValue);
    if (!Number.isFinite(val) || val <= 0) {
      toast.error(isRTL ? 'أدخل قيمة موجبة صالحة' : 'Enter a valid positive value');
      return;
    }
    if (bulkPricePreview.length === 0) {
      toast.warning(isRTL ? 'لا توجد أصناف مطابقة للتحديث' : 'No matching items to update');
      return;
    }
    bulkPricePreview.forEach(({ item, nextPrice }) => {
      dispatch({
        type: 'UPDATE_ITEM',
        payload: {
          ...item,
          ...(priceMode === 'margin' ? { profitMargin: val } : {}),
          salePrice: nextPrice,
        },
      });
    });
    toast.success(
      isRTL
        ? `تم تحديث أسعار ${bulkPricePreview.length} صنف بنجاح`
        : `Updated prices for ${bulkPricePreview.length} items`,
    );
    setPricePreviewConfirm(false);
    setPriceModal(false);
  };

  const exportExcel = async () => {
    try {
      const saved = await exportInventoryToExcel({
        items: filteredItems,
        categories,
        currencySymbol: currency,
        isRTL,
        includeCost: canViewCost,
      });
      if (saved) toast.success(isRTL ? 'تم تصدير الجرد إلى Excel' : 'Inventory exported to Excel');
    } catch {
      toast.error(isRTL ? 'تعذر إنشاء ملف الجرد' : 'Could not create the inventory workbook');
    }
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      toast.error(isRTL ? 'ملف الاستيراد كبير جدًا. الحد الأقصى 10 ميجابايت.' : 'Import file too large. Max 10 MB.');
      e.target.value = '';
      return;
    }
    const isCsv = file.name.toLowerCase().endsWith('.csv');
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const XLSX = await import('xlsx');
        const wb = isCsv
          ? XLSX.read(String(ev.target?.result || ''), {
              type: 'string', raw: true, cellFormula: false, cellHTML: false, sheetRows: MAX_IMPORT_ROWS + 1,
            })
          : XLSX.read(ev.target?.result as ArrayBuffer, {
              type: 'array', raw: true, cellFormula: false, cellHTML: false, bookVBA: false, WTF: false, sheetRows: MAX_IMPORT_ROWS + 1,
            });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { raw: true, defval: '' });
        const rows = sanitizeWorkbookRows(rawRows);
        const pick = (row: Record<string, unknown>, ...prefixes: string[]): unknown => {
          for (const key of prefixes) {
            if (row[key] !== undefined && row[key] !== '') return row[key];
          }
          for (const [k, v] of Object.entries(row)) {
            if (v !== undefined && v !== '' && prefixes.some(p => k.toLowerCase().startsWith(p.toLowerCase()))) return v;
          }
          return undefined;
        };

        const existingBarcodes = new Set(items.map(i => i.barcode.trim().toLowerCase()).filter(Boolean));
        const fileBarcodes = new Set<string>();

        const validated: ValidatedImportRow[] = rows.map((r, idx) => {
          const errors: string[] = [];
          const nameEn = String(pick(r, 'name', 'Item Name (EN)', 'اسم الصنف') || '').trim();
          const nameAr = String(pick(r, 'nameAr', 'اسم الصنف (AR) / Item Name', 'اسم الصنف (AR)') || nameEn).trim();
          const barcode = String(pick(r, 'barcode', 'الكود / Code', 'Code', 'الكود') || '').trim();
          const categoryLabel = String(pick(r, 'category', 'categoryId', 'الفئة / Category', 'الفئة') || '').trim();
          const matchedCat = categories.find(c =>
            c.id === categoryLabel ||
            c.name.toLowerCase() === categoryLabel.toLowerCase() ||
            c.nameAr.toLowerCase() === categoryLabel.toLowerCase() ||
            getCategoryName(c.id).toLowerCase() === categoryLabel.toLowerCase(),
          );

          if (!nameEn && !nameAr) errors.push(isRTL ? 'اسم الصنف مطلوب' : 'Name required');
          if (!barcode) {
            errors.push(isRTL ? 'الباركود مطلوب' : 'Barcode required');
          } else {
            const normBc = barcode.toLowerCase();
            if (existingBarcodes.has(normBc)) errors.push(isRTL ? 'الباركود موجود مسبقًا في المخزون' : 'Duplicate barcode (already exists)');
            else if (fileBarcodes.has(normBc)) errors.push(isRTL ? 'باركود مكرر داخل الملف' : 'Duplicate barcode in file');
            else fileBarcodes.add(normBc);
          }

          const parseField = (raw: unknown, labelAr: string, labelEn: string, max?: number) => {
            const res = parseStrictNumber(raw, { allowNegative: false, max, defaultWhenEmpty: 0 });
            if (!res.ok) {
              const reasonLabel = res.reason === 'negative'
                ? (isRTL ? 'سالب' : 'negative')
                : res.reason === 'exceeds_max'
                  ? (isRTL ? `يتجاوز الحد (${max})` : `exceeds max (${max})`)
                  : (isRTL ? 'قيمة رقمية غير صالحة' : 'invalid number');
              errors.push(`${isRTL ? labelAr : labelEn}: ${reasonLabel}`);
              return 0;
            }
            return res.value;
          };

          const purchasePrice = parseField(pick(r, 'purchasePrice', 'سعر الشراء / Purchase Price', 'Purchase Price'), 'سعر الشراء', 'Purchase price');
          const salePrice = parseField(pick(r, 'salePrice', 'سعر البيع / Sale Price', 'Sale Price'), 'سعر البيع', 'Sale price');
          const wholesalePrice = parseField(pick(r, 'wholesalePrice', 'سعر الجملة / Wholesale Price', 'Wholesale Price'), 'سعر الجملة', 'Wholesale price');
          const stockQuantity = parseField(pick(r, 'stockQuantity', 'الكمية / Qty', 'Qty', 'الكمية'), 'الكمية', 'Stock qty', 1_000_000);
          const minStockLevel = parseField(pick(r, 'minStockLevel', 'الحد الأدنى / Min Stock', 'Min Stock'), 'الحد الأدنى', 'Min stock');
          const profitMargin = parseField(pick(r, 'profitMargin', 'هامش الربح'), 'هامش الربح', 'Margin');

          return {
            rowIndex: idx + 1,
            valid: errors.length === 0,
            errors,
            data: {
              barcode,
              name: nameEn || nameAr,
              nameAr: nameAr || nameEn,
              categoryId: matchedCat?.id || '',
              unit: String(pick(r, 'unit', 'الوحدة / Unit', 'الوحدة') || 'piece'),
              purchasePrice, salePrice, wholesalePrice, stockQuantity, minStockLevel,
              size: pick(r, 'size', 'المقاس') ? String(pick(r, 'size', 'المقاس')) : '',
              color: pick(r, 'color', 'اللون') ? String(pick(r, 'color', 'اللون')) : '',
              manufacturer: pick(r, 'manufacturer', 'الشركة المصنعة') ? String(pick(r, 'manufacturer', 'الشركة المصنعة')) : '',
              batchNumber: String(pick(r, 'batchNumber', 'التشغيلة / Batch #', 'رقم التشغيلة', 'Batch #') ?? ''),
              expiryDate: pick(r, 'expiryDate', 'تاريخ الانتهاء', 'Expiry Date') ? String(pick(r, 'expiryDate', 'تاريخ الانتهاء', 'Expiry Date')) : '',
              profitMargin,
              barcodes: r.barcodes ? String(r.barcodes).split(';').map((s: string) => s.trim()).filter(Boolean) : [],
              subUnits: [],
              ...(categoryLabel ? { _categoryLabel: categoryLabel } : {}),
            },
          };
        });
        setImportRows(validated);
        setImportPostOpeningJournal(false);
        if (validated.length === 0) toast.warning(isRTL ? 'لم يتم العثور على صفوف في الملف.' : 'No rows found in file.');
      } catch (err) {
        toast.error(err instanceof Error ? err.message : (isRTL ? 'تعذر قراءة ملف الاستيراد.' : 'Failed to parse import file.'));
      }
    };
    if (isCsv) reader.readAsText(file, 'utf-8');
    else reader.readAsArrayBuffer(file);
  };

  const validImportRows = useMemo(() => importRows.filter(r => r.valid), [importRows]);
  const invalidImportCount = importRows.length - validImportRows.length;
  const totalImportOpeningValue = useMemo(
    () => round2(validImportRows.reduce((s, r) => s + (r.data.purchasePrice || 0) * (r.data.stockQuantity || 0), 0)),
    [validImportRows],
  );

  const confirmImport = () => {
    if (validImportRows.length === 0) {
      toast.error(isRTL ? 'لا توجد صفوف صالحة للاستيراد.' : 'No valid rows to import.');
      return;
    }
    if (totalImportOpeningValue > 0 && !importPostOpeningJournal) {
      toast.warning(isRTL ? 'يرجى تأكيد ترحيل قيمة المخزون الافتتاحي إلى حقوق الملكية أولاً.' : 'Please confirm posting opening inventory value to Owner Equity.');
      return;
    }
    for (const entry of validImportRows) {
      const r = entry.data;
      const catLabel = String(r._categoryLabel ?? '');
      const matched = categories.find(c =>
        c.id === r.categoryId ||
        (catLabel && (c.name.toLowerCase() === catLabel.toLowerCase() || c.nameAr.toLowerCase() === catLabel.toLowerCase() || getCategoryName(c.id).toLowerCase() === catLabel.toLowerCase())),
      );
      const resolvedCatId = matched?.id || r.categoryId || categories[0]?.id || NEW_CATEGORY_VALUE;
      const { _categoryLabel: _drop, ...cleanRow } = r;
      if (!tryCommit({ type: 'ADD_ITEM', payload: { ...emptyForm(resolvedCatId), ...cleanRow, categoryId: resolvedCatId, id: generateId('item'), createdAt: new Date().toISOString() } as Item })) return;
    }
    toast.success(
      isRTL
        ? `تم استيراد ${validImportRows.length} صنف${invalidImportCount > 0 ? ` وتجاهل ${invalidImportCount} صف غير صالح` : ''}.`
        : `Imported ${validImportRows.length} items${invalidImportCount > 0 ? `, skipped ${invalidImportCount} invalid rows` : ''}.`,
    );
    setImportRows([]);
    setImportPostOpeningJournal(false);
    setImportModal(false);
  };

  const toggleSelect = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };
  const allPageSelected = paginatedItems.length > 0 && paginatedItems.every(i => selectedIds.has(i.id));
  const togglePage = () => {
    const next = new Set(selectedIds);
    if (allPageSelected) paginatedItems.forEach(i => next.delete(i.id));
    else paginatedItems.forEach(i => next.add(i.id));
    setSelectedIds(next);
  };
  const selectedItems = items.filter(i => selectedIds.has(i.id));

  const handleSaveWarehouse = () => {
    const name = whName.trim() || whNameAr.trim();
    const nameAr = whNameAr.trim() || name;
    const code = (whCode.trim() || `WH-${warehouses.length + 1}`).toUpperCase();
    if (!name) {
      toast.error(isRTL ? 'أدخل اسم المخزن' : 'Enter warehouse name');
      return;
    }
    if (editingWarehouseId) {
      const existing = warehouses.find(w => w.id === editingWarehouseId);
      if (!existing) return;
      if (!tryCommit({
        type: 'UPDATE_WAREHOUSE',
        payload: { ...existing, name, nameAr, code, address: whAddress.trim() || undefined, branchId: whBranchId || undefined },
      })) return;
      toast.success(isRTL ? 'تم تحديث المخزن' : 'Warehouse updated');
    } else {
      if (!tryCommit({
        type: 'ADD_WAREHOUSE',
        payload: {
          id: generateId('wh'), name, nameAr, code,
          address: whAddress.trim() || undefined, branchId: whBranchId || undefined,
          isMain: false, isActive: true, createdAt: new Date().toISOString(),
        },
      })) return;
      toast.success(isRTL ? 'تمت إضافة المخزن' : 'Warehouse added');
    }
    setEditingWarehouseId(null); setWhName(''); setWhNameAr(''); setWhCode(''); setWhAddress(''); setWhBranchId('');
  };

  const toggleWarehouseMembership = (targetUserId: string, targetWarehouseId: string) => {
    const exists = warehouseMemberships.some(
      m => m.userId === targetUserId && m.warehouseId === targetWarehouseId && m.isActive,
    );
    const next: WarehouseMembership[] = exists
      ? warehouseMemberships.filter(m => !(m.userId === targetUserId && m.warehouseId === targetWarehouseId))
      : [
          ...warehouseMemberships.filter(m => !(m.userId === targetUserId && m.warehouseId === targetWarehouseId)),
          { userId: targetUserId, warehouseId: targetWarehouseId, isActive: true },
        ];
    if (!tryCommit({ type: 'SET_WAREHOUSE_MEMBERSHIPS', payload: next })) return;
    toast.success(isRTL ? 'تم تحديث صلاحيات المخازن' : 'Warehouse permissions updated');
  };

  const handleDeleteWarehouse = (id: string) => {
    if (id === MAIN_WAREHOUSE_ID) {
      toast.error(isRTL ? 'لا يمكن حذف المخزن الرئيسي' : 'Main warehouse cannot be deleted');
      return;
    }
    if (items.some(item => Math.abs(getItemWarehouseQty(item, id)) > 1e-6)) {
      toast.error(isRTL ? 'لا يمكن حذف مخزن يحتوي على رصيد أصناف' : 'Cannot delete a warehouse with existing stock');
      return;
    }
    if (stockTransfers.some(t => t.fromWarehouseId === id || t.toWarehouseId === id)) {
      toast.error(isRTL ? 'المخزن مرتبط بتحويلات مخزنية' : 'Warehouse is referenced by stock transfers');
      return;
    }
    if (!tryCommit({ type: 'DELETE_WAREHOUSE', payload: id })) return;
    toast.success(isRTL ? 'تم حذف المخزن' : 'Warehouse deleted');
  };

  const handleAddTransferLine = () => {
    const q = Number(trQty);
    if (!trItemId || !(q > 0)) return;
    setTrLines(prev => {
      const existing = prev.find(l => l.itemId === trItemId);
      if (existing) return prev.map(l => l.itemId === trItemId ? { ...l, quantity: l.quantity + q } : l);
      return [...prev, { itemId: trItemId, quantity: q }];
    });
    setTrItemId('');
    setTrQty('1');
  };

  const handleCreateTransfer = () => {
    if (!trTo || trFrom === trTo) {
      toast.error(isRTL ? 'اختر مخزن مصدر ومخزن وجهة مختلفين' : 'Choose distinct source and destination warehouses');
      return;
    }
    if (trLines.length === 0) {
      toast.error(isRTL ? 'أضف صنفًا واحدًا على الأقل للتحويل' : 'Add at least one item to transfer');
      return;
    }
    try {
      const payload = {
        fromWarehouseId: trFrom, toWarehouseId: trTo, items: trLines,
        notes: trNotes.trim() || undefined, date: businessDay(state.data),
        createdBy: operatorName, createdById: user?.id, branchId: activeBranchId,
      };
      const preview = createStockTransfer(state.data, payload, user ?? undefined);
      if (!tryCommit({ type: 'CREATE_STOCK_TRANSFER', payload })) return;
      setTrLines([]); setTrNotes('');
      toast.success(isRTL ? `تم إنشاء مسودة التحويل ${preview.transferRecord.transferNumber}` : `Transfer draft ${preview.transferRecord.transferNumber} created`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : (isRTL ? 'تعذر إنشاء التحويل' : 'Failed to create transfer'));
    }
  };

  const openReceiveTransferModal = (tr: StockTransfer) => {
    const initial: Record<string, string> = {};
    tr.items.forEach(line => {
      initial[line.itemId] = String(roundStock(Math.max(0, line.quantity - (line.receivedQuantity ?? 0))));
    });
    setReceiveQtys(initial);
    setReceivingTransfer(tr);
  };

  const handleTransferAction = (
    transferId: string,
    action: 'approve' | 'dispatch' | 'receive' | 'cancel',
    receivedLines?: Array<{ itemId: string; quantity: number }>,
  ) => {
    try {
      let received: Array<{ itemId: string; quantity: number }> | undefined = receivedLines;
      if (action === 'approve') approveStockTransfer(state.data, transferId, operatorName, user ?? undefined);
      else if (action === 'dispatch') dispatchStockTransfer(state.data, transferId, operatorName, user ?? undefined);
      else if (action === 'cancel') cancelStockTransfer(state.data, transferId, operatorName, user ?? undefined);
      else {
        const tr = stockTransfers.find(t => t.id === transferId);
        if (!tr) return;
        received = (receivedLines && receivedLines.length > 0
          ? receivedLines
          : tr.items
              .map(l => ({ itemId: l.itemId, quantity: roundStock(Math.max(0, l.quantity - (l.receivedQuantity ?? 0))) }))
              .filter(l => l.quantity > 0));
        receiveStockTransfer(state.data, transferId, received, operatorName, user ?? undefined);
      }
      if (!tryCommit({ type: 'UPDATE_STOCK_TRANSFER', payload: { transferId, operation: action, received, actorName: operatorName } })) return;
      if (action === 'receive') setReceivingTransfer(null);
      toast.success(isRTL ? 'تم تحديث حالة التحويل' : 'Transfer status updated');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : (isRTL ? 'تعذر تنفيذ العملية' : 'Operation failed'));
    }
  };

  const handleAddCountLine = () => {
    if (!cntItemId || cntQty === '' || Number(cntQty) < 0) return;
    const expectedQuantity = getWarehouseStock(cntWarehouseId, cntItemId);
    const countedQuantity = Number(cntQty);
    setCntLines(prev => {
      const filtered = prev.filter(l => l.itemId !== cntItemId);
      return [...filtered, { itemId: cntItemId, expectedQuantity, countedQuantity, reason: cntReason.trim() || undefined }];
    });
    setCntItemId(''); setCntQty(''); setCntReason('');
  };

  const handleCreateStockCount = () => {
    if (cntLines.length === 0) {
      toast.error(isRTL ? 'أضف صنفًا واحدًا على الأقل للجرد' : 'Add at least one item to count');
      return;
    }
    try {
      const payload = {
        warehouseId: cntWarehouseId, lines: cntLines, notes: cntNotes.trim() || undefined,
        date: businessDay(state.data), createdBy: operatorName, createdById: user?.id, branchId: activeBranchId,
      };
      const preview = createStockCount(state.data, payload, user ?? undefined);
      if (!tryCommit({ type: 'CREATE_STOCK_COUNT', payload })) return;
      setCntLines([]); setCntNotes('');
      toast.success(isRTL ? `تم إنشاء مسودة الجرد ${preview.countRecord.countNumber}` : `Stock count ${preview.countRecord.countNumber} created`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : (isRTL ? 'تعذر إنشاء الجرد' : 'Failed to create stock count'));
    }
  };

  const openRecountModal = (cnt: StockCount) => {
    const initial: Record<string, string> = {};
    cnt.lines.forEach(line => {
      initial[line.itemId] = String(getWarehouseStock(cnt.warehouseId, line.itemId));
    });
    setRecountQtys(initial);
    setRecountNotes(cnt.notes || '');
    setRecountingCount(cnt);
  };

  const handleStockCountAction = (
    countId: string,
    action: 'approve' | 'post' | 'cancel' | 'recount',
    options?: { lines?: Array<{ itemId: string; countedQuantity: number; reason?: string }>; reason?: string; notes?: string },
  ) => {
    try {
      if (action === 'approve') approveStockCount(state.data, countId, operatorName, user ?? undefined);
      else if (action === 'post') postStockCount(state.data, countId, operatorName, user ?? undefined);
      else if (action === 'cancel') cancelStockCount(state.data, countId, operatorName, options?.reason, user ?? undefined);
      else if (action === 'recount') recountStockCount(state.data, countId, options?.lines || [], operatorName, options?.notes, user ?? undefined);
      if (!tryCommit({
        type: 'UPDATE_STOCK_COUNT',
        payload: { countId, operation: action, lines: options?.lines, reason: options?.reason, notes: options?.notes, actorName: operatorName },
      })) return;
      if (action === 'recount') setRecountingCount(null);
      toast.success(
        action === 'approve' ? (isRTL ? 'تم اعتماد الجرد' : 'Stock count approved')
          : action === 'post' ? (isRTL ? 'تم ترحيل الجرد وتحديث الأرصدة' : 'Stock count posted')
          : action === 'recount' ? (isRTL ? 'تم إلغاء الجرد القديم وإنشاء إعادة جرد بالأرصدة الحالية' : 'Stale count cancelled and fresh recount draft created')
          : (isRTL ? 'تم إلغاء الجرد' : 'Stock count cancelled'),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : (isRTL ? 'تعذر تحديث الجرد' : 'Failed to update stock count'));
    }
  };

  const handleSaveCategory = () => {
    const name = catName.trim() || catNameAr.trim();
    const nameAr = catNameAr.trim() || name;
    if (!name) { toast.error(isRTL ? 'أدخل اسم الفئة' : 'Enter category name'); return; }
    if (editingCatId) {
      const existing = categories.find(c => c.id === editingCatId);
      if (!existing) return;
      if (!tryCommit({ type: 'UPDATE_CATEGORY', payload: { ...existing, name, nameAr } })) return;
      toast.success(isRTL ? 'تم تحديث الفئة' : 'Category updated');
    } else {
      dispatch({ type: 'ADD_CATEGORY', payload: { id: generateId('cat'), name, nameAr, parentId: null, color: '#00377D', createdAt: new Date().toISOString() } });
      toast.success(isRTL ? 'تمت إضافة الفئة' : 'Category added');
    }
    setEditingCatId(null); setCatName(''); setCatNameAr('');
  };

  const handleDeleteCategory = (id: string) => {
    if (items.some(i => i.categoryId === id)) { toast.error(isRTL ? 'لا يمكن حذف فئة مرتبطة بأصناف' : 'Cannot delete category with assigned items'); return; }
    if (categories.some(c => c.parentId === id)) { toast.error(isRTL ? 'لا يمكن حذف فئة تحتوي على فئات فرعية' : 'Cannot delete parent category with sub-categories'); return; }
    if (!tryCommit({ type: 'DELETE_CATEGORY', payload: id })) return;
    toast.success(isRTL ? 'تم حذف الفئة' : 'Category deleted');
  };

  const handleAddCustomUnit = () => {
    const label = newCustomUnit.trim();
    if (!label) return;
    const slug = label.toLowerCase().replace(/\s+/g, '_');
    if (
      unitOptions.some(o => o.value.toLowerCase() === slug || o.label.toLowerCase() === label.toLowerCase()) ||
      customUnits.some(u => u.value.toLowerCase() === slug || u.label.toLowerCase() === label.toLowerCase() || u.labelAr.toLowerCase() === label.toLowerCase())
    ) {
      toast.error(isRTL ? 'هذه الوحدة موجودة بالفعل' : 'Unit already exists');
      return;
    }
    if (!tryCommit({ type: 'UPDATE_CUSTOM_UNITS', payload: [...customUnits, { value: slug, label, labelAr: label }] })) return;
    setNewCustomUnit('');
    toast.success(isRTL ? 'تمت إضافة الوحدة' : 'Unit added');
  };

  const handleRemoveCustomUnit = (unitValue: string) => {
    if (!tryCommit({ type: 'UPDATE_CUSTOM_UNITS', payload: customUnits.filter(x => x.value !== unitValue) })) return;
    toast.success(isRTL ? 'تم حذف الوحدة' : 'Unit removed');
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('inventory.title')}
        subtitle={isRTL ? 'إدارة الأصناف، أرصدة المخازن، التحويلات المخزنية والجرد الفعلي' : 'Manage catalog items, warehouse balances, transfers, and physical stock counts'}
        actions={
          activeTab === 'items' && can('inventory', 'create') ? (
            <Button type="button" onClick={handleAdd}>
              <Plus size={16} />
              {t('inventory.addItem')}
            </Button>
          ) : undefined
        }
      />

      <PageAIInput contextType={isRTL ? 'المخزون' : 'Inventory'} />

      {/* ── Sub-tabs for Items, Warehouses, Transfers, Stock Counts, Categories & Units ── */}
      <div className="inline-flex flex-wrap gap-1.5 bg-card border border-border rounded-xl p-1.5 shadow-xs">
        {([
          { id: 'items', label: isRTL ? 'الأصناف' : 'Items', icon: <Package size={14} /> },
          { id: 'warehouses', label: isRTL ? 'المخازن' : 'Warehouses', icon: <WarehouseIcon size={14} /> },
          { id: 'transfers', label: isRTL ? 'تحويلات المخزون' : 'Transfers', icon: <ArrowLeftRight size={14} /> },
          { id: 'counts', label: isRTL ? 'جرد المخزون' : 'Stock Counts', icon: <ClipboardList size={14} /> },
          { id: 'catalog', label: isRTL ? 'الفئات والوحدات' : 'Categories & Units', icon: <Tag size={14} /> },
        ] as { id: InventoryTab; label: string; icon: React.ReactNode }[]).map(tab => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`flex items-center gap-1.5 px-3.5 py-2 rounded-[10px] text-xs font-semibold transition-colors ${activeTab === tab.id ? 'bg-primary text-primary-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground hover:bg-surface-container-low'}`}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {activeTab === 'items' && (
        <>
          <div className={`grid grid-cols-1 sm:grid-cols-2 ${canViewCost ? 'lg:grid-cols-4' : 'lg:grid-cols-3'} gap-4`}>
            <StatCard
              title={t('common.total')}
              value={<bdi dir="ltr" className="bidi-isolate">{totalItems}</bdi>}
              icon={<Package size={18} />}
              iconTone="primary"
            />
            <StatCard
              title={t('inventory.filters.lowStock')}
              value={<bdi dir="ltr" className="bidi-isolate">{lowStockCount}</bdi>}
              icon={<AlertTriangle size={18} />}
              iconTone="warning"
            />
            <StatCard
              title={t('inventory.filters.outOfStock')}
              value={<bdi dir="ltr" className="bidi-isolate">{outOfStockCount}</bdi>}
              icon={<X size={18} />}
              iconTone="error"
            />
            {canViewCost && (
              <StatCard
                title={t('common.inventoryValue')}
                value={<bdi dir="ltr" className="bidi-isolate">{`${(inventoryValue / 1000).toFixed(1)}k`}</bdi>}
                icon={<Package size={18} />}
                iconTone="success"
              />
            )}
          </div>

          <div className="bg-card rounded-xl border border-border p-4 flex flex-wrap items-center gap-3 shadow-xs">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="absolute top-1/2 -translate-y-1/2 start-3 w-4 h-4 text-muted-foreground pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => { setSearchQuery(e.target.value); setCurrentPage(1); }}
                placeholder={t('common.search')}
                className={`w-full ps-9 pe-3 ${inp}`}
              />
            </div>
            <select
              value={selectedCategory}
              onChange={(e) => { setSelectedCategory(e.target.value); setCurrentPage(1); }}
              className={inp}
            >
              <option value="all">{t('inventory.filters.allCategories')}</option>
              {rootCategories.map(cat => (<option key={cat.id} value={cat.id}>{isRTL ? cat.nameAr : cat.name}</option>))}
            </select>
            <select
              value={filterStatus}
              onChange={(e) => { setFilterStatus(e.target.value as FilterStatus); setCurrentPage(1); }}
              className={inp}
            >
              <option value="all">{t('common.all')}</option>
              <option value="in_stock">{t('inventory.filters.inStock')}</option>
              <option value="low_stock">{t('inventory.filters.lowStock')}</option>
              <option value="out_of_stock">{t('inventory.filters.outOfStock')}</option>
            </select>
            <div className="flex flex-wrap gap-2 ms-auto">
              <Button type="button" variant="outline" size="sm" onClick={exportExcel}>
                <Download size={14} /> <span className="hidden sm:inline">{t('common.export')}</span>
              </Button>
              {canImportInventory && (
                <Button type="button" variant="outline" size="sm" onClick={() => setImportModal(true)}>
                  <Upload size={14} /> <span className="hidden sm:inline">{t('common.import')}</span>
                </Button>
              )}
              {canBulkPrice && (
                <Button type="button" variant="outline" size="sm" onClick={() => { setPriceModal(true); setPricePreviewConfirm(false); }}>
                  <Tag size={14} /> <span className="hidden sm:inline">{t('inventory.bulkPrice')}</span>
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  if (selectedIds.size === 0) {
                    toast.warning(isRTL ? 'اختر صنفاً واحداً على الأقل لطباعة الباركود' : 'Select at least one item to print barcodes');
                    return;
                  }
                  setBarcodeModal(true);
                }}
              >
                <Printer size={14} /> <span className="hidden sm:inline">{t('inventory.printBarcodes')}</span>
              </Button>
            </div>
          </div>

          {filteredItems.length === 0 ? (
            <StateFeedback
              state={items.length === 0 ? 'empty' : 'no-results'}
              title={items.length === 0 ? (isRTL ? 'لا توجد أصناف مسجلة بعد' : 'No inventory items yet') : (isRTL ? 'لا توجد أصناف مطابقة للبحث' : 'No matching items found')}
              description={items.length === 0 ? (isRTL ? 'أضف أول صنف أو استورد جدول الأصناف من ملف Excel.' : 'Add your first product or import a catalog from Excel.') : undefined}
              actionLabel={items.length === 0 && can('inventory', 'create') ? t('inventory.addItem') : undefined}
              onAction={items.length === 0 && can('inventory', 'create') ? handleAdd : undefined}
            />
          ) : (
            <div className="bg-card rounded-xl border border-border overflow-hidden shadow-xs">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-surface-container-low text-xs text-muted-foreground border-b border-border">
                      <th className="px-3 py-3 text-start"><input type="checkbox" checked={allPageSelected} onChange={togglePage} className="w-4 h-4 accent-primary" /></th>
                      <th className="px-4 py-3 text-start font-semibold">{t('common.barcode')}</th>
                      <th className="px-4 py-3 text-start font-semibold">{t('common.name')}</th>
                      <th className="px-4 py-3 text-start font-semibold">{t('common.category')}</th>
                      <th className="px-4 py-3 text-start font-semibold">{t('common.price')}</th>
                      <th className="px-4 py-3 text-start font-semibold">{t('common.stock')}</th>
                      <th className="px-4 py-3 text-start font-semibold">{t('common.status')}</th>
                      <th className="px-4 py-3 text-start font-semibold">{t('common.actions')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {paginatedItems.map(item => {
                      const isLow = item.stockQuantity <= item.minStockLevel && item.stockQuantity > 0;
                      const isOut = item.stockQuantity === 0;
                      return (
                        <tr key={item.id} className="hover:bg-surface-container-low transition-colors">
                          <td className="px-3 py-3"><input type="checkbox" checked={selectedIds.has(item.id)} onChange={() => toggleSelect(item.id)} className="w-4 h-4 accent-primary" /></td>
                          <td className="px-4 py-3"><CodeToken className="text-xs text-muted-foreground">{item.barcode}</CodeToken></td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              {item.image ? (
                                <img src={item.image} alt={item.nameAr || item.name} className="w-9 h-9 rounded-[8px] object-cover shrink-0 border border-border" />
                              ) : (
                                <div className="w-9 h-9 rounded-[8px] bg-surface-container-low flex items-center justify-center shrink-0 border border-border">
                                  <Package size={16} className="text-muted-foreground" />
                                </div>
                              )}
                              <div className="min-w-0">
                                <p className="font-medium text-foreground truncate">{isRTL ? item.nameAr : item.name}</p>
                                <p className="text-xs text-muted-foreground truncate">{isRTL ? item.name : item.nameAr}</p>
                                <div className="flex flex-wrap gap-1 mt-0.5">
                                  {item.size && <span className="text-[10px] bg-surface-container-high text-on-surface px-1.5 py-0.5 rounded">{t('inventory.size')}: {item.size}</span>}
                                  {item.color && <span className="text-[10px] bg-surface-container-high text-on-surface px-1.5 py-0.5 rounded">{t('inventory.color')}: {item.color}</span>}
                                  {item.batchNumber && <span className="text-[10px] bg-primary/10 text-primary px-1.5 py-0.5 rounded font-mono">{isRTL ? `تشغيلة: ${item.batchNumber}` : `Batch: ${item.batchNumber}`}</span>}
                                  {item.expiryDate && <span className="text-[10px] bg-amber-500/15 text-amber-800 dark:text-amber-200 px-1.5 py-0.5 rounded font-mono">{isRTL ? `انتهاء: ${item.expiryDate}` : `Exp: ${item.expiryDate}`}</span>}
                                  {(item.subUnits || []).map((s, i) => <span key={i} className="text-[10px] bg-secondary-container text-on-secondary-container px-1.5 py-0.5 rounded">{s.name} ×{s.factor}</span>)}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-muted-foreground">{getCategoryName(item.categoryId)}</td>
                          <td className="px-4 py-3 font-numeric">
                            <p className="text-foreground font-medium"><bdi dir="ltr" className="bidi-isolate">{formatMoney(item.salePrice)}</bdi></p>
                            {canViewCost && <p className="text-xs text-muted-foreground"><bdi dir="ltr" className="bidi-isolate">{formatMoney(item.purchasePrice)}</bdi></p>}
                          </td>
                          <td className="px-4 py-3">
                            <div>
                              <span className={`font-numeric font-semibold ${isOut ? 'text-destructive' : isLow ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                                <bdi dir="ltr" className="bidi-isolate">{item.stockQuantity}</bdi>
                              </span>
                              <span className="text-xs text-muted-foreground"> / {item.minStockLevel}</span>
                            </div>
                            {(() => {
                              const inTransit = getItemInTransitQuantity(state.data, item.id);
                              const whLines = getItemWarehouseLines(item, inTransit);
                              if (whLines.length <= 1 && inTransit <= 0) return null;
                              return (
                                <div className="flex flex-wrap gap-1 mt-1">
                                  {whLines.map(line => (
                                    <span key={line.warehouseId} className="text-[10px] px-1.5 py-0.5 rounded bg-surface-container-low border border-border text-muted-foreground font-numeric">
                                      {getWarehouseNameById(line.warehouseId)}: {line.quantity}
                                    </span>
                                  ))}
                                  {inTransit > 0 && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-800 dark:text-amber-200 font-numeric">
                                      {isRTL ? `في الطريق: ${inTransit}` : `In transit: ${inTransit}`}
                                    </span>
                                  )}
                                </div>
                              );
                            })()}
                          </td>
                          <td className="px-4 py-3">
                            <StatusBadge
                              tone={isOut ? 'error' : isLow ? 'warning' : 'success'}
                              label={isOut ? t('common.outOfStock') : isLow ? t('common.lowStock') : t('common.inStock')}
                            />
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-1">
                              {can('inventory', 'edit') && (
                                <>
                                  <button aria-label={isRTL ? 'تعديل الصنف' : 'Edit product'} onClick={() => handleEdit(item)} className="p-1.5 rounded-[8px] hover:bg-primary/10 text-primary transition-colors"><Edit2 size={14} /></button>
                                  <button onClick={() => openStock('receipt', item)} title={t('inventory.stockReceipt')} className="p-1.5 rounded-[8px] hover:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 transition-colors"><Boxes size={14} /></button>
                                  <button onClick={() => openStock('issue', item)} title={t('inventory.stockIssue')} className="p-1.5 rounded-[8px] hover:bg-amber-500/15 text-amber-600 dark:text-amber-400 transition-colors"><Layers size={14} /></button>
                                  <button onClick={() => openStock('damage', item)} title={t('inventory.stockDamage')} className="p-1.5 rounded-[8px] hover:bg-destructive/10 text-destructive transition-colors"><AlertTriangle size={14} /></button>
                                  {showColorSize && (
                                    <button onClick={() => setVariantsModal(item)} title={t('inventory.bulkVariants')} className="p-1.5 rounded-[8px] hover:bg-primary/10 text-primary transition-colors"><Ruler size={14} /></button>
                                  )}
                                </>
                              )}
                              {can('inventory', 'delete') && (
                                <button aria-label={isRTL ? 'حذف الصنف' : 'Delete product'} onClick={() => handleDelete(item.id)} className="p-1.5 rounded-[8px] hover:bg-destructive/10 text-destructive transition-colors"><Trash2 size={14} /></button>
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
                <div className="px-4 py-3 border-t border-border bg-surface-container-low flex items-center justify-between">
                  <p className="text-xs text-muted-foreground font-numeric">{filteredItems.length} {t('common.items')}</p>
                  <div className="flex items-center gap-1">
                    <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1} className="p-1 rounded-[8px] hover:bg-card disabled:opacity-30">
                      {isRTL ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
                    </button>
                    {Array.from({ length: totalPages }, (_, i) => i + 1).map(page => (
                      <button
                        key={page}
                        onClick={() => setCurrentPage(page)}
                        className={`w-7 h-7 rounded-[8px] text-xs font-medium transition-colors ${currentPage === page ? 'bg-primary text-primary-foreground' : 'hover:bg-card text-muted-foreground'}`}
                      >
                        {page}
                      </button>
                    ))}
                    <button onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages} className="p-1 rounded-[8px] hover:bg-card disabled:opacity-30">
                      {isRTL ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {activeTab === 'warehouses' && (
        <InventoryWarehousesTab
          isRTL={isRTL}
          canEdit={can('inventory', 'edit')}
          canManagePermissions={canManageWarehousePermissions}
          warehouses={warehouses}
          branches={branches}
          items={items}
          users={users}
          warehouseMemberships={warehouseMemberships}
          whName={whName}
          whNameAr={whNameAr}
          whCode={whCode}
          whAddress={whAddress}
          whBranchId={whBranchId}
          editingWarehouseId={editingWarehouseId}
          onWhNameChange={setWhName}
          onWhNameArChange={setWhNameAr}
          onWhCodeChange={setWhCode}
          onWhAddressChange={setWhAddress}
          onWhBranchIdChange={setWhBranchId}
          onSaveWarehouse={handleSaveWarehouse}
          onCancelEdit={() => { setEditingWarehouseId(null); setWhName(''); setWhNameAr(''); setWhCode(''); setWhAddress(''); setWhBranchId(''); }}
          onStartEdit={wh => { setEditingWarehouseId(wh.id); setWhName(wh.name); setWhNameAr(wh.nameAr); setWhCode(wh.code); setWhAddress(wh.address || ''); setWhBranchId(wh.branchId || ''); }}
          onDeleteWarehouse={handleDeleteWarehouse}
          onToggleMembership={toggleWarehouseMembership}
          getItemWarehouseQty={getItemWarehouseQty}
        />
      )}

      {activeTab === 'transfers' && (
        <InventoryTransfersTab
          isRTL={isRTL}
          canEdit={can('inventory', 'edit')}
          canManagePermissions={canManageWarehousePermissions}
          appData={state.data}
          user={user}
          activeBranchId={activeBranchId}
          warehouses={warehouses}
          items={items}
          users={users}
          warehouseMemberships={warehouseMemberships}
          stockTransfers={stockTransfers}
          trFrom={trFrom}
          trTo={trTo}
          trItemId={trItemId}
          trQty={trQty}
          trLines={trLines}
          trNotes={trNotes}
          receivingTransfer={receivingTransfer}
          receiveQtys={receiveQtys}
          onTrFromChange={setTrFrom}
          onTrToChange={setTrTo}
          onTrItemIdChange={setTrItemId}
          onTrQtyChange={setTrQty}
          onAddTrLine={handleAddTransferLine}
          onRemoveTrLine={itemId => setTrLines(prev => prev.filter(x => x.itemId !== itemId))}
          onTrNotesChange={setTrNotes}
          onCreateTransfer={handleCreateTransfer}
          onTransferAction={handleTransferAction}
          onOpenReceiveModal={openReceiveTransferModal}
          onCloseReceiveModal={() => setReceivingTransfer(null)}
          onReceiveQtyChange={(itemId, val) => setReceiveQtys(prev => ({ ...prev, [itemId]: val }))}
          onToggleMembership={toggleWarehouseMembership}
          getWarehouseStock={getWarehouseStock}
          getItemNameById={getItemNameById}
          getWarehouseNameById={getWarehouseNameById}
        />
      )}

      {activeTab === 'counts' && (
        <InventoryCountsTab
          isRTL={isRTL}
          canEdit={can('inventory', 'edit')}
          canManagePermissions={canManageWarehousePermissions}
          appData={state.data}
          warehouses={warehouses}
          items={items}
          users={users}
          warehouseMemberships={warehouseMemberships}
          stockCounts={stockCounts}
          cntWarehouseId={cntWarehouseId}
          cntItemId={cntItemId}
          cntQty={cntQty}
          cntReason={cntReason}
          cntLines={cntLines}
          cntNotes={cntNotes}
          recountingCount={recountingCount}
          recountQtys={recountQtys}
          recountNotes={recountNotes}
          onCntWarehouseIdChange={setCntWarehouseId}
          onCntItemIdChange={setCntItemId}
          onCntQtyChange={setCntQty}
          onCntReasonChange={setCntReason}
          onCntNotesChange={setCntNotes}
          onAddCountLine={handleAddCountLine}
          onRemoveCountLine={itemId => setCntLines(prev => prev.filter(x => x.itemId !== itemId))}
          onCreateStockCount={handleCreateStockCount}
          onStockCountAction={handleStockCountAction}
          onOpenRecountModal={openRecountModal}
          onCloseRecountModal={() => setRecountingCount(null)}
          onRecountQtyChange={(itemId, val) => setRecountQtys(prev => ({ ...prev, [itemId]: val }))}
          onRecountNotesChange={setRecountNotes}
          onToggleMembership={toggleWarehouseMembership}
          getWarehouseStock={getWarehouseStock}
          getItemNameById={getItemNameById}
          getWarehouseNameById={getWarehouseNameById}
        />
      )}

      {activeTab === 'catalog' && (
        <InventoryCatalogTab
          isRTL={isRTL}
          canEdit={can('inventory', 'edit')}
          categories={categories}
          items={items}
          baseUnitOptions={baseUnitOptions}
          customUnits={customUnits}
          catName={catName}
          catNameAr={catNameAr}
          editingCatId={editingCatId}
          newCustomUnit={newCustomUnit}
          onCatNameChange={setCatName}
          onCatNameArChange={setCatNameAr}
          onSaveCategory={handleSaveCategory}
          onCancelCatEdit={() => { setEditingCatId(null); setCatName(''); setCatNameAr(''); }}
          onStartCatEdit={cat => { setEditingCatId(cat.id); setCatName(cat.name); setCatNameAr(cat.nameAr); }}
          onDeleteCategory={handleDeleteCategory}
          onNewCustomUnitChange={setNewCustomUnit}
          onAddCustomUnit={handleAddCustomUnit}
          onRemoveCustomUnit={handleRemoveCustomUnit}
        />
      )}

      <InventoryModals
        isRTL={isRTL}
        currency={currency}
        canViewCost={canViewCost}
        showColorSize={showColorSize}
        showExpiryDate={showExpiryDate}
        categories={categories}
        suppliers={suppliers}
        authorizedWarehouses={authorizedWarehouses}
        unitOptions={unitOptions}
        rootCategories={rootCategories}
        showAddModal={showAddModal}
        editingItem={editingItem}
        formData={formData}
        newCategoryName={newCategoryName}
        newCategoryNameAr={newCategoryNameAr}
        onCloseAddModal={() => setShowAddModal(false)}
        onFormDataChange={setFormData}
        onNewCategoryNameChange={setNewCategoryName}
        onNewCategoryNameArChange={setNewCategoryNameAr}
        onSubmitItem={handleSubmit}
        onGenerateBarcode={handleGenerateBarcode}
        onApplyMargin={applyMargin}
        onAddSubUnit={addSubUnit}
        onUpdateSubUnit={updateSubUnit}
        onRemoveSubUnit={removeSubUnit}
        onAddBarcode={addBarcode}
        onUpdateBarcode={updateBarcode}
        onRemoveBarcode={removeBarcode}
        stockModal={stockModal}
        stockWarehouseId={stockWarehouseId}
        stockQty={stockQty}
        stockUnitCost={stockUnitCost}
        stockNote={stockNote}
        onCloseStockModal={() => setStockModal({ action: 'receipt', item: null })}
        onStockWarehouseIdChange={setStockWarehouseId}
        onStockQtyChange={setStockQty}
        onStockUnitCostChange={setStockUnitCost}
        onStockNoteChange={setStockNote}
        onSubmitStock={submitStock}
        getItemWarehouseQty={getItemWarehouseQty}
        variantsModal={variantsModal}
        variantSizes={variantSizes}
        variantColors={variantColors}
        onCloseVariantsModal={() => setVariantsModal(null)}
        onVariantSizesChange={setVariantSizes}
        onVariantColorsChange={setVariantColors}
        onGenerateVariants={generateVariants}
        priceModal={priceModal}
        priceCategory={priceCategory}
        priceMode={priceMode}
        priceValue={priceValue}
        pricePreviewConfirm={pricePreviewConfirm}
        bulkPricePreview={bulkPricePreview}
        onClosePriceModal={() => { setPriceModal(false); setPricePreviewConfirm(false); }}
        onPriceCategoryChange={setPriceCategory}
        onPriceModeChange={setPriceMode}
        onPriceValueChange={setPriceValue}
        onPricePreviewConfirmChange={setPricePreviewConfirm}
        onApplyBulkPrice={applyBulkPrice}
        importModal={importModal}
        importRows={importRows}
        validImportRows={validImportRows}
        invalidImportCount={invalidImportCount}
        totalImportOpeningValue={totalImportOpeningValue}
        importPostOpeningJournal={importPostOpeningJournal}
        onCloseImportModal={() => { setImportRows([]); setImportPostOpeningJournal(false); setImportModal(false); }}
        onImportFileChange={handleImportFile}
        onImportPostOpeningJournalChange={setImportPostOpeningJournal}
        onConfirmImport={confirmImport}
        barcodeModal={barcodeModal}
        selectedItems={selectedItems}
        onCloseBarcodeModal={() => setBarcodeModal(false)}
        formatMoney={formatMoney}
      />
    </div>
  );
}
