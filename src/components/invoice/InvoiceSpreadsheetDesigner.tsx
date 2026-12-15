import { displayLocale } from '@/lib/displayLocale';
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type PointerEvent } from 'react';
import { AlignCenter, AlignLeft, AlignRight, Bold, ClipboardPaste, Copy, Italic, Merge, Minus, Plus, QrCode, Redo2, RotateCcw, Scissors, TableCellsMerge, Trash2, Type, Undo2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import type { CompanySettings, InvoiceDesign, InvoiceSheetCell, InvoiceSheetCellStyle, InvoiceSpreadsheetLayout } from '@/types';
import { aiManager } from '@/services/ai';
import type { NormalizedInvoice } from './invoiceModel';
import { formatMoney } from './invoiceModel';
import { createInvoiceSpreadsheetTemplate, getInvoiceItemsPerPage, importInvoicePdfTemplate, importInvoiceSpreadsheetTemplate, isInvoiceSummaryCell, mapInvoiceItemRange, parseAiInvoiceSpreadsheetTemplate } from './invoiceSpreadsheetTemplate';
import { createInvoiceQrImage } from './invoiceQr';

const cellId = (row: number, column: number) => `${row}:${column}`;
type Selection = { startRow: number; startColumn: number; endRow: number; endColumn: number };
type PendingTemplateImport = { source: 'Excel' | 'PDF' | 'Vision'; name: string; layout: InvoiceSpreadsheetLayout };
type CopiedCell = Pick<InvoiceSheetCell, 'value' | 'imageData' | 'imageAlt' | 'qrValue' | 'style' | 'rowSpan' | 'columnSpan'> & { rowOffset: number; columnOffset: number };
const normalise = (selection: Selection) => ({ startRow: Math.min(selection.startRow, selection.endRow), endRow: Math.max(selection.startRow, selection.endRow), startColumn: Math.min(selection.startColumn, selection.endColumn), endColumn: Math.max(selection.startColumn, selection.endColumn) });
const sampleValues: Record<string, string> = { '{{company.name}}': 'اسم الشركة', '{{company.logo}}': 'Logo', '{{company.phone}}': '01000000000', '{{company.email}}': 'email@example.com', '{{company.address}}': 'عنوان الشركة', '{{company.taxId}}': '123-456-789', '{{invoice.number}}': 'INV-00001', '{{invoice.dateTime}}': new Date().toLocaleString(displayLocale(true)), '{{customer.name}}': 'اسم العميل', '{{owner.name1}}': 'اسم المالك الأول', '{{owner.name2}}': 'اسم المالك الثاني', '{{seller.name}}': 'البائع', '{{management.name}}': 'الإدارة', '{{invoice.subtotal}}': '1,096.49 ج.م', '{{invoice.discount}}': '0.00 ج.م', '{{invoice.tax}}': '153.51 ج.م', '{{invoice.total}}': '1,250.00 ج.م', '{{invoice.adjustments}}': '0.00 ج.م', '{{customer.balance}}': '150.00 ج.م', '{{invoice.paid}}': '500.00 ج.م', '{{invoice.net}}': '900.00 ج.م', ...Object.fromEntries(Array.from({ length: 15 }, (_, i) => [[`{{item.${i}.code}}`, i < 2 ? `P-${1001 + i}` : ''], [`{{item.${i}.name}}`, i < 2 ? `صنف ${i + 1}` : ''], [`{{item.${i}.qty}}`, i < 2 ? '5' : ''], [`{{item.${i}.price}}`, i < 2 ? '50.00 ج.م' : ''], [`{{item.${i}.discount}}`, i < 2 ? '0.00 ج.م' : ''], [`{{item.${i}.total}}`, i < 2 ? '250.00 ج.م' : '']]).flat()) };
const tokens = Object.keys(sampleValues);
const MAX_EXCEL_TEMPLATE_BYTES = 10 * 1024 * 1024;
const MAX_PDF_TEMPLATE_BYTES = 15 * 1024 * 1024;
const MAX_CELL_IMAGE_BYTES = 1024 * 1024;
const isSafeCellImage = (value?: string) => !!value && value.length <= 1_500_000 && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\r\n]+$/i.test(value);

interface DesignerProps { value?: InvoiceSpreadsheetLayout; onChange: (next: InvoiceSpreadsheetLayout) => void; }

export function InvoiceSpreadsheetDesigner({ value, onChange }: DesignerProps) {
  const sheet = value || createInvoiceSpreadsheetTemplate();
  const importInputRef = useRef<HTMLInputElement>(null);
  const pdfImportInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const historyRef = useRef<InvoiceSpreadsheetLayout[]>([]);
  const redoRef = useRef<InvoiceSpreadsheetLayout[]>([]);
  const clipboardRef = useRef<CopiedCell[]>([]);
  // State updates are asynchronous. Keep an immediate revocation flag so a
  // consent withdrawal while FileReader is working prevents the network call.
  const visionConsentRef = useRef(false);
  const [selection, setSelection] = useState<Selection>({ startRow: 2, startColumn: 0, endRow: 2, endColumn: 0 });
  const [historyState, setHistoryState] = useState({ undo: 0, redo: 0 });
  const [pendingPdf, setPendingPdf] = useState<File | null>(null);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null);
  const [pendingTemplateImport, setPendingTemplateImport] = useState<PendingTemplateImport | null>(null);
  const [itemRangeStart, setItemRangeStart] = useState<number | null>(null);
  const [itemRangeEnd, setItemRangeEnd] = useState<number | null>(null);
  const [itemRangeColumn, setItemRangeColumn] = useState(0);
  const [visionConsent, setVisionConsent] = useState(false);
  const [aiImporting, setAiImporting] = useState(false);
  const [aiImportError, setAiImportError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState<{ axis: 'row' | 'column'; index: number; start: number; initial: number } | null>(null);
  const active = normalise(selection);
  const selectedCell = sheet.cells.find(cell => cell.row === active.startRow && cell.column === active.startColumn);
  const selectedIds = sheet.cells.filter(cell => cell.row >= active.startRow && cell.row <= active.endRow && cell.column >= active.startColumn && cell.column <= active.endColumn).map(cell => cell.id);
  const occupied = useMemo(() => new Set(sheet.cells.flatMap(cell => Array.from({ length: cell.rowSpan || 1 }, (_, rowOffset) => Array.from({ length: cell.columnSpan || 1 }, (_, columnOffset) => cellId(cell.row + rowOffset, cell.column + columnOffset))).flat())), [sheet.cells]);
  const style = selectedCell?.style || {};
  const letters = sheet.columnWidths.map((_, index) => XLSXColumnName(index));
  const gridColumns = sheet.columnWidths.map(width => `${width}px`).join(' ');
  const gridRows = sheet.rowHeights.map(height => `${height}px`).join(' ');

  const commit = (transform: (current: InvoiceSpreadsheetLayout) => InvoiceSpreadsheetLayout, recordHistory = true) => {
    const next = transform(sheet);
    if (recordHistory) {
      historyRef.current = [...historyRef.current.slice(-49), sheet];
      redoRef.current = [];
      setHistoryState({ undo: historyRef.current.length, redo: 0 });
    }
    onChange(next);
  };
  const undo = () => {
    const previous = historyRef.current.pop();
    if (!previous) return;
    redoRef.current = [...redoRef.current.slice(-49), sheet];
    setHistoryState({ undo: historyRef.current.length, redo: redoRef.current.length });
    onChange(previous);
  };
  const redo = () => {
    const next = redoRef.current.pop();
    if (!next) return;
    historyRef.current = [...historyRef.current.slice(-49), sheet];
    setHistoryState({ undo: historyRef.current.length, redo: redoRef.current.length });
    onChange(next);
  };
  const select = (row: number, column: number, extend: boolean) => setSelection(previous => extend ? { ...previous, endRow: row, endColumn: column } : { startRow: row, startColumn: column, endRow: row, endColumn: column });
  const moveSelection = (row: number, column: number, extend = false) => {
    const nextRow = Math.max(0, Math.min(sheet.rowHeights.length - 1, row));
    const nextColumn = Math.max(0, Math.min(sheet.columnWidths.length - 1, column));
    select(nextRow, nextColumn, extend);
  };
  const upsert = (row: number, column: number, patch: Partial<InvoiceSheetCell>) => commit(current => {
    const id = cellId(row, column);
    const exists = current.cells.some(cell => cell.id === id);
    return { ...current, cells: exists ? current.cells.map(cell => cell.id === id ? { ...cell, ...patch } : cell) : [...current.cells, { id, row, column, value: '', ...patch }] };
  });
  const updateStyles = (patch: Partial<InvoiceSheetCellStyle>) => commit(current => ({ ...current, cells: current.cells.map(cell => selectedIds.includes(cell.id) ? { ...cell, style: { ...cell.style, ...patch } } : cell) }));
  const merge = () => {
    if (active.startRow === active.endRow && active.startColumn === active.endColumn) return;
    commit(current => {
      const origin = current.cells.find(cell => cell.row === active.startRow && cell.column === active.startColumn);
      const cells = current.cells.filter(cell => !(cell.row >= active.startRow && cell.row <= active.endRow && cell.column >= active.startColumn && cell.column <= active.endColumn));
      return { ...current, cells: [...cells, { ...(origin || { id: cellId(active.startRow, active.startColumn), row: active.startRow, column: active.startColumn, value: '' }), rowSpan: active.endRow - active.startRow + 1, columnSpan: active.endColumn - active.startColumn + 1 }] };
    });
  };
  const unmerge = () => {
    if (!selectedCell || ((selectedCell.rowSpan || 1) <= 1 && (selectedCell.columnSpan || 1) <= 1)) return;
    commit(current => ({ ...current, cells: current.cells.map(cell => cell.id === selectedCell.id ? { ...cell, rowSpan: 1, columnSpan: 1 } : cell) }));
  };
  const clearContents = () => commit(current => ({ ...current, cells: current.cells.map(cell => selectedIds.includes(cell.id) ? { ...cell, value: '', imageData: undefined, imageAlt: undefined, qrValue: undefined } : cell) }));
  const copiedCells = () => sheet.cells
    .filter(cell => cell.row >= active.startRow && cell.row <= active.endRow && cell.column >= active.startColumn && cell.column <= active.endColumn)
    .map(cell => ({
      rowOffset: cell.row - active.startRow,
      columnOffset: cell.column - active.startColumn,
      value: cell.value,
      imageData: cell.imageData,
      imageAlt: cell.imageAlt,
      qrValue: cell.qrValue,
      style: cell.style ? { ...cell.style } : undefined,
      rowSpan: Math.min(cell.rowSpan || 1, active.endRow - cell.row + 1),
      columnSpan: Math.min(cell.columnSpan || 1, active.endColumn - cell.column + 1),
    }));
  const copy = async () => {
    const cells = copiedCells();
    if (cells.length === 0) return;
    clipboardRef.current = cells;
    try { await navigator.clipboard?.writeText(JSON.stringify({ type: 'fatora-erp-invoice-cells', cells })); } catch { /* local fallback is enough */ }
  };
  const cut = async () => { await copy(); clearContents(); };
  const paste = async () => {
    let cells = clipboardRef.current;
    try {
      const text = await navigator.clipboard?.readText();
      const parsed = text ? JSON.parse(text) as { type?: string; cells?: CopiedCell[] } : null;
      if ((parsed?.type === 'fatora-erp-invoice-cells' || parsed?.type === 'easy-store-invoice-cells') && Array.isArray(parsed.cells)) cells = parsed.cells;
    } catch { /* clipboard access can be blocked in desktop webviews */ }
    if (cells.length === 0) return;
    const maxRow = Math.max(...cells.map(cell => cell.rowOffset + (cell.rowSpan || 1)));
    const maxColumn = Math.max(...cells.map(cell => cell.columnOffset + (cell.columnSpan || 1)));
    commit(current => {
      const rowHeights = [...current.rowHeights];
      const columnWidths = [...current.columnWidths];
      while (rowHeights.length < active.startRow + maxRow) rowHeights.push(24);
      while (columnWidths.length < active.startColumn + maxColumn) columnWidths.push(120);
      const placed = cells.map(cell => ({ ...cell, row: active.startRow + cell.rowOffset, column: active.startColumn + cell.columnOffset }));
      const overlapsPaste = (cell: InvoiceSheetCell) => placed.some(candidate => cell.row < candidate.row + (candidate.rowSpan || 1) && cell.row + (cell.rowSpan || 1) > candidate.row && cell.column < candidate.column + (candidate.columnSpan || 1) && cell.column + (cell.columnSpan || 1) > candidate.column);
      return {
        ...current,
        rowHeights,
        columnWidths,
        cells: [...current.cells.filter(cell => !overlapsPaste(cell)), ...placed.map(cell => ({ id: cellId(cell.row, cell.column), row: cell.row, column: cell.column, value: cell.value, rowSpan: cell.rowSpan || 1, columnSpan: cell.columnSpan || 1, ...(cell.imageData ? { imageData: cell.imageData, imageAlt: cell.imageAlt, qrValue: cell.qrValue } : {}), ...(cell.style ? { style: cell.style } : {}) }))],
      };
    });
  };
  const insertRow = () => {
    const index = active.endRow + 1;
    commit(current => {
      const rowHeights = [...current.rowHeights];
      rowHeights.splice(index, 0, current.rowHeights[Math.max(0, index - 1)] || 24);
      const cells = current.cells.map(cell => {
        const spansInsertedRow = cell.row < index && cell.row + (cell.rowSpan || 1) > index;
        const row = cell.row >= index ? cell.row + 1 : cell.row;
        return { ...cell, id: cellId(row, cell.column), row, ...(spansInsertedRow ? { rowSpan: (cell.rowSpan || 1) + 1 } : {}) };
      });
      return { ...current, rowHeights, cells };
    });
  };
  const insertColumn = () => {
    const index = active.endColumn + 1;
    commit(current => {
      const columnWidths = [...current.columnWidths];
      columnWidths.splice(index, 0, current.columnWidths[Math.max(0, index - 1)] || 120);
      const cells = current.cells.map(cell => {
        const spansInsertedColumn = cell.column < index && cell.column + (cell.columnSpan || 1) > index;
        const column = cell.column >= index ? cell.column + 1 : cell.column;
        return { ...cell, id: cellId(cell.row, column), column, ...(spansInsertedColumn ? { columnSpan: (cell.columnSpan || 1) + 1 } : {}) };
      });
      return { ...current, columnWidths, cells };
    });
  };
  const deleteRows = () => {
    const start = active.startRow;
    const count = active.endRow - active.startRow + 1;
    if (count >= sheet.rowHeights.length) return;
    commit(current => {
      const cells = current.cells.flatMap(cell => {
        const end = cell.row + (cell.rowSpan || 1) - 1;
        if (cell.row >= start && cell.row < start + count) return [];
        if (cell.row < start && end >= start) return [{ ...cell, rowSpan: Math.max(1, Math.min(end, start - 1) - cell.row + 1) }];
        return [{ ...cell, ...(cell.row > start ? { row: cell.row - count, id: cellId(cell.row - count, cell.column) } : {}) }];
      });
      return { ...current, rowHeights: current.rowHeights.filter((_, index) => index < start || index >= start + count), cells };
    });
    select(Math.min(start, sheet.rowHeights.length - count - 1), active.startColumn, false);
  };
  const deleteColumns = () => {
    const start = active.startColumn;
    const count = active.endColumn - active.startColumn + 1;
    if (count >= sheet.columnWidths.length) return;
    commit(current => {
      const cells = current.cells.flatMap(cell => {
        const end = cell.column + (cell.columnSpan || 1) - 1;
        if (cell.column >= start && cell.column < start + count) return [];
        if (cell.column < start && end >= start) return [{ ...cell, columnSpan: Math.max(1, Math.min(end, start - 1) - cell.column + 1) }];
        return [{ ...cell, ...(cell.column > start ? { column: cell.column - count, id: cellId(cell.row, cell.column - count) } : {}) }];
      });
      return { ...current, columnWidths: current.columnWidths.filter((_, index) => index < start || index >= start + count), cells };
    });
    select(active.startRow, Math.min(start, sheet.columnWidths.length - count - 1), false);
  };
  const resize = (event: PointerEvent<HTMLDivElement>) => {
    if (!resizing) return;
    const movement = (resizing.axis === 'column' ? event.clientX : event.clientY) - resizing.start;
    commit(current => {
      const key = resizing.axis === 'column' ? 'columnWidths' : 'rowHeights';
      const values = [...current[key]];
      values[resizing.index] = Math.max(resizing.axis === 'column' ? 48 : 16, resizing.initial + movement);
      return { ...current, [key]: values };
    }, false);
  };
  const stageTemplateImport = (candidate: PendingTemplateImport) => {
    setPendingTemplateImport(candidate);
    // A full-sheet default would let one click overwrite the header and totals.
    // Require an explicit data-row range for every imported template.
    setItemRangeStart(null);
    setItemRangeEnd(null);
    setItemRangeColumn(0);
    toast.success(`تم تجهيز قالب ${candidate.source} للمعاينة. لن يُستبدل القالب الحالي قبل تطبيقه.`);
  };
  const applyStagedTemplate = (layout = pendingTemplateImport?.layout) => {
    if (!layout || !pendingTemplateImport) return;
    const source = pendingTemplateImport.source;
    commit(() => layout);
    setPendingTemplateImport(null);
    toast.success(`تم تطبيق قالب ${source}.`, { action: { label: 'تراجع', onClick: undo } });
  };
  const mapStagedItemRange = () => {
    if (!pendingTemplateImport || itemRangeStart === null || itemRangeEnd === null) {
      toast.warning('حدد بداية ونهاية صفوف بيانات الأصناف أولًا.');
      return;
    }
    try {
      const endColumn = Math.min(pendingTemplateImport.layout.columnWidths.length - 1, itemRangeColumn + 4);
      const layout = mapInvoiceItemRange(pendingTemplateImport.layout, { startRow: itemRangeStart, endRow: itemRangeEnd, startColumn: itemRangeColumn, endColumn });
      setPendingTemplateImport(previous => previous ? { ...previous, layout } : previous);
      toast.success('تم تجهيز نطاق صفوف الأصناف للمعاينة.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر تحويل النطاق إلى جدول أصناف.');
    }
  };
  const importWorkbook = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > MAX_EXCEL_TEMPLATE_BYTES) {
      toast.error('ملف Excel كبير جدًا. الحد الأقصى 10 ميجابايت.');
      return;
    }
    try {
      const imported = importInvoiceSpreadsheetTemplate(await file.arrayBuffer());
      stageTemplateImport({ source: 'Excel', name: file.name, layout: imported });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر استيراد قالب Excel.');
    }
  };
  const choosePdf = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > MAX_PDF_TEMPLATE_BYTES) {
      toast.error('ملف PDF كبير جدًا. الحد الأقصى 15 ميجابايت.');
      return;
    }
    setAiImportError(null);
    visionConsentRef.current = false;
    setVisionConsent(false);
    setPendingPdf(file);
    setPdfPreviewUrl(URL.createObjectURL(file));
  };
  const clearPendingPdf = () => {
    setPendingPdf(null);
    setPdfPreviewUrl(null);
    setAiImportError(null);
    visionConsentRef.current = false;
    setVisionConsent(false);
  };
  const importPdf = async () => {
    if (!pendingPdf) return;
    try {
      const imported = await importInvoicePdfTemplate(await pendingPdf.arrayBuffer());
      stageTemplateImport({ source: 'PDF', name: pendingPdf.name, layout: imported });
      clearPendingPdf();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر تحويل PDF إلى قالب قابل للتحرير.');
    }
  };
  const analyzePdfWithAi = async () => {
    if (!pendingPdf) return;
    if (!visionConsentRef.current) {
      toast.warning('أكد موافقتك الصريحة قبل إرسال الملف إلى المساعد الذكي.');
      return;
    }
    if (pendingPdf.size > MAX_PDF_TEMPLATE_BYTES) {
      setAiImportError('ملف PDF كبير جدًا. الحد الأقصى 15 ميجابايت.');
      return;
    }
    setAiImporting(true);
    setAiImportError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('تعذر قراءة ملف PDF.'));
        reader.onload = () => resolve(String(reader.result));
        reader.readAsDataURL(pendingPdf);
      });
      // Consent is deliberately checked again at the last possible point
      // before the PDF leaves the device. The user can uncheck or cancel
      // while FileReader is preparing the data URL.
      if (!visionConsentRef.current) {
        toast.info('تم إلغاء الموافقة؛ لم يُرسل الملف إلى المساعد الذكي.');
        return;
      }
      const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      const response = await aiManager.analyzeInvoiceTemplate(base64, pendingPdf.type || 'application/pdf');
      const imported = parseAiInvoiceSpreadsheetTemplate(response);
      stageTemplateImport({ source: 'Vision', name: pendingPdf.name, layout: imported });
      clearPendingPdf();
    } catch (error) {
      setAiImportError(error instanceof Error ? error.message : 'تعذر تحليل القالب بالذكاء الاصطناعي.');
    } finally {
      setAiImporting(false);
    }
  };
  const importCellImage = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      toast.error('اختر صورة PNG أو JPG أو WebP فقط.');
      return;
    }
    if (file.size > MAX_CELL_IMAGE_BYTES) {
      toast.error('الصورة كبيرة جدًا. الحد الأقصى 1 ميجابايت لكل خلية.');
      return;
    }
    try {
      const imageData = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('تعذر قراءة الصورة.'));
        reader.onload = () => resolve(String(reader.result));
        reader.readAsDataURL(file);
      });
      upsert(active.startRow, active.startColumn, { value: '', imageData, imageAlt: file.name.slice(0, 120), qrValue: undefined });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر إضافة الصورة إلى الخلية.');
    }
  };
  const insertQrCode = async () => {
    const value = window.prompt('اكتب النص أو الرابط الذي تريد تضمينه في QR (حد أقصى 1024 حرفًا):', selectedCell?.qrValue || '');
    if (value === null) return;
    try {
      const imageData = await createInvoiceQrImage(value);
      upsert(active.startRow, active.startColumn, { value: '', imageData, imageAlt: 'QR code', qrValue: value.trim() });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر إنشاء QR.');
    }
  };
  const mapSelectedItemRange = () => {
    try {
      commit(current => mapInvoiceItemRange(current, active));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر تحويل النطاق إلى جدول أصناف.');
    }
  };

  useEffect(() => () => { if (pdfPreviewUrl) URL.revokeObjectURL(pdfPreviewUrl); }, [pdfPreviewUrl]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo(); else undo();
      }
      else if ((event.ctrlKey || event.metaKey) && key === 'y') { event.preventDefault(); redo(); }
      else if ((event.ctrlKey || event.metaKey) && key === 'c') { event.preventDefault(); void copy(); }
      else if ((event.ctrlKey || event.metaKey) && key === 'x') { event.preventDefault(); void cut(); }
      else if ((event.ctrlKey || event.metaKey) && key === 'v') { event.preventDefault(); void paste(); }
      else if ((event.ctrlKey || event.metaKey) && key === 'a') {
        event.preventDefault();
        setSelection({ startRow: 0, startColumn: 0, endRow: sheet.rowHeights.length - 1, endColumn: sheet.columnWidths.length - 1 });
      }
      else if ((event.ctrlKey || event.metaKey) && key === 'b') { event.preventDefault(); updateStyles({ bold: !style.bold }); }
      else if ((event.ctrlKey || event.metaKey) && key === 'i') { event.preventDefault(); updateStyles({ italic: !style.italic }); }
      else if (event.key === 'Delete') { event.preventDefault(); clearContents(); }
      else if (event.key === 'F2' || event.key === 'Enter') {
        event.preventDefault();
        upsert(active.startRow, active.startColumn, {});
        setEditing(cellId(active.startRow, active.startColumn));
      }
      else if (event.key === 'Escape') {
        event.preventDefault();
        select(active.startRow, active.startColumn, false);
      }
      else if (event.key === 'Tab') {
        event.preventDefault();
        moveSelection(active.startRow, active.startColumn + (event.shiftKey ? -1 : 1));
      }
      else if (event.key === 'ArrowUp') { event.preventDefault(); moveSelection(active.startRow - 1, active.startColumn, event.shiftKey); }
      else if (event.key === 'ArrowDown') { event.preventDefault(); moveSelection(active.endRow + 1, active.startColumn, event.shiftKey); }
      else if (event.key === 'ArrowLeft') { event.preventDefault(); moveSelection(active.startRow, active.startColumn - 1, event.shiftKey); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); moveSelection(active.startRow, active.endColumn + 1, event.shiftKey); }
      else if (event.key === 'Home') { event.preventDefault(); moveSelection(active.startRow, 0, event.shiftKey); }
      else if (event.key === 'End') { event.preventDefault(); moveSelection(active.startRow, sheet.columnWidths.length - 1, event.shiftKey); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  return <div dir="rtl" className="overflow-hidden rounded-xl border border-slate-300 bg-slate-100 shadow-sm">
    <div className="flex flex-wrap items-center gap-1 border-b border-slate-300 bg-white p-2 text-slate-700">
      <button type="button" title="تراجع (Ctrl+Z)" onClick={undo} disabled={historyState.undo === 0} className="rounded p-2 hover:bg-slate-100 disabled:opacity-40"><Undo2 size={16} /></button>
      <button type="button" title="إعادة (Ctrl+Y)" onClick={redo} disabled={historyState.redo === 0} className="rounded p-2 hover:bg-slate-100 disabled:opacity-40"><Redo2 size={16} /></button>
      <button type="button" title="عريض" onClick={() => updateStyles({ bold: !style.bold })} className={`rounded p-2 ${style.bold ? 'bg-blue-100 text-blue-700' : 'hover:bg-slate-100'}`}><Bold size={16} /></button>
      <button type="button" title="مائل" onClick={() => updateStyles({ italic: !style.italic })} className={`rounded p-2 ${style.italic ? 'bg-blue-100 text-blue-700' : 'hover:bg-slate-100'}`}><Italic size={16} /></button>
      <label title="نوع الخط" className="text-xs"><select aria-label="نوع الخط" value={style.fontFamily || 'Arial'} onChange={event => updateStyles({ fontFamily: event.target.value })} className="rounded border px-1 py-1"><option value="Arial">Arial</option><option value="Tahoma">Tahoma</option><option value="Cairo">Cairo</option><option value="Times New Roman">Times New Roman</option></select></label>
      <label title="حجم الخط" className="flex items-center gap-1 rounded px-1 text-xs"><Type size={15} /><input type="number" min="8" max="64" value={style.fontSize || 13} onChange={event => updateStyles({ fontSize: Number(event.target.value) })} className="w-12 rounded border px-1 py-1" /></label>
      <label className="text-xs">لون النص <input aria-label="لون النص" type="color" value={style.color || '#111827'} onChange={event => updateStyles({ color: event.target.value })} /></label>
      <label className="text-xs">لون الخلية <input aria-label="لون الخلية" type="color" value={style.backgroundColor || '#ffffff'} onChange={event => updateStyles({ backgroundColor: event.target.value })} /></label>
      <button type="button" title="محاذاة يمين" onClick={() => updateStyles({ align: 'right' })} className="rounded p-2 hover:bg-slate-100"><AlignRight size={16} /></button><button type="button" title="توسيط" onClick={() => updateStyles({ align: 'center' })} className="rounded p-2 hover:bg-slate-100"><AlignCenter size={16} /></button><button type="button" title="محاذاة يسار" onClick={() => updateStyles({ align: 'left' })} className="rounded p-2 hover:bg-slate-100"><AlignLeft size={16} /></button>
      <label title="محاذاة رأسية" className="text-xs"><select aria-label="محاذاة رأسية" value={style.verticalAlign || 'top'} onChange={event => updateStyles({ verticalAlign: event.target.value as InvoiceSheetCellStyle['verticalAlign'] })} className="rounded border px-1 py-1"><option value="top">أعلى</option><option value="middle">وسط</option><option value="bottom">أسفل</option></select></label>
      <button type="button" onClick={merge} className="inline-flex items-center gap-1 rounded px-2 py-2 text-xs hover:bg-slate-100"><Merge size={16} /> دمج</button>
      <button type="button" onClick={unmerge} disabled={!selectedCell || ((selectedCell.rowSpan || 1) <= 1 && (selectedCell.columnSpan || 1) <= 1)} className="inline-flex items-center gap-1 rounded px-2 py-2 text-xs hover:bg-slate-100 disabled:opacity-40">فك الدمج</button>
      <button type="button" onClick={() => updateStyles({ border: !style.border })} className="inline-flex items-center gap-1 rounded px-2 py-2 text-xs hover:bg-slate-100"><TableCellsMerge size={16} /> حدود</button>
      <label title="سمك الحدود" className="text-xs">حد <input aria-label="سمك الحدود" type="number" min="1" max="5" value={style.borderWidth || 1} onChange={event => updateStyles({ border: true, borderWidth: Math.min(5, Math.max(1, Number(event.target.value) || 1)) })} className="w-9 rounded border px-1 py-1" /></label>
      <label title="نمط الحدود" className="text-xs"><select aria-label="نمط الحدود" value={style.borderStyle || 'solid'} onChange={event => updateStyles({ border: true, borderStyle: event.target.value as InvoiceSheetCellStyle['borderStyle'] })} className="rounded border px-1 py-1"><option value="solid">متصل</option><option value="dashed">متقطع</option><option value="dotted">منقّط</option></select></label>
      <button type="button" onClick={insertRow} className="inline-flex items-center gap-1 rounded px-2 py-2 text-xs hover:bg-slate-100"><Plus size={15} /> صف</button>
      <button type="button" onClick={insertColumn} className="inline-flex items-center gap-1 rounded px-2 py-2 text-xs hover:bg-slate-100"><Plus size={15} /> عمود</button>
      <button type="button" onClick={deleteRows} disabled={active.endRow - active.startRow + 1 >= sheet.rowHeights.length} className="inline-flex items-center gap-1 rounded px-2 py-2 text-xs text-red-600 hover:bg-red-50 disabled:opacity-40"><Minus size={15} /> حذف صف</button>
      <button type="button" onClick={deleteColumns} disabled={active.endColumn - active.startColumn + 1 >= sheet.columnWidths.length} className="inline-flex items-center gap-1 rounded px-2 py-2 text-xs text-red-600 hover:bg-red-50 disabled:opacity-40"><Minus size={15} /> حذف عمود</button>
      <button type="button" title="نسخ (Ctrl+C)" onClick={() => void copy()} className="rounded p-2 hover:bg-slate-100"><Copy size={16} /></button>
      <button type="button" title="قص (Ctrl+X)" onClick={() => void cut()} className="rounded p-2 hover:bg-slate-100"><Scissors size={16} /></button>
      <button type="button" title="لصق (Ctrl+V)" onClick={() => void paste()} className="rounded p-2 hover:bg-slate-100"><ClipboardPaste size={16} /></button>
      <button type="button" onClick={clearContents} className="inline-flex items-center gap-1 rounded px-2 py-2 text-xs text-red-600 hover:bg-red-50"><Trash2 size={15} /> مسح</button>
      <button type="button" title="حدد صفوف بيانات وخمسة أعمدة: كود، اسم، كمية، سعر، إجمالي" onClick={mapSelectedItemRange} disabled={active.endColumn - active.startColumn + 1 < 5} className="inline-flex items-center gap-1 rounded px-2 py-2 text-xs text-emerald-700 hover:bg-emerald-50 disabled:opacity-40"><TableCellsMerge size={15} /> جدول أصناف</button>
      <input ref={importInputRef} type="file" accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" onChange={importWorkbook} className="hidden" />
      <button type="button" onClick={() => importInputRef.current?.click()} className="inline-flex items-center gap-1 rounded px-2 py-2 text-xs text-blue-700 hover:bg-blue-50"><Upload size={15} /> استيراد Excel</button>
      <input ref={pdfImportInputRef} type="file" accept="application/pdf,.pdf" onChange={choosePdf} className="hidden" />
      <button type="button" onClick={() => pdfImportInputRef.current?.click()} className="inline-flex items-center gap-1 rounded px-2 py-2 text-xs text-blue-700 hover:bg-blue-50"><Upload size={15} /> تحويل PDF</button>
      <input ref={imageInputRef} type="file" accept="image/png,image/jpeg,image/webp" onChange={event => void importCellImage(event)} className="hidden" />
      <button type="button" onClick={() => imageInputRef.current?.click()} className="inline-flex items-center gap-1 rounded px-2 py-2 text-xs text-blue-700 hover:bg-blue-50"><Upload size={15} /> صورة للخلية</button>
      <button type="button" onClick={() => void insertQrCode()} className="inline-flex items-center gap-1 rounded px-2 py-2 text-xs text-blue-700 hover:bg-blue-50"><QrCode size={15} /> إدراج QR</button>
      <button type="button" disabled={!selectedCell?.imageData} onClick={() => upsert(active.startRow, active.startColumn, { imageData: undefined, imageAlt: undefined, qrValue: undefined })} className="inline-flex items-center gap-1 rounded px-2 py-2 text-xs text-red-600 hover:bg-red-50 disabled:opacity-40"><Trash2 size={15} /> حذف الصورة</button>
      <button type="button" onClick={() => commit(() => createInvoiceSpreadsheetTemplate())} className="mr-auto inline-flex items-center gap-1 rounded px-2 py-2 text-xs text-red-600 hover:bg-red-50"><RotateCcw size={15} /> استعادة قالب Excel</button>
    </div>
    {pendingTemplateImport && <section aria-label="معاينة القالب المستورد" className="border-b border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-950">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><strong>معاينة قالب {pendingTemplateImport.source}:</strong> {pendingTemplateImport.name} <span className="text-emerald-800">({pendingTemplateImport.layout.rowHeights.length} صفوف × {pendingTemplateImport.layout.columnWidths.length} أعمدة)</span></div>
        <div className="flex gap-2"><button type="button" onClick={() => applyStagedTemplate()} className="rounded bg-emerald-700 px-3 py-1.5 text-white hover:bg-emerald-800">تطبيق القالب</button><button type="button" onClick={() => setPendingTemplateImport(null)} className="rounded border border-emerald-300 px-3 py-1.5 hover:bg-emerald-100">تجاهل المعاينة</button></div>
      </div>
      <div className="mt-3 rounded border border-emerald-200 bg-white p-2">
        <p className="mb-2 font-semibold">مساعد نطاق صفوف الأصناف</p>
        <p className="mb-2 text-slate-600">حدد صفوف البيانات وبداية الأعمدة صراحةً. سيحوّل المساعد خمسة أعمدة بالترتيب: كود، اسم، كمية، سعر، إجمالي؛ ولا يغيّر القالب الحالي قبل «تطبيق القالب».</p>
        <div className="flex flex-wrap items-end gap-2"><label>من الصف <input aria-label="بداية صفوف الأصناف" type="number" min="1" max={pendingTemplateImport.layout.rowHeights.length} value={itemRangeStart === null ? '' : itemRangeStart + 1} onChange={event => setItemRangeStart(event.target.value === '' ? null : Math.max(0, Math.min(pendingTemplateImport.layout.rowHeights.length - 1, Number(event.target.value) - 1)))} className="mr-1 w-16 rounded border px-1 py-1" /></label><label>إلى الصف <input aria-label="نهاية صفوف الأصناف" type="number" min="1" max={pendingTemplateImport.layout.rowHeights.length} value={itemRangeEnd === null ? '' : itemRangeEnd + 1} onChange={event => setItemRangeEnd(event.target.value === '' ? null : Math.max(0, Math.min(pendingTemplateImport.layout.rowHeights.length - 1, Number(event.target.value) - 1)))} className="mr-1 w-16 rounded border px-1 py-1" /></label><label>بدءًا من العمود <select aria-label="بداية أعمدة الأصناف" value={itemRangeColumn} onChange={event => setItemRangeColumn(Number(event.target.value))} className="mr-1 rounded border px-1 py-1">{pendingTemplateImport.layout.columnWidths.slice(0, Math.max(0, pendingTemplateImport.layout.columnWidths.length - 4)).map((_, index) => <option key={index} value={index}>{XLSXColumnName(index)}</option>)}</select></label><button type="button" disabled={itemRangeStart === null || itemRangeEnd === null} onClick={mapStagedItemRange} className="rounded bg-emerald-700 px-3 py-1.5 text-white hover:bg-emerald-800 disabled:opacity-50">تجهيز جدول الأصناف</button></div>
      </div>
    </section>}
    {pendingPdf && pdfPreviewUrl && <div className="border-b border-slate-300 bg-white p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600"><span>معاينة محلية: {pendingPdf.name} — راجع الصفحة الأولى قبل استبدال القالب.</span><div className="flex flex-wrap gap-2"><button type="button" onClick={() => void importPdf()} className="rounded bg-blue-700 px-3 py-1.5 text-white hover:bg-blue-800">تحويل محلي إلى مسودة</button><button type="button" disabled={aiImporting || !visionConsent} onClick={() => void analyzePdfWithAi()} className="rounded bg-violet-700 px-3 py-1.5 text-white hover:bg-violet-800 disabled:opacity-50">{aiImporting ? 'جارٍ التحليل…' : 'تحليل بصري بالمساعد الذكي'}</button><button type="button" onClick={clearPendingPdf} className="rounded border border-slate-300 px-3 py-1.5 hover:bg-slate-50">إلغاء</button></div></div>
      <label className="mb-2 flex items-start gap-2 text-[11px] text-amber-800"><input aria-label="الموافقة على إرسال ملف PDF إلى المساعد الذكي" type="checkbox" checked={visionConsent} onChange={event => { visionConsentRef.current = event.target.checked; setVisionConsent(event.target.checked); }} className="mt-0.5" /><span>أوافق صراحةً على إرسال ملف PDF هذا إلى خدمة التحليل البصري. التحويل المحلي لا يرسل أي ملف، والنتيجة لا تستبدل القالب إلا بعد المعاينة والتطبيق.</span></label>
      {aiImportError && <p role="alert" className="mb-2 rounded bg-red-50 px-2 py-1 text-xs text-red-700">{aiImportError}</p>}
      <object data={pdfPreviewUrl} type="application/pdf" aria-label="معاينة ملف PDF" className="h-64 w-full rounded border border-slate-300 bg-slate-50">يتعذر عرض المعاينة في هذا الجهاز، لكن يمكنك تحويل PDF أو إلغاؤه.</object>
    </div>}
    <div className="flex items-center gap-2 border-b border-slate-300 bg-white p-2 text-xs"><span className="shrink-0 text-slate-500">الخلية:</span><input value={selectedCell?.value || ''} onChange={event => upsert(active.startRow, active.startColumn, { value: event.target.value, imageData: undefined, imageAlt: undefined, qrValue: undefined })} className="min-w-0 flex-1 rounded border border-slate-300 px-2 py-1.5 font-mono text-[11px]" placeholder="اكتب نصًا أو أضف حقل بيانات" /></div>
    <div className="flex flex-wrap gap-1 border-b border-slate-300 bg-white p-2"><span className="px-1 py-1 text-[11px] text-slate-500">حقول البيانات:</span>{tokens.map(token => <button key={token} type="button" onClick={() => upsert(active.startRow, active.startColumn, { value: token })} className="rounded bg-slate-100 px-2 py-1 text-[10px] hover:bg-blue-100 hover:text-blue-700">{token}</button>)}</div>
    <div className="max-h-[72vh] overflow-auto p-3" onPointerMove={resize} onPointerUp={() => { setResizing(null); setDragging(false); }} onPointerLeave={() => setDragging(false)}>
      <div className="min-w-max select-none">
        <div className="grid" style={{ gridTemplateColumns: `38px ${gridColumns}` }}><div className="h-7 border border-slate-300 bg-slate-200" />{letters.map((letter, column) => <div key={letter} className="relative h-7 border border-slate-300 bg-slate-200 text-center text-xs font-semibold leading-7">{letter}<span onPointerDown={event => { event.preventDefault(); setResizing({ axis: 'column', index: column, start: event.clientX, initial: sheet.columnWidths[column] }); }} className="absolute left-0 top-0 h-full w-1 cursor-col-resize hover:bg-blue-500" /></div>)}</div>
        <div className="grid" style={{ gridTemplateColumns: `38px ${gridColumns}`, gridTemplateRows: gridRows }}>{sheet.rowHeights.map((_, row) => <div key={row} className="contents"><div className="relative flex items-center justify-center border border-slate-300 bg-slate-200 text-xs text-slate-600">{row + 1}<span onPointerDown={event => { event.preventDefault(); setResizing({ axis: 'row', index: row, start: event.clientY, initial: sheet.rowHeights[row] }); }} className="absolute bottom-0 h-1 w-full cursor-row-resize hover:bg-blue-500" /></div>{sheet.columnWidths.map((_, column) => {
          const current = sheet.cells.find(cell => cell.row === row && cell.column === column);
          if (!current && occupied.has(cellId(row, column))) return null;
          const cellStyle = current?.style || {};
          const selected = row >= active.startRow && row <= active.endRow && column >= active.startColumn && column <= active.endColumn;
          return <div key={cellId(row, column)} onPointerDown={event => { setDragging(true); select(row, column, event.shiftKey); }} onPointerEnter={() => dragging && select(row, column, true)} onDoubleClick={() => { upsert(row, column, {}); setEditing(cellId(row, column)); }} style={{ gridRow: `${row + 1} / span ${current?.rowSpan || 1}`, gridColumn: `${column + 2} / span ${current?.columnSpan || 1}`, display: 'flex', alignItems: cellStyle.verticalAlign === 'middle' ? 'center' : cellStyle.verticalAlign === 'bottom' ? 'flex-end' : 'flex-start', justifyContent: cellStyle.align === 'center' ? 'center' : cellStyle.align === 'right' ? 'flex-end' : 'flex-start', fontWeight: cellStyle.bold ? 700 : undefined, fontStyle: cellStyle.italic ? 'italic' : undefined, fontFamily: cellStyle.fontFamily, fontSize: cellStyle.fontSize, color: cellStyle.color, backgroundColor: cellStyle.backgroundColor || '#fff', textAlign: cellStyle.align, border: cellStyle.border ? `${cellStyle.borderWidth || 1}px ${cellStyle.borderStyle || 'solid'} #64748b` : '1px solid #cbd5e1', outline: selected ? '2px solid #2563eb' : undefined, outlineOffset: -2, zIndex: selected ? 2 : 1 }} className="min-w-0 overflow-hidden px-1.5 py-1 whitespace-pre-wrap">
            {editing === cellId(row, column) ? <input autoFocus value={current?.value || ''} onChange={event => upsert(row, column, { value: event.target.value, imageData: undefined, imageAlt: undefined, qrValue: undefined })} onBlur={() => setEditing(null)} onKeyDown={event => event.key === 'Enter' && setEditing(null)} className="h-full w-full bg-transparent outline-none" /> : isSafeCellImage(current?.imageData) ? <img src={current?.imageData || ''} alt={current?.imageAlt || 'صورة الفاتورة'} className="h-full w-full object-contain" /> : current?.value === '{{items.table}}' ? <div className="grid h-full min-h-20 place-items-center bg-slate-50 text-center text-xs text-slate-500">جدول الأصناف يتكرر تلقائيًا</div> : <span>{sampleValues[current?.value || ''] || current?.value}</span>}
          </div>;
        })}</div>)}</div>
      </div>
    </div>
    <p className="border-t border-slate-300 bg-white px-3 py-2 text-[11px] text-slate-500">استورد Excel أو حوّل الصفحة الأولى من PDF إلى مسودة قابلة للتحرير محليًا. لتجهيز قالب حر: حدد صفوف الأصناف وخمسة أعمدة (كود، اسم، كمية، سعر، إجمالي) ثم اضغط «جدول أصناف»؛ لا يخمّن التطبيق النطاق أو يستبدله تلقائيًا. أضف صورة (شعار/ختم/توقيع) أو QR ثابتًا إلى الخلية المحددة؛ الحد 1 ميجابايت للصورة و1024 حرفًا لـQR. PDF النصي يحافظ على مواضع النص تقريبًا؛ أما PDF الممسوح فيمكن تحليله اختياريًا عبر المساعد الذكي بعد الموافقة الصريحة. انقر لتحديد خلية واكتب في شريط الخلية أو انقر مرتين للكتابة داخلها. يدعم المحرر التراجع/الإعادة والنسخ/القص/اللصق ومسح المحتوى عبر الأزرار أو اختصارات Ctrl، وCtrl+A وCtrl+B وCtrl+I والأسهم وTab وEnter/F2.</p>
  </div>;
}

function XLSXColumnName(index: number): string {
  let value = index + 1;
  let result = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result;
}

const EN_PREVIEW_LABELS: Record<string, string> = {
  'رقم هاتف الشركة': 'Company Phone',
  'الرقم الضريبي': 'Tax ID',
  'التاريخ والوقت': 'Date & Time',
  'رقم الفاتورة': 'Invoice #',
  'رقم الفاتورة:': 'Invoice #:',
  'البائع:': 'Salesperson:',
  'الإدارة:': 'Management:',
  'اسم العميل': 'Customer Name',
  'العميل:': 'Customer:',
  'كود المنتج': 'Code',
  'اسم المنتج': 'Product Name',
  'الكمية': 'Qty',
  'السعر': 'Price',
  'الإجمالي': 'Total',
  'الإجمالي Total': 'Total',
  'ضريبة القيمة المضافة VAT': 'VAT',
  'حساب سابق': 'Previous Balance',
  'تحت الحساب': 'Paid / Deposit',
  'الصافي Net': 'Net Balance',
  'اسم يحدده المالك': 'Owner / Custom',
};

export function InvoiceSpreadsheetPreview({ sheet, invoice, company, design, isRTL, itemOffset = 0, hideSummary = false }: { sheet: InvoiceSpreadsheetLayout; invoice: NormalizedInvoice; company: CompanySettings; design: InvoiceDesign; isRTL: boolean; itemOffset?: number; hideSummary?: boolean }) {
  const currency = company.currencySymbol || '';
  const values: Record<string, string> = {
    '{{company.name}}': isRTL ? company.nameAr || company.name : company.name,
    '{{company.phone}}': company.phone || '—',
    '{{company.email}}': company.email || '—',
    '{{company.address}}': company.address || '—',
    '{{company.taxId}}': company.taxId || '—',
    '{{invoice.number}}': invoice.invoiceNumber,
    '{{invoice.dateTime}}': invoice.businessDate ? invoice.businessDate + ' ' + new Date(invoice.createdAt).toLocaleTimeString(displayLocale(isRTL)) : new Date(invoice.createdAt).toLocaleString(displayLocale(isRTL)),
    '{{customer.name}}': invoice.partyName || '—',
    '{{owner.name1}}': invoice.ownerName1 || '',
    '{{owner.name2}}': invoice.ownerName2 || '',
    '{{seller.name}}': invoice.createdBy || '—',
    '{{management.name}}': design.managementName || '—',
    '{{invoice.subtotal}}': formatMoney(invoice.subtotal || invoice.total, currency),
    '{{invoice.discount}}': formatMoney(invoice.discount || 0, currency),
    '{{invoice.tax}}': formatMoney(invoice.taxAmount || 0, currency),
    '{{invoice.total}}': formatMoney(invoice.total, currency),
    '{{invoice.adjustments}}': formatMoney(invoice.adjustmentsCredit || 0, currency),
    '{{customer.balance}}': formatMoney(invoice.previousBalance || 0, currency),
    '{{invoice.paid}}': formatMoney(invoice.downPayment || 0, currency),
    '{{invoice.net}}': formatMoney(invoice.netAmount ?? invoice.total + (invoice.previousBalance || 0) - (invoice.downPayment || 0), currency),
  };

  // Build dynamic item cell values: {{item.0.code}}, {{item.0.name}}, etc.
  for (let i = 0; i < getInvoiceItemsPerPage(sheet); i++) {
    const item = invoice.items[itemOffset + i];
    values[`{{item.${i}.code}}`] = item ? (item.barcode || item.itemId) : '';
    values[`{{item.${i}.name}}`] = item ? item.itemName : '';
    values[`{{item.${i}.qty}}`] = item ? String(item.quantity) : '';
    values[`{{item.${i}.price}}`] = item ? formatMoney(item.unitPrice, currency) : '';
    values[`{{item.${i}.discount}}`] = item ? formatMoney(item.discount || 0, currency) : '';
    values[`{{item.${i}.total}}`] = item ? formatMoney(item.total, currency) : '';
  }

  const rowItemIndices = new Map<number, number[]>();
  sheet.cells.forEach(c => {
    const m = /^\{\{item\.(\d+)\.(?:code|name|qty|price|total|discount)\}\}$/.exec(c.value);
    if (m) {
      const list = rowItemIndices.get(c.row) || [];
      list.push(Number(m[1]));
      rowItemIndices.set(c.row, list);
    }
  });
  const collapsedRows = new Set<number>();
  rowItemIndices.forEach((slotIdxs, rowIdx) => {
    const allEmpty = slotIdxs.every(slotIdx => !invoice.items[itemOffset + slotIdx]);
    if (allEmpty && slotIdxs.some(slotIdx => slotIdx > 0 || invoice.items.length > 0)) {
      collapsedRows.add(rowIdx);
    }
  });

  const columns = sheet.columnWidths.map(width => `${width}px`).join(' ');
  const rows = sheet.rowHeights.map((height, rowIdx) => (collapsedRows.has(rowIdx) ? '0px' : `minmax(${height}px, auto)`)).join(' ');
  return <div dir={isRTL ? 'rtl' : 'ltr'} className="invoice-sheet bg-white p-5 text-black" style={{ fontFamily: 'Arial, Tahoma, sans-serif', overflowX: 'auto' }}><div className="grid min-w-max" style={{ gridTemplateColumns: columns, gridTemplateRows: rows }}>{sheet.cells.filter(cell => !collapsedRows.has(cell.row)).filter(cell => !hideSummary || !isInvoiceSummaryCell(cell, sheet)).map(cell => {
    const style = cell.style || {};
    const boxStyle = { gridRow: `${cell.row + 1} / span ${cell.rowSpan || 1}`, gridColumn: `${cell.column + 1} / span ${cell.columnSpan || 1}`, display: 'flex', alignItems: style.verticalAlign === 'middle' ? 'center' : style.verticalAlign === 'bottom' ? 'flex-end' : 'flex-start', justifyContent: style.align === 'center' ? 'center' : style.align === 'right' ? 'flex-end' : 'flex-start', fontWeight: style.bold ? 700 : undefined, fontStyle: style.italic ? 'italic' : undefined, fontFamily: style.fontFamily, fontSize: style.fontSize, color: style.color, backgroundColor: style.backgroundColor || '#fff', textAlign: style.align, border: style.border ? `${style.borderWidth || 1}px ${style.borderStyle || 'solid'} #000` : undefined };
    const isOwnerPlaceholderLabel =
      (cell.row === 8 && !invoice.ownerName1 && cell.column === 0 && cell.value === 'اسم يحدده المالك') ||
      (cell.row === 9 && !invoice.ownerName2 && cell.column === 0 && cell.value === 'اسم يحدده المالك');
    const resolvedVal = isOwnerPlaceholderLabel
      ? ''
      : values[cell.value] !== undefined
        ? values[cell.value]
        : (!isRTL && EN_PREVIEW_LABELS[cell.value]) || cell.value;
    const content = isSafeCellImage(cell.imageData) ? <img src={cell.imageData} alt={cell.imageAlt || 'صورة الفاتورة'} className="h-full w-full object-contain" /> : cell.value === '{{company.logo}}' ? (design.showLogo && design.logo ? <img src={design.logo} alt="Logo" className="h-full w-full object-contain" /> : null) : resolvedVal;
    return <div key={cell.id} style={boxStyle} className={`px-2 py-1 ${cell.value === '{{company.phone}}' ? 'whitespace-nowrap' : 'whitespace-normal break-words'}`}>{content}</div>;
  })}</div>{!hideSummary && invoice.adjustmentLines && invoice.adjustmentLines.length > 0 && (
    <div className="mt-3 rounded border border-black bg-slate-50 p-3 text-xs text-black" style={{ width: sheet.columnWidths.reduce((s, w) => s + w, 0) }}>
      <p className="font-bold border-b border-slate-300 pb-1 mb-1.5">
        {isRTL ? 'ملخص الاستبدالات والمرتجعات المرتبطة بالفاتورة' : 'Linked Exchanges & Returns'}
      </p>
      <div className="space-y-1">
        {invoice.adjustmentLines.map((adj, idx) => (
          <div key={idx} className="flex justify-between gap-3">
            <span>
              <strong>{adj.kind === 'exchange' ? (isRTL ? 'استبدال' : 'Exchange') : (isRTL ? 'مرتجع' : 'Return')} #{adj.ref}</strong>: {isRTL ? 'مرتجع:' : 'Returned:'} {adj.returnedSummary}
              {adj.replacementSummary ? ` ← ${isRTL ? 'بديل:' : 'New:'} ${adj.replacementSummary}` : ''}
            </span>
            <span dir="ltr" className="font-mono whitespace-nowrap">{formatMoney(adj.netDelta, currency)}</span>
          </div>
        ))}
      </div>
      <div className="mt-2 pt-1.5 border-t border-slate-400 flex justify-between font-bold">
        <span>{isRTL ? 'صافي الرصيد المستحق بعد التسوية' : 'Adjusted Balance Due'}</span>
        <span className="font-mono">{formatMoney(invoice.effectiveRemaining ?? invoice.netAmount ?? invoice.total, currency)}</span>
      </div>
    </div>
  )}</div>;
}
