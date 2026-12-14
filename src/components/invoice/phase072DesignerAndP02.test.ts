import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { jsPDF } from 'jspdf';
import { getDefaultInvoiceDesign, getDefaultState } from '@/db';
import { appReducer } from '@/context/appReducer';
import { planSyncReview } from '@/services/saleReplay';
import type { CompanySettings, InvoiceDesign, InvoiceSpreadsheetLayout, User } from '@/types';
import {
  buildDesignDiffSummary,
  createDesignerSampleInvoice,
  resolveUniversalConfig,
  restoreRevisionIntoDraft,
  validateAndSanitizeInvoiceDesign,
} from './invoiceDesignSchema';
import {
  analyzeLegacySpreadsheet,
  convertLegacySpreadsheetToUniversalDraft,
  stageImportedTemplateFile,
} from './invoiceDesignMigration';
import {
  createInvoiceSpreadsheetTemplate,
  importInvoiceSpreadsheetTemplateWithImages,
  resolveInvoiceSpreadsheetTemplate,
} from './invoiceSpreadsheetTemplate';
import { buildInvoiceViewModel } from './invoiceViewLines';
import { buildInvoicePrintHtml } from './invoicePrint';
import { generateInvoicePdf } from './invoicePdf';

// Authentic minimal 1x1 PNG (valid PNG signature)
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;

const ownerUser: User = {
  id: 'u-owner',
  name: 'Owner Tester',
  email: 'owner@test.local',
  role: 'owner',
  isActive: true,
};

const sampleCompany: CompanySettings = {
  name: 'Al-Madar Trading Co.',
  nameAr: 'شركة المدار للتجارة',
  address: 'Riyadh',
  phone: '0114829000',
  email: 'info@madar.local',
  commercialRegistration: '1010482910',
  taxId: '310482910400003',
  currency: 'SAR',
  currencySymbol: 'ر.س',
  fiscalYearStart: '2026-01-01',
  vatRate: 0.15,
  pricesIncludeVat: false,
};

describe('Phase 07.2 — Universal Click Invoice Designer, P02, T23 & T24', () => {
  it('validates schema, strips executable markup, rejects unsafe images & unknown dynamic fields', () => {
    const base = getDefaultInvoiceDesign();
    const u = resolveUniversalConfig(base);

    // 1. Unsafe SVG image rejected
    const badLogo = validateAndSanitizeInvoiceDesign({
      ...base,
      logo: 'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+',
    });
    expect(badLogo.valid).toBe(false);
    expect(badLogo.errors.length).toBeGreaterThan(0);

    // 2. Unknown dynamic field rejected
    const badField = validateAndSanitizeInvoiceDesign({
      ...base,
      universal: {
        ...u,
        blocks: [
          {
            id: 'blk-bad',
            kind: 'field',
            zone: 'details',
            visible: true,
            width: 'full',
            labelAr: 'خفي',
            labelEn: 'Hidden',
            fieldKey: 'internal.purchaseCost',
          },
        ],
      },
    });
    expect(badField.valid).toBe(false);

    // 3. All table columns hidden rejected
    const noVisibleCols = validateAndSanitizeInvoiceDesign({
      ...base,
      universal: {
        ...u,
        table: {
          ...u.table,
          columns: u.table.columns.map(c => ({ ...c, visible: false })),
        },
      },
    });
    expect(noVisibleCols.valid).toBe(false);

    // 4. HTML/script payloads sanitized cleanly while valid assets deduplicated into logoAssets
    const dirtyTextRes = validateAndSanitizeInvoiceDesign({
      ...base,
      thankYouAr: 'شكراً <script>alert(1)</script><b>للعميل</b>',
      logo: TINY_PNG_DATA_URL,
      universal: {
        ...u,
        blocks: [
          {
            id: 'blk-stamp',
            kind: 'image',
            zone: 'after_summary',
            visible: true,
            width: 'half',
            labelAr: 'ختم <img onerror=alert(1)>',
            labelEn: 'Stamp',
            imageData: TINY_PNG_DATA_URL,
            imageWidthPx: 120,
            imageHeightPx: 72,
          },
        ],
      },
    });
    expect(dirtyTextRes.valid).toBe(true);
    expect(dirtyTextRes.design.thankYouAr).not.toContain('<script>');
    expect(dirtyTextRes.design.thankYouAr).not.toContain('<b>');
    expect(dirtyTextRes.design.universal?.blocks[0].labelAr).not.toContain('onerror=');
    expect(dirtyTextRes.design.universal?.blocks[0].imageRef).toMatch(/^logo:/);
    expect(Object.keys(dirtyTextRes.design.logoAssets || {}).length).toBeGreaterThanOrEqual(1);
  });

  it('T23: reflects field label edits, hidden column, added column, stamp image & rules identically in AR/EN, Print HTML, and PDF', async () => {
    const base = getDefaultInvoiceDesign();
    const u = resolveUniversalConfig(base);

    // Hide Discount column, rename Total column, add Unit column, add Stamp image + bilingual notice
    const modifiedDesign: InvoiceDesign = {
      ...base,
      accentColor: '#0A4DA6',
      thankYouAr: 'شكراً لتعاملكم مع شركة المدار',
      thankYouEn: 'Thank you for choosing Al-Madar',
      universal: {
        ...u,
        colors: { ...u.colors, accentColor: '#0A4DA6' },
        fields: {
          ...u.fields,
          docBadge: { visible: true, labelAr: 'فاتورة ضريبية معتمدة', labelEn: 'Certified Tax Invoice' },
        },
        table: {
          ...u.table,
          columns: [
            ...u.table.columns.map(c =>
              c.field === 'discount'
                ? { ...c, visible: false }
                : c.field === 'total'
                  ? { ...c, labelAr: 'صافي السطر', labelEn: 'Line Net' }
                  : c,
            ),
            {
              id: 'col-unit',
              field: 'unit',
              visible: true,
              labelAr: 'الوحدة',
              labelEn: 'Unit',
              widthPct: 9,
              align: 'center',
            },
          ],
        },
        blocks: [
          {
            id: 'blk-stamp-1',
            kind: 'image',
            zone: 'after_summary',
            visible: true,
            width: 'half',
            labelAr: 'ختم المنشأة المعتمد',
            labelEn: 'Authorized Store Stamp',
            imageData: TINY_PNG_DATA_URL,
            imageAlt: 'Store Stamp',
            imageWidthPx: 110,
            imageHeightPx: 68,
            rules: { pageVisibility: 'last' },
          },
          {
            id: 'blk-ar-only',
            kind: 'notice',
            zone: 'after_summary',
            visible: true,
            width: 'full',
            labelAr: 'شرط عربي فقط',
            labelEn: 'Arabic Only Term',
            textAr: 'يظهر في النسخة العربية فقط',
            textEn: 'Should not appear in English',
            rules: { languages: 'ar', documentTypes: ['sale'] },
          },
        ],
      },
    };

    const sampleAr = createDesignerSampleInvoice(sampleCompany, 'sale', 'reference', true);
    const sampleEn = createDesignerSampleInvoice(sampleCompany, 'sale', 'reference', false);

    // Single company template adapts cleanly to AR & EN
    const vmAr = buildInvoiceViewModel(sampleAr, sampleCompany, modifiedDesign, 'sale', true);
    const vmEn = buildInvoiceViewModel(sampleEn, sampleCompany, modifiedDesign, 'sale', false);

    expect(vmAr.titleBadge).toBe('فاتورة ضريبية معتمدة');
    expect(vmEn.titleBadge).toBe('Certified Tax Invoice');
    expect(vmAr.activeColumns.some(c => c.field === 'discount')).toBe(false);
    expect(vmAr.activeColumns.some(c => c.field === 'unit')).toBe(true);
    expect(vmAr.activeColumns.find(c => c.field === 'total')?.label).toBe('صافي السطر');
    expect(vmEn.activeColumns.find(c => c.field === 'total')?.label).toBe('Line Net');

    // Language rule respected
    expect(vmAr.customBlocksByZone.after_summary.some(b => b.id === 'blk-ar-only')).toBe(true);
    expect(vmEn.customBlocksByZone.after_summary.some(b => b.id === 'blk-ar-only')).toBe(false);

    // Document type rule respected (purchase must not show sale-only notice)
    const samplePur = createDesignerSampleInvoice(sampleCompany, 'purchase', 'reference', true);
    const vmPur = buildInvoiceViewModel(samplePur, sampleCompany, modifiedDesign, 'purchase', true);
    expect(vmPur.customBlocksByZone.after_summary.some(b => b.id === 'blk-ar-only')).toBe(false);

    // Print HTML contains stamp image, custom column, omits hidden discount, and includes sample watermark
    const htmlAr = buildInvoicePrintHtml(sampleAr, sampleCompany, modifiedDesign, 'sale', true, {
      watermarkText: 'نموذج معاينة تجريبي',
    });
    expect(htmlAr).toContain('فاتورة ضريبية معتمدة');
    expect(htmlAr).toContain('صافي السطر');
    expect(htmlAr).toContain('الوحدة');
    expect(htmlAr).toContain('ختم المنشأة المعتمد');
    expect(htmlAr).toContain(TINY_PNG_DATA_URL);
    expect(htmlAr).toContain('نموذج معاينة تجريبي');
    expect(htmlAr).not.toContain('>الخصم<');

    // Offline PDF generates cleanly with watermark metadata
    const pdf = await generateInvoicePdf(sampleAr, sampleCompany, modifiedDesign, 'sale', true, {
      watermarkText: 'SAMPLE PREVIEW',
      fileNameSuffix: '_sample_preview',
    });
    expect(pdf.bytes.byteLength).toBeGreaterThan(500);
    expect(pdf.fileName).toContain('_sample_preview.pdf');
    expect(pdf.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('P02: versions saves, keeps internal rollback history without altering financial records', () => {
    const initialData = getDefaultState();
    const initial = {
      data: initialData,
      ui: { currentModule: 'settings' as const, sidebarOpen: true, isLoading: false, toast: null },
    };

    const v2Input: InvoiceDesign = {
      ...initialData.invoiceDesign,
      accentColor: '#006C47',
      thankYouAr: 'شكراً v2',
      universal: {
        ...resolveUniversalConfig(initialData.invoiceDesign),
        colors: { ...resolveUniversalConfig(initialData.invoiceDesign).colors, accentColor: '#006C47' },
        blocks: [
          {
            id: 'blk-v2-stamp',
            kind: 'image',
            zone: 'after_summary',
            visible: true,
            width: 'half',
            labelAr: 'ختم v2',
            labelEn: 'Stamp v2',
            imageData: TINY_PNG_DATA_URL,
            imageWidthPx: 100,
            imageHeightPx: 60,
          },
        ],
      },
    };

    const afterV2 = appReducer(initial, { type: 'UPDATE_INVOICE_DESIGN', payload: v2Input }, ownerUser);
    expect(afterV2.data.invoiceDesign.version).toBe(2);
    expect(afterV2.data.invoiceDesign.history).toHaveLength(1);
    expect(afterV2.data.invoiceDesign.history?.[0].version).toBe(1);
    // Zero mutation on financial arrays
    expect(afterV2.data.salesInvoices).toBe(initialData.salesInvoices);
    expect(afterV2.data.customers).toBe(initialData.customers);
    expect(afterV2.data.journalEntries).toBe(initialData.journalEntries);
    expect(afterV2.data.transactions).toBe(initialData.transactions);

    const v3Input: InvoiceDesign = {
      ...afterV2.data.invoiceDesign,
      accentColor: '#7C2D12',
      thankYouAr: 'شكراً v3',
      universal: {
        ...resolveUniversalConfig(afterV2.data.invoiceDesign),
        colors: { ...resolveUniversalConfig(afterV2.data.invoiceDesign).colors, accentColor: '#7C2D12' },
        blocks: [],
      },
    };
    const afterV3 = appReducer(afterV2, { type: 'UPDATE_INVOICE_DESIGN', payload: v3Input }, ownerUser);
    expect(afterV3.data.invoiceDesign.version).toBe(3);
    expect(afterV3.data.invoiceDesign.history?.map(h => h.version)).toEqual([1, 2]);

    // Roll back to v2 and verify image asset rehydrates from logoAssets!
    const revV2 = afterV3.data.invoiceDesign.history!.find(h => h.version === 2)!;
    const restoredDraft = restoreRevisionIntoDraft(afterV3.data.invoiceDesign, revV2);
    expect(restoredDraft.thankYouAr).toBe('شكراً v2');
    expect(restoredDraft.universal?.blocks[0].imageData).toBe(TINY_PNG_DATA_URL);

    const diffLines = buildDesignDiffSummary(afterV3.data.invoiceDesign, restoredDraft, true);
    expect(diffLines.length).toBeGreaterThan(0);
  });

  it('P02: never silently discards customized legacy spreadsheet layouts on resolveInvoiceSpreadsheetTemplate', () => {
    const customLegacyWithOldToken: InvoiceSpreadsheetLayout = {
      columnWidths: [110, 140, 60, 100, 110],
      rowHeights: Array(12).fill(26),
      cells: [
        { id: '0:0', row: 0, column: 0, value: 'عنوان مخصّص للمتجر', columnSpan: 3, rowSpan: 1, style: { bold: true, backgroundColor: '#1E3A8A', color: '#FFFFFF' } },
        { id: '0:4', row: 0, column: 4, value: '', imageData: TINY_PNG_DATA_URL, imageAlt: 'Custom Seal' },
        { id: '3:0', row: 3, column: 0, value: '{{items.table}}', columnSpan: 5, rowSpan: 4 },
      ],
    };
    const resolved = resolveInvoiceSpreadsheetTemplate(customLegacyWithOldToken);
    expect(resolved.cells.some(c => c.value === 'عنوان مخصّص للمتجر')).toBe(true);
    expect(resolved.cells.some(c => c.imageData === TINY_PNG_DATA_URL)).toBe(true);
    expect(resolved.cells.some(c => c.value === '{{item.0.code}}')).toBe(true);
    expect(resolved.cells.some(c => c.value === '{{items.table}}')).toBe(false);
  });

  it('T24: extracts merged cells AND embedded PNG images from Excel (.xlsx), reads text PDF locally, rejects invalid files, and preserves legacyBackup on conversion', async () => {
    // 1. Build a real .xlsx containing merged cells AND an embedded PNG image in xl/media + xl/drawings
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['شركة النور المخصّصة', '', '', '', ''],
      ['كود', 'الصنف', 'الكمية', 'السعر', 'الإجمالي'],
      ['P-100', 'منتج تجريبي', 2, 150, 300],
      ['الإجمالي النهائي', '', '', '', 300],
    ]);
    ws['!ref'] = 'A1:E4';
    ws['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 3 } },
      { s: { r: 3, c: 0 }, e: { r: 3, c: 3 } },
    ];
    XLSX.utils.book_append_sheet(wb, ws, 'Invoice');
    const rawXlsx = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    // Inject OOXML drawing + embedded PNG image into the .xlsx ZIP archive
    const zip = await JSZip.loadAsync(rawXlsx);
    const pngBytes = Uint8Array.from(atob(TINY_PNG_BASE64), c => c.charCodeAt(0));
    zip.file('xl/media/image1.png', pngBytes);
    zip.file(
      'xl/drawings/drawing1.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
      <xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <xdr:twoCellAnchor>
          <xdr:from><xdr:col>4</xdr:col><xdr:row>0</xdr:row></xdr:from>
          <xdr:to><xdr:col>4</xdr:col><xdr:row>0</xdr:row></xdr:to>
          <xdr:pic><xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill></xdr:pic>
        </xdr:twoCellAnchor>
      </xdr:wsDr>`,
    );
    zip.file(
      'xl/drawings/_rels/drawing1.xml.rels',
      `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
      </Relationships>`,
    );
    const xlsxWithImgBuf = await zip.generateAsync({ type: 'arraybuffer' });

    const importedExcel = await importInvoiceSpreadsheetTemplateWithImages(xlsxWithImgBuf);
    expect(importedExcel.mergedCellsCount).toBe(2);
    expect(importedExcel.extractedImagesCount).toBe(1);
    expect(importedExcel.layout.cells.some(c => c.columnSpan === 4 && c.value === 'شركة النور المخصّصة')).toBe(true);
    expect(importedExcel.layout.cells.some(c => c.imageData?.startsWith('data:image/png;base64,'))).toBe(true);

    // 2. Analyze compatibility & convert on draft without mutating active design
    const baseDesign = getDefaultInvoiceDesign();
    const report = analyzeLegacySpreadsheet(importedExcel.layout, true);
    expect(report.mergedCellCount).toBe(2);
    expect(report.imageCellCount).toBe(1);
    expect(report.unmappedItems.length).toBeGreaterThan(0); // Reports custom merged cells transparently

    const { draft: convertedDraft } = convertLegacySpreadsheetToUniversalDraft(baseDesign, importedExcel.layout, true);
    expect(convertedDraft.legacyBackup).toBeDefined();
    expect(convertedDraft.legacyBackup?.spreadsheet.cells.length).toBe(importedExcel.layout.cells.length);
    expect(baseDesign.legacyBackup).toBeUndefined(); // Active design untouched!
    expect(convertedDraft.logo).toMatch(/^data:image\/png;base64,/);

    // 3. Real text PDF staged locally via stageImportedTemplateFile
    const pdfDoc = new jsPDF();
    pdfDoc.text('AL-MADAR INVOICE', 20, 20);
    pdfDoc.text('INV-9901', 20, 35);
    const pdfFile = new File([pdfDoc.output('arraybuffer')], 'sample.pdf', { type: 'application/pdf' });
    const stagedPdf = await stageImportedTemplateFile(pdfFile, true);
    expect(stagedPdf.source).toBe('PDF');
    expect(stagedPdf.layout.cells.map(c => c.value).join(' ')).toContain('INV-9901');

    // 4. Invalid file rejected cleanly
    const badFile = new File(['not a valid template'], 'broken.txt', { type: 'text/plain' });
    await expect(stageImportedTemplateFile(badFile, true)).rejects.toThrow(/غير مدعومة/);
    const emptyFile = new File([], 'empty.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    await expect(stageImportedTemplateFile(emptyFile, true)).rejects.toThrow(/فارغ/);
  });

  it('surfaces multi-device invoiceDesign diffs clearly in sync conflict review', () => {
    const base = getDefaultState();
    const local = structuredClone(base);
    const cloud = structuredClone(base);

    local.invoiceDesign = {
      ...local.invoiceDesign,
      version: 2,
      accentColor: '#006C47',
      universal: {
        ...resolveUniversalConfig(local.invoiceDesign),
        colors: { ...resolveUniversalConfig(local.invoiceDesign).colors, accentColor: '#006C47' },
        blocks: [
          {
            id: 'b1',
            kind: 'text',
            zone: 'after_summary',
            visible: true,
            width: 'full',
            labelAr: 'ملاحظة محلية',
            labelEn: 'Local note',
            textAr: 'نص',
          },
        ],
      },
    };
    cloud.invoiceDesign = {
      ...cloud.invoiceDesign,
      version: 3,
      accentColor: '#BA1A1A',
      universal: {
        ...resolveUniversalConfig(cloud.invoiceDesign),
        colors: { ...resolveUniversalConfig(cloud.invoiceDesign).colors, accentColor: '#BA1A1A' },
      },
    };

    const review = planSyncReview(local, cloud, base, 5, 1);
    const designDiff = review.summary.differences.find(d => d.section === 'invoiceDesign');
    expect(designDiff).toBeDefined();
    expect(designDiff?.details.join(' ')).toContain('accentColor');
    expect(designDiff?.details.join(' ')).toContain('customBlocks 1 / 0');
  });

  it('preserves static QR block separately from dynamic invoice PDF QR during legacy conversion', () => {
    const base = getDefaultInvoiceDesign();
    const sheet = createInvoiceSpreadsheetTemplate();
    sheet.cells.push({
      id: '30:4',
      row: 30,
      column: 4,
      value: '',
      imageData: TINY_PNG_DATA_URL,
      imageAlt: 'Store Website QR',
      qrValue: 'https://madar-store.example',
    });
    const { draft, report } = convertLegacySpreadsheetToUniversalDraft(base, sheet, true);
    expect(report.staticQrCount).toBe(1);
    const staticQrBlock = draft.universal?.blocks.find(b => b.kind === 'static_qr');
    expect(staticQrBlock).toBeDefined();
    expect(staticQrBlock?.qrValue).toBe('https://madar-store.example');
  });
});
