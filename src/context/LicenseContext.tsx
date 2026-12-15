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
  teamId: string | null;
  refresh: () => Promise<void>;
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
  const openRecordedRef = useRef(false);
  const revision = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++revision.current;
    const current = await getLicenseInfo({ teamId, syncedTeamLicenseKey });
    if (request === revision.current) {
      setInfo(current);
      setLoading(false);
    }
  }, [syncedTeamLicenseKey, teamId]);

  useEffect(() => {
    let mounted = true;
    const check = async () => {
      const request = ++revision.current;
      const current = await getLicenseInfo({ teamId, syncedTeamLicenseKey });
      if (!mounted || request !== revision.current) return;
      setInfo(current);
      setLoading(false);

      // Sync cloud license status & telemetry (app open / location / team key propagation)
      const recordOpen = !openRecordedRef.current;
      openRecordedRef.current = true;
      const syncResult = await syncLicenseHeartbeat({
        teamId,
        syncedTeamLicenseKey,
        recordOpen,
        current,
      }).catch(() => ({ changed: false }));

      if (mounted && request === revision.current && syncResult.changed) {
        const updated = await getLicenseInfo({ teamId, syncedTeamLicenseKey });
        if (mounted && request === revision.current) {
          setInfo(updated);
          if (updated.status === 'active' && updated.scope === 'team' && updated.licenseKey && updated.licenseKey !== syncedTeamLicenseKey) {
            dispatch({ type: 'SET_TEAM_LICENSE_KEY', payload: updated.licenseKey });
          }
        }
      }
    };
    void check();
    const interval = window.setInterval(check, 30 * 60 * 1000);
    window.addEventListener('online', check);

    return () => {
      mounted = false;
      window.clearInterval(interval);
      window.removeEventListener('online', check);
    };
  }, [dispatch, syncedTeamLicenseKey, teamId]);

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
    teamId,
    refresh,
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
