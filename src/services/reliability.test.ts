import { describe, expect, it } from 'vitest';
import { getDefaultState } from '@/db';
import { createSignedBackup, restoreSignedBackup } from '@/db/backup';
import { checkBackupHealth, createLocalErrorMonitor, getSafeDemoDataset, sanitizeDiagnosticContext } from './reliability';

describe('local reliability controls', () => {
  it('redacts PII and exports only local, safe diagnostic fields', () => {
    const context = sanitizeDiagnosticContext({
      email: 'person@example.com', phone: '+20 100 123 4567', retry: 2, online: false, traceId: 'abc-123',
    });
    expect(context).toEqual({ retry: 2, online: false, traceId: 'abc-123' });

    const monitor = createLocalErrorMonitor(() => new Date('2026-09-03T10:00:00.000Z'));
    monitor.record({ severity: 'error', code: 'sync failed!', area: 'cloud sync', message: 'Retry later\nwith safe status', context: { email: 'person@example.com', retry: 1 } });
    const exported = monitor.exportJson();
    expect(exported).not.toContain('person@example.com');
    expect(monitor.list()[0]).toMatchObject({ code: 'sync_failed_', area: 'cloud_sync', message: 'Operational event recorded locally', context: { retry: 1 } });

    monitor.record({ severity: 'error', code: 'sync-person@example.com', area: '+20 100 123 4567', message: 'sensitive' });
    expect(monitor.list()[1]).toMatchObject({ code: 'unknown', area: 'app' });
    expect(monitor.exportJson()).not.toContain('person@example.com');
  });

  it('proves a signed backup can be restored without writing or mutating application state', async () => {
    const state = getDefaultState();
    state.items.push({ id: 'item-1', name: 'Demo', nameAr: 'تجريبي' } as never);
    const before = JSON.stringify(state);
    const result = await checkBackupHealth(state, { createBackup: createSignedBackup, restoreBackup: restoreSignedBackup }, () => new Date('2026-09-03T10:00:00.000Z'));
    expect(result).toMatchObject({ ok: true, documentCounts: { items: 1, customers: 0 } });
    expect(JSON.stringify(state)).toBe(before);
  });

  it('reports failed mock restores distinctly', async () => {
    const result = await checkBackupHealth(getDefaultState(), {
      createBackup: async () => 'mock-backup',
      restoreBackup: async () => ({ ok: false as const, error: 'corrupted' }),
    });
    expect(result).toMatchObject({ ok: false, code: 'restore_failed' });
  });

  it('reports a thrown restore error without leaking exception content', async () => {
    const result = await checkBackupHealth(getDefaultState(), {
      createBackup: async () => 'synthetic backup',
      restoreBackup: async () => { throw new Error('private document content'); },
    });
    expect(result).toMatchObject({ ok: false, code: 'restore_failed' });
    expect(JSON.stringify(result)).not.toContain('private document content');
  });

  it('isolates the live state from a defective backup dependency', async () => {
    const state = getDefaultState();
    const before = JSON.stringify(state);
    const result = await checkBackupHealth(state, {
      createBackup: async (candidate) => {
        candidate.items.push({ id: 'mutated-by-backend' } as never);
        return JSON.stringify(candidate);
      },
      restoreBackup: async (backup) => ({ ok: true as const, state: JSON.parse(backup) }),
    });

    expect(result).toMatchObject({ ok: false, code: 'round_trip_mismatch' });
    expect(JSON.stringify(state)).toBe(before);
  });

  it('provides explicitly synthetic demo records without contact details', () => {
    const demo = getSafeDemoDataset();
    expect(demo.customers[0].label).toContain('Demo');
    expect(JSON.stringify(demo)).not.toMatch(/@|\+20|\b01\d{8}\b/);
  });
});
