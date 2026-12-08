import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { isTauri } from '@/db/fileStore';
import { useAuth } from '@/context/AuthContext';
import { localErrorMonitor } from '@/services/reliability';
import {
  APP_VERSION,
  DEFAULT_UPDATE_CONFIG,
  evaluateUpdatePolicy,
  type ProductReleaseCatalog,
  type ProductReleaseEntry,
  type ReleaseArch,
  type ReleaseChannel,
  type ReleasePlatform,
  type UpdatePolicyDecision,
} from '@/services/updateCatalog';
import {
  inspectPreUpdateWork,
  runPreUpdateSafetyGate,
  type PreUpdateWorkStatus,
} from '@/services/preUpdateGuard';
import {
  createIncidentRef,
  flushPendingUpdateIncidents,
  getOrCreateInstallId,
  recordUpdateIncident,
  type UpdateIncidentStage,
} from '@/services/updateIncidents';
import {
  clearInstallAttempt,
  reconcileFirstRun,
  recordInstallAttempt,
  type FirstRunReconciliation,
} from '@/services/updateRecovery';
import { flushPendingSupportTickets } from '@/services/supportTickets';

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'confirm_work'
  | 'saving_work'
  | 'downloading'
  | 'installing'
  | 'ready_to_restart'
  | 'error';

export interface UpdateProgress {
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
}

interface UpdateContextValue {
  status: UpdateStatus;
  currentVersion: string;
  platform: ReleasePlatform;
  arch: ReleaseArch;
  channel: ReleaseChannel;
  installId: string;
  catalog: ProductReleaseCatalog | null;
  availableRelease: ProductReleaseEntry | null;
  policy: UpdatePolicyDecision | null;
  downloadProgress: UpdateProgress;
  lastCheckedAt: string | null;
  lastErrorCode: string | null;
  activeIncidentRef: string | null;
  recoveryState: FirstRunReconciliation;
  openWorkPrompt: PreUpdateWorkStatus | null;
  whatsNewOpen: boolean;
  mandatoryBlocked: boolean;
  snoozedVersion: string | null;
  supportUrl: string;
  supportContact: string;
  pendingSupportIncidentRef: string | null;
  checkForUpdates: (options?: { manual?: boolean; startup?: boolean }) => Promise<void>;
  openWhatsNew: () => void;
  closeWhatsNew: () => void;
  snoozeUpdate: () => void;
  requestUpdateInstall: () => Promise<void>;
  confirmSaveDraftAndUpdate: () => Promise<void>;
  cancelWorkPrompt: () => void;
  retryUpdate: () => Promise<void>;
  dismissRecoveryBanner: () => Promise<void>;
  openSupportWithIncident: (incidentRef?: string | null) => void;
  clearPendingSupportIncidentRef: () => void;
}

const UpdateContext = createContext<UpdateContextValue | null>(null);

const LAST_CHECK_KEY = 'fatora.update.last_check.v1';
const SNOOZED_VERSION_KEY = 'fatora.update.snoozed.v1';
const SINGLE_FLIGHT_LOCK_KEY = 'fatora.update.lock.v1';
const LOCK_TTL_MS = 2 * 60 * 1000;

function acquireCrossTabLock(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(SINGLE_FLIGHT_LOCK_KEY);
    if (raw) {
      const ts = Number(raw);
      if (Number.isFinite(ts) && Date.now() - ts < LOCK_TTL_MS) {
        return false;
      }
    }
    window.localStorage.setItem(SINGLE_FLIGHT_LOCK_KEY, String(Date.now()));
    return true;
  } catch {
    return true;
  }
}

function releaseCrossTabLock(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(SINGLE_FLIGHT_LOCK_KEY);
  } catch {
    /* ignore */
  }
}

function classifyErrorCode(err: unknown): string {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  if (msg.includes('http 404') || msg.includes('release_not_published')) return 'release_not_published';
  if (msg.includes('signature') || msg.includes('minisign')) return 'signature_verification_failed';
  if (msg.includes('network') || msg.includes('fetch') || msg.includes('timeout')) return 'network_unavailable';
  if (msg.includes('space') || msg.includes('disk') || msg.includes('enospc')) return 'insufficient_disk_space';
  if (msg.includes('permission') || msg.includes('access is denied') || msg.includes('eacces')) return 'os_permission_denied';
  if (msg.includes('arch') || msg.includes('platform')) return 'platform_mismatch';
  return 'update_failed';
}

export function UpdateProvider({
  children,
  onNavigateToSupport,
}: {
  children: React.ReactNode;
  onNavigateToSupport?: () => void;
}) {
  const { user } = useAuth();
  const installId = useMemo(() => getOrCreateInstallId(), []);
  const [currentVersion, setCurrentVersion] = useState<string>(APP_VERSION);
  const [platform, setPlatform] = useState<ReleasePlatform>('windows');
  const [arch, setArch] = useState<ReleaseArch>('x86_64');
  const channel: ReleaseChannel = DEFAULT_UPDATE_CONFIG.channel;

  const [status, setStatus] = useState<UpdateStatus>('idle');
  const [catalog, setCatalog] = useState<ProductReleaseCatalog | null>(null);
  const [availableRelease, setAvailableRelease] = useState<ProductReleaseEntry | null>(null);
  const [policy, setPolicy] = useState<UpdatePolicyDecision | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<UpdateProgress>({
    downloadedBytes: 0,
    totalBytes: null,
    percent: null,
  });
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(() => {
    try {
      return typeof window !== 'undefined' ? window.localStorage.getItem(LAST_CHECK_KEY) : null;
    } catch {
      return null;
    }
  });
  const [lastErrorCode, setLastErrorCode] = useState<string | null>(null);
  const [activeIncidentRef, setActiveIncidentRef] = useState<string | null>(null);
  const [recoveryState, setRecoveryState] = useState<FirstRunReconciliation>({ status: 'none' });
  const [openWorkPrompt, setOpenWorkPrompt] = useState<PreUpdateWorkStatus | null>(null);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const [snoozedVersion, setSnoozedVersion] = useState<string | null>(() => {
    try {
      return typeof window !== 'undefined' ? window.sessionStorage.getItem(SNOOZED_VERSION_KEY) : null;
    } catch {
      return null;
    }
  });
  const [pendingSupportIncidentRef, setPendingSupportIncidentRef] = useState<string | null>(null);

  const inFlightCheckRef = useRef(false);
  const inFlightInstallRef = useRef(false);
  const autoOpenedVersionsRef = useRef<Set<string>>(new Set());
  const startupCheckedRef = useRef(false);

  const reportIncident = useCallback(
    async (stage: UpdateIncidentStage, errorCode: string | null, targetVersion?: string | null, existingRef?: string | null) => {
      const ref = existingRef || createIncidentRef('UPD');
      setActiveIncidentRef(ref);
      localErrorMonitor.record({
        severity: stage === 'first_run_verified' ? 'info' : 'error',
        code: errorCode || stage,
        area: 'updater',
        message: 'Update lifecycle event',
        context: { stage, fromVersion: currentVersion, targetVersion: targetVersion || undefined },
      });
      await recordUpdateIncident({
        incidentRef: ref,
        installId,
        teamId: user?.teamId ?? null,
        platform,
        arch,
        channel,
        fromVersion: currentVersion,
        targetVersion: targetVersion ?? availableRelease?.version ?? null,
        stage,
        errorCode,
      });
      return ref;
    },
    [arch, availableRelease?.version, channel, currentVersion, installId, platform, user?.teamId],
  );

  // Resolve real Tauri desktop runtime version/platform/arch and reconcile first-run state
  useEffect(() => {
    let active = true;
    (async () => {
      let resolvedVersion = APP_VERSION;
      if (isTauri()) {
        try {
          const { invoke } = await import('@tauri-apps/api/core');
          const info = await invoke<{ version: string; platform: string; arch: string }>('get_app_runtime_info');
          if (active && info?.version) {
            resolvedVersion = info.version;
            setCurrentVersion(info.version);
            if (info.arch === 'aarch64') setArch('aarch64');
            else setArch('x86_64');
            if (info.platform === 'windows') setPlatform('windows');
          }
        } catch {
          /* keep build-time APP_VERSION */
        }
      }

      const reconciled = await reconcileFirstRun({
        currentVersion: resolvedVersion,
        bootHealthy: true,
      });
      if (!active) return;
      setRecoveryState(reconciled);

      if (reconciled.status === 'verified') {
        await recordUpdateIncident({
          incidentRef: reconciled.attempt.incidentRef,
          installId: reconciled.attempt.installId,
          teamId: user?.teamId ?? null,
          platform,
          arch,
          channel,
          fromVersion: reconciled.attempt.fromVersion,
          targetVersion: reconciled.attempt.targetVersion,
          stage: 'first_run_verified',
          errorCode: null,
        });
      } else if (reconciled.status === 'install_incomplete' || reconciled.status === 'first_run_failed') {
        setActiveIncidentRef(reconciled.attempt.incidentRef);
        await recordUpdateIncident({
          incidentRef: reconciled.attempt.incidentRef,
          installId: reconciled.attempt.installId,
          teamId: user?.teamId ?? null,
          platform,
          arch,
          channel,
          fromVersion: reconciled.attempt.fromVersion,
          targetVersion: reconciled.attempt.targetVersion,
          stage: 'first_run_failed',
          errorCode: reconciled.status,
        });
      }

      void flushPendingUpdateIncidents();
      void flushPendingSupportTickets();
    })();
    return () => {
      active = false;
    };
  }, [arch, channel, platform, user?.teamId]);

  const checkForUpdates = useCallback(
    async (options: { manual?: boolean; startup?: boolean } = {}) => {
      if (inFlightCheckRef.current || inFlightInstallRef.current) return;

      if (!options.manual && !options.startup && lastCheckedAt) {
        const lastMs = Date.parse(lastCheckedAt);
        if (Number.isFinite(lastMs) && Date.now() - lastMs < DEFAULT_UPDATE_CONFIG.checkCooldownMs) {
          return;
        }
      }

      inFlightCheckRef.current = true;
      setStatus('checking');
      setLastErrorCode(null);

      try {
        const sep = DEFAULT_UPDATE_CONFIG.catalogUrl.includes('?') ? '&' : '?';
        const res = await fetch(`${DEFAULT_UPDATE_CONFIG.catalogUrl}${sep}t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const serverDateHeader = res.headers.get('date');
        const serverNowUtc = serverDateHeader && !Number.isNaN(Date.parse(serverDateHeader))
          ? new Date(serverDateHeader).toISOString()
          : new Date().toISOString();

        const rawCatalog: unknown = await res.json();
        const decision = evaluateUpdatePolicy({
          currentVersion,
          rawCatalog,
          serverNowUtc,
          platform,
          arch,
          channel,
        });

        const checkedIso = new Date().toISOString();
        setLastCheckedAt(checkedIso);
        try {
          window.localStorage.setItem(LAST_CHECK_KEY, checkedIso);
        } catch {
          /* ignore */
        }

        setPolicy(decision);

        if (decision.kind === 'invalid_catalog') {
          setAvailableRelease(null);
          setStatus(options.manual ? 'error' : 'idle');
          setLastErrorCode(decision.errorCode);
          if (options.manual) {
            await reportIncident('check', decision.errorCode);
          }
          return;
        }

        if (decision.kind === 'up_to_date') {
          setAvailableRelease(null);
          setStatus('up_to_date');
          return;
        }

        setAvailableRelease(decision.release);
        setStatus('available');
        if (decision.kind === 'mandatory_enforced') {
          if (inspectPreUpdateWork().hasOpenWork) {
            await runPreUpdateSafetyGate();
          }
          setWhatsNewOpen(true);
        } else if (
          snoozedVersion !== decision.release.version &&
          !autoOpenedVersionsRef.current.has(decision.release.version)
        ) {
          autoOpenedVersionsRef.current.add(decision.release.version);
          setWhatsNewOpen(true);
        }
      } catch (err) {
        const code = classifyErrorCode(err);
        setLastErrorCode(code);
        // Never infer mandatory updates when offline/unreachable.
        if (options.manual) {
          setStatus('error');
          await reportIncident('check', code);
        } else {
          setStatus((prev) => (prev === 'checking' ? 'idle' : prev));
        }
      } finally {
        inFlightCheckRef.current = false;
      }
    },
    [arch, channel, currentVersion, lastCheckedAt, platform, reportIncident, snoozedVersion],
  );

  // Automatic update check (enabled by default; opt-out only if fatora_auto_check_updates === 'false')
  useEffect(() => {
    const shouldAutoCheck = () =>
      typeof window !== 'undefined' &&
      window.localStorage.getItem('fatora_auto_check_updates') !== 'false' &&
      (typeof navigator === 'undefined' || navigator.onLine !== false);

    let timer: number | undefined;
    if (!startupCheckedRef.current && shouldAutoCheck()) {
      timer = window.setTimeout(() => {
        if (!startupCheckedRef.current && shouldAutoCheck()) {
          startupCheckedRef.current = true;
          void checkForUpdates({ manual: false, startup: true });
        }
      }, 2500);
    }

    const periodicTimer = window.setInterval(() => {
      if (shouldAutoCheck()) void checkForUpdates({ manual: false });
    }, 15 * 60 * 1000);

    const handleOnline = () => {
      void flushPendingUpdateIncidents();
      void flushPendingSupportTickets();
      if (shouldAutoCheck()) void checkForUpdates({ manual: false });
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && shouldAutoCheck()) {
        void checkForUpdates({ manual: false });
      }
    };

    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.clearInterval(periodicTimer);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [checkForUpdates]);

  const executeDownloadAndInstall = useCallback(async () => {
    if (!availableRelease) return;
    if (inFlightInstallRef.current) return;
    if (!acquireCrossTabLock()) return;

    inFlightInstallRef.current = true;
    const incidentRef = createIncidentRef('UPD');
    let activeStage: UpdateIncidentStage = 'precheck';
    setActiveIncidentRef(incidentRef);
    setLastErrorCode(null);

    try {
      setStatus('saving_work');
      const gateResult = await runPreUpdateSafetyGate();
      if (!gateResult.ok) {
        setLastErrorCode(gateResult.errorCode);
        setStatus('error');
        await reportIncident('precheck', gateResult.errorCode, availableRelease.version, incidentRef);
        return;
      }

      if (!isTauri()) {
        // Web preview/browser fallback: open the verified public HTTPS download URL cleanly
        setStatus('available');
        window.open(availableRelease.artifact.url, '_blank', 'noopener,noreferrer');
        return;
      }

      activeStage = 'download';
      setStatus('downloading');
      setDownloadProgress({
        downloadedBytes: 0,
        totalBytes: availableRelease.artifact.sizeBytes,
        percent: 0,
      });

      const { check } = await import('@tauri-apps/plugin-updater');
      const update = await check();
      if (!update) {
        throw new Error('update_not_offered_by_endpoint');
      }

      if (update.version !== availableRelease.version) {
        activeStage = 'verify';
        throw new Error('manifest_version_mismatch');
      }

      let downloaded = 0;
      let total: number | null = availableRelease.artifact.sizeBytes;

      await recordInstallAttempt({
        incidentRef,
        installId,
        fromVersion: currentVersion,
        targetVersion: availableRelease.version,
        channel,
        startedAtUtc: new Date().toISOString(),
      });

      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? total;
          setDownloadProgress({ downloadedBytes: 0, totalBytes: total, percent: 0 });
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength;
          const pct = total && total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null;
          setDownloadProgress({ downloadedBytes: downloaded, totalBytes: total, percent: pct });
        } else if (event.event === 'Finished') {
          activeStage = 'install';
          setStatus('installing');
          setDownloadProgress({
            downloadedBytes: total ?? downloaded,
            totalBytes: total ?? downloaded,
            percent: 100,
          });
        }
      });

      setStatus('ready_to_restart');
      const { relaunch } = await import('@tauri-apps/plugin-process');
      await relaunch();
    } catch (err) {
      await clearInstallAttempt();
      const code = classifyErrorCode(err);
      const stage: UpdateIncidentStage =
        code === 'signature_verification_failed' || code === 'platform_mismatch'
          ? 'verify'
          : activeStage;
      setLastErrorCode(code);
      setStatus('error');
      await reportIncident(stage, code, availableRelease.version, incidentRef);
    } finally {
      inFlightInstallRef.current = false;
      releaseCrossTabLock();
    }
  }, [availableRelease, channel, currentVersion, installId, reportIncident]);

  const requestUpdateInstall = useCallback(async () => {
    if (inFlightInstallRef.current || status === 'downloading' || status === 'installing' || status === 'saving_work') {
      return;
    }
    const work = inspectPreUpdateWork();
    if (work.checkoutBusy) {
      setLastErrorCode('checkout_in_progress');
      setStatus('error');
      return;
    }
    if (work.hasOpenWork) {
      setOpenWorkPrompt(work);
      setStatus('confirm_work');
      return;
    }
    await executeDownloadAndInstall();
  }, [executeDownloadAndInstall, status]);

  const confirmSaveDraftAndUpdate = useCallback(async () => {
    setOpenWorkPrompt(null);
    await executeDownloadAndInstall();
  }, [executeDownloadAndInstall]);

  const cancelWorkPrompt = useCallback(() => {
    setOpenWorkPrompt(null);
    setStatus(availableRelease ? 'available' : 'idle');
  }, [availableRelease]);

  const retryUpdate = useCallback(async () => {
    if (!availableRelease) {
      await checkForUpdates({ manual: true });
      return;
    }
    await requestUpdateInstall();
  }, [availableRelease, checkForUpdates, requestUpdateInstall]);

  const snoozeUpdate = useCallback(() => {
    if (policy?.kind === 'mandatory_enforced') return;
    if (availableRelease) {
      setSnoozedVersion(availableRelease.version);
      try {
        window.sessionStorage.setItem(SNOOZED_VERSION_KEY, availableRelease.version);
      } catch {
        /* ignore */
      }
    }
    setWhatsNewOpen(false);
  }, [availableRelease, policy]);

  const openWhatsNew = useCallback(() => {
    setWhatsNewOpen(true);
  }, []);

  const closeWhatsNew = useCallback(() => {
    if (policy?.kind === 'mandatory_enforced') return;
    setWhatsNewOpen(false);
  }, [policy]);

  const dismissRecoveryBanner = useCallback(async () => {
    await clearInstallAttempt();
    setRecoveryState({ status: 'none' });
  }, []);

  const openSupportWithIncident = useCallback(
    (incidentRef?: string | null) => {
      setPendingSupportIncidentRef(incidentRef ?? activeIncidentRef ?? null);
      setWhatsNewOpen(false);
      onNavigateToSupport?.();
    },
    [activeIncidentRef, onNavigateToSupport],
  );

  const clearPendingSupportIncidentRef = useCallback(() => {
    setPendingSupportIncidentRef(null);
  }, []);

  const mandatoryBlocked = policy?.kind === 'mandatory_enforced';
  const supportUrl = catalog?.supportUrl || DEFAULT_UPDATE_CONFIG.supportUrl;
  const supportContact = catalog?.supportContact || DEFAULT_UPDATE_CONFIG.supportContact;

  // Keep catalog state synced when policy includes catalog details via fetch
  useEffect(() => {
    if (policy && (policy.kind === 'update_available' || policy.kind === 'mandatory_enforced' || policy.kind === 'up_to_date')) {
      setCatalog((prev) =>
        prev ?? {
          schemaVersion: 1,
          product: 'fatora',
          channel,
          generatedAtUtc: new Date().toISOString(),
          supportUrl: policy.supportUrl,
          supportContact: policy.supportContact,
          releases: [],
        },
      );
    }
  }, [channel, policy]);

  return (
    <UpdateContext.Provider
      value={{
        status,
        currentVersion,
        platform,
        arch,
        channel,
        installId,
        catalog,
        availableRelease,
        policy,
        downloadProgress,
        lastCheckedAt,
        lastErrorCode,
        activeIncidentRef,
        recoveryState,
        openWorkPrompt,
        whatsNewOpen,
        mandatoryBlocked,
        snoozedVersion,
        supportUrl,
        supportContact,
        pendingSupportIncidentRef,
        checkForUpdates,
        openWhatsNew,
        closeWhatsNew,
        snoozeUpdate,
        requestUpdateInstall,
        confirmSaveDraftAndUpdate,
        cancelWorkPrompt,
        retryUpdate,
        dismissRecoveryBanner,
        openSupportWithIncident,
        clearPendingSupportIncidentRef,
      }}
    >
      {children}
    </UpdateContext.Provider>
  );
}

export function useUpdates(): UpdateContextValue {
  const ctx = useContext(UpdateContext);
  if (!ctx) throw new Error('useUpdates must be used within UpdateProvider');
  return ctx;
}
