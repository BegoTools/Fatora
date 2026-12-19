// ============================================================
// Fatora ERP - سياق الترخيص (License Context)
// ------------------------------------------------------------
// يوفر حالة الترخيص للتطبيق (جهاز / فريق / مدى الحياة) ويقيّد الكتابة
// عند انتهاء الصلاحية أو الإيقاف الإداري، ويزامن الفتح والموقع سحابيًا.
// ============================================================

import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import {
  getLicenseInfo,
  activateLicense,
  deactivateLicense,
  getTrialDaysRemaining,
  syncLicenseHeartbeat,
  type LicenseInfo,
} from '@/services/license';
import { useAuth } from '@/context/AuthContext';
import { useApp } from '@/context/AppContext';

interface LicenseContextValue {
  info: LicenseInfo | null;
  loading: boolean;
  retrying: boolean;
  teamId: string | null;
  refresh: () => Promise<void>;
  retryVerification: () => Promise<LicenseInfo | null>;
  activate: (key: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  deactivate: () => void;
  trialDaysLeft: number;
}

const LicenseContext = createContext<LicenseContextValue | null>(null);

export function LicenseProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { state, dispatch } = useApp();
  const teamId = user?.teamId ?? null;
  const syncedTeamLicenseKey = state.data.teamLicenseKey ?? null;

  const [info, setInfo] = useState<LicenseInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState(false);
  const openRecordedRef = useRef(false);
  const revision = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const verifyCurrentLicense = useCallback(async (options?: { forceSessionRefresh?: boolean; recordOpen?: boolean }): Promise<LicenseInfo | null> => {
    const request = ++revision.current;
    if (options?.forceSessionRefresh) {
      try {
        const { supabase } = await import('@/services/supabase');
        await supabase.auth?.refreshSession?.();
      } catch {
        /* continue even if session refresh fails */
      }
    }
    let current = await getLicenseInfo({ teamId, syncedTeamLicenseKey });
    if (!mountedRef.current || request !== revision.current) return null;
    setInfo(current);
    setLoading(false);

    // Sync cloud license status & telemetry (app open / location / team key propagation)
    const recordOpen = options?.recordOpen ?? !openRecordedRef.current;
    openRecordedRef.current = true;
    const syncResult = await syncLicenseHeartbeat({
      teamId,
      syncedTeamLicenseKey,
      recordOpen,
      current,
    }).catch(() => ({ changed: false }));

    if (mountedRef.current && request === revision.current && syncResult.changed) {
      const updated = await getLicenseInfo({ teamId, syncedTeamLicenseKey });
      if (mountedRef.current && request === revision.current) {
        current = updated;
        setInfo(updated);
        if (updated.status === 'active' && updated.scope === 'team' && updated.licenseKey && updated.licenseKey !== syncedTeamLicenseKey) {
          dispatch({ type: 'SET_TEAM_LICENSE_KEY', payload: updated.licenseKey });
        }
      }
    }
    return current;
  }, [dispatch, syncedTeamLicenseKey, teamId]);

  const refresh = useCallback(async () => {
    await verifyCurrentLicense({ recordOpen: false });
  }, [verifyCurrentLicense]);

  const retryVerification = useCallback(async (): Promise<LicenseInfo | null> => {
    setRetrying(true);
    try {
      return await verifyCurrentLicense({ forceSessionRefresh: true, recordOpen: false });
    } finally {
      if (mountedRef.current) setRetrying(false);
    }
  }, [verifyCurrentLicense]);

  useEffect(() => {
    let active = true;
    const runCheck = () => {
      if (!active) return;
      void verifyCurrentLicense();
    };
    runCheck();
    const interval = window.setInterval(runCheck, 30 * 60 * 1000);
    window.addEventListener('online', runCheck);

    // Allow read-only write-guard toasts anywhere in the app to trigger immediate re-verification.
    const handleRetryEvent = () => {
      void retryVerification();
    };
    window.addEventListener('license-retry-verification', handleRetryEvent);

    // Recover automatically when Supabase finishes refreshing the auth session after browser restart.
    let unsubscribeAuth: (() => void) | null = null;
    void import('@/services/supabase').then(({ supabase }) => {
      if (!active || typeof supabase?.auth?.onAuthStateChange !== 'function') return;
      const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
        if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') {
          void verifyCurrentLicense({ recordOpen: false });
        }
      });
      unsubscribeAuth = () => subscription?.unsubscribe();
    }).catch(() => undefined);

    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener('online', runCheck);
      window.removeEventListener('license-retry-verification', handleRetryEvent);
      unsubscribeAuth?.();
    };
  }, [retryVerification, verifyCurrentLicense]);

  // Automatic short retry backoff if startup hit a transient unverified state while online.
  const unverifiedRetryCountRef = useRef(0);
  useEffect(() => {
    if (info?.status !== 'unverified') {
      unverifiedRetryCountRef.current = 0;
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const delays = [3000, 8000, 20000];
    if (unverifiedRetryCountRef.current >= delays.length) return;
    const delay = delays[unverifiedRetryCountRef.current];
    const timer = window.setTimeout(() => {
      unverifiedRetryCountRef.current += 1;
      void verifyCurrentLicense({ forceSessionRefresh: true, recordOpen: false });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [info, verifyCurrentLicense]);

  useEffect(() => {
    if (info?.status !== 'trial' || !info.trialEndsAt) return;
    const remaining = Date.parse(info.trialEndsAt) - Date.now() - (info.trialClockOffset || 0);
    const timer = window.setTimeout(() => {
      setInfo(previous => previous === info ? { ...info, status: 'expired', isReadOnly: true } : previous);
    }, Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [info]);

  const activate = useCallback(async (key: string) => {
    const result = await activateLicense(key, { teamId });
    if (result.ok) {
      revision.current++;
      setLoading(false);
      if (result.info.scope === 'team' && result.info.licenseKey) {
        dispatch({ type: 'SET_TEAM_LICENSE_KEY', payload: result.info.licenseKey });
      }
      setInfo(result.info);
      return { ok: true as const };
    }
    return { ok: false as const, error: result.error };
  }, [dispatch, teamId]);

  const deactivate = useCallback(() => {
    if (info?.scope === 'team' && syncedTeamLicenseKey) {
      dispatch({ type: 'SET_TEAM_LICENSE_KEY', payload: undefined });
    }
    deactivateLicense();
    void refresh();
  }, [dispatch, info?.scope, refresh, syncedTeamLicenseKey]);

  const value: LicenseContextValue = {
    info,
    loading,
    retrying,
    teamId,
    refresh,
    retryVerification,
    activate,
    deactivate,
    trialDaysLeft: info ? getTrialDaysRemaining(info) : 0,
  };

  return <LicenseContext.Provider value={value}>{children}</LicenseContext.Provider>;
}

export function useLicense(): LicenseContextValue {
  const ctx = useContext(LicenseContext);
  if (!ctx) throw new Error('useLicense must be used within a LicenseProvider');
  return ctx;
}
