import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { sameContent } from '@/db/syncLedger';
import type { InvoiceDesign, InvoiceSheetCell, InvoiceSheetCellStyle, InvoiceSpreadsheetLayout } from '@/types';

const id = (row: number, column: number) => `${row}:${column}`;
const cell = (row: number, column: number, value: string, columnSpan = 1, rowSpan = 1, style: InvoiceSheetCellStyle = {}) => ({ id: id(row, column), row, column, value, columnSpan, rowSpan, style });

/** A cell-for-cell HTML layout of the approved workbook: شكل الفواتير.xlsx. */
export function createInvoiceSpreadsheetTemplate(): InvoiceSpreadsheetLayout {
  const border = { border: true };
  const label = { ...border, bold: true };
  const input = { ...border };
  const totalLabel = { ...border, backgroundColor: '#434343', color: '#ffffff', fontSize: 11, align: 'right' as const };
  const itemHeading = { ...border, backgroundColor: '#000000', color: '#ffffff', fontSize: 12, align: 'center' as const };

  return {
    // Workbook columns B:F.  The center gutter (D) is wide enough for qty and footer contact alignment.
    columnWidths: [116, 118, 52, 114, 112],
    // Workbook rows 1:35.  The blue title and logo are merged across rows 3:5.
    rowHeights: [12, 12, 32, 32, 32, 14, 26, 26, 26, 26, 26, 28, ...Array(15).fill(23), 27, 27, 27, 27, 27, 14, 28, 28],
    cells: [
      cell(2, 0, '{{company.name}}', 4, 3, { ...border, backgroundColor: '#4A86E8', color: '#ffffff', fontSize: 30, align: 'center' }),
      cell(2, 4, '{{company.logo}}', 1, 3, { ...border, bold: true, fontSize: 24, align: 'center' }),

      cell(6, 0, 'رقم هاتف الشركة', 1, 1, label), cell(6, 1, '{{company.phone}}', 1, 1, input), cell(6, 3, 'التاريخ والوقت', 1, 1, { ...label, fontSize: 10 }), cell(6, 4, '{{invoice.dateTime}}', 1, 1, input),
      cell(7, 0, 'الرقم الضريبي', 1, 1, label), cell(7, 1, '{{company.taxId}}', 1, 1, input), cell(7, 3, 'رقم الفاتورة:', 1, 1, { ...label, fontSize: 10 }), cell(7, 4, '{{invoice.number}}', 1, 1, input),
      cell(8, 0, 'اسم يحدده المالك', 1, 1, label), cell(8, 1, '{{owner.name1}}', 1, 1, input), cell(8, 3, 'البائع:', 1, 1, { ...label, fontSize: 10 }), cell(8, 4, '{{seller.name}}', 1, 1, input),
      cell(9, 0, 'اسم يحدده المالك', 1, 1, label), cell(9, 1, '{{owner.name2}}', 1, 1, input), cell(9, 3, 'الإدارة:', 1, 1, { ...label, fontSize: 10 }), cell(9, 4, '{{management.name}}', 1, 1, input),
      cell(10, 0, 'اسم العميل', 1, 1, label), cell(10, 1, '{{customer.name}}', 1, 1, input), cell(10, 3, 'العميل:', 1, 1, { ...label, fontSize: 10 }), cell(10, 4, '{{customer.name}}', 1, 1, input),

      cell(11, 0, 'كود المنتج', 1, 1, itemHeading), cell(11, 1, 'اسم المنتج', 1, 1, itemHeading), cell(11, 2, 'الكمية', 1, 1, itemHeading), cell(11, 3, 'السعر', 1, 1, itemHeading), cell(11, 4, 'الإجمالي', 1, 1, itemHeading),
      // 15 individual item rows — each row has 5 cells that get filled dynamically
      ...Array.from({ length: 15 }, (_, i) => [
        cell(12 + i, 0, `{{item.${i}.code}}`, 1, 1, input),
        cell(12 + i, 1, `{{item.${i}.name}}`, 1, 1, input),
        cell(12 + i, 2, `{{item.${i}.qty}}`, 1, 1, { ...input, align: 'center' as const }),
        cell(12 + i, 3, `{{item.${i}.price}}`, 1, 1, { ...input, align: 'center' as const }),
        cell(12 + i, 4, `{{item.${i}.total}}`, 1, 1, { ...input, align: 'center' as const }),
      ]).flat(),

      cell(27, 0, '{{invoice.total}}', 1, 1, input), cell(27, 1, 'الإجمالي Total', 2, 1, totalLabel),
      cell(28, 0, '{{invoice.tax}}', 1, 1, input), cell(28, 1, 'ضريبة القيمة المضافة VAT', 2, 1, totalLabel),
      cell(29, 0, '{{customer.balance}}', 1, 1, input), cell(29, 1, 'حساب سابق', 2, 1, totalLabel),
      cell(30, 0, '{{invoice.paid}}', 1, 1, input), cell(30, 1, 'تحت الحساب', 2, 1, totalLabel),
      cell(31, 0, '{{invoice.net}}', 1, 1, input), cell(31, 1, 'الصافي Net', 2, 1, totalLabel),

      cell(33, 0, '{{company.email}}', 2, 1, { ...border, fontSize: 12, align: 'center' }), cell(33, 2, '{{company.phone}}', 3, 1, { ...border, fontSize: 12, align: 'center' }),
      cell(34, 0, '{{company.address}}', 5, 1, { ...border, fontSize: 12, align: 'center' }),
    ],
  };
}

const MAX_IMPORTED_COLUMNS = 30;
const MAX_IMPORTED_ROWS = 120;
const DEFAULT_COLUMN_WIDTH = 120;
const DEFAULT_ROW_HEIGHT = 24;
const MAX_PDF_BYTES = 15 * 1024 * 1024;
const MAX_EXCEL_TEMPLATE_BYTES = 10 * 1024 * 1024;

export interface PdfTextPosition {
  text: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function excelColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const hex = value.replace(/^#/, '').replace(/^[A-Fa-f0-9]{2}(?=[A-Fa-f0-9]{6}$)/, '');
  return /^[A-Fa-f0-9]{6}$/.test(hex) ? `#${hex.toUpperCase()}` : undefined;
}

/** Validates a model response before it can become a persisted printable layout. */
export function parseAiInvoiceSpreadsheetTemplate(response: string): InvoiceSpreadsheetLayout {
  if (response.length > 256 * 1024) throw new Error('استجابة الذكاء الاصطناعي كبيرة جدًا.');
  const json = response.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let candidate: unknown;
  try { candidate = JSON.parse(json); } catch { throw new Error('لم يُرجع الذكاء الاصطناعي تخطيط JSON صالحًا.'); }
  const layout = candidate && typeof candidate === 'object' && 'layout' in candidate && (candidate as { layout?: unknown }).layout
    ? (candidate as { layout: unknown }).layout
    : candidate;
  if (!layout || typeof layout !== 'object') throw new Error('لا يحتوي الرد على تخطيط فاتورة صالح.');
  const source = layout as { columnWidths?: unknown; rowHeights?: unknown; cells?: unknown };
  if (!Array.isArray(source.columnWidths) || !Array.isArray(source.rowHeights) || !Array.isArray(source.cells)) {
    throw new Error('تخطيط الذكاء الاصطناعي ينقصه صفوف أو أعمدة أو خلايا.');
  }
  const columnWidths = source.columnWidths.slice(0, MAX_IMPORTED_COLUMNS).map(width => clamp(Number(width), 30, 600, DEFAULT_COLUMN_WIDTH));
  const rowHeights = source.rowHeights.slice(0, MAX_IMPORTED_ROWS).map(height => clamp(Number(height), 12, 360, DEFAULT_ROW_HEIGHT));
  if (columnWidths.length === 0 || rowHeights.length === 0) throw new Error('تخطيط الذكاء الاصطناعي فارغ.');
  const cells: InvoiceSheetCell[] = [];
  const occupied = new Set<string>();
  for (const raw of source.cells.slice(0, MAX_IMPORTED_COLUMNS * MAX_IMPORTED_ROWS)) {
    if (!raw || typeof raw !== 'object') continue;
    const value = (raw as { value?: unknown }).value;
    const row = Math.floor(Number((raw as { row?: unknown }).row));
    const column = Math.floor(Number((raw as { column?: unknown }).column));
    if (!Number.isInteger(row) || !Number.isInteger(column) || row < 0 || column < 0 || row >= rowHeights.length || column >= columnWidths.length || typeof value !== 'string') continue;
    const rowSpan = Math.min(rowHeights.length - row, clamp(Number((raw as { rowSpan?: unknown }).rowSpan), 1, rowHeights.length, 1));
    const columnSpan = Math.min(columnWidths.length - column, clamp(Number((raw as { columnSpan?: unknown }).columnSpan), 1, columnWidths.length, 1));
    const covered = Array.from({ length: rowSpan }, (_, rowOffset) => Array.from({ length: columnSpan }, (_, columnOffset) => id(row + rowOffset, column + columnOffset))).flat();
    if (covered.some(position => occupied.has(position))) continue;
    const rawStyle = (raw as { style?: unknown }).style;
    const sourceStyle = rawStyle && typeof rawStyle === 'object' ? rawStyle as Record<string, unknown> : {};
    const color = excelColor(sourceStyle.color);
    const backgroundColor = excelColor(sourceStyle.backgroundColor);
    const align = sourceStyle.align;
    const verticalAlign = sourceStyle.verticalAlign;
    const borderStyle = sourceStyle.borderStyle;
    const style: InvoiceSheetCellStyle = {
      bold: sourceStyle.bold === true || undefined,
      italic: sourceStyle.italic === true || undefined,
      fontFamily: typeof sourceStyle.fontFamily === 'string' ? sourceStyle.fontFamily.slice(0, 100) : undefined,
      fontSize: clamp(Number(sourceStyle.fontSize), 8, 72, 13),
      color,
      backgroundColor,
      align: align === 'left' || align === 'center' || align === 'right' ? align : undefined,
      verticalAlign: verticalAlign === 'top' || verticalAlign === 'middle' || verticalAlign === 'bottom' ? verticalAlign : undefined,
      border: sourceStyle.border === true || undefined,
      borderWidth: sourceStyle.border === true ? clamp(Number(sourceStyle.borderWidth), 1, 5, 1) : undefined,
      borderStyle: borderStyle === 'solid' || borderStyle === 'dashed' || borderStyle === 'dotted' ? borderStyle : undefined,
    };
    cells.push({ id: id(row, column), row, column, value: value.slice(0, 1000), rowSpan, columnSpan, style });
    covered.forEach(position => occupied.add(position));
  }
  if (cells.length === 0) throw new Error('لم يستخرج الذكاء الاصطناعي أي خلية قابلة للتحرير.');
  return { columnWidths, rowHeights, cells };
}

/**
 * Converts the visible first worksheet of an uploaded Excel file to the invoice
 * canvas. Formulae are imported as their last calculated display value: an
 * invoice layout must never execute spreadsheet formulae inside the app.
 */
export function importInvoiceSpreadsheetTemplate(data: ArrayBuffer): InvoiceSpreadsheetLayout {
  if (data.byteLength > MAX_EXCEL_TEMPLATE_BYTES) throw new Error('ملف Excel كبير جدًا. الحد الأقصى 10 ميجابايت.');
  const workbook = XLSX.read(data, { type: 'array', cellStyles: true, cellNF: true, cellFormula: false, cellHTML: false, bookVBA: false, WTF: false });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) throw new Error('لا توجد ورقة عمل في ملف Excel.');
  const worksheet = workbook.Sheets[sheetName];
  const ref = worksheet['!ref'];
  if (!ref) throw new Error('ورقة Excel فارغة.');

  const range = XLSX.utils.decode_range(ref);
  const columnCount = range.e.c - range.s.c + 1;
  const rowCount = range.e.r - range.s.r + 1;
  if (columnCount > MAX_IMPORTED_COLUMNS || rowCount > MAX_IMPORTED_ROWS) {
    throw new Error(`القالب كبير جدًا. الحد الأقصى ${MAX_IMPORTED_COLUMNS} عمودًا و${MAX_IMPORTED_ROWS} صفًا.`);
  }

  const merges = worksheet['!merges'] || [];
  const covered = new Set<string>();
  const mergeOrigins = new Map<string, { rowSpan: number; columnSpan: number }>();
  for (const merge of merges) {
    if (merge.s.r < range.s.r || merge.s.c < range.s.c || merge.e.r > range.e.r || merge.e.c > range.e.c) continue;
    const origin = `${merge.s.r - range.s.r}:${merge.s.c - range.s.c}`;
    mergeOrigins.set(origin, { rowSpan: merge.e.r - merge.s.r + 1, columnSpan: merge.e.c - merge.s.c + 1 });
    for (let row = merge.s.r; row <= merge.e.r; row += 1) {
      for (let column = merge.s.c; column <= merge.e.c; column += 1) {
        if (row !== merge.s.r || column !== merge.s.c) covered.add(`${row - range.s.r}:${column - range.s.c}`);
      }
    }
  }

  const columnWidths = Array.from({ length: columnCount }, (_, index) => {
    const column = worksheet['!cols']?.[range.s.c + index] as (XLSX.ColInfo & { wpt?: number }) | undefined;
    const width = column?.wpx ?? (column?.wpt ? column.wpt * 96 / 72 : undefined) ?? (column?.wch ? column.wch * 7 + 12 : undefined);
    return clamp(width ?? DEFAULT_COLUMN_WIDTH, 48, 600, DEFAULT_COLUMN_WIDTH);
  });
  const rowHeights = Array.from({ length: rowCount }, (_, index) => {
    const row = worksheet['!rows']?.[range.s.r + index];
    return clamp(row?.hpx ?? (row?.hpt ? row.hpt * 96 / 72 : DEFAULT_ROW_HEIGHT), 16, 400, DEFAULT_ROW_HEIGHT);
  });

  const cells = [];
  for (let row = range.s.r; row <= range.e.r; row += 1) {
    for (let column = range.s.c; column <= range.e.c; column += 1) {
      const localRow = row - range.s.r;
      const localColumn = column - range.s.c;
      const localId = `${localRow}:${localColumn}`;
      if (covered.has(localId)) continue;
      const source = worksheet[XLSX.utils.encode_cell({ r: row, c: column })];
      const merge = mergeOrigins.get(localId);
      if (!source && !merge) continue;
      const sourceStyle = source?.s as { font?: { bold?: boolean; italic?: boolean; name?: string; sz?: number; color?: { rgb?: string } }; fill?: { fgColor?: { rgb?: string } }; alignment?: { horizontal?: string; vertical?: string }; border?: unknown } | undefined;
      const align = sourceStyle?.alignment?.horizontal;
      const verticalAlign = sourceStyle?.alignment?.vertical;
      const style: InvoiceSheetCellStyle = {
        bold: sourceStyle?.font?.bold || undefined,
        italic: sourceStyle?.font?.italic || undefined,
        fontFamily: sourceStyle?.font?.name || undefined,
        fontSize: sourceStyle?.font?.sz ? clamp(sourceStyle.font.sz, 8, 72, 13) : undefined,
        color: excelColor(sourceStyle?.font?.color?.rgb),
        backgroundColor: excelColor(sourceStyle?.fill?.fgColor?.rgb),
        align: align === 'left' || align === 'center' || align === 'right' ? align : undefined,
        verticalAlign: verticalAlign === 'top' || verticalAlign === 'center' ? (verticalAlign === 'center' ? 'middle' : 'top') : verticalAlign === 'bottom' ? 'bottom' : undefined,
        border: sourceStyle?.border ? true : undefined,
      };
      cells.push({
        id: localId,
        row: localRow,
        column: localColumn,
        value: source ? XLSX.utils.format_cell(source) : '',
        ...(merge || {}),
        ...(Object.values(style).some(Boolean) ? { style } : {}),
      });
    }
  }

  if (cells.length === 0) throw new Error('لم نعثر على أي محتوى قابل للاستيراد في ورقة Excel.');
  return { columnWidths, rowHeights, cells };
}

export interface ImportedExcelResult {
  layout: InvoiceSpreadsheetLayout;
  mergedCellsCount: number;
  extractedImagesCount: number;
  warnings: string[];
}

const MAX_EMBEDDED_EXCEL_IMAGES = 8;
const MAX_EMBEDDED_IMAGE_BYTES = 1024 * 1024;

function detectImageMime(bytes: Uint8Array, fileName: string): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
    return 'image/jpeg';
  }
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp';
  }
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return null;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Imports an Excel workbook including merged cells AND embedded PNG/JPEG/WebP images
 * anchored in `xl/drawings/*.xml` + `xl/media/*` (for .xlsx ZIP packages).
 * Never executes formulae and enforces strict image MIME & byte limits.
 */
export async function importInvoiceSpreadsheetTemplateWithImages(data: ArrayBuffer): Promise<ImportedExcelResult> {
  if (data.byteLength === 0) throw new Error('ملف Excel فارغ.');
  if (data.byteLength > MAX_EXCEL_TEMPLATE_BYTES) throw new Error('ملف Excel كبير جدًا. الحد الأقصى 10 ميجابايت.');

  const workbook = XLSX.read(data, { type: 'array', cellStyles: true, cellNF: true, cellFormula: false, cellHTML: false, bookVBA: false, WTF: false });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) throw new Error('لا توجد ورقة عمل في ملف Excel.');
  const worksheet = workbook.Sheets[sheetName];
  const ref = worksheet['!ref'];
  const range = ref ? XLSX.utils.decode_range(ref) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
  const layout = importInvoiceSpreadsheetTemplate(data);
  const mergedCellsCount = (worksheet['!merges'] || []).length;
  const warnings: string[] = [];
  let extractedImagesCount = 0;

  // Attempt safe extraction of embedded images from OOXML (.xlsx) archives
  try {
    const zip = await JSZip.loadAsync(data);
    const drawingFiles = Object.keys(zip.files).filter(name => /^xl\/drawings\/drawing\d+\.xml$/i.test(name)).sort();
    const mediaFiles = Object.keys(zip.files).filter(name => /^xl\/media\//i.test(name) && !zip.files[name].dir);

    if (drawingFiles.length > 0 && mediaFiles.length > 0) {
      const drawingPath = drawingFiles[0];
      const drawingXml = await zip.files[drawingPath].async('string');
      const relsPath = drawingPath.replace('xl/drawings/', 'xl/drawings/_rels/') + '.rels';
      const relsXml = zip.files[relsPath] ? await zip.files[relsPath].async('string') : '';

      const relMap = new Map<string, string>();
      const relRegex = /<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"/gi;
      let relMatch: RegExpExecArray | null;
      while ((relMatch = relRegex.exec(relsXml)) !== null) {
        const target = relMatch[2].replace(/^\.\.\//, 'xl/').replace(/^\/+/, '');
        relMap.set(relMatch[1], target.startsWith('xl/') ? target : `xl/drawings/${target}`);
      }

      const anchorRegex = /<(?:xdr:)?(?:twoCellAnchor|oneCellAnchor)\b[\s\S]*?<\/(?:xdr:)?(?:twoCellAnchor|oneCellAnchor)>/gi;
      let anchorMatch: RegExpExecArray | null;
      const cells = [...layout.cells];
      const columnWidths = [...layout.columnWidths];
      const rowHeights = [...layout.rowHeights];

      while ((anchorMatch = anchorRegex.exec(drawingXml)) !== null) {
        if (extractedImagesCount >= MAX_EMBEDDED_EXCEL_IMAGES) {
          warnings.push(`تم استيراد أول ${MAX_EMBEDDED_EXCEL_IMAGES} صور فقط من ملف Excel للحد من حجم القالب.`);
          break;
        }
        const block = anchorMatch[0];
        const fromColMatch = /<(?:xdr:)?from>[\s\S]*?<(?:xdr:)?col>(\d+)<\/(?:xdr:)?col>/i.exec(block);
        const fromRowMatch = /<(?:xdr:)?from>[\s\S]*?<(?:xdr:)?row>(\d+)<\/(?:xdr:)?row>/i.exec(block);
        const toColMatch = /<(?:xdr:)?to>[\s\S]*?<(?:xdr:)?col>(\d+)<\/(?:xdr:)?col>/i.exec(block);
        const toRowMatch = /<(?:xdr:)?to>[\s\S]*?<(?:xdr:)?row>(\d+)<\/(?:xdr:)?row>/i.exec(block);
        const embedMatch = /r:embed="([^"]+)"/i.exec(block);
        if (!fromColMatch || !fromRowMatch || !embedMatch) continue;

        const targetPath = relMap.get(embedMatch[1]);
        if (!targetPath) continue;
        const mediaEntry = zip.files[targetPath];
        if (!mediaEntry) continue;

        const rawBytes = await mediaEntry.async('uint8array');
        if (rawBytes.byteLength === 0 || rawBytes.byteLength > MAX_EMBEDDED_IMAGE_BYTES) {
          warnings.push(`تم تجاهل صورة مضمنة (${targetPath.split('/').pop()}) لأنها تتجاوز 1 ميجابايت.`);
          continue;
        }
        const mime = detectImageMime(rawBytes, targetPath);
        if (!mime) {
          warnings.push(`تم تجاهل صورة غير مدعومة (${targetPath.split('/').pop()}). يُسمح فقط بـ PNG/JPG/WebP.`);
          continue;
        }

        const localRow = Math.max(0, Math.min(MAX_IMPORTED_ROWS - 1, Number(fromRowMatch[1]) - range.s.r));
        const localCol = Math.max(0, Math.min(MAX_IMPORTED_COLUMNS - 1, Number(fromColMatch[1]) - range.s.c));
        while (rowHeights.length <= localRow) rowHeights.push(DEFAULT_ROW_HEIGHT);
        while (columnWidths.length <= localCol) columnWidths.push(DEFAULT_COLUMN_WIDTH);

        const toRow = toRowMatch ? Math.max(localRow, Math.min(rowHeights.length - 1, Number(toRowMatch[1]) - range.s.r)) : localRow;
        const toCol = toColMatch ? Math.max(localCol, Math.min(columnWidths.length - 1, Number(toColMatch[1]) - range.s.c)) : localCol;
        const rowSpan = Math.max(1, Math.min(rowHeights.length - localRow, toRow - localRow + 1));
        const columnSpan = Math.max(1, Math.min(columnWidths.length - localCol, toCol - localCol + 1));
        const dataUrl = `data:${mime};base64,${uint8ToBase64(rawBytes)}`;
        const imageAlt = targetPath.split('/').pop()?.slice(0, 80) || `Excel Image ${extractedImagesCount + 1}`;
        const cellKey = id(localRow, localCol);
        const existingIdx = cells.findIndex(c => c.row === localRow && c.column === localCol);
        if (existingIdx >= 0) {
          cells[existingIdx] = {
            ...cells[existingIdx],
            imageData: dataUrl,
            imageAlt,
            rowSpan: Math.max(cells[existingIdx].rowSpan || 1, rowSpan),
            columnSpan: Math.max(cells[existingIdx].columnSpan || 1, columnSpan),
          };
        } else {
          cells.push({
            id: cellKey,
            row: localRow,
            column: localCol,
            value: '',
            imageData: dataUrl,
            imageAlt,
            rowSpan,
            columnSpan,
          });
        }
        extractedImagesCount += 1;
      }

      if (extractedImagesCount > 0) {
        return {
          layout: { columnWidths, rowHeights, cells },
          mergedCellsCount,
          extractedImagesCount,
          warnings,
        };
      }
    }
  } catch {
    // Non-ZIP legacy .xls workbooks simply proceed with cell/merge import
  }

  return { layout, mergedCellsCount, extractedImagesCount, warnings };
}

/**
 * Turns positioned PDF text into a first editable layout draft. It deliberately
 * does not execute PDF actions or upload the document: scans and decorative
 * images still need an explicit OCR/Vision workflow to become editable.
 */
export function createInvoiceSpreadsheetFromPdfText(sourceItems: PdfTextPosition[], pageWidth: number, pageHeight: number): InvoiceSpreadsheetLayout {
  if (!Number.isFinite(pageWidth) || pageWidth <= 0 || !Number.isFinite(pageHeight) || pageHeight <= 0) {
    throw new Error('تعذر قراءة مقاسات صفحة PDF.');
  }
  const items = sourceItems
    .map(item => ({ ...item, text: item.text.trim() }))
    .filter(item => item.text && Number.isFinite(item.x) && Number.isFinite(item.y));
  if (items.length === 0) throw new Error('لم نعثر على نص قابل للتحرير في الصفحة الأولى من PDF. إذا كان الملف صورة ممسوحة، استخدم مسار OCR/AI لاحقًا.');

  const ordered = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Array<{ y: number; items: PdfTextPosition[] }> = [];
  for (const item of ordered) {
    const tolerance = Math.max(6, (item.height || 12) * 0.6);
    const line = lines.find(candidate => Math.abs(candidate.y - item.y) <= tolerance);
    if (line) line.items.push(item);
    else lines.push({ y: item.y, items: [item] });
  }
  if (lines.length > MAX_IMPORTED_ROWS) throw new Error(`تحتوي الصفحة على أكثر من ${MAX_IMPORTED_ROWS} سطرًا قابلًا للتحرير.`);

  const xPositions = [...new Set(items.map(item => Math.round(item.x)))].sort((a, b) => a - b);
  const rawColumns: number[][] = [];
  for (const x of xPositions) {
    const last = rawColumns[rawColumns.length - 1];
    if (last && x - last[last.length - 1] <= 28) last.push(x);
    else rawColumns.push([x]);
  }
  // PDF text can have a different x coordinate for every word. Compress it to
  // a usable maximum while preserving relative left-to-right position.
  const groupSize = Math.max(1, Math.ceil(rawColumns.length / 12));
  const columns = Array.from({ length: Math.ceil(rawColumns.length / groupSize) }, (_, index) => {
    const positions = rawColumns.slice(index * groupSize, (index + 1) * groupSize).flat();
    return positions.reduce((sum, value) => sum + value, 0) / positions.length;
  });
  const columnWidths = columns.map((x, index) => {
    const next = columns[index + 1] ?? pageWidth;
    return clamp((next - x) || pageWidth / columns.length, 72, 420, 120);
  });

  const cellsByPosition = new Map<string, InvoiceSheetCell>();
  const rowHeights = lines.map((line, index) => {
    const nextY = lines[index + 1]?.y ?? 0;
    return clamp(Math.abs(line.y - nextY) || 24, 20, 160, 24);
  });
  lines.forEach((line, row) => {
    line.items.sort((a, b) => a.x - b.x).forEach(item => {
      const column = Math.min(columns.length - 1, Math.max(0, columns.reduce((nearest, x, index) => Math.abs(x - item.x) < Math.abs(columns[nearest] - item.x) ? index : nearest, 0)));
      const key = id(row, column);
      const previous = cellsByPosition.get(key);
      cellsByPosition.set(key, previous ? { ...previous, value: `${previous.value} ${item.text}` } : { id: key, row, column, value: item.text, rowSpan: 1, columnSpan: 1, style: { fontSize: clamp((item.height || 12) * 0.9, 8, 36, 13) } });
    });
  });

  return { columnWidths, rowHeights, cells: [...cellsByPosition.values()] };
}

export async function importInvoicePdfTemplate(data: ArrayBuffer): Promise<InvoiceSpreadsheetLayout> {
  if (data.byteLength === 0) throw new Error('ملف PDF فارغ.');
  if (data.byteLength > MAX_PDF_BYTES) throw new Error('ملف PDF كبير جدًا. الحد الأقصى 15 ميجابايت.');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc ||= new URL('pdfjs-dist/legacy/build/pdf.worker.mjs', import.meta.url).toString();
  const document = await pdfjs.getDocument({ data: new Uint8Array(data), useSystemFonts: true }).promise;
  try {
    if (document.numPages < 1) throw new Error('ملف PDF لا يحتوي على صفحات.');
    const page = await document.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const positions: PdfTextPosition[] = content.items.flatMap((item: unknown) => {
      const candidate = item as { str?: unknown; transform?: unknown; width?: unknown; height?: unknown };
      const transform = Array.isArray(candidate.transform) ? candidate.transform : [];
      return typeof candidate.str === 'string' && Number.isFinite(transform[4]) && Number.isFinite(transform[5])
        ? [{ text: candidate.str, x: Number(transform[4]), y: Number(transform[5]), width: Number(candidate.width) || undefined, height: Math.abs(Number(candidate.height)) || undefined }]
        : [];
    });
    return createInvoiceSpreadsheetFromPdfText(positions, viewport.width, viewport.height);
  } finally {
    await document.destroy();
  }
}

/**
 * Resolves a stored spreadsheet layout safely without silently discarding
 * user customizations. Handle incomplete legacy backups and old item tokens
 * separately from choosing the active renderer during data migration.
 */
export function resolveInvoiceSpreadsheetTemplate(sheet?: InvoiceSpreadsheetLayout): InvoiceSpreadsheetLayout {
  if (!sheet || !Array.isArray(sheet.columnWidths) || !Array.isArray(sheet.rowHeights) || !Array.isArray(sheet.cells)
    || sheet.columnWidths.length === 0 || sheet.rowHeights.length === 0 || sheet.cells.length === 0
    || sheet.columnWidths.length > MAX_IMPORTED_COLUMNS || sheet.rowHeights.length > MAX_IMPORTED_ROWS) {
    return createInvoiceSpreadsheetTemplate();
  }
  // P02 fix: if an older template contains {{items.table}}, preserve any custom cells/images
  // by expanding {{items.table}} in-place on a cloned copy instead of wiping the sheet.
  const oldItemsCell = sheet.cells.find(cell => cell.value === '{{items.table}}');
  if (oldItemsCell) {
    const hasCustomContent = sheet.cells.some(c =>
      c.id !== oldItemsCell.id && (Boolean(c.imageData) || (c.value && !c.value.startsWith('{{'))),
    );
    if (!hasCustomContent) {
      return createInvoiceSpreadsheetTemplate();
    }
    const startRow = oldItemsCell.row;
    const spanRows = Math.max(1, Math.min(15, oldItemsCell.rowSpan || 5));
    const startCol = oldItemsCell.column;
    const fields = ['code', 'name', 'qty', 'price', 'total'] as const;
    const expanded: InvoiceSheetCell[] = [];
    for (let r = 0; r < spanRows; r += 1) {
      for (let f = 0; f < fields.length; f += 1) {
        const col = startCol + f;
        if (col >= sheet.columnWidths.length) continue;
        expanded.push({
          id: id(startRow + r, col),
          row: startRow + r,
          column: col,
          value: `{{item.${r}.${fields[f]}}}`,
          rowSpan: 1,
          columnSpan: 1,
          style: oldItemsCell.style ? { ...oldItemsCell.style } : { border: true },
        });
      }
    }
    return {
      columnWidths: [...sheet.columnWidths],
      rowHeights: [...sheet.rowHeights],
      cells: [...sheet.cells.filter(c => c.id !== oldItemsCell.id), ...expanded],
    };
  }
  // A partial legacy backup can contain just the footer phone and optional
  // logo. Preserve any additional cells instead of rebuilding the sheet.
  const isLegacyStub =
    sheet.rowHeights.length === 33
    && sheet.columnWidths.length === 5
    && sheet.cells.length <= 2
    && sheet.cells.some(c => c.row === 32 && c.column === 2 && c.value === '{{company.phone}}')
    && sheet.cells.every(c => !c.qrValue && !c.style && (
      (c.row === 32 && c.column === 2 && c.value === '{{company.phone}}' && !c.imageData && (c.columnSpan || 1) === 1)
      || (c.row === 2 && c.column === 4 && (c.value === '{{company.logo}}' || (c.value === '' && c.imageData)))
    ));
  if (isLegacyStub) {
    const upgraded = createInvoiceSpreadsheetTemplate();
    const oldLogoCell = sheet.cells.find(c => c.value === '{{company.logo}}' || (c.row === 2 && c.column === 4));
    if (oldLogoCell?.imageData) {
      upgraded.cells = upgraded.cells.map(c =>
        c.row === 2 && c.column === 4
          ? { ...c, value: oldLogoCell.value, imageData: oldLogoCell.imageData, imageAlt: oldLogoCell.imageAlt }
          : c,
      );
    }
    return upgraded;
  }
  return sheet;
}

/**
 * Converts a user-selected rectangular data area to live invoice item fields.
 * This is deliberately explicit: importing a visual Excel/PDF template must
 * never guess which text is an item table and silently overwrite it.
 */
export function mapInvoiceItemRange(
  sheet: InvoiceSpreadsheetLayout,
  selection: { startRow: number; endRow: number; startColumn: number; endColumn: number },
): InvoiceSpreadsheetLayout {
  const startRow = Math.max(0, Math.min(selection.startRow, selection.endRow));
  const endRow = Math.min(sheet.rowHeights.length - 1, Math.max(selection.startRow, selection.endRow));
  const startColumn = Math.max(0, Math.min(selection.startColumn, selection.endColumn));
  const endColumn = Math.min(sheet.columnWidths.length - 1, Math.max(selection.startColumn, selection.endColumn));
  if (endRow < startRow || endColumn - startColumn + 1 < 5) {
    throw new Error('حدد صفًا واحدًا على الأقل وخمسة أعمدة لجدول الأصناف.');
  }

  const overlapsSelection = (cell: InvoiceSheetCell) => {
    const cellEndRow = cell.row + (cell.rowSpan || 1) - 1;
    const cellEndColumn = cell.column + (cell.columnSpan || 1) - 1;
    return cell.row <= endRow && cellEndRow >= startRow && cell.column <= startColumn + 4 && cellEndColumn >= startColumn;
  };
  const originalCellAt = (row: number, column: number) => sheet.cells.find(cell => cell.row === row && cell.column === column);
  const fields = ['code', 'name', 'qty', 'price', 'total'] as const;
  const mappedCells: InvoiceSheetCell[] = [];
  for (let row = startRow; row <= endRow; row += 1) {
    for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex += 1) {
      const column = startColumn + fieldIndex;
      const previous = originalCellAt(row, column);
      mappedCells.push({
        id: id(row, column),
        row,
        column,
        value: `{{item.${row - startRow}.${fields[fieldIndex]}}}`,
        rowSpan: 1,
        columnSpan: 1,
        ...(previous?.style ? { style: { ...previous.style } } : {}),
      });
    }
  }
  return { ...sheet, cells: [...sheet.cells.filter(cell => !overlapsSelection(cell)), ...mappedCells] };
}

/** Number of item placeholders the sheet explicitly reserves on a single printed page. */
export function getInvoiceItemsPerPage(sheet: InvoiceSpreadsheetLayout): number {
  const itemIndexes = sheet.cells.flatMap(cell => {
    const match = /^\{\{item\.(\d+)\.(?:code|name|qty|price|total)\}\}$/.exec(cell.value);
    return match ? [Number(match[1])] : [];
  });
  return itemIndexes.length === 0 ? 0 : Math.max(...itemIndexes) + 1;
}

/** A summary starts below the last row containing an item placeholder. */
export function isInvoiceSummaryCell(cell: InvoiceSheetCell, sheet: InvoiceSpreadsheetLayout): boolean {
  const itemRows = sheet.cells
    .filter(candidate => /^\{\{item\.\d+\.(?:code|name|qty|price|total)\}\}$/.test(candidate.value))
    .map(candidate => candidate.row + (candidate.rowSpan || 1) - 1);
  return itemRows.length > 0 && cell.row > Math.max(...itemRows);
}

// v1.0.8 had a duplicated invoice number, no VAT row and a single contact row.
// Match the entire workbook so a custom 33-row sheet with the same footer is safe.
function createLegacy33Default(): InvoiceSpreadsheetLayout {
  const sheet = createInvoiceSpreadsheetTemplate();
  const contactStyle = { border: true, fontSize: 13, align: 'center' as const };
  return {
    columnWidths: [116, 118, 34, 122, 122],
    rowHeights: [...sheet.rowHeights.slice(0, 31), 14, 28],
    cells: [
      ...sheet.cells.filter(c => c.row !== 28 && c.row < 33).map(c => {
        if (c.id === '7:0') return { ...c, value: 'رقم الفاتورة' };
        if (c.id === '7:1') return { ...c, value: '{{invoice.number}}' };
        if (c.row > 28) return { ...c, row: c.row - 1, id: id(c.row - 1, c.column) };
        return c;
      }),
      cell(32, 0, '{{company.email}}', 2, 1, contactStyle),
      cell(32, 2, '{{company.phone}}', 1, 1, contactStyle),
      cell(32, 3, '{{company.address}}', 2, 1, contactStyle),
    ],
  };
}

/** Supabase jsonb reorders object keys, including nested cell and style keys. */
export function isCustomizedInvoiceSpreadsheet(sheet?: InvoiceSpreadsheetLayout): boolean {
  if (!sheet || !Array.isArray(sheet.cells) || sheet.cells.length === 0) return false;
  return !sameContent(sheet, sheet.rowHeights?.length === 33 ? createLegacy33Default() : createInvoiceSpreadsheetTemplate());
}

// v1.0.12–13 could persist an inferred grid choice during sync. An actual
// designer save advances the version and records a revision and timestamp.
export function isUnconfirmedLegacyGrid(design: InvoiceDesign): boolean {
  return design.renderer === 'spreadsheet' && (design.version ?? 1) === 1
    && !design.history?.length && !design.updatedAt && !design.updatedBy
    && !design.legacyBackup && !design.sharePostedSales;
}

export function resolveStoredInvoiceRenderer(design?: InvoiceDesign): 'universal' | 'spreadsheet' {
  if (!design || design.renderer === 'universal') return 'universal';
  if (design.renderer === 'spreadsheet' && !isUnconfirmedLegacyGrid(design)) return 'spreadsheet';
  return isCustomizedInvoiceSpreadsheet(design.spreadsheet) ? 'spreadsheet' : 'universal';
}
