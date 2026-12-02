import QRCode from 'qrcode';

export const MAX_INVOICE_QR_TEXT_LENGTH = 1024;

/** Creates a local, printable PNG QR image for a user-approved static value. */
export async function createInvoiceQrImage(value: string): Promise<string> {
  const text = value.trim();
  if (!text) throw new Error('اكتب محتوى رمز QR أولًا.');
  if (text.length > MAX_INVOICE_QR_TEXT_LENGTH) throw new Error(`محتوى QR طويل جدًا. الحد الأقصى ${MAX_INVOICE_QR_TEXT_LENGTH} حرفًا.`);
  return QRCode.toDataURL(text, {
    type: 'image/png',
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 256,
  });
}
