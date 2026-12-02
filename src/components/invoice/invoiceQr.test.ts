import { describe, expect, it } from 'vitest';
import { createInvoiceQrImage, MAX_INVOICE_QR_TEXT_LENGTH } from './invoiceQr';

describe('invoice QR generator', () => {
  it('creates a printable local PNG data URL', async () => {
    const image = await createInvoiceQrImage('https://example.com/invoice/42');
    expect(image).toMatch(/^data:image\/png;base64,/);
  });

  it('rejects blank and unbounded QR text', async () => {
    await expect(createInvoiceQrImage('   ')).rejects.toThrow('محتوى رمز QR');
    await expect(createInvoiceQrImage('x'.repeat(MAX_INVOICE_QR_TEXT_LENGTH + 1))).rejects.toThrow('طويل جدًا');
  });
});
