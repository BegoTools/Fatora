export function isPosted(record: { lifecycleStatus?: string }): boolean {
  return (record.lifecycleStatus || 'posted') === 'posted';
}

export function inDateRange(createdAt: string, from: string, to: string): boolean {
  const day = createdAt.slice(0, 10);
  return (!from || day >= from) && (!to || day <= to);
}

export function formatChartAmount(value: number): string {
  return Math.abs(value) >= 1000 ? `${Number((value / 1000).toFixed(1))}k` : String(value);
}
