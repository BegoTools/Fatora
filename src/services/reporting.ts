export function isPosted(record: { lifecycleStatus?: string }): boolean {
  return (record.lifecycleStatus || 'posted') === 'posted';
}

export function toLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getDocumentDate(record: { date?: string; postedAt?: string; createdAt?: string }): string {
  const raw = record.date || record.postedAt || record.createdAt || '';
  return raw ? raw.slice(0, 10) : '';
}

export function inDateRange(createdAt: string, from: string, to: string): boolean {
  const day = createdAt.slice(0, 10);
  return (!from || day >= from) && (!to || day <= to);
}

export function formatChartAmount(value: number): string {
  return Math.abs(value) >= 1000 ? `${Number((value / 1000).toFixed(1))}k` : String(value);
}
