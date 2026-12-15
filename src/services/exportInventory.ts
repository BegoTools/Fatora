// ============================================================
// Fatora ERP — تصدير الجرد إلى Excel
// Read-only: لا يعدّل أي بيانات في قاعدة البيانات
// ============================================================
import { displayLocale } from '@/lib/displayLocale';
import * as XLSX from 'xlsx';
import { saveFile } from './saveFile';
import type { Item, Category } from '@/types';

export interface InventoryExportOptions {
  items: Item[];
  categories: Category[];
  currencySymbol?: string;
  isRTL?: boolean;
  includeCost?: boolean;
}

/**
 * تصدير الأصناف إلى ملف Excel (.xlsx) محلي
 * القيود: read-only — لا يعدّل البيانات الفعلية
 */
export function exportInventoryToExcel({
  items,
  categories,
  currencySymbol = '',
  isRTL = true,
  includeCost = true,
}: InventoryExportOptions): Promise<boolean> {
  const getCategoryName = (catId: string) => {
    const cat = categories.find((c) => c.id === catId);
    return isRTL ? (cat?.nameAr || cat?.name || 'بدون فئة') : (cat?.name || cat?.nameAr || 'Uncategorized');
  };

  const hasBatchOrExpiry = items.some((item) => Boolean(item.batchNumber || item.expiryDate));

  // بناء صفوف Excel
  const rows = items.map((item, index) => {
    const row: Record<string, string | number> = {
      '#': index + 1,
      'الكود / Code': item.barcode || item.id.split('-')[0],
      'اسم الصنف (AR) / Item Name': item.nameAr || item.name,
      'Item Name (EN)': item.name,
      'الفئة / Category': getCategoryName(item.categoryId),
      'الوحدة / Unit': item.unit,
      'الكمية / Qty': item.stockQuantity,
      'الحد الأدنى / Min Stock': item.minStockLevel,
    };
    if (hasBatchOrExpiry) {
      row['التشغيلة / Batch #'] = item.batchNumber || '';
      row['تاريخ الانتهاء / Expiry Date'] = item.expiryDate || '';
    }
    if (includeCost) {
      row[`سعر الشراء / Purchase Price (${currencySymbol})`] = item.purchasePrice;
    }
    row[`سعر البيع / Sale Price (${currencySymbol})`] = item.salePrice;
    row[`سعر الجملة / Wholesale Price (${currencySymbol})`] = item.wholesalePrice;
    if (includeCost) {
      row[`قيمة المخزون / Stock Value (${currencySymbol})`] =
        +((item.averageCost ?? item.purchasePrice) * item.stockQuantity).toFixed(2);
    }
    row['الحالة / Status'] = item.isActive ? 'نشط / Active' : 'غير نشط / Inactive';
    row['تاريخ الإضافة / Created At'] = new Date(item.createdAt).toLocaleDateString(displayLocale(isRTL));
    return row;
  });

  const ws = XLSX.utils.json_to_sheet(rows);

  // ضبط عرض الأعمدة تلقائياً
  const colWidths = Object.keys(rows[0] || {}).map((key) => ({
    wch: Math.max(key.length, 15),
  }));
  ws['!cols'] = colWidths;

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, isRTL ? 'جرد الأصناف' : 'Inventory');

  // ملف ملخص في ورقة ثانية
  const summaryRows = [
    { 'البيان / Item': 'إجمالي الأصناف / Total Items', 'القيمة / Value': items.length },
    ...(includeCost
      ? [{
          'البيان / Item': 'إجمالي قيمة المخزون (تكلفة) / Total Stock Value (Cost)',
          'القيمة / Value': +items.reduce((s, i) => s + (i.averageCost ?? i.purchasePrice) * i.stockQuantity, 0).toFixed(2),
        }]
      : []),
    {
      'البيان / Item': 'إجمالي قيمة المخزون (بيع) / Total Stock Value (Retail)',
      'القيمة / Value': +items.reduce((s, i) => s + i.salePrice * i.stockQuantity, 0).toFixed(2),
    },
    {
      'البيان / Item': 'أصناف منخفضة المخزون / Low Stock Items',
      'القيمة / Value': items.filter((i) => i.stockQuantity > 0 && i.stockQuantity <= i.minStockLevel).length,
    },
    {
      'البيان / Item': 'أصناف نفد مخزونها / Out of Stock',
      'القيمة / Value': items.filter((i) => i.stockQuantity === 0).length,
    },
  ];
  const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
  XLSX.utils.book_append_sheet(wb, wsSummary, isRTL ? 'ملخص' : 'Summary');

  const fileName = `inventory_${new Date().toISOString().slice(0, 10)}.xlsx`;
  return saveFile(new Blob([XLSX.write(wb, { bookType: 'xlsx', type: 'array' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), fileName);
}
