import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import {
  formatAttachmentsForPrompt,
  prepareAIFileAttachment,
} from './fileAttachments';

describe('AI universal file attachment preparation', () => {
  it('parses UTF-8 CSV spreadsheets preserving Arabic text', async () => {
    const csvContent = 'اسم الصنف,سعر الشراء,سعر البيع,الكمية\nشاي ليبتون,40,55,20\nبن العميد,120,160,10\n';
    const file = new File([csvContent], 'catalog.csv', { type: 'text/csv' });

    const att = await prepareAIFileAttachment(file);
    expect(att.kind).toBe('spreadsheet');
    expect(att.name).toBe('catalog.csv');
    expect(att.extractedText).toContain('شاي ليبتون | 40 | 55 | 20');
    expect(att.extractedText).toContain('بن العميد | 120 | 160 | 10');
  });

  it('parses multi-sheet Excel (.xlsx) workbooks', async () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['Product', 'Cost', 'Price'],
      ['USB-C Cable', 25, 50],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'Inventory');
    const bytes = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    const file = new File([bytes], 'items.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });

    const att = await prepareAIFileAttachment(file);
    expect(att.kind).toBe('spreadsheet');
    expect(att.extractedText).toContain('### Sheet: Inventory');
    expect(att.extractedText).toContain('USB-C Cable | 25 | 50');
  });

  it('extracts text from Word (.docx) archives', async () => {
    const zip = new JSZip();
    zip.file(
      'word/document.xml',
      '<?xml version="1.0" encoding="UTF-8"?><w:document><w:body><w:p><w:r><w:t>فاتورة توريد أجهزة</w:t></w:r></w:p><w:p><w:r><w:t>الإجمالي 5000 ج.م</w:t></w:r></w:p></w:body></w:document>',
    );
    const buf = await zip.generateAsync({ type: 'arraybuffer' });
    const file = new File([buf], 'invoice.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });

    const att = await prepareAIFileAttachment(file);
    expect(att.kind).toBe('document');
    expect(att.extractedText).toContain('فاتورة توريد أجهزة');
    expect(att.extractedText).toContain('الإجمالي 5000 ج.م');
  });

  it('reads plain text and JSON files and formats prompt blocks cleanly', async () => {
    const jsonFile = new File(['{"supplier":"شركة النيل","total":1500}'], 'order.json', {
      type: 'application/json',
    });
    const att = await prepareAIFileAttachment(jsonFile);
    expect(att.kind).toBe('text');
    expect(att.extractedText).toContain('شركة النيل');

    const formatted = formatAttachmentsForPrompt([att]);
    expect(formatted.textBlock).toContain('Attached File: order.json');
    expect(formatted.textBlock).toContain('"total":1500');
  });

  it('accepts arbitrary binary files gracefully without rejecting', async () => {
    const binaryBytes = new Uint8Array([0x00, 0xff, 0x10, 0x00, 0x42, 0x00, 0x7f, 0x80]);
    const binFile = new File([binaryBytes], 'firmware.bin', { type: 'application/octet-stream' });

    const att = await prepareAIFileAttachment(binFile);
    expect(att.kind).toBe('binary');
    expect(att.extractedText).toContain('firmware.bin');
  });
});
