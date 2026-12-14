import { useTranslation } from 'react-i18next';
import { Edit2, Layers, Tag, Trash2, X } from 'lucide-react';
import type { Category, Item } from '@/types';
import { Button } from '@/components/ui/button';
import { StateFeedback } from '@/components/ui/StateFeedback';

const inp =
  'flex-1 min-w-[140px] px-3 py-2 border border-border rounded-[10px] text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground';

interface CustomUnit {
  value: string;
  label: string;
  labelAr: string;
}

interface InventoryCatalogTabProps {
  isRTL: boolean;
  canEdit: boolean;
  categories: Category[];
  items: Item[];
  baseUnitOptions: { value: string; label: string }[];
  customUnits: CustomUnit[];
  catName: string;
  catNameAr: string;
  editingCatId: string | null;
  newCustomUnit: string;
  onCatNameChange: (v: string) => void;
  onCatNameArChange: (v: string) => void;
  onSaveCategory: () => void;
  onCancelCatEdit: () => void;
  onStartCatEdit: (cat: Category) => void;
  onDeleteCategory: (id: string) => void;
  onNewCustomUnitChange: (v: string) => void;
  onAddCustomUnit: () => void;
  onRemoveCustomUnit: (value: string) => void;
}

export function InventoryCatalogTab({
  isRTL,
  canEdit,
  categories,
  items,
  baseUnitOptions,
  customUnits,
  catName,
  catNameAr,
  editingCatId,
  newCustomUnit,
  onCatNameChange,
  onCatNameArChange,
  onSaveCategory,
  onCancelCatEdit,
  onStartCatEdit,
  onDeleteCategory,
  onNewCustomUnitChange,
  onAddCustomUnit,
  onRemoveCustomUnit,
}: InventoryCatalogTabProps) {
  const { t } = useTranslation();

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div className="bg-card rounded-xl border border-border p-5 space-y-4 shadow-xs">
        <h3 className="font-headline text-sm font-bold text-foreground flex items-center gap-2">
          <Tag size={16} className="text-primary" />
          <span>{isRTL ? 'إدارة الفئات' : 'Manage Categories'}</span>
        </h3>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            <input
              value={catNameAr}
              onChange={e => onCatNameArChange(e.target.value)}
              placeholder={isRTL ? 'اسم الفئة بالعربية' : 'Arabic name'}
              className={inp}
            />
            <input
              value={catName}
              onChange={e => onCatNameChange(e.target.value)}
              placeholder={isRTL ? 'اسم الفئة بالإنجليزية' : 'English name'}
              className={inp}
            />
            <Button type="button" size="sm" onClick={onSaveCategory}>
              {editingCatId ? t('common.save') : t('common.add')}
            </Button>
            {editingCatId && (
              <Button type="button" size="sm" variant="outline" onClick={onCancelCatEdit}>
                {t('common.cancel')}
              </Button>
            )}
          </div>
        )}
        {categories.length === 0 ? (
          <StateFeedback state="empty" title={isRTL ? 'لا توجد فئات بعد' : 'No categories yet'} />
        ) : (
          <div className="divide-y divide-border border border-border rounded-xl overflow-hidden">
            {categories.map(cat => (
              <div key={cat.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-sm hover:bg-surface-container-low transition-colors">
                <div className="min-w-0">
                  <span className="font-medium text-foreground">{isRTL ? cat.nameAr : cat.name}</span>
                  <span className="text-xs text-muted-foreground ms-2 font-numeric">
                    ({items.filter(i => i.categoryId === cat.id).length})
                  </span>
                </div>
                {canEdit && (
                  <div className="flex items-center gap-1">
                    <button
                      aria-label={isRTL ? 'تعديل الفئة' : 'Edit category'}
                      type="button"
                      onClick={() => onStartCatEdit(cat)}
                      className="p-1.5 rounded-[8px] hover:bg-primary/10 text-primary transition-colors"
                    >
                      <Edit2 size={14} />
                    </button>
                    <button
                      aria-label={isRTL ? 'حذف الفئة' : 'Delete category'}
                      type="button"
                      onClick={() => onDeleteCategory(cat.id)}
                      className="p-1.5 rounded-[8px] hover:bg-destructive/10 text-destructive transition-colors"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="bg-card rounded-xl border border-border p-5 space-y-4 shadow-xs">
        <h3 className="font-headline text-sm font-bold text-foreground flex items-center gap-2">
          <Layers size={16} className="text-primary" />
          <span>{isRTL ? 'وحدات القياس المخصصة' : 'Custom Measurement Units'}</span>
        </h3>
        {canEdit && (
          <div className="flex gap-2">
            <input
              value={newCustomUnit}
              onChange={e => onNewCustomUnitChange(e.target.value)}
              placeholder={isRTL ? 'مثال: شريط / أنبوب / عبوة' : 'e.g. Strip / Pack / Tube'}
              className={inp}
            />
            <Button type="button" size="sm" onClick={onAddCustomUnit}>
              {isRTL ? 'إضافة وحدة' : 'Add Unit'}
            </Button>
          </div>
        )}
        <div className="space-y-2.5">
          <p className="text-xs text-muted-foreground">{isRTL ? 'الوحدات المتاحة في نماذج الأصناف:' : 'Available item units:'}</p>
          <div className="flex flex-wrap gap-2">
            {baseUnitOptions.map(u => (
              <span key={u.value} className="px-2.5 py-1 rounded-[8px] bg-surface-container-low border border-border text-xs text-muted-foreground">
                {u.label}
              </span>
            ))}
            {customUnits.map(u => (
              <span key={u.value} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[8px] bg-primary/10 border border-primary/20 text-primary text-xs font-medium">
                <span>{isRTL ? (u.labelAr || u.label) : (u.label || u.labelAr)}</span>
                {canEdit && (
                  <button
                    aria-label={isRTL ? 'إزالة الوحدة' : 'Remove unit'}
                    type="button"
                    onClick={() => onRemoveCustomUnit(u.value)}
                    className="hover:text-destructive transition-colors"
                  >
                    <X size={12} />
                  </button>
                )}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
