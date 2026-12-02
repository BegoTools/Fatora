import { describe, expect, it } from 'vitest';
import { getDefaultState } from '@/db';
import { checkLocalBackupHealth } from '@/services/reliability';
import { createSyncEngine, type SyncEnvelope, type SyncStorage, type SyncTransport } from '@/services/syncOperations';
import { PosDeviceHub } from '@/services/posDevices';

class MemoryStorage implements SyncStorage {
  private readonly values = new Map<string, string>();
  private readonly secureValues = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
  removeItem(key: string): void { this.values.delete(key); }
  async getSecureItem(key: string): Promise<string | null> { return this.secureValues.get(key) ?? null; }
  async setSecureItem(key: string, value: string): Promise<void> { this.secureValues.set(key, value); }
  dumpLocalStorage(): string { return [...this.values.values()].join('\n'); }
}

class ToggleTransport implements SyncTransport<{ document: string }> {
  online = false;
  envelope: SyncEnvelope<{ document: string }> | null = null;
  async read() {
    if (!this.online) throw new Error('offline');
    return { envelope: this.envelope, etag: this.envelope ? `v${this.envelope.version}` : null, isLegacy: false };
  }
  async write(envelope: SyncEnvelope<{ document: string }>): Promise<void> {
    if (!this.online) throw new Error('offline');
    this.envelope = envelope;
  }
}

describe('local operational acceptance', () => {
  it('preserves a cashier operation through offline work, a local health check, device recovery, and an application restart', async () => {
    const storage = new MemoryStorage();
    const transport = new ToggleTransport();
    const state = getDefaultState();
    state.items.push({ id: 'e2e-item', name: 'E2E item', nameAr: 'صنف اختبار' } as never);
    state.customers.push({
      id: 'e2e-customer', name: 'E2E Customer', nameAr: 'عميل اختبار',
      email: 'e2e.customer@example.com', phone: '+201012345678', balance: 0,
    } as never);
    const before = JSON.stringify(state);

    const offlineEngine = createSyncEngine(storage, transport, {
      deviceId: 'e2e-device', now: () => '2026-09-03T00:00:00.000Z',
    });
    offlineEngine.enqueueSnapshot({ document: before });
    await expect(offlineEngine.flush()).resolves.toMatchObject({ kind: 'offline' });
    expect(offlineEngine.getState().queue).toHaveLength(1);

    await expect(checkLocalBackupHealth(state)).resolves.toMatchObject({ ok: true, documentCounts: { items: 1 } });
    expect(JSON.stringify(state)).toBe(before);

    let printerOnline = false;
    let calls = 0;
    const hub = new PosDeviceHub({ drivers: {
      print: async () => {
        calls += 1;
        if (!printerOnline) throw new Error('printer unavailable');
      },
    } });
    await expect(hub.connect('printer')).resolves.toMatchObject({ ok: true });
    await expect(hub.print('e2e-print-1', 'receipt')).resolves.toMatchObject({ ok: false, code: 'DEVICE_ERROR', duplicate: false });
    await expect(hub.print('e2e-print-1', 'receipt')).resolves.toMatchObject({ ok: false, code: 'DEVICE_ERROR', duplicate: true });
    expect(calls).toBe(1);

    printerOnline = true;
    await expect(hub.connect('printer')).resolves.toMatchObject({ ok: true });
    await expect(hub.print('e2e-print-2', 'recovery receipt')).resolves.toMatchObject({ ok: true, duplicate: false });
    expect(calls).toBe(2);

    transport.online = true;
    const restartedEngine = createSyncEngine(storage, transport, { deviceId: 'e2e-device' });
    await restartedEngine.ready();
    expect(restartedEngine.getState().queue).toHaveLength(1);
    expect(storage.dumpLocalStorage()).not.toContain(before);
    expect(storage.dumpLocalStorage()).not.toContain('e2e.customer@example.com');
    expect(storage.dumpLocalStorage()).not.toContain('+201012345678');
    await expect(restartedEngine.flush()).resolves.toEqual({ kind: 'synced', version: 1 });
    expect(transport.envelope?.state).toEqual({ document: before });
    expect(restartedEngine.getState().queue).toHaveLength(0);
  });
});
