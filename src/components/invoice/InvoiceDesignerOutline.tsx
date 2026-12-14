// ============================================================
// Fatora ERP - فهرس عناصر مصمم الفاتورة (Designer Outline)
// ------------------------------------------------------------
// يعرض أقسام الفاتورة وحقولها وأعمدة الجدول والعناصر المخصّصة
// بشكل هرمي قابل للطي، مع الاختيار بالنقر أو الكيبورد، وإظهار
// وإعادة العناصر المخفية، وترتيب الأقسام والعناصر بالأزرار فقط
// (بدون سحب وإفلات).
// ============================================================

import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  FileText,
  Image as ImageIcon,
  Layers,
  Minus,
  Plus,
  QrCode,
  ShieldAlert,
  Sparkles,
  Table2,
  Trash2,
  Type,
} from 'lucide-react';
import type {
  InvoiceDesign,
  InvoiceSectionId,
  UniversalBlockKind,
  UniversalFieldId,
  UniversalInvoiceTemplateConfig,
} from '@/types';
import {
  CRITICAL_FIELD_IDS,
  DESIGNER_FIELD_META,
  SAFE_TABLE_COLUMN_CATALOG,
} from './invoiceDesignSchema';
import type { DesignerSelection } from './InvoiceUniversalDocument';

interface InvoiceDesignerOutlineProps {
  design: InvoiceDesign;
  universal: UniversalInvoiceTemplateConfig;
  isRTL: boolean;
  selected: DesignerSelection;
  onSelect: (target: DesignerSelection) => void;
  onMoveSection: (sectionId: InvoiceSectionId, direction: -1 | 1) => void;
  onToggleSection: (sectionId: InvoiceSectionId) => void;
  onToggleField: (fieldId: UniversalFieldId) => void;
  onToggleColumn: (columnId: string) => void;
  onMoveColumn: (columnId: string, direction: -1 | 1) => void;
  onAddColumn: (field: (typeof SAFE_TABLE_COLUMN_CATALOG)[number]['field']) => void;
  onAddBlock: (kind: UniversalBlockKind) => void;
  onDuplicateBlock: (blockId: string) => void;
  onDeleteBlock: (blockId: string) => void;
  onMoveBlock: (blockId: string, direction: -1 | 1) => void;
  onToggleBlock: (blockId: string) => void;
  onRestoreAllHidden: () => void;
}

const SECTION_LABELS: Record<InvoiceSectionId, { ar: string; en: string }> = {
  header: { ar: 'رأس الفاتورة والهوية', en: 'Header & Identity' },
  details: { ar: 'بيانات الطرف والإصدار', en: 'Party & Issue Details' },
  items: { ar: 'جدول الأصناف والأعمدة', en: 'Line Items & Columns' },
  totals: { ar: 'الملخص المالي والمرفقات', en: 'Financial Summary & Side' },
  footer: { ar: 'تذييل الفاتورة', en: 'Invoice Footer' },
};

const BLOCK_KIND_OPTIONS: Array<{
  kind: UniversalBlockKind;
  ar: string;
  en: string;
  icon: typeof Type;
}> = [
  { kind: 'text', ar: 'نص ثابت', en: 'Static Text', icon: Type },
  { kind: 'field', ar: 'حقل ديناميكي', en: 'Dynamic Field', icon: Sparkles },
  { kind: 'image', ar: 'صورة / ختم / توقيع', en: 'Image / Stamp / Sign', icon: ImageIcon },
  { kind: 'notice', ar: 'ملاحظة / شروط', en: 'Notice / Terms', icon: FileText },
  { kind: 'divider', ar: 'فاصل أفقي', en: 'Divider', icon: Minus },
  { kind: 'static_qr', ar: 'رمز QR ثابت', en: 'Static QR', icon: QrCode },
];

export function InvoiceDesignerOutline({
  universal,
  isRTL,
  selected,
  onSelect,
  onMoveSection,
  onToggleSection,
  onToggleField,
  onToggleColumn,
  onMoveColumn,
  onAddColumn,
  onAddBlock,
  onDuplicateBlock,
  onDeleteBlock,
  onMoveBlock,
  onToggleBlock,
  onRestoreAllHidden,
}: InvoiceDesignerOutlineProps) {
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    header: true,
    details: false,
    items: true,
    totals: false,
    footer: false,
    customBlocks: true,
  });
  const [showHiddenOnly, setShowHiddenOnly] = useState(false);
  const [showAddColumnPicker, setShowAddColumnPicker] = useState(false);
  const [showAddBlockPicker, setShowAddBlockPicker] = useState(false);

  const toggleAccordion = (key: string) =>
    setOpenSections(prev => ({ ...prev, [key]: !prev[key] }));

  const hiddenCount =
    DESIGNER_FIELD_META.filter(m => universal.fields[m.id]?.visible === false).length
    + universal.table.columns.filter(c => !c.visible).length
    + universal.blocks.filter(b => !b.visible).length
    + universal.sectionOrder.filter(s => !universal.sections[s]?.visible).length;

  const availableNewColumns = SAFE_TABLE_COLUMN_CATALOG.filter(
    cat => !universal.table.columns.some(c => c.field === cat.field),
  );

  const ClosedChevron = isRTL ? ChevronLeft : ChevronRight;

  return (
    <aside
      aria-label={isRTL ? 'فهرس عناصر الفاتورة' : 'Invoice Element Outline'}
      data-testid="designer-outline"
      className="flex flex-col h-full bg-card border border-border rounded-xl overflow-hidden"
    >
      {/* Header */}
      <div className="px-3 py-2.5 border-b border-border bg-surface-container-low flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Layers size={15} className="text-primary shrink-0" />
          <h3 className="text-xs font-bold text-foreground truncate">
            {isRTL ? 'فهرس العناصر' : 'Elements Outline'}
          </h3>
        </div>
        <button
          type="button"
          data-testid="outline-select-page-btn"
          onClick={() => onSelect({ kind: 'page' })}
          className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${
            selected.kind === 'page'
              ? 'bg-primary text-primary-foreground'
              : 'bg-card border border-border text-muted-foreground hover:text-foreground'
          }`}
        >
          {isRTL ? 'إعدادات الصفحة' : 'Page Setup'}
        </button>
      </div>

      {/* Hidden filter + Restore hidden bar */}
      <div className="px-3 py-2 border-b border-border flex items-center justify-between gap-2 bg-card">
        <button
          type="button"
          data-testid="outline-filter-hidden-btn"
          onClick={() => setShowHiddenOnly(v => !v)}
          className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md border transition-colors ${
            showHiddenOnly
              ? 'border-primary bg-primary/10 text-primary'
              : 'border-border text-muted-foreground hover:text-foreground'
          }`}
        >
          <EyeOff size={12} />
          <span>{isRTL ? `المخفية (${hiddenCount})` : `Hidden (${hiddenCount})`}</span>
        </button>
        {hiddenCount > 0 && (
          <button
            type="button"
            data-testid="outline-restore-hidden-btn"
            onClick={onRestoreAllHidden}
            className="text-[11px] font-semibold text-primary hover:underline"
          >
            {isRTL ? 'إظهار الكل' : 'Show All'}
          </button>
        )}
      </div>

      {/* Scrollable Tree */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {universal.sectionOrder.map((secId, secIdx) => {
          const secCfg = universal.sections[secId];
          const secVisible = secCfg?.visible !== false;
          const isSecSelected = selected.kind === 'section' && selected.sectionId === secId;
          const isOpen = openSections[secId] ?? false;
          const fields = DESIGNER_FIELD_META.filter(m => m.section === secId);
          const visibleFields = showHiddenOnly
            ? fields.filter(m => universal.fields[m.id]?.visible === false)
            : fields;
          const visibleCols = secId === 'items'
            ? (showHiddenOnly ? universal.table.columns.filter(c => !c.visible) : universal.table.columns)
            : [];

          if (showHiddenOnly && secVisible && visibleFields.length === 0 && visibleCols.length === 0) {
            return null;
          }

          return (
            <div
              key={secId}
              data-testid={`outline-section-${secId}`}
              className={`rounded-lg border transition-colors ${
                isSecSelected ? 'border-primary bg-primary/5' : 'border-border bg-card'
              }`}
            >
              <div className="flex items-center gap-1 px-2 py-1.5">
                <button
                  type="button"
                  aria-label={isOpen ? (isRTL ? 'طي القسم' : 'Collapse section') : (isRTL ? 'فتح القسم' : 'Expand section')}
                  onClick={() => toggleAccordion(secId)}
                  className="p-0.5 rounded text-muted-foreground hover:text-foreground"
                >
                  {isOpen ? <ChevronDown size={14} /> : <ClosedChevron size={14} />}
                </button>
                <button
                  type="button"
                  onClick={() => onSelect({ kind: 'section', sectionId: secId })}
                  className={`flex-1 text-start text-xs font-semibold truncate ${
                    secVisible ? 'text-foreground' : 'text-muted-foreground line-through'
                  }`}
                >
                  {isRTL ? SECTION_LABELS[secId].ar : SECTION_LABELS[secId].en}
                </button>
                <div className="flex items-center gap-0.5 shrink-0">
                  {secId !== 'footer' && (
                    <>
                      <button
                        type="button"
                        title={isRTL ? 'تحريك القسم لأعلى' : 'Move section up'}
                        aria-label={isRTL ? `تحريك ${SECTION_LABELS[secId].ar} لأعلى` : `Move ${SECTION_LABELS[secId].en} up`}
                        disabled={secIdx === 0}
                        onClick={() => onMoveSection(secId, -1)}
                        className="p-1 rounded hover:bg-accent text-muted-foreground disabled:opacity-30"
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        type="button"
                        title={isRTL ? 'تحريك القسم لأسفل' : 'Move section down'}
                        aria-label={isRTL ? `تحريك ${SECTION_LABELS[secId].ar} لأسفل` : `Move ${SECTION_LABELS[secId].en} down`}
                        disabled={secIdx >= universal.sectionOrder.filter(s => s !== 'footer').length - 1}
                        onClick={() => onMoveSection(secId, 1)}
                        className="p-1 rounded hover:bg-accent text-muted-foreground disabled:opacity-30"
                      >
                        <ArrowDown size={12} />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    title={secVisible ? (isRTL ? 'إخفاء القسم' : 'Hide section') : (isRTL ? 'إظهار القسم' : 'Show section')}
                    aria-label={secVisible ? (isRTL ? 'إخفاء القسم' : 'Hide section') : (isRTL ? 'إظهار القسم' : 'Show section')}
                    onClick={() => onToggleSection(secId)}
                    className={`p-1 rounded hover:bg-accent ${secVisible ? 'text-foreground' : 'text-muted-foreground'}`}
                  >
                    {secVisible ? <Eye size={13} /> : <EyeOff size={13} />}
                  </button>
                </div>
              </div>

              {isOpen && (
                <div className="px-2 pb-2 pt-1 border-t border-border/60 space-y-1">
                  {/* Table columns inside 'items' section */}
                  {secId === 'items' && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between px-1">
                        <span className="text-[10.5px] font-semibold text-muted-foreground flex items-center gap-1">
                          <Table2 size={11} />
                          {isRTL ? 'أعمدة الجدول' : 'Table Columns'}
                        </span>
                        {availableNewColumns.length > 0 && (
                          <button
                            type="button"
                            data-testid="outline-add-column-toggle"
                            onClick={() => setShowAddColumnPicker(v => !v)}
                            className="inline-flex items-center gap-0.5 text-[10.5px] font-semibold text-primary hover:underline"
                          >
                            <Plus size={11} />
                            {isRTL ? 'إضافة عمود' : 'Add Column'}
                          </button>
                        )}
                      </div>

                      {showAddColumnPicker && availableNewColumns.length > 0 && (
                        <div className="p-1.5 rounded-lg bg-surface-container-low border border-border flex flex-wrap gap-1">
                          {availableNewColumns.map(cat => (
                            <button
                              key={cat.field}
                              type="button"
                              data-testid={`add-column-${cat.field}`}
                              onClick={() => {
                                onAddColumn(cat.field);
                                setShowAddColumnPicker(false);
                              }}
                              className="px-2 py-1 rounded-md bg-card border border-border text-[11px] font-medium text-foreground hover:border-primary hover:text-primary"
                            >
                              + {isRTL ? cat.defaultLabelAr : cat.defaultLabelEn}
                            </button>
                          ))}
                        </div>
                      )}

                      {visibleCols.map((col, cIdx) => {
                        const isColSelected = selected.kind === 'column' && selected.columnId === col.id;
                        return (
                          <div
                            key={col.id}
                            data-testid={`outline-col-${col.field}`}
                            className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs transition-colors ${
                              isColSelected
                                ? 'bg-primary text-primary-foreground'
                                : 'hover:bg-surface-container-low text-foreground'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => onSelect({ kind: 'column', columnId: col.id })}
                              className={`flex-1 text-start truncate ${!col.visible && !isColSelected ? 'line-through text-muted-foreground' : ''}`}
                            >
                              {isRTL ? col.labelAr : col.labelEn}
                              <span className={`ms-1.5 text-[10px] tabular-nums ${isColSelected ? 'opacity-80' : 'text-muted-foreground'}`}>
                                {col.widthPct}%
                              </span>
                            </button>
                            <button
                              type="button"
                              aria-label={isRTL ? 'تقديم العمود' : 'Move column before'}
                              disabled={cIdx === 0}
                              onClick={() => onMoveColumn(col.id, -1)}
                              className="p-0.5 rounded hover:bg-black/10 disabled:opacity-30"
                            >
                              <ArrowUp size={11} />
                            </button>
                            <button
                              type="button"
                              aria-label={isRTL ? 'تأخير العمود' : 'Move column after'}
                              disabled={cIdx === visibleCols.length - 1}
                              onClick={() => onMoveColumn(col.id, 1)}
                              className="p-0.5 rounded hover:bg-black/10 disabled:opacity-30"
                            >
                              <ArrowDown size={11} />
                            </button>
                            <button
                              type="button"
                              data-testid={`outline-col-toggle-${col.field}`}
                              aria-label={col.visible ? (isRTL ? 'إخفاء العمود' : 'Hide column') : (isRTL ? 'إظهار العمود' : 'Show column')}
                              onClick={() => onToggleColumn(col.id)}
                              className="p-0.5 rounded hover:bg-black/10"
                            >
                              {col.visible ? <Eye size={12} /> : <EyeOff size={12} />}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Standard fields in section */}
                  {visibleFields.map(meta => {
                    const isVisible = universal.fields[meta.id]?.visible !== false;
                    const isFieldSelected = selected.kind === 'field' && selected.fieldId === meta.id;
                    const isCriticalHidden = !isVisible && CRITICAL_FIELD_IDS.includes(meta.id);
                    const isLockedBrand = meta.id === 'fatoraBrand';
                    return (
                      <div
                        key={meta.id}
                        data-testid={`outline-field-${meta.id}`}
                        className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs transition-colors ${
                          isFieldSelected
                            ? 'bg-primary text-primary-foreground'
                            : 'hover:bg-surface-container-low text-foreground'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelect({ kind: 'field', fieldId: meta.id })}
                          className={`flex-1 text-start truncate flex items-center gap-1 ${
                            !isVisible && !isFieldSelected ? 'line-through text-muted-foreground' : ''
                          }`}
                        >
                          <span className="truncate">{isRTL ? meta.labelAr : meta.labelEn}</span>
                          {isCriticalHidden && (
                            <ShieldAlert size={11} className="text-amber-600 shrink-0" aria-label={isRTL ? 'عنصر أساسي مخفي' : 'Critical field hidden'} />
                          )}
                        </button>
                        {!isLockedBrand && (
                          <button
                            type="button"
                            data-testid={`outline-field-toggle-${meta.id}`}
                            aria-label={isVisible ? (isRTL ? 'إخفاء الحقل' : 'Hide field') : (isRTL ? 'إظهار الحقل' : 'Show field')}
                            onClick={() => onToggleField(meta.id)}
                            className="p-0.5 rounded hover:bg-black/10 shrink-0"
                          >
                            {isVisible ? <Eye size={12} /> : <EyeOff size={12} />}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}

        {/* Custom Addable Elements Section */}
        <div className="rounded-lg border border-border bg-card">
          <div className="flex items-center justify-between gap-1 px-2 py-1.5">
            <button
              type="button"
              onClick={() => toggleAccordion('customBlocks')}
              className="flex items-center gap-1 text-xs font-semibold text-foreground"
            >
              {openSections.customBlocks ? <ChevronDown size={14} /> : <ClosedChevron size={14} />}
              <span>
                {isRTL ? `عناصر مخصّصة (${universal.blocks.length})` : `Custom Elements (${universal.blocks.length})`}
              </span>
            </button>
            <button
              type="button"
              data-testid="outline-add-element-btn"
              onClick={() => {
                setOpenSections(prev => ({ ...prev, customBlocks: true }));
                setShowAddBlockPicker(v => !v);
              }}
              className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md bg-primary/10 text-primary text-[11px] font-semibold hover:bg-primary/20"
            >
              <Plus size={12} />
              {isRTL ? 'إضافة عنصر' : 'Add Element'}
            </button>
          </div>

          {showAddBlockPicker && (
            <div className="px-2 pb-2 pt-1 border-t border-border/60 grid grid-cols-2 gap-1.5 bg-surface-container-low">
              {BLOCK_KIND_OPTIONS.map(opt => {
                const Icon = opt.icon;
                return (
                  <button
                    key={opt.kind}
                    type="button"
                    data-testid={`add-block-${opt.kind}`}
                    onClick={() => {
                      onAddBlock(opt.kind);
                      setShowAddBlockPicker(false);
                    }}
                    className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg border border-border bg-card text-[11px] font-medium text-foreground hover:border-primary hover:text-primary text-start"
                  >
                    <Icon size={12} className="shrink-0 text-primary" />
                    <span className="truncate">{isRTL ? opt.ar : opt.en}</span>
                  </button>
                );
              })}
            </div>
          )}

          {openSections.customBlocks && (
            <div className="px-2 pb-2 pt-1 border-t border-border/60 space-y-1">
              {universal.blocks.length === 0 ? (
                <p className="text-[11px] text-muted-foreground px-1 py-1.5">
                  {isRTL
                    ? 'يمكنك إضافة ختم، توقيع، صورة، نص، شروط، حقل ديناميكي أو QR ثابت.'
                    : 'Add a stamp, signature, image, text, terms, dynamic field, or static QR.'}
                </p>
              ) : (
                universal.blocks
                  .filter(b => !showHiddenOnly || !b.visible)
                  .map((blk, bIdx, arr) => {
                    const isBlkSelected = selected.kind === 'block' && selected.blockId === blk.id;
                    return (
                      <div
                        key={blk.id}
                        data-testid={`outline-block-${blk.id}`}
                        className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs transition-colors ${
                          isBlkSelected
                            ? 'bg-primary text-primary-foreground'
                            : 'hover:bg-surface-container-low text-foreground'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelect({ kind: 'block', blockId: blk.id })}
                          className={`flex-1 text-start truncate ${!blk.visible && !isBlkSelected ? 'line-through text-muted-foreground' : ''}`}
                        >
                          {isRTL ? blk.labelAr : blk.labelEn}
                        </button>
                        <button
                          type="button"
                          aria-label={isRTL ? 'تحريك لأعلى' : 'Move up'}
                          disabled={bIdx === 0}
                          onClick={() => onMoveBlock(blk.id, -1)}
                          className="p-0.5 rounded hover:bg-black/10 disabled:opacity-30"
                        >
                          <ArrowUp size={11} />
                        </button>
                        <button
                          type="button"
                          aria-label={isRTL ? 'تحريك لأسفل' : 'Move down'}
                          disabled={bIdx === arr.length - 1}
                          onClick={() => onMoveBlock(blk.id, 1)}
                          className="p-0.5 rounded hover:bg-black/10 disabled:opacity-30"
                        >
                          <ArrowDown size={11} />
                        </button>
                        <button
                          type="button"
                          aria-label={isRTL ? 'تكرار العنصر' : 'Duplicate element'}
                          onClick={() => onDuplicateBlock(blk.id)}
                          className="p-0.5 rounded hover:bg-black/10"
                        >
                          <Copy size={11} />
                        </button>
                        <button
                          type="button"
                          aria-label={blk.visible ? (isRTL ? 'إخفاء' : 'Hide') : (isRTL ? 'إظهار' : 'Show')}
                          onClick={() => onToggleBlock(blk.id)}
                          className="p-0.5 rounded hover:bg-black/10"
                        >
                          {blk.visible ? <Eye size={11} /> : <EyeOff size={11} />}
                        </button>
                        <button
                          type="button"
                          aria-label={isRTL ? 'حذف العنصر' : 'Delete element'}
                          onClick={() => onDeleteBlock(blk.id)}
                          className={`p-0.5 rounded ${isBlkSelected ? 'hover:bg-black/15' : 'text-destructive hover:bg-destructive/10'}`}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    );
                  })
              )}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
