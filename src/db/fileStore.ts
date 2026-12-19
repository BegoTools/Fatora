import type { AppState, SaleInvoice } from '@/types';
import { supabase } from '@/services/supabase';
import { getCurrentUser } from '@/services/auth';
import { idbGet, idbSetMany, idbDeleteMany } from './idb';
import {
  hasNoUnsyncedLocalWork,
  planAutoMerge,
  planSyncReview,
  type SyncConflictSummary,
} from '@/services/saleReplay';
import {
  appendOperation, archiveCopies, archiveKey, baseKey, canResolve, cleanBox, history,
  historyKey, outboxKey, readBox, sameContent, type OperationRef, type Scope, type Strategy, type SyncArchive, type SyncOutbox,
} from './syncLedger';

// Auth imports this module before the store opens. Keep invoice templates
// and the database schema out of the login bundle.
const stateTools = () => import('./index');
let sessionUser: Scope | null = null;
let sessionUserName: string | null = null;

export interface PeerSyncConflictAlert {
  teamId: string;
  deviceId: string;
  userId?: string;
  userName?: string;
  role?: string;
  localVersion: number | null;
  remoteVersion: number | null;
  pendingOps: number;
  hasUnsyncedWork?: boolean;
  reportedAt: string;
}

export interface LocalConflictStatus {
  hasConflict: boolean;
  hasUnsyncedWork: boolean;
  pendingOps: number;
  localVersion: number | null;
  remoteVersion: number | null;
  deviceId: string | null;
}

export type SyncStatus = 'syncing' | 'success' | 'error' | 'conflict' | 'offline';

let fileCache: AppState | null = null;
let activeTeamId: string | null = null;
let knownRemoteVersion: number | null = null;
// A failed fetch must not erase evidence that this terminal is behind.
let observedVersion = 0;
let hasUnsyncedConflict = false;
let currentSyncStatus: SyncStatus = 'success';
let writeQueue: Promise<void> = Promise.resolve();
let queuedSave: { teamId: string | null; state: AppState; generation: number; operations: OperationRef[] } | null = null;
let sessionEpoch = 0;
let loadAttempt = 0;
let pendingGeneration = 0;
let checkoutWrites = 0;

export function noteRemoteVersion(teamId: string, version: number | null) {
  if (teamId === activeTeamId && version !== null && Number.isFinite(version)) {
    observedVersion = Math.max(observedVersion, version);
  }
}

export function getStoreSession() { return sessionEpoch; }

export async function checkCheckoutVersion(teamId: string | null) {
  const epoch = sessionEpoch;
  const current = () => epoch === sessionEpoch && teamId === activeTeamId;
  const behind = () => observedVersion > (knownRemoteVersion ?? 0);
  if (!current()) return 'session_changed';
  if (hasUnsyncedConflict) return 'conflict';
  if (!teamId) return 'local';
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;
  const version = online ? await getRemoteTenantVersion(teamId) : null;
  if (!current()) return 'session_changed';
  noteRemoteVersion(teamId, version);
  if (hasUnsyncedConflict) return 'conflict';
  if (behind()) {
    if (!online) return 'stale';
    const pull = await pullLatestFromCloud(teamId).catch(() => ({ status: 'error' as const }));
    if (!current()) return 'session_changed';
    if (hasUnsyncedConflict || pull.status === 'conflict') return 'conflict';
    if (pull.status === 'error' || behind()) return 'stale';
  }
  return version === null ? 'unverified' : 'verified';
}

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

function emitSyncStatus(status: SyncStatus): void {
  if (hasUnsyncedConflict) status = 'conflict';
  if (currentSyncStatus === status && status === 'conflict') return;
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
  if (activeTeamId !== teamId) resetFileStoreSession();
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
  queuedSave = null;
  observedVersion = 0;
  checkoutWrites = 0;
  sessionUser = null;
  sessionUserName = null;
  uploadListeners.clear();
  sessionEpoch++;
  loadAttempt++;
  pendingGeneration++;
  lastLocalSaveStatus = { ok: true, generation: pendingGeneration, savedAt: null, errorCode: null, pendingCloudSync: false };
}

export async function applyRemoteStateToCache(teamId: string, state: AppState, version?: number, decision?: { id: string; corrections?: Array<{ from: string; to: string }> }): Promise<void> {
  if (activeTeamId && activeTeamId !== teamId) return;
  const generation = pendingGeneration;
  const nextVersion = typeof version === 'number' && Number.isFinite(version) ? version : knownRemoteVersion;
  const box = await readBox(teamId, sessionUser);
  const decisions = decision ? (await history(teamId)).map(row => row.id === decision.id
    ? { ...row, appliedVersion: nextVersion, corrections: decision.corrections } : row) : null;
  if (generation !== pendingGeneration) return;
  await idbSetMany([
    ...(decisions ? [[historyKey(teamId), decisions] as [string, unknown]] : []),
    [baseKey(teamId), { version: nextVersion, state }],
    [outboxKey(teamId), cleanBox(box, sessionUser)],
    [stateKey(teamId), state],
    [pendingKey(teamId), false],
    [syncedHashKey(teamId), stateFingerprint(state)],
    [pendingResetKey(teamId), false],
    ...(nextVersion !== null ? [[versionKey(teamId), nextVersion] as [string, unknown]] : []),
  ], true, () => generation === pendingGeneration);
  if (generation !== pendingGeneration) return;
  const wasConflict = hasUnsyncedConflict || Boolean(box.conflict);
  activeTeamId = teamId;
  fileCache = state;
  knownRemoteVersion = nextVersion;
  hasUnsyncedConflict = false;
  lastLocalSaveStatus = { ok: true, generation, savedAt: new Date().toISOString(), errorCode: null, pendingCloudSync: false };
  emitSyncStatus('success');
  if (wasConflict) {
    broadcastConflictCleared(teamId, box.deviceId);
  }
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

export function broadcastConflictReport(
  teamId: string,
  box: Pick<SyncOutbox, 'deviceId' | 'operations'>,
  extra?: { hasUnsyncedWork?: boolean; remoteVersion?: number | null },
): void {
  try {
    if (typeof supabase.channel !== 'function') return;
    void supabase.channel(`team_sync_${teamId}`).send({
      type: 'broadcast',
      event: 'device_conflict_reported',
      payload: {
        team_id: teamId,
        device_id: box.deviceId,
        user_id: sessionUser?.id,
        user_name: sessionUserName || undefined,
        role: sessionUser?.role,
        local_version: knownRemoteVersion,
        remote_version: extra?.remoteVersion ?? (observedVersion > 0 ? observedVersion : null),
        pending_ops: box.operations.length,
        has_unsynced_work: extra?.hasUnsyncedWork,
        reported_at: new Date().toISOString(),
      },
    });
  } catch {
    /* ignore broadcast failure */
  }
}

export function broadcastConflictCleared(teamId: string, deviceId?: string): void {
  try {
    if (typeof supabase.channel !== 'function') return;
    void supabase.channel(`team_sync_${teamId}`).send({
      type: 'broadcast',
      event: 'device_conflict_cleared',
      payload: {
        team_id: teamId,
        device_id: deviceId,
        user_id: sessionUser?.id,
      },
    });
  } catch {
    /* ignore broadcast failure */
  }
}

export function broadcastStatusRequest(teamId: string): void {
  try {
    if (typeof supabase.channel !== 'function') return;
    void supabase.channel(`team_sync_${teamId}`).send({
      type: 'broadcast',
      event: 'device_status_request',
      payload: { team_id: teamId, requested_at: new Date().toISOString() },
    });
  } catch {
    /* ignore broadcast failure */
  }
}

export function broadcastRemoteRecheckRequest(teamId: string, targetDeviceId?: string): void {
  try {
    if (typeof supabase.channel !== 'function') return;
    void supabase.channel(`team_sync_${teamId}`).send({
      type: 'broadcast',
      event: 'device_recheck_request',
      payload: {
        team_id: teamId,
        target_device_id: targetDeviceId || null,
        requested_at: new Date().toISOString(),
      },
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
      const row = rows[0] as { state_json?: unknown; version?: unknown; team_id?: string } | undefined;
      if (row?.team_id && row.team_id !== teamId) return { data: null, error: { code: '42501', message: 'Team mismatch' } };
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
): Promise<number | 'conflict' | 'error'> {
  const epoch = sessionEpoch;
  if (teamId !== activeTeamId || expectedVersion == null) return 'conflict';
  if (typeof supabase.rpc === 'function') {
    const rpcRes = await withTimeout(supabase.rpc('save_scoped_team_data', {
      p_state: payload,
      p_expected_version: expectedVersion,
    }), 12000);

    if (epoch !== sessionEpoch) return 'error';
    if (!rpcRes.error) {
      const resObj = (rpcRes.data || {}) as { status?: string; version?: number; current_version?: number };
      if (resObj.status === 'conflict') {
        return 'conflict';
      }
      if (resObj.status !== 'ok' || typeof resObj.version !== 'number' || resObj.version <= expectedVersion) return 'error';
      return resObj.version;
    }

    if (!isMissingRpcError(rpcRes.error)) {
      console.error('Supabase scoped save error:', rpcRes.error.message);
      return 'error';
    }
  }

  const { data, error } = await withTimeout(supabase
    .from('team_data')
    .update({
      state_json: payload,
      updated_at: new Date().toISOString(),
      version: expectedVersion + 1,
    })
    .eq('team_id', teamId)
    .eq('version', expectedVersion)
    .select('version')
    .maybeSingle(), 12000);

  if (epoch !== sessionEpoch) return 'error';
  if (error) {
    console.error('Supabase versioned save error:', error.message);
    return 'error';
  }
  if (!data) {
    // Check if a newer remote version now exists on the server.
    const remoteVersion = await getRemoteTenantVersion(teamId);
    return remoteVersion !== null && remoteVersion !== expectedVersion ? 'conflict' : 'error';
  }
  return typeof data.version === 'number' && data.version > expectedVersion ? data.version : 'error';
}

// Reconnection may complete after the original upload attempt has ended.
// An open receipt follows only an upload containing the same document version.
type UploadedSnapshot = (state: AppState, outcome: 'synced' | 'conflict') => void;
const uploadListeners = new Set<UploadedSnapshot>();
export function watchCheckoutUpload(invoice: SaleInvoice, update: (status: 'synced' | 'conflict') => void) {
  const epoch = sessionEpoch;
  const listener: UploadedSnapshot = (state, outcome) => {
    if (epoch !== sessionEpoch) return;
    const uploaded = state.salesInvoices.find(row => row.id === invoice.id);
    if (uploaded && sameContent(uploaded, invoice)) update(outcome);
  };
  uploadListeners.add(listener);
  return () => { uploadListeners.delete(listener); };
}

async function persistLocal(team: string | null, state: AppState, operations: OperationRef[] = [{ kind: 'snapshot' }], reset = false) {
  const entries: Array<[string, unknown]> = [[stateKey(team), state], [pendingKey(team), Boolean(team)]];
  if (team) {
    const box = await readBox(team, sessionUser);
    const version = await idbGet<number>(versionKey(team), true);
    entries.push([outboxKey(team), operations.reduce(
      (pending, operation) => appendOperation(pending, version ?? null, operation), box,
    )]);
    if (reset) entries.push([pendingResetKey(team), true]);
  }
  await idbSetMany(entries, true);
}

async function markConflict(team: string, box: SyncOutbox, local: AppState) {
  const epoch = sessionEpoch;
  hasUnsyncedConflict = true;
  lastLocalSaveStatus.pendingCloudSync = true;
  emitSyncStatus('conflict');
  uploadListeners.forEach(listener => listener(local, 'conflict'));
  const nextBox: SyncOutbox = {
    ...box,
    conflict: true,
    operations: box.operations.map(op => ({ ...op, reason: 'conflict' })),
  };
  try {
    await idbSetMany([[outboxKey(team), nextBox], [pendingKey(team), true]], true);
  } catch {
    if (epoch === sessionEpoch) emitStorageWriteError('conflict_marker_failed');
  }
  broadcastConflictReport(team, nextBox);
  return 'conflict' as const;
}

async function remoteCopy(team: string) {
  const { data, error } = await withTimeout(fetchRemoteTeamData(team));
  if (error || !data || typeof data.version !== 'number' || !data.state_json ||
      typeof data.state_json !== 'object' || !Object.keys(data.state_json).length) {
    throw Error('Cloud copy unavailable');
  }
  return { version: data.version, state: data.state_json as AppState };
}

function normalizeScopedCostForVerify<T extends { items?: Array<Record<string, unknown>>; returnedItems?: Array<Record<string, unknown>>; newItems?: Array<Record<string, unknown>>; costPending?: boolean }>(
  docs: T[],
): T[] {
  return docs.map(doc => {
    const copy: Record<string, unknown> = { ...doc };
    delete copy.costPending;
    for (const field of ['items', 'returnedItems', 'newItems'] as const) {
      if (Array.isArray(copy[field])) {
        copy[field] = (copy[field] as Array<Record<string, unknown>>).map(line => {
          const l = { ...line };
          delete l.unitCost;
          return l;
        });
      }
    }
    return copy as T;
  });
}

// The scoped read intentionally hides journals, audit entries, restricted
// modules, and item costs for non-admin writers. Preserve local financial
// evidence separately for admin review while never ignoring a dropped visible
// document, stock delta, tender, sale price, or invoice design.
async function scopedResult(local: AppState, remote: AppState, viewer: Scope) {
  const { migrate } = await stateTools();
  const visible = migrate(remote);
  const submitted = migrate(local);
  const hidden: Partial<Pick<AppState, 'journalEntries' | 'auditLogs'>> = {};
  if (!canResolve(viewer)) {
    delete submitted.teamLicenseKey;
    delete visible.teamLicenseKey;

    for (const section of ['journalEntries', 'auditLogs'] as const) {
      if (!visible[section]?.length && submitted[section]?.length) {
        Object.assign(hidden, { [section]: submitted[section] });
        submitted[section] = [];
      }
    }

    // Ignore sections explicitly redacted to [] by get_scoped_team_data()
    for (const section of [
      'employees', 'payrollRecords', 'employeeAdvances', 'attendanceRecords',
      'purchaseInvoices', 'suppliers', 'fixedAssets',
    ] as const) {
      if (!visible[section]?.length && submitted[section]?.length) {
        submitted[section] = [];
      }
    }

    // Normalize server-redacted item costs (purchasePrice/averageCost/updatedAt)
    // while strictly comparing salePrice, stockQuantity, stockByWarehouse, etc.
    if (visible.items.some(item => item.costRedacted)) {
      const normalizeItem = (item: AppState['items'][number]) => {
        const copy = { ...item } as Record<string, unknown>;
        copy.purchasePrice = 0;
        copy.averageCost = 0;
        delete copy.costRedacted;
        delete copy.updatedAt;
        return copy;
      };
      submitted.items = submitted.items.map(normalizeItem) as unknown as AppState['items'];
      visible.items = visible.items.map(normalizeItem) as unknown as AppState['items'];
    }

    // Normalize server-masked costPending / line unitCost on POS documents
    if (visible.salesInvoices.some(s => s.costPending) || submitted.salesInvoices.some(s => s.costPending)) {
      submitted.salesInvoices = normalizeScopedCostForVerify(submitted.salesInvoices as unknown as Array<Record<string, unknown>>) as unknown as AppState['salesInvoices'];
      visible.salesInvoices = normalizeScopedCostForVerify(visible.salesInvoices as unknown as Array<Record<string, unknown>>) as unknown as AppState['salesInvoices'];
    }
    if (visible.returns.some(r => r.costPending) || submitted.returns.some(r => r.costPending)) {
      submitted.returns = normalizeScopedCostForVerify(submitted.returns as unknown as Array<Record<string, unknown>>) as unknown as AppState['returns'];
      visible.returns = normalizeScopedCostForVerify(visible.returns as unknown as Array<Record<string, unknown>>) as unknown as AppState['returns'];
    }
    if (visible.exchanges.some(e => e.costPending) || submitted.exchanges.some(e => e.costPending)) {
      submitted.exchanges = normalizeScopedCostForVerify(submitted.exchanges as unknown as Array<Record<string, unknown>>) as unknown as AppState['exchanges'];
      visible.exchanges = normalizeScopedCostForVerify(visible.exchanges as unknown as Array<Record<string, unknown>>) as unknown as AppState['exchanges'];
    }

    // Account for SQL transaction category filtering & merge_jsonb_array_append_new ordering
    if (!sameContent(submitted.transactions, visible.transactions)) {
      const subMap = new Map(submitted.transactions.map(t => [t.id, t]));
      const visMap = new Map(visible.transactions.map(t => [t.id, t]));
      const allVisibleMatch = visible.transactions.every(v => sameContent(subMap.get(v.id), v));
      const allMissingAreFiltered = submitted.transactions
        .filter(s => !visMap.has(s.id))
        .every(s => visible.transactions.length === 0 || (s.category !== 'Sales' && s.category !== 'Returns' && s.type !== 'expense'));
      if (allVisibleMatch && allMissingAreFiltered) {
        submitted.transactions = visible.transactions;
      }
    }
  }
  return sameContent(submitted, visible) ? hidden : null;
}

async function appendHiddenEvidence(
  team: string,
  hidden: Partial<Pick<AppState, 'journalEntries' | 'auditLogs'>>,
  current: () => boolean,
): Promise<[string, Record<string, unknown>] | null> {
  if (!Object.keys(hidden).length) return null;
  const key = 'syncUnverified:' + team;
  const existing = await idbGet<Record<string, unknown>>(key, true);
  if (!current()) return null;
  const records = { ...existing };
  for (const rows of Object.values(hidden)) {
    for (const row of rows) records[row.id] = row;
  }
  return [key, records];
}

async function uploadPending(team: string, local: AppState, generation: number): Promise<UploadResult> {
  const epoch = sessionEpoch;
  const current = () => epoch === sessionEpoch && activeTeamId === team;
  if (hasUnsyncedConflict) {
    uploadListeners.forEach(listener => listener(local, 'conflict'));
    return 'conflict';
  }
  emitSyncStatus('syncing');
  let box = await readBox(team, sessionUser);
  let version = knownRemoteVersion;
  if (!current()) return 'pending';
  if (version === null || box.conflict) return markConflict(team, box, local);

  // A previous request may have reached the server. Check the actual state
  // before issuing another CAS, even if more offline edits have arrived.
  let accepted: number | undefined;
  let committedState: AppState = local;
  let adoptedNewerState = false;
  const evidence: Array<[string, unknown]> = [];
  if (box.sending) {
    const prior = box.sending;
    const remote = await remoteCopy(team);
    if (!current()) return 'pending';
    if (remote.version !== prior.version) {
      if (remote.version < prior.version || !sameContent(remote.state, prior.state)) return markConflict(team, box, local);
      version = remote.version;
      if (sameContent(local, prior.state)) accepted = version;
      else {
        const index = box.operations.findIndex(op => op.id === prior.id);
        if (index < 0) return markConflict(team, box, local);
        box = { ...box, sending: undefined, operations: box.operations.slice(index + 1) };
        await idbSetMany([[versionKey(team), version], [baseKey(team), remote], [outboxKey(team), box]], true);
        if (!current()) return 'pending';
        knownRemoteVersion = version;
      }
    }
  }

  if (accepted === undefined) {
    if (!box.operations.length) box = appendOperation(box, version);
    box = {
      ...box,
      sending: { id: box.operations.at(-1)!.id, version, state: local },
      operations: box.operations.map(op => ({ ...op, attempts: op.attempts + 1, reason: 'unconfirmed' })),
    };
    await idbSetMany([[outboxKey(team), box]], true);
    if (!current()) return 'pending';
    const outcome = await pushTenantStateToSupabase(team, local, version);
    if (!current()) return 'pending';

    if (outcome === 'conflict') {
      // Before flagging a blocking conflict, check if local is merely behind
      // cloud (zero unsynced work) OR if disjoint concurrent writes can be
      // cleanly auto-merged without losing any data.
      try {
        const { migrate } = await stateTools();
        const baseRecord = await idbGet<{ version: number; state: AppState }>(baseKey(team), true);
        const trustedBase = baseRecord && baseRecord.version === version ? migrate(baseRecord.state) : null;
        const migratedLocal = migrate(local);

        for (let retry = 0; retry < 2; retry += 1) {
          const remote = await remoteCopy(team);
          if (!current()) return 'pending';
          noteRemoteVersion(team, remote.version);
          const migratedRemote = migrate(remote.state);

          // Case 1: Local has ZERO unsynced work — merely behind cloud. Auto-pull!
          if (hasNoUnsyncedLocalWork(migratedLocal, migratedRemote, trustedBase)) {
            await applyRemoteStateToCache(team, remote.state, remote.version);
            if (!current()) return 'pending';
            emitRemoteStateUpdated(team, remote.state, remote.version);
            uploadListeners.forEach(listener => listener(remote.state, 'synced'));
            return 'synced';
          }

          // Case 2: Disjoint concurrent writes (e.g. POS sale + concurrent expense).
          // Auto-merge ONLY when reducer replay is 100% verified with zero dropped edits.
          const autoMerged = planAutoMerge(migratedLocal, migratedRemote, trustedBase, remote.version, generation);
          if (!autoMerged) break;

          const mergeOutcome = await pushTenantStateToSupabase(team, autoMerged.merged, remote.version);
          if (!current()) return 'pending';
          if (mergeOutcome === 'conflict') continue; // Another concurrent write landed; retry once.
          if (mergeOutcome === 'error') {
            emitSyncStatus('error');
            return 'pending';
          }
          accepted = mergeOutcome;
          committedState = autoMerged.merged;
          adoptedNewerState = true;
          break;
        }
      } catch {
        /* Cloud unreachable or verification failed — fall through to conflict marker */
      }

      if (accepted === undefined) {
        return markConflict(team, box, local);
      }
    } else if (outcome === 'error') {
      emitSyncStatus('error');
      return 'pending';
    } else {
      accepted = outcome;
    }

    // A restricted writer can get an OK for a subset of the submitted keys.
    if (sessionUser?.role && !canResolve(sessionUser)) {
      const remote = await remoteCopy(team);
      if (!current()) return 'pending';
      if (remote.version === accepted) {
        const hidden = await scopedResult(committedState, remote.state, sessionUser);
        if (!current()) return 'pending';
        if (!hidden) return markConflict(team, box, local);
        const ev = await appendHiddenEvidence(team, hidden, current);
        if (ev) evidence.push(ev);
      } else if (remote.version > accepted) {
        // Another device committed right after our accepted write! Verify all
        // our submitted records are safely present in the newer cloud snapshot
        // instead of falsely flagging a blocking sync conflict.
        const { migrate } = await stateTools();
        const baseRecord = await idbGet<{ version: number; state: AppState }>(baseKey(team), true);
        const trustedBase = baseRecord && baseRecord.version === version ? migrate(baseRecord.state) : null;
        if (!hasNoUnsyncedLocalWork(migrate(committedState), migrate(remote.state), trustedBase)) {
          return markConflict(team, box, local);
        }
        const hidden: Partial<Pick<AppState, 'journalEntries' | 'auditLogs'>> = {};
        if (!remote.state.journalEntries?.length && committedState.journalEntries?.length) {
          hidden.journalEntries = committedState.journalEntries;
        }
        if (!remote.state.auditLogs?.length && committedState.auditLogs?.length) {
          hidden.auditLogs = committedState.auditLogs;
        }
        const ev = await appendHiddenEvidence(team, hidden, current);
        if (ev) evidence.push(ev);
        accepted = remote.version;
        committedState = remote.state;
        adoptedNewerState = true;
      } else {
        return markConflict(team, box, local);
      }
    }
  }

  // Serialized writes: any newer in-memory revision is queued behind us.
  // Advance version, base and acknowledgement as a single durable commit.
  await idbSetMany([
    ...evidence,
    ...(adoptedNewerState ? [[stateKey(team), committedState] as [string, unknown]] : []),
    [versionKey(team), accepted], [baseKey(team), { version: accepted, state: committedState }],
    [outboxKey(team), cleanBox(box, sessionUser)], [pendingKey(team), false],
    [syncedHashKey(team), stateFingerprint(committedState)], [pendingResetKey(team), false],
  ], true);
  if (!current()) return 'pending';
  if (adoptedNewerState) {
    fileCache = committedState;
  }
  knownRemoteVersion = accepted;
  noteRemoteVersion(team, accepted);
  broadcastTeamSyncSignal(team, accepted);
  if (adoptedNewerState) {
    emitRemoteStateUpdated(team, committedState, accepted);
  }
  uploadListeners.forEach(listener => listener(committedState, 'synced'));
  if (generation === pendingGeneration) {
    lastLocalSaveStatus.pendingCloudSync = false;
    emitSyncStatus('success');
  }
  return 'synced';
}

async function forceSyncInternal(): Promise<boolean> {
  if (hasUnsyncedConflict || !lastLocalSaveStatus.ok) return false;
  const generation = pendingGeneration;
  const user = await withTimeout(getCurrentUser()).catch(() => null);
  if (!user?.teamId) return !activeTeamId;
  const team = user.teamId;
  const local = await idbGet<AppState>(stateKey(team), true);
  const pending = await idbGet<boolean>(pendingKey(team), true);
  if (generation !== pendingGeneration || team !== activeTeamId || !sameUser(user)) return false;
  if (!pending) return true;
  if (!local) return false;
  try {
    return await uploadPending(team, local, generation) === 'synced';
  } catch {
    if (generation === pendingGeneration) emitSyncStatus('error');
    return false;
  }
}

function sameUser(user: Scope) {
  return !sessionUser || (sessionUser.id === user.id && sessionUser.role === user.role);
}

export function forceSync(): Promise<boolean> {
  const epoch = sessionEpoch;
  return enqueueSyncOp(() => epoch === sessionEpoch ? forceSyncInternal() : Promise.resolve(false));
}

export async function loadFromFile(expectedTeamId?: string | null, actor?: Scope): Promise<AppState | null> {
  const attempt = ++loadAttempt;
  const generation = pendingGeneration;
  const checkAttempt = () => {
    if (attempt !== loadAttempt || generation !== pendingGeneration) throw new Error('Superseded company load');
  };
  const user = await getCurrentUser();
  checkAttempt();
  const resolvedTeamId = expectedTeamId ?? user?.teamId ?? null;
  if (user?.teamId && expectedTeamId && user.teamId !== expectedTeamId) {
    throw new Error('Tenant session mismatch while loading state');
  }

  if (activeTeamId !== resolvedTeamId) observedVersion = 0;
  activeTeamId = resolvedTeamId;
  knownRemoteVersion = null;
  const local = await idbGet<AppState>(stateKey(resolvedTeamId), true);
  const hasPendingSync = Boolean(await idbGet<boolean>(pendingKey(resolvedTeamId), true));
  const storedVersion = await idbGet<number>(versionKey(resolvedTeamId));
  const box = resolvedTeamId ? await readBox(resolvedTeamId) : null;
  const viewer = user ?? actor;
  if (actor && user && (actor.id !== user.id || actor.role !== user.role)) throw Error('Company session changed');
  const otherScope = box?.userId && (box.userId !== viewer?.id || box.role !== viewer?.role);
  if (otherScope && (hasPendingSync || !user) && (!user || !canResolve(user))) {
    throw Error('Pending data belongs to another user. Sign in with the original account or a company administrator.');
  }
  if (hasPendingSync && !box?.userId && viewer?.role && !canResolve(viewer)) {
    throw Error('Administrator review required for legacy pending data');
  }
  if (hasPendingSync && !local) throw Error('Pending company snapshot unavailable');
  if (box?.operations.length && !hasPendingSync) throw Error('Pending operations require recovery');
  const hasPendingReset = Boolean(await idbGet<boolean>(pendingResetKey(resolvedTeamId)));
  checkAttempt();
  sessionUser = viewer ? { id: viewer.id, role: viewer.role } : null;
  sessionUserName = user?.name || null;
  lastLocalSaveStatus.pendingCloudSync = hasPendingSync;
  hasUnsyncedConflict = Boolean(box?.conflict || (otherScope && hasPendingSync));
  if (typeof storedVersion === 'number') {
    knownRemoteVersion = storedVersion;
  }

  if (!user || !user.teamId) {
    if (resolvedTeamId) emitSyncStatus('offline');
    if (resolvedTeamId && !local) throw new Error('Company session unavailable');
    if (local) fileCache = local;
    return local || null;
  }

  const teamId = user.teamId;

  let data: { state_json?: unknown; version?: unknown } | null = null;
  let error: { code?: string; message?: string } | null = null;
  // L13: Retry once automatically on cold-start timeout / transient network hiccup before failing.
  const attemptTimeouts = local ? [3500] : [5000, 7000];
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

  checkAttempt();
  if (error || !data) {
    const denied = error?.code === '42501' || /unauthorized|forbidden|permission denied/i.test(error?.message || '');
    if (local && !denied && !otherScope) {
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

  if (typeof data.version !== 'number') throw Error('Invalid cloud version');
  if (storedVersion != null && data.version < storedVersion) throw Error('Cloud version regressed. Local data preserved.');
  const remoteVersion = data.version;
  const remoteState = data.state_json && typeof data.state_json === 'object' && Object.keys(data.state_json).length
    ? data.state_json as AppState : null;

  if (!hasPendingSync) {
    if (remoteState) {
      await applyRemoteStateToCache(teamId, remoteState, remoteVersion);
      checkAttempt();
      return remoteState;
    }
    if (local && !otherScope) throw Error('Empty cloud response. Local data preserved.');
    await idbSetMany([[versionKey(teamId), remoteVersion], [stateKey(teamId), null],
      [baseKey(teamId), null], [outboxKey(teamId), cleanBox(box!, user)]], true);
    checkAttempt();
    knownRemoteVersion = remoteVersion;
    fileCache = null;
    emitSyncStatus('success');
    return null;
  }
  if (!local || !box) throw Error('Missing local snapshot');
  const base = await idbGet<{ version: number; state: AppState }>(baseKey(teamId), true);
  checkAttempt();
  fileCache = local;

  // Recover a confirmed resolution when the acknowledgement or the final
  // local commit was interrupted. Never apply it over later local edits.
  if (box.conflict && box.sending && remoteState && remoteVersion > box.sending.version &&
      user.isActive && canResolve(user) && sameContent(remoteState, box.sending.state)) {
    const saved = await idbGet<SyncArchive>(archiveKey(teamId, box.sending.id), true);
    checkAttempt();
    if (saved?.team === teamId && sameContent(local, saved.local)) {
      await applyRemoteStateToCache(teamId, remoteState, remoteVersion, box.sending);
      checkAttempt();
      return remoteState;
    }
  }

  // Never infer that a company is empty from its stock count. Only a pristine
  // legacy installation (including its design) can be abandoned automatically.
  const { getDefaultState, migrate } = await stateTools();
  checkAttempt();
  const pristine = () => {
    const fresh = getDefaultState();
    fresh.treasuryAccounts[0].createdAt = local.treasuryAccounts?.[0]?.createdAt;
    if (fresh.warehouses?.length) fresh.warehouses[0].createdAt = local.warehouses?.[0]?.createdAt ?? '';
    return sameContent(fresh, local);
  };
  const unchanged = !hasPendingReset && !box.operations.length && !box.conflict &&
    (base ? base.version === storedVersion && sameContent(base.state, local) : pristine());
  const cleanBehind = Boolean(
    !hasPendingReset && !otherScope && remoteState
    && hasNoUnsyncedLocalWork(
      migrate(local),
      migrate(remoteState),
      base && base.version === storedVersion ? migrate(base.state) : null,
    ),
  );
  if (remoteState && (sameContent(local, remoteState) || unchanged || cleanBehind)) {
    await applyRemoteStateToCache(teamId, remoteState, remoteVersion);
    checkAttempt();
    return remoteState;
  }
  if (!hasUnsyncedConflict && storedVersion != null &&
      (remoteVersion === storedVersion || (box.sending && sameContent(remoteState, box.sending.state)))) {
    if (!await forceSync() && !hasUnsyncedConflict && generation === pendingGeneration) emitSyncStatus('error');
    checkAttempt();
    return local;
  }
  noteRemoteVersion(teamId, remoteVersion);
  await markConflict(teamId, box, local);
  return local;
}

type UploadResult = 'synced' | 'conflict' | 'pending';
type LocalWrite = { ok: boolean; generation: number };

export interface CheckoutWrite {
  invoice: SaleInvoice;
  teamId: string | null;
  session: number;
  local: Promise<LocalWrite>;
  cloud: Promise<UploadResult>;
}

export interface InvoiceDesignWrite {
  version: number;
  teamId: string | null;
  session: number;
  local: Promise<LocalWrite>;
  cloud: Promise<UploadResult>;
}

// Checkout snapshots form their own queue boundaries. The exact reducer output
// (including the accepted document) and its dirty flag share one IDB transaction.
export function saveCheckout(state: AppState, invoice: SaleInvoice, teamId: string | null, kind: 'ADD_SALE' | 'UPDATE_SALE' = 'ADD_SALE'): CheckoutWrite {
  if (teamId !== activeTeamId || !state.salesInvoices.includes(invoice)) {
    throw new Error('Checkout session or invoice mismatch');
  }
  const session = sessionEpoch;
  let confirm!: (result: LocalWrite) => void;
  const local = new Promise<LocalWrite>(resolve => { confirm = resolve; });
  checkoutWrites++;
  const cloud = queueSave(state, teamId, result => {
    if (session === sessionEpoch) checkoutWrites--;
    confirm(result);
  }, { kind, documentId: invoice.id }).then(result => result ?? 'pending');
  return { invoice, teamId, session, local, cloud };
}

/**
 * Confirmed durable persistence boundary for InvoiceDesign edits (P02 fix).
 * Verifies local IndexedDB/file writeback before reporting success so the UI
 * never announces a save that failed to persist on disk.
 */
export function saveInvoiceDesignWrite(
  state: AppState,
  expectedVersion: number,
  teamId: string | null,
): InvoiceDesignWrite {
  if (teamId !== activeTeamId || (state.invoiceDesign?.version || 1) !== expectedVersion) {
    throw new Error('Invoice design session or version mismatch');
  }
  const session = sessionEpoch;
  const previousCache = fileCache;
  let confirm!: (result: LocalWrite) => void;
  const local = new Promise<LocalWrite>(resolve => { confirm = resolve; });
  const cloud = queueSave(state, teamId, result => {
    if (!result.ok) {
      if (session === sessionEpoch && fileCache === state) {
        fileCache = previousCache;
      }
      confirm(result);
      return;
    }
    void idbGet<AppState>(stateKey(teamId), true)
      .then(stored => {
        const verified = Boolean(
          session === sessionEpoch
          && stored
          && (stored.invoiceDesign?.version || 1) === expectedVersion
          && sameContent(stored.invoiceDesign, state.invoiceDesign),
        );
        if (!verified && session === sessionEpoch && fileCache === state) {
          fileCache = previousCache;
        }
        confirm({ ok: verified, generation: result.generation });
      })
      .catch(() => {
        if (session === sessionEpoch && fileCache === state) {
          fileCache = previousCache;
        }
        confirm({ ok: false, generation: result.generation });
      });
  }, { kind: 'UPDATE_INVOICE_DESIGN', documentId: `design-v${expectedVersion}` }).then(result => result ?? 'pending');
  return { version: expectedVersion, teamId, session, local, cloud };
}

export async function saveToFile(state: AppState, expectedTeamId?: string | null, operation?: OperationRef): Promise<void> {
  await queueSave(state, expectedTeamId, undefined, operation);
}

function queueSave(
  state: AppState,
  expectedTeamId?: string | null,
  confirm?: (result: LocalWrite) => void,
  operation: OperationRef = { kind: 'snapshot' },
): Promise<UploadResult | void> {
  const targetTeamId = expectedTeamId !== undefined ? expectedTeamId : activeTeamId;
  if (activeTeamId !== targetTeamId) {
    // A stale callback cannot replace the active store, even before auth resolves.
    return Promise.resolve();
  }
  fileCache = state;
  const generation = ++pendingGeneration;
  if (!confirm && queuedSave && queuedSave.teamId === targetTeamId) {
    queuedSave.operations.push(operation);
    queuedSave.state = state;
    queuedSave.generation = generation;
    return writeQueue;
  }
  const batch = { teamId: targetTeamId, state, generation, operations: [operation] };
  const epoch = sessionEpoch;
  queuedSave = confirm ? null : batch;
  return enqueueSyncOp<UploadResult | void>(async () => {
    if (queuedSave === batch) queuedSave = null;
    const { generation: writeGeneration, state: currentState, teamId: scopedTeamId } = batch;
    try {
      await persistLocal(scopedTeamId, currentState, batch.operations);
    } catch (err) {
      confirm?.({ ok: false, generation: writeGeneration });
      if (epoch !== sessionEpoch) return;
      console.error('fileStore: failed to save:', err);
      lastLocalSaveStatus = {
        ok: false, generation: writeGeneration, savedAt: null,
        errorCode: 'durable_save_failed', pendingCloudSync: true,
      };
      if (!confirm) emitStorageWriteError('durable_save_failed');
      emitSyncStatus('error');
      return;
    }
    confirm?.({ ok: epoch === sessionEpoch, generation: writeGeneration });
    if (epoch !== sessionEpoch) return;
    try {
      lastLocalSaveStatus = {
        ok: true,
        generation: writeGeneration,
        savedAt: new Date().toISOString(),
        errorCode: null,
        pendingCloudSync: true,
      };

      if (!scopedTeamId) {
        lastLocalSaveStatus.pendingCloudSync = false;
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        emitSyncStatus('offline');
        return;
      }
      const user = await withTimeout(getCurrentUser());
      if (epoch !== sessionEpoch) return;
      if (!user?.teamId) {
        emitSyncStatus('offline');
        return;
      }

      // Cross-tenant safety: never push another tenant's payload into the signed-in team.
      if (scopedTeamId && scopedTeamId !== user.teamId) {
        console.warn('Blocked cross-tenant sync write:', { scopedTeamId, activeUserTeamId: user.teamId });
        return;
      }

      if (!sameUser(user)) throw Error('Session changed');
      return await uploadPending(user.teamId, currentState, writeGeneration);
    } catch {
      // A transport failure cannot undo an already committed local write.
      if (epoch === sessionEpoch) emitSyncStatus('error');
    }
  });
}

export async function flushDurableLocalState(
  stateOverride?: AppState,
  expectedTeamId?: string | null,
): Promise<{ ok: true; pendingCloudSync: boolean; verifiedAt: string } | { ok: false; errorCode: string }> {
  await writeQueue;
  const scopedTeamId = expectedTeamId !== undefined ? expectedTeamId : activeTeamId;
  if (scopedTeamId !== activeTeamId) return { ok: false, errorCode: 'session_changed' };
  const generation = pendingGeneration;
  const snapshot = stateOverride ?? fileCache;
  if (!snapshot) {
    return { ok: false, errorCode: 'missing_snapshot' };
  }

  try {
    const existingPending = await idbGet<boolean>(pendingKey(scopedTeamId), true);
    if (generation !== pendingGeneration) return { ok: false, errorCode: 'state_changed' };
    const { migrate } = await stateTools();
    const stored = await idbGet<AppState>(stateKey(scopedTeamId), true);
    if (generation !== pendingGeneration) return { ok: false, errorCode: 'state_changed' };
    if (stored && !sameContent(migrate(stored), migrate(snapshot)) && (lastLocalSaveStatus.ok || snapshot !== fileCache)) {
      throw Error('Refusing a stale close snapshot');
    }
    const pendingFlag = Boolean(existingPending || hasUnsyncedConflict || lastLocalSaveStatus.pendingCloudSync);
    if (pendingFlag && !lastLocalSaveStatus.ok) await persistLocal(scopedTeamId, snapshot);
    else await idbSetMany([[stateKey(scopedTeamId), snapshot], [pendingKey(scopedTeamId), pendingFlag]], true, () => generation === pendingGeneration);
    const verified = await idbGet<AppState>(stateKey(scopedTeamId), true);
    if (!verified || JSON.stringify(verified) !== JSON.stringify(snapshot) || generation !== pendingGeneration) {
      throw new Error('Durable readback does not match the latest state');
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
    if (generation !== pendingGeneration) return { ok: false, errorCode: 'state_changed' };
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
  if (targetTeamId && !await canDiscardTenantCache(targetTeamId)) throw Error('Pending changes must be resolved first');
  fileCache = null;
  knownRemoteVersion = null;
  hasUnsyncedConflict = false;
  await idbDeleteMany([
    stateKey(targetTeamId),
    pendingKey(targetTeamId),
    versionKey(targetTeamId),
    syncedHashKey(targetTeamId),
    pendingResetKey(targetTeamId),
    ...(targetTeamId ? [outboxKey(targetTeamId), baseKey(targetTeamId)] : []),
  ]);
}

// Permit a supervisor to sign in on the same device without dropping a
// cashier's pending copy. A failed local write still blocks handoff.
export async function canHandOffConflict(team: string) {
  const generation = pendingGeneration;
  await writeQueue;
  const { migrate } = await stateTools();
  const box = await readBox(team);
  const local = await idbGet<AppState>(stateKey(team), true);
  return generation === pendingGeneration && team === activeTeamId && hasUnsyncedConflict &&
    lastLocalSaveStatus.ok && !checkoutWrites && !queuedSave && box.conflict && !!local &&
    !!fileCache && sameContent(migrate(local), migrate(fileCache));
}

export async function canDiscardTenantCache(teamId: string | null): Promise<boolean> {
  if (!teamId) return false;
  try {
    const pending = await idbGet<boolean>(pendingKey(teamId), true);
    const reset = await idbGet<boolean>(pendingResetKey(teamId), true);
    if (pending || reset || (await readBox(teamId)).operations.length) return false;
    return teamId !== activeTeamId || (!queuedSave && !checkoutWrites && !hasUnsyncedConflict && lastLocalSaveStatus.ok && !lastLocalSaveStatus.pendingCloudSync);
  } catch {
    return false;
  }
}

/**
 * Remove disposable cache and credentials on sign-out. Recovery copies and
 * unconfirmed financial evidence are retained locally for administrators.
 */
export async function clearTenantLocalCache(teamId?: string | null): Promise<void> {
  const targetTeamId = teamId !== undefined ? teamId : activeTeamId;
  const scope = targetTeamId || 'local';
  await writeQueue;
  // A logout or cancelled password reset must not delete the only copy.
  if (!await canDiscardTenantCache(targetTeamId)) {
    await idbDeleteMany(['auth_roles:' + scope, 'gist_token_' + scope]);
    return;
  }
  await idbDeleteMany([
    stateKey(targetTeamId),
    pendingKey(targetTeamId),
    versionKey(targetTeamId),
    syncedHashKey(targetTeamId),
    pendingResetKey(targetTeamId),
    ...(targetTeamId ? [outboxKey(targetTeamId), baseKey(targetTeamId)] : []),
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
  const generation = pendingGeneration;
  const team = expectedTeamId ?? null;
  const user = await getCurrentUser().catch(() => null);
  const unchanged = () => generation === pendingGeneration && team === activeTeamId;
  const failure = { ok: false, cloudSynced: false, error: 'Session changed or pending operations require review' };
  if (!unchanged() || team !== (user?.teamId ?? null) || !lastLocalSaveStatus.ok) return failure;
  if (hasUnsyncedConflict) {
    if (!team) return failure;
    const healed = await tryAutoHealConflictInternal(team, generation);
    if (healed.status !== 'healed') return failure;
  }
  try {
    if (team) {
      if (!user || !canResolve(user) || !sameUser(user) || !await canDiscardTenantCache(team)) return failure;
      const remote = await remoteCopy(team);
      if (!unchanged() || remote.version !== knownRemoteVersion || !fileCache) return failure;
      await archiveCopies({ team, actor: user.id, local: fileCache, cloud: remote.state, base: remote.state,
        version: remote.version, outbox: await readBox(team), strategy: 'restore', note: 'Database restore or reset' });
      if (!unchanged()) return failure;
    }
    await persistLocal(team, state, [{ kind: 'restore' }], true);
    if (!unchanged()) return failure;
    fileCache = state;
    lastLocalSaveStatus = { ok: true, generation: ++pendingGeneration, savedAt: new Date().toISOString(), errorCode: null, pendingCloudSync: Boolean(team) };
    if (!team) return { ok: true, cloudSynced: false };
    const cloudSynced = await forceSyncInternal();
    return { ok: true, cloudSynced, error: cloudSynced ? undefined : 'Pending cloud sync' };
  } catch {
    return { ...failure, error: 'Could not verify recovery copies or save replacement' };
  }
}

export function forceOverwriteTenantState(
  state: AppState,
  expectedTeamId?: string | null,
): Promise<{ ok: boolean; cloudSynced: boolean; error?: string }> {
  const targetTeam = expectedTeamId === undefined ? activeTeamId : expectedTeamId;
  const epoch = sessionEpoch;
  return enqueueSyncOp(async () => epoch === sessionEpoch ? forceOverwriteTenantStateInternal(state, targetTeam)
    : { ok: false, cloudSynced: false, error: 'Session changed' });
}

export function pullLatestFromCloud(
  expectedTeamId?: string | null,
): Promise<{ status: 'updated'; state: AppState } | { status: 'up_to_date' | 'conflict' | 'error' }> {
  const epoch = sessionEpoch;
  return enqueueSyncOp(async () => {
    const user = await withTimeout(getCurrentUser()).catch(() => null);
    const teamId = user?.teamId ?? null;
    if (epoch !== sessionEpoch || !user || !sameUser(user) || !teamId || teamId !== activeTeamId || !lastLocalSaveStatus.ok) return { status: 'error' };
    if (queuedSave || checkoutWrites) return { status: 'up_to_date' };
    const generation = pendingGeneration;
    if (expectedTeamId && expectedTeamId !== teamId) return { status: 'up_to_date' };
    if (hasUnsyncedConflict) {
      const healed = await tryAutoHealConflictInternal(teamId, generation);
      if (healed.status === 'healed') {
        return { status: 'updated', state: healed.state };
      }
      return { status: 'conflict' };
    }

    const hasPendingSync = Boolean(await idbGet<boolean>(pendingKey(teamId), true).catch(() => true));
    if (hasPendingSync) {
      const pushed = await forceSyncInternal().catch(() => false);
      if (hasUnsyncedConflict) return { status: 'conflict' };
      if (!pushed) return { status: 'error' };
    }

    try {
      const { data, error } = await withTimeout(
        fetchRemoteTeamData(teamId),
      );

      if (generation !== pendingGeneration || teamId !== activeTeamId) return { status: 'up_to_date' };
      if (error || !data) {
        emitSyncStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'error');
        return { status: 'error' };
      }

      if (typeof data.version !== 'number') return { status: 'error' };
      const remoteVersion = data.version;
      if (knownRemoteVersion !== null && remoteVersion < knownRemoteVersion) return { status: 'error' };
      const remoteState =
        data.state_json && typeof data.state_json === 'object' && Object.keys(data.state_json).length > 0
          ? (data.state_json as AppState)
          : null;

      if (generation !== pendingGeneration || teamId !== activeTeamId) return { status: 'up_to_date' };
      if (knownRemoteVersion === null || remoteVersion > knownRemoteVersion) {
        if (remoteState) {
          noteRemoteVersion(teamId, remoteVersion);
          await applyRemoteStateToCache(teamId, remoteState, remoteVersion);
          if (generation !== pendingGeneration) return { status: 'up_to_date' };
          emitRemoteStateUpdated(teamId, remoteState, remoteVersion);
          return { status: 'updated', state: remoteState };
        }
        // An empty response cannot validate the stock in a populated cart.
        noteRemoteVersion(teamId, remoteVersion);
        return { status: 'error' };
      }

      emitSyncStatus('success');
      return { status: 'up_to_date' };
    } catch {
      if (epoch !== sessionEpoch) return { status: 'error' };
      emitSyncStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'error');
      return { status: 'error' };
    }
  });
}

export function saveStateNow(
  state: AppState,
  expectedTeamId?: string | null,
): Promise<{ localOk: boolean; cloudOk: boolean; conflict?: boolean; error?: string }> {
  const epoch = sessionEpoch;
  const team = expectedTeamId === undefined ? activeTeamId : expectedTeamId;
  const generation = pendingGeneration;
  return enqueueSyncOp(async () => {
    if (team !== activeTeamId || epoch !== sessionEpoch || generation !== pendingGeneration) {
      return { localOk: false, cloudOk: false, error: 'Session or state changed' };
    }
    try {
      const pending = await idbGet<boolean>(pendingKey(team), true);
      const saved = await idbGet<AppState>(stateKey(team), true);
      if (!pending && !hasUnsyncedConflict && knownRemoteVersion !== null && sameContent(saved, state)) {
        return { localOk: true, cloudOk: true };
      }
      if (generation !== pendingGeneration) return { localOk: false, cloudOk: false, error: 'State changed' };
      if (!pending || !sameContent(saved, state)) await persistLocal(team, state);
    } catch {
      if (epoch === sessionEpoch) {
        lastLocalSaveStatus.ok = false;
        emitStorageWriteError('durable_save_failed');
      }
      return { localOk: false, cloudOk: false, error: 'Local durable save failed' };
    }
    if (generation !== pendingGeneration) return { localOk: false, cloudOk: false, error: 'State changed' };
    fileCache = state;
    lastLocalSaveStatus = { ok: true, generation, savedAt: new Date().toISOString(), errorCode: null, pendingCloudSync: Boolean(team) };
    const cloudOk = !team || await forceSyncInternal();
    return { localOk: true, cloudOk, conflict: hasUnsyncedConflict, error: cloudOk ? undefined : 'Cloud sync pending' };
  });
}

export async function awaitLatestCloudSync(): Promise<{
  localOk: boolean;
  cloudOk: boolean;
  conflict?: boolean;
  error?: string;
}> {
  while (queuedSave) {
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
  if (localStatus.ok && user?.teamId && localStatus.pendingCloudSync && isOnline) {
    await forceSync().catch(() => false);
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
    cloudOk: refreshedLocal.ok && !refreshedLocal.pendingCloudSync && status === 'success',
    conflict: false,
    error: status === 'error' ? 'Cloud sync failed' : status === 'offline' ? 'Offline' : undefined,
  };
}

async function supervisor() {
  const epoch = sessionEpoch;
  const user = await withTimeout(getCurrentUser());
  if (epoch !== sessionEpoch || !user?.isActive || !user.teamId || user.teamId !== activeTeamId ||
      !canResolve(user) || !sameUser(user)) throw Error('Company administrator required');
  return { team: user.teamId, actor: user.id };
}

export async function readUnverifiedEvidence() {
  const epoch = sessionEpoch;
  const { team } = await supervisor();
  const records = await idbGet<Record<string, unknown>>('syncUnverified:' + team, true);
  return epoch === sessionEpoch ? records : null;
}

export async function readSyncRecovery(id?: string) {
  const epoch = sessionEpoch;
  const { team } = await supervisor();
  const decisions = await history(team);
  const key = id ?? decisions.at(-1)?.id;
  if (!key || !decisions.some(row => row.id === key)) return null;
  const record = await idbGet<SyncArchive>(archiveKey(team, key), true);
  if (epoch !== sessionEpoch || !record || record.team !== team || record.id !== key) return null;
  return { record, decisions };
}

async function readConflict() {
  const generation = pendingGeneration;
  const { team, actor } = await supervisor();
  const current = () => generation === pendingGeneration && team === activeTeamId &&
    !queuedSave && !checkoutWrites && hasUnsyncedConflict && lastLocalSaveStatus.ok;
  if (!current()) throw Error('Review expired');
  const local = await idbGet<AppState>(stateKey(team), true);
  const base = await idbGet<{ state: AppState; version: number }>(baseKey(team), true);
  const outbox = await readBox(team);
  const remote = await remoteCopy(team);
  const { migrate } = await stateTools();
  if (!current() || !local || !sameContent(migrate(local), migrate(fileCache ?? {}))) throw Error('Local data changed');
  const trustedBase = base && base.version === knownRemoteVersion ? base.state : null;
  return {
    team, actor, local, cloud: remote.state, version: remote.version, base: trustedBase, outbox,
    generation, current,
  };
}

async function review(input: Awaited<ReturnType<typeof readConflict>>) {
  const { local, cloud, base, version, generation, outbox } = input;
  const { migrate } = await stateTools();
  if (!input.current()) throw Error('Review expired');
  const plan = planSyncReview(migrate(local), migrate(cloud), base && migrate(base), version, generation);
  // A redacted employee snapshot must never replace the administrator view.
  if (!outbox.role || (outbox.role !== 'owner' && outbox.role !== 'admin')) plan.summary.canReplace = false;
  return plan;
}

export async function inspectTenantSyncConflict(): Promise<SyncConflictSummary | null> {
  try {
    return (await review(await readConflict())).summary;
  } catch {
    return null;
  }
}

async function tryAutoHealConflictInternal(
  teamId: string,
  generation: number,
): Promise<{ status: 'healed'; state: AppState } | { status: 'conflict' | 'error'; statusInfo?: LocalConflictStatus }> {
  if (!hasUnsyncedConflict || teamId !== activeTeamId || queuedSave || checkoutWrites || !lastLocalSaveStatus.ok) {
    return { status: 'conflict' };
  }
  try {
    const local = await idbGet<AppState>(stateKey(teamId), true);
    const base = await idbGet<{ state: AppState; version: number }>(baseKey(teamId), true);
    const outbox = await readBox(teamId);
    const hasPendingReset = Boolean(await idbGet<boolean>(pendingResetKey(teamId)));
    const remote = await remoteCopy(teamId);
    const { migrate } = await stateTools();
    if (generation !== pendingGeneration || teamId !== activeTeamId || !local) {
      return { status: 'error' };
    }
    noteRemoteVersion(teamId, remote.version);
    const trustedBase = base && base.version === knownRemoteVersion ? migrate(base.state) : null;
    const clean = !hasPendingReset && hasNoUnsyncedLocalWork(migrate(local), migrate(remote.state), trustedBase);
    if (clean) {
      await applyRemoteStateToCache(teamId, remote.state, remote.version);
      if (generation !== pendingGeneration) return { status: 'error' };
      emitRemoteStateUpdated(teamId, remote.state, remote.version);
      return { status: 'healed', state: remote.state };
    }
    return {
      status: 'conflict',
      statusInfo: {
        hasConflict: true,
        hasUnsyncedWork: true,
        pendingOps: outbox.operations.length,
        localVersion: knownRemoteVersion,
        remoteVersion: remote.version,
        deviceId: outbox.deviceId,
      },
    };
  } catch {
    return { status: 'error' };
  }
}

/**
 * Safe, read-only conflict inspection available to ALL roles (including cashiers).
 * Tells the UI whether this terminal is merely behind cloud with zero unsynced
 * local work (eligible for safe one-click Refresh from Cloud) or genuinely holds
 * unpushed local changes requiring supervisor review.
 */
export async function inspectLocalConflictStatus(): Promise<LocalConflictStatus> {
  const team = activeTeamId;
  if (!team || !hasUnsyncedConflict) {
    return {
      hasConflict: false,
      hasUnsyncedWork: false,
      pendingOps: 0,
      localVersion: knownRemoteVersion,
      remoteVersion: observedVersion > 0 ? observedVersion : knownRemoteVersion,
      deviceId: null,
    };
  }
  try {
    const local = await idbGet<AppState>(stateKey(team), true);
    const base = await idbGet<{ state: AppState; version: number }>(baseKey(team), true);
    const outbox = await readBox(team);
    const hasPendingReset = Boolean(await idbGet<boolean>(pendingResetKey(team)));
    let remoteVersion: number | null = observedVersion > 0 ? observedVersion : null;
    let hasUnsyncedWork = true;
    if (local) {
      try {
        const remote = await remoteCopy(team);
        remoteVersion = remote.version;
        noteRemoteVersion(team, remote.version);
        const { migrate } = await stateTools();
        const trustedBase = base && base.version === knownRemoteVersion ? migrate(base.state) : null;
        hasUnsyncedWork = hasPendingReset || !hasNoUnsyncedLocalWork(migrate(local), migrate(remote.state), trustedBase);
      } catch {
        hasUnsyncedWork = true;
      }
    }
    return {
      hasConflict: true,
      hasUnsyncedWork,
      pendingOps: outbox.operations.length,
      localVersion: knownRemoteVersion,
      remoteVersion,
      deviceId: outbox.deviceId,
    };
  } catch {
    return {
      hasConflict: hasUnsyncedConflict,
      hasUnsyncedWork: true,
      pendingOps: 0,
      localVersion: knownRemoteVersion,
      remoteVersion: observedVersion > 0 ? observedVersion : null,
      deviceId: null,
    };
  }
}

/**
 * Safely heals a conflict for ANY role (including cashier) ONLY when verified
 * against cloud that zero unsynced local work would be lost. Refuses if any
 * unpushed local document or edit exists.
 */
export function refreshCleanConflictFromCloud(): Promise<{
  ok: boolean;
  healed: boolean;
  hasUnsyncedWork?: boolean;
  state?: AppState;
  error?: string;
}> {
  const epoch = sessionEpoch;
  return enqueueSyncOp(async () => {
    if (epoch !== sessionEpoch || !activeTeamId) {
      return { ok: false, healed: false, error: 'Session changed' };
    }
    const generation = pendingGeneration;
    const res = await tryAutoHealConflictInternal(activeTeamId, generation);
    if (res.status === 'healed') {
      return { ok: true, healed: true, hasUnsyncedWork: false, state: res.state };
    }
    if (res.status === 'conflict') {
      return {
        ok: false,
        healed: false,
        hasUnsyncedWork: true,
        error: 'Unsynced local work exists and requires administrator review.',
      };
    }
    return { ok: false, healed: false, error: 'Could not reach cloud to verify local state.' };
  });
}

/**
 * Broadcasts an explicit sync conflict alert from this terminal to connected
 * owners/administrators so they see the terminal's status in real time.
 */
export async function notifyOwnerOfSyncConflict(): Promise<boolean> {
  const team = activeTeamId;
  if (!team) return false;
  try {
    const outbox = await readBox(team);
    const status = await inspectLocalConflictStatus();
    broadcastConflictReport(team, outbox, {
      hasUnsyncedWork: status.hasUnsyncedWork,
      remoteVersion: status.remoteVersion,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds a downloadable recovery file for BOTH administrators and staff.
 * Uses the archived resolution record if present, or falls back to the live
 * conflicted local/cloud snapshot in IndexedDB so Download NEVER silently fails.
 */
export async function buildSyncRecoveryExport(
  format: 'record' | 'local' | 'cloud' | 'proof',
): Promise<{ fileName: string; content: string } | null> {
  const team = activeTeamId;
  if (!team) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const { createSignedBackup } = await import('./backup');

  if (format === 'proof') {
    const proof = await readUnverifiedEvidence().catch(() => null);
    const outbox = await readBox(team).catch(() => null);
    if (!proof && (!outbox || !outbox.operations.length)) return null;
    return {
      fileName: `sync-proof-${stamp}.json`,
      content: JSON.stringify({
        exportedAt: new Date().toISOString(),
        teamId: team,
        localVersion: knownRemoteVersion,
        unverifiedEvidence: proof ?? null,
        outbox: outbox ? { ...outbox, sending: outbox.sending ? { id: outbox.sending.id, version: outbox.sending.version } : undefined } : null,
      }, null, 2),
    };
  }

  // Prefer past resolution archive when available for administrators.
  const archive = await readSyncRecovery().catch(() => null);
  if (archive) {
    if (format === 'local') {
      return {
        fileName: `sync-local-${archive.record.id}.esbak`,
        content: await createSignedBackup(archive.record.local),
      };
    }
    if (format === 'cloud') {
      return {
        fileName: `sync-cloud-${archive.record.id}.esbak`,
        content: await createSignedBackup(archive.record.cloud),
      };
    }
    return {
      fileName: `sync-record-${archive.record.id}.json`,
      content: JSON.stringify(archive, null, 2),
    };
  }

  // Fallback for active unresolved conflicts (before any decision archive exists)
  // and for non-admin staff exporting their own device's local recovery snapshot.
  const local = (await idbGet<AppState>(stateKey(team), true).catch(() => null)) ?? fileCache;
  if (format === 'local') {
    if (!local) return null;
    return {
      fileName: `sync-local-${stamp}.esbak`,
      content: await createSignedBackup(local),
    };
  }

  const remote = await remoteCopy(team).catch(() => null);
  if (format === 'cloud') {
    if (!remote?.state) return null;
    return {
      fileName: `sync-cloud-v${remote.version}-${stamp}.esbak`,
      content: await createSignedBackup(remote.state),
    };
  }

  // format === 'record'
  const outbox = await readBox(team).catch(() => null);
  const decisions = await history(team).catch(() => []);
  if (!local && !remote?.state) return null;
  return {
    fileName: `sync-recovery-${stamp}.json`,
    content: JSON.stringify({
      exportedAt: new Date().toISOString(),
      teamId: team,
      localVersion: knownRemoteVersion,
      remoteVersion: remote?.version ?? (observedVersion > 0 ? observedVersion : null),
      hasConflict: hasUnsyncedConflict,
      decisions,
      outbox: outbox ? {
        deviceId: outbox.deviceId,
        userId: outbox.userId,
        role: outbox.role,
        conflict: outbox.conflict ?? false,
        operations: outbox.operations,
      } : null,
      local: local ?? null,
      cloud: remote?.state ?? null,
    }, null, 2),
  };
}

export function resolveTenantSyncConflict(
  strategy: Strategy, preview?: SyncConflictSummary, note = '',
): Promise<{ ok: boolean; state?: AppState; mergedCount?: number; renamedNumbers?: Array<{ from: string; to: string }>; error?: string }> {
  const epoch = sessionEpoch;
  return enqueueSyncOp(async () => {
    try {
      if (epoch !== sessionEpoch) throw Error('Session changed');
      const input = await readConflict();
      const { generation, current, ...copies } = input;
      const { team, version, cloud, local, actor, outbox } = copies;
      if (preview && !note.trim()) throw Error('Decision reason required');
      if (preview && (preview.version !== version || preview.generation !== generation)) throw Error('Review expired');
      const archive = await archiveCopies({ ...copies, strategy, note: note.trim().slice(0, 500) });
      if (!current()) throw Error('Local changes during backup');
      const { merged, summary } = await review(input);
      if (preview && !sameContent(preview, summary)) throw Error('Review changed');
      const chosen = strategy === 'merge_local_sales' ? merged :
        strategy === 'accept_cloud' && summary.canAccept ? cloud :
        strategy === 'keep_local' && summary.canReplace ? local : null;
      if (!chosen) throw Error('Incomplete or unsafe resolution');
      const candidate = structuredClone(chosen);
      if ((await supervisor()).actor !== actor || !current()) throw Error('Session changed');
      let applied = version;
      const corrections = strategy === 'merge_local_sales' ? summary.corrections : [];
      if (strategy !== 'accept_cloud') {
        candidate.auditLogs = [{
          id: archive.id, entityType: 'sync', entityId: archive.id, action: strategy,
          createdBy: actor, createdAt: archive.createdAt, description: archive.note,
          after: JSON.stringify({ corrections, version, documents: summary.documents }),
        }, ...candidate.auditLogs ?? []];
        if (!current()) throw Error('Session changed');
        await idbSetMany([[outboxKey(team), { ...outbox, conflict: true,
          sending: { id: archive.id, version, state: candidate, corrections } }]], true);
        if (!current()) throw Error('Local data changed');
        const outcome = await pushTenantStateToSupabase(team, candidate, version);
        if (!current() || typeof outcome !== 'number') throw Error('Cloud changed or acknowledgement unavailable');
        const verified = await remoteCopy(team);
        if (verified.version !== outcome || !sameContent(verified.state, candidate)) throw Error('Cloud result differs');
        applied = outcome;
      } else if ((await remoteCopy(team)).version !== version) {
        throw Error('Cloud changed');
      }
      if (!current()) throw Error('Local data changed');
      await applyRemoteStateToCache(team, candidate, applied, { id: archive.id, corrections });
      if (generation !== pendingGeneration) throw Error('Session or local data changed');
      emitRemoteStateUpdated(team, candidate, applied);
      if (strategy !== 'accept_cloud') broadcastTeamSyncSignal(team, applied);
      return { ok: true, state: candidate, mergedCount: summary.documents.filter(d => d.side === 'local').length,
        renamedNumbers: corrections };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Review failed' };
    }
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
