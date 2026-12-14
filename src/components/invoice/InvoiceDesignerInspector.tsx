// ============================================================
// Fatora ERP - لوحة خصائص مصمم الفاتورة (Properties Inspector)
// ------------------------------------------------------------
// تعرض خصائص العنصر المحدد (اسمه، قيمته التجريبية، مصدر البيانات)
// وتتيح التعديل المباشر بالعربي والإنجليزي والقياسات والألوان
// والخطوط وقواعد العرض والصور والأعمدة — بالنقر فقط.
// ============================================================

import { type ChangeEvent, useState } from 'react';
import {
  AlertTriangle,
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  Copy,
  Info,
  QrCode,
  Sliders,
  Trash2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import type {
  CompanySettings,
  InvoiceDesign,
  InvoiceSectionId,
  InvoiceType,
  UniversalBlockZone,
  UniversalCustomBlock,
  UniversalDisplayRule,
  UniversalFieldConfig,
  UniversalFieldId,
  UniversalInvoiceTemplateConfig,
  UniversalLanguageRule,
  UniversalPageVisibility,
  UniversalSectionConfig,
  UniversalStyleProps,
  UniversalTableColumnConfig,
  UniversalTableConfig,
} from '@/types';
import {
  ALLOWED_INVOICE_FONTS,
  CRITICAL_FIELD_IDS,
  DESIGNER_FIELD_META,
  SAFE_DYNAMIC_FIELDS,
  SAFE_TABLE_COLUMN_CATALOG,
  resolveDynamicFieldValue,
} from './invoiceDesignSchema';
import { createInvoiceQrImage } from './invoiceQr';
import type { NormalizedInvoice } from './invoiceModel';
import type { DesignerSelection } from './InvoiceUniversalDocument';

interface InvoiceDesignerInspectorProps {
  design: InvoiceDesign;
  universal: UniversalInvoiceTemplateConfig;
  company: CompanySettings;
  sampleInvoice: NormalizedInvoice;
  previewIsRTL: boolean;
  uiIsRTL: boolean;
  selected: DesignerSelection;
  onUpdateDesign: (updater: (prev: InvoiceDesign) => InvoiceDesign) => void;
  onUpdateUniversal: (updater: (prev: UniversalInvoiceTemplateConfig) => UniversalInvoiceTemplateConfig) => void;
  onMoveSection: (sectionId: InvoiceSectionId, direction: -1 | 1) => void;
  onMoveColumn: (columnId: string, direction: -1 | 1) => void;
  onDeleteColumn: (columnId: string) => void;
  onBalanceColumns: () => void;
  onMoveBlock: (blockId: string, direction: -1 | 1) => void;
  onDuplicateBlock: (blockId: string) => void;
  onDeleteBlock: (blockId: string) => void;
}

const MAX_IMAGE_BYTES = 1024 * 1024;
const ALLOWED_IMAGE_MIME = ['image/png', 'image/jpeg', 'image/webp'];

const ZONE_LABELS: Array<{ id: UniversalBlockZone; ar: string; en: string }> = [
  { id: 'header', ar: 'أسفل رأس الفاتورة', en: 'Below Header' },
  { id: 'details', ar: 'أسفل بيانات الطرف والإصدار', en: 'Below Party & Details' },
  { id: 'before_items', ar: 'قبل جدول الأصناف', en: 'Before Items Table' },
  { id: 'side_column', ar: 'العمود الجانبي للملخص (5 أعمدة)', en: 'Summary Side Column (5 cols)' },
  { id: 'after_summary', ar: 'أسفل الملخص المالي (توقيع/ختم)', en: 'Below Financial Summary (Stamp/Sign)' },
  { id: 'footer', ar: 'أعلى تذييل الصفحة', en: 'Above Page Footer' },
];

const DOC_TYPE_OPTIONS: Array<{ id: InvoiceType; ar: string; en: string }> = [
  { id: 'sale', ar: 'بيع', en: 'Sale' },
  { id: 'purchase', ar: 'شراء', en: 'Purchase' },
  { id: 'return', ar: 'مرتجع', en: 'Return' },
  { id: 'exchange', ar: 'استبدال', en: 'Exchange' },
];

const SECTION_NAMES: Record<InvoiceSectionId, { ar: string; en: string }> = {
  header: { ar: 'رأس الفاتورة والهوية', en: 'Header & Identity' },
  details: { ar: 'بيانات الطرف والإصدار', en: 'Party & Issue Details' },
  items: { ar: 'جدول الأصناف', en: 'Line Items Table' },
  totals: { ar: 'الملخص المالي وحساب الطرف', en: 'Financial Summary' },
  footer: { ar: 'تذييل الفاتورة', en: 'Invoice Footer' },
};

async function readSafeImageFile(file: File, isRTL: boolean): Promise<string> {
  if (!ALLOWED_IMAGE_MIME.includes(file.type)) {
    throw new Error(isRTL ? 'يُسمح فقط بصور PNG أو JPG أو WebP.' : 'Only PNG, JPG, or WebP images are allowed.');
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error(isRTL ? 'حجم الصورة يتجاوز الحد الأقصى (1 ميجابايت).' : 'Image exceeds the 1 MB size limit.');
  }
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(isRTL ? 'تعذر قراءة ملف الصورة.' : 'Failed to read image file.'));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(file);
  });
}

function sampleValueForField(
  fieldId: UniversalFieldId,
  invoice: NormalizedInvoice,
  company: CompanySettings,
  design: InvoiceDesign,
  isRTL: boolean,
): string {
  const map: Partial<Record<UniversalFieldId, string>> = {
    storeName: resolveDynamicFieldValue('company.name', invoice, company, design, isRTL),
    storeAddressPhone: [company.address, company.phone].filter(Boolean).join(' | '),
    storeCr: company.commercialRegistration || '—',
    storeTaxId: company.taxId || '—',
    docNumber: invoice.invoiceNumber,
    partyBox: resolveDynamicFieldValue('party.name', invoice, company, design, isRTL),
    partyCode: resolveDynamicFieldValue('party.code', invoice, company, design, isRTL) || '—',
    partyAddressPhone: [invoice.party?.address, invoice.party?.phone].filter(Boolean).join(' | ') || '—',
    partyTaxId: invoice.party?.taxId || '—',
    branch: resolveDynamicFieldValue('invoice.branch', invoice, company, design, isRTL),
    dateTime: resolveDynamicFieldValue('invoice.dateTime', invoice, company, design, isRTL),
    dueDate: resolveDynamicFieldValue('invoice.dueDate', invoice, company, design, isRTL) || '—',
    originalInvoice: invoice.originalInvoiceNumber || '—',
    warehouse: resolveDynamicFieldValue('invoice.warehouse', invoice, company, design, isRTL) || '—',
    salesPerson: invoice.createdBy || '—',
    management: design.managementName || '—',
    subtotal: resolveDynamicFieldValue('totals.subtotal', invoice, company, design, isRTL),
    discount: resolveDynamicFieldValue('totals.discount', invoice, company, design, isRTL),
    shipping: resolveDynamicFieldValue('totals.shipping', invoice, company, design, isRTL),
    vat: resolveDynamicFieldValue('totals.taxAmount', invoice, company, design, isRTL),
    netInvoice: resolveDynamicFieldValue('totals.netTotal', invoice, company, design, isRTL),
    paidAtIssue: resolveDynamicFieldValue('payments.paidAtIssue', invoice, company, design, isRTL),
    invoiceRemaining: resolveDynamicFieldValue('payments.invoiceRemaining', invoice, company, design, isRTL),
    previousBalance: resolveDynamicFieldValue('payments.previousBalance', invoice, company, design, isRTL) || '—',
    finalBar: resolveDynamicFieldValue('payments.totalBalanceDue', invoice, company, design, isRTL),
    thankYou: isRTL ? design.thankYouAr : design.thankYouEn,
  };
  return map[fieldId] || (isRTL ? 'قيمة تلقائية من المستند' : 'Live document value');
}

export function InvoiceDesignerInspector({
  design,
  universal,
  company,
  sampleInvoice,
  previewIsRTL,
  uiIsRTL,
  selected,
  onUpdateDesign,
  onUpdateUniversal,
  onMoveSection,
  onMoveColumn,
  onDeleteColumn,
  onBalanceColumns,
  onMoveBlock,
  onDuplicateBlock,
  onDeleteBlock,
}: InvoiceDesignerInspectorProps) {
  const isRTL = uiIsRTL;
  const [generatingQr, setGeneratingQr] = useState(false);

  const visibleColumnsWidthSum = universal.table.columns
    .filter(c => c.visible)
    .reduce((sum, c) => sum + c.widthPct, 0);

  const handleLogoFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await readSafeImageFile(file, isRTL);
      onUpdateDesign(prev => ({ ...prev, logo: dataUrl, showLogo: true }));
      toast.success(isRTL ? 'تم تحديث شعار المنشأة في المسودة.' : 'Store logo updated in draft.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : (isRTL ? 'تعذر تحميل الشعار.' : 'Could not load logo.'));
    }
  };

  const renderDisplayRulesEditor = (
    rules: UniversalDisplayRule | undefined,
    onChange: (next: UniversalDisplayRule) => void,
    includePageVisibility: boolean,
  ) => {
    const currentDocs = rules?.documentTypes && rules.documentTypes.length > 0
      ? rules.documentTypes
      : (['sale', 'purchase', 'return', 'exchange'] as InvoiceType[]);

    const toggleDocType = (dt: InvoiceType) => {
      const has = currentDocs.includes(dt);
      const next = has ? currentDocs.filter(d => d !== dt) : [...currentDocs, dt];
      if (next.length === 0) return; // Always keep at least 1 document type
      onChange({
        ...rules,
        documentTypes: next.length === 4 ? undefined : next,
      });
    };

    return (
      <div className="rounded-lg border border-border bg-surface-container-low p-2.5 space-y-2.5">
        <p className="text-[11px] font-bold text-foreground">
          {isRTL ? 'قواعد العرض الذكية (قالب واحد متكيّف)' : 'Smart Display Rules (Single Adaptive Template)'}
        </p>

        <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(rules?.hideWhenEmpty)}
            onChange={e => onChange({ ...rules, hideWhenEmpty: e.target.checked })}
          />
          <span>{isRTL ? 'إخفاء تلقائي عند عدم توفر القيمة' : 'Hide automatically when value is empty'}</span>
        </label>

        <div>
          <span className="block text-[11px] text-muted-foreground mb-1">
            {isRTL ? 'إظهار في أنواع المستندات:' : 'Show on document types:'}
          </span>
          <div className="flex flex-wrap gap-1.5">
            {DOC_TYPE_OPTIONS.map(opt => {
              const active = currentDocs.includes(opt.id);
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => toggleDocType(opt.id)}
                  className={`px-2 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                    active
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-card text-muted-foreground border-border hover:text-foreground'
                  }`}
                >
                  {isRTL ? opt.ar : opt.en}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="text-[11px] text-muted-foreground">
            {isRTL ? 'اللغة' : 'Language'}
            <select
              value={rules?.languages || 'all'}
              onChange={e => onChange({ ...rules, languages: e.target.value as UniversalLanguageRule })}
              className="mt-1 w-full h-8 px-2 rounded-lg border border-input bg-card text-xs text-foreground"
            >
              <option value="all">{isRTL ? 'العربية والإنجليزية' : 'Both AR & EN'}</option>
              <option value="ar">{isRTL ? 'العربية فقط' : 'Arabic only'}</option>
              <option value="en">{isRTL ? 'الإنجليزية فقط' : 'English only'}</option>
            </select>
          </label>

          {includePageVisibility && (
            <label className="text-[11px] text-muted-foreground">
              {isRTL ? 'التكرار بالصفحات' : 'Page Repeat'}
              <select
                value={rules?.pageVisibility || 'every'}
                onChange={e => onChange({ ...rules, pageVisibility: e.target.value as UniversalPageVisibility })}
                className="mt-1 w-full h-8 px-2 rounded-lg border border-input bg-card text-xs text-foreground"
              >
                <option value="first">{isRTL ? 'الصفحة الأولى فقط' : 'First page only'}</option>
                <option value="last">{isRTL ? 'الصفحة الأخيرة فقط' : 'Last page only'}</option>
                <option value="every">{isRTL ? 'كل الصفحات' : 'Every page'}</option>
              </select>
            </label>
          )}
        </div>
      </div>
    );
  };

  // ------------------------------------------------------------
  // 1. Page Settings Inspector
  // ------------------------------------------------------------
  const renderPageInspector = () => (
    <div className="space-y-4" data-testid="inspector-page">
      <div className="rounded-lg border border-border bg-surface-container-low p-2.5">
        <p className="text-xs font-bold text-foreground">{isRTL ? 'إعدادات الورقة والهوية (A4)' : 'A4 Page & Identity Setup'}</p>
        <p className="text-[11px] text-muted-foreground mt-0.5">
          {isRTL
            ? 'قالب واحد نشط للشركة يتكيّف تلقائيًا مع اللغة ونوع المستند. لا يؤثر التصميم على أي أرقام مالية.'
            : 'One active company template adapting automatically to language and document type. Styling never alters financial figures.'}
        </p>
      </div>

      {/* Store Logo */}
      <div className="space-y-2">
        <p className="text-xs font-semibold text-foreground">{isRTL ? 'شعار المنشأة (أعلى الفاتورة)' : 'Company Logo (Top of Invoice)'}</p>
        <div className="flex items-center gap-3">
          <div className="w-14 h-14 rounded-lg border border-dashed border-border bg-surface-container-low flex items-center justify-center overflow-hidden shrink-0">
            {design.logo ? (
              <img src={design.logo} alt="Store Logo" className="w-full h-full object-contain p-0.5" />
            ) : (
              <span className="text-[10px] text-muted-foreground">{isRTL ? 'بدون شعار' : 'No logo'}</span>
            )}
          </div>
          <div className="space-y-1.5">
            <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium cursor-pointer hover:bg-primary/90">
              <Upload size={13} />
              <span>{isRTL ? 'رفع شعار' : 'Upload Logo'}</span>
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => void handleLogoFile(e)} className="hidden" />
            </label>
            {design.logo && (
              <button
                type="button"
                onClick={() => onUpdateDesign(prev => ({ ...prev, logo: '' }))}
                className="block text-[11px] text-destructive hover:underline"
              >
                {isRTL ? 'إزالة الشعار' : 'Remove Logo'}
              </button>
            )}
          </div>
        </div>
        <label className="block text-[11px] text-muted-foreground">
          {isRTL ? `مقاس مربع الشعار (${universal.page.logoSizePx}px)` : `Logo box size (${universal.page.logoSizePx}px)`}
          <input
            type="range"
            min={36}
            max={110}
            value={universal.page.logoSizePx}
            onChange={e => onUpdateUniversal(u => ({ ...u, page: { ...u.page, logoSizePx: Number(e.target.value) } }))}
            className="mt-1 w-full"
          />
        </label>
      </div>

      {/* Brand & Surface Colors */}
      <div className="space-y-2">
        <p className="text-xs font-semibold text-foreground">{isRTL ? 'الألوان والخطوط' : 'Colors & Typography'}</p>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-[11px] text-muted-foreground">
            {isRTL ? 'اللون الأساسي للفاتورة' : 'Accent Color'}
            <input
              type="color"
              data-testid="inspector-accent-color"
              value={universal.colors.accentColor}
              onChange={e => {
                const c = e.target.value;
                onUpdateDesign(prev => ({
                  ...prev,
                  accentColor: c,
                  universal: { ...universal, colors: { ...universal.colors, accentColor: c } },
                }));
              }}
              className="mt-1 block w-full h-8 rounded border border-border bg-card cursor-pointer"
            />
          </label>
          <label className="text-[11px] text-muted-foreground">
            {isRTL ? 'خلفية بطاقة الطرف' : 'Party Box Tint'}
            <input
              type="color"
              value={universal.colors.partyBoxBg}
              onChange={e => onUpdateUniversal(u => ({ ...u, colors: { ...u.colors, partyBoxBg: e.target.value } }))}
              className="mt-1 block w-full h-8 rounded border border-border bg-card cursor-pointer"
            />
          </label>
          <label className="text-[11px] text-muted-foreground">
            {isRTL ? 'لون الحدود' : 'Border Color'}
            <input
              type="color"
              value={universal.colors.borderColor}
              onChange={e => onUpdateUniversal(u => ({ ...u, colors: { ...u.colors, borderColor: e.target.value } }))}
              className="mt-1 block w-full h-8 rounded border border-border bg-card cursor-pointer"
            />
          </label>
          <label className="text-[11px] text-muted-foreground">
            {isRTL ? 'لون النص الأساسي' : 'Primary Text'}
            <input
              type="color"
              value={universal.colors.textColor}
              onChange={e => onUpdateUniversal(u => ({ ...u, colors: { ...u.colors, textColor: e.target.value } }))}
              className="mt-1 block w-full h-8 rounded border border-border bg-card cursor-pointer"
            />
          </label>
        </div>

        <label className="block text-[11px] text-muted-foreground">
          {isRTL ? 'خط النصوص الرئيسي (محلي)' : 'Body Font (Local)'}
          <select
            value={universal.typography.bodyFont}
            onChange={e => onUpdateUniversal(u => ({ ...u, typography: { ...u.typography, bodyFont: e.target.value } }))}
            className="mt-1 w-full h-8 px-2 rounded-lg border border-input bg-card text-xs text-foreground"
          >
            {ALLOWED_INVOICE_FONTS.map(f => (
              <option key={f.id} value={f.id}>{isRTL ? f.labelAr : f.labelEn}</option>
            ))}
          </select>
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="text-[11px] text-muted-foreground">
            {isRTL ? `حجم الخط (${universal.typography.baseFontSize}px)` : `Base Font (${universal.typography.baseFontSize}px)`}
            <input
              type="range"
              min={11}
              max={17}
              step={0.5}
              value={universal.typography.baseFontSize}
              onChange={e => onUpdateUniversal(u => ({ ...u, typography: { ...u.typography, baseFontSize: Number(e.target.value) } }))}
              className="mt-1 w-full"
            />
          </label>
          <label className="text-[11px] text-muted-foreground">
            {isRTL ? `هوامش الورقة (${universal.page.paddingPx}px)` : `Page Padding (${universal.page.paddingPx}px)`}
            <input
              type="range"
              min={14}
              max={36}
              value={universal.page.paddingPx}
              onChange={e => onUpdateUniversal(u => ({ ...u, page: { ...u.page, paddingPx: Number(e.target.value) } }))}
              className="mt-1 w-full"
            />
          </label>
        </div>
      </div>

      {/* Footer & Management texts */}
      <div className="space-y-2 border-t border-border pt-3">
        <p className="text-xs font-semibold text-foreground">{isRTL ? 'نصوص التذييل والإدارة' : 'Footer & Management Texts'}</p>
        <label className="block text-[11px] text-muted-foreground">
          {isRTL ? 'رسالة الشكر (عربي)' : 'Thank-You Message (AR)'}
          <input
            dir="rtl"
            data-testid="inspector-thankyou-ar"
            value={design.thankYouAr}
            onChange={e => onUpdateDesign(prev => ({ ...prev, thankYouAr: e.target.value }))}
            className="mt-1 w-full h-8 px-2.5 rounded-lg border border-input bg-card text-xs text-foreground"
          />
        </label>
        <label className="block text-[11px] text-muted-foreground">
          {isRTL ? 'رسالة الشكر (إنجليزي)' : 'Thank-You Message (EN)'}
          <input
            dir="ltr"
            data-testid="inspector-thankyou-en"
            value={design.thankYouEn}
            onChange={e => onUpdateDesign(prev => ({ ...prev, thankYouEn: e.target.value }))}
            className="mt-1 w-full h-8 px-2.5 rounded-lg border border-input bg-card text-xs text-foreground"
          />
        </label>
        <label className="block text-[11px] text-muted-foreground">
          {isRTL ? 'ملاحظات وشروط إضافية (عربي)' : 'Footer Notes / Terms (AR)'}
          <textarea
            dir="rtl"
            rows={2}
            value={design.footerTextAr}
            onChange={e => onUpdateDesign(prev => ({ ...prev, footerTextAr: e.target.value }))}
            className="mt-1 w-full p-2 rounded-lg border border-input bg-card text-xs text-foreground"
          />
        </label>
        <label className="block text-[11px] text-muted-foreground">
          {isRTL ? 'ملاحظات وشروط إضافية (إنجليزي)' : 'Footer Notes / Terms (EN)'}
          <textarea
            dir="ltr"
            rows={2}
            value={design.footerTextEn}
            onChange={e => onUpdateDesign(prev => ({ ...prev, footerTextEn: e.target.value }))}
            className="mt-1 w-full p-2 rounded-lg border border-input bg-card text-xs text-foreground"
          />
        </label>
        <label className="block text-[11px] text-muted-foreground">
          {isRTL ? 'اسم الإدارة / المسؤول (اختياري)' : 'Management Name (Optional)'}
          <input
            value={design.managementName}
            onChange={e => onUpdateDesign(prev => ({ ...prev, managementName: e.target.value }))}
            className="mt-1 w-full h-8 px-2.5 rounded-lg border border-input bg-card text-xs text-foreground"
          />
        </label>
      </div>
    </div>
  );

  // ------------------------------------------------------------
  // 2. Section Inspector
  // ------------------------------------------------------------
  const renderSectionInspector = (sectionId: InvoiceSectionId) => {
    const cfg: UniversalSectionConfig = universal.sections[sectionId] || { visible: true };
    const idx = universal.sectionOrder.indexOf(sectionId);
    const bodyCount = universal.sectionOrder.filter(s => s !== 'footer').length;

    const patchSection = (patch: Partial<UniversalSectionConfig>) =>
      onUpdateUniversal(u => ({
        ...u,
        sections: {
          ...u.sections,
          [sectionId]: { ...u.sections[sectionId], ...patch },
        },
      }));

    const patchTable = (patch: Partial<UniversalTableConfig>) =>
      onUpdateUniversal(u => ({
        ...u,
        table: { ...u.table, ...patch },
      }));

    return (
      <div className="space-y-3.5" data-testid={`inspector-section-${sectionId}`}>
        <div className="rounded-lg border border-border bg-surface-container-low p-2.5">
          <p className="text-xs font-bold text-foreground">
            {isRTL ? SECTION_NAMES[sectionId].ar : SECTION_NAMES[sectionId].en}
          </p>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            {isRTL ? 'قسم بنيوي — يمكنك إظهاره أو ترتيبه بالأزرار أو تخصيص خلفيته.' : 'Structural section — toggle visibility, reorder via buttons, or style background.'}
          </p>
        </div>

        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
            <input
              type="checkbox"
              checked={cfg.visible !== false}
              onChange={e => patchSection({ visible: e.target.checked })}
            />
            <span>{isRTL ? 'إظهار هذا القسم' : 'Show this section'}</span>
          </label>
          {sectionId !== 'footer' && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={idx <= 0}
                onClick={() => onMoveSection(sectionId, -1)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border text-[11px] hover:bg-accent disabled:opacity-40"
              >
                <ArrowUp size={12} /> {isRTL ? 'أعلى' : 'Up'}
              </button>
              <button
                type="button"
                disabled={idx >= bodyCount - 1}
                onClick={() => onMoveSection(sectionId, 1)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border text-[11px] hover:bg-accent disabled:opacity-40"
              >
                <ArrowDown size={12} /> {isRTL ? 'أسفل' : 'Down'}
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="text-[11px] text-muted-foreground">
            {isRTL ? 'لون الخلفية' : 'Background'}
            <input
              type="color"
              value={cfg.backgroundColor || '#ffffff'}
              onChange={e => patchSection({ backgroundColor: e.target.value })}
              className="mt-1 block w-full h-8 rounded border border-border cursor-pointer"
            />
          </label>
          <label className="text-[11px] text-muted-foreground">
            {isRTL ? `مسافة داخلية (${cfg.paddingPx || 0}px)` : `Padding (${cfg.paddingPx || 0}px)`}
            <input
              type="range"
              min={0}
              max={24}
              value={cfg.paddingPx || 0}
              onChange={e => patchSection({ paddingPx: Number(e.target.value) })}
              className="mt-2 w-full"
            />
          </label>
        </div>

        {cfg.backgroundColor && (
          <button
            type="button"
            onClick={() => patchSection({ backgroundColor: undefined, paddingPx: 0 })}
            className="text-[11px] text-primary hover:underline"
          >
            {isRTL ? 'إعادة خلفية القسم للشفاف' : 'Reset section background'}
          </button>
        )}

        {sectionId === 'items' && (
          <div className="border-t border-border pt-3 space-y-2.5">
            <p className="text-xs font-bold text-foreground">{isRTL ? 'إعدادات جدول البنود' : 'Items Table Options'}</p>

            {/* Column width budget indicator */}
            <div className={`rounded-lg border p-2 text-[11px] flex items-center justify-between gap-2 ${
              visibleColumnsWidthSum > 100
                ? 'border-amber-500/50 bg-amber-500/10 text-amber-900 dark:text-amber-200'
                : 'border-border bg-surface-container-low text-muted-foreground'
            }`}>
              <span>
                {isRTL
                  ? `مجموع عروض الأعمدة الظاهرة: ${Math.round(visibleColumnsWidthSum)}%`
                  : `Visible columns width sum: ${Math.round(visibleColumnsWidthSum)}%`}
              </span>
              {Math.round(visibleColumnsWidthSum) !== 100 && (
                <button
                  type="button"
                  onClick={onBalanceColumns}
                  className="font-semibold text-primary hover:underline shrink-0"
                >
                  {isRTL ? 'موازنة لـ 100%' : 'Balance to 100%'}
                </button>
              )}
            </div>

            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={universal.table.wrapDescription}
                onChange={e => patchTable({ wrapDescription: e.target.checked })}
              />
              <span>{isRTL ? 'التفاف وصف الصنف الطويل تلقائيًا' : 'Wrap long item descriptions'}</span>
            </label>
            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={universal.table.showUnitInSubline}
                onChange={e => patchTable({ showUnitInSubline: e.target.checked })}
              />
              <span>{isRTL ? 'إظهار الوحدة والتفاصيل أسفل اسم الصنف' : 'Show unit & details below item name'}</span>
            </label>
            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={universal.table.repeatHeaderOnPages}
                onChange={e => patchTable({ repeatHeaderOnPages: e.target.checked })}
              />
              <span>{isRTL ? 'تكرار رأس الجدول في كل صفحة' : 'Repeat table header on every page'}</span>
            </label>
            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={universal.table.stripedRows}
                onChange={e => patchTable({ stripedRows: e.target.checked })}
              />
              <span>{isRTL ? 'تظليل متبادل للصفوف' : 'Striped alternating rows'}</span>
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-muted-foreground">
                {isRTL ? 'خلفية رأس الجدول' : 'Header Background'}
                <input
                  type="color"
                  value={universal.table.headerBg}
                  onChange={e => patchTable({ headerBg: e.target.value })}
                  className="mt-1 block w-full h-8 rounded border border-border cursor-pointer"
                />
              </label>
              <label className="text-[11px] text-muted-foreground">
                {isRTL ? 'نص رأس الجدول' : 'Header Text'}
                <input
                  type="color"
                  value={universal.table.headerText}
                  onChange={e => patchTable({ headerText: e.target.value })}
                  className="mt-1 block w-full h-8 rounded border border-border cursor-pointer"
                />
              </label>
            </div>
            <label className="block text-[11px] text-muted-foreground">
              {isRTL ? `حجم خط الجدول (${universal.typography.tableFontSize}px)` : `Table Font Size (${universal.typography.tableFontSize}px)`}
              <input
                type="range"
                min={10}
                max={16}
                step={0.5}
                value={universal.typography.tableFontSize}
                onChange={e => onUpdateUniversal(u => ({ ...u, typography: { ...u.typography, tableFontSize: Number(e.target.value) } }))}
                className="mt-1 w-full"
              />
            </label>
          </div>
        )}
      </div>
    );
  };

  // ------------------------------------------------------------
  // 3. Standard Field Inspector
  // ------------------------------------------------------------
  const renderFieldInspector = (fieldId: UniversalFieldId) => {
    const meta = DESIGNER_FIELD_META.find(m => m.id === fieldId);
    if (!meta) return renderPageInspector();
    const cfg: UniversalFieldConfig = universal.fields[fieldId] || { visible: true };
    const isVisible = cfg.visible !== false;
    const isCritical = CRITICAL_FIELD_IDS.includes(fieldId);
    const liveSample = sampleValueForField(fieldId, sampleInvoice, company, design, previewIsRTL);

    const patchField = (patch: Partial<UniversalFieldConfig>) => {
      onUpdateDesign(prev => {
        const nextFields = {
          ...universal.fields,
          [fieldId]: { ...cfg, visible: isVisible, ...patch },
        };
        const nextShowLogo = fieldId === 'storeLogo' && patch.visible !== undefined ? patch.visible : prev.showLogo;
        const nextShowQr = fieldId === 'qrCode' && patch.visible !== undefined ? patch.visible : prev.showQr;
        const nextShowSales = fieldId === 'salesPerson' && patch.visible !== undefined ? patch.visible : prev.showSalesPerson;
        const nextShowMgmt = fieldId === 'management' && patch.visible !== undefined ? patch.visible : prev.showManagement;
        const nextShowPrev = fieldId === 'previousBalance' && patch.visible !== undefined ? patch.visible : prev.showPreviousBalance;
        return {
          ...prev,
          showLogo: nextShowLogo,
          showQr: nextShowQr,
          showSalesPerson: nextShowSales,
          showManagement: nextShowMgmt,
          showPreviousBalance: nextShowPrev,
          universal: { ...universal, fields: nextFields },
        };
      });
    };

    return (
      <div className="space-y-3.5" data-testid={`inspector-field-${fieldId}`}>
        {/* Selected element metadata card: Name + Sample Value + Data Source */}
        <div className="rounded-lg border border-border bg-surface-container-low p-2.5 space-y-1">
          <p className="text-xs font-bold text-foreground">{isRTL ? meta.labelAr : meta.labelEn}</p>
          <p className="text-[11px] text-muted-foreground">
            {isRTL ? 'المصدر:' : 'Data source:'}{' '}
            <span className="font-medium text-foreground">{isRTL ? meta.sourceAr : meta.sourceEn}</span>
          </p>
          <p className="text-[11px] text-muted-foreground truncate">
            {isRTL ? 'القيمة التجريبية:' : 'Sample value:'}{' '}
            <span className="font-mono text-primary font-semibold">{liveSample}</span>
          </p>
        </div>

        {fieldId !== 'fatoraBrand' && (
          <label className="flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
            <input
              type="checkbox"
              data-testid={`inspector-field-visible-${fieldId}`}
              checked={isVisible}
              onChange={e => patchField({ visible: e.target.checked })}
            />
            <span>{isRTL ? 'إظهار هذا العنصر في الفاتورة' : 'Show this element on invoice'}</span>
          </label>
        )}

        {isCritical && !isVisible && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2">
            <AlertTriangle size={14} className="shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p>{isRTL ? 'تحذير: هذا من بيانات التمييز الأساسية للفاتورة.' : 'Warning: This is a key invoice identification field.'}</p>
              <button
                type="button"
                onClick={() => patchField({ visible: true })}
                className="font-semibold underline"
              >
                {isRTL ? 'استعادة الإظهار فورًا' : 'Restore visibility now'}
              </button>
            </div>
          </div>
        )}

        {fieldId === 'qrCode' && (
          <div className="rounded-lg border border-primary/30 bg-primary/5 p-2.5 text-[11px] text-foreground space-y-1.5">
            <div className="flex items-center gap-1.5 font-semibold text-primary">
              <Info size={13} />
              <span>{isRTL ? 'ملاحظة مشاركة نسخة العميل عبر QR' : 'QR Public Customer Copy Notice'}</span>
            </div>
            <p className="text-muted-foreground leading-relaxed">
              {isRTL
                ? 'عند تفعيل QR لفاتورة البيع المُرحّلة، يمكن لأي شخص يحمل الورقة أو الرابط فتح ملف PDF لهذه الفاتورة (بما فيه تفاصيل الرصيد الظاهرة في التصميم) من الموبايل دون تسجيل دخول.'
                : 'When enabled on posted sales invoices, anyone with the printed QR or link can open the invoice PDF (including displayed customer balance details) on mobile without signing in.'}
            </p>
            <label className="block text-[11px] text-muted-foreground pt-1">
              {isRTL ? `مقاس مربع QR (${universal.page.qrSizePx}px)` : `QR Box Size (${universal.page.qrSizePx}px)`}
              <input
                type="range"
                min={56}
                max={116}
                value={universal.page.qrSizePx}
                onChange={e => onUpdateUniversal(u => ({ ...u, page: { ...u.page, qrSizePx: Number(e.target.value) } }))}
                className="mt-1 w-full"
              />
            </label>
          </div>
        )}

        {fieldId === 'storeLogo' && (
          <div className="space-y-2 border-t border-border pt-2">
            <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium cursor-pointer">
              <Upload size={13} />
              <span>{isRTL ? 'تغيير شعار المنشأة' : 'Change Store Logo'}</span>
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => void handleLogoFile(e)} className="hidden" />
            </label>
            <label className="block text-[11px] text-muted-foreground">
              {isRTL ? `حجم الشعار (${universal.page.logoSizePx}px)` : `Logo Size (${universal.page.logoSizePx}px)`}
              <input
                type="range"
                min={36}
                max={110}
                value={universal.page.logoSizePx}
                onChange={e => onUpdateUniversal(u => ({ ...u, page: { ...u.page, logoSizePx: Number(e.target.value) } }))}
                className="mt-1 w-full"
              />
            </label>
          </div>
        )}

        {meta.supportsLabelOverride && (
          <div className="space-y-2 border-t border-border pt-2.5">
            <p className="text-[11px] font-semibold text-foreground">{isRTL ? 'تسمية الحقل باللغتين' : 'Bilingual Field Label'}</p>
            <label className="block text-[11px] text-muted-foreground">
              {isRTL ? 'التسمية بالعربية (اتركه فارغًا للافتراضي)' : 'Arabic Label (blank = default)'}
              <input
                dir="rtl"
                data-testid={`inspector-field-labelAr-${fieldId}`}
                value={cfg.labelAr || ''}
                onChange={e => patchField({ labelAr: e.target.value })}
                placeholder={meta.labelAr}
                className="mt-1 w-full h-8 px-2.5 rounded-lg border border-input bg-card text-xs text-foreground"
              />
            </label>
            <label className="block text-[11px] text-muted-foreground">
              {isRTL ? 'التسمية بالإنجليزية (اتركه فارغًا للافتراضي)' : 'English Label (blank = default)'}
              <input
                dir="ltr"
                data-testid={`inspector-field-labelEn-${fieldId}`}
                value={cfg.labelEn || ''}
                onChange={e => patchField({ labelEn: e.target.value })}
                placeholder={meta.labelEn}
                className="mt-1 w-full h-8 px-2.5 rounded-lg border border-input bg-card text-xs text-foreground"
              />
            </label>
          </div>
        )}

        {fieldId === 'management' && (
          <label className="block text-[11px] text-muted-foreground">
            {isRTL ? 'اسم الإدارة / المسؤول' : 'Management Name'}
            <input
              value={design.managementName}
              onChange={e => onUpdateDesign(prev => ({ ...prev, managementName: e.target.value }))}
              className="mt-1 w-full h-8 px-2.5 rounded-lg border border-input bg-card text-xs text-foreground"
            />
          </label>
        )}

        {fieldId === 'thankYou' && (
          <div className="space-y-2">
            <label className="block text-[11px] text-muted-foreground">
              {isRTL ? 'رسالة الشكر بالعربية' : 'Thank-You (AR)'}
              <input
                dir="rtl"
                value={design.thankYouAr}
                onChange={e => onUpdateDesign(prev => ({ ...prev, thankYouAr: e.target.value }))}
                className="mt-1 w-full h-8 px-2.5 rounded-lg border border-input bg-card text-xs text-foreground"
              />
            </label>
            <label className="block text-[11px] text-muted-foreground">
              {isRTL ? 'رسالة الشكر بالإنجليزية' : 'Thank-You (EN)'}
              <input
                dir="ltr"
                value={design.thankYouEn}
                onChange={e => onUpdateDesign(prev => ({ ...prev, thankYouEn: e.target.value }))}
                className="mt-1 w-full h-8 px-2.5 rounded-lg border border-input bg-card text-xs text-foreground"
              />
            </label>
          </div>
        )}

        {fieldId !== 'fatoraBrand' &&
          renderDisplayRulesEditor(cfg.rules, nextRules => patchField({ rules: nextRules }), false)}
      </div>
    );
  };

  // ------------------------------------------------------------
  // 4. Table Column Inspector
  // ------------------------------------------------------------
  const renderColumnInspector = (columnId: string) => {
    const colIndex = universal.table.columns.findIndex(c => c.id === columnId);
    const col = universal.table.columns[colIndex];
    if (!col) return renderPageInspector();
    const cat = SAFE_TABLE_COLUMN_CATALOG.find(c => c.field === col.field);
    const visibleCount = universal.table.columns.filter(c => c.visible).length;

    const patchCol = (patch: Partial<UniversalTableColumnConfig>) => {
      onUpdateUniversal(u => ({
        ...u,
        table: {
          ...u.table,
          columns: u.table.columns.map(c => (c.id === columnId ? { ...c, ...patch } : c)),
        },
      }));
    };

    return (
      <div className="space-y-3.5" data-testid={`inspector-column-${col.field}`}>
        <div className="rounded-lg border border-border bg-surface-container-low p-2.5 space-y-1">
          <p className="text-xs font-bold text-foreground">
            {isRTL ? `عمود الجدول: ${col.labelAr}` : `Table Column: ${col.labelEn}`}
          </p>
          <p className="text-[11px] text-muted-foreground">
            {isRTL ? 'المصدر:' : 'Source:'}{' '}
            <span className="font-medium text-foreground">{cat ? (isRTL ? cat.sourceAr : cat.sourceEn) : col.field}</span>
          </p>
        </div>

        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
            <input
              type="checkbox"
              data-testid={`inspector-col-visible-${col.field}`}
              checked={col.visible}
              disabled={col.visible && visibleCount <= 1}
              onChange={e => patchCol({ visible: e.target.checked })}
            />
            <span>{isRTL ? 'إظهار العمود' : 'Show column'}</span>
          </label>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={colIndex <= 0}
              onClick={() => onMoveColumn(col.id, -1)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border text-[11px] hover:bg-accent disabled:opacity-40"
            >
              <ArrowUp size={12} /> {isRTL ? 'قبل' : 'Before'}
            </button>
            <button
              type="button"
              disabled={colIndex >= universal.table.columns.length - 1}
              onClick={() => onMoveColumn(col.id, 1)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border text-[11px] hover:bg-accent disabled:opacity-40"
            >
              <ArrowDown size={12} /> {isRTL ? 'بعد' : 'After'}
            </button>
          </div>
        </div>

        <div className="space-y-2">
          <label className="block text-[11px] text-muted-foreground">
            {isRTL ? 'عنوان العمود بالعربية' : 'Column Title (Arabic)'}
            <input
              dir="rtl"
              data-testid={`inspector-col-labelAr-${col.field}`}
              value={col.labelAr}
              onChange={e => patchCol({ labelAr: e.target.value })}
              className="mt-1 w-full h-8 px-2.5 rounded-lg border border-input bg-card text-xs text-foreground"
            />
          </label>
          <label className="block text-[11px] text-muted-foreground">
            {isRTL ? 'عنوان العمود بالإنجليزية' : 'Column Title (English)'}
            <input
              dir="ltr"
              data-testid={`inspector-col-labelEn-${col.field}`}
              value={col.labelEn}
              onChange={e => patchCol({ labelEn: e.target.value })}
              className="mt-1 w-full h-8 px-2.5 rounded-lg border border-input bg-card text-xs text-foreground"
            />
          </label>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-muted-foreground">{isRTL ? 'نسبة عرض العمود' : 'Column Width %'}</span>
            <span className="font-mono font-semibold text-foreground">{col.widthPct}%</span>
          </div>
          <input
            type="range"
            min={5}
            max={55}
            value={col.widthPct}
            onChange={e => patchCol({ widthPct: Number(e.target.value) })}
            className="w-full"
          />
          {visibleColumnsWidthSum > 100 && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
              <span>{isRTL ? `المجموع ${Math.round(visibleColumnsWidthSum)}% يتجاوز عرض الورقة` : `Total ${Math.round(visibleColumnsWidthSum)}% exceeds page width`}</span>
              <button type="button" onClick={onBalanceColumns} className="font-semibold underline shrink-0">
                {isRTL ? 'موازنة' : 'Balance'}
              </button>
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <span className="block text-[11px] text-muted-foreground">{isRTL ? 'المحاذاة الأفقية' : 'Horizontal Alignment'}</span>
          <div className="grid grid-cols-3 gap-1.5">
            {([
              { id: 'start', ar: 'بداية', en: 'Start', Icon: isRTL ? AlignRight : AlignLeft },
              { id: 'center', ar: 'وسط', en: 'Center', Icon: AlignCenter },
              { id: 'end', ar: 'نهاية', en: 'End', Icon: isRTL ? AlignLeft : AlignRight },
            ] as const).map(opt => (
              <button
                key={opt.id}
                type="button"
                onClick={() => patchCol({ align: opt.id })}
                className={`flex items-center justify-center gap-1 py-1.5 rounded-lg border text-[11px] font-medium ${
                  col.align === opt.id
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-card text-foreground border-border hover:bg-surface-container-low'
                }`}
              >
                <opt.Icon size={12} />
                <span>{isRTL ? opt.ar : opt.en}</span>
              </button>
            ))}
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(col.bold)}
            onChange={e => patchCol({ bold: e.target.checked })}
          />
          <span>{isRTL ? 'خط عريض لقيم هذا العمود' : 'Bold text for column values'}</span>
        </label>

        {universal.table.columns.length > 1 && (
          <div className="border-t border-border pt-3">
            <button
              type="button"
              disabled={col.visible && visibleCount <= 1}
              onClick={() => onDeleteColumn(col.id)}
              className="w-full inline-flex items-center justify-center gap-1.5 h-8 rounded-lg border border-destructive/40 text-destructive text-xs font-medium hover:bg-destructive/10 disabled:opacity-40"
            >
              <Trash2 size={13} />
              <span>{isRTL ? 'حذف العمود من الجدول' : 'Remove Column'}</span>
            </button>
          </div>
        )}
      </div>
    );
  };

  // ------------------------------------------------------------
  // 5. Custom Block Inspector (Text / Field / Image / Stamp / Divider / Notice / Static QR)
  // ------------------------------------------------------------
  const renderBlockInspector = (blockId: string) => {
    const bIdx = universal.blocks.findIndex(b => b.id === blockId);
    const blk = universal.blocks[bIdx];
    if (!blk) return renderPageInspector();
    const st: UniversalStyleProps = blk.style || {};

    const patchBlock = (patch: Partial<UniversalCustomBlock>) => {
      onUpdateUniversal(u => ({
        ...u,
        blocks: u.blocks.map(b => (b.id === blockId ? { ...b, ...patch } : b)),
      }));
    };

    const patchStyle = (patch: Partial<UniversalStyleProps>) => {
      patchBlock({ style: { ...st, ...patch } });
    };

    const handleBlockImageUpload = async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const dataUrl = await readSafeImageFile(file, isRTL);
        patchBlock({ imageData: dataUrl, imageAlt: file.name.slice(0, 80) });
        toast.success(isRTL ? 'تمت إضافة الصورة للمسودة.' : 'Image added to draft.');
      } catch (err) {
        toast.error(err instanceof Error ? err.message : (isRTL ? 'تعذر تحميل الصورة.' : 'Could not load image.'));
      }
    };

    const handleGenerateStaticQr = async () => {
      const val = (blk.qrValue || '').trim();
      if (!val) {
        toast.warning(isRTL ? 'اكتب نصًا أو رابطًا أولًا.' : 'Enter text or URL first.');
        return;
      }
      setGeneratingQr(true);
      try {
        const img = await createInvoiceQrImage(val);
        patchBlock({ qrImageData: img });
        toast.success(isRTL ? 'تم توليد رمز QR الثابت.' : 'Static QR generated.');
      } catch (err) {
        toast.error(err instanceof Error ? err.message : (isRTL ? 'تعذر توليد QR.' : 'Failed to generate QR.'));
      } finally {
        setGeneratingQr(false);
      }
    };

    const livePreviewVal = blk.kind === 'field' && blk.fieldKey
      ? resolveDynamicFieldValue(blk.fieldKey, sampleInvoice, company, design, previewIsRTL)
      : blk.kind === 'text' || blk.kind === 'notice'
        ? (previewIsRTL ? blk.textAr : blk.textEn) || blk.textAr || blk.textEn || ''
        : '';

    return (
      <div className="space-y-3.5" data-testid={`inspector-block-${blk.id}`}>
        <div className="rounded-lg border border-border bg-surface-container-low p-2.5 space-y-1">
          <p className="text-xs font-bold text-foreground">{isRTL ? blk.labelAr : blk.labelEn}</p>
          <p className="text-[11px] text-muted-foreground">
            {isRTL ? 'نوع العنصر:' : 'Type:'} <span className="font-semibold text-foreground">{blk.kind}</span>
          </p>
          {livePreviewVal && (
            <p className="text-[11px] text-muted-foreground truncate">
              {isRTL ? 'معاينة:' : 'Sample:'} <span className="text-primary font-medium">{livePreviewVal}</span>
            </p>
          )}
        </div>

        {/* Actions row */}
        <div className="flex flex-wrap items-center gap-1.5">
          <label className="flex items-center gap-1.5 text-xs font-medium text-foreground me-auto cursor-pointer">
            <input
              type="checkbox"
              checked={blk.visible}
              onChange={e => patchBlock({ visible: e.target.checked })}
            />
            <span>{isRTL ? 'ظاهر' : 'Visible'}</span>
          </label>
          <button
            type="button"
            disabled={bIdx <= 0}
            onClick={() => onMoveBlock(blk.id, -1)}
            className="p-1.5 rounded-md border border-border hover:bg-accent disabled:opacity-40"
            title={isRTL ? 'تحريك لأعلى' : 'Move up'}
          >
            <ArrowUp size={12} />
          </button>
          <button
            type="button"
            disabled={bIdx >= universal.blocks.length - 1}
            onClick={() => onMoveBlock(blk.id, 1)}
            className="p-1.5 rounded-md border border-border hover:bg-accent disabled:opacity-40"
            title={isRTL ? 'تحريك لأسفل' : 'Move down'}
          >
            <ArrowDown size={12} />
          </button>
          <button
            type="button"
            onClick={() => onDuplicateBlock(blk.id)}
            className="p-1.5 rounded-md border border-border hover:bg-accent"
            title={isRTL ? 'تكرار' : 'Duplicate'}
          >
            <Copy size={12} />
          </button>
          <button
            type="button"
            onClick={() => onDeleteBlock(blk.id)}
            className="p-1.5 rounded-md border border-destructive/40 text-destructive hover:bg-destructive/10"
            title={isRTL ? 'حذف' : 'Delete'}
          >
            <Trash2 size={12} />
          </button>
        </div>

        {/* Zone & Width */}
        <div className="grid grid-cols-1 gap-2">
          <label className="text-[11px] text-muted-foreground">
            {isRTL ? 'الموضع المنطقي في الورقة' : 'Logical Placement Zone'}
            <select
              data-testid="inspector-block-zone"
              value={blk.zone}
              onChange={e => patchBlock({ zone: e.target.value as UniversalBlockZone })}
              className="mt-1 w-full h-8 px-2 rounded-lg border border-input bg-card text-xs text-foreground"
            >
              {ZONE_LABELS.map(z => (
                <option key={z.id} value={z.id}>{isRTL ? z.ar : z.en}</option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-[11px] text-muted-foreground">
              {isRTL ? 'التسمية بالعربية' : 'Label (AR)'}
              <input
                dir="rtl"
                data-testid="inspector-block-labelAr"
                value={blk.labelAr}
                onChange={e => patchBlock({ labelAr: e.target.value })}
                className="mt-1 w-full h-8 px-2 rounded-lg border border-input bg-card text-xs text-foreground"
              />
            </label>
            <label className="text-[11px] text-muted-foreground">
              {isRTL ? 'التسمية بالإنجليزية' : 'Label (EN)'}
              <input
                dir="ltr"
                data-testid="inspector-block-labelEn"
                value={blk.labelEn}
                onChange={e => patchBlock({ labelEn: e.target.value })}
                className="mt-1 w-full h-8 px-2 rounded-lg border border-input bg-card text-xs text-foreground"
              />
            </label>
          </div>
          {blk.zone !== 'side_column' && (
            <div className="grid grid-cols-2 gap-1.5">
              {([
                { id: 'full', ar: 'عرض كامل (12 عمودًا)', en: 'Full width (12 cols)' },
                { id: 'half', ar: 'نصف العرض (6 أعمدة)', en: 'Half width (6 cols)' },
              ] as const).map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => patchBlock({ width: opt.id })}
                  className={`py-1.5 px-2 rounded-lg border text-[11px] font-medium ${
                    blk.width === opt.id
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-card text-foreground border-border'
                  }`}
                >
                  {isRTL ? opt.ar : opt.en}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Kind-specific content */}
        {(blk.kind === 'text' || blk.kind === 'notice') && (
          <div className="space-y-2 border-t border-border pt-2.5">
            <label className="block text-[11px] text-muted-foreground">
              {isRTL ? 'النص بالعربية' : 'Arabic Text'}
              <textarea
                dir="rtl"
                rows={2}
                data-testid="inspector-block-textAr"
                value={blk.textAr || ''}
                onChange={e => patchBlock({ textAr: e.target.value })}
                className="mt-1 w-full p-2 rounded-lg border border-input bg-card text-xs text-foreground"
              />
            </label>
            <label className="block text-[11px] text-muted-foreground">
              {isRTL ? 'النص بالإنجليزية' : 'English Text'}
              <textarea
                dir="ltr"
                rows={2}
                data-testid="inspector-block-textEn"
                value={blk.textEn || ''}
                onChange={e => patchBlock({ textEn: e.target.value })}
                className="mt-1 w-full p-2 rounded-lg border border-input bg-card text-xs text-foreground"
              />
            </label>
          </div>
        )}

        {blk.kind === 'field' && (
          <div className="space-y-2 border-t border-border pt-2.5">
            <label className="block text-[11px] text-muted-foreground">
              {isRTL ? 'الحقل الديناميكي المرتبط (قائمة آمنة)' : 'Bound Dynamic Field (Safe Allowlist)'}
              <select
                data-testid="inspector-block-fieldKey"
                value={blk.fieldKey || 'invoice.notes'}
                onChange={e => patchBlock({ fieldKey: e.target.value })}
                className="mt-1 w-full h-8 px-2 rounded-lg border border-input bg-card text-xs text-foreground"
              >
                {SAFE_DYNAMIC_FIELDS.map(f => (
                  <option key={f.key} value={f.key}>
                    {isRTL ? `${f.labelAr} (${f.sourceAr})` : `${f.labelEn} (${f.sourceEn})`}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        {blk.kind === 'image' && (
          <div className="space-y-2.5 border-t border-border pt-2.5">
            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium cursor-pointer">
                <Upload size={13} />
                <span>{isRTL ? 'اختيار صورة / ختم / توقيع' : 'Upload Image / Stamp / Sign'}</span>
                <input
                  type="file"
                  data-testid="inspector-block-image-input"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={e => void handleBlockImageUpload(e)}
                  className="hidden"
                />
              </label>
              {blk.imageData && (
                <button
                  type="button"
                  onClick={() => patchBlock({ imageData: undefined, imageRef: undefined })}
                  className="text-[11px] text-destructive hover:underline"
                >
                  {isRTL ? 'إزالة' : 'Remove'}
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-muted-foreground">
                {isRTL ? `العرض (${blk.imageWidthPx || 110}px)` : `Width (${blk.imageWidthPx || 110}px)`}
                <input
                  type="range"
                  min={32}
                  max={320}
                  value={blk.imageWidthPx || 110}
                  onChange={e => patchBlock({ imageWidthPx: Number(e.target.value) })}
                  className="mt-1 w-full"
                />
              </label>
              <label className="text-[11px] text-muted-foreground">
                {isRTL ? `الارتفاع (${blk.imageHeightPx || 72}px)` : `Height (${blk.imageHeightPx || 72}px)`}
                <input
                  type="range"
                  min={24}
                  max={200}
                  value={blk.imageHeightPx || 72}
                  onChange={e => patchBlock({ imageHeightPx: Number(e.target.value) })}
                  className="mt-1 w-full"
                />
              </label>
            </div>
          </div>
        )}

        {blk.kind === 'static_qr' && (
          <div className="space-y-2 border-t border-border pt-2.5">
            <p className="text-[11px] text-muted-foreground">
              {isRTL
                ? 'رمز QR ثابت (مثل رابط موقع المحل أو واتساب) — منفصل تمامًا عن QR فتح ملف PDF للفاتورة.'
                : 'Static QR code (e.g., store website or WhatsApp) — completely separate from the invoice PDF share QR.'}
            </p>
            <input
              dir="ltr"
              value={blk.qrValue || ''}
              onChange={e => patchBlock({ qrValue: e.target.value })}
              placeholder="https://example.com"
              className="w-full h-8 px-2.5 rounded-lg border border-input bg-card text-xs font-mono text-foreground"
            />
            <button
              type="button"
              disabled={generatingQr}
              onClick={() => void handleGenerateStaticQr()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium disabled:opacity-50"
            >
              <QrCode size={13} />
              <span>{generatingQr ? (isRTL ? 'جارٍ التوليد…' : 'Generating…') : (isRTL ? 'توليد QR ثابت' : 'Generate Static QR')}</span>
            </button>
            <label className="block text-[11px] text-muted-foreground">
              {isRTL ? `مقاس QR (${blk.imageWidthPx || 84}px)` : `QR Size (${blk.imageWidthPx || 84}px)`}
              <input
                type="range"
                min={48}
                max={140}
                value={blk.imageWidthPx || 84}
                onChange={e => {
                  const sz = Number(e.target.value);
                  patchBlock({ imageWidthPx: sz, imageHeightPx: sz });
                }}
                className="mt-1 w-full"
              />
            </label>
          </div>
        )}

        {/* Style Controls */}
        <div className="space-y-2.5 border-t border-border pt-2.5">
          <p className="text-[11px] font-bold text-foreground">{isRTL ? 'التنسيق والمحاذاة والحدود' : 'Style, Alignment & Borders'}</p>
          <div className="grid grid-cols-3 gap-1.5">
            {([
              { id: 'start', ar: 'بداية', en: 'Start' },
              { id: 'center', ar: 'وسط', en: 'Center' },
              { id: 'end', ar: 'نهاية', en: 'End' },
            ] as const).map(opt => (
              <button
                key={opt.id}
                type="button"
                onClick={() => patchStyle({ align: opt.id })}
                className={`py-1 rounded-md border text-[11px] font-medium ${
                  (st.align || 'start') === opt.id
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-card text-foreground border-border'
                }`}
              >
                {isRTL ? opt.ar : opt.en}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="text-[11px] text-muted-foreground">
              {isRTL ? `حجم الخط (${st.fontSize || 12}px)` : `Font (${st.fontSize || 12}px)`}
              <input
                type="range"
                min={9}
                max={24}
                value={st.fontSize || 12}
                onChange={e => patchStyle({ fontSize: Number(e.target.value) })}
                className="mt-1 w-full"
              />
            </label>
            <label className="text-[11px] text-muted-foreground">
              {isRTL ? 'وزن الخط' : 'Weight'}
              <select
                value={st.fontWeight || 400}
                onChange={e => patchStyle({ fontWeight: Number(e.target.value) as 400 | 500 | 600 | 700 })}
                className="mt-1 w-full h-8 px-2 rounded-lg border border-input bg-card text-xs text-foreground"
              >
                <option value={400}>{isRTL ? 'عادي' : 'Regular'}</option>
                <option value={500}>{isRTL ? 'متوسط' : 'Medium'}</option>
                <option value={600}>{isRTL ? 'شبه عريض' : 'Semibold'}</option>
                <option value={700}>{isRTL ? 'عريض' : 'Bold'}</option>
              </select>
            </label>
            <label className="text-[11px] text-muted-foreground">
              {isRTL ? 'لون النص' : 'Text Color'}
              <input
                type="color"
                value={st.color || universal.colors.textColor}
                onChange={e => patchStyle({ color: e.target.value })}
                className="mt-1 block w-full h-8 rounded border border-border cursor-pointer"
              />
            </label>
            <label className="text-[11px] text-muted-foreground">
              {isRTL ? 'لون الحدود' : 'Border Color'}
              <input
                type="color"
                value={st.borderColor || universal.colors.borderColor}
                onChange={e => patchStyle({ borderColor: e.target.value })}
                className="mt-1 block w-full h-8 rounded border border-border cursor-pointer"
              />
            </label>
            <label className="text-[11px] text-muted-foreground">
              {isRTL ? 'نمط الحدود' : 'Border Style'}
              <select
                value={st.borderStyle || 'none'}
                onChange={e => {
                  const val = e.target.value as UniversalStyleProps['borderStyle'];
                  patchStyle({ borderStyle: val, borderWidth: val === 'none' ? 0 : Math.max(1, st.borderWidth || 1) });
                }}
                className="mt-1 w-full h-8 px-2 rounded-lg border border-input bg-card text-xs text-foreground"
              >
                <option value="none">{isRTL ? 'بدون حد' : 'None'}</option>
                <option value="solid">{isRTL ? 'متصل' : 'Solid'}</option>
                <option value="dashed">{isRTL ? 'متقطع' : 'Dashed'}</option>
                <option value="dotted">{isRTL ? 'منقّط' : 'Dotted'}</option>
              </select>
            </label>
            <label className="text-[11px] text-muted-foreground">
              {isRTL ? `مسافة داخلية (${st.paddingPx ?? 4}px)` : `Padding (${st.paddingPx ?? 4}px)`}
              <input
                type="range"
                min={0}
                max={24}
                value={st.paddingPx ?? 4}
                onChange={e => patchStyle({ paddingPx: Number(e.target.value) })}
                className="mt-1 w-full"
              />
            </label>
          </div>
        </div>

        {renderDisplayRulesEditor(blk.rules, nextRules => patchBlock({ rules: nextRules }), true)}
      </div>
    );
  };

  return (
    <aside
      aria-label={isRTL ? 'لوحة خصائص العنصر' : 'Element Properties Inspector'}
      data-testid="designer-inspector"
      className="flex flex-col h-full bg-card border border-border rounded-xl overflow-hidden"
    >
      <div className="px-3 py-2.5 border-b border-border bg-surface-container-low flex items-center gap-1.5">
        <Sliders size={15} className="text-primary shrink-0" />
        <h3 className="text-xs font-bold text-foreground truncate">
          {isRTL ? 'خصائص العنصر المحدد' : 'Selected Element Properties'}
        </h3>
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        {selected.kind === 'page' && renderPageInspector()}
        {selected.kind === 'section' && renderSectionInspector(selected.sectionId)}
        {selected.kind === 'field' && renderFieldInspector(selected.fieldId)}
        {selected.kind === 'column' && renderColumnInspector(selected.columnId)}
        {selected.kind === 'block' && renderBlockInspector(selected.blockId)}
      </div>
    </aside>
  );
}
