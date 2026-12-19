import { describe, expect, it } from 'vitest';
import { createSyncEngine, emptyEnvelope, type SyncEnvelope, type SyncStorage, type SyncTransport } from './syncOperations';

class MemoryStorage implements SyncStorage {
  private readonly values = new Map<string, string>();
  private readonly secureValues = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
  async getSecureItem(key: string) { return this.secureValues.get(key) ?? null; }
  async setSecureItem(key: string, value: string) { this.secureValues.set(key, value); }
  dump() { return [...this.values.values()].join('\n'); }
}

class MemoryTransport<T> implements SyncTransport<T> {
  envelope: SyncEnvelope<T> | null = null;
  online = true;
  writes = 0;
  async read() {
    if (!this.online) throw new Error('Network unavailable');
    return { envelope: this.envelope, etag: this.envelope ? `v${this.envelope.version}` : null, isLegacy: false };
  }
  async write(envelope: SyncEnvelope<T>) {
    if (!this.online) throw new Error('Network unavailable');
    this.writes += 1;
    this.envelope = envelope;
  }
}

describe('operation based synchronization', () => {
  it('keeps an operation in the offline outbox and flushes it after reconnection', async () => {
    const storage = new MemoryStorage(); const transport = new MemoryTransport<{ sale: string }>();
    const engine = createSyncEngine(storage, transport, { deviceId: 'device-a', now: () => '2026-09-03T00:00:00.000Z' });
    engine.enqueueSnapshot({ sale: 'S-1' });
    transport.online = false;
    await expect(engine.flush()).resolves.toEqual({ kind: 'offline', error: 'Network unavailable' });
    expect(engine.getState().queue).toHaveLength(1);
    transport.online = true;
    await expect(engine.flush()).resolves.toEqual({ kind: 'synced', version: 1 });
    expect(transport.envelope?.state).toEqual({ sale: 'S-1' });
    expect(engine.getState().queue).toHaveLength(0);
  });

  it('acknowledges a repeated idempotency key without writing a second time', async () => {
    const storage = new MemoryStorage(); const transport = new MemoryTransport<{ sale: string }>();
    const first = createSyncEngine(storage, transport, { deviceId: 'device-a' });
    const operation = first.enqueueSnapshot({ sale: 'S-1' })!;
    transport.envelope = { ...emptyEnvelope(), version: 1, state: { sale: 'S-1' }, operations: [operation], appliedIdempotencyKeys: [operation.idempotencyKey] };
    await expect(first.flush()).resolves.toEqual({ kind: 'synced', version: 1 });
    expect(transport.writes).toBe(0);
    expect(first.getState().queue).toHaveLength(0);
  });

  it('serializes concurrent flushes so one idempotency key is written once', async () => {
    const storage = new MemoryStorage(); const transport = new MemoryTransport<{ sale: string }>();
    const engine = createSyncEngine(storage, transport, { deviceId: 'device-a' });
    engine.enqueueSnapshot({ sale: 'S-1' });
    await Promise.all([engine.flush(), engine.flush()]);
    expect(transport.writes).toBe(1);
    expect(transport.envelope?.appliedIdempotencyKeys).toHaveLength(1);
  });

  it('preserves operation order when an edit arrives during an in-flight sync', async () => {
    const storage = new MemoryStorage(); const transport = new MemoryTransport<{ sale: string }>();
    const engineRef: { current: ReturnType<typeof createSyncEngine<{ sale: string }>> | null } = { current: null };
    const originalWrite = transport.write.bind(transport);
    let injected = false;
    transport.write = async (envelope) => {
      if (!injected) {
        injected = true;
        engineRef.current?.enqueueSnapshot({ sale: 'S-2' });
      }
      await originalWrite(envelope);
    };
    const engine = createSyncEngine(storage, transport, { deviceId: 'device-a' });
    engineRef.current = engine;
    engine.enqueueSnapshot({ sale: 'S-1' });
    await expect(engine.flush()).resolves.toEqual({ kind: 'synced', version: 2 });
    expect(transport.envelope?.operations.map((operation) => operation.payload.sale)).toEqual(['S-1', 'S-2']);
    expect(transport.envelope?.state).toEqual({ sale: 'S-2' });
  });

  it('does not persist PII, credentials, payloads, or conflict snapshots in localStorage', async () => {
    const storage = new MemoryStorage(); const transport = new MemoryTransport<{ customer: { email: string; phone: string }; token: string }>();
    const engine = createSyncEngine(storage, transport, { deviceId: 'device-a' });
    engine.enqueueSnapshot({ customer: { email: 'customer@example.com', phone: '+201234567890' }, token: 'ghp_abcdefghijklmnopqrstuvwxyz1234567890' });
    transport.online = false;
    await engine.flush();
    expect(engine.getState().queue).toHaveLength(1);
    expect(storage.dump()).not.toContain('customer@example.com');
    expect(storage.dump()).not.toContain('+201234567890');
    expect(storage.dump()).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz1234567890');
  });

  it('restores a real application snapshot from the durable outbox without putting its PII in localStorage', async () => {
    const storage = new MemoryStorage();
    const transport = new MemoryTransport<{ customers: Array<{ email: string; phone: string }>; company: { name: string } }>();
    const payload = {
      customers: [{ email: 'cashier.customer@example.com', phone: '+201001234567' }],
      company: { name: 'Fatora ERP' },
    };
    const first = createSyncEngine(storage, transport, { deviceId: 'device-a' });
    first.enqueueSnapshot(payload);
    transport.online = false;
    await expect(first.flush()).resolves.toMatchObject({ kind: 'offline' });
    expect(storage.dump()).not.toContain('cashier.customer@example.com');
    expect(storage.dump()).not.toContain('+201001234567');

    const restarted = createSyncEngine(storage, transport, { deviceId: 'device-a' });
    await restarted.ready();
    expect(restarted.getState().queue).toHaveLength(1);
    expect(restarted.getState().queue[0]?.payload).toEqual(payload);
    transport.online = true;
    await expect(restarted.flush()).resolves.toEqual({ kind: 'synced', version: 1 });
    expect(transport.envelope?.state).toEqual(payload);
  });

  it('does not report success when durable outbox persistence fails', async () => {
    const storage = new MemoryStorage();
    storage.setSecureItem = async () => { throw new Error('Secure storage unavailable'); };
    const transport = new MemoryTransport<{ sale: string }>();
    const engine = createSyncEngine(storage, transport, { deviceId: 'device-a' });
    engine.enqueueSnapshot({ sale: 'S-1' });

    await expect(engine.flush()).resolves.toEqual({ kind: 'offline', error: 'Secure storage unavailable' });
    expect(transport.writes).toBe(0);
  });

  it('preserves the durable queue when reading it fails during restart', async () => {
    const storage = new MemoryStorage();
    let writes = 0;
    storage.getSecureItem = async () => { throw new Error('Storage read failed'); };
    storage.setSecureItem = async () => { writes += 1; };
    const transport = new MemoryTransport<{ sale: string }>();
    const engine = createSyncEngine(storage, transport, { deviceId: 'device-a' });
    engine.enqueueSnapshot({ sale: 'S-2' });
    await expect(engine.flush()).resolves.toEqual({ kind: 'offline', error: 'Storage read failed' });
    expect(writes).toBe(0);
    expect(transport.writes).toBe(0);
    expect(engine.getState().queue).toHaveLength(1);
  });

  it('does not erase malformed durable records on hydration', async () => {
    const storage = new MemoryStorage();
    let writes = 0;
    storage.getSecureItem = async () => '[{"kind":"unknown","payload":{"sale":"preserve-me"}}]';
    storage.setSecureItem = async () => { writes += 1; };
    const transport = new MemoryTransport<{ sale: string }>();
    const engine = createSyncEngine(storage, transport, { deviceId: 'device-a' });
    await expect(engine.flush()).resolves.toMatchObject({ kind: 'offline', error: expect.stringContaining('preserved') });
    expect(writes).toBe(0);
    expect(transport.writes).toBe(0);
  });

  it('detects concurrent versions and requires an explicit resolution before retrying', async () => {
    const storage = new MemoryStorage(); const transport = new MemoryTransport<{ sale: string }>();
    const engine = createSyncEngine(storage, transport, { deviceId: 'device-a' });
    engine.enqueueSnapshot({ sale: 'local' });
    transport.envelope = { ...emptyEnvelope(), version: 1, state: { sale: 'remote' } };
    const result = await engine.flush();
    expect(result.kind).toBe('conflict');
    expect(engine.getState().conflict?.remoteVersion).toBe(1);
    expect(transport.writes).toBe(0);
    engine.resolveConflict('keep_local');
    await expect(engine.flush()).resolves.toEqual({ kind: 'synced', version: 2 });
    expect(transport.envelope?.state).toEqual({ sale: 'local' });
  });

  it('refuses to overwrite a legacy cloud backup without an explicit migration', async () => {
    const storage = new MemoryStorage();
    const transport: SyncTransport<{ sale: string }> = {
      read: async () => ({ envelope: null, etag: 'legacy', isLegacy: true }),
      write: async () => { throw new Error('must not write'); },
    };
    const engine = createSyncEngine(storage, transport, { deviceId: 'device-a' });
    engine.enqueueSnapshot({ sale: 'local' });
    const result = await engine.flush();
    expect(result.kind).toBe('conflict');
    expect(engine.getState().conflict?.reason).toBe('remote_data_is_legacy');
    expect(engine.getState().queue).toHaveLength(1);
    engine.resolveConflict('keep_local');
    // The explicit choice writes a new operation-log file; it does not mutate
    // the legacy backup itself.
    const upgradedTransport = new MemoryTransport<{ sale: string }>();
    const upgrader = createSyncEngine(storage, upgradedTransport, { deviceId: 'device-a' });
    await expect(upgrader.flush()).resolves.toEqual({ kind: 'synced', version: 1 });
    expect(upgradedTransport.envelope?.state).toEqual({ sale: 'local' });
  });

  it('F14: auto-advances without false conflict when remote is ahead with an identical payload', async () => {
    const storage = new MemoryStorage();
    const transport = new MemoryTransport<{ sale: string }>();
    const engine = createSyncEngine(storage, transport, { deviceId: 'device-a' });
    engine.enqueueSnapshot({ sale: 'same-state' });
    transport.envelope = { ...emptyEnvelope(), version: 5, state: { sale: 'same-state' } };

    const result = await engine.flush();
    expect(result).toEqual({ kind: 'synced', version: 5 });
    expect(engine.getState().conflict).toBeNull();
    expect(engine.getState().knownVersion).toBe(5);
    expect(transport.writes).toBe(0);
  });

  it('F14: clearConflict permanently clears conflict state on backup restore or external sync', async () => {
    const storage = new MemoryStorage();
    const transport = new MemoryTransport<{ sale: string }>();
    const engine = createSyncEngine(storage, transport, { deviceId: 'device-a' });
    engine.enqueueSnapshot({ sale: 'local' });
    transport.envelope = { ...emptyEnvelope(), version: 3, state: { sale: 'remote' } };
    expect((await engine.flush()).kind).toBe('conflict');
    expect(engine.getState().conflict).not.toBeNull();

    engine.clearConflict({ sale: 'restored-backup' });
    expect(engine.getState().conflict).toBeNull();
    expect(engine.getState().lastError).toBeNull();
    expect(engine.getState().queue).toHaveLength(0);
  });
});
