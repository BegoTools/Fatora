import type { AppState } from '@/types';
import { createSignedBackup, restoreSignedBackup } from '@/db/backup';

/**
 * Local-only operational diagnostics. Entries deliberately contain no request
 * bodies, stack traces, or user-provided values, so exporting diagnostics never
 * leaks customer, employee, supplier, or authentication information.
 */
export type ReliabilitySeverity = 'info' | 'warning' | 'error';

export interface ReliabilityEvent {
  id: string;
  occurredAt: string;
  severity: ReliabilitySeverity;
  code: string;
  area: string;
  message: string;
  context?: Record<string, string | number | boolean>;
}

const MAX_EVENTS = 100;
const SENSITIVE_KEY = /(password|token|secret|authorization|cookie|email|phone|address|name|customer|supplier|employee|user|message|description|content|body)/i;
const PII_VALUE = /(?:\+?\d[\d\s().-]{6,}\d)|(?:[\w.+-]+@[\w.-]+\.[a-z]{2,})/i;
const CONTROL_CHARS = /[\r\n\t]+/g;

function sanitizeDiagnosticIdentifier(value: string, fallback: string): string {
  // `code` and `area` are intended to be developer-owned constants, but this
  // guard keeps a caller from accidentally turning an email address or phone
  // number into a durable diagnostic label.
  if (PII_VALUE.test(value)) return fallback;
  return value.replace(/[^a-z0-9_.-]/gi, '_').slice(0, 80) || fallback;
}

function makeId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `reliability-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function sanitizeDiagnosticContext(input: unknown): Record<string, string | number | boolean> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const safe: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(key)) continue;
    if (typeof value === 'string') {
      const normalized = value.replace(CONTROL_CHARS, ' ').trim();
      if (normalized && !PII_VALUE.test(normalized)) safe[key.slice(0, 64)] = normalized.slice(0, 160);
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      safe[key.slice(0, 64)] = value;
    } else if (typeof value === 'boolean') {
      safe[key.slice(0, 64)] = value;
    }
  }
  return Object.keys(safe).length ? safe : undefined;
}

export function createLocalErrorMonitor(now: () => Date = () => new Date()) {
  let events: ReliabilityEvent[] = [];

  const record = (event: Omit<ReliabilityEvent, 'id' | 'occurredAt' | 'context'> & { context?: unknown }): ReliabilityEvent => {
    const entry: ReliabilityEvent = {
      id: makeId(),
      occurredAt: now().toISOString(),
      severity: event.severity,
      code: sanitizeDiagnosticIdentifier(event.code, 'unknown'),
      area: sanitizeDiagnosticIdentifier(event.area, 'app'),
      // Never preserve exception text: it can include PII from an API or form.
      // `code` and `area` are the support-facing, developer-controlled detail.
      message: 'Operational event recorded locally',
      context: sanitizeDiagnosticContext(event.context),
    };
    events = [...events, entry].slice(-MAX_EVENTS);
    return entry;
  };

  return {
    record,
    list: (): readonly ReliabilityEvent[] => events,
    clear: (): void => { events = []; },
    exportJson: (): string => JSON.stringify({ schemaVersion: 1, events }),
  };
}

/** Shared in-memory monitor; it has no network, IndexedDB, or Supabase dependency. */
export const localErrorMonitor = createLocalErrorMonitor();

export interface BackupHealthDependencies {
  createBackup: (state: AppState) => Promise<string>;
  restoreBackup: (backup: string) => Promise<{ ok: true; state: AppState } | { ok: false; error: string }>;
}

export type BackupHealthResult =
  | { ok: true; checkedAt: string; bytes: number; documentCounts: Record<string, number> }
  | { ok: false; checkedAt: string; code: 'backup_create_failed' | 'restore_failed' | 'round_trip_mismatch' };

function backupShape(state: AppState): Record<string, number> {
  return {
    items: state.items.length,
    customers: state.customers.length,
    suppliers: state.suppliers.length,
    salesInvoices: state.salesInvoices.length,
    purchaseInvoices: state.purchaseInvoices.length,
    transactions: state.transactions.length,
  };
}

/** Runs an in-memory backup/restore round trip. It never writes, uploads, or mutates state. */
export async function checkBackupHealth(
  state: AppState,
  dependencies: BackupHealthDependencies,
  now: () => Date = () => new Date(),
): Promise<BackupHealthResult> {
  const checkedAt = now().toISOString();
  // Dependencies are injectable for tests and future backup backends. Never
  // give one a reference to the live application state: even a defective
  // implementation must not be able to alter what the caller is using.
  // AppState is deliberately JSON-serializable because it is backup data.
  let expectedState: string;
  let backupInput: AppState;
  try {
    expectedState = JSON.stringify(state);
    backupInput = JSON.parse(expectedState) as AppState;
  } catch {
    return { ok: false, checkedAt, code: 'backup_create_failed' };
  }
  let backup: string;
  try {
    backup = await dependencies.createBackup(backupInput);
  } catch {
    return { ok: false, checkedAt, code: 'backup_create_failed' };
  }

  let restored: Awaited<ReturnType<BackupHealthDependencies['restoreBackup']>>;
  try {
    restored = await dependencies.restoreBackup(backup);
  } catch {
    return { ok: false, checkedAt, code: 'restore_failed' };
  }
  if (!restored.ok) return { ok: false, checkedAt, code: 'restore_failed' };

  // JSON equality catches accidental omissions while avoiding references/mutation.
  if (JSON.stringify(restored.state) !== expectedState) {
    return { ok: false, checkedAt, code: 'round_trip_mismatch' };
  }
  return { ok: true, checkedAt, bytes: new TextEncoder().encode(backup).byteLength, documentCounts: backupShape(state) };
}

/** Production-ready local round trip using the application's signed backup format. */
export function checkLocalBackupHealth(state: AppState): Promise<BackupHealthResult> {
  return checkBackupHealth(state, { createBackup: createSignedBackup, restoreBackup: restoreSignedBackup });
}

/** Safe fixture labels for demos/tests; deliberately contains no real contact, payment, or login data. */
export function getSafeDemoDataset() {
  return {
    disclaimer: 'Synthetic demonstration data only. Do not use it for production decisions.',
    categories: [{ id: 'demo-category-stationery', name: 'Demo Stationery' }],
    items: [{ id: 'demo-item-notebook', sku: 'DEMO-NB-001', name: 'Demo Notebook', unitPrice: 25, quantity: 12 }],
    customers: [{ id: 'demo-customer-walk-in', label: 'Walk-in Demo Customer' }],
  } as const;
}
