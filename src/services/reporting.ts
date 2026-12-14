import type { AppState } from '@/types';

export function isPosted(record: { lifecycleStatus?: string }): boolean {
  return (record.lifecycleStatus || 'posted') === 'posted';
}

export function toLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getDocumentDate(record: { businessDate?: string; date?: string; postedAt?: string; createdAt?: string }): string {
  const raw = record.businessDate || record.date || record.postedAt || record.createdAt || '';
  return raw ? raw.slice(0, 10) : '';
}

export function inDateRange(createdAt: string, from: string, to: string): boolean {
  const day = createdAt.slice(0, 10);
  return (!from || day >= from) && (!to || day <= to);
}

export function formatChartAmount(value: number): string {
  return Math.abs(value) >= 1000 ? `${Number((value / 1000).toFixed(1))}k` : String(value);
}

// Resolve only at posting time. Never reinterpret historical timestamps on another device.
export function businessDay(state: Pick<AppState, 'branches' | 'activeBranchId'>, instant = new Date().toISOString(), branchId = state.activeBranchId) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(instant)) return instant;
  const date = new Date(instant);
  if (!Number.isFinite(date.valueOf())) return '';
  const timeZone = state.branches?.find(branch => branch.id === branchId)?.timeZone;
  if (!timeZone) return toLocalDateKey(date);
  return new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export function validDay(day: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
}
