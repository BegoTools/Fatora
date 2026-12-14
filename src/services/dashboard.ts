import type { AppState, SaleInvoice } from '@/types';
import { round2 } from '@/lib/money';
import { getDocumentDate, isPosted, toLocalDateKey } from './reporting';

export type DashboardRange = 'week' | 'month' | 'year';
type SalesData = Pick<AppState, 'salesInvoices' | 'returns' | 'exchanges'>;

// Entries in the general ledger can cover other branches and cashiers.
// Use only the documents in the selected scope for operational metrics.
export function dailyNetSales(data: SalesData) {
  const totals = new Map<string, number>();
  const net = (value: number, vat = 0) => Math.max(0, round2(value - vat));
  const add = (timestamp: string, amount: number) => {
    if (typeof timestamp !== 'string' || !Number.isFinite(amount)) return;
    const date = timestamp.slice(0, 10);
    totals.set(date, round2((totals.get(date) ?? 0) + amount));
  };
  for (const sale of data.salesInvoices) {
    const reversal = sale.lifecycleStatus === 'reversed' && sale.reversedAt;
    if (!isPosted(sale) && !reversal) continue;
    const amount = net(sale.total, sale.taxAmount);
    add(getDocumentDate(sale), amount);
    if (reversal) add(sale.reversalDate || reversal, -amount);
  }
  for (const ret of data.returns || []) add(getDocumentDate(ret), -net(ret.total, ret.taxAmount));
  for (const ex of data.exchanges || []) {
    add(getDocumentDate(ex), net(ex.newTotal, ex.newTaxAmount) - net(ex.returnedTotal, ex.returnedTaxAmount));
  }
  return totals;
}

export function salesSeries(totals: Map<string, number>, range: DashboardRange, today: Date, locale: string) {
  const year = today.getFullYear();
  const month = today.getMonth();
  const date = today.getDate();
  const periods = range === 'year' ? 12 : range === 'week' ? 7 : 4;
  const days = range === 'week' ? 1 : 7;
  return Array.from({ length: periods }, (_, i) => {
    const offset = periods - i - 1;
    const start = range === 'year'
      ? new Date(year, month - offset, 1)
      : new Date(year, month, date - days * (offset + 1) + 1);
    const end = range === 'year'
      ? offset === 0 ? today : new Date(year, month - offset + 1, 0)
      : new Date(year, month, date - days * offset);
    let sales = 0;
    for (const day = new Date(start); day <= end; day.setDate(day.getDate() + 1)) {
      sales += totals.get(toLocalDateKey(day)) ?? 0;
    }
    const format: Intl.DateTimeFormatOptions = range === 'year' ? { month: 'short' }
      : range === 'week' ? { weekday: 'short' } : { day: 'numeric', month: 'short' };
    return { day: start.toLocaleDateString(locale, format), sales: round2(sales), from: toLocalDateKey(start), to: toLocalDateKey(end) };
  });
}

export function productBreakdown(data: Pick<AppState, 'items' | 'categories'>, sales: SaleInvoice[], arabic: boolean) {
  const items = new Map(data.items.map(item => [item.id, item]));
  const categories = new Map(data.categories.map(category => [category.id, category]));
  const byItem = new Map<string, { name: string; nameAr: string; quantity: number; revenue: number }>();
  const byCategory = new Map<string, number>();
  for (const invoice of sales) {
    for (const line of invoice.items) {
      const item = items.get(line.itemId);
      const entry = byItem.get(line.itemId) ?? {
        name: item?.name || line.itemName, nameAr: item?.nameAr || line.itemName, quantity: 0, revenue: 0,
      };
      entry.quantity = round2(entry.quantity + line.quantity);
      entry.revenue = round2(entry.revenue + line.total);
      byItem.set(line.itemId, entry);
    }
  }
  for (const [id, item] of byItem) {
    let category = categories.get(items.get(id)?.categoryId ?? '');
    const visited = new Set<string>();
    while (category?.parentId && !visited.has(category.id)) {
      visited.add(category.id);
      category = categories.get(category.parentId);
    }
    const key = category?.id ?? '';
    byCategory.set(key, round2((byCategory.get(key) || 0) + item.revenue));
  }
  const salesByCategory = Array.from(byCategory, ([id, value]) => {
    const cat = categories.get(id);
    const name = cat ? (arabic ? cat.nameAr || cat.name : cat.name) : arabic ? 'بدون تصنيف' : 'Uncategorized';
    return { name, value };
  }).filter(row => row.value > 0).sort((a, b) => b.value - a.value);
  const topItems = [...byItem.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 5);
  return { topItems, salesByCategory };
}
