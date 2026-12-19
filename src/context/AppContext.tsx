import React, { createContext, useContext, useLayoutEffect, useCallback, useEffect, useState, useRef } from 'react';
import { toast } from 'sonner';
import type { RealtimeChannel } from '@supabase/supabase-js';
import type { AppState, InvoiceDesign, ModuleId, SaleInvoice } from '@/types';
import { getDefaultState, loadStateAsync, migrate } from '@/db';
import {
  broadcastRemoteRecheckRequest,
  broadcastStatusRequest,
  getSyncStatus,
  getActiveTeamId,
  getKnownRemoteVersion,
  getStoreSession,
  hasSyncConflict,
  noteRemoteVersion,
  notifyOwnerOfSyncConflict,
  pullLatestFromCloud,
  refreshCleanConflictFromCloud,
  saveCheckout,
  saveInvoiceDesignWrite,
  type CheckoutWrite,
  type PeerSyncConflictAlert,
} from '@/db/fileStore';
import { validateAndSanitizeInvoiceDesign } from '@/components/invoice/invoiceDesignSchema';
import { registerConflictReplayHandler, registerExpenseReplayHandler } from '@/services/saleReplay';
import { runDailyBackupIfNeeded } from '@/db/backup';
import { useAuth } from '@/context/AuthContext';
import { appReducer, type Action, type AppContextState } from './appReducer';
import { commitAction, mayDispatchDocument, stageCheckout } from './appCommands';
import i18n from '@/i18n';

export * from './appReducer';

// ─── Context ───────────────────────────────────────────────────

export type ReplaceStateReason = 'maintenance' | 'backup_restore' | 'sync_hydrate';

export interface SaveInvoiceDesignResult {
  ok: boolean;
  design?: InvoiceDesign;
  pendingCloudSync?: boolean;
  cloud?: Promise<'synced' | 'conflict' | 'pending'>;
  errorCode?: 'forbidden' | 'validation_failed' | 'session_changed' | 'durable_save_failed';
  errors?: string[];
  warnings?: string[];
}

interface AppContextValue {
  state: AppContextState;
  dispatch: (action: Action) => boolean;
  getLatestData: () => AppState;
  checkout: (invoice: SaleInvoice, postApproved?: boolean) => Promise<CheckoutWrite | null>;
  saveInvoiceDesign: (design: InvoiceDesign) => Promise<SaveInvoiceDesignResult>;
  tryCommit: (action: Action) => AppState | null;
  replaceState: (nextData: AppState, reason: ReplaceStateReason) => boolean;
  setModule: (module: ModuleId, salesView?: 'invoices') => void;
  showToast: (message: string, type: 'success' | 'error' | 'warning' | 'info') => void;
  clearToast: () => void;
  readOnly: boolean;
  setReadOnly: (v: boolean) => void;
  mandatoryUpdateLock: boolean;
  setMandatoryUpdateLock: (v: boolean) => void;
  peerSyncAlerts: PeerSyncConflictAlert[];
  requestPeerRecheck: (deviceId?: string) => void;
  dismissPeerSyncAlert: (deviceId: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

// الإجراءات المسموح بها في وضع القراءة فقط (تنقل/قراءة) — لا تعديل للبيانات
const READ_ONLY_ALLOWED_ACTIONS = new Set<Action['type']>(['SET_MODULE', 'MARK_NOTIFICATION_READ', 'SET_TEAM_LICENSE_KEY']);

// ─── Provider ──────────────────────────────────────────────────

export function AppProvider({ children }: { children: React.ReactNode }) {
  const { user: authenticatedUser, can } = useAuth();
  const [state, setState] = useState<AppContextState>(() => ({
    data: getDefaultState(),
    ui: {
      currentModule: 'dashboard',
      sidebarOpen: true,
      isLoading: true,
      toast: null,
    },
  }));
  const latest = useRef(state);
  const [bootStatus, setBootStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootAttempt, setBootAttempt] = useState(0);
  const [readOnly, setReadOnly] = useState(false);
  const [mandatoryUpdateLock, setMandatoryUpdateLock] = useState(false);
  const [peerSyncAlerts, setPeerSyncAlerts] = useState<PeerSyncConflictAlert[]>([]);
  const loadGenerationRef = useRef(0);

  // Evaluate each command once against the latest accepted state, including
  // multiple commands issued before React renders the next frame.
  const policy = useRef({ authenticatedUser, can, mandatoryUpdateLock, readOnly, active: true });
  useLayoutEffect(() => {
    policy.current = { authenticatedUser, can, mandatoryUpdateLock, readOnly, active: true };
    return () => { policy.current.active = false; };
  }, [authenticatedUser, can, mandatoryUpdateLock, readOnly]);

  const getLatestData = useCallback(() => latest.current.data, []);
  const checkoutLock = useRef<symbol | null>(null);
  const [retry, setRetry] = useState<{ number: string; run: () => void } | null>(null);
  useLayoutEffect(() => {
    setRetry(null);
    checkoutLock.current = null;
    const preventLoss = (event: BeforeUnloadEvent) => {
      if (!checkoutLock.current) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', preventLoss);
    return () => {
      checkoutLock.current = null;
      window.removeEventListener('beforeunload', preventLoss);
    };
  }, [authenticatedUser?.id, authenticatedUser?.teamId]);

  const emitReadOnlyBlockedToast = useCallback((isMandatoryUpdate: boolean) => {
    const ar = i18n.language === 'ar';
    if (isMandatoryUpdate) {
      toast.error(
        ar
          ? 'لم يتم حفظ التغييرات: يلزم تثبيت التحديث الإجباري أولاً (وضع القراءة فقط).'
          : 'Changes were not saved: a mandatory update is required (read-only mode).',
        { id: 'read-only-write-blocked', duration: 6500 },
      );
      return;
    }
    toast.error(
      ar
        ? 'لم يتم حفظ التغييرات: يلزم التحقق من الترخيص (وضع القراءة فقط).'
        : 'Changes were not saved: license verification is required (read-only mode).',
      {
        id: 'read-only-write-blocked',
        duration: 6500,
        action: {
          label: ar ? 'إعادة التحقق' : 'Retry Verification',
          onClick: () => {
            window.dispatchEvent(new CustomEvent('license-retry-verification'));
          },
        },
      },
    );
  }, []);

  const checkAllowed = useCallback((action: Action):
    | { ok: true; actor: NonNullable<typeof authenticatedUser> }
    | { ok: false; reason: 'inactive' | 'permission_denied' | 'read_only' | 'mandatory_update' } => {
    const access = policy.current;
    if (checkoutLock.current || !access.active || !access.authenticatedUser) {
      return { ok: false, reason: 'inactive' };
    }
    if (!mayDispatchDocument(action, access.can, access.authenticatedUser, latest.current.data)) {
      return { ok: false, reason: 'permission_denied' };
    }
    if ((access.mandatoryUpdateLock || access.readOnly) && !READ_ONLY_ALLOWED_ACTIONS.has(action.type)) {
      emitReadOnlyBlockedToast(access.mandatoryUpdateLock);
      return { ok: false, reason: access.mandatoryUpdateLock ? 'mandatory_update' : 'read_only' };
    }
    return { ok: true, actor: access.authenticatedUser };
  }, [emitReadOnlyBlockedToast]);

  const allowed = useCallback((action: Action) => {
    const res = checkAllowed(action);
    return res.ok ? res.actor : null;
  }, [checkAllowed]);

  const hydrateState = useCallback((nextData: AppState) => {
    const current = latest.current;
    const next = appReducer(current, { type: 'SET_STATE', payload: nextData });
    latest.current = next;
    setState(next);
  }, []);

  const replaceState = useCallback((nextData: AppState, reason: ReplaceStateReason): boolean => {
    const access = policy.current;
    if (checkoutLock.current || !access.active || !access.authenticatedUser || !access.authenticatedUser.isActive) return false;
    if (reason === 'maintenance' || reason === 'backup_restore') {
      if (access.authenticatedUser.role !== 'owner') return false;
      if (access.mandatoryUpdateLock || access.readOnly) {
        emitReadOnlyBlockedToast(access.mandatoryUpdateLock);
        return false;
      }
    } else if (reason === 'sync_hydrate') {
      if (access.authenticatedUser.role !== 'owner' && !(access.can('settings', 'view') && access.can('settings', 'edit'))) {
        return false;
      }
    }
    const migrated = migrate(nextData);
    hydrateState(migrated);
    if (reason === 'backup_restore' || reason === 'maintenance') {
      window.dispatchEvent(new CustomEvent('backup-restored', { detail: { state: migrated, reason } }));
    }
    return true;
  }, [emitReadOnlyBlockedToast, hydrateState]);

  const journalFailure = () => toast.error(i18n.language === 'ar'
    ? 'تعذّر إنشاء القيد المحاسبي. أُلغيت العملية بالكامل. راجع الحسابات والمبالغ والتكرار.'
    : 'Journal posting failed. Operation cancelled. Check accounts, amounts and duplicate postings.');

  // Stage the accepted snapshot in memory. Until IDB commits it, do not expose
  // an invoice to history, printing or another command. Retry only the write.
  useEffect(() => {
    const team = authenticatedUser?.teamId;
    if (!team || bootStatus !== 'ready' || readOnly || mandatoryUpdateLock) return;
    const session = getStoreSession();
    let stopped = false;
    let running = false;
    const valid = () => !stopped && session === getStoreSession() && team === getActiveTeamId()
      && navigator.onLine && getSyncStatus() === 'success' && !hasSyncConflict();
    const run = async () => {
      if (running || !valid() || !latest.current.data.salesInvoices.some(s => s.pdfShare)) return;
      running = true;
      try {
        const { publishPending } = await import('@/components/invoice/invoiceShare');
        await publishPending(latest.current.data.salesInvoices, team, valid);
      } finally { running = false; }
    };
    const tick = () => { void run().catch(() => undefined); };
    tick();
    const timer = window.setInterval(tick, 60000);
    window.addEventListener('sync-status', tick);
    window.addEventListener('online', tick);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('sync-status', tick);
      window.removeEventListener('online', tick);
    };
  }, [bootStatus, authenticatedUser?.teamId, authenticatedUser?.id, readOnly, mandatoryUpdateLock]);

  const checkout = useCallback(async (invoice: SaleInvoice, postApproved = false): Promise<CheckoutWrite | null> => {
    const action = postApproved
      ? { type: 'UPDATE_SALE', payload: invoice } as const
      : { type: 'ADD_SALE', payload: invoice } as const;
    const actor = allowed(action);
    const teamId = actor?.teamId ?? null;
    if (!actor || teamId !== getActiveTeamId()) return null;
    const previous = postApproved && latest.current.data.salesInvoices.find(s => s.id === invoice.id);
    if (postApproved && (!previous || previous.lifecycleStatus !== 'approved' || invoice.lifecycleStatus !== 'posted')) return null;
    const staged = stageCheckout(latest.current, invoice, actor, journalFailure, postApproved);
    if (!staged) return null;
    const { next, accepted } = staged;
    const lock = Symbol(invoice.id);
    checkoutLock.current = lock;
    const session = getStoreSession();
    const valid = () => checkoutLock.current === lock && getStoreSession() === session && teamId === getActiveTeamId();
    try {
      delete accepted.pdfShare;
      if (teamId && next.data.invoiceDesign.sharePostedSales && accepted.lifecycleStatus === 'posted') {
        try {
          const { prepareShare } = await import('@/components/invoice/invoiceShare');
          const share = await prepareShare(next.data, accepted, teamId, i18n.language === 'ar');
          if (share) accepted.pdfShare = share;
        } catch {
          if (valid()) toast.warning(i18n.language === 'ar' ? 'تعذّر تجهيز QR. سيستمر الحفظ دون مشاركة.' : 'QR unavailable. Saving without sharing.');
        }
      }
      while (valid()) {
        const write = saveCheckout(next.data, accepted, teamId, action.type);
        const result = await write.local;
        if (!valid()) return null;
        if (result.ok) {
          latest.current = next;
          setState(next);
          return write;
        }
        await new Promise<void>(resume => {
          setRetry({ number: accepted.invoiceNumber, run: () => { setRetry(null); resume(); } });
        });
      }
      return null;
    } finally {
      if (checkoutLock.current === lock) checkoutLock.current = null;
    }
  }, [allowed]);

  const applyWithOutcome = useCallback((action: Action): { data: AppState | null; reason?: 'inactive' | 'permission_denied' | 'read_only' | 'mandatory_update' | 'rejected' } => {
    const gate = checkAllowed(action);
    if (!gate.ok) return { data: null, reason: gate.reason };
    const current = latest.current;
    const next = commitAction(current, action, gate.actor, journalFailure);
    if (next === current) return { data: null, reason: 'rejected' };
    latest.current = next;
    setState(next);
    return { data: next.data };
  }, [checkAllowed]);

  const apply = useCallback((action: Action): AppState | null => applyWithOutcome(action).data, [applyWithOutcome]);

  const saveInvoiceDesign = useCallback(async (rawDesign: InvoiceDesign): Promise<SaveInvoiceDesignResult> => {
    const validation = validateAndSanitizeInvoiceDesign(rawDesign);
    if (!validation.valid) {
      return { ok: false, errorCode: 'validation_failed', errors: validation.errors, warnings: validation.warnings };
    }
    const action = { type: 'UPDATE_INVOICE_DESIGN', payload: validation.design } as const;
    const actor = allowed(action);
    const teamId = actor?.teamId ?? null;
    if (!actor || teamId !== getActiveTeamId()) {
      return { ok: false, errorCode: 'forbidden' };
    }
    const current = latest.current;
    const next = appReducer(current, action, actor);
    if (next === current) {
      return { ok: false, errorCode: 'validation_failed', errors: validation.errors };
    }
    const nextVersion = next.data.invoiceDesign.version || 1;
    const session = getStoreSession();
    try {
      const write = saveInvoiceDesignWrite(next.data, nextVersion, teamId);
      const localResult = await write.local;
      if (getStoreSession() !== session || teamId !== getActiveTeamId()) {
        return { ok: false, errorCode: 'session_changed' };
      }
      if (!localResult.ok) {
        return { ok: false, errorCode: 'durable_save_failed' };
      }
      latest.current = next;
      setState(next);
      return {
        ok: true,
        design: next.data.invoiceDesign,
        pendingCloudSync: Boolean(teamId),
        cloud: write.cloud,
        warnings: validation.warnings,
      };
    } catch {
      return { ok: false, errorCode: 'durable_save_failed' };
    }
  }, [allowed]);

  const dispatch = useCallback((action: Action): boolean => Boolean(apply(action)), [apply]);
  const tryCommit = useCallback((action: Action) => {
    const res = applyWithOutcome(action);
    if (!res.data && res.reason !== 'read_only' && res.reason !== 'mandatory_update') {
      toast.error(i18n.language === 'ar'
        ? 'لم تُسجّل العملية. راجع الصلاحيات والمخزون والأرصدة ثم أعد المحاولة.'
        : 'Operation declined. Check permissions, stock and balances before retrying.');
    }
    return res.data;
  }, [applyWithOutcome]);

  // تحميل الحالة من قاعدة البيانات المحلية/السحابية مع حراسة الهوية والمهلة
  useEffect(() => {
    let mounted = true;
    const generation = ++loadGenerationRef.current;
    const targetTeamId = authenticatedUser?.teamId ?? null;
    setBootStatus('loading');
    setBootError(null);

    (async () => {
      try {
        const stored = await Promise.race([
          loadStateAsync(targetTeamId, policy.current.authenticatedUser ?? undefined),
          new Promise<never>((_, reject) =>
            window.setTimeout(() => reject(new Error('انتهت مهلة تحميل بيانات المتجر. تحقق من الاتصال وأعد المحاولة.')), 22000),
          ),
        ]);
        if (!mounted || generation !== loadGenerationRef.current) return;
        hydrateState(stored);
        setBootStatus('ready');
        void runDailyBackupIfNeeded(stored);
      } catch (error) {
        console.error('App data bootstrap error:', error);
        if (!mounted || generation !== loadGenerationRef.current) return;
        setBootError(error instanceof Error ? error.message : 'تعذر تحميل بيانات الشركة.');
        setBootStatus('error');
      }
    })();
    return () => { mounted = false; };
  }, [authenticatedUser?.id, authenticatedUser?.teamId, authenticatedUser?.role, bootAttempt, hydrateState]);

  // المزامنة اللحظية للبيانات بين أعضاء الفريق (Real-time synchronization for team_data)
  useEffect(() => {
    registerConflictReplayHandler((cloudState, unsyncedSales, unsyncedReturns, unsyncedExchanges) => {
      let current: AppContextState = {
        data: migrate(cloudState),
        ui: { currentModule: 'sales', sidebarOpen: true, isLoading: false, toast: null },
      };
      const actions = [
        ...unsyncedSales.map(payload => ({ type: 'ADD_SALE', payload } as const)),
        ...unsyncedReturns.map(payload => ({ type: 'ADD_RETURN', payload } as const)),
        ...unsyncedExchanges.map(payload => ({ type: 'ADD_EXCHANGE', payload } as const)),
      ].sort((a, b) => a.payload.createdAt.localeCompare(b.payload.createdAt));
      for (const action of actions) {
        const actorId = 'createdById' in action.payload ? action.payload.createdById : undefined;
        const actor = actorId ? current.data.users?.find(u => u.id === actorId) : undefined;
        const next = appReducer(current, action, actor);
        if (next === current) throw new Error('A local document could not be replayed. No changes were merged.');
        current = next;
      }
      return current.data;
    });
    registerExpenseReplayHandler((cloudState, unsyncedExpenses) => {
      let current: AppContextState = {
        data: migrate(cloudState),
        ui: { currentModule: 'expenses', sidebarOpen: true, isLoading: false, toast: null },
      };
      const sorted = [...unsyncedExpenses].sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
      for (const expense of sorted) {
        const next = appReducer(current, { type: 'ADD_TRANSACTION', payload: expense });
        if (next === current) throw new Error('A local expense could not be replayed. No changes were merged.');
        current = next;
      }
      return current.data;
    });
  }, []);

  useEffect(() => {
    if (bootStatus !== 'ready' || !authenticatedUser?.teamId) return;

    let channel: RealtimeChannel | null = null;
    let syncBroadcastChannel: RealtimeChannel | null = null;
    let cleanup = false;
    const teamId = authenticatedUser.teamId;

    import('@/services/supabase').then(({ supabase }) => {
      if (cleanup) return;
      channel = supabase
        .channel(`team_data_changes:${teamId}`)
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'team_data', filter: `team_id=eq.${teamId}` },
          (payload) => {
            const nextRow = payload.new as { state_json?: AppState; version?: number };
            if (cleanup) return;
            noteRemoteVersion(teamId, nextRow.version ?? null);
            const knownVersion = getKnownRemoteVersion();
            if (typeof nextRow.version === 'number' && knownVersion !== null && nextRow.version <= knownVersion) {
              return;
            }
            // Treat realtime as an invalidation. The queued scoped pull checks
            // pending writes and auto-heals stale conflicts with zero local edits.
            if (!cleanup) void pullLatestFromCloud(teamId);
          },
        ).subscribe();

      // Also listen on lightweight broadcast channel so non-admin roles (restricted from raw postgres_changes)
      // immediately pull scoped updates via get_scoped_team_data(), and so owners see peer device conflict alerts.
      const isTeamAdmin = authenticatedUser.role === 'owner' || authenticatedUser.role === 'admin';
      syncBroadcastChannel = supabase
        .channel(`team_sync_${teamId}`)
        .on('broadcast', { event: 'state_updated' }, (payload) => {
          const remoteVer = typeof payload.payload?.version === 'number' ? payload.payload.version : null;
          if (cleanup) return;
          noteRemoteVersion(teamId, remoteVer);
          const knownVer = getKnownRemoteVersion();
          if (remoteVer !== null && knownVer !== null && remoteVer <= knownVer) return;
          // Even if locally flagged conflicted, pullLatestFromCloud will auto-heal if zero unsynced local work exists.
          void pullLatestFromCloud(teamId);
        })
        .on('broadcast', { event: 'device_conflict_reported' }, (payload) => {
          if (cleanup || !isTeamAdmin) return;
          const p = (payload.payload || {}) as Record<string, unknown>;
          if (p.team_id && p.team_id !== teamId) return;
          const deviceId = typeof p.device_id === 'string' && p.device_id ? p.device_id : 'unknown-device';
          const alert: PeerSyncConflictAlert = {
            teamId,
            deviceId,
            userId: typeof p.user_id === 'string' ? p.user_id : undefined,
            userName: typeof p.user_name === 'string' ? p.user_name : undefined,
            role: typeof p.role === 'string' ? p.role : undefined,
            localVersion: typeof p.local_version === 'number' ? p.local_version : null,
            remoteVersion: typeof p.remote_version === 'number' ? p.remote_version : null,
            pendingOps: typeof p.pending_ops === 'number' ? p.pending_ops : 0,
            hasUnsyncedWork: typeof p.has_unsynced_work === 'boolean' ? p.has_unsynced_work : undefined,
            reportedAt: typeof p.reported_at === 'string' ? p.reported_at : new Date().toISOString(),
          };
          setPeerSyncAlerts(prev => {
            const others = prev.filter(item => item.deviceId !== deviceId);
            return [alert, ...others];
          });
        })
        .on('broadcast', { event: 'device_conflict_cleared' }, (payload) => {
          if (cleanup || !isTeamAdmin) return;
          const p = (payload.payload || {}) as Record<string, unknown>;
          const deviceId = typeof p.device_id === 'string' ? p.device_id : null;
          if (!deviceId) return;
          setPeerSyncAlerts(prev => prev.filter(item => item.deviceId !== deviceId));
        })
        .on('broadcast', { event: 'device_status_request' }, () => {
          if (cleanup) return;
          if (hasSyncConflict()) {
            void notifyOwnerOfSyncConflict();
          }
        })
        .on('broadcast', { event: 'device_recheck_request' }, (payload) => {
          if (cleanup) return;
          const p = (payload.payload || {}) as Record<string, unknown>;
          if (p.team_id && p.team_id !== teamId) return;
          if (hasSyncConflict()) {
            void refreshCleanConflictFromCloud();
          } else {
            void pullLatestFromCloud(teamId);
          }
        })
        .subscribe();

      if (isTeamAdmin) {
        window.setTimeout(() => {
          if (!cleanup) broadcastStatusRequest(teamId);
        }, 1200);
      }
    });

    return () => {
      cleanup = true;
      setPeerSyncAlerts([]);
      if (channel || syncBroadcastChannel) {
        import('@/services/supabase').then(({ supabase }) => {
          if (channel) supabase.removeChannel(channel);
          if (syncBroadcastChannel) supabase.removeChannel(syncBroadcastChannel);
        });
      }
    };
  }, [bootStatus, authenticatedUser?.teamId, authenticatedUser?.role]);

  // استقبال تحديثات السحابة الفورية (بعد السحب اليدوي أو عند العودة للنافذة أو حل التعارض)
  useEffect(() => {
    if (bootStatus !== 'ready' || !authenticatedUser?.teamId) return;
    const teamId = authenticatedUser.teamId;

    const handleRemoteStateUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ teamId?: string; state?: AppState }>).detail;
      if (!detail || detail.teamId !== teamId || !detail.state) return;
      hydrateState(migrate(detail.state));
    };

    let stopped = false;
    let running = false;
    let delay = 2000;
    let retryTimer: number | undefined;
    const retryLater = () => {
      if (stopped || retryTimer || !navigator.onLine || hasSyncConflict()) return;
      retryTimer = window.setTimeout(triggerCloudPull, delay);
      delay = Math.min(60000, delay * 2);
    };
    function triggerCloudPull() {
      window.clearTimeout(retryTimer);
      retryTimer = undefined;
      if (running || stopped || !navigator.onLine || hasSyncConflict()) return;
      running = true;
      void pullLatestFromCloud(teamId).then(result => {
        if (result.status === 'error') retryLater();
        else delay = 2000;
      }).catch(retryLater).finally(() => { running = false; });
    }
    const handleSync = (event: Event) => {
      const status = (event as CustomEvent<string>).detail;
      if (status === 'error' || status === 'offline') retryLater();
      if (status === 'success' || status === 'conflict') {
        window.clearTimeout(retryTimer);
        retryTimer = undefined;
        delay = 2000;
      }
    };
    if (getSyncStatus() === 'error' || getSyncStatus() === 'offline') retryLater();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        triggerCloudPull();
      }
    };

    window.addEventListener('remote-state-updated', handleRemoteStateUpdated);
    window.addEventListener('sync-status', handleSync);
    window.addEventListener('online', triggerCloudPull);
    window.addEventListener('focus', triggerCloudPull);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('remote-state-updated', handleRemoteStateUpdated);
      stopped = true;
      window.clearTimeout(retryTimer);
      window.removeEventListener('sync-status', handleSync);
      window.removeEventListener('online', triggerCloudPull);
      window.removeEventListener('focus', triggerCloudPull);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [bootStatus, authenticatedUser?.teamId, hydrateState]);

  const setModule = useCallback((module: ModuleId, salesView?: 'invoices') => {
    dispatch({ type: 'SET_MODULE', payload: module, salesView });
  }, [dispatch]);

  const showToast = useCallback((message: string, type: 'success' | 'error' | 'warning' | 'info') => {
    switch (type) {
      case 'success':
        toast.success(message);
        break;
      case 'error':
        toast.error(message);
        break;
      case 'warning':
        toast.warning(message);
        break;
      case 'info':
      default:
        toast.info(message);
        break;
    }
  }, []);

  const clearToast = useCallback(() => {
    toast.dismiss();
  }, []);

  const requestPeerRecheck = useCallback((deviceId?: string) => {
    const teamId = authenticatedUser?.teamId;
    if (!teamId) return;
    broadcastRemoteRecheckRequest(teamId, deviceId);
    toast.info(i18n.language === 'ar'
      ? 'تم إرسال طلب إعادة فحص المزامنة إلى الجهاز.'
      : 'Sync recheck request sent to the terminal.');
  }, [authenticatedUser?.teamId]);

  const dismissPeerSyncAlert = useCallback((deviceId: string) => {
    setPeerSyncAlerts(prev => prev.filter(item => item.deviceId !== deviceId));
  }, []);

  const value: AppContextValue = {
    state,
    dispatch,
    tryCommit,
    replaceState,
    checkout,
    saveInvoiceDesign,
    getLatestData,
    setModule,
    showToast,
    clearToast,
    readOnly,
    setReadOnly,
    mandatoryUpdateLock,
    setMandatoryUpdateLock,
    peerSyncAlerts,
    requestPeerRecheck,
    dismissPeerSyncAlert,
  };

  if (bootStatus === 'loading') {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-background text-foreground">
        <div className="w-10 h-10 border-4 border-primary/30 border-t-primary rounded-full animate-spin" />
        <p className="text-sm text-muted-foreground">جارٍ تحميل البيانات...</p>
      </div>
    );
  }

  if (bootStatus === 'error') {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 bg-background text-foreground p-6 text-center">
        <div className="max-w-md rounded-xl border border-destructive/30 bg-card p-6 shadow-sm space-y-3">
          <h2 className="text-base font-semibold text-destructive">تعذّر تحميل بيانات الشركة بأمان</h2>
          <p className="text-xs text-muted-foreground">{bootError || 'حدث خطأ أثناء الاتصال بقاعدة البيانات. لم يتم استبدال بياناتك.'}</p>
          <button
            onClick={() => setBootAttempt(c => c + 1)}
            className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90"
          >
            إعادة المحاولة
          </button>
        </div>
      </div>
    );
  }

  const ar = i18n.language === 'ar';
  return (
    <AppContext.Provider value={value}>
      <div className="contents" inert={!!retry}>{children}</div>
      {retry && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4">
          <section role="alertdialog" aria-modal="true" aria-labelledby="checkout-failed" className="max-w-md rounded-xl border border-destructive bg-card p-6 shadow-xl">
            <h2 id="checkout-failed" className="font-bold text-destructive">
              {ar ? 'تعذّر حفظ الفاتورة على الجهاز' : 'Invoice could not be saved on this device'} <bdi>{retry.number}</bdi>
            </h2>
            <p className="my-4 text-sm">
              {ar ? 'لا تكرر البيع أو تغلق البرنامج. الفاتورة في الذاكرة فقط وقد تضيع إذا توقف الجهاز. راجع المساحة المتاحة ثم أعد الحفظ.'
                : 'Do not repeat checkout or close the app. This invoice is only in memory and could be lost if the device stops. Check free space and retry saving.'}
            </p>
            <button autoFocus onClick={retry.run} className="rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground">
              {ar ? 'إعادة الحفظ' : 'Retry save'}
            </button>
          </section>
        </div>
      )}
    </AppContext.Provider>
  );
}

// ─── Hook ──────────────────────────────────────────────────────

export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
}
