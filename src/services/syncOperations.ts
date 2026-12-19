/**
 * Operation based cloud synchronisation.
 *
 * The application is intentionally the source of truth while offline.  A
 * snapshot is carried inside an immutable operation because the legacy state
 * reducer does not expose domain-level actions to this layer yet.  Crucially,
 * snapshots are never written over a newer remote version: they are queued,
 * version checked, and surfaced as a conflict for an explicit choice.
 */

import { idbGet, idbSet } from '@/db/idb';

export const SYNC_ENVELOPE_FILE = 'fatora_sync_operations.json';
export const SYNC_QUEUE_KEY = 'fatora_sync_operation_queue_v1';
export const SYNC_STATE_KEY = 'fatora_sync_operation_state_v1';
/**
 * Payloads live in the application's durable database, never in browser
 * localStorage.  The latter contains diagnostics only and is deliberately
 * safe to inspect or copy into a support report.
 */
export const SYNC_SECURE_QUEUE_KEY = 'fatora_sync_operation_queue_v2';
const MAX_APPLIED_KEYS = 500;

export interface SyncOperation<T = unknown> {
  id: string;
  idempotencyKey: string;
  kind: 'state_snapshot';
  baseVersion: number;
  createdAt: string;
  deviceId: string;
  payload: T;
}

export interface SyncEnvelope<T = unknown> {
  schemaVersion: 1;
  version: number;
  state: T | null;
  operations: SyncOperation<T>[];
  appliedIdempotencyKeys: string[];
}

export interface SyncConflict<T = unknown> {
  operation: SyncOperation<T>;
  remoteVersion: number;
  detectedAt: string;
  reason: 'remote_version_advanced' | 'remote_data_is_legacy';
}

export interface SyncRuntimeState<T = unknown> {
  queue: SyncOperation<T>[];
  knownVersion: number;
  lastPayloadHash: string | null;
  lastError: string | null;
  conflict: SyncConflict<T> | null;
  legacyMigrationApproved: boolean;
}

export interface SyncStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
  /** Optional secure-store adapter for desktop hosts and deterministic tests. */
  getSecureItem?(key: string): Promise<string | null>;
  setSecureItem?(key: string, value: string): Promise<void>;
}

export interface SyncTransport<T = unknown> {
  read(): Promise<{ envelope: SyncEnvelope<T> | null; etag: string | null; isLegacy: boolean }>;
  write(envelope: SyncEnvelope<T>, etag: string | null): Promise<void>;
}

export type SyncFlushResult<T = unknown> =
  | { kind: 'synced'; version: number }
  | { kind: 'idle'; version: number }
  | { kind: 'offline'; error: string }
  | { kind: 'conflict'; conflict: SyncConflict<T> };

function defaultRuntimeState<T>(): SyncRuntimeState<T> {
  return { queue: [], knownVersion: 0, lastPayloadHash: null, lastError: null, conflict: null, legacyMigrationApproved: false };
}

function scopedKey(baseKey: string, scopeKey?: string): string {
  return scopeKey ? `${baseKey}:${scopeKey}` : baseKey;
}

function parseRuntimeState<T>(storage: SyncStorage, stateStorageKey: string): SyncRuntimeState<T> {
  try {
    const raw = storage.getItem(stateStorageKey);
    if (!raw) return defaultRuntimeState<T>();
    const value = JSON.parse(raw) as Partial<SyncRuntimeState<T>>;
    return {
      queue: [],
      knownVersion: Number.isSafeInteger(value.knownVersion) && value.knownVersion! >= 0 ? value.knownVersion! : 0,
      lastPayloadHash: typeof value.lastPayloadHash === 'string' ? value.lastPayloadHash : null,
      lastError: typeof value.lastError === 'string' ? value.lastError : null,
      conflict: value.conflict ?? null,
      legacyMigrationApproved: value.legacyMigrationApproved === true,
    };
  } catch {
    return defaultRuntimeState<T>();
  }
}

function parseQueue<T>(raw: string | null): SyncOperation<T>[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(parsed)) throw new Error('Invalid durable queue');
    const valid = parsed.filter((operation): operation is SyncOperation<T> => Boolean(
      operation && typeof operation === 'object'
      && typeof (operation as SyncOperation<T>).id === 'string'
      && typeof (operation as SyncOperation<T>).idempotencyKey === 'string'
      && (operation as SyncOperation<T>).kind === 'state_snapshot'
      && Number.isSafeInteger((operation as SyncOperation<T>).baseVersion)
      && (operation as SyncOperation<T>).baseVersion >= 0
      && 'payload' in operation,
    ));
    if (valid.length !== parsed.length) throw new Error('Invalid durable queue');
    return valid;
  } catch {
    throw new Error('Durable synchronization queue is unreadable; existing data was preserved.');
  }
}

async function readDurableQueue<T>(storage: SyncStorage, queueStorageKey: string): Promise<SyncOperation<T>[]> {
  // A host adapter is usable only when it can both read and write.  Using a
  // half-configured adapter would write to IndexedDB then read from the host
  // store (or vice versa) after restart, silently losing the outbox.
  const raw = storage.getSecureItem && storage.setSecureItem
    ? await storage.getSecureItem(queueStorageKey)
    : await idbGet<string>(queueStorageKey, true);
  return parseQueue<T>(raw);
}

async function writeDurableQueue<T>(storage: SyncStorage, queueStorageKey: string, queue: SyncOperation<T>[]): Promise<void> {
  const value = JSON.stringify(queue);
  if (storage.getSecureItem && storage.setSecureItem) {
    await storage.setSecureItem(queueStorageKey, value);
    return;
  }
  await idbSet(queueStorageKey, value, true);
}

function persistDiagnostics<T>(storage: SyncStorage, stateStorageKey: string, runtime: SyncRuntimeState<T>): void {
  storage.setItem(stateStorageKey, JSON.stringify({
    knownVersion: runtime.knownVersion,
    // Never persist raw state (or a conflict containing raw state) in
    // diagnostics. The fingerprint is non-reversible and only deduplicates
    // the current logical snapshot.
    lastPayloadHash: runtime.lastPayloadHash,
    lastError: runtime.lastError ? 'Synchronization failed. Check connectivity and retry.' : null,
    conflict: null,
    legacyMigrationApproved: runtime.legacyMigrationApproved,
  }));
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown synchronization error';
}

function payloadFingerprint(value: string): string {
  // FNV-1a is used solely as a non-reversible local deduplication fingerprint,
  // never as a cryptographic integrity or security primitive.
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function createSyncEngine<T>(
  storage: SyncStorage,
  transport: SyncTransport<T>,
  options: { deviceId?: string; now?: () => string; scopeKey?: string } = {},
) {
  const stateStorageKey = scopedKey(SYNC_STATE_KEY, options.scopeKey);
  const queueStorageKey = scopedKey(SYNC_SECURE_QUEUE_KEY, options.scopeKey);
  const runtime = parseRuntimeState<T>(storage, stateStorageKey);
  // v1 placed safe-looking payloads in localStorage.  Delete it rather than
  // attempting to migrate potentially sensitive historical data.
  storage.removeItem?.(SYNC_QUEUE_KEY);
  if (!storage.removeItem) storage.setItem(SYNC_QUEUE_KEY, '[]');
  const now = options.now ?? (() => new Date().toISOString());
  const deviceId = options.deviceId ?? getOrCreateDeviceId(storage);
  let inFlightOperationId: string | null = null;
  let activeFlush: Promise<SyncFlushResult<T>> | null = null;
  let hydrated = false;
  let pendingBeforeHydration: SyncOperation<T>[] = [];
  let outboxWrites: Promise<void> = Promise.resolve();

  const snapshot = () => structuredClone({
    ...runtime,
    queue: hydrated ? runtime.queue : [...runtime.queue, ...pendingBeforeHydration],
  }) as SyncRuntimeState<T>;
  const save = () => {
    persistDiagnostics(storage, stateStorageKey, runtime);
    if (!hydrated) return;
    const queueSnapshot = structuredClone(runtime.queue) as SyncOperation<T>[];
    // Serial writes preserve the exact operation order even when a user edits
    // data while the previous persistence transaction is completing.
    outboxWrites = outboxWrites
      .catch(() => undefined)
      .then(() => writeDurableQueue(storage, queueStorageKey, queueSnapshot));
    void outboxWrites.catch(() => { runtime.lastError = 'Durable synchronization storage failed.'; });
  };
  const hydration = readDurableQueue<T>(storage, queueStorageKey)
    .then((durableQueue) => {
      runtime.queue = [...durableQueue, ...pendingBeforeHydration];
      pendingBeforeHydration = [];
      hydrated = true;
      save();
    });
  // Observe rejection immediately; ready()/flush() still receive the failure.
  // A failed read must never be followed by an empty write that erases the queue.
  void hydration.catch(() => undefined);
  const ready = async (): Promise<void> => {
    await hydration;
    await outboxWrites;
  };

  const enqueueSnapshot = (payload: T): SyncOperation<T> | null => {
    const payloadHash = payloadFingerprint(JSON.stringify(payload));
    if (payloadHash === runtime.lastPayloadHash) return null;
    // The current integration receives state snapshots, not reducer actions.
    // Coalescing an unsent snapshot preserves the newest local state and avoids
    // manufacturing a self-conflict from several edits made while offline.
    const activeQueue = hydrated ? runtime.queue : pendingBeforeHydration;
    const pending = activeQueue.at(-1);
    if (pending && pending.id !== inFlightOperationId) {
      pending.payload = payload;
      pending.createdAt = now();
      runtime.lastPayloadHash = payloadHash;
      runtime.lastError = null;
      save();
      return pending;
    }
    const id = createId();
    const operation: SyncOperation<T> = {
      id,
      idempotencyKey: `${deviceId}:${id}`,
      kind: 'state_snapshot',
      baseVersion: runtime.knownVersion,
      createdAt: now(),
      deviceId,
      payload,
    };
    activeQueue.push(operation);
    runtime.lastPayloadHash = payloadHash;
    runtime.lastError = null;
    save();
    return operation;
  };

  const performFlush = async (): Promise<SyncFlushResult<T>> => {
    try {
      await ready();
    } catch (error) {
      runtime.lastError = message(error);
      try {
        persistDiagnostics(storage, stateStorageKey, runtime);
      } catch {
        // The durable outbox failure is already the actionable error. Do not
        // mask it with a secondary diagnostics-store failure.
      }
      return { kind: 'offline', error: runtime.lastError };
    }
    let syncedVersion = runtime.knownVersion;
    while (runtime.queue.length) {
      const operation = runtime.queue[0];
      inFlightOperationId = operation.id;
      let remote: Awaited<ReturnType<SyncTransport<T>['read']>>;
      try {
        remote = await transport.read();
      } catch (error) {
        runtime.lastError = message(error);
        save();
        return { kind: 'offline', error: runtime.lastError };
      }

      if (remote.isLegacy && !runtime.legacyMigrationApproved) {
        const conflict: SyncConflict<T> = { operation, remoteVersion: runtime.knownVersion, detectedAt: now(), reason: 'remote_data_is_legacy' };
        runtime.conflict = conflict;
        runtime.lastError = 'Remote backup uses the legacy format and was not overwritten.';
        save();
        return { kind: 'conflict', conflict };
      }

    // An explicit keep-local choice can initialise a separate operation-log
    // file beside the old backup.  The old file is retained untouched.
      const envelope = remote.envelope ?? emptyEnvelope<T>();
      if (envelope.appliedIdempotencyKeys.includes(operation.idempotencyKey)) {
        runtime.queue.shift();
        runtime.knownVersion = Math.max(runtime.knownVersion, envelope.version);
        runtime.lastError = null;
        runtime.conflict = null;
        runtime.legacyMigrationApproved = false;
        syncedVersion = runtime.knownVersion;
        save();
        continue;
      }

      if (envelope.version !== operation.baseVersion) {
        // If remote already contains the exact same payload snapshot, advance
        // cleanly instead of surfacing a false-positive conflict.
        if (envelope.state !== null && envelope.state !== undefined) {
          const remoteHash = payloadFingerprint(JSON.stringify(envelope.state));
          const localHash = payloadFingerprint(JSON.stringify(operation.payload));
          if (remoteHash === localHash) {
            runtime.queue.shift();
            runtime.knownVersion = Math.max(runtime.knownVersion, envelope.version);
            runtime.lastPayloadHash = remoteHash;
            runtime.lastError = null;
            runtime.conflict = null;
            runtime.legacyMigrationApproved = false;
            syncedVersion = runtime.knownVersion;
            save();
            continue;
          }
        }
        const conflict: SyncConflict<T> = { operation, remoteVersion: envelope.version, detectedAt: now(), reason: 'remote_version_advanced' };
        runtime.conflict = conflict;
        runtime.lastError = 'Remote data changed on another device; choose how to resolve the conflict.';
        save();
        return { kind: 'conflict', conflict };
      }

      const next: SyncEnvelope<T> = {
      schemaVersion: 1,
      version: envelope.version + 1,
      state: operation.payload,
      operations: [...envelope.operations, operation].slice(-MAX_APPLIED_KEYS),
      appliedIdempotencyKeys: [...envelope.appliedIdempotencyKeys, operation.idempotencyKey].slice(-MAX_APPLIED_KEYS),
      };
      try {
        await transport.write(next, remote.etag);
        runtime.queue.shift();
        runtime.knownVersion = next.version;
        runtime.lastError = null;
        runtime.conflict = null;
        runtime.legacyMigrationApproved = false;
        syncedVersion = next.version;
        const nextOperation = runtime.queue[0];
        if (nextOperation) nextOperation.baseVersion = next.version;
        save();
      } catch (error) {
        runtime.lastError = message(error);
        save();
        return { kind: 'offline', error: runtime.lastError };
      }
    }
    return { kind: 'synced', version: syncedVersion };
  };

  const flush = (): Promise<SyncFlushResult<T>> => {
    if (activeFlush) return activeFlush;
    activeFlush = performFlush().finally(() => { inFlightOperationId = null; activeFlush = null; });
    return activeFlush;
  };

  const resolveConflict = (strategy: 'keep_local' | 'accept_remote', acceptedRemotePayload?: T): void => {
    const conflict = runtime.conflict;
    if (!conflict) return;
    if (strategy === 'accept_remote') {
      runtime.queue.shift();
      runtime.knownVersion = conflict.remoteVersion;
      if (acceptedRemotePayload !== undefined) {
        runtime.lastPayloadHash = payloadFingerprint(JSON.stringify(acceptedRemotePayload));
      }
    } else {
      const id = createId();
      runtime.queue[0] = { ...conflict.operation, id, idempotencyKey: `${deviceId}:${id}`, baseVersion: conflict.remoteVersion, createdAt: now() };
      runtime.knownVersion = conflict.remoteVersion;
      if (conflict.reason === 'remote_data_is_legacy') runtime.legacyMigrationApproved = true;
    }
    runtime.conflict = null;
    runtime.lastError = null;
    save();
  };

  const clearConflict = (acceptedPayload?: T): void => {
    runtime.conflict = null;
    runtime.lastError = null;
    if (acceptedPayload !== undefined) {
      runtime.queue = [];
      runtime.lastPayloadHash = payloadFingerprint(JSON.stringify(acceptedPayload));
    }
    save();
  };

  return { enqueueSnapshot, flush, resolveConflict, clearConflict, getState: snapshot, ready };
}

export function emptyEnvelope<T>(): SyncEnvelope<T> {
  return { schemaVersion: 1, version: 0, state: null, operations: [], appliedIdempotencyKeys: [] };
}

function getOrCreateDeviceId(storage: SyncStorage): string {
  const key = 'fatora_sync_device_id_v1';
  const current = storage.getItem(key) || storage.getItem('easystore_sync_device_id_v1');
  if (current) return current;
  const next = createId();
  storage.setItem(key, next);
  return next;
}
