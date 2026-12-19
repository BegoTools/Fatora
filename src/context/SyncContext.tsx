import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { useApp } from './AppContext';
import { useAuth } from './AuthContext';
import { migrate, saveState } from '@/db';
import { idbGet, idbSet } from '@/db/idb';
import type { AppState } from '@/types';
import { toast } from 'sonner';
import {
  SYNC_ENVELOPE_FILE,
  createSyncEngine,
  type SyncConflict,
  type SyncEnvelope,
  type SyncRuntimeState,
  type SyncTransport,
} from '@/services/syncOperations';

interface SyncConfig {
  provider: 'github_gist' | 'none';
  githubToken?: string;
  gistId?: string;
  autoSync: boolean;
}

interface SyncContextType {
  config: SyncConfig;
  updateConfig: (config: Partial<SyncConfig>) => void;
  syncNow: () => Promise<void>;
  isSyncing: boolean;
  lastSyncTime: string | null;
  pendingOperationCount: number;
  lastSyncError: string | null;
  conflict: SyncConflict | null;
  resolveConflict: (strategy: 'keep_local' | 'accept_remote') => Promise<void>;
}

const SyncContext = createContext<SyncContextType | undefined>(undefined);

const SYNC_CONFIG_KEY = 'fatora_sync_config';
const LEGACY_SYNC_CONFIG_KEY = 'easystore_sync_config';
const DEFAULT_SYNC_CONFIG: SyncConfig = { provider: 'none', autoSync: false };
const gistTokenIdbKey = (teamId: string) => `gist_token_${teamId || 'local'}`;

function hasValidEnvelope(value: unknown): value is SyncEnvelope {
  if (!value || typeof value !== 'object') return false;
  const envelope = value as Partial<SyncEnvelope>;
  return envelope.schemaVersion === 1
    && Number.isSafeInteger(envelope.version) && envelope.version! >= 0
    && Array.isArray(envelope.operations)
    && Array.isArray(envelope.appliedIdempotencyKeys);
}

/** GitHub Gists are used only as a transport.  We never replace a legacy backup. */
function createGistTransport(config: Required<Pick<SyncConfig, 'githubToken' | 'gistId'>>): SyncTransport {
  const url = `https://api.github.com/gists/${encodeURIComponent(config.gistId)}`;
  const headers = {
    Authorization: `Bearer ${config.githubToken}`,
    Accept: 'application/vnd.github+json',
  };
  return {
    async read() {
      const response = await fetch(url, { headers });
      if (!response.ok) throw new Error(`Cloud read failed (${response.status})`);
      const gist = await response.json() as { files?: Record<string, { content?: string; truncated?: boolean }> };
      const file = gist.files?.[SYNC_ENVELOPE_FILE] || gist.files?.['easystore_sync_operations.json'];
      if (!file) return { envelope: null, etag: response.headers.get('etag'), isLegacy: Boolean(gist.files?.['fatora_data.json'] || gist.files?.['easystore_data.json']) };
      // A truncated manifest must never be treated as an empty or valid log.
      if (file.truncated || typeof file.content !== 'string') throw new Error('Cloud operation log is truncated or unreadable');
      try {
        const parsed: unknown = JSON.parse(file.content);
        if (!hasValidEnvelope(parsed)) return { envelope: null, etag: response.headers.get('etag'), isLegacy: true };
        return { envelope: parsed, etag: response.headers.get('etag'), isLegacy: false };
      } catch {
        return { envelope: null, etag: response.headers.get('etag'), isLegacy: true };
      }
    },
    async write(envelope, etag) {
      const response = await fetch(url, {
        method: 'PATCH',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          ...(etag ? { 'If-Match': etag } : {}),
        },
        body: JSON.stringify({
          description: 'Fatora ERP operation log',
          files: { [SYNC_ENVELOPE_FILE]: { content: JSON.stringify(envelope) } },
        }),
      });
      if (!response.ok) throw new Error(response.status === 412 ? 'Cloud version changed while syncing' : `Cloud write failed (${response.status})`);
    },
  };
}

/** A damaged browser value must not prevent the whole ERP from booting. */
function loadSyncConfig(): SyncConfig {
  try {
    const raw = localStorage.getItem(SYNC_CONFIG_KEY) || localStorage.getItem(LEGACY_SYNC_CONFIG_KEY);
    if (!raw) return DEFAULT_SYNC_CONFIG;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return DEFAULT_SYNC_CONFIG;
    const value = parsed as Partial<SyncConfig>;
    if (value.provider !== 'github_gist' && value.provider !== 'none') return DEFAULT_SYNC_CONFIG;
    const safeConfig = {
      provider: value.provider,
      autoSync: value.autoSync === true,
      ...(typeof value.gistId === 'string' ? { gistId: value.gistId } : {}),
    };
    // Remove credentials written by earlier versions as soon as they are read.
    if (typeof value.githubToken === 'string') localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(safeConfig));
    return safeConfig;
  } catch {
    return DEFAULT_SYNC_CONFIG;
  }
}

export function SyncProvider({ children }: { children: React.ReactNode }) {
  const { state, replaceState } = useApp();
  const { user } = useAuth();
  const teamId = user?.teamId || 'local';
  const [config, setConfig] = useState<SyncConfig>(loadSyncConfig);
  const [isSyncing, setIsSyncing] = useState(false);

  // L8: Hydrate GitHub Gist PAT from tenant-scoped IndexedDB across reloads
  useEffect(() => {
    let active = true;
    void idbGet<string>(gistTokenIdbKey(teamId)).then((token) => {
      if (!active) return;
      if (token) {
        setConfig(prev => (prev.githubToken === token ? prev : { ...prev, githubToken: token }));
      }
    }).catch(() => { /* ignore idb read failure */ });
    return () => { active = false; };
  }, [teamId]);
  const [lastSyncTime, setLastSyncTime] = useState<string | null>(localStorage.getItem('fatora_last_sync') || localStorage.getItem('easystore_last_sync'));
  const [diagnostics, setDiagnostics] = useState<SyncRuntimeState>(() => ({ queue: [], knownVersion: 0, lastPayloadHash: null, lastError: null, conflict: null, legacyMigrationApproved: false }));

  const engineRef = useRef<{ token: string; gistId: string; scopeKey: string; transport: SyncTransport; engine: ReturnType<typeof createSyncEngine> } | null>(null);
  const getEngineEntry = useCallback(() => {
    if (!config.githubToken || !config.gistId) return null;
    const scopeKey = `${teamId}:${config.gistId}`;
    const cached = engineRef.current;
    if (cached?.token === config.githubToken && cached.gistId === config.gistId && cached.scopeKey === scopeKey) return cached;
    const transport = createGistTransport({ githubToken: config.githubToken, gistId: config.gistId });
    const engine = createSyncEngine(localStorage, transport, { scopeKey });
    const entry = { token: config.githubToken, gistId: config.gistId, scopeKey, transport, engine };
    engineRef.current = entry;
    return entry;
  }, [config.githubToken, config.gistId, teamId]);
  const getEngine = useCallback(() => getEngineEntry()?.engine ?? null, [getEngineEntry]);

  const refreshDiagnostics = useCallback(() => {
    const engine = getEngine();
    if (engine) {
      setDiagnostics(engine.getState());
      void engine.ready().then(() => setDiagnostics(engine.getState())).catch(() => {
        setDiagnostics({ ...engine.getState(), lastError: 'Durable synchronization storage failed.' });
      });
    }
  }, [getEngine]);

  const updateConfig = (newConfig: Partial<SyncConfig>) => {
    const updated = { ...config, ...newConfig };
    setConfig(updated);
    if (Object.prototype.hasOwnProperty.call(newConfig, 'githubToken')) {
      void idbSet(gistTokenIdbKey(teamId), newConfig.githubToken || '').catch(() => { /* ignore */ });
    }
    try {
      const { githubToken: _githubToken, ...persistedConfig } = updated;
      localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(persistedConfig));
    } catch (error) {
      console.warn('Could not persist sync configuration:', error);
      toast.error('تعذر حفظ إعدادات المزامنة على هذا الجهاز.');
    }
  };

  const syncNow = useCallback(async () => {
    if (config.provider !== 'github_gist' || !config.githubToken || !config.gistId) {
      toast.error('لم يتم إعداد المزامنة السحابية بشكل صحيح.');
      return;
    }

    setIsSyncing(true);
    try {
      const engine = getEngine();
      if (!engine) return;
      engine.enqueueSnapshot(state.data);
      const result = await engine.flush();
      setDiagnostics(engine.getState());
      if (result.kind === 'synced' || result.kind === 'idle') {
        const now = new Date().toISOString();
        setLastSyncTime(now);
        localStorage.setItem('fatora_last_sync', now);
        if (result.kind === 'synced') toast.success('تمت المزامنة السحابية بنجاح! ☁️');
      } else if (result.kind === 'conflict') {
        toast.error('تم اكتشاف تعارض في المزامنة. لم تُستبدل البيانات السحابية.');
      } else {
        toast.error(result.error || 'حدث خطأ أثناء المزامنة');
      }
    } catch (error: unknown) {
      console.error(error);
      toast.error((error as Error).message || 'حدث خطأ أثناء المزامنة');
    } finally {
      setIsSyncing(false);
    }
  }, [config, getEngine, state.data]);

  const resolveConflict = useCallback(async (strategy: 'keep_local' | 'accept_remote') => {
    const entry = getEngineEntry();
    if (!entry) return;
    if (strategy === 'accept_remote') {
      setIsSyncing(true);
      try {
        const remote = await entry.transport.read();
        if (!remote.envelope?.state || typeof remote.envelope.state !== 'object') {
          toast.error('النسخة السحابية غير صالحة أو فارغة.');
          return;
        }
        const migrated = migrate(remote.envelope.state as Partial<AppState>);
        if (!replaceState(migrated, 'sync_hydrate')) {
          toast.error('ليست لديك صلاحية اعتماد النسخة السحابية.');
          return;
        }
        saveState(migrated);
        entry.engine.resolveConflict('accept_remote', migrated);
        setDiagnostics(entry.engine.getState());
        toast.success('تم اعتماد النسخة السحابية وتحديث البيانات المحلية بنجاح.');
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'تعذر تنزيل النسخة السحابية.');
      } finally {
        setIsSyncing(false);
      }
      return;
    }

    entry.engine.resolveConflict('keep_local');
    setDiagnostics(entry.engine.getState());
    await syncNow();
  }, [replaceState, getEngineEntry, syncNow]);

  useEffect(() => {
    const handleExternalReplace = (event: Event) => {
      const detail = (event as CustomEvent<{ state?: AppState }>).detail;
      const engine = getEngine();
      if (engine) {
        engine.clearConflict(detail?.state);
        setDiagnostics(engine.getState());
      } else {
        setDiagnostics(prev => (prev.conflict || prev.lastError ? { ...prev, conflict: null, lastError: null } : prev));
      }
    };
    window.addEventListener('backup-restored', handleExternalReplace);
    window.addEventListener('remote-state-updated', handleExternalReplace);
    return () => {
      window.removeEventListener('backup-restored', handleExternalReplace);
      window.removeEventListener('remote-state-updated', handleExternalReplace);
    };
  }, [getEngine]);

  useEffect(() => {
    if (config.provider !== 'github_gist' || !config.githubToken || !config.gistId) return;
    const engine = getEngine();
    engine?.enqueueSnapshot(state.data);
    refreshDiagnostics();
  }, [config.provider, config.githubToken, config.gistId, getEngine, refreshDiagnostics, state.data]);

  useEffect(() => {
    if (!config.autoSync || config.provider !== 'github_gist') return;
    const interval = setInterval(() => { void syncNow(); }, 5 * 60 * 1000);
    return () => clearInterval(interval);
  }, [config.autoSync, config.provider, syncNow]);

  return (
    <SyncContext.Provider value={{
      config, updateConfig, syncNow, isSyncing, lastSyncTime,
      pendingOperationCount: diagnostics.queue.length,
      lastSyncError: diagnostics.lastError,
      conflict: diagnostics.conflict,
      resolveConflict,
    }}>
      {children}
    </SyncContext.Provider>
  );
}

export const useSync = () => {
  const context = useContext(SyncContext);
  if (!context) throw new Error('useSync must be used within SyncProvider');
  return context;
};
