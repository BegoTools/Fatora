// ============================================================
// Fatora ERP - نوافذ الاستعادة والتاريخ والاستيراد الآمن (P02 / T24)
// ------------------------------------------------------------
// 1) معاينة استعادة الافتراضي مع الفروق قبل التطبيق على المسودة
// 2) سجل الرجوع الداخلي لإصدارات القالب الواحد (بدون تعدد قوالب)
// 3) استيراد Excel/PDF ومعاينة التوافق والترقية على مسودة منفصلة
// ============================================================

import { displayLocale } from '@/lib/displayLocale';
import { type ChangeEvent, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  History,
  Layers,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import { FocusTrap } from '@/components/ui/FocusTrap';
import { Button } from '@/components/ui/button';
import type { CompanySettings, InvoiceDesign, InvoiceDesignRevision, InvoiceSpreadsheetLayout } from '@/types';
import { buildDesignDiffSummary, restoreRevisionIntoDraft } from './invoiceDesignSchema';
import {
  analyzeLegacySpreadsheet,
  convertLegacySpreadsheetToUniversalDraft,
  stageImportedTemplateFile,
  type LegacyCompatibilityReport,
  type StagedImportDraft,
} from './invoiceDesignMigration';
import { mapInvoiceItemRange } from './invoiceSpreadsheetTemplate';
import { InvoiceSpreadsheetPreview } from './InvoiceSpreadsheetDesigner';
import { InvoiceUniversalDocument } from './InvoiceUniversalDocument';
import type { NormalizedInvoice } from './invoiceModel';

// ------------------------------------------------------------
// 1. Reset to Default Preview Modal
// ------------------------------------------------------------
interface ResetDefaultModalProps {
  currentDraft: InvoiceDesign;
  defaultDesign: InvoiceDesign;
  company: CompanySettings;
  sampleInvoice: NormalizedInvoice;
  isRTL: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function ResetDefaultPreviewModal({
  currentDraft,
  defaultDesign,
  company,
  sampleInvoice,
  isRTL,
  onConfirm,
  onClose,
}: ResetDefaultModalProps) {
  const diffs = useMemo(
    () => buildDesignDiffSummary(currentDraft, defaultDesign, isRTL),
    [currentDraft, defaultDesign, isRTL],
  );

  return (
    <FocusTrap>
      <div
        role="dialog"
        aria-modal="true"
        data-testid="reset-default-modal"
        className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-6 pb-20 bg-black/55 backdrop-blur-[1px]"
      >
        <div className="bg-card border border-border rounded-2xl shadow-xl w-full max-w-4xl max-h-[78vh] flex flex-col overflow-hidden">
          <div className="px-5 py-3.5 border-b border-border bg-surface-container-low flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <RotateCcw size={17} className="text-primary" />
              <h3 className="font-headline text-base font-bold text-foreground">
                {isRTL ? 'معاينة استعادة القالب الافتراضي' : 'Preview Reset to Default Template'}
              </h3>
            </div>
            <button type="button" onClick={onClose} aria-label={isRTL ? 'إغلاق' : 'Close'} className="p-1.5 rounded-lg hover:bg-accent text-muted-foreground">
              <X size={18} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 space-y-3">
              <p className="text-xs text-muted-foreground leading-relaxed">
                {isRTL
                  ? 'سيتم تطبيق القالب الافتراضي على المسودة فقط، ولن يُستبدل القالب النشط إلا بعد الضغط على «حفظ». سجل الإصدارات السابقة يظل محفوظًا للرجوع في أي وقت.'
                  : 'The default template will be loaded into your draft only. The active template is not replaced until you confirm Save, and prior revisions remain in history.'}
              </p>
              <div className="rounded-xl border border-border bg-surface-container-low p-3 space-y-1.5">
                <p className="text-xs font-bold text-foreground">
                  {isRTL ? `الفروق التي ستتغير (${diffs.length})` : `Changes to be applied (${diffs.length})`}
                </p>
                {diffs.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{isRTL ? 'المسودة تطابق الافتراضي بالفعل.' : 'Draft already matches default.'}</p>
                ) : (
                  <ul className="list-disc ps-4 text-xs text-foreground space-y-1">
                    {diffs.map((line, i) => <li key={i}>{line}</li>)}
                  </ul>
                )}
              </div>
            </div>

            <div className="lg:col-span-7 rounded-xl border border-border bg-surface-container p-3 overflow-auto max-h-[56vh]">
              <div className="origin-top scale-[0.68] w-[147%]">
                <InvoiceUniversalDocument
                  invoice={sampleInvoice}
                  company={company}
                  design={defaultDesign}
                  type="sale"
                  isRTL={isRTL}
                />
              </div>
            </div>
          </div>

          <div className="px-5 py-3 border-t border-border bg-surface-container-low flex items-center justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {isRTL ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button type="button" size="sm" data-testid="confirm-reset-default-btn" onClick={onConfirm}>
              <RotateCcw size={14} />
              <span>{isRTL ? 'تطبيق الافتراضي على المسودة' : 'Apply Default to Draft'}</span>
            </Button>
          </div>
        </div>
      </div>
    </FocusTrap>
  );
}

// ------------------------------------------------------------
// 2. Internal Version History / Rollback Modal (Single Template)
// ------------------------------------------------------------
interface RevisionHistoryModalProps {
  currentDraft: InvoiceDesign;
  activeDesign: InvoiceDesign;
  isRTL: boolean;
  onRestoreRevision: (revision: InvoiceDesignRevision) => void;
  onClose: () => void;
}

export function RevisionHistoryModal({
  currentDraft,
  activeDesign,
  isRTL,
  onRestoreRevision,
  onClose,
}: RevisionHistoryModalProps) {
  const revisions = useMemo(
    () => [...(activeDesign.history || [])].sort((a, b) => b.version - a.version),
    [activeDesign.history],
  );
  const [selectedVer, setSelectedVer] = useState<number | null>(revisions[0]?.version ?? null);
  const chosen = revisions.find(r => r.version === selectedVer) || null;
  const previewDiffs = useMemo(() => {
    if (!chosen) return [];
    const restored = restoreRevisionIntoDraft(currentDraft, chosen);
    return buildDesignDiffSummary(currentDraft, restored, isRTL);
  }, [chosen, currentDraft, isRTL]);

  return (
    <FocusTrap>
      <div
        role="dialog"
        aria-modal="true"
        data-testid="revision-history-modal"
        className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-8 pb-20 bg-black/55 backdrop-blur-[1px]"
      >
        <div className="bg-card border border-border rounded-2xl shadow-xl w-full max-w-2xl max-h-[76vh] flex flex-col overflow-hidden">
          <div className="px-5 py-3.5 border-b border-border bg-surface-container-low flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <History size={17} className="text-primary" />
              <h3 className="font-headline text-base font-bold text-foreground">
                {isRTL ? 'سجل الرجوع الداخلي للقالب' : 'Template Rollback History'}
              </h3>
            </div>
            <button type="button" onClick={onClose} aria-label={isRTL ? 'إغلاق' : 'Close'} className="p-1.5 rounded-lg hover:bg-accent text-muted-foreground">
              <X size={18} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            <p className="text-xs text-muted-foreground">
              {isRTL
                ? `الإصدار النشط الحالي: v${activeDesign.version || 1}. هذا سجل رجوع لنفس قالب الشركة فقط؛ استعادة أي إصدار لا تغيّر أي فاتورة قديمة أو رصيد عميل.`
                : `Current active version: v${activeDesign.version || 1}. This is rollback history for this single company template; restoring never alters historical invoices or balances.`}
            </p>

            {revisions.length === 0 ? (
              <div className="rounded-xl border border-border bg-surface-container-low p-6 text-center text-xs text-muted-foreground">
                {isRTL
                  ? 'لا توجد إصدارات سابقة محفوظة بعد. سيُحفظ كل إصدار سابق تلقائيًا هنا عند كل عملية حفظ جديدة.'
                  : 'No previous saved revisions yet. Prior versions are archived automatically whenever you save changes.'}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-5 space-y-1.5">
                  {revisions.map(rev => (
                    <button
                      key={rev.version}
                      type="button"
                      data-testid={`revision-item-v${rev.version}`}
                      onClick={() => setSelectedVer(rev.version)}
                      className={`w-full text-start p-2.5 rounded-xl border transition-colors ${
                        selectedVer === rev.version
                          ? 'border-primary bg-primary/10'
                          : 'border-border bg-card hover:bg-surface-container-low'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-primary">v{rev.version}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-container text-muted-foreground">
                          {rev.renderer === 'spreadsheet'
                            ? (isRTL ? 'توافق جدولي' : 'Grid Compat')
                            : (isRTL ? 'موحد A4' : 'Universal A4')}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground mt-1">
                        {new Date(rev.savedAt).toLocaleString(displayLocale(isRTL))}
                      </p>
                      {rev.savedBy && (
                        <p className="text-[10.5px] text-foreground truncate mt-0.5">{rev.savedBy}</p>
                      )}
                    </button>
                  ))}
                </div>

                <div className="sm:col-span-7 rounded-xl border border-border bg-surface-container-low p-3 space-y-2">
                  {chosen ? (
                    <>
                      <p className="text-xs font-bold text-foreground">
                        {isRTL ? `الفروق عند استعادة الإصدار v${chosen.version}` : `Differences if restoring v${chosen.version}`}
                      </p>
                      {previewDiffs.length === 0 ? (
                        <p className="text-xs text-muted-foreground">
                          {isRTL ? 'يطابق المسودة الحالية تمامًا.' : 'Matches the current draft.'}
                        </p>
                      ) : (
                        <ul className="list-disc ps-4 text-xs text-foreground space-y-1">
                          {previewDiffs.map((d, i) => <li key={i}>{d}</li>)}
                        </ul>
                      )}
                    </>
                  ) : (
                    <p className="text-xs text-muted-foreground">{isRTL ? 'اختر إصدارًا للمعاينة.' : 'Select a revision to inspect.'}</p>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="px-5 py-3 border-t border-border bg-surface-container-low flex items-center justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {isRTL ? 'إغلاق' : 'Close'}
            </Button>
            {chosen && (
              <Button
                type="button"
                size="sm"
                data-testid="restore-revision-btn"
                onClick={() => onRestoreRevision(chosen)}
              >
                <RotateCcw size={14} />
                <span>{isRTL ? `استعادة v${chosen.version} للمسودة` : `Load v${chosen.version} to Draft`}</span>
              </Button>
            )}
          </div>
        </div>
      </div>
    </FocusTrap>
  );
}

// ------------------------------------------------------------
// 3. Safe Import & Legacy Compatibility Wizard Modal (T24 & P02)
// ------------------------------------------------------------
interface ImportCompatibilityModalProps {
  currentDraft: InvoiceDesign;
  company: CompanySettings;
  sampleInvoice: NormalizedInvoice;
  isRTL: boolean;
  initialLegacySheet?: InvoiceSpreadsheetLayout | null;
  onApplySpreadsheetDraft: (sheet: InvoiceSpreadsheetLayout, sourceLabel: string) => void;
  onApplyUniversalDraft: (convertedDraft: InvoiceDesign, report: LegacyCompatibilityReport) => void;
  onClose: () => void;
}

function colLetter(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function ImportCompatibilityModal({
  currentDraft,
  company,
  sampleInvoice,
  isRTL,
  initialLegacySheet = null,
  onApplySpreadsheetDraft,
  onApplyUniversalDraft,
  onClose,
}: ImportCompatibilityModalProps) {
  const [staged, setStaged] = useState<StagedImportDraft | null>(() => {
    if (!initialLegacySheet) return null;
    const report = analyzeLegacySpreadsheet(initialLegacySheet, isRTL);
    return {
      source: 'Excel',
      fileName: isRTL ? 'القالب الجدولي القديم المحفوظ' : 'Saved Legacy Spreadsheet Template',
      fileSizeBytes: JSON.stringify(initialLegacySheet).length,
      layout: structuredClone(initialLegacySheet),
      mergedCellsCount: report.mergedCellCount,
      extractedImagesCount: report.imageCellCount,
      warnings: report.warnings,
      report,
    };
  });
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [rangeStart, setRangeStart] = useState<string>('');
  const [rangeEnd, setRangeEnd] = useState<string>('');
  const [rangeStartCol, setRangeStartCol] = useState<number>(0);
  const [previewTab, setPreviewTab] = useState<'grid' | 'universal'>('grid');

  const convertedPreview = useMemo(() => {
    if (!staged) return null;
    return convertLegacySpreadsheetToUniversalDraft(currentDraft, staged.layout, isRTL);
  }, [currentDraft, staged, isRTL]);

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const result = await stageImportedTemplateFile(file, isRTL);
      setStaged(result);
      setRangeStart('');
      setRangeEnd('');
      setRangeStartCol(0);
      setPreviewTab('grid');
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : (isRTL ? 'تعذر قراءة الملف المختار. لم يتم تعديل القالب الحالي.' : 'Failed to parse selected file. Current template untouched.'),
      );
    } finally {
      setLoading(false);
    }
  };

  const handleMapItemRange = () => {
    if (!staged) return;
    const s = Number(rangeStart) - 1;
    const e = Number(rangeEnd) - 1;
    if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e < 0) {
      setErrorMsg(isRTL ? 'حدد رقم بداية ونهاية صفوف بيانات الأصناف صراحةً.' : 'Enter valid start and end row numbers for items.');
      return;
    }
    try {
      setErrorMsg(null);
      const endCol = Math.min(staged.layout.columnWidths.length - 1, rangeStartCol + 4);
      const nextLayout = mapInvoiceItemRange(staged.layout, {
        startRow: s,
        endRow: e,
        startColumn: rangeStartCol,
        endColumn: endCol,
      });
      const nextReport = analyzeLegacySpreadsheet(nextLayout, isRTL);
      setStaged({ ...staged, layout: nextLayout, report: nextReport });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : (isRTL ? 'تعذر ربط نطاق الأصناف.' : 'Could not map item range.'));
    }
  };

  const formatBytes = (bytes: number) =>
    bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(2)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

  return (
    <FocusTrap>
      <div
        role="dialog"
        aria-modal="true"
        data-testid="import-compatibility-modal"
        className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-6 pb-20 bg-black/55 backdrop-blur-[1px]"
      >
        <div className="bg-card border border-border rounded-2xl shadow-xl w-full max-w-5xl max-h-[78vh] flex flex-col overflow-hidden">
          <div className="px-5 py-3.5 border-b border-border bg-surface-container-low flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FileSpreadsheet size={18} className="text-primary" />
              <h3 className="font-headline text-base font-bold text-foreground">
                {isRTL ? 'استيراد قالب (Excel / PDF) ومساعد التوافق الآمن' : 'Safe Template Import (Excel / PDF) & Compatibility'}
              </h3>
            </div>
            <button type="button" onClick={onClose} aria-label={isRTL ? 'إغلاق' : 'Close'} className="p-1.5 rounded-lg hover:bg-accent text-muted-foreground">
              <X size={18} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {/* Upload Drop Bar (Click-based) */}
            <div className="rounded-xl border border-dashed border-primary/40 bg-primary/5 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1 max-w-2xl">
                <p className="text-xs font-bold text-foreground">
                  {isRTL
                    ? 'الاستيراد يتم على مسودة معاينة فقط — لا يُستبدل القالب النشط أبدًا بمجرد اختيار ملف'
                    : 'Imports stage into a preview draft only — your active template is never overwritten upon file selection'}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {isRTL
                    ? 'يدعم ملفات Excel (.xlsx / .xls) مع الخلايا المدمجة والصور المضمنة، وملفات PDF النصية محليًا بدون رفع للإنترنت.'
                    : 'Supports Excel (.xlsx / .xls) with merged cells & embedded images, plus local text PDF extraction without external uploads.'}
                </p>
              </div>
              <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold cursor-pointer hover:bg-primary/90">
                <Upload size={14} />
                <span>{loading ? (isRTL ? 'جارٍ القراءة…' : 'Reading…') : (isRTL ? 'اختيار ملف Excel أو PDF' : 'Choose Excel or PDF File')}</span>
                <input
                  type="file"
                  data-testid="import-template-file-input"
                  accept=".xlsx,.xls,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                  onChange={e => void handleFileChange(e)}
                  className="hidden"
                />
              </label>
            </div>

            {errorMsg && (
              <div
                role="alert"
                data-testid="import-template-error"
                className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive flex items-start gap-2"
              >
                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">{errorMsg}</p>
                  <p className="text-[11px] opacity-90 mt-0.5">
                    {isRTL ? 'القالب النشط ومسودة التحرير لم تتأثرا.' : 'Your active template and current draft remain untouched.'}
                  </p>
                </div>
              </div>
            )}

            {staged && convertedPreview && (
              <div className="space-y-4" data-testid="staged-import-preview">
                {/* File Info & Counts */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  <div className="rounded-lg border border-border bg-surface-container-low p-2.5 col-span-2">
                    <span className="block text-[10.5px] text-muted-foreground">{isRTL ? 'الملف' : 'File'}</span>
                    <span className="text-xs font-bold text-foreground truncate block" data-testid="staged-file-name">{staged.fileName}</span>
                    <span className="text-[10.5px] text-muted-foreground">{staged.source} · {formatBytes(staged.fileSizeBytes)}</span>
                  </div>
                  <div className="rounded-lg border border-border bg-surface-container-low p-2.5">
                    <span className="block text-[10.5px] text-muted-foreground">{isRTL ? 'الأبعاد' : 'Dimensions'}</span>
                    <span className="text-xs font-bold text-foreground tabular-nums">
                      {staged.layout.rowHeights.length} × {staged.layout.columnWidths.length}
                    </span>
                  </div>
                  <div className="rounded-lg border border-border bg-surface-container-low p-2.5">
                    <span className="block text-[10.5px] text-muted-foreground">{isRTL ? 'خلايا مدمجة' : 'Merged Cells'}</span>
                    <span className="text-xs font-bold text-foreground tabular-nums" data-testid="staged-merged-count">
                      {staged.mergedCellsCount}
                    </span>
                  </div>
                  <div className="rounded-lg border border-border bg-surface-container-low p-2.5">
                    <span className="block text-[10.5px] text-muted-foreground">{isRTL ? 'صور مضمنة' : 'Embedded Images'}</span>
                    <span className="text-xs font-bold text-foreground tabular-nums" data-testid="staged-images-count">
                      {staged.extractedImagesCount}
                    </span>
                  </div>
                </div>

                {/* Compatibility Report */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3" data-testid="compatibility-report">
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-1.5">
                    <p className="text-xs font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                      <CheckCircle2 size={14} />
                      {isRTL ? 'عناصر قابلة للنقل إلى القالب الموحد' : 'Elements Mapped to Universal A4'}
                    </p>
                    {staged.report.mappedItems.length === 0 ? (
                      <p className="text-[11px] text-muted-foreground">{isRTL ? 'لا توجد حقول قياسية مربوطة بعد.' : 'No standard fields detected yet.'}</p>
                    ) : (
                      <ul className="list-disc ps-4 text-[11px] text-foreground space-y-0.5">
                        {staged.report.mappedItems.map((m, i) => <li key={i}>{m}</li>)}
                      </ul>
                    )}
                  </div>

                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 space-y-1.5">
                    <p className="text-xs font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                      <AlertTriangle size={14} />
                      {isRTL ? 'ملاحظات وعناصر تحتاج وضع التوافق' : 'Warnings & Items Needing Compatibility Mode'}
                    </p>
                    {[...staged.report.unmappedItems, ...staged.warnings].length === 0 ? (
                      <p className="text-[11px] text-muted-foreground">{isRTL ? 'لا توجد تعارضات توافقية.' : 'No compatibility issues detected.'}</p>
                    ) : (
                      <ul className="list-disc ps-4 text-[11px] text-foreground space-y-0.5">
                        {[...staged.report.unmappedItems, ...staged.warnings].map((w, i) => <li key={i}>{w}</li>)}
                      </ul>
                    )}
                  </div>
                </div>

                {/* Explicit Item Range Mapping (Never Guessed Automatically) */}
                <div className="rounded-xl border border-border bg-surface-container-low p-3 space-y-2">
                  <p className="text-xs font-bold text-foreground">
                    {isRTL ? 'تعيين نطاق صفوف الأصناف صراحةً (اختياري لوضع التوافق)' : 'Assign Item Rows Explicitly (Optional for Compatibility Mode)'}
                  </p>
                  <div className="flex flex-wrap items-end gap-2 text-xs">
                    <label className="text-[11px] text-muted-foreground">
                      {isRTL ? 'من الصف' : 'Start Row'}
                      <input
                        type="number"
                        min={1}
                        max={staged.layout.rowHeights.length}
                        value={rangeStart}
                        onChange={e => setRangeStart(e.target.value)}
                        className="ms-1.5 w-16 h-8 px-2 rounded-lg border border-input bg-card text-foreground"
                      />
                    </label>
                    <label className="text-[11px] text-muted-foreground">
                      {isRTL ? 'إلى الصف' : 'End Row'}
                      <input
                        type="number"
                        min={1}
                        max={staged.layout.rowHeights.length}
                        value={rangeEnd}
                        onChange={e => setRangeEnd(e.target.value)}
                        className="ms-1.5 w-16 h-8 px-2 rounded-lg border border-input bg-card text-foreground"
                      />
                    </label>
                    <label className="text-[11px] text-muted-foreground">
                      {isRTL ? 'بدءًا من العمود' : 'Start Column'}
                      <select
                        value={rangeStartCol}
                        onChange={e => setRangeStartCol(Number(e.target.value))}
                        className="ms-1.5 h-8 px-2 rounded-lg border border-input bg-card text-foreground"
                      >
                        {staged.layout.columnWidths
                          .slice(0, Math.max(1, staged.layout.columnWidths.length - 4))
                          .map((_, idx) => (
                            <option key={idx} value={idx}>{colLetter(idx)}</option>
                          ))}
                      </select>
                    </label>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!rangeStart || !rangeEnd || staged.layout.columnWidths.length < 5}
                      onClick={handleMapItemRange}
                    >
                      {isRTL ? 'تجهيز جدول الأصناف' : 'Map Item Range'}
                    </Button>
                  </div>
                </div>

                {/* Live Staged Preview Switcher */}
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPreviewTab('grid')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                        previewTab === 'grid'
                          ? 'bg-primary text-primary-foreground border-primary'
                          : 'bg-card text-foreground border-border'
                      }`}
                    >
                      {isRTL ? 'معاينة وضع التوافق الجدولي (الأصل المستورد)' : 'Compatibility Grid Preview (Imported Original)'}
                    </button>
                    <button
                      type="button"
                      data-testid="preview-universal-conversion-tab"
                      onClick={() => setPreviewTab('universal')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                        previewTab === 'universal'
                          ? 'bg-primary text-primary-foreground border-primary'
                          : 'bg-card text-foreground border-border'
                      }`}
                    >
                      {isRTL ? 'معاينة التحويل إلى القالب الموحد A4' : 'Preview Universal A4 Conversion'}
                    </button>
                  </div>

                  <div className="rounded-xl border border-border bg-surface-container p-3 max-h-[38vh] overflow-auto">
                    {previewTab === 'grid' ? (
                      <div className="relative bg-white rounded-lg overflow-auto inline-block min-w-full">
                        <span className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center -rotate-12 text-3xl font-bold text-black/20">
                          {sampleInvoice.sampleWatermark}
                        </span>
                        <InvoiceSpreadsheetPreview
                          sheet={staged.layout}
                          invoice={sampleInvoice}
                          company={company}
                          design={currentDraft}
                          isRTL={isRTL}
                        />
                      </div>
                    ) : (
                      <div className="origin-top scale-[0.72] w-[138%]">
                        <InvoiceUniversalDocument
                          invoice={sampleInvoice}
                          company={company}
                          design={convertedPreview.draft}
                          type="sale"
                          isRTL={isRTL}
                        />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="px-5 py-3 border-t border-border bg-surface-container-low flex flex-wrap items-center justify-between gap-2">
            <Button type="button" variant="outline" size="sm" data-testid="cancel-import-btn" onClick={onClose}>
              {isRTL ? 'إلغاء وتجاهل الاستيراد' : 'Cancel & Discard'}
            </Button>
            {staged && convertedPreview && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="apply-compatibility-mode-btn"
                  onClick={() => onApplySpreadsheetDraft(staged.layout, staged.fileName)}
                >
                  <FileSpreadsheet size={14} />
                  <span>{isRTL ? 'تطبيق في وضع التوافق الجدولي' : 'Apply in Compatibility Mode'}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  data-testid="apply-universal-conversion-btn"
                  onClick={() => onApplyUniversalDraft(convertedPreview.draft, convertedPreview.report)}
                >
                  <Layers size={14} />
                  <span>{isRTL ? 'اعتماد التحويل للمسودة الموحدة (مع حفظ الأصل)' : 'Apply Universal Conversion (Keep Backup)'}</span>
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
    </FocusTrap>
  );
}
