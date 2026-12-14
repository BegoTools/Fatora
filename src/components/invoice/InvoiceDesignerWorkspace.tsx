// ============================================================
// Fatora ERP - مساحة عمل مصمم الفاتورة الشامل بالنقر (Phase 07.2)
// ------------------------------------------------------------
// تجربة تصميم مباشرة بدون سحب وإفلات:
//   - شريط أدوات علوي (اللغة، نوع المستند، البيانات التجريبية، التكبير،
//     التراجع/الإعادة، الاستعادة بعد معاينة، سجل الرجوع، الاستيراد/التوافق،
//     معاينة الطباعة وPDF التجريبي بعلامة مائية، الإلغاء، والحفظ المؤكد).
//   - فهرس عناصر قابل للطي في الشاشات الصغيرة + معاينة A4 حية بالنقر
//     + لوحة خصائص سياقية.
//   - نسخة تحرير معزولة + حفظ مؤكد بإصدار وسجل رجوع + تنبيه عند الفشل
//     أو تعارض المزامنة أو الخروج بتعديلات غير محفوظة (P02).
// ============================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  Download,
  FileSpreadsheet,
  History,
  Layers,
  Loader2,
  Maximize2,
  PanelLeft,
  Printer,
  Redo2,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Undo2,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { getDefaultInvoiceDesign } from '@/db';
import type {
  InvoiceDesign,
  InvoiceDesignRevision,
  InvoiceSectionId,
  InvoiceSpreadsheetLayout,
  InvoiceType,
  UniversalBlockKind,
  UniversalCustomBlock,
  UniversalFieldId,
  UniversalInvoiceTemplateConfig,
} from '@/types';
import {
  CRITICAL_FIELD_IDS,
  SAFE_TABLE_COLUMN_CATALOG,
  buildDesignDiffSummary,
  createDesignerSampleInvoice,
  resolveUniversalConfig,
  restoreRevisionIntoDraft,
  type DesignerSamplePreset,
} from './invoiceDesignSchema';
import { convertLegacySpreadsheetToUniversalDraft, type LegacyCompatibilityReport } from './invoiceDesignMigration';
import { createInvoiceQrImage } from './invoiceQr';
import { InvoiceUniversalDocument, type DesignerSelection } from './InvoiceUniversalDocument';
import { InvoiceSpreadsheetDesigner } from './InvoiceSpreadsheetDesigner';
import { isCustomizedInvoiceSpreadsheet, isUnconfirmedLegacyGrid, resolveInvoiceSpreadsheetTemplate } from './invoiceSpreadsheetTemplate';
import { buildInvoicePrintHtml, printInvoice } from './invoicePrint';
import { InvoiceDesignerOutline } from './InvoiceDesignerOutline';
import { InvoiceDesignerInspector } from './InvoiceDesignerInspector';
import {
  ImportCompatibilityModal,
  ResetDefaultPreviewModal,
  RevisionHistoryModal,
} from './InvoiceDesignerModals';
import { A4_WIDTH_PX } from './invoicePagination';

interface InvoiceDesignerWorkspaceProps {
  onDirtyChange?: (dirty: boolean) => void;
}

const MAX_UNDO_STACK = 40;

function canonicalDesign(d: InvoiceDesign): string {
  const { history: _h, updatedAt: _u, updatedBy: _b, version: _v, ...comparable } = d;
  void _h; void _u; void _b; void _v;
  return JSON.stringify(comparable);
}

function createEditingHistory(design: InvoiceDesign, isRTL: boolean, previewLegacy = true) {
  const sheet = design.spreadsheet;
  // Preview inherited custom grids on A4 without changing the active print
  // template. Pass the raw sheet so the backup includes every original cell.
  const preview = previewLegacy && isUnconfirmedLegacyGrid(design)
    && Array.isArray(sheet?.rowHeights) && Array.isArray(sheet.columnWidths)
    && Array.isArray(sheet.cells) && sheet.cells.every(c => typeof c?.value === 'string')
    ? convertLegacySpreadsheetToUniversalDraft(design, sheet, isRTL)
    : null;
  const present = preview?.draft ?? structuredClone(design);
  return {
    present,
    initial: present,
    report: preview?.report,
    past: [] as InvoiceDesign[],
    future: [] as InvoiceDesign[],
  };
}

export function InvoiceDesignerWorkspace({ onDirtyChange }: InvoiceDesignerWorkspaceProps) {
  const { state, saveInvoiceDesign, readOnly, mandatoryUpdateLock } = useApp();
  const { isOwner, can } = useAuth();
  const { company, invoiceDesign: activeDesign } = state.data;

  const canEditDesign = (isOwner || (can('settings', 'view') && can('settings', 'edit'))) && !readOnly && !mandatoryUpdateLock;
  const uiIsRTL = typeof document !== 'undefined' ? document.documentElement.dir === 'rtl' : true;

  // Isolated atomic editing draft + Undo/Redo stacks (pure single state -> React 19 StrictMode safe)
  const [historyState, setHistoryState] = useState(() => createEditingHistory(activeDesign, uiIsRTL));
  const draft = historyState.present;
  const undoStack = historyState.past;
  const redoStack = historyState.future;
  const resetHistory = useCallback((nextDesign: InvoiceDesign, previewLegacy = true) => {
    setHistoryState(createEditingHistory(nextDesign, uiIsRTL, previewLegacy));
  }, [uiIsRTL]);
  const [selected, setSelected] = useState<DesignerSelection>({ kind: 'page' });

  // Preview toolbar state
  const [previewLang, setPreviewLang] = useState<'ar' | 'en'>(uiIsRTL ? 'ar' : 'en');
  const [previewDocType, setPreviewDocType] = useState<InvoiceType>('sale');
  const [samplePreset, setSamplePreset] = useState<DesignerSamplePreset>('reference');
  const [zoomMode, setZoomMode] = useState<'fit' | 'manual'>('fit');
  const [manualZoom, setManualZoom] = useState<number>(85);
  const [fitScale, setFitScale] = useState<number>(0.78);
  const [outlineOpenCompact, setOutlineOpenCompact] = useState<boolean>(false);

  // Sample offline QR image for live preview
  const [sampleQrData, setSampleQrData] = useState<string | undefined>(undefined);

  // Save & sync status state (P02 confirmed save)
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState<string | null>(null);
  const [syncBadge, setSyncBadge] = useState<'idle' | 'saved_local' | 'pending_cloud' | 'synced' | 'conflict'>('idle');
  const [exportingSamplePdf, setExportingSamplePdf] = useState(false);

  // External multi-device update detection
  const lastLoadedVersionRef = useRef<number>(activeDesign.version || 1);
  const [incomingConflictDesign, setIncomingConflictDesign] = useState<InvoiceDesign | null>(null);

  // Modals
  const [showResetModal, setShowResetModal] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importLegacyInitial, setImportLegacyInitial] = useState<InvoiceSpreadsheetLayout | null>(null);

  const canvasViewportRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);

  const previewIsRTL = previewLang === 'ar';
  const universal = useMemo(() => resolveUniversalConfig(draft), [draft]);
  const isDirty = useMemo(() => canonicalDesign(draft) !== canonicalDesign(historyState.initial), [draft, historyState.initial]);
  const isCompatibilityMode = draft.renderer === 'spreadsheet';
  const isUpgradePreview = Boolean(historyState.report) && !isCompatibilityMode;
  const hasCustomizedLegacySheet = useMemo(
    () => isCustomizedInvoiceSpreadsheet(draft.spreadsheet) || Boolean(draft.legacyBackup),
    [draft.spreadsheet, draft.legacyBackup],
  );

  const hiddenCriticalFields = useMemo(
    () => CRITICAL_FIELD_IDS.filter(fid => universal.fields[fid]?.visible === false),
    [universal.fields],
  );

  // Notify parent (Settings) & guard browser unload when dirty
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  // Detect external updates to activeDesign (e.g. cloud sync / another device) without clobbering user's dirty draft!
  useEffect(() => {
    const incomingVer = activeDesign.version || 1;
    if (incomingVer === lastLoadedVersionRef.current) return;
    if (!isDirty) {
      lastLoadedVersionRef.current = incomingVer;
      resetHistory(activeDesign);
      setIncomingConflictDesign(null);
    } else {
      setIncomingConflictDesign(structuredClone(activeDesign));
    }
  }, [activeDesign, isDirty, resetHistory]);

  // Generate offline sample QR code image once per docType so preview & watermarked PDF show crisp real QR
  useEffect(() => {
    let active = true;
    if (previewDocType !== 'sale' || !draft.sharePostedSales) {
      setSampleQrData(undefined);
      return;
    }
    void createInvoiceQrImage('FATORA SAMPLE ONLY - QR PREVIEW - NO PUBLIC INVOICE', true)
      .then(img => { if (active) setSampleQrData(img); })
      .catch(() => { if (active) setSampleQrData(undefined); });
    return () => { active = false; };
  }, [previewDocType, draft.sharePostedSales]);

  // Observe canvas viewport width for accurate Fit-to-Width scaling
  useEffect(() => {
    const el = canvasViewportRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const updateFit = () => {
      const available = Math.max(320, el.clientWidth - 36);
      const ratio = Math.min(1, Math.max(0.45, available / A4_WIDTH_PX));
      setFitScale(Math.round(ratio * 100) / 100);
    };
    updateFit();
    const ro = new ResizeObserver(updateFit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [outlineOpenCompact, isCompatibilityMode]);

  const effectiveScale = zoomMode === 'fit' ? fitScale : manualZoom / 100;

  // Pure atomic draft mutation with Undo/Redo history
  const mutateDraft = useCallback((updater: (prev: InvoiceDesign) => InvoiceDesign) => {
    setSaveFailed(null);
    setHistoryState(prev => {
      const next = updater(prev.present);
      if (canonicalDesign(next) === canonicalDesign(prev.present)) return prev;
      return {
        ...prev,
        past: [...prev.past.slice(-(MAX_UNDO_STACK - 1)), structuredClone(prev.present)],
        present: next,
        future: [],
      };
    });
  }, []);

  const updateUniversal = useCallback((updater: (prev: UniversalInvoiceTemplateConfig) => UniversalInvoiceTemplateConfig) => {
    mutateDraft(prev => {
      const curUniv = resolveUniversalConfig(prev);
      const nextUniv = updater(curUniv);
      return {
        ...prev,
        accentColor: nextUniv.colors.accentColor,
        showLogo: nextUniv.fields.storeLogo?.visible !== false,
        showQr: nextUniv.fields.qrCode?.visible === true,
        showSalesPerson: nextUniv.fields.salesPerson?.visible !== false,
        showManagement: nextUniv.fields.management?.visible !== false,
        showPreviousBalance: nextUniv.fields.previousBalance?.visible !== false,
        universal: nextUniv,
      };
    });
  }, [mutateDraft]);

  const handleUndo = useCallback(() => {
    setHistoryState(prev => {
      if (prev.past.length === 0) return prev;
      const previous = prev.past[prev.past.length - 1];
      return {
        ...prev,
        past: prev.past.slice(0, -1),
        present: previous,
        future: [...prev.future.slice(-(MAX_UNDO_STACK - 1)), structuredClone(prev.present)],
      };
    });
  }, []);

  const handleRedo = useCallback(() => {
    setHistoryState(prev => {
      if (prev.future.length === 0) return prev;
      const next = prev.future[prev.future.length - 1];
      return {
        ...prev,
        past: [...prev.past.slice(-(MAX_UNDO_STACK - 1)), structuredClone(prev.present)],
        present: next,
        future: prev.future.slice(0, -1),
      };
    });
  }, []);

  const handleDiscard = () => {
    resetHistory(activeDesign, Boolean(historyState.report));
    setSaveFailed(null);
    setIncomingConflictDesign(null);
    setSelected({ kind: 'page' });
    toast.info(uiIsRTL ? 'تم إلغاء التعديلات غير المحفوظة.' : 'Unsaved draft edits discarded.');
  };

  // Confirmed durable save (P02 fix)
  const handleConfirmSave = useCallback(async () => {
    if (saving || (!isDirty && !isUpgradePreview)) return;
    if (!canEditDesign) {
      toast.error(uiIsRTL ? 'ليس لديك صلاحية تعديل تصميم الفاتورة حاليًا.' : 'You do not have permission to edit invoice design.');
      return;
    }
    setSaving(true);
    setSaveFailed(null);
    try {
      const res = await saveInvoiceDesign(draft);
      if (!res.ok) {
        if (res.errorCode === 'validation_failed' && res.errors?.length) {
          setSaveFailed(res.errors.join(' '));
          toast.error(res.errors[0]);
        } else if (res.errorCode === 'forbidden') {
          setSaveFailed(uiIsRTL ? 'تم رفض الحفظ بسبب الصلاحيات أو وضع القراءة فقط.' : 'Save declined by permissions or read-only mode.');
          toast.error(uiIsRTL ? 'ليس لديك صلاحية الحفظ.' : 'Save forbidden.');
        } else {
          setSaveFailed(
            uiIsRTL
              ? 'تعذّر تأكيد حفظ التصميم على هذا الجهاز. مسودتك ما زالت محفوظة بالذاكرة — أعد المحاولة من هنا.'
              : 'Could not verify local persistence of the template. Your draft is intact — retry saving.',
          );
          toast.error(uiIsRTL ? 'تعذّر حفظ التصميم محليًا. أعد المحاولة.' : 'Local template save failed. Retry.');
        }
        return;
      }

      if (res.design) {
        lastLoadedVersionRef.current = res.design.version || 1;
        resetHistory(res.design);
        setIncomingConflictDesign(null);
      }

      const ver = res.design?.version || (activeDesign.version || 1) + 1;
      if (res.pendingCloudSync) {
        setSyncBadge('pending_cloud');
        toast.success(
          uiIsRTL
            ? `تم حفظ وتأكيد القالب محليًا (الإصدار v${ver}) — بانتظار المزامنة.`
            : `Template saved locally (v${ver}) — pending cloud sync.`,
        );
        void res.cloud?.then(outcome => {
          if (outcome === 'synced') setSyncBadge('synced');
          else if (outcome === 'conflict') setSyncBadge('conflict');
        });
      } else {
        setSyncBadge('saved_local');
        toast.success(
          uiIsRTL
            ? `تم حفظ وتأكيد تصميم الفاتورة (الإصدار v${ver}).`
            : `Invoice template saved & confirmed (v${ver}).`,
        );
      }
    } finally {
      setSaving(false);
    }
  }, [activeDesign.version, canEditDesign, draft, isDirty, isUpgradePreview, resetHistory, saveInvoiceDesign, saving, uiIsRTL]);

  // Outline & Inspector click actions (ZERO drag-and-drop)
  const handleMoveSection = useCallback((sectionId: InvoiceSectionId, direction: -1 | 1) => {
    if (sectionId === 'footer') return;
    updateUniversal(u => {
      const body = u.sectionOrder.filter(s => s !== 'footer');
      const idx = body.indexOf(sectionId);
      const nextIdx = idx + direction;
      if (idx < 0 || nextIdx < 0 || nextIdx >= body.length) return u;
      const copy = [...body];
      [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
      return { ...u, sectionOrder: [...copy, 'footer'] };
    });
  }, [updateUniversal]);

  const handleToggleSection = useCallback((sectionId: InvoiceSectionId) => {
    updateUniversal(u => ({
      ...u,
      sections: {
        ...u.sections,
        [sectionId]: { ...u.sections[sectionId], visible: !u.sections[sectionId]?.visible },
      },
    }));
  }, [updateUniversal]);

  const handleToggleField = useCallback((fieldId: UniversalFieldId) => {
    if (fieldId === 'fatoraBrand') return;
    updateUniversal(u => {
      const current = u.fields[fieldId];
      const nextVis = current?.visible === false;
      return {
        ...u,
        fields: {
          ...u.fields,
          [fieldId]: { ...current, visible: nextVis },
        },
      };
    });
  }, [updateUniversal]);

  const handleToggleColumn = useCallback((columnId: string) => {
    updateUniversal(u => {
      const target = u.table.columns.find(c => c.id === columnId);
      if (!target) return u;
      const visibleCount = u.table.columns.filter(c => c.visible).length;
      if (target.visible && visibleCount <= 1) {
        toast.warning(uiIsRTL ? 'يجب بقاء عمود واحد ظاهرًا على الأقل.' : 'At least one table column must remain visible.');
        return u;
      }
      return {
        ...u,
        table: {
          ...u.table,
          columns: u.table.columns.map(c => (c.id === columnId ? { ...c, visible: !c.visible } : c)),
        },
      };
    });
  }, [updateUniversal, uiIsRTL]);

  const handleMoveColumn = useCallback((columnId: string, direction: -1 | 1) => {
    updateUniversal(u => {
      const idx = u.table.columns.findIndex(c => c.id === columnId);
      const nextIdx = idx + direction;
      if (idx < 0 || nextIdx < 0 || nextIdx >= u.table.columns.length) return u;
      const copy = [...u.table.columns];
      [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
      return { ...u, table: { ...u.table, columns: copy } };
    });
  }, [updateUniversal]);

  const handleAddColumn = useCallback((field: (typeof SAFE_TABLE_COLUMN_CATALOG)[number]['field']) => {
    const cat = SAFE_TABLE_COLUMN_CATALOG.find(c => c.field === field);
    if (!cat) return;
    const newId = `col-${field}`;
    updateUniversal(u => {
      if (u.table.columns.some(c => c.field === field)) return u;
      return {
        ...u,
        table: {
          ...u.table,
          columns: [
            ...u.table.columns,
            {
              id: newId,
              field: cat.field,
              visible: true,
              labelAr: cat.defaultLabelAr,
              labelEn: cat.defaultLabelEn,
              widthPct: cat.defaultWidthPct,
              align: cat.defaultAlign,
              bold: cat.defaultBold,
            },
          ],
        },
      };
    });
    setSelected({ kind: 'column', columnId: newId });
  }, [updateUniversal]);

  const handleDeleteColumn = useCallback((columnId: string) => {
    updateUniversal(u => {
      const remaining = u.table.columns.filter(c => c.id !== columnId);
      if (remaining.filter(c => c.visible).length === 0) return u;
      return { ...u, table: { ...u.table, columns: remaining } };
    });
    setSelected({ kind: 'section', sectionId: 'items' });
  }, [updateUniversal]);

  const handleBalanceColumns = useCallback(() => {
    updateUniversal(u => {
      const visible = u.table.columns.filter(c => c.visible);
      const sum = visible.reduce((s, c) => s + c.widthPct, 0);
      if (sum <= 0 || visible.length === 0) return u;
      let running = 0;
      const balanced = u.table.columns.map(c => {
        if (!c.visible) return c;
        const pct = Math.max(4, Math.round((c.widthPct / sum) * 100));
        running += pct;
        return { ...c, widthPct: pct };
      });
      const diff = 100 - running;
      const descIdx = balanced.findIndex(c => c.visible && c.field === 'description');
      const adjustIdx = descIdx >= 0 ? descIdx : balanced.findIndex(c => c.visible);
      if (adjustIdx >= 0) {
        balanced[adjustIdx] = { ...balanced[adjustIdx], widthPct: Math.max(5, balanced[adjustIdx].widthPct + diff) };
      }
      return { ...u, table: { ...u.table, columns: balanced } };
    });
  }, [updateUniversal]);

  const handleAddBlock = useCallback((kind: UniversalBlockKind) => {
    const id = `blk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const defaultsByKind: Record<UniversalBlockKind, Partial<UniversalCustomBlock>> = {
      text: { zone: 'after_summary', labelAr: 'نص ثابت جديد', labelEn: 'Custom Text', textAr: 'نص إضافي يظهر على الفاتورة', textEn: 'Additional text displayed on invoice', style: { fontSize: 12, align: 'start', paddingPx: 4 } },
      field: { zone: 'details', labelAr: 'حقل ديناميكي', labelEn: 'Dynamic Field', fieldKey: 'company.email', style: { fontSize: 12, paddingPx: 4 }, rules: { hideWhenEmpty: true } },
      image: { zone: 'after_summary', width: 'half', labelAr: 'ختم / توقيع المنشأة', labelEn: 'Company Stamp / Signature', imageWidthPx: 120, imageHeightPx: 72, style: { align: 'end', paddingPx: 4 }, rules: { pageVisibility: 'last' } },
      notice: { zone: 'after_summary', labelAr: 'شروط وأحكام', labelEn: 'Terms & Conditions', textAr: 'تسري شروط الاسترجاع والاستبدال وفق السياسة المعتمدة.', textEn: 'Return and exchange terms apply per store policy.', style: { fontSize: 11.5, backgroundColor: '#F3F3FB', borderColor: '#C3C6D4', borderWidth: 1, borderStyle: 'solid', paddingPx: 8 }, rules: { pageVisibility: 'last' } },
      divider: { zone: 'after_summary', labelAr: 'فاصل أفقي', labelEn: 'Horizontal Divider', style: { borderWidth: 1, borderStyle: 'solid', borderColor: '#C3C6D4' } },
      static_qr: { zone: 'side_column', labelAr: 'رمز QR ثابت (موقع/واتساب)', labelEn: 'Static QR (Website/WhatsApp)', qrValue: 'https://fatora.app', imageWidthPx: 84, imageHeightPx: 84, style: { align: 'center', paddingPx: 6 }, rules: { pageVisibility: 'last' } },
    };
    const preset = defaultsByKind[kind];
    const block: UniversalCustomBlock = {
      id,
      kind,
      zone: preset.zone || 'after_summary',
      visible: true,
      width: preset.width || 'full',
      labelAr: preset.labelAr || 'عنصر مخصّص',
      labelEn: preset.labelEn || 'Custom Element',
      textAr: preset.textAr,
      textEn: preset.textEn,
      fieldKey: preset.fieldKey,
      imageWidthPx: preset.imageWidthPx,
      imageHeightPx: preset.imageHeightPx,
      qrValue: preset.qrValue,
      style: preset.style,
      rules: preset.rules,
    };
    updateUniversal(u => ({ ...u, blocks: [...u.blocks, block] }));
    setSelected({ kind: 'block', blockId: id });
  }, [updateUniversal]);

  const handleDuplicateBlock = useCallback((blockId: string) => {
    const src = universal.blocks.find(b => b.id === blockId);
    if (!src) return;
    const copyId = `blk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const copy: UniversalCustomBlock = {
      ...structuredClone(src),
      id: copyId,
      labelAr: `${src.labelAr} (نسخة)`,
      labelEn: `${src.labelEn} (Copy)`,
    };
    updateUniversal(u => ({ ...u, blocks: [...u.blocks, copy] }));
    setSelected({ kind: 'block', blockId: copyId });
  }, [universal.blocks, updateUniversal]);

  const handleDeleteBlock = useCallback((blockId: string) => {
    updateUniversal(u => ({ ...u, blocks: u.blocks.filter(b => b.id !== blockId) }));
    setSelected(prev => (prev.kind === 'block' && prev.blockId === blockId ? { kind: 'page' } : prev));
  }, [updateUniversal]);

  const handleMoveBlock = useCallback((blockId: string, direction: -1 | 1) => {
    updateUniversal(u => {
      const idx = u.blocks.findIndex(b => b.id === blockId);
      const nextIdx = idx + direction;
      if (idx < 0 || nextIdx < 0 || nextIdx >= u.blocks.length) return u;
      const copy = [...u.blocks];
      [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
      return { ...u, blocks: copy };
    });
  }, [updateUniversal]);

  const handleToggleBlock = useCallback((blockId: string) => {
    updateUniversal(u => ({
      ...u,
      blocks: u.blocks.map(b => (b.id === blockId ? { ...b, visible: !b.visible } : b)),
    }));
  }, [updateUniversal]);

  const handleRestoreAllHidden = useCallback(() => {
    updateUniversal(u => {
      const nextSections = { ...u.sections };
      for (const s of u.sectionOrder) nextSections[s] = { ...nextSections[s], visible: true };
      const nextFields = { ...u.fields };
      for (const k of Object.keys(nextFields) as UniversalFieldId[]) {
        nextFields[k] = { ...nextFields[k], visible: true };
      }
      return {
        ...u,
        sections: nextSections,
        fields: nextFields,
        table: { ...u.table, columns: u.table.columns.map(c => ({ ...c, visible: true })) },
        blocks: u.blocks.map(b => ({ ...b, visible: true })),
      };
    });
    toast.success(uiIsRTL ? 'تم إظهار جميع العناصر المخفية في المسودة.' : 'All hidden elements restored in draft.');
  }, [updateUniversal, uiIsRTL]);

  const handleRestoreCriticalFields = () => {
    updateUniversal(u => {
      const nextFields = { ...u.fields };
      for (const fid of CRITICAL_FIELD_IDS) {
        nextFields[fid] = { ...nextFields[fid], visible: true };
      }
      return { ...u, fields: nextFields };
    });
  };

  // Sample invoice for live preview, print preview, and watermarked PDF export
  const sampleInvoice = useMemo(
    () => createDesignerSampleInvoice(company, previewDocType, samplePreset, previewIsRTL, sampleQrData),
    [company, previewDocType, samplePreset, previewIsRTL, sampleQrData],
  );

  const sampleWatermark = previewIsRTL ? 'نموذج معاينة تجريبي • SAMPLE' : 'SAMPLE PREVIEW • NOT OFFICIAL';

  const handleSamplePdfExport = async () => {
    if (exportingSamplePdf) return;
    setExportingSamplePdf(true);
    try {
      const { downloadInvoicePdf } = await import('./invoicePdf');
      const res = await downloadInvoicePdf(sampleInvoice, company, draft, previewDocType, previewIsRTL, {
        watermarkText: sampleWatermark,
        fileNameSuffix: '_sample_preview',
      });
      if (res.saved) {
        toast.success(
          uiIsRTL
            ? `تم تنزيل ملف PDF التجريبي بعلامة معاينة (${res.pdf?.fileName || ''}).`
            : `Sample watermarked PDF exported (${res.pdf?.fileName || ''}).`,
        );
      }
    } catch {
      toast.error(uiIsRTL ? 'تعذر إنشاء ملف PDF التجريبي.' : 'Failed to generate sample PDF.');
    } finally {
      setExportingSamplePdf(false);
    }
  };

  const handleSamplePrintPreview = () => {
    const html = buildInvoicePrintHtml(sampleInvoice, company, draft, previewDocType, previewIsRTL, {
      watermarkText: sampleWatermark,
    });
    printInvoice(html, { onSavePdf: handleSamplePdfExport });
  };

  // Scoped keyboard shortcuts inside the designer only (never hijack global or input typing)
  useEffect(() => {
    const root = workspaceRef.current;
    if (!root) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target || !root.contains(target)) return;
      if (isCompatibilityMode) return;
      const isEditingInput = Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && key === 's') {
        event.preventDefault();
        void handleConfirmSave();
        return;
      }
      if (isEditingInput) return;
      if ((event.ctrlKey || event.metaKey) && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) handleRedo(); else handleUndo();
      } else if ((event.ctrlKey || event.metaKey) && key === 'y') {
        event.preventDefault();
        handleRedo();
      } else if (event.key === 'Delete' && selected.kind === 'block') {
        event.preventDefault();
        handleDeleteBlock(selected.blockId);
      } else if (event.key === 'Escape') {
        if (showResetModal) setShowResetModal(false);
        else if (showHistoryModal) setShowHistoryModal(false);
        else if (showImportModal) setShowImportModal(false);
        else setSelected({ kind: 'page' });
      }
    };
    root.addEventListener('keydown', onKeyDown);
    return () => root.removeEventListener('keydown', onKeyDown);
  }, [
    handleConfirmSave,
    handleDeleteBlock,
    handleRedo,
    handleUndo,
    isCompatibilityMode,
    selected,
    showHistoryModal,
    showImportModal,
    showResetModal,
  ]);

  const incomingDiffs = useMemo(
    () => (incomingConflictDesign ? buildDesignDiffSummary(draft, incomingConflictDesign, uiIsRTL) : []),
    [draft, incomingConflictDesign, uiIsRTL],
  );

  const defaultDesignPreview = useMemo(() => {
    const def = getDefaultInvoiceDesign();
    return { ...def, logo: draft.logo };
  }, [draft.logo]);

  return (
    <div
      ref={workspaceRef}
      tabIndex={-1}
      data-testid="invoice-designer-workspace"
      className="flex flex-col gap-3 outline-none"
    >
      {/* Top Toolbar */}
      <div className="bg-card border border-border rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2">
        {/* Left group: Preview Language, Doc Type, Sample Data, Zoom */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="designer-toggle-outline-btn"
            onClick={() => setOutlineOpenCompact(v => !v)}
            className="xl:hidden inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-border bg-surface-container-low text-xs font-medium text-foreground hover:bg-accent"
          >
            <PanelLeft size={14} />
            <span>{uiIsRTL ? 'الفهرس' : 'Outline'}</span>
          </button>

          {/* Preview language toggle */}
          <div className="inline-flex items-center rounded-lg border border-border bg-surface-container-low p-0.5" role="group" aria-label={uiIsRTL ? 'لغة المعاينة' : 'Preview Language'}>
            <button
              type="button"
              data-testid="designer-lang-ar"
              onClick={() => setPreviewLang('ar')}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                previewLang === 'ar' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              عربي
            </button>
            <button
              type="button"
              data-testid="designer-lang-en"
              onClick={() => setPreviewLang('en')}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                previewLang === 'en' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              EN
            </button>
          </div>

          {/* Document type switcher */}
          <select
            aria-label={uiIsRTL ? 'نوع المستند للمعاينة' : 'Preview Document Type'}
            data-testid="designer-doc-type"
            value={previewDocType}
            onChange={e => setPreviewDocType(e.target.value as InvoiceType)}
            className="h-8 px-2 rounded-lg border border-input bg-surface-container-low text-xs font-medium text-foreground"
          >
            <option value="sale">{uiIsRTL ? 'فاتورة بيع' : 'Sale Invoice'}</option>
            <option value="purchase">{uiIsRTL ? 'فاتورة شراء' : 'Purchase Invoice'}</option>
            <option value="return">{uiIsRTL ? 'فاتورة مرتجع' : 'Return Invoice'}</option>
            <option value="exchange">{uiIsRTL ? 'فاتورة استبدال' : 'Exchange Invoice'}</option>
          </select>

          {/* Sample dataset preset */}
          <select
            aria-label={uiIsRTL ? 'بيانات تجريبية للمعاينة' : 'Sample Dataset'}
            data-testid="designer-sample-preset"
            value={samplePreset}
            onChange={e => setSamplePreset(e.target.value as DesignerSamplePreset)}
            className="h-8 px-2 rounded-lg border border-input bg-surface-container-low text-xs text-foreground"
          >
            <option value="reference">{uiIsRTL ? 'عينة قياسية (عميل آجل)' : 'Reference (Credit Party)'}</option>
            <option value="walkin">{uiIsRTL ? 'عميل نقدي (فكّة)' : 'Walk-in Cash Customer'}</option>
            <option value="credit_favor">{uiIsRTL ? 'رصيد دائن لصالح العميل' : 'Credit in Customer Favor'}</option>
            <option value="long">{uiIsRTL ? 'فاتورة طويلة (18 بندًا)' : 'Long Multi-Page (18 Items)'}</option>
          </select>

          {/* Zoom & Fit */}
          {!isCompatibilityMode && (
            <div className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-surface-container-low px-1 h-8">
              <button
                type="button"
                aria-label={uiIsRTL ? 'تصغير' : 'Zoom out'}
                onClick={() => { setZoomMode('manual'); setManualZoom(z => Math.max(50, z - 10)); }}
                className="p-1 rounded hover:bg-accent text-muted-foreground"
              >
                <ZoomOut size={13} />
              </button>
              <span className="text-[11px] font-mono tabular-nums px-1 text-foreground">
                {Math.round(effectiveScale * 100)}%
              </span>
              <button
                type="button"
                aria-label={uiIsRTL ? 'تكبير' : 'Zoom in'}
                onClick={() => { setZoomMode('manual'); setManualZoom(z => Math.min(140, z + 10)); }}
                className="p-1 rounded hover:bg-accent text-muted-foreground"
              >
                <ZoomIn size={13} />
              </button>
              <button
                type="button"
                title={uiIsRTL ? 'ملاءمة العرض' : 'Fit to width'}
                onClick={() => setZoomMode('fit')}
                className={`p-1 rounded text-[10px] font-semibold ${
                  zoomMode === 'fit' ? 'text-primary bg-primary/10' : 'text-muted-foreground hover:bg-accent'
                }`}
              >
                <Maximize2 size={12} />
              </button>
            </div>
          )}
        </div>

        {/* Right group: Undo/Redo, Tools, Print/PDF, Cancel, Confirmed Save */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="designer-undo-btn"
            title={uiIsRTL ? 'تراجع (Ctrl+Z)' : 'Undo (Ctrl+Z)'}
            aria-label={uiIsRTL ? 'تراجع' : 'Undo'}
            disabled={undoStack.length === 0}
            onClick={handleUndo}
            className="h-8 px-2 rounded-lg border border-border bg-card text-foreground hover:bg-accent disabled:opacity-40 inline-flex items-center gap-1 text-xs"
          >
            <Undo2 size={14} />
            {undoStack.length > 0 && <span className="font-mono text-[10px]">{undoStack.length}</span>}
          </button>
          <button
            type="button"
            data-testid="designer-redo-btn"
            title={uiIsRTL ? 'إعادة (Ctrl+Y)' : 'Redo (Ctrl+Y)'}
            aria-label={uiIsRTL ? 'إعادة' : 'Redo'}
            disabled={redoStack.length === 0}
            onClick={handleRedo}
            className="h-8 px-2 rounded-lg border border-border bg-card text-foreground hover:bg-accent disabled:opacity-40 inline-flex items-center gap-1 text-xs"
          >
            <Redo2 size={14} />
            {redoStack.length > 0 && <span className="font-mono text-[10px]">{redoStack.length}</span>}
          </button>

          <button
            type="button"
            data-testid="designer-import-btn"
            onClick={() => { setImportLegacyInitial(null); setShowImportModal(true); }}
            className="h-8 px-2.5 rounded-lg border border-border bg-card text-foreground hover:bg-accent inline-flex items-center gap-1.5 text-xs font-medium"
          >
            <Upload size={13} className="text-primary" />
            <span>{uiIsRTL ? 'استيراد Excel / PDF' : 'Import Excel / PDF'}</span>
          </button>

          <button
            type="button"
            data-testid="designer-history-btn"
            onClick={() => setShowHistoryModal(true)}
            className="h-8 px-2.5 rounded-lg border border-border bg-card text-foreground hover:bg-accent inline-flex items-center gap-1.5 text-xs font-medium"
          >
            <History size={13} />
            <span>{uiIsRTL ? `السجل (v${activeDesign.version || 1})` : `History (v${activeDesign.version || 1})`}</span>
          </button>

          <button
            type="button"
            data-testid="designer-reset-btn"
            onClick={() => setShowResetModal(true)}
            className="h-8 px-2.5 rounded-lg border border-border bg-card text-foreground hover:bg-accent inline-flex items-center gap-1.5 text-xs font-medium"
          >
            <RotateCcw size={13} />
            <span>{uiIsRTL ? 'الافتراضي' : 'Default'}</span>
          </button>

          <button
            type="button"
            data-testid="designer-sample-print-btn"
            onClick={handleSamplePrintPreview}
            className="h-8 px-2.5 rounded-lg border border-border bg-card text-foreground hover:bg-accent inline-flex items-center gap-1.5 text-xs font-medium"
          >
            <Printer size={13} />
            <span>{uiIsRTL ? 'معاينة طباعة' : 'Print Preview'}</span>
          </button>

          <button
            type="button"
            data-testid="designer-sample-pdf-btn"
            disabled={exportingSamplePdf}
            onClick={() => void handleSamplePdfExport()}
            className="h-8 px-2.5 rounded-lg border border-border bg-card text-foreground hover:bg-accent inline-flex items-center gap-1.5 text-xs font-medium disabled:opacity-50"
          >
            {exportingSamplePdf ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
            <span>{uiIsRTL ? 'PDF تجريبي' : 'Sample PDF'}</span>
          </button>

          <button
            type="button"
            data-testid="designer-cancel-btn"
            disabled={!isDirty}
            onClick={handleDiscard}
            className="h-8 px-2.5 rounded-lg border border-border bg-card text-muted-foreground hover:text-foreground hover:bg-accent text-xs font-medium disabled:opacity-40"
          >
            {uiIsRTL ? 'إلغاء' : 'Cancel'}
          </button>

          <Button
            type="button"
            size="sm"
            data-testid="designer-save-btn"
            disabled={!canEditDesign || saving || (!isDirty && !isUpgradePreview)}
            onClick={() => void handleConfirmSave()}
            className="h-8 px-3.5 text-xs font-semibold"
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            <span>{saving ? (uiIsRTL ? 'جارٍ التأكيد…' : 'Saving…')
              : isUpgradePreview ? (uiIsRTL ? 'اعتماد قالب A4' : 'Use A4 Template')
              : (uiIsRTL ? 'حفظ القالب' : 'Save Template')}</span>
          </Button>
        </div>
      </div>

      {/* Status & Safety Banners */}
      <div className="space-y-2">
        {/* Status strip: dirty / confirmed / pending sync / compatibility mode */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl border border-border bg-surface-container-low text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono font-semibold text-primary">v{activeDesign.version || 1}</span>
            <span className="text-muted-foreground">·</span>
            {isUpgradePreview && !isDirty ? (
              <span data-testid="designer-upgrade-preview" className="font-semibold text-primary">
                {uiIsRTL ? 'معاينة A4' : 'A4 preview'}
              </span>
            ) : isDirty ? (
              <span data-testid="designer-dirty-indicator" className="inline-flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-300">
                <span className="w-2 h-2 rounded-full bg-amber-500" />
                {uiIsRTL ? 'مسودة غير محفوظة (القالب النشط لم يتغير بعد)' : 'Unsaved draft (active template unchanged)'}
              </span>
            ) : syncBadge === 'pending_cloud' ? (
              <span data-testid="designer-sync-status" className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300 font-medium">
                <CloudOff size={13} />
                {uiIsRTL ? 'محفوظ ومؤكد محليًا — بانتظار المزامنة السحابية' : 'Saved & verified locally — pending cloud sync'}
              </span>
            ) : syncBadge === 'conflict' ? (
              <span data-testid="designer-sync-status" className="inline-flex items-center gap-1 text-destructive font-semibold">
                <AlertTriangle size={13} />
                {uiIsRTL ? 'تعارض مزامنة على القالب — راجع شاشة المزامنة للاختيار بين المسودتين' : 'Template sync conflict — review sync modal to choose'}
              </span>
            ) : (
              <span data-testid="designer-sync-status" className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300 font-medium">
                <CheckCircle2 size={13} />
                {uiIsRTL ? 'القالب النشط محفوظ ومؤكد' : 'Active template saved & verified'}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isCompatibilityMode ? (
              <>
                <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-800 dark:text-amber-200 font-semibold text-[11px]">
                  {uiIsRTL ? 'وضع التوافق الجدولي (Legacy Grid)' : 'Compatibility Grid Mode'}
                </span>
                <button
                  type="button"
                  data-testid="designer-convert-legacy-btn"
                  onClick={() => {
                    setImportLegacyInitial(resolveInvoiceSpreadsheetTemplate(draft.spreadsheet));
                    setShowImportModal(true);
                  }}
                  className="text-primary font-semibold hover:underline inline-flex items-center gap-1"
                >
                  <Layers size={12} />
                  <span>{uiIsRTL ? 'معاينة الترقية للقالب الموحد A4' : 'Preview Upgrade to Universal A4'}</span>
                </button>
              </>
            ) : hasCustomizedLegacySheet ? (
              <button
                type="button"
                data-testid="designer-open-compat-mode-btn"
                onClick={() => {
                  if (isUpgradePreview && !isDirty) {
                    resetHistory(activeDesign, false);
                  } else {
                    mutateDraft(prev => ({ ...prev, renderer: 'spreadsheet' }));
                  }
                }}
                className="text-muted-foreground hover:text-foreground font-medium inline-flex items-center gap-1"
              >
                <FileSpreadsheet size={12} />
                <span>{uiIsRTL ? 'العودة لوضع التوافق الجدولي المحفوظ' : 'Switch to Saved Compatibility Grid'}</span>
              </button>
            ) : null}
          </div>
        </div>

        {isUpgradePreview && historyState.report && (
          <div className="rounded-lg border border-border bg-card px-3 py-2 text-xs flex flex-wrap items-center gap-2">
            <span>{uiIsRTL
              ? 'الطباعة مستمرة بالقالب الجدولي حتى تعتمد A4. قد يختلف تنسيق الخلايا وبعض النصوص، وسنحتفظ بالأصل للرجوع إليه.'
              : 'Printing keeps your saved grid until you apply A4. Cell layout and some text may differ. The original will be kept.'}</span>
            <details>
              <summary className="cursor-pointer font-semibold text-primary">{uiIsRTL ? 'تفاصيل التحويل' : 'Conversion details'}</summary>
              <ul className="list-disc ps-4 mt-2 space-y-1">
                {[...historyState.report.mappedItems, ...historyState.report.unmappedItems, ...historyState.report.warnings]
                  .map(item => <li key={item}>{item}</li>)}
              </ul>
            </details>
          </div>
        )}

        {/* Durable local save failure retry bar (P02) */}
        {saveFailed && (
          <div
            role="alert"
            data-testid="designer-save-failed-banner"
            className="rounded-xl border border-destructive/50 bg-destructive/10 p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-destructive"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle size={16} className="shrink-0 mt-0.5" />
              <p className="font-semibold">{saveFailed}</p>
            </div>
            <Button type="button" size="sm" variant="destructive" onClick={() => void handleConfirmSave()}>
              <RefreshCw size={13} />
              <span>{uiIsRTL ? 'إعادة محاولة الحفظ' : 'Retry Save'}</span>
            </Button>
          </div>
        )}

        {/* Critical hidden fields warning with 1-click restore */}
        {!isCompatibilityMode && hiddenCriticalFields.length > 0 && (
          <div
            role="status"
            data-testid="designer-critical-hidden-warning"
            className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200"
          >
            <div className="flex items-center gap-2">
              <ShieldAlert size={15} className="shrink-0" />
              <span>
                {uiIsRTL
                  ? `تنبيه: قمت بإخفاء ${hiddenCriticalFields.length} من بيانات التمييز الأساسية للفاتورة (مثل الاسم/الرقم/الإجمالي).`
                  : `Warning: ${hiddenCriticalFields.length} key invoice identification field(s) are currently hidden.`}
              </span>
            </div>
            <button
              type="button"
              data-testid="restore-critical-fields-btn"
              onClick={handleRestoreCriticalFields}
              className="font-bold underline"
            >
              {uiIsRTL ? 'استعادة البيانات الأساسية' : 'Restore Key Fields'}
            </button>
          </div>
        )}

        {/* External concurrent update conflict notice (never silently overwrites local draft) */}
        {incomingConflictDesign && (
          <div
            role="alert"
            data-testid="designer-external-conflict-banner"
            className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-3 space-y-2 text-xs text-amber-950 dark:text-amber-100"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-bold">
                {uiIsRTL
                  ? `تم تعديل القالب من جهاز آخر (الإصدار v${incomingConflictDesign.version || 1}). احتفظنا بمسودتك الحالية دون استبدال.`
                  : `Template was updated on another device (v${incomingConflictDesign.version || 1}). Your local draft was preserved.`}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    lastLoadedVersionRef.current = incomingConflictDesign.version || 1;
                    setIncomingConflictDesign(null);
                  }}
                >
                  {uiIsRTL ? 'الاحتفاظ بمسودتي الحالية' : 'Keep My Draft'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    lastLoadedVersionRef.current = incomingConflictDesign.version || 1;
                    resetHistory(incomingConflictDesign);
                    setIncomingConflictDesign(null);
                  }}
                >
                  {uiIsRTL ? 'تحميل النسخة الواردة' : 'Load Incoming Copy'}
                </Button>
              </div>
            </div>
            {incomingDiffs.length > 0 && (
              <ul className="list-disc ps-4 text-[11px] space-y-0.5 opacity-90">
                {incomingDiffs.map((d, i) => <li key={i}>{d}</li>)}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Main Workspace Body */}
      {isCompatibilityMode ? (
        <div className="space-y-3" data-testid="designer-compatibility-pane">
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-foreground flex flex-wrap items-center justify-between gap-2">
            <p>
              {uiIsRTL
                ? 'أنت تعمل داخل وضع التوافق الجدولي (لحفظ القوالب المخصّصة القديمة أو ملفات Excel/PDF المستوردة بدقة خلاياها المدمجة وصورها).'
                : 'You are editing in Compatibility Grid Mode (preserving legacy templates or imported Excel/PDF merged cells & images).'}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setImportLegacyInitial(resolveInvoiceSpreadsheetTemplate(draft.spreadsheet));
                setShowImportModal(true);
              }}
            >
              <Layers size={14} />
              <span>{uiIsRTL ? 'معاينة الترقية للقالب الموحد A4' : 'Preview Universal A4 Upgrade'}</span>
            </Button>
          </div>
          <InvoiceSpreadsheetDesigner
            value={resolveInvoiceSpreadsheetTemplate(draft.spreadsheet)}
            onChange={spreadsheet => mutateDraft(prev => ({ ...prev, renderer: 'spreadsheet', spreadsheet }))}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
          <label className="lg:col-span-12 flex items-start gap-3 rounded-lg border bg-card p-3 text-sm">
            <input type="checkbox" className="mt-1" checked={draft.sharePostedSales === true}
              onChange={event => {
                const checked = event.target.checked;
                mutateDraft(prev => ({ ...prev, sharePostedSales: checked }));
              }} />
            <span>{uiIsRTL
              ? 'مشاركة PDF فواتير البيع الجديدة عند ظهور QR. يمكن لأي شخص معه الرمز أو الرابط قراءة نسخة العميل وإعادة مشاركتها، بما فيها الأرصدة الظاهرة. راجع معاينة البيع قبل الحفظ.'
              : 'Share new posted sales as PDF when QR is visible. Anyone with the code or link can view and forward the customer copy, including visible balances. Review the sales preview before saving.'}</span>
          </label>
          {/* 1. Collapsible Outline Pane */}
          <div className={`${outlineOpenCompact ? 'block' : 'hidden'} xl:block xl:col-span-3 lg:sticky lg:top-3 h-[72vh] min-h-[520px]`}>
            <InvoiceDesignerOutline
              design={draft}
              universal={universal}
              isRTL={uiIsRTL}
              selected={selected}
              onSelect={setSelected}
              onMoveSection={handleMoveSection}
              onToggleSection={handleToggleSection}
              onToggleField={handleToggleField}
              onToggleColumn={handleToggleColumn}
              onMoveColumn={handleMoveColumn}
              onAddColumn={handleAddColumn}
              onAddBlock={handleAddBlock}
              onDuplicateBlock={handleDuplicateBlock}
              onDeleteBlock={handleDeleteBlock}
              onMoveBlock={handleMoveBlock}
              onToggleBlock={handleToggleBlock}
              onRestoreAllHidden={handleRestoreAllHidden}
            />
          </div>

          {/* 2. Center Live Interactive White A4 Paper Canvas */}
          <div
            ref={canvasViewportRef}
            data-testid="designer-canvas-viewport"
            className="lg:col-span-7 xl:col-span-6 rounded-xl border border-border bg-surface-container p-4 min-h-[520px] max-h-[78vh] overflow-auto flex flex-col items-center"
          >
            <div className="w-full mb-2 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <span>
                {uiIsRTL
                  ? 'انقر على أي عنصر أو عمود داخل الورقة لتحديده وتعديله فورًا (بدون سحب وإفلات).'
                  : 'Click any element or table column on the paper to select & edit it live (click-only, no drag-and-drop).'}
              </span>
              <span className="font-mono shrink-0">A4 · 794px</span>
            </div>

            <div
              className="w-full flex justify-center"
              style={{
                minHeight: `${Math.round(1080 * effectiveScale)}px`,
              }}
            >
              <div
                style={{
                  width: `${A4_WIDTH_PX}px`,
                  transform: `scale(${effectiveScale})`,
                  transformOrigin: 'top center',
                  flexShrink: 0,
                }}
              >
                <InvoiceUniversalDocument
                  invoice={sampleInvoice}
                  company={company}
                  design={draft}
                  type={previewDocType}
                  isRTL={previewIsRTL}
                  interactive
                  selectedTarget={selected}
                  onSelectTarget={setSelected}
                />
              </div>
            </div>
          </div>

          {/* 3. Right Properties Inspector Pane */}
          <div className="lg:col-span-5 xl:col-span-3 lg:sticky lg:top-3 h-[72vh] min-h-[520px]">
            <InvoiceDesignerInspector
              design={draft}
              universal={universal}
              company={company}
              sampleInvoice={sampleInvoice}
              previewIsRTL={previewIsRTL}
              uiIsRTL={uiIsRTL}
              selected={selected}
              onUpdateDesign={mutateDraft}
              onUpdateUniversal={updateUniversal}
              onMoveSection={handleMoveSection}
              onMoveColumn={handleMoveColumn}
              onDeleteColumn={handleDeleteColumn}
              onBalanceColumns={handleBalanceColumns}
              onMoveBlock={handleMoveBlock}
              onDuplicateBlock={handleDuplicateBlock}
              onDeleteBlock={handleDeleteBlock}
            />
          </div>
        </div>
      )}

      {/* Modals */}
      {showResetModal && (
        <ResetDefaultPreviewModal
          currentDraft={draft}
          defaultDesign={defaultDesignPreview}
          company={company}
          sampleInvoice={sampleInvoice}
          isRTL={uiIsRTL}
          onConfirm={() => {
            mutateDraft(prev => ({
              ...defaultDesignPreview,
              version: prev.version,
              history: prev.history,
              logoAssets: prev.logoAssets,
              spreadsheet: prev.spreadsheet,
              legacyBackup: prev.legacyBackup,
            }));
            setSelected({ kind: 'page' });
            setShowResetModal(false);
            toast.success(uiIsRTL ? 'تم تحميل القالب الافتراضي في المسودة. اضغط «حفظ القالب» للاعتماد.' : 'Default template loaded in draft. Click Save to apply.');
          }}
          onClose={() => setShowResetModal(false)}
        />
      )}

      {showHistoryModal && (
        <RevisionHistoryModal
          currentDraft={draft}
          activeDesign={activeDesign}
          isRTL={uiIsRTL}
          onRestoreRevision={(rev: InvoiceDesignRevision) => {
            mutateDraft(prev => restoreRevisionIntoDraft(prev, rev));
            setSelected({ kind: 'page' });
            setShowHistoryModal(false);
            toast.success(
              uiIsRTL
                ? `تمت استعادة الإصدار v${rev.version} إلى المسودة. اضغط «حفظ القالب» للاعتماد.`
                : `Revision v${rev.version} loaded to draft. Click Save to apply.`,
            );
          }}
          onClose={() => setShowHistoryModal(false)}
        />
      )}

      {showImportModal && (
        <ImportCompatibilityModal
          currentDraft={draft}
          company={company}
          sampleInvoice={sampleInvoice}
          isRTL={uiIsRTL}
          initialLegacySheet={importLegacyInitial}
          onApplySpreadsheetDraft={(sheet, sourceLabel) => {
            mutateDraft(prev => ({
              ...prev,
              renderer: 'spreadsheet',
              spreadsheet: structuredClone(sheet),
              legacyBackup: prev.legacyBackup ?? {
                capturedAt: new Date().toISOString(),
                reason: `imported:${sourceLabel}`,
                renderer: 'spreadsheet',
                spreadsheet: structuredClone(sheet),
              },
            }));
            setShowImportModal(false);
            toast.success(
              uiIsRTL
                ? `تم تطبيق «${sourceLabel}» في مسودة وضع التوافق. اضغط «حفظ القالب» للاعتماد.`
                : `Applied "${sourceLabel}" to Compatibility Mode draft. Click Save to persist.`,
            );
          }}
          onApplyUniversalDraft={(convertedDraft: InvoiceDesign, _report: LegacyCompatibilityReport) => {
            void _report;
            mutateDraft(() => convertedDraft);
            setSelected({ kind: 'page' });
            setShowImportModal(false);
            toast.success(
              uiIsRTL
                ? 'تم تحويل القالب إلى المسودة الموحدة A4 مع حفظ نسخة الأصل القديم. اضغط «حفظ القالب» للاعتماد.'
                : 'Converted template applied to Universal A4 draft with legacy backup preserved. Click Save to persist.',
            );
          }}
          onClose={() => setShowImportModal(false)}
        />
      )}
    </div>
  );
}
