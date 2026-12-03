import type { AppState } from '@/types';
import { supabase } from '@/services/supabase';
import { getCurrentUser } from '@/services/auth';
import { idbGet, idbSetMany, idbDeleteMany } from './idb';

let fileCache: AppState | null = null;
let activeTeamId: string | null = null;
let knownRemoteVersion: number | null = null;
let hasUnsyncedConflict = false;
let writeQueue: Promise<void> = Promise.resolve();
let isWritePending = false;
let pendingGeneration = 0;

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

function emitSyncStatus(status: 'syncing' | 'success' | 'error' | 'conflict' | 'offline'): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('sync-status', { detail: status }));
  }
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
    ...(knownRemoteVersion !== null ? [[versionKey(teamId), knownRemoteVersion] as [string, unknown]] : []),
  ]);
}

async function pushTenantStateToSupabase(
  teamId: string,
  payload: AppState,
  expectedVersion: number | null,
): Promise<'synced' | 'conflict' | 'error'> {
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
  return 'synced';
}

export async function forceSync(): Promise<boolean> {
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
      await idbSetMany([[pendingKey(teamId), false]]);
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

export async function loadFromFile(expectedTeamId?: string | null): Promise<AppState | null> {
  const user = await getCurrentUser();
  const resolvedTeamId = expectedTeamId ?? user?.teamId ?? null;
  if (user?.teamId && expectedTeamId && user.teamId !== expectedTeamId) {
    throw new Error('Tenant session mismatch while loading state');
  }

  activeTeamId = resolvedTeamId;
  const local = await idbGet<AppState>(stateKey(resolvedTeamId));
  const hasPendingSync = await idbGet<boolean>(pendingKey(resolvedTeamId));
  const storedVersion = await idbGet<number>(versionKey(resolvedTeamId));
  if (typeof storedVersion === 'number') {
    knownRemoteVersion = storedVersion;
  }

  if (!user || !user.teamId) {
    if (local) fileCache = local;
    return local || null;
  }

  const teamId = user.teamId;

  // If this tenant has local unpushed changes, push them before pulling cloud data.
  if (hasPendingSync && local) {
    await forceSync();
    fileCache = local;
    return local;
  }

  const result = await withTimeout(
    supabase
      .from('team_data')
      .select('state_json, version')
      .eq('team_id', teamId)
      .single(),
  );
  const { data, error } = result;

  if (error || !data) {
    if (local) {
      fileCache = local;
      return local;
    }
    throw new Error(error?.message || 'Unable to load cloud team data');
  }

  const remoteVersion = typeof (data as { version?: unknown }).version === 'number'
    ? (data as { version: number }).version
    : 1;
  knownRemoteVersion = remoteVersion;

  if (Object.keys(data.state_json || {}).length === 0) {
    await idbDeleteMany([stateKey(teamId), pendingKey(teamId)]);
    await idbSetMany([[versionKey(teamId), remoteVersion]]);
    fileCache = null;
    return null;
  }

  const state = data.state_json as AppState;
  fileCache = state;
  await idbSetMany([
    [stateKey(teamId), state],
    [pendingKey(teamId), false],
    [versionKey(teamId), remoteVersion],
  ]);
  return state;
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
          // Only clear dirty flag if no newer local mutation arrived while uploading.
          if (pendingGeneration === writeGeneration) {
            await idbSetMany([[pendingKey(teamId), false]]);
            lastLocalSaveStatus = {
              ...lastLocalSaveStatus,
              pendingCloudSync: false,
            };
          }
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
  await idbDeleteMany([stateKey(targetTeamId), pendingKey(targetTeamId), versionKey(targetTeamId)]);
}

/**
 * Authoritatively overwrites both local durable storage and Supabase `team_data`
 * for the active tenant (used by Reset-to-Zero so old cloud data never returns on reload).
 */
export async function forceOverwriteTenantState(
  state: AppState,
  expectedTeamId?: string | null,
): Promise<{ ok: boolean; cloudSynced: boolean; error?: string }> {
  await writeQueue.catch(() => { /* drain pending writes */ });

  const user = await getCurrentUser().catch(() => null);
  const scopedTeamId = expectedTeamId !== undefined ? expectedTeamId : (activeTeamId ?? user?.teamId ?? null);

  fileCache = state;
  pendingGeneration += 1;
  hasUnsyncedConflict = false;

  await idbSetMany(
    [
      [stateKey(scopedTeamId), state],
      [pendingKey(scopedTeamId), Boolean(user?.teamId)],
    ],
    true,
  );

  if (!user || !user.teamId) {
    await idbSetMany([[pendingKey(scopedTeamId), false]], true);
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
