import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { AppProvider, useApp } from '@/context/AppContext';
import { SyncProvider } from '@/context/SyncContext';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { LicenseProvider, useLicense } from '@/context/LicenseContext';
import { UpdateProvider, useUpdates } from '@/context/UpdateContext';
import { Layout } from '@/components/Layout';
import { CloseBackupModal } from '@/components/backup/CloseBackupModal';
import { Login } from '@/pages/Login';
import { createSignedBackup } from '@/db/backup';
import { flushDurableLocalState, isTauri } from '@/db/fileStore';
import { saveFile } from '@/services/saveFile';
import './i18n';
import './App.css';

// Lazy load pages for performance
const Dashboard = lazy(() => import('@/pages/Dashboard').then(m => ({ default: m.Dashboard })));
const Inventory = lazy(() => import('@/pages/Inventory').then(m => ({ default: m.Inventory })));
const Sales = lazy(() => import('@/pages/Sales').then(m => ({ default: m.Sales })));
const Customers = lazy(() => import('@/pages/Customers').then(m => ({ default: m.Customers })));
const Returns = lazy(() => import('@/pages/Returns').then(m => ({ default: m.Returns })));
const Exchange = lazy(() => import('@/pages/Exchange').then(m => ({ default: m.Exchange })));
const Purchases = lazy(() => import('@/pages/Purchases').then(m => ({ default: m.Purchases })));
const Expenses = lazy(() => import('@/pages/Expenses').then(m => ({ default: m.Expenses })));
const Treasury = lazy(() => import('@/pages/Treasury').then(m => ({ default: m.Treasury })));
const Reports = lazy(() => import('@/pages/Reports').then(m => ({ default: m.Reports })));
const HR = lazy(() => import('@/pages/HR').then(m => ({ default: m.HR })));
const Settings = lazy(() => import('@/pages/Settings').then(m => ({ default: m.Settings })));
const Support = lazy(() => import('@/pages/Support').then(m => ({ default: m.Support })));

function ModuleRouter() {
  const { state } = useApp();
  const { currentModule } = state.ui;

  switch (currentModule) {
    case 'dashboard': return <Dashboard />;
    case 'inventory': return <Inventory />;
    case 'sales': return <Sales />;
    case 'customers': return <Customers />;
    case 'returns': return <Returns />;
    case 'exchange': return <Exchange />;
    case 'purchases': return <Purchases />;
    case 'expenses': return <Expenses />;
    case 'treasury': return <Treasury />;
    case 'reports': return <Reports />;
    case 'hr': return <HR />;
    case 'settings': return <Settings />;
    case 'support': return <Support />;
    default: return <Dashboard />;
  }
}

function LoadingFallback() {
  return (
    <div className="flex items-center justify-center h-96">
      <div className="animate-spin w-8 h-8 border-3 border-primary border-t-transparent rounded-full" />
    </div>
  );
}

function AppContent() {
  const { t } = useTranslation();
  const { state, setReadOnly, setMandatoryUpdateLock } = useApp();
  const { info } = useLicense();
  const { mandatoryBlocked, status: updateStatus } = useUpdates();

  const [closePromptOpen, setClosePromptOpen] = useState(false);
  const [closingBackupBusy, setClosingBackupBusy] = useState(false);
  const allowCloseRef = useRef(false);
  const updateStatusRef = useRef(updateStatus);

  useEffect(() => {
    updateStatusRef.current = updateStatus;
  }, [updateStatus]);

  // مزامنة حالة القراءة فقط مع حالة الترخيص
  useEffect(() => {
    setReadOnly(Boolean(info?.isReadOnly));
  }, [info, setReadOnly]);

  // حظر العمليات الجديدة عند انتهاء مهلة التحديث الضروري
  useEffect(() => {
    setMandatoryUpdateLock(mandatoryBlocked);
  }, [mandatoryBlocked, setMandatoryUpdateLock]);

  const forceCloseAppWindow = useCallback(async () => {
    allowCloseRef.current = true;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('force_close_window');
      return;
    } catch {
      /* fallback below */
    }
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().destroy();
    } catch {
      window.close();
    }
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    let mounted = true;

    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) =>
        getCurrentWindow().onCloseRequested((event) => {
          if (allowCloseRef.current || updateStatusRef.current === 'ready_to_restart') {
            return;
          }
          event.preventDefault();
          if (mounted) {
            setClosePromptOpen(true);
          }
        }),
      )
      .then((fn) => {
        if (!mounted) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        /* ignore outside desktop */
      });

    return () => {
      mounted = false;
      unlisten?.();
    };
  }, []);

  const handleBackupAndClose = useCallback(async () => {
    if (closingBackupBusy) return;
    setClosingBackupBusy(true);
    try {
      const signed = await createSignedBackup(state.data);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const saved = await saveFile(
        new Blob([signed], { type: 'application/json' }),
        `fatora_backup_${stamp}.json`,
      );
      if (!saved) {
        setClosingBackupBusy(false);
        return;
      }
      await flushDurableLocalState().catch(() => {});
      toast.success(t('closeBackup.savedToast'));
      setClosePromptOpen(false);
      await forceCloseAppWindow();
    } catch {
      setClosingBackupBusy(false);
    }
  }, [closingBackupBusy, forceCloseAppWindow, state.data, t]);

  const handleDeclineAndClose = useCallback(async () => {
    if (closingBackupBusy) return;
    await flushDurableLocalState().catch(() => {});
    setClosePromptOpen(false);
    await forceCloseAppWindow();
  }, [closingBackupBusy, forceCloseAppWindow]);

  const handleCancelStay = useCallback(() => {
    if (closingBackupBusy) return;
    setClosePromptOpen(false);
  }, [closingBackupBusy]);

  return (
    <Layout>
      <Suspense fallback={<LoadingFallback />}>
        <ModuleRouter />
      </Suspense>
      <CloseBackupModal
        isOpen={closePromptOpen}
        saving={closingBackupBusy}
        onBackupAndClose={handleBackupAndClose}
        onDeclineAndClose={handleDeclineAndClose}
        onCancelStay={handleCancelStay}
      />
    </Layout>
  );
}

function AppWithUpdates() {
  const { setModule } = useApp();
  return (
    <UpdateProvider onNavigateToSupport={() => setModule('support')}>
      <AppContent />
    </UpdateProvider>
  );
}

function AuthGate() {
  const { user, loading, isPasswordRecovery } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="animate-spin w-8 h-8 border-3 border-primary border-t-transparent rounded-full" />
      </div>
    );
  }

  if (!user || isPasswordRecovery) {
    return <Login />;
  }

  return (
    <AppProvider>
      <SyncProvider>
        <LicenseProvider>
          <AppWithUpdates />
        </LicenseProvider>
      </SyncProvider>
    </AppProvider>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AuthGate />
    </AuthProvider>
  );
}
