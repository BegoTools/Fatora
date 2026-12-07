// ============================================================
// Fatora ERP - محرك الضريبة المركزي (VAT Engine)
// ------------------------------------------------------------
// قواعد:
//  - لا ضريبة على ضريبة (no compounding).
//  - يدعم الأسعار الشاملة وغير الشاملة للضريبة لكل صنف/فاتورة.
//  - ضريبة الخصم والإضافة (Reverse Charge) 1% عند التوريد
//    (خصم/إضافة من المورد/للمورد) — تُحتسب على قيمة التوريد.
//  - الأصناف المعفاة (taxable=false) لا تُحتسب عليها ضريبة.
// كل الدوال نقية (pure) وقابلة للاختبار.
// ============================================================

import { round2 } from '@/lib/money';
import type { Item, SaleItem, PurchaseItem } from '@/types';

const DEFAULT_VAT_RATE = 0.14; // مصر 14%
const REVERSE_CHARGE_RATE = 0.01; // خصم/إضافة 1% عند التوريد

export interface LineTaxInput {
  unitPrice: number;
  quantity: number;
  discount: number;
  taxable: boolean;
  taxRate: number;     // نسبة السطر (override) أو العامة
  includesVat: boolean; // هل سعر الوحدة شامل الضريبة
  discountMode?: 'unit' | 'line'; // 'line' = خصم لإجمالي السطر، 'unit' = خصم للوحدة
}

export interface LineTaxResult {
  taxable: boolean;       // هل السطر خاضع للضريبة (للاستخدام الداخلي)
  taxableAmount: number;  // القيمة قبل الضريبة
  taxAmount: number;      // قيمة الضريبة
  totalInclTax: number;   // الإجمالي شامل الضريبة
  lineNet: number;        // صافي السطر (subtotal بعد الخصم، = taxableAmount إن خاضع)
}

/**
 * حساب ضريبة سطر واحد.
 * - includesVat=false: taxableAmount = qty*(price-discount), tax = taxableAmount*rate
 * - includesVat=true:  totalInclTax = qty*(price-discount), tax = total - total/(1+rate)
 */
export function computeLineTax(input: LineTaxInput): LineTaxResult {
  const { unitPrice, quantity, discount, taxable, taxRate, includesVat, discountMode = 'unit' } = input;
  const grossLine = discountMode === 'line'
    ? round2(Math.max(0, quantity * unitPrice - discount))
    : round2(Math.max(0, quantity * (unitPrice - discount)));

  if (!taxable || taxRate <= 0) {
    return {
      taxable,
      taxableAmount: grossLine,
      taxAmount: 0,
      totalInclTax: grossLine,
      lineNet: grossLine,
    };
  }

  if (includesVat) {
    // السعر شامل الضريبة — استخرج الضريبة منه
    const totalInclTax = grossLine;
    const taxableAmount = round2(totalInclTax / (1 + taxRate));
    const taxAmount = round2(totalInclTax - taxableAmount);
    return { taxable, taxableAmount, taxAmount, totalInclTax, lineNet: taxableAmount };
  }

  // السعر غير شامل — أضف الضريبة
  const taxableAmount = grossLine;
  const taxAmount = round2(taxableAmount * taxRate);
  const totalInclTax = round2(taxableAmount + taxAmount);
  return { taxable, taxableAmount, taxAmount, totalInclTax, lineNet: taxableAmount };
}

export interface InvoiceTaxInput<T extends { itemId: string; quantity: number; unitPrice: number; discount: number }> {
  lines: T[];
  items: Item[];                    // أصناف المخزون لجلب taxRate/taxable
  defaultTaxRate: number;           // نسبة الضريبة العامة
  pricesIncludeVat: boolean;        // هل أسعار الفاتورة شاملة افتراضيًا
  invoiceDiscount: number;          // خصم على مستوى الفاتورة (يُخصم من القاعدة الخاضعة)
}

export interface InvoiceTaxResult {
  lines: Array<LineTaxResult & { itemId: string }>;
  subtotal: number;          // مجموع صافي الأسطر قبل ضريبة
  taxableAmount: number;     // القاعدة الخاضعة للضريبة (بعد خصم الفاتورة)
  taxAmount: number;          // إجمالي الضريبة
  totalInclTax: number;       // الإجمالي شامل الضريبة
  totalExclTax: number;       // الإجمالي قبل الضريبة (= taxableAmount)
}

/**
 * حساب ضريبة فاتورة كاملة (بيع أو شراء) مع دعم الأسعار الشاملة وغير الشاملة
 * لكل سطر، وخصم على مستوى الفاتورة يُطبّق على القاعدة الخاضعة.
 */
export function computeInvoiceTax<T extends { itemId: string; quantity: number; unitPrice: number; discount: number }>(
  input: InvoiceTaxInput<T>
): InvoiceTaxResult {
  const { lines, items, defaultTaxRate, pricesIncludeVat, invoiceDiscount } = input;
  const itemMap = new Map(items.map(i => [i.id, i]));

  const lineMeta = lines.map(line => {
    const item = itemMap.get(line.itemId);
    const taxable = item?.taxable ?? true;
    const taxRate = item?.taxRateOverride ?? defaultTaxRate;
    const includesVat = item?.pricesIncludeVat ?? pricesIncludeVat;
    const result = computeLineTax({
      unitPrice: line.unitPrice,
      quantity: line.quantity,
      discount: line.discount,
      taxable,
      taxRate,
      includesVat,
      discountMode: 'line',
    });
    // Basis on which the invoice-level discount applies for this line:
    // inclusive lines already carry VAT in their line face price, exclusive & exempt lines do not.
    const basis = taxable && includesVat && taxRate > 0 ? result.totalInclTax : result.taxableAmount;
    return { ...result, itemId: line.itemId, taxRate, includesVat, basis };
  });

  const subtotal = round2(lineMeta.reduce((s, l) => s + l.lineNet, 0));
  const totalBasis = round2(lineMeta.reduce((s, l) => s + l.basis, 0));
  const effectiveDiscount = round2(Math.min(Math.max(0, invoiceDiscount || 0), totalBasis));

  // Distribute invoiceDiscount proportionally across ALL lines (taxable & exempt) with penny residual allocation.
  const positiveIndices = lineMeta
    .map((l, idx) => (l.basis > 0 ? idx : -1))
    .filter(idx => idx >= 0);

  const lineDiscounts = new Array<number>(lineMeta.length).fill(0);
  if (effectiveDiscount > 0 && totalBasis > 0 && positiveIndices.length > 0) {
    let remainingDiscount = effectiveDiscount;
    const lastIdx = positiveIndices[positiveIndices.length - 1];
    for (const idx of positiveIndices) {
      if (idx === lastIdx) {
        lineDiscounts[idx] = round2(Math.min(lineMeta[idx].basis, Math.max(0, remainingDiscount)));
      } else {
        const share = round2(effectiveDiscount * (lineMeta[idx].basis / totalBasis));
        const clamped = round2(Math.min(lineMeta[idx].basis, Math.max(0, share)));
        lineDiscounts[idx] = clamped;
        remainingDiscount = round2(remainingDiscount - clamped);
      }
    }
  }

  let taxableAmount = 0;

  const adjustedLines = lineMeta.map((l, idx) => {
    const netBasis = round2(Math.max(0, l.basis - lineDiscounts[idx]));
    if (!l.taxable || l.taxRate <= 0) {
      taxableAmount = round2(taxableAmount + netBasis);
      return {
        taxable: l.taxable,
        taxableAmount: netBasis,
        taxAmount: 0,
        totalInclTax: netBasis,
        lineNet: netBasis,
        itemId: l.itemId,
        _rate: 0,
        _inclVat: false,
      };
    }

    if (l.includesVat) {
      const totalInclTax = netBasis;
      const lineExcl = round2(totalInclTax / (1 + l.taxRate));
      const lineTax = round2(totalInclTax - lineExcl);
      taxableAmount = round2(taxableAmount + lineExcl);
      return {
        taxable: l.taxable,
        taxableAmount: lineExcl,
        taxAmount: lineTax,
        totalInclTax,
        lineNet: lineExcl,
        itemId: l.itemId,
        _rate: l.taxRate,
        _inclVat: true,
      };
    }

    const lineExcl = netBasis;
    const lineTax = round2(lineExcl * l.taxRate);
    const totalInclTax = round2(lineExcl + lineTax);
    taxableAmount = round2(taxableAmount + lineExcl);
    return {
      taxable: l.taxable,
      taxableAmount: lineExcl,
      taxAmount: lineTax,
      totalInclTax,
      lineNet: lineExcl,
      itemId: l.itemId,
      _rate: l.taxRate,
      _inclVat: false,
    };
  });

  // M12: Compute invoice-level VAT consistently per tax-rate bucket so multi-line
  // exclusive and inclusive tax sums match bucket totals without 0.01 drift.
  const exclBucketNets = new Map<number, number>();
  const exclBucketLineTaxSums = new Map<number, number>();
  const exclBucketLargestIdx = new Map<number, { idx: number; net: number }>();

  const inclBucketGrosses = new Map<number, number>();
  const inclBucketLineTaxSums = new Map<number, number>();
  const inclBucketLargestIdx = new Map<number, { idx: number; gross: number }>();

  adjustedLines.forEach((line, idx) => {
    if (!line.taxable || line._rate <= 0) return;
    if (line._inclVat) {
      inclBucketGrosses.set(line._rate, round2((inclBucketGrosses.get(line._rate) || 0) + line.totalInclTax));
      inclBucketLineTaxSums.set(line._rate, round2((inclBucketLineTaxSums.get(line._rate) || 0) + line.taxAmount));
      const currentBest = inclBucketLargestIdx.get(line._rate);
      if (!currentBest || line.totalInclTax > currentBest.gross) {
        inclBucketLargestIdx.set(line._rate, { idx, gross: line.totalInclTax });
      }
      return;
    }
    exclBucketNets.set(line._rate, round2((exclBucketNets.get(line._rate) || 0) + line.taxableAmount));
    exclBucketLineTaxSums.set(line._rate, round2((exclBucketLineTaxSums.get(line._rate) || 0) + line.taxAmount));
    const currentBest = exclBucketLargestIdx.get(line._rate);
    if (!currentBest || line.taxableAmount > currentBest.net) {
      exclBucketLargestIdx.set(line._rate, { idx, net: line.taxableAmount });
    }
  });

  for (const [rate, bucketNet] of exclBucketNets.entries()) {
    const bucketTax = round2(bucketNet * rate);
    const lineTaxSum = exclBucketLineTaxSums.get(rate) || 0;
    const diff = round2(bucketTax - lineTaxSum);
    const target = exclBucketLargestIdx.get(rate);
    if (diff !== 0 && target !== undefined) {
      const targetLine = adjustedLines[target.idx];
      targetLine.taxAmount = round2(Math.max(0, targetLine.taxAmount + diff));
      targetLine.totalInclTax = round2(targetLine.taxableAmount + targetLine.taxAmount);
    }
  }

  for (const [rate, bucketGross] of inclBucketGrosses.entries()) {
    const bucketNet = round2(bucketGross / (1 + rate));
    const bucketTax = round2(bucketGross - bucketNet);
    const lineTaxSum = inclBucketLineTaxSums.get(rate) || 0;
    const diff = round2(bucketTax - lineTaxSum);
    const target = inclBucketLargestIdx.get(rate);
    if (diff !== 0 && target !== undefined) {
      const targetLine = adjustedLines[target.idx];
      const nextTax = round2(Math.max(0, Math.min(targetLine.totalInclTax, targetLine.taxAmount + diff)));
      targetLine.taxAmount = nextTax;
      targetLine.taxableAmount = round2(targetLine.totalInclTax - nextTax);
      targetLine.lineNet = targetLine.taxableAmount;
    }
  }

  const finalTotalExclTax = round2(adjustedLines.reduce((s, l) => s + l.taxableAmount, 0));
  const taxAmount = round2(adjustedLines.reduce((s, l) => s + l.taxAmount, 0));
  const finalLines: Array<LineTaxResult & { itemId: string }> = adjustedLines.map(({ _rate: _r, _inclVat: _i, ...rest }) => rest);

  const finalSubtotal = effectiveDiscount === 0 ? finalTotalExclTax : subtotal;
  const totalInclTax = round2(finalTotalExclTax + taxAmount);

  return {
    lines: finalLines,
    subtotal: finalSubtotal,
    taxableAmount: finalTotalExclTax,
    taxAmount,
    totalInclTax,
    totalExclTax: finalTotalExclTax,
  };
}

/**
 * ضريبة الخصم والإضافة (Reverse Charge) عند التوريد:
 * - تُحتسب 1% على قيمة التوريد (للموردين غير المسجلين).
 * - تُخصم من المورد (يُحمل عليها) بدل أن تُضاف لفاتورة الشراء.
 */
export function computeReverseCharge(taxableAmount: number, rate: number = REVERSE_CHARGE_RATE): number {
  return round2(taxableAmount * rate);
}

/**
 * إضافة الضريبة (addTax): تحويل قيمة صافية إلى شاملة الضريبة.
 */
export function addTax(netAmount: number, rate: number = DEFAULT_VAT_RATE): { tax: number; total: number } {
  const tax = round2(netAmount * rate);
  return { tax, total: round2(netAmount + tax) };
}

/**
 * استخراج الضريبة (extractTax): تحويل قيمة شاملة إلى صافية + ضريبة.
 */
export function extractTax(grossAmount: number, rate: number = DEFAULT_VAT_RATE): { net: number; tax: number } {
  const net = round2(grossAmount / (1 + rate));
  return { net, tax: round2(grossAmount - net) };
}

export { DEFAULT_VAT_RATE, REVERSE_CHARGE_RATE, round2 };

// ============================================================
// بناء عناصر الفاتورة مع ضريبة لكل سطر (مساعد للواجهات)
// ============================================================
export function buildTaxedSaleLines(
  lines: SaleItem[],
  items: Item[],
  defaultTaxRate: number,
  pricesIncludeVat: boolean
): SaleItem[] {
  return lines.map(line => {
    const item = items.find(i => i.id === line.itemId);
    const taxable = item?.taxable ?? true;
    const taxRate = item?.taxRateOverride ?? defaultTaxRate;
    const includesVat = item?.pricesIncludeVat ?? pricesIncludeVat;
    const r = computeLineTax({
      unitPrice: line.unitPrice,
      quantity: line.quantity,
      discount: line.discount,
      taxable,
      taxRate,
      includesVat,
      discountMode: 'line',
    });
    return {
      ...line,
      taxable,
      taxRate,
      taxAmount: r.taxAmount,
      totalInclTax: r.totalInclTax,
      total: r.lineNet,
    };
  });
}

export function buildTaxedPurchaseLines(
  lines: PurchaseItem[],
  items: Item[],
  defaultTaxRate: number,
  pricesIncludeVat: boolean
): PurchaseItem[] {
  return lines.map(line => {
    const item = items.find(i => i.id === line.itemId);
    const taxable = item?.taxable ?? true;
    const taxRate = item?.taxRateOverride ?? defaultTaxRate;
    const includesVat = item?.pricesIncludeVat ?? pricesIncludeVat;
    const r = computeLineTax({
      unitPrice: line.unitPrice,
      quantity: line.quantity,
      discount: line.discount,
      taxable,
      taxRate,
      includesVat,
      discountMode: 'line',
    });
    return {
      ...line,
      taxable,
      taxRate,
      taxAmount: r.taxAmount,
      totalInclTax: r.totalInclTax,
      total: r.lineNet,
    };
  });
}
