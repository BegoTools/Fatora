import { scopeFinancials } from '@/services/reconciliation';
import {
  exportCustomerDebtsReport,
  exportInventoryReport,
  exportPurchasesReport,
  exportSalesReport,
  exportTableReport,
} from '@/services/exportReports';
import type { PlanStepResult } from '@/services/ai/actions';
import type { AIImageAttachment } from '@/types/ai';
import type { AppState } from '@/types';

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 1280;

export async function exportGeneratedAIReports(
  results: PlanStepResult[],
  state: AppState,
): Promise<number> {
  state = scopeFinancials(state);
  let exported = 0;
  const currency = state.company?.currencySymbol || 'ج.م';

  for (const res of results) {
    if (!res.success || res.action.type !== 'GENERATE_REPORT' || !res.payload) continue;
    const payload = res.payload as {
      reportType?: string;
      range?: { from: string; to: string };
      summary?: string;
      exportExcel?: boolean;
    };
    if (payload.exportExcel === false) continue;

    const range = payload.range || {
      from: `${new Date().toISOString().slice(0, 8)}01`,
      to: new Date().toISOString().slice(0, 10),
    };

    switch (payload.reportType) {
      case 'sales':
        if (await exportSalesReport(state.salesInvoices || [], range, currency)) exported += 1;
        break;
      case 'purchases':
        if (await exportPurchasesReport(state.purchaseInvoices || [], range, currency)) exported += 1;
        break;
      case 'inventory':
        if (await exportInventoryReport(state.items || [], currency)) exported += 1;
        break;
      case 'customer_debts':
        if (await exportCustomerDebtsReport(state.customers || [], state.salesInvoices || [], currency)) exported += 1;
        break;
      case 'profit_summary':
        if (
          await exportTableReport(
            {
              title: 'ملخص الأرباح والخسائر — Fatora',
              subtitle: `${range.from} - ${range.to}`,
              columns: ['البيان', 'التفاصيل'],
              rows: [['ملخص الأرباح', payload.summary || '']],
            },
            `profit_summary_${range.from}_${range.to}.xlsx`,
          )
        ) {
          exported += 1;
        }
        break;
    }
  }
  return exported;
}

export async function prepareAIImageAttachment(file: File): Promise<AIImageAttachment> {
  const lowerName = file.name.toLowerCase();
  const isAllowedMime = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'image/bmp'].includes(file.type);
  const isAllowedExt = /\.(png|jpe?g|webp|gif|bmp)$/i.test(lowerName);
  if (!isAllowedMime && !isAllowedExt) {
    throw new Error('UNSUPPORTED_IMAGE_TYPE');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('IMAGE_TOO_LARGE');
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('IMAGE_READ_FAILED'));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(file);
  });

  return await new Promise<AIImageAttachment>((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error('IMAGE_READ_FAILED'));
    img.onload = () => {
      let { width, height } = img;
      if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
        const scale = Math.min(MAX_IMAGE_DIMENSION / width, MAX_IMAGE_DIMENSION / height);
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
        resolve({
          base64,
          mimeType: file.type as AIImageAttachment['mimeType'],
          previewUrl: dataUrl,
          name: file.name,
        });
        return;
      }

      ctx.drawImage(img, 0, 0, width, height);
      const outputMime: AIImageAttachment['mimeType'] = 'image/jpeg';
      const compressedDataUrl = canvas.toDataURL(outputMime, 0.82);
      const base64 = compressedDataUrl.slice(compressedDataUrl.indexOf(',') + 1);
      resolve({
        base64,
        mimeType: outputMime,
        previewUrl: compressedDataUrl,
        name: file.name,
      });
    };
    img.src = dataUrl;
  });
}
