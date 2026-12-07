import type { AppState } from '@/types';
import { supabase } from '@/services/supabase';
import { getCurrentUser } from '@/services/auth';
import { idbGet, idbSetMany, idbDeleteMany } from './idb';
import {
  computeNextInvoiceNumbers,
  getRegisteredConflictReplayHandler,
  summarizeSyncDivergence,
  type SyncConflictSummary,
} from '@/services/saleReplay';

export type SyncStatus = 'syncing' | 'success' | 'error' | 'conflict' | 'offline';

let fileCache: AppState | null = null;
let activeTeamId: string | null = null;
let knownRemoteVersion: number | null = null;
let hasUnsyncedConflict = false;
let currentSyncStatus: SyncStatus = 'success';
let writeQueue: Promise<void> = Promise.resolve();
let isWritePending = false;
let pendingGeneration = 0;

function enqueueSyncOp<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.then(() => undefined, () => undefined);
  return run;
}

export interface LocalSaveStatus {
  ok: boolean;
  generation: number;
  savedAt: string | null;
  errorCode: string | null;
  pendingCloudSync: boolean;
}

let lastLocalSaveStatus: LocalSaveStatus = {
  ok: true,
  generation: 0,
  savedAt: null,
  errorCode: null,
  pendingCloudSync: false,
};

export function getLastLocalSaveStatus(): LocalSaveStatus {
  return { ...lastLocalSaveStatus };
}

function emitStorageWriteError(code: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('storage-write-error', { detail: { code } }));
  }
}

function stateKey(teamId: string | null | undefined): string {
  return `state:${teamId || 'local'}`;
}

function pendingKey(teamId: string | null | undefined): string {
  return `hasPendingSync:${teamId || 'local'}`;
}

function versionKey(teamId: string | null | undefined): string {
  return `stateVersion:${teamId || 'local'}`;
}

function syncedHashKey(teamId: string | null | undefined): string {
  return `syncedHash:${teamId || 'local'}`;
}

function pendingResetKey(teamId: string | null | undefined): string {
  return `pendingReset:${teamId || 'local'}`;
}

function stateFingerprint(state: AppState): string {
  const serialized = JSON.stringify(state);
  let hash = 0x811c9dc5;
  for (let i = 0; i < serialized.length; i += 1) {
    hash ^= serialized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

function isEffectivelyEmptyBusinessState(state: AppState): boolean {
  return (
    (state.items?.length ?? 0) === 0 &&
    (state.salesInvoices?.length ?? 0) === 0 &&
    (state.purchaseInvoices?.length ?? 0) === 0 &&
    (state.customers?.length ?? 0) === 0 &&
    (state.suppliers?.length ?? 0) === 0 &&
    (state.transactions?.length ?? 0) === 0 &&
    (state.returns?.length ?? 0) === 0 &&
    (state.exchanges?.length ?? 0) === 0 &&
    (state.employees?.length ?? 0) === 0 &&
    (state.journalEntries?.length ?? 0) === 0 &&
    (state.maintenanceReceipts?.length ?? 0) === 0
  );
}

function emitSyncStatus(status: SyncStatus): void {
  currentSyncStatus = status;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('sync-status', { detail: status }));
  }
}

function emitRemoteStateUpdated(teamId: string, state: AppState, version: number): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('remote-state-updated', { detail: { teamId, state, version } }));
  }
}

export function getSyncStatus(): SyncStatus {
  if (hasUnsyncedConflict) return 'conflict';
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
  return currentSyncStatus;
}

export function hasSyncConflict(): boolean {
  return hasUnsyncedConflict;
}

async function withTimeout<T>(operation: PromiseLike<T>, timeoutMs = 6000): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(operation),
      new Promise<T>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('Timed out loading team data')), timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}

export function getActiveTeamId(): string | null {
  return activeTeamId;
}

export function setActiveTeamId(teamId: string | null): void {
  activeTeamId = teamId;
}

export function getKnownRemoteVersion(): number | null {
  return knownRemoteVersion;
}

export function getFileCache(): AppState | null {
  return fileCache;
}

export function isTauri(): boolean {
  return typeof window !== 'undefined'
    && (Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
      || Boolean((window as unknown as { __TAURI__?: unknown }).__TAURI__));
}

export function setFileCache(state: AppState): void {
  fileCache = state;
}

/**
 * Resets in-memory session state when switching users or signing out.
 * Deliberately preserves durable tenant-scoped IndexedDB outbox data so
 * unsynced offline edits for a previous tenant are never dropped or leaked.
 */
export function resetFileStoreSession(): void {
  fileCache = null;
  activeTeamId = null;
  knownRemoteVersion = null;
  hasUnsyncedConflict = false;
  currentSyncStatus = 'success';
  isWritePending = false;
  pendingGeneration += 1;
}

export async function applyRemoteStateToCache(teamId: string, state: AppState, version?: number): Promise<void> {
  if (activeTeamId && activeTeamId !== teamId) return;
  activeTeamId = teamId;
  fileCache = state;
  if (typeof version === 'number' && Number.isFinite(version)) {
    knownRemoteVersion = version;
  }
  hasUnsyncedConflict = false;
  await idbSetMany([
    [stateKey(teamId), state],
    [pendingKey(teamId), false],
    [syncedHashKey(teamId), stateFingerprint(state)],
    [pendingResetKey(teamId), false],
    ...(knownRemoteVersion !== null ? [[versionKey(teamId), knownRemoteVersion] as [string, unknown]] : []),
  ]);
  emitSyncStatus('success');
}

function isMissingRpcError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toLowerCase();
  return code === 'PGRST202' || code === '42883' || msg.includes('could not find the function') || msg.includes('does not exist');
}

function broadcastTeamSyncSignal(teamId: string, version: number): void {
  try {
    if (typeof supabase.channel !== 'function') return;
    void supabase.channel(`team_sync_${teamId}`).send({
      type: 'broadcast',
      event: 'state_updated',
      payload: { team_id: teamId, version },
    });
  } catch {
    /* ignore broadcast failure */
  }
}

async function fetchRemoteTeamData(teamId: string): Promise<{
  data: { state_json?: unknown; version?: unknown } | null;
  error: { code?: string; message?: string } | null;
}> {
  if (typeof supabase.rpc === 'function') {
    const rpcRes = await supabase.rpc('get_scoped_team_data');
    if (!rpcRes.error) {
      const rows = Array.isArray(rpcRes.data) ? rpcRes.data : (rpcRes.data ? [rpcRes.data] : []);
      const row = rows[0] as { state_json?: unknown; version?: unknown } | undefined;
      if (row) return { data: row, error: null };
      return { data: null, error: { message: 'Team data row not found' } };
    }
    if (!isMissingRpcError(rpcRes.error)) {
      return { data: null, error: rpcRes.error };
    }
  }
  const legacyRes = await supabase
    .from('team_data')
    .select('state_json, version')
    .eq('team_id', teamId)
    .single();
  return { data: legacyRes.data, error: legacyRes.error };
}

export async function getRemoteTenantVersion(teamId: string): Promise<number | null> {
  try {
    if (typeof supabase.rpc === 'function') {
      const rpcRes = await withTimeout(supabase.rpc('get_team_data_version'), 4000);
      if (!rpcRes.error && typeof rpcRes.data === 'number') {
        return rpcRes.data;
      }
      if (rpcRes.error && !isMissingRpcError(rpcRes.error)) {
        return null;
      }
    }
    const { data, error } = await withTimeout(
      supabase.from('team_data').select('version').eq('team_id', teamId).maybeSingle(),
      4000,
    );
    if (error || !data || typeof data.version !== 'number') return null;
    return data.version;
  } catch {
    return null;
  }
}

async function pushTenantStateToSupabase(
  teamId: string,
  payload: AppState,
  expectedVersion: number | null,
): Promise<'synced' | 'conflict' | 'error'> {
  if (typeof supabase.rpc === 'function') {
    const rpcRes = await supabase.rpc('save_scoped_team_data', {
      p_state: payload,
      p_expected_version: expectedVersion,
    });

    if (!rpcRes.error) {
      const resObj = (rpcRes.data || {}) as { status?: string; version?: number; current_version?: number };
      if (resObj.status === 'conflict') {
        return 'conflict';
      }
      const nextVer = typeof resObj.version === 'number'
        ? resObj.version
        : (expectedVersion !== null ? expectedVersion + 1 : 1);
      knownRemoteVersion = nextVer;
      await idbSetMany([[versionKey(teamId), nextVer]]);
      broadcastTeamSyncSignal(teamId, nextVer);
      return 'synced';
    }

    if (!isMissingRpcError(rpcRes.error)) {
      console.error('Supabase scoped save error:', rpcRes.error.message);
      return 'error';
    }
  }

  if (expectedVersion !== null) {
    const { data, error } = await supabase
      .from('team_data')
      .update({
        state_json: payload,
        updated_at: new Date().toISOString(),
        version: expectedVersion + 1,
      })
      .eq('team_id', teamId)
      .eq('version', expectedVersion)
      .select('version')
      .maybeSingle();

    if (error) {
      console.error('Supabase versioned save error:', error.message);
      return 'error';
    }
    if (!data) {
      // Check if a newer remote version now exists on the server.
      const { data: remoteRow, error: readErr } = await supabase
        .from('team_data')
        .select('version')
        .eq('team_id', teamId)
        .maybeSingle();
      if (readErr) return 'error';
      if (remoteRow && remoteRow.version !== expectedVersion) {
        return 'conflict';
      }
      return 'error';
    }
    if (typeof data.version === 'number') {
      knownRemoteVersion = data.version;
      await idbSetMany([[versionKey(teamId), data.version]]);
    } else {
      knownRemoteVersion = expectedVersion + 1;
    }
    broadcastTeamSyncSignal(teamId, knownRemoteVersion ?? expectedVersion + 1);
    return 'synced';
  }

  const { data, error } = await supabase
    .from('team_data')
    .update({ state_json: payload, updated_at: new Date().toISOString() })
    .eq('team_id', teamId)
    .select('version')
    .maybeSingle();

  if (error) {
    console.error('Supabase save error:', error.message);
    return 'error';
  }
  if (data && typeof data.version === 'number') {
    knownRemoteVersion = data.version;
    await idbSetMany([[versionKey(teamId), data.version]]);
  }
  if (knownRemoteVersion !== null) broadcastTeamSyncSignal(teamId, knownRemoteVersion);
  return 'synced';
}

async function forceSyncInternal(): Promise<boolean> {
  const user = await getCurrentUser();
  if (!user || !user.teamId) return true;

  const teamId = user.teamId;
  const local = await idbGet<AppState>(stateKey(teamId));
  const hasPendingSync = await idbGet<boolean>(pendingKey(teamId));
  const storedVersion = await idbGet<number>(versionKey(teamId));

  if (!hasPendingSync || !local) return true;

  emitSyncStatus('syncing');

  try {
    const versionToUse = activeTeamId === teamId && knownRemoteVersion !== null
      ? knownRemoteVersion
      : storedVersion;
    const outcome = await pushTenantStateToSupabase(teamId, local, versionToUse);

    if (outcome === 'synced') {
      hasUnsyncedConflict = false;
      await idbSetMany([
        [pendingKey(teamId), false],
        [syncedHashKey(teamId), stateFingerprint(local)],
        [pendingResetKey(teamId), false],
      ]);
      lastLocalSaveStatus = { ...lastLocalSaveStatus, pendingCloudSync: false };
      emitSyncStatus('success');
      return true;
    }
    if (outcome === 'conflict') {
      hasUnsyncedConflict = true;
      emitSyncStatus('conflict');
      return false;
    }
  } catch (e) {
    console.error('forceSync failed:', e);
  }

  emitSyncStatus('error');
  return false;
}

export function forceSync(): Promise<boolean> {
  return enqueueSyncOp(() => forceSyncInternal());
}

export async function loadFromFile(expectedTeamId?: string | null): Promise<AppState | null> {
  const user = await getCurrentUser();
  const resolvedTeamId = expectedTeamId ?? user?.teamId ?? null;
  if (user?.teamId && expectedTeamId && user.teamId !== expectedTeamId) {
    throw new Error('Tenant session mismatch while loading state');
  }

  activeTeamId = resolvedTeamId;
  const local = await idbGet<AppState>(stateKey(resolvedTeamId));
  const hasPendingSync = Boolean(await idbGet<boolean>(pendingKey(resolvedTeamId)));
  const storedVersion = await idbGet<number>(versionKey(resolvedTeamId));
  const storedSyncedHash = (await idbGet<string>(syncedHashKey(resolvedTeamId))) ?? null;
  const hasPendingReset = Boolean(await idbGet<boolean>(pendingResetKey(resolvedTeamId)));
  if (typeof storedVersion === 'number') {
    knownRemoteVersion = storedVersion;
  }

  if (!user || !user.teamId) {
    if (local) fileCache = local;
    return local || null;
  }

  const teamId = user.teamId;

  let data: { state_json?: unknown; version?: unknown } | null = null;
  let error: { code?: string; message?: string } | null = null;
  // L13: Retry once automatically on cold-start timeout / transient network hiccup before failing.
  const attemptTimeouts = [6000, 12000];
  for (let attempt = 0; attempt < attemptTimeouts.length; attempt += 1) {
    try {
      const result = await withTimeout(
        fetchRemoteTeamData(teamId),
        attemptTimeouts[attempt],
      );
      data = result.data;
      error = result.error;
      if (!error && data) break;
      const errMsg = (error?.message || '').toLowerCase();
      const errCode = String(error?.code || '');
      if (errCode === '42501' || errMsg.includes('unauthorized') || errMsg.includes('forbidden')) {
        break; // Don't retry explicit permission denial
      }
    } catch (err) {
      error = { message: err instanceof Error ? err.message : 'Unable to load cloud team data' };
    }
  }

  if (error || !data) {
    if (local) {
      fileCache = local;
      emitSyncStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'error');
      return local;
    }
    const rawMsg = error?.message || 'Unable to load cloud team data';
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const isTimeout = rawMsg.toLowerCase().includes('timed out');
    const isPermission = String(error?.code || '') === '42501' || rawMsg.toLowerCase().includes('permission') || rawMsg.toLowerCase().includes('unauthorized');
    const detail = isOffline
      ? 'Network appears offline — check your internet connection.'
      : isTimeout
        ? 'Cloud server timed out while loading company data. Please retry.'
        : isPermission
          ? `Permission error (${rawMsg})`
          : rawMsg;
    throw new Error(detail);
  }

  const remoteVersion = typeof data.version === 'number' ? data.version : 1;
  const remoteState =
    data.state_json && typeof data.state_json === 'object' && Object.keys(data.state_json).length > 0
      ? (data.state_json as AppState)
      : null;

  if (!hasPendingSync || !local) {
    hasUnsyncedConflict = false;
    knownRemoteVersion = remoteVersion;
    if (!remoteState) {
      await idbDeleteMany([
        stateKey(teamId),
        pendingKey(teamId),
        syncedHashKey(teamId),
        pendingResetKey(teamId),
      ]);
      await idbSetMany([[versionKey(teamId), remoteVersion]]);
      fileCache = null;
      emitSyncStatus('success');
      return null;
    }

    fileCache = remoteState;
    await idbSetMany([
      [stateKey(teamId), remoteState],
      [pendingKey(teamId), false],
      [versionKey(teamId), remoteVersion],
      [syncedHashKey(teamId), stateFingerprint(remoteState)],
      [pendingResetKey(teamId), false],
    ]);
    emitSyncStatus('success');
    return remoteState;
  }

  // Device has local dirty flag: reconcile safely against the remote state/version.
  const localHash = stateFingerprint(local);
  const remoteHash = remoteState ? stateFingerprint(remoteState) : null;

  // Case A: Local matches cloud identically — clear stale dirty flag.
  if (remoteState && remoteHash && localHash === remoteHash) {
    hasUnsyncedConflict = false;
    knownRemoteVersion = remoteVersion;
    fileCache = remoteState;
    await idbSetMany([
      [stateKey(teamId), remoteState],
      [pendingKey(teamId), false],
      [versionKey(teamId), remoteVersion],
      [syncedHashKey(teamId), remoteHash],
      [pendingResetKey(teamId), false],
    ]);
    emitSyncStatus('success');
    return remoteState;
  }

  // Case B: Spurious dirty flag (local matches last synced snapshot) while cloud advanced.
  if (storedSyncedHash && localHash === storedSyncedHash && remoteState && remoteHash) {
    hasUnsyncedConflict = false;
    knownRemoteVersion = remoteVersion;
    fileCache = remoteState;
    await idbSetMany([
      [stateKey(teamId), remoteState],
      [pendingKey(teamId), false],
      [versionKey(teamId), remoteVersion],
      [syncedHashKey(teamId), remoteHash],
      [pendingResetKey(teamId), false],
    ]);
    emitSyncStatus('success');
    return remoteState;
  }

  // Case C: Remote has not advanced since our last sync — push offline edits cleanly.
  if (typeof storedVersion === 'number' && remoteVersion === storedVersion) {
    knownRemoteVersion = remoteVersion;
    fileCache = local;
    await forceSyncInternal();
    return local;
  }

  // Case D: Remote advanced while local had a dirty flag.
  // Auto-heal stale empty local cache (e.g., abandoned initial state or aborted unload)
  // unless an explicit Reset-to-Zero is pending cloud push.
  if (
    !hasPendingReset &&
    isEffectivelyEmptyBusinessState(local) &&
    remoteState &&
    remoteHash &&
    !isEffectivelyEmptyBusinessState(remoteState)
  ) {
    hasUnsyncedConflict = false;
    knownRemoteVersion = remoteVersion;
    fileCache = remoteState;
    await idbSetMany([
      [stateKey(teamId), remoteState],
      [pendingKey(teamId), false],
      [versionKey(teamId), remoteVersion],
      [syncedHashKey(teamId), remoteHash],
      [pendingResetKey(teamId), false],
    ]);
    emitSyncStatus('success');
    return remoteState;
  }

  // Genuine multi-device divergence: preserve local state and surface conflict for user choice.
  hasUnsyncedConflict = true;
  knownRemoteVersion = typeof storedVersion === 'number' ? storedVersion : remoteVersion;
  fileCache = local;
  emitSyncStatus('conflict');
  return local;
}

export function saveToFile(state: AppState, expectedTeamId?: string | null): Promise<void> {
  const targetTeamId = expectedTeamId !== undefined ? expectedTeamId : activeTeamId;
  fileCache = state;
  pendingGeneration += 1;

  if (!isWritePending) {
    isWritePending = true;
    const run = writeQueue.then(async () => {
      isWritePending = false;
      const writeGeneration = pendingGeneration;
      const currentState = { ...fileCache } as AppState;
      const scopedTeamId = targetTeamId ?? activeTeamId;

      try {
        // Persist data + dirty flag atomically BEFORE attempting network sync.
        await idbSetMany([
          [stateKey(scopedTeamId), currentState],
          [pendingKey(scopedTeamId), true],
        ], true);
        lastLocalSaveStatus = {
          ok: true,
          generation: writeGeneration,
          savedAt: new Date().toISOString(),
          errorCode: null,
          pendingCloudSync: true,
        };

        const user = await getCurrentUser();
        if (!user || !user.teamId) {
          lastLocalSaveStatus.pendingCloudSync = false;
          return;
        }

        // Cross-tenant safety: never push another tenant's payload into the signed-in team.
        if (scopedTeamId && scopedTeamId !== user.teamId) {
          console.warn('Blocked cross-tenant sync write:', { scopedTeamId, activeUserTeamId: user.teamId });
          return;
        }

        const teamId = user.teamId;
        emitSyncStatus('syncing');

        if (hasUnsyncedConflict) {
          emitSyncStatus('conflict');
          return;
        }

        const outcome = await pushTenantStateToSupabase(teamId, currentState, knownRemoteVersion);
        if (outcome === 'synced') {
          const syncedEntries: Array<[string, unknown]> = [
            [syncedHashKey(teamId), stateFingerprint(currentState)],
          ];
          // Only clear dirty flag if no newer local mutation arrived while uploading.
          if (pendingGeneration === writeGeneration) {
            syncedEntries.push(
              [pendingKey(teamId), false],
              [pendingResetKey(teamId), false],
            );
            lastLocalSaveStatus = {
              ...lastLocalSaveStatus,
              pendingCloudSync: false,
            };
          }
          await idbSetMany(syncedEntries);
          emitSyncStatus('success');
        } else if (outcome === 'conflict') {
          hasUnsyncedConflict = true;
          emitSyncStatus('conflict');
        } else {
          emitSyncStatus('error');
        }
      } catch (err) {
        console.error('fileStore: failed to save:', err);
        lastLocalSaveStatus = {
          ok: false,
          generation: writeGeneration,
          savedAt: null,
          errorCode: 'durable_save_failed',
          pendingCloudSync: true,
        };
        emitStorageWriteError('durable_save_failed');
        await idbSetMany([[pendingKey(scopedTeamId), true]]);
        emitSyncStatus('error');
      }
    });
    writeQueue = run.catch(() => { /* ignore */ });
    return run;
  }
  return writeQueue;
}

export async function flushDurableLocalState(
  stateOverride?: AppState,
  expectedTeamId?: string | null,
): Promise<{ ok: true; pendingCloudSync: boolean; verifiedAt: string } | { ok: false; errorCode: string }> {
  await writeQueue.catch(() => { /* continue to explicit durable verification */ });
  const user = await getCurrentUser().catch(() => null);
  const scopedTeamId = expectedTeamId !== undefined ? expectedTeamId : (activeTeamId ?? user?.teamId ?? null);
  const snapshot = stateOverride ?? fileCache;
  if (!snapshot) {
    return { ok: true, pendingCloudSync: false, verifiedAt: new Date().toISOString() };
  }

  try {
    const existingPending = await idbGet<boolean>(pendingKey(scopedTeamId));
    const pendingFlag = Boolean(existingPending || hasUnsyncedConflict || lastLocalSaveStatus.pendingCloudSync);
    await idbSetMany(
      [
        [stateKey(scopedTeamId), snapshot],
        [pendingKey(scopedTeamId), pendingFlag],
      ],
      true,
    );
    const verified = await idbGet<AppState>(stateKey(scopedTeamId), true);
    if (!verified || typeof verified !== 'object') {
      throw new Error('Durable readback verification returned empty state');
    }
    const verifiedAt = new Date().toISOString();
    lastLocalSaveStatus = {
      ok: true,
      generation: pendingGeneration,
      savedAt: verifiedAt,
      errorCode: null,
      pendingCloudSync: pendingFlag,
    };
    return { ok: true, pendingCloudSync: pendingFlag, verifiedAt };
  } catch (err) {
    console.error('flushDurableLocalState failed:', err);
    lastLocalSaveStatus = {
      ok: false,
      generation: pendingGeneration,
      savedAt: null,
      errorCode: 'durable_save_failed',
      pendingCloudSync: true,
    };
    emitStorageWriteError('durable_save_failed');
    return { ok: false, errorCode: 'durable_save_failed' };
  }
}

export async function clearFileStore(teamId?: string | null): Promise<void> {
  const targetTeamId = teamId !== undefined ? teamId : activeTeamId;
  fileCache = null;
  knownRemoteVersion = null;
  hasUnsyncedConflict = false;
  await idbDeleteMany([
    stateKey(targetTeamId),
    pendingKey(targetTeamId),
    versionKey(targetTeamId),
    syncedHashKey(targetTeamId),
    pendingResetKey(targetTeamId),
  ]);
}

/**
 * Removes persisted tenant state and sync metadata from IndexedDB on explicit sign-out
 * so subsequent users on a shared device cannot read prior company records via DevTools.
 */
export async function clearTenantLocalCache(teamId?: string | null): Promise<void> {
  const targetTeamId = teamId !== undefined ? teamId : activeTeamId;
  const scope = targetTeamId || 'local';
  await idbDeleteMany([
    stateKey(targetTeamId),
    pendingKey(targetTeamId),
    versionKey(targetTeamId),
    syncedHashKey(targetTeamId),
    pendingResetKey(targetTeamId),
    `auth_roles:${scope}`,
    `gist_token_${scope}`,
  ]);
}

/**
 * Authoritatively overwrites both local durable storage and Supabase `team_data`
 * for the active tenant (used by Reset-to-Zero so old cloud data never returns on reload).
 */
async function forceOverwriteTenantStateInternal(
  state: AppState,
  expectedTeamId?: string | null,
): Promise<{ ok: boolean; cloudSynced: boolean; error?: string }> {
  const user = await getCurrentUser().catch(() => null);
  const scopedTeamId = expectedTeamId !== undefined ? expectedTeamId : (activeTeamId ?? user?.teamId ?? null);

  fileCache = state;
  pendingGeneration += 1;
  hasUnsyncedConflict = false;

  await idbSetMany(
    [
      [stateKey(scopedTeamId), state],
      [pendingKey(scopedTeamId), Boolean(user?.teamId)],
      [pendingResetKey(scopedTeamId), Boolean(user?.teamId)],
    ],
    true,
  );

  if (!user || !user.teamId) {
    await idbSetMany(
      [
        [pendingKey(scopedTeamId), false],
        [pendingResetKey(scopedTeamId), false],
      ],
      true,
    );
    lastLocalSaveStatus = {
      ok: true,
      generation: pendingGeneration,
      savedAt: new Date().toISOString(),
      errorCode: null,
      pendingCloudSync: false,
    };
    return { ok: true, cloudSynced: false };
  }

  if (scopedTeamId && scopedTeamId !== user.teamId) {
    return { ok: false, cloudSynced: false, error: 'Cross-tenant reset blocked' };
  }

  const teamId = user.teamId;
  emitSyncStatus('syncing');

  try {
    const { data: existingRow, error: readErr } = await supabase
      .from('team_data')
      .select('version')
      .eq('team_id', teamId)
      .maybeSingle();

    if (readErr) {
      emitSyncStatus('error');
      return { ok: true, cloudSynced: false, error: readErr.message };
    }

    const nowIso = new Date().toISOString();
    let nextVersion = 1;

    if (existingRow) {
      const currentVer = typeof existingRow.version === 'number' ? existingRow.version : 1;
      nextVersion = currentVer + 1;
      const { error: updErr } = await supabase
        .from('team_data')
        .update({
          state_json: state,
          version: nextVersion,
          updated_at: nowIso,
        })
        .eq('team_id', teamId);
      if (updErr) {
        emitSyncStatus('error');
        return { ok: true, cloudSynced: false, error: updErr.message };
      }
    } else {
      const { error: insErr } = await supabase
        .from('team_data')
        .insert({
          team_id: teamId,
          state_json: state,
          version: 1,
          updated_at: nowIso,
        });
      if (insErr) {
        emitSyncStatus('error');
        return { ok: true, cloudSynced: false, error: insErr.message };
      }
    }

    knownRemoteVersion = nextVersion;
    await idbSetMany(
      [
        [pendingKey(teamId), false],
        [versionKey(teamId), nextVersion],
        [syncedHashKey(teamId), stateFingerprint(state)],
        [pendingResetKey(teamId), false],
      ],
      true,
    );
    lastLocalSaveStatus = {
      ok: true,
      generation: pendingGeneration,
      savedAt: nowIso,
      errorCode: null,
      pendingCloudSync: false,
    };
    emitSyncStatus('success');
    return { ok: true, cloudSynced: true };
  } catch (err) {
    emitSyncStatus('error');
    return {
      ok: true,
      cloudSynced: false,
      error: err instanceof Error ? err.message : 'Cloud sync failed',
    };
  }
}

export function forceOverwriteTenantState(
  state: AppState,
  expectedTeamId?: string | null,
): Promise<{ ok: boolean; cloudSynced: boolean; error?: string }> {
  return enqueueSyncOp(() => forceOverwriteTenantStateInternal(state, expectedTeamId));
}

export function pullLatestFromCloud(
  expectedTeamId?: string | null,
): Promise<{ status: 'updated'; state: AppState } | { status: 'up_to_date' | 'conflict' | 'error' }> {
  return enqueueSyncOp(async () => {
    const user = await getCurrentUser().catch(() => null);
    const teamId = user?.teamId ?? null;
    if (!teamId) return { status: 'up_to_date' };
    if (expectedTeamId && expectedTeamId !== teamId) return { status: 'up_to_date' };

    const hasPendingSync = Boolean(await idbGet<boolean>(pendingKey(teamId)));
    if (hasPendingSync) {
      const pushed = await forceSyncInternal();
      if (hasUnsyncedConflict) return { status: 'conflict' };
      if (!pushed) return { status: 'error' };
    }

    try {
      const { data, error } = await withTimeout(
        fetchRemoteTeamData(teamId),
      );

      if (error || !data) {
        emitSyncStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'error');
        return { status: 'error' };
      }

      const remoteVersion = typeof (data as { version?: unknown }).version === 'number'
        ? (data as { version: number }).version
        : 1;
      const remoteState =
        data.state_json && typeof data.state_json === 'object' && Object.keys(data.state_json).length > 0
          ? (data.state_json as AppState)
          : null;

      if (knownRemoteVersion === null || remoteVersion > knownRemoteVersion) {
        if (remoteState) {
          await applyRemoteStateToCache(teamId, remoteState, remoteVersion);
          emitRemoteStateUpdated(teamId, remoteState, remoteVersion);
          return { status: 'updated', state: remoteState };
        }
        knownRemoteVersion = remoteVersion;
        await idbSetMany([[versionKey(teamId), remoteVersion]]);
      }

      emitSyncStatus('success');
      return { status: 'up_to_date' };
    } catch {
      emitSyncStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'error');
      return { status: 'error' };
    }
  });
}

export function saveStateNow(
  state: AppState,
  expectedTeamId?: string | null,
): Promise<{ localOk: boolean; cloudOk: boolean; conflict?: boolean; error?: string }> {
  return enqueueSyncOp(async () => {
    const user = await getCurrentUser().catch(() => null);
    const scopedTeamId = expectedTeamId !== undefined ? expectedTeamId : (activeTeamId ?? user?.teamId ?? null);

    fileCache = state;
    pendingGeneration += 1;
    const writeGeneration = pendingGeneration;

    if (user?.teamId && !hasUnsyncedConflict && (!scopedTeamId || scopedTeamId === user.teamId)) {
      const storedPending = await idbGet<boolean>(pendingKey(user.teamId));
      const storedSyncedHash = await idbGet<string>(syncedHashKey(user.teamId));
      if (!storedPending && storedSyncedHash && storedSyncedHash === stateFingerprint(state) && knownRemoteVersion !== null) {
        lastLocalSaveStatus = {
          ok: true,
          generation: writeGeneration,
          savedAt: new Date().toISOString(),
          errorCode: null,
          pendingCloudSync: false,
        };
        emitSyncStatus('success');
        return { localOk: true, cloudOk: true };
      }
    }

    try {
      await idbSetMany([
        [stateKey(scopedTeamId), state],
        [pendingKey(scopedTeamId), true],
      ], true);
    } catch (err) {
      emitStorageWriteError('durable_save_failed');
      return {
        localOk: false,
        cloudOk: false,
        error: err instanceof Error ? err.message : 'Local durable save failed',
      };
    }

    lastLocalSaveStatus = {
      ok: true,
      generation: writeGeneration,
      savedAt: new Date().toISOString(),
      errorCode: null,
      pendingCloudSync: true,
    };

    if (!user || !user.teamId) {
      await idbSetMany([[pendingKey(scopedTeamId), false]], true);
      lastLocalSaveStatus.pendingCloudSync = false;
      return { localOk: true, cloudOk: true };
    }

    if (scopedTeamId && scopedTeamId !== user.teamId) {
      return { localOk: true, cloudOk: false, error: 'Cross-tenant write blocked' };
    }

    if (hasUnsyncedConflict) {
      emitSyncStatus('conflict');
      return { localOk: true, cloudOk: false, conflict: true, error: 'Pending sync conflict' };
    }

    const teamId = user.teamId;
    emitSyncStatus('syncing');
    try {
      const outcome = await pushTenantStateToSupabase(teamId, state, knownRemoteVersion);
      if (outcome === 'synced') {
        await idbSetMany([
          [pendingKey(teamId), false],
          [syncedHashKey(teamId), stateFingerprint(state)],
          [pendingResetKey(teamId), false],
        ], true);
        lastLocalSaveStatus = { ...lastLocalSaveStatus, pendingCloudSync: false };
        emitSyncStatus('success');
        return { localOk: true, cloudOk: true };
      }
      if (outcome === 'conflict') {
        hasUnsyncedConflict = true;
        emitSyncStatus('conflict');
        return { localOk: true, cloudOk: false, conflict: true, error: 'Version conflict with another session' };
      }
    } catch (err) {
      emitSyncStatus('error');
      return { localOk: true, cloudOk: false, error: err instanceof Error ? err.message : 'Cloud sync failed' };
    }

    emitSyncStatus('error');
    return { localOk: true, cloudOk: false, error: 'Cloud sync failed' };
  });
}

export async function awaitLatestCloudSync(): Promise<{
  localOk: boolean;
  cloudOk: boolean;
  conflict?: boolean;
  error?: string;
}> {
  // Give React one macrotask tick to commit reducer dispatch and enqueue onto writeQueue.
  await new Promise((resolve) => setTimeout(resolve, 50));
  while (isWritePending) {
    await writeQueue.catch(() => { /* ignore */ });
  }
  await writeQueue.catch(() => { /* ignore */ });

  const localStatus = getLastLocalSaveStatus();
  if (hasUnsyncedConflict) {
    return {
      localOk: localStatus.ok,
      cloudOk: false,
      conflict: true,
      error: 'Sync conflict detected',
    };
  }

  const user = await getCurrentUser().catch(() => null);
  const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
  if (user?.teamId && localStatus.pendingCloudSync && isOnline) {
    await forceSync();
  }

  const refreshedLocal = getLastLocalSaveStatus();
  const status = getSyncStatus();
  if (hasUnsyncedConflict || status === 'conflict') {
    return {
      localOk: refreshedLocal.ok,
      cloudOk: false,
      conflict: true,
      error: 'Sync conflict detected',
    };
  }

  return {
    localOk: refreshedLocal.ok,
    cloudOk: status === 'success',
    conflict: false,
    error: status === 'error' ? 'Cloud sync failed' : status === 'offline' ? 'Offline' : undefined,
  };
}

export async function inspectTenantSyncConflict(): Promise<SyncConflictSummary | null> {
  const user = await getCurrentUser().catch(() => null);
  const teamId = user?.teamId ?? null;
  if (!teamId) return null;
  const local = fileCache ?? (await idbGet<AppState>(stateKey(teamId)));
  if (!local) return null;
  try {
    const { data, error } = await withTimeout(fetchRemoteTeamData(teamId), 6000);
    if (error || !data?.state_json || typeof data.state_json !== 'object') return null;
    return summarizeSyncDivergence(local, data.state_json as AppState);
  } catch {
    return null;
  }
}

export function resolveTenantSyncConflict(
  strategy: 'accept_cloud' | 'keep_local' | 'merge_local_sales',
): Promise<{ ok: boolean; state?: AppState; mergedCount?: number; renamedNumbers?: Array<{ from: string; to: string }>; error?: string }> {
  return enqueueSyncOp(async () => {
    const user = await getCurrentUser().catch(() => null);
    const teamId = user?.teamId ?? null;
    if (!teamId) {
      return { ok: false, error: 'Not signed in' };
    }

    if (strategy === 'accept_cloud') {
      try {
        const { data, error } = await withTimeout(
          fetchRemoteTeamData(teamId),
        );
        if (error || !data) {
          return { ok: false, error: error?.message || 'Unable to load cloud data' };
        }
        const remoteVersion = typeof (data as { version?: unknown }).version === 'number'
          ? (data as { version: number }).version
          : 1;
        const remoteState =
          data.state_json && typeof data.state_json === 'object' && Object.keys(data.state_json).length > 0
            ? (data.state_json as AppState)
            : null;
        if (!remoteState) {
          return { ok: false, error: 'Cloud data is empty' };
        }
        await applyRemoteStateToCache(teamId, remoteState, remoteVersion);
        emitRemoteStateUpdated(teamId, remoteState, remoteVersion);
        return { ok: true, state: remoteState };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Cloud fetch failed' };
      }
    }

    if (strategy === 'merge_local_sales') {
      const local = fileCache ?? (await idbGet<AppState>(stateKey(teamId)));
      if (!local) {
        return { ok: false, error: 'No local state available' };
      }
      try {
        const { data, error } = await withTimeout(fetchRemoteTeamData(teamId), 8000);
        if (error || !data || !data.state_json || typeof data.state_json !== 'object') {
          return { ok: false, error: error?.message || 'Unable to load cloud data' };
        }
        const cloudVersion = typeof (data as { version?: unknown }).version === 'number'
          ? (data as { version: number }).version
          : 1;
        const cloudState = data.state_json as AppState;
        const cloudSaleIds = new Set((cloudState.salesInvoices || []).map(s => s.id));
        const cloudReturnIds = new Set((cloudState.returns || []).map(r => r.id));
        const cloudExchangeIds = new Set((cloudState.exchanges || []).map(e => e.id));

        const unsyncedSales = (local.salesInvoices || []).filter(s => !cloudSaleIds.has(s.id));
        const unsyncedReturns = (local.returns || []).filter(r => !cloudReturnIds.has(r.id));
        const unsyncedExchanges = (local.exchanges || []).filter(e => !cloudExchangeIds.has(e.id));

        const { renumberedSales, renamedNumbers } = computeNextInvoiceNumbers(cloudState, unsyncedSales);
        const replay = getRegisteredConflictReplayHandler();
        const mergedState: AppState = replay
          ? replay(cloudState, renumberedSales, unsyncedReturns, unsyncedExchanges)
          : {
              ...cloudState,
              salesInvoices: [...(cloudState.salesInvoices || []), ...renumberedSales],
              returns: [...(cloudState.returns || []), ...unsyncedReturns],
              exchanges: [...(cloudState.exchanges || []), ...unsyncedExchanges],
            };

        const outcome = await pushTenantStateToSupabase(teamId, mergedState, cloudVersion);
        if (outcome !== 'synced') {
          return {
            ok: false,
            error: outcome === 'conflict'
              ? 'Cloud updated again during merge — please try Resolve again.'
              : 'Failed to save merged sales to cloud.',
          };
        }
        await applyRemoteStateToCache(teamId, mergedState, knownRemoteVersion ?? cloudVersion + 1);
        emitRemoteStateUpdated(teamId, mergedState, knownRemoteVersion ?? cloudVersion + 1);
        return {
          ok: true,
          state: mergedState,
          mergedCount: renumberedSales.length + unsyncedReturns.length + unsyncedExchanges.length,
          renamedNumbers,
        };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Merge failed' };
      }
    }

    const local = fileCache ?? (await idbGet<AppState>(stateKey(teamId)));
    if (!local) {
      return { ok: false, error: 'No local state available' };
    }
    const res = await forceOverwriteTenantStateInternal(local, teamId);
    return { ok: res.cloudSynced, state: local, error: res.error };
  });
}

export async function getDataDir(): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    const { appLocalDataDir } = await import('@tauri-apps/api/path');
    const base = (await appLocalDataDir()).replace(/[\\/]+$/, '');
    const tenant = (activeTeamId || 'local').replace(/[^a-zA-Z0-9_-]/g, '_');
    return `${base}/fatora-erp/${tenant}`;
  } catch (err) {
    console.warn('getDataDir failed:', err);
    return null;
  }
}
