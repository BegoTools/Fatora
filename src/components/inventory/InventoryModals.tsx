import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { AlertTriangle, Barcode, Download, ImagePlus, Package, Printer, Ruler, Tag, Upload, X } from 'lucide-react';
import { printDocument } from '@/services/printDocument';
import type { Category, Item, ItemSubUnit, Supplier } from '@/types';
import type { Warehouse } from '@/services/warehouse';
import { Button } from '@/components/ui/button';
import { CodeToken } from '@/components/ui/CodeToken';
import { ModalShell } from '@/components/ui/ModalShell';
import { StatusBadge } from '@/components/ui/StatusBadge';

export interface ValidatedImportRow {
  rowIndex: number;
  valid: boolean;
  errors: string[];
  data: Partial<Item> & { _categoryLabel?: string };
}

export type StockAction = 'receipt' | 'issue' | 'damage' | 'adjust';

const NEW_CATEGORY_VALUE = '__new__';
const inp =
  'w-full px-3 py-2 border border-border rounded-[10px] text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground';

function BarcodeLabel({ value }: { value: string }) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (ref.current && value) {
      import('jsbarcode').then(module => {
        const JsBarcode = module.default;
        try {
          JsBarcode(ref.current, value, { format: 'CODE128', width: 1.5, height: 40, displayValue: false });
        } catch {
          /* invalid barcode */
        }
      });
    }
  }, [value]);
  return <svg ref={ref} className="w-full" />;
}

interface InventoryModalsProps {
  isRTL: boolean;
  currency: string;
  canViewCost: boolean;
  showColorSize: boolean;
  showExpiryDate: boolean;
  categories: Category[];
  suppliers: Supplier[];
  authorizedWarehouses: Warehouse[];
  unitOptions: { value: string; label: string }[];
  rootCategories: Category[];

  // Add / Edit Item Modal
  showAddModal: boolean;
  editingItem: Item | null;
  formData: Partial<Item>;
  newCategoryName: string;
  newCategoryNameAr: string;
  onCloseAddModal: () => void;
  onFormDataChange: (next: Partial<Item>) => void;
  onNewCategoryNameChange: (v: string) => void;
  onNewCategoryNameArChange: (v: string) => void;
  onSubmitItem: (e: React.FormEvent) => void;
  onGenerateBarcode: () => void;
  onApplyMargin: () => void;
  onAddSubUnit: () => void;
  onUpdateSubUnit: (idx: number, patch: Partial<ItemSubUnit>) => void;
  onRemoveSubUnit: (idx: number) => void;
  onAddBarcode: () => void;
  onUpdateBarcode: (idx: number, val: string) => void;
  onRemoveBarcode: (idx: number) => void;

  // Stock Operation Modal
  stockModal: { action: StockAction; item: Item | null };
  stockWarehouseId: string;
  stockQty: string;
  stockUnitCost: string;
  stockNote: string;
  onCloseStockModal: () => void;
  onStockWarehouseIdChange: (v: string) => void;
  onStockQtyChange: (v: string) => void;
  onStockUnitCostChange: (v: string) => void;
  onStockNoteChange: (v: string) => void;
  onSubmitStock: () => void;
  getItemWarehouseQty: (item: Item, warehouseId: string) => number;

  // Variants Modal
  variantsModal: Item | null;
  variantSizes: string;
  variantColors: string;
  onCloseVariantsModal: () => void;
  onVariantSizesChange: (v: string) => void;
  onVariantColorsChange: (v: string) => void;
  onGenerateVariants: () => void;

  // Bulk Price Modal
  priceModal: boolean;
  priceCategory: string;
  priceMode: 'margin' | 'increase';
  priceValue: string;
  pricePreviewConfirm: boolean;
  bulkPricePreview: Array<{ item: Item; currentPrice: number; nextPrice: number }>;
  onClosePriceModal: () => void;
  onPriceCategoryChange: (v: string) => void;
  onPriceModeChange: (v: 'margin' | 'increase') => void;
  onPriceValueChange: (v: string) => void;
  onPricePreviewConfirmChange: (v: boolean) => void;
  onApplyBulkPrice: () => void;

  // Import Modal
  importModal: boolean;
  importRows: ValidatedImportRow[];
  importUnmappedHeaders: string[];
  importWarehouseId: string;
  validImportRows: ValidatedImportRow[];
  invalidImportCount: number;
  totalImportOpeningValue: number;
  importPostOpeningJournal: boolean;
  onCloseImportModal: () => void;
  onImportFileChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onImportWarehouseIdChange: (v: string) => void;
  onDownloadImportTemplate: (format: 'xlsx' | 'csv') => void;
  onImportPostOpeningJournalChange: (v: boolean) => void;
  onConfirmImport: () => void;

  // Barcode Print Modal
  barcodeModal: boolean;
  selectedItems: Item[];
  onCloseBarcodeModal: () => void;

  formatMoney: (n: number) => string;
}

export function InventoryModals(props: InventoryModalsProps) {
  const { t } = useTranslation();
  const barcodeContainerRef = useRef<HTMLDivElement>(null);
  const {
    isRTL,
    currency,
    canViewCost,
    showColorSize,
    showExpiryDate,
    categories,
    suppliers,
    authorizedWarehouses,
    unitOptions,
    rootCategories,
    showAddModal,
    editingItem,
    formData,
    newCategoryName,
    newCategoryNameAr,
    onCloseAddModal,
    onFormDataChange,
    onNewCategoryNameChange,
    onNewCategoryNameArChange,
    onSubmitItem,
    onGenerateBarcode,
    onApplyMargin,
    onAddSubUnit,
    onUpdateSubUnit,
    onRemoveSubUnit,
    onAddBarcode,
    onUpdateBarcode,
    onRemoveBarcode,
    stockModal,
    stockWarehouseId,
    stockQty,
    stockUnitCost,
    stockNote,
    onCloseStockModal,
    onStockWarehouseIdChange,
    onStockQtyChange,
    onStockUnitCostChange,
    onStockNoteChange,
    onSubmitStock,
    getItemWarehouseQty,
    variantsModal,
    variantSizes,
    variantColors,
    onCloseVariantsModal,
    onVariantSizesChange,
    onVariantColorsChange,
    onGenerateVariants,
    priceModal,
    priceCategory,
    priceMode,
    priceValue,
    pricePreviewConfirm,
    bulkPricePreview,
    onClosePriceModal,
    onPriceCategoryChange,
    onPriceModeChange,
    onPriceValueChange,
    onPricePreviewConfirmChange,
    onApplyBulkPrice,
    importModal,
    importRows,
    importUnmappedHeaders,
    importWarehouseId,
    validImportRows,
    invalidImportCount,
    totalImportOpeningValue,
    importPostOpeningJournal,
    onCloseImportModal,
    onImportFileChange,
    onImportWarehouseIdChange,
    onDownloadImportTemplate,
    onImportPostOpeningJournalChange,
    onConfirmImport,
    barcodeModal,
    selectedItems,
    onCloseBarcodeModal,
    formatMoney,
  } = props;

  return (
    <>
      {/* ── Item Add/Edit Modal ── */}
      <ModalShell
        open={showAddModal}
        onClose={onCloseAddModal}
        title={editingItem ? t('inventory.editItem') : t('inventory.addItem')}
        icon={<Package size={18} />}
        size="2xl"
        footer={
          <>
            <Button type="button" variant="outline" onClick={onCloseAddModal}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" form="inventory-item-form">
              {t('common.save')}
            </Button>
          </>
        }
      >
        <form id="inventory-item-form" onSubmit={onSubmitItem} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.name')} (EN)</label>
              <input value={formData.name} onChange={e => onFormDataChange({ ...formData, name: e.target.value })} className={inp} required />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.name')} (AR)</label>
              <input value={formData.nameAr} onChange={e => onFormDataChange({ ...formData, nameAr: e.target.value })} dir="rtl" className={inp} required />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.barcode')}</label>
              <div className="flex gap-2">
                <input value={formData.barcode} onChange={e => onFormDataChange({ ...formData, barcode: e.target.value })} dir="ltr" className={`${inp} font-mono`} required />
                <button
                  aria-label={isRTL ? 'إنشاء باركود' : 'Generate barcode'}
                  type="button"
                  onClick={onGenerateBarcode}
                  className="px-3 py-2 border border-border rounded-[10px] hover:bg-surface-container-low text-muted-foreground"
                >
                  <Barcode size={16} />
                </button>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.category')}</label>
              <select value={formData.categoryId} onChange={e => onFormDataChange({ ...formData, categoryId: e.target.value })} className={inp}>
                {categories.map(cat => (<option key={cat.id} value={cat.id}>{isRTL ? cat.nameAr : cat.name}</option>))}
                <option value={NEW_CATEGORY_VALUE}>{isRTL ? '➕ فئة جديدة...' : '➕ New category...'}</option>
              </select>
            </div>
            {formData.categoryId === NEW_CATEGORY_VALUE && (
              <>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'اسم الفئة الجديدة (EN)' : 'New category name (EN)'}</label>
                  <input value={newCategoryName} onChange={e => onNewCategoryNameChange(e.target.value)} className={inp} />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'اسم الفئة الجديدة (AR)' : 'New category name (AR)'}</label>
                  <input value={newCategoryNameAr} onChange={e => onNewCategoryNameArChange(e.target.value)} dir="rtl" className={inp} />
                </div>
              </>
            )}
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.stock')}</label>
              <input
                type="number"
                value={formData.stockQuantity}
                onChange={e => onFormDataChange({ ...formData, stockQuantity: Number(e.target.value) })}
                disabled={editingItem !== null}
                className={`${inp} font-numeric disabled:opacity-60`}
                min={0}
              />
              {editingItem !== null && (
                <p className="text-[11px] text-muted-foreground mt-1">
                  {isRTL ? 'لتعديل الرصيد استخدم حركات المخزون (إضافة / صرف / تسوية) لضمان تسجيل القيد المحاسبي.' : 'Use Stock Receipt / Issue / Adjust to change stock with journal tracking.'}
                </p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('inventory.fields.minStockLevel')}</label>
              <input type="number" value={formData.minStockLevel} onChange={e => onFormDataChange({ ...formData, minStockLevel: Number(e.target.value) })} className={`${inp} font-numeric`} min={0} />
            </div>
            {canViewCost && (
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('inventory.fields.purchasePrice')}</label>
                <input type="number" value={formData.purchasePrice} onChange={e => onFormDataChange({ ...formData, purchasePrice: Number(e.target.value) })} className={`${inp} font-numeric`} min={0} step={0.01} />
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('inventory.fields.salePrice')}</label>
              <div className="flex gap-2">
                <input type="number" value={formData.salePrice} onChange={e => onFormDataChange({ ...formData, salePrice: Number(e.target.value) })} className={`${inp} font-numeric`} min={0} step={0.01} />
                {canViewCost && (
                  <Button type="button" variant="outline" size="sm" onClick={onApplyMargin} className="whitespace-nowrap">
                    {t('inventory.applyMargin')}
                  </Button>
                )}
              </div>
            </div>
            {canViewCost && (
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{t('inventory.profitMargin')} %</label>
                <input type="number" value={formData.profitMargin} onChange={e => onFormDataChange({ ...formData, profitMargin: Number(e.target.value) })} className={`${inp} font-numeric`} min={0} />
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.unit')}</label>
              <select value={formData.unit} onChange={e => onFormDataChange({ ...formData, unit: e.target.value })} className={inp}>
                {unitOptions.map(o => (<option key={o.value} value={o.value}>{o.label}</option>))}
              </select>
            </div>
            {(showColorSize || Boolean(editingItem?.size) || Boolean(editingItem?.color)) && (
              <>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">{t('inventory.size')}</label>
                  <input value={formData.size} onChange={e => onFormDataChange({ ...formData, size: e.target.value })} className={inp} placeholder={isRTL ? 'مثال: كبير' : 'e.g. Large'} />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">{t('inventory.color')}</label>
                  <input value={formData.color} onChange={e => onFormDataChange({ ...formData, color: e.target.value })} className={inp} placeholder={isRTL ? 'مثال: أحمر' : 'e.g. Red'} />
                </div>
              </>
            )}
            {(showExpiryDate || Boolean(editingItem?.batchNumber) || Boolean(editingItem?.expiryDate)) && (
              <>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'رقم التشغيلة (Batch)' : 'Batch Number'}</label>
                  <input value={formData.batchNumber || ''} onChange={e => onFormDataChange({ ...formData, batchNumber: e.target.value })} className={`${inp} font-mono`} placeholder={isRTL ? 'مثال: B-2026-01' : 'e.g. B-2026-01'} />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'تاريخ الانتهاء' : 'Expiry Date'}</label>
                  <input type="date" value={formData.expiryDate || ''} onChange={e => onFormDataChange({ ...formData, expiryDate: e.target.value })} className={`${inp} font-mono`} />
                </div>
              </>
            )}
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('inventory.manufacturer')}</label>
              <input value={formData.manufacturer} onChange={e => onFormDataChange({ ...formData, manufacturer: e.target.value })} className={inp} />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('inventory.supplier')}</label>
              <select value={formData.supplierId} onChange={e => onFormDataChange({ ...formData, supplierId: e.target.value })} className={inp}>
                <option value="">—</option>
                {suppliers.map(s => (<option key={s.id} value={s.id}>{isRTL ? s.nameAr : s.name}</option>))}
              </select>
            </div>
          </div>

          {/* sub-units */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-muted-foreground">{t('inventory.subUnits')}</label>
              <button type="button" onClick={onAddSubUnit} className="text-xs font-medium text-primary hover:underline">{t('inventory.addSubUnit')}</button>
            </div>
            {(formData.subUnits || []).map((s, idx) => (
              <div key={idx} className="flex items-center gap-2 mb-2">
                <input value={s.name} onChange={e => onUpdateSubUnit(idx, { name: e.target.value })} placeholder={isRTL ? 'الوحدة' : 'Unit'} className={inp} />
                <span className="text-xs text-muted-foreground">×</span>
                <input type="number" value={s.factor} onChange={e => onUpdateSubUnit(idx, { factor: Number(e.target.value) })} className="w-24 px-2 py-2 border border-border rounded-[10px] text-sm font-numeric bg-card text-foreground" />
                <button aria-label={isRTL ? 'إزالة الوحدة الفرعية' : 'Remove subunit'} type="button" onClick={() => onRemoveSubUnit(idx)} className="p-1.5 text-destructive hover:bg-destructive/10 rounded-[8px]"><X size={14} /></button>
              </div>
            ))}
            <p className="text-[11px] text-muted-foreground">{t('inventory.subUnitsHint')}</p>
          </div>

          {/* additional barcodes */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-muted-foreground">{t('inventory.additionalBarcodes')}</label>
              <button type="button" onClick={onAddBarcode} className="text-xs font-medium text-primary hover:underline">{t('inventory.addBarcode')}</button>
            </div>
            {(formData.barcodes || []).map((b, idx) => (
              <div key={idx} className="flex items-center gap-2 mb-2">
                <input value={b} onChange={e => onUpdateBarcode(idx, e.target.value)} dir="ltr" className={`${inp} font-mono`} />
                <button aria-label={isRTL ? 'إزالة الباركود' : 'Remove barcode'} type="button" onClick={() => onRemoveBarcode(idx)} className="p-1.5 text-destructive hover:bg-destructive/10 rounded-[8px]"><X size={14} /></button>
              </div>
            ))}
          </div>

          {/* Item Image */}
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">
              {isRTL ? 'صورة الصنف (اختياري)' : 'Item Image (optional)'}
            </label>
            <div className="flex items-center gap-3">
              {formData.image ? (
                <div className="relative">
                  <img src={formData.image} alt="preview" className="w-20 h-20 rounded-xl object-cover border border-border" />
                  <button
                    type="button"
                    aria-label={isRTL ? 'حذف الصورة' : 'Remove image'}
                    onClick={() => onFormDataChange({ ...formData, image: '' })}
                    className="absolute -top-1.5 -end-1.5 w-5 h-5 bg-destructive text-destructive-foreground rounded-full flex items-center justify-center shadow"
                  >
                    <X size={10} />
                  </button>
                </div>
              ) : (
                <div className="w-20 h-20 rounded-xl bg-surface-container-low border-2 border-dashed border-border flex items-center justify-center">
                  <Package size={24} className="text-muted-foreground/40" />
                </div>
              )}
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="item-image-upload"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-border rounded-[10px] text-xs font-medium text-foreground hover:bg-surface-container-low cursor-pointer"
                >
                  <ImagePlus size={14} />
                  {isRTL ? 'رفع صورة' : 'Upload Image'}
                </label>
                <input
                  id="item-image-upload"
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = (ev) => {
                      onFormDataChange({ ...formData, image: ev.target?.result as string });
                    };
                    reader.readAsDataURL(file);
                  }}
                />
                <p className="text-[10px] text-muted-foreground">
                  {isRTL ? 'PNG, JPG حتى 2 ميجا' : 'PNG, JPG up to 2 MB'}
                </p>
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">{t('inventory.fields.description')}</label>
            <textarea value={formData.description} onChange={e => onFormDataChange({ ...formData, description: e.target.value })} className={inp} rows={2} />
          </div>
        </form>
      </ModalShell>

      {/* ── Stock Operation Modal ── */}
      <ModalShell
        open={Boolean(stockModal.item)}
        onClose={onCloseStockModal}
        title={stockModal.item ? t(`inventory.${stockModal.action}`) : ''}
        subtitle={
          stockModal.item
            ? `${isRTL ? stockModal.item.nameAr : stockModal.item.name} — ${t('common.stock')}: ${getItemWarehouseQty(stockModal.item, stockWarehouseId)}`
            : ''
        }
        size="sm"
        footer={
          <>
            <Button type="button" variant="outline" onClick={onCloseStockModal}>
              {t('common.cancel')}
            </Button>
            <Button type="button" onClick={onSubmitStock}>
              {t('common.confirm')}
            </Button>
          </>
        }
      >
        {stockModal.item && (
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'المخزن' : 'Warehouse'}</label>
              <select value={stockWarehouseId} onChange={e => onStockWarehouseIdChange(e.target.value)} className={inp}>
                {authorizedWarehouses.map(wh => (
                  <option key={wh.id} value={wh.id}>{isRTL ? wh.nameAr : wh.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('inventory.quantity')}</label>
              <input type="number" step="any" value={stockQty} onChange={e => onStockQtyChange(e.target.value)} className={`${inp} font-numeric`} min={0} />
            </div>
            {stockModal.action === 'receipt' && canViewCost && (
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'سعر التكلفة للوحدة (المتوسط المرجح)' : 'Unit Receipt Cost (Weighted Avg)'}</label>
                <input type="number" value={stockUnitCost} onChange={e => onStockUnitCostChange(e.target.value)} className={`${inp} font-numeric`} min={0} step={0.01} />
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{t('inventory.note')}</label>
              <input value={stockNote} onChange={e => onStockNoteChange(e.target.value)} className={inp} />
            </div>
          </div>
        )}
      </ModalShell>

      {/* ── Bulk Variants Modal ── */}
      <ModalShell
        open={Boolean(variantsModal)}
        onClose={onCloseVariantsModal}
        title={t('inventory.bulkVariants')}
        subtitle={variantsModal ? (isRTL ? variantsModal.nameAr : variantsModal.name) : ''}
        icon={<Ruler size={18} />}
        size="md"
        footer={
          <>
            <Button type="button" variant="outline" onClick={onCloseVariantsModal}>
              {t('common.cancel')}
            </Button>
            <Button type="button" onClick={onGenerateVariants}>
              {t('inventory.generateVariants')}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">{t('inventory.variantSizes')}</label>
            <textarea value={variantSizes} onChange={e => onVariantSizesChange(e.target.value)} rows={2} placeholder={isRTL ? 'مفصولة بفاصلة: S,M,L' : 'comma separated: S,M,L'} className={inp} />
          </div>
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">{t('inventory.variantColors')}</label>
            <textarea value={variantColors} onChange={e => onVariantColorsChange(e.target.value)} rows={2} placeholder={isRTL ? 'مفصولة بفاصلة: أحمر,أزرق' : 'comma separated: Red,Blue'} className={inp} />
          </div>
        </div>
      </ModalShell>

      {/* ── Bulk Price Modal ── */}
      <ModalShell
        open={priceModal}
        onClose={onClosePriceModal}
        title={t('inventory.bulkPrice')}
        icon={<Tag size={18} />}
        size="lg"
        footer={
          <>
            <Button type="button" variant="outline" onClick={onClosePriceModal}>
              {t('common.cancel')}
            </Button>
            {!pricePreviewConfirm ? (
              <Button
                type="button"
                onClick={() => {
                  const val = Number(priceValue);
                  if (!Number.isFinite(val) || val <= 0 || bulkPricePreview.length === 0) {
                    toast.error(isRTL ? 'أدخل قيمة موجبة واختر فئة بها أصناف' : 'Enter a positive value with matching items');
                    return;
                  }
                  onPricePreviewConfirmChange(true);
                }}
              >
                {isRTL ? 'معاينة وتأكيد' : 'Review & Confirm'}
              </Button>
            ) : (
              <Button type="button" variant="destructive" onClick={onApplyBulkPrice}>
                {isRTL ? `تأكيد تطبيق على ${bulkPricePreview.length} صنف` : `Confirm Apply (${bulkPricePreview.length})`}
              </Button>
            )}
          </>
        }
      >
        <div className="space-y-3">
          <select value={priceCategory} onChange={e => { onPriceCategoryChange(e.target.value); onPricePreviewConfirmChange(false); }} className={inp}>
            <option value="all">{t('common.all')}</option>
            {rootCategories.map(cat => (<option key={cat.id} value={cat.id}>{isRTL ? cat.nameAr : cat.name}</option>))}
          </select>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => { onPriceModeChange('margin'); onPricePreviewConfirmChange(false); }}
              className={`flex-1 py-2 rounded-[10px] text-sm font-medium border transition-colors ${priceMode === 'margin' ? 'bg-primary text-primary-foreground border-primary' : 'border-border text-muted-foreground hover:bg-surface-container-low'}`}
            >
              {t('inventory.byMargin')}
            </button>
            <button
              type="button"
              onClick={() => { onPriceModeChange('increase'); onPricePreviewConfirmChange(false); }}
              className={`flex-1 py-2 rounded-[10px] text-sm font-medium border transition-colors ${priceMode === 'increase' ? 'bg-primary text-primary-foreground border-primary' : 'border-border text-muted-foreground hover:bg-surface-container-low'}`}
            >
              {t('inventory.byIncrease')}
            </button>
          </div>
          <input
            type="number"
            min={0}
            step="0.01"
            value={priceValue}
            onChange={e => { onPriceValueChange(e.target.value); onPricePreviewConfirmChange(false); }}
            placeholder={priceMode === 'margin' ? '%' : currency}
            className={`${inp} font-numeric`}
          />
          {bulkPricePreview.length > 0 && (
            <div className="rounded-xl border border-border bg-surface-container-low p-3 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>{isRTL ? `سيتم تحديث ${bulkPricePreview.length} صنف` : `${bulkPricePreview.length} items will be updated`}</span>
                <span className="text-muted-foreground">{isRTL ? 'معاينة الأسعار' : 'Price Preview'}</span>
              </div>
              <div className="max-h-40 overflow-y-auto divide-y divide-border text-xs">
                {bulkPricePreview.slice(0, 15).map(({ item, currentPrice, nextPrice }) => (
                  <div key={item.id} className="py-1.5 flex items-center justify-between gap-2">
                    <span className="truncate flex-1">{isRTL ? item.nameAr : item.name}</span>
                    <bdi dir="ltr" className="font-mono text-muted-foreground tabular-nums bidi-isolate">{formatMoney(currentPrice)}</bdi>
                    <span className="text-muted-foreground">→</span>
                    <bdi dir="ltr" className="font-mono font-semibold text-primary tabular-nums bidi-isolate">{formatMoney(nextPrice)}</bdi>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </ModalShell>

      {/* ── Import Modal ── */}
      <ModalShell
        open={importModal}
        onClose={onCloseImportModal}
        title={`${t('common.import')} (${t('common.items')})`}
        subtitle={
          isRTL
            ? 'يدعم ملفات Excel (.xlsx, .xls) و CSV (.csv) بما فيها ملفات التصدير من الجرد مباشرة.'
            : 'Supports Excel (.xlsx, .xls) and CSV (.csv), including workbooks exported directly from Inventory.'
        }
        icon={<Upload size={18} />}
        size="3xl"
        footer={
          <>
            <Button type="button" variant="outline" onClick={onCloseImportModal}>
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              onClick={onConfirmImport}
              disabled={validImportRows.length === 0 || (totalImportOpeningValue > 0 && !importPostOpeningJournal)}
            >
              {t('common.import')} ({validImportRows.length})
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-container-low p-3">
            <div className="text-xs text-muted-foreground space-y-0.5">
              <p className="font-medium text-foreground">
                {isRTL ? 'الأعمدة المدعومة للاستيراد:' : 'Supported import columns:'}
              </p>
              <p>
                {isRTL
                  ? 'الباركود / الكود، الاسم، الفئة، الوحدة، سعر الشراء، سعر البيع، سعر الجملة، الكمية / المخزون الافتتاحي / المخزون الحالي، الحد الأدنى.'
                  : 'Barcode / Code, Name, Category, Unit, Purchase Price, Sale Price, Wholesale Price, Stock / Current Stock / Opening Stock / Qty, Min Stock.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onDownloadImportTemplate('xlsx')}
                className="gap-1.5 text-xs"
              >
                <Download size={13} />
                <span>{isRTL ? 'قالب Excel' : 'Excel Template'}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onDownloadImportTemplate('csv')}
                className="gap-1.5 text-xs"
              >
                <Download size={13} />
                <span>{isRTL ? 'قالب CSV' : 'CSV Template'}</span>
              </Button>
            </div>
          </div>

          <div className={`grid grid-cols-1 ${authorizedWarehouses.length > 1 ? 'sm:grid-cols-2' : ''} gap-3 items-end`}>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {isRTL ? 'ملف Excel أو CSV' : 'Excel (.xlsx, .xls) or CSV (.csv) file'}
              </label>
              <input
                type="file"
                accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                onChange={onImportFileChange}
                className="w-full text-sm text-muted-foreground file:me-3 file:px-3 file:py-1.5 file:rounded-[10px] file:border-0 file:text-sm file:font-medium file:bg-primary file:text-primary-foreground hover:file:opacity-90 cursor-pointer"
              />
            </div>
            {authorizedWarehouses.length > 1 && (
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  {isRTL ? 'مخزن الرصيد الافتتاحي' : 'Opening Stock Warehouse'}
                </label>
                <select
                  value={importWarehouseId}
                  onChange={e => onImportWarehouseIdChange(e.target.value)}
                  className={inp}
                >
                  {authorizedWarehouses.map(wh => (
                    <option key={wh.id} value={wh.id}>
                      {isRTL ? wh.nameAr : wh.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {importUnmappedHeaders.length > 0 && (
            <div
              role="alert"
              data-testid="import-unmapped-headers-warning"
              className="flex items-start gap-2.5 rounded-xl border border-amber-600/40 bg-amber-500/12 p-3 text-xs text-amber-900 dark:text-amber-200"
            >
              <AlertTriangle size={16} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
              <div className="space-y-1">
                <p className="font-semibold">
                  {isRTL
                    ? 'توجد أعمدة غير معروفة في الملف وسيتم تجاهلها:'
                    : 'Unrecognized columns in this file will be ignored:'}
                </p>
                <p className="font-mono break-words">{importUnmappedHeaders.join(', ')}</p>
              </div>
            </div>
          )}

          {importRows.length > 0 && (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <StatusBadge tone="success" label={isRTL ? `صالح: ${validImportRows.length}` : `Valid: ${validImportRows.length}`} />
                {invalidImportCount > 0 && (
                  <StatusBadge tone="error" label={isRTL ? `غير صالح (سيتم تجاهله): ${invalidImportCount}` : `Invalid (skipped): ${invalidImportCount}`} />
                )}
                {canViewCost && (
                  <StatusBadge tone="neutral" label={isRTL ? `قيمة المخزون الافتتاحي: ${totalImportOpeningValue.toFixed(2)} ${currency}` : `Opening stock value: ${totalImportOpeningValue.toFixed(2)} ${currency}`} />
                )}
              </div>
              <div className="border border-border rounded-xl overflow-auto max-h-64">
                <table className="w-full text-xs">
                  <thead className="bg-surface-container-low sticky top-0 border-b border-border">
                    <tr>
                      <th className="px-2.5 py-2 text-start font-semibold">#</th>
                      <th className="px-2.5 py-2 text-start font-semibold">{t('common.barcode')}</th>
                      <th className="px-2.5 py-2 text-start font-semibold">{t('common.name')}</th>
                      {canViewCost && <th className="px-2.5 py-2 text-end font-semibold">{t('inventory.fields.purchasePrice')}</th>}
                      <th className="px-2.5 py-2 text-end font-semibold">{t('inventory.fields.salePrice')}</th>
                      <th className="px-2.5 py-2 text-end font-semibold">{t('common.stock')}</th>
                      <th className="px-2.5 py-2 text-start font-semibold">{t('common.status')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {importRows.map(row => (
                      <tr key={row.rowIndex} className={row.valid ? '' : 'bg-destructive/10'}>
                        <td className="px-2.5 py-2 font-numeric">{row.rowIndex}</td>
                        <td className="px-2.5 py-2"><CodeToken>{row.data.barcode || '—'}</CodeToken></td>
                        <td className="px-2.5 py-2">{isRTL ? row.data.nameAr : row.data.name}</td>
                        {canViewCost && <td className="px-2.5 py-2 text-end font-numeric">{row.data.purchasePrice ?? 0}</td>}
                        <td className="px-2.5 py-2 text-end font-numeric">{row.data.salePrice ?? 0}</td>
                        <td className="px-2.5 py-2 text-end font-numeric">{row.data.stockQuantity ?? 0}</td>
                        <td className="px-2.5 py-2">
                          {row.valid ? (
                            <span className="text-emerald-700 dark:text-emerald-300 font-medium">{isRTL ? 'صالح' : 'OK'}</span>
                          ) : (
                            <span className="text-destructive font-medium">{row.errors.join(' • ')}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {totalImportOpeningValue > 0 && (
                <label className="flex items-center gap-2 p-3 rounded-xl border border-amber-600/35 bg-amber-500/12 text-xs text-amber-900 dark:text-amber-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={importPostOpeningJournal}
                    onChange={e => onImportPostOpeningJournalChange(e.target.checked)}
                    className="accent-primary"
                  />
                  <span>
                    {isRTL
                      ? `أوافق على ترحيل قيمة المخزون الافتتاحي (${totalImportOpeningValue.toFixed(2)} ${currency}) إلى حساب رأس المال الافتتاحي`
                      : `I confirm posting opening inventory value of ${totalImportOpeningValue.toFixed(2)} ${currency} to Owner Equity`}
                  </span>
                </label>
              )}
            </div>
          )}
        </div>
      </ModalShell>

      {/* ── Barcode Print Modal ── */}
      <ModalShell
        open={barcodeModal}
        onClose={onCloseBarcodeModal}
        title={`${t('inventory.printBarcodes')} (${selectedItems.length})`}
        icon={<Barcode size={18} />}
        size="2xl"
        footer={
          <>
            <Button type="button" variant="outline" onClick={onCloseBarcodeModal}>
              {t('common.close')}
            </Button>
            <Button
              type="button"
              onClick={() => {
                const labels = barcodeContainerRef.current || document.querySelector('.print-barcodes');
                if (!labels || selectedItems.length === 0) {
                  toast.error(isRTL ? 'لا توجد ملصقات باركود جاهزة للطباعة.' : 'No barcode labels ready to print.');
                  return;
                }
                const dir = isRTL ? 'rtl' : 'ltr';
                const title = isRTL ? 'طباعة الباركود' : 'Barcodes';
                printDocument(`<!doctype html><html dir="${dir}"><head><meta charset="utf-8" /><title>${title}</title><style>body{font-family:"IBM Plex Sans Arabic",Arial,sans-serif;margin:0;padding:12px;color:#191B21}.labels{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}.labels>div{background:#fff;border:1px solid #C3C6D4;border-radius:8px;text-align:center;padding:12px;break-inside:avoid;page-break-inside:avoid}p{margin:4px 0 0;font-size:12px;color:#191B21}svg{max-width:100%;height:60px}@media print{body{padding:0}}</style></head><body><div class="labels">${labels.innerHTML}</div></body></html>`);
              }}
            >
              <Printer size={16} />
              {t('common.print')}
            </Button>
          </>
        }
      >
        <div ref={barcodeContainerRef} className="print-barcodes grid grid-cols-2 sm:grid-cols-3 gap-3">
          {selectedItems.map(item => (
            <div key={item.id} className="border border-border rounded-xl p-3 text-center bg-surface-container-low">
              <BarcodeLabel value={item.barcode} />
              <p className="text-xs font-medium text-foreground mt-1">{isRTL ? item.nameAr : item.name}</p>
              <p className="text-[11px] text-muted-foreground mt-0.5"><CodeToken>{item.barcode}</CodeToken></p>
            </div>
          ))}
        </div>
      </ModalShell>
    </>
  );
}
