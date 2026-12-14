// ============================================================
// Fatora ERP - طبقة التوافق وترقية واستيراد قوالب الفاتورة (P02 / T24)
// ------------------------------------------------------------
// تحلّل القوالب الجدولية القديمة وملفات Excel/PDF المستوردة على مسودة
// منفصلة دون المساس بالقالب النشط، وتنتج تقرير توافق مفصّل قبل أي تحويل،
// وتحتفظ بالأصل القديم داخل legacyBackup.
// ============================================================

import type {
  InvoiceDesign,
  InvoiceSpreadsheetLayout,
  UniversalCustomBlock,
} from '@/types';
import { isSafeInvoiceImageData } from './invoiceModel';
import {
  isValidHexColor,
  resolveUniversalConfig,
  sanitizeTemplateText,
  validateAndSanitizeInvoiceDesign,
} from './invoiceDesignSchema';
import {
  getInvoiceItemsPerPage,
  importInvoicePdfTemplate,
  importInvoiceSpreadsheetTemplateWithImages,
} from './invoiceSpreadsheetTemplate';

export interface LegacyCompatibilityReport {
  rowCount: number;
  columnCount: number;
  cellCount: number;
  mergedCellCount: number;
  imageCellCount: number;
  staticQrCount: number;
  itemSlotCount: number;
  mappedItems: string[];
  unmappedItems: string[];
  warnings: string[];
  recommendedMode: 'universal' | 'spreadsheet';
}

export interface StagedImportDraft {
  source: 'Excel' | 'PDF';
  fileName: string;
  fileSizeBytes: number;
  layout: InvoiceSpreadsheetLayout;
  mergedCellsCount: number;
  extractedImagesCount: number;
  warnings: string[];
  report: LegacyCompatibilityReport;
}

const KNOWN_PLACEHOLDERS = new Set([
  '{{company.name}}',
  '{{company.logo}}',
  '{{company.phone}}',
  '{{company.email}}',
  '{{company.address}}',
  '{{company.taxId}}',
  '{{invoice.number}}',
  '{{invoice.dateTime}}',
  '{{customer.name}}',
  '{{owner.name1}}',
  '{{owner.name2}}',
  '{{seller.name}}',
  '{{management.name}}',
  '{{invoice.subtotal}}',
  '{{invoice.discount}}',
  '{{invoice.tax}}',
  '{{invoice.total}}',
  '{{invoice.adjustments}}',
  '{{customer.balance}}',
  '{{invoice.paid}}',
  '{{invoice.net}}',
]);

/** Inspects a spreadsheet layout (legacy or imported) and reports what maps cleanly vs needs compatibility mode. */
export function analyzeLegacySpreadsheet(
  sheet: InvoiceSpreadsheetLayout,
  isRTL: boolean,
): LegacyCompatibilityReport {
  const rowCount = sheet.rowHeights.length;
  const columnCount = sheet.columnWidths.length;
  const cellCount = sheet.cells.length;
  const mergedCells = sheet.cells.filter(c => (c.rowSpan || 1) > 1 || (c.columnSpan || 1) > 1);
  const imageCells = sheet.cells.filter(c => isSafeInvoiceImageData(c.imageData) && !c.qrValue);
  const staticQrCells = sheet.cells.filter(c => Boolean(c.qrValue) && isSafeInvoiceImageData(c.imageData));
  const itemSlotCount = getInvoiceItemsPerPage(sheet);

  const mappedItems: string[] = [];
  const unmappedItems: string[] = [];
  const warnings: string[] = [];

  if (sheet.cells.some(c => c.value === '{{company.name}}')) {
    mappedItems.push(isRTL ? 'اسم المنشأة واللون الأساسي للرأس' : 'Company name and header accent color');
  }
  if (sheet.cells.some(c => c.value === '{{company.logo}}' || (c.row <= 4 && isSafeInvoiceImageData(c.imageData) && !c.qrValue))) {
    mappedItems.push(isRTL ? 'شعار المنشأة' : 'Company logo');
  }
  if (imageCells.length > 0) {
    mappedItems.push(
      isRTL
        ? `${imageCells.length} صورة مضمنة (تُحوّل إلى عناصر صور/ختم/توقيع)`
        : `${imageCells.length} embedded image(s) (mapped to image/stamp blocks)`,
    );
  }
  if (staticQrCells.length > 0) {
    mappedItems.push(
      isRTL
        ? `${staticQrCells.length} رمز QR ثابت (يُحفظ كعنصر QR ثابت مستقل عن رابط الفاتورة)`
        : `${staticQrCells.length} static QR code(s) (preserved separately from invoice PDF QR)`,
    );
  }
  if (itemSlotCount > 0) {
    mappedItems.push(
      isRTL
        ? `نطاق جدول الأصناف (${itemSlotCount} صفوف بيانات محددة)`
        : `Item table range (${itemSlotCount} mapped item rows)`,
    );
  } else {
    warnings.push(
      isRTL
        ? 'لا يحتوي القالب على نطاق صفوف أصناف مربوط بعد؛ استخدم مساعد تعيين نطاق الأصناف قبل الطباعة في وضع التوافق.'
        : 'No item rows are mapped yet; assign the item data range explicitly before printing in compatibility mode.',
    );
  }

  // Detect custom free-form merged grid cells beyond standard company header/logo/totals
  const complexMerges = mergedCells.filter(c =>
    c.value !== '{{company.name}}'
    && c.value !== '{{company.logo}}'
    && !c.value.startsWith('{{company.')
    && !c.imageData,
  );
  if (complexMerges.length > 0) {
    unmappedItems.push(
      isRTL
        ? `${complexMerges.length} خلية مدمجة حرة (توزيع شبكي مخصّص لا ينطبق حرفيًا على تخطيط A4 القياسي)`
        : `${complexMerges.length} custom merged grid cell(s) (exact grid geometry requires Compatibility Mode)`,
    );
  }

  // Detect non-standard static text cells that are not standard placeholders
  const customStaticTexts = sheet.cells.filter(c =>
    c.value.trim().length > 0
    && !c.value.startsWith('{{')
    && !KNOWN_PLACEHOLDERS.has(c.value)
    && !c.imageData,
  );
  if (customStaticTexts.length > 14) {
    unmappedItems.push(
      isRTL
        ? `تخطيط جدولي كثيف (${customStaticTexts.length} خلية نصية مخصّصة) — يُفضّل الاحتفاظ بوضع التوافق الجدولي للحفاظ على التموضع الدقيق.`
        : `Dense custom spreadsheet (${customStaticTexts.length} custom text cells) — Compatibility Mode recommended to preserve exact placement.`,
    );
  }

  if (columnCount > 6) {
    warnings.push(
      isRTL
        ? `القالب يحتوي على ${columnCount} أعمدة؛ تحقّق من عرض الورقة A4 في معاينة الطباعة.`
        : `Layout has ${columnCount} columns; verify A4 paper fit in print preview.`,
    );
  }

  const recommendedMode: 'universal' | 'spreadsheet' =
    complexMerges.length >= 2 || customStaticTexts.length > 14
      ? 'spreadsheet'
      : 'universal';

  return {
    rowCount,
    columnCount,
    cellCount,
    mergedCellCount: mergedCells.length,
    imageCellCount: imageCells.length,
    staticQrCount: staticQrCells.length,
    itemSlotCount,
    mappedItems,
    unmappedItems,
    warnings,
    recommendedMode,
  };
}

/**
 * Converts a legacy or imported spreadsheet layout into a Universal A4 draft
 * WITHOUT touching the active saved template, preserving the raw legacy sheet
 * inside `draft.legacyBackup` so nothing is ever lost.
 */
export function convertLegacySpreadsheetToUniversalDraft(
  currentDesign: InvoiceDesign,
  sheet: InvoiceSpreadsheetLayout,
  isRTL: boolean,
): { draft: InvoiceDesign; report: LegacyCompatibilityReport } {
  const report = analyzeLegacySpreadsheet(sheet, isRTL);
  const cloned = structuredClone(currentDesign);
  const universal = resolveUniversalConfig(cloned);

  // Preserve original untouched spreadsheet backup before first conversion
  if (!cloned.legacyBackup) {
    cloned.legacyBackup = {
      capturedAt: new Date().toISOString(),
      reason: 'pre_universal_conversion',
      renderer: 'spreadsheet',
      spreadsheet: structuredClone(sheet),
    };
  }

  // 1. Extract header accent color if customized on {{company.name}}
  const headerCell = sheet.cells.find(c => c.value === '{{company.name}}');
  const headerBg = headerCell?.style?.backgroundColor;
  if (isValidHexColor(headerBg) && headerBg.toUpperCase() !== '#4A86E8' && headerBg.toUpperCase() !== '#FFFFFF') {
    universal.colors.accentColor = headerBg;
    cloned.accentColor = headerBg;
  }

  // 2. Extract company logo cell image (if user placed an image in top rows or logo cell)
  let logoCellId: string | null = null;
  const logoCell = sheet.cells.find(
    c => (c.value === '{{company.logo}}' || (c.row <= 4 && c.column >= sheet.columnWidths.length - 2))
      && isSafeInvoiceImageData(c.imageData)
      && !c.qrValue,
  );
  if (logoCell?.imageData) {
    cloned.logo = logoCell.imageData;
    cloned.showLogo = true;
    universal.fields.storeLogo = { ...universal.fields.storeLogo, visible: true };
    logoCellId = logoCell.id;
  }

  // 3. Extract remaining embedded images (stamps/signatures) & static QR cells as Universal custom blocks
  const existingBlockIds = new Set(universal.blocks.map(b => b.id));
  const nextBlocks: UniversalCustomBlock[] = [...universal.blocks];
  let imgCounter = 1;
  let qrCounter = 1;

  for (const c of sheet.cells) {
    if (c.id === logoCellId) continue;
    if (c.qrValue && isSafeInvoiceImageData(c.imageData)) {
      const id = `legacy-qr-${c.row}-${c.column}`;
      if (!existingBlockIds.has(id)) {
        existingBlockIds.add(id);
        nextBlocks.push({
          id,
          kind: 'static_qr',
          zone: 'side_column',
          visible: true,
          width: 'full',
          labelAr: `رمز QR ثابت (${qrCounter})`,
          labelEn: `Static QR (${qrCounter})`,
          qrValue: sanitizeTemplateText(c.qrValue, 512),
          qrImageData: c.imageData,
          imageWidthPx: 84,
          imageHeightPx: 84,
          style: { align: 'center', paddingPx: 8 },
          rules: { pageVisibility: 'last' },
        });
        qrCounter += 1;
      }
      continue;
    }

    if (isSafeInvoiceImageData(c.imageData)) {
      const id = `legacy-img-${c.row}-${c.column}`;
      if (!existingBlockIds.has(id)) {
        existingBlockIds.add(id);
        const isLowerHalf = c.row >= Math.floor(sheet.rowHeights.length / 2);
        nextBlocks.push({
          id,
          kind: 'image',
          zone: isLowerHalf ? 'after_summary' : 'header',
          visible: true,
          width: 'half',
          labelAr: sanitizeTemplateText(c.imageAlt, 60) || `صورة / ختم مستورد (${imgCounter})`,
          labelEn: sanitizeTemplateText(c.imageAlt, 60) || `Imported Image / Stamp (${imgCounter})`,
          imageData: c.imageData,
          imageAlt: sanitizeTemplateText(c.imageAlt, 80) || 'Imported image',
          imageWidthPx: 120,
          imageHeightPx: 72,
          style: { align: c.style?.align === 'left' ? 'end' : c.style?.align === 'center' ? 'center' : 'start', paddingPx: 6 },
          rules: { pageVisibility: isLowerHalf ? 'last' : 'first' },
        });
        imgCounter += 1;
      }
    }
  }

  // 4. Preserve notable bottom-row custom footer notes if present
  const bottomNotes = sheet.cells
    .filter(c => c.row >= sheet.rowHeights.length - 3 && c.value.trim() && !c.value.startsWith('{{') && !c.imageData)
    .map(c => sanitizeTemplateText(c.value, 200))
    .filter(Boolean);
  if (bottomNotes.length > 0 && !cloned.footerTextAr && !cloned.footerTextEn) {
    cloned.footerTextAr = bottomNotes.join(' • ');
  }

  universal.blocks = nextBlocks;
  const candidate: InvoiceDesign = {
    ...cloned,
    renderer: 'universal',
    spreadsheet: structuredClone(sheet),
    universal,
  };
  const validated = validateAndSanitizeInvoiceDesign(candidate);
  return { draft: validated.design, report };
}

const MAX_EXCEL_BYTES = 10 * 1024 * 1024;
const MAX_PDF_BYTES = 15 * 1024 * 1024;

/**
 * Safely imports an uploaded Excel (.xlsx/.xls) or text PDF (.pdf) file into a
 * staged preview draft without altering the active template or current draft.
 */
export async function stageImportedTemplateFile(
  file: File,
  isRTL: boolean,
): Promise<StagedImportDraft> {
  if (!file || file.size === 0) {
    throw new Error(isRTL ? 'الملف المختار فارغ ولا يمكن استيراده.' : 'Selected file is empty and cannot be imported.');
  }

  const lower = file.name.toLowerCase();
  const isExcel = lower.endsWith('.xlsx') || lower.endsWith('.xls')
    || file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    || file.type === 'application/vnd.ms-excel';
  const isPdf = lower.endsWith('.pdf') || file.type === 'application/pdf';

  if (!isExcel && !isPdf) {
    throw new Error(
      isRTL
        ? 'صيغة الملف غير مدعومة. اختر ملف Excel (.xlsx / .xls) أو ملف PDF نصي فقط.'
        : 'Unsupported file format. Please choose an Excel (.xlsx / .xls) or text PDF file.',
    );
  }

  if (isExcel) {
    if (file.size > MAX_EXCEL_BYTES) {
      throw new Error(isRTL ? 'ملف Excel كبير جدًا. الحد الأقصى 10 ميجابايت.' : 'Excel file is too large (max 10 MB).');
    }
    const buffer = await file.arrayBuffer();
    const res = await importInvoiceSpreadsheetTemplateWithImages(buffer);
    const report = analyzeLegacySpreadsheet(res.layout, isRTL);
    return {
      source: 'Excel',
      fileName: file.name,
      fileSizeBytes: file.size,
      layout: res.layout,
      mergedCellsCount: res.mergedCellsCount,
      extractedImagesCount: res.extractedImagesCount,
      warnings: [...res.warnings, ...report.warnings],
      report,
    };
  }

  if (file.size > MAX_PDF_BYTES) {
    throw new Error(isRTL ? 'ملف PDF كبير جدًا. الحد الأقصى 15 ميجابايت.' : 'PDF file is too large (max 15 MB).');
  }
  const buffer = await file.arrayBuffer();
  const layout = await importInvoicePdfTemplate(buffer);
  const report = analyzeLegacySpreadsheet(layout, isRTL);
  const pdfWarnings = [
    isRTL
      ? 'تم استخراج النصوص والمواضع التقريبية من الصفحة الأولى محليًا دون رفع الملف. ملفات PDF الممسوحة كصور لا تُحوّل تلقائيًا إلى نصوص.'
      : 'Extracted editable text and approximate positions locally from page 1 without uploading. Scanned image-only PDFs are not auto-editable.',
    ...report.warnings,
  ];
  return {
    source: 'PDF',
    fileName: file.name,
    fileSizeBytes: file.size,
    layout,
    mergedCellsCount: report.mergedCellCount,
    extractedImagesCount: 0,
    warnings: pdfWarnings,
    report,
  };
}
