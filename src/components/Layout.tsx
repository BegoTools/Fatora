import { lazy, Suspense, useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound, RefreshCw } from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { useLicense } from '@/context/LicenseContext';
import { useUpdates } from '@/context/UpdateContext';
import {
  getSyncStatus,
  getLastLocalSaveStatus,
  saveToFile,
  inspectLocalConflictStatus,
  inspectTenantSyncConflict,
  notifyOwnerOfSyncConflict,
  pullLatestFromCloud,
  refreshCleanConflictFromCloud,
  resolveTenantSyncConflict,
  type LocalConflictStatus,
  type SyncStatus,
} from '@/db/fileStore';
import { conflictMessage } from './SyncReview';
import type { SyncConflictSummary } from '@/services/saleReplay';
import type { ModuleId } from '@/types';
import { Toaster } from './ui/sonner';
import { toast } from 'sonner';
import { UpdateModals } from './updates/UpdateModals';
import { Sidebar, MODULE_ORDER } from './layout/Sidebar';
import { TopHeader } from './layout/TopHeader';
import { SyncConflictModal } from './layout/SyncConflictModal';
import { HelpModal } from './layout/HelpModal';
import { applyDocumentDirection, applyTheme, getSavedTheme } from '@/lib/bootstrapTheme';

// The assistant is useful, but it is not needed to draw the shell or the
// first business page. Keep its AI/action dependencies out of the initial
// route and show its floating button as soon as that small chunk is ready.
const AIChat = lazy(() => import('./ai/AIChat').then(module => ({ default: module.AIChat })));

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 0 || !parts[0]) return '?';
  if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export function Layout({ children }: { children: React.ReactNode }) {
  const { state, setModule, dispatch, readOnly, mandatoryUpdateLock, peerSyncAlerts, requestPeerRecheck, dismissPeerSyncAlert } = useApp();
  const { user, logout, currentRole, can } = useAuth();
  const { info: licenseInfo, trialDaysLeft, retrying: retryingLicense = false, retryVerification } = useLicense();
  const retryLicenseFn = typeof retryVerification === 'function' ? retryVerification : null;
  const { availableRelease, recoveryState, openWhatsNew } = useUpdates();
  const { t, i18n } = useTranslation();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(() => getSavedTheme() === 'dark');
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() => getSyncStatus());
  const [syncConflictModalOpen, setSyncConflictModalOpen] = useState(false);
  const [conflictSummary, setConflictSummary] = useState<SyncConflictSummary | null>(null);
  const [localConflictStatus, setLocalConflictStatus] = useState<LocalConflictStatus | null>(null);
  const [refreshReview, setRefreshReview] = useState(0);
  const administrator = user?.role === 'owner' || user?.role === 'admin';
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [refreshingClean, setRefreshingClean] = useState(false);
  const [notifyingOwner, setNotifyingOwner] = useState(false);
  const [storageFailed, setStorageFailed] = useState(() => !getLastLocalSaveStatus().ok);
  const [retrying, setRetrying] = useState(false);
  const [manualPulling, setManualPulling] = useState(false);
  const notifiedUpdateVersionRef = useRef<string | null>(null);

  const isRTL = i18n.language === 'ar';

  const retrySave = async () => {
    setRetrying(true);
    try {
      await saveToFile(state.data, user?.teamId);
      setStorageFailed(!getLastLocalSaveStatus().ok);
    } finally {
      setRetrying(false);
    }
  };

  useEffect(() => {
    const initialStatus = getSyncStatus();
    setSyncStatus(initialStatus);
    const handleSync = () => setSyncStatus(getSyncStatus());
    const handleStorageFailure = () => setStorageFailed(true);

    window.addEventListener('storage-write-error', handleStorageFailure);
    window.addEventListener('sync-status', handleSync);
    window.addEventListener('offline', handleSync);

    return () => {
      window.removeEventListener('storage-write-error', handleStorageFailure);
      window.removeEventListener('sync-status', handleSync);
      window.removeEventListener('offline', handleSync);
    };
  }, [user?.teamId, user?.id]);

  useEffect(() => {
    if (syncStatus === 'conflict') {
      toast.warning(
        isRTL ? 'تعارض مزامنة. الأرصدة مؤقتة لحين المراجعة.' : 'Sync conflict. Balances pending review.',
        { id: 'sync-conflict' },
      );
    } else {
      toast.dismiss('sync-conflict');
    }
  }, [syncStatus, isRTL]);

  useEffect(() => {
    applyDocumentDirection(i18n.language);
  }, [i18n.language]);

  useEffect(() => {
    const mode = getSavedTheme();
    applyTheme(mode, false);
    setDarkMode(mode === 'dark');
  }, []);

  useEffect(() => {
    if (!user) return;
    const current = state.ui.currentModule;
    if (current === 'support') return;
    if (!can(current, 'view')) {
      const first = MODULE_ORDER.find(mod => can(mod, 'view'));
      setModule(first ?? 'support');
    }
  }, [user, state.ui.currentModule, can, setModule]);

  const unreadCount = state.data.notifications.filter(n => !n.isRead).length;
  const visiblePeerAlerts = administrator ? (peerSyncAlerts || []) : [];
  const totalUnreadCount = unreadCount + (availableRelease ? 1 : 0) + (syncStatus === 'conflict' ? 1 : 0) + visiblePeerAlerts.length;

  useEffect(() => {
    if (!availableRelease) return;
    if (notifiedUpdateVersionRef.current === availableRelease.version) return;
    notifiedUpdateVersionRef.current = availableRelease.version;
    const releaseTitle = isRTL ? availableRelease.notes.ar.title : availableRelease.notes.en.title;
    toast.info(
      t('updates.availablePill', { version: `v${availableRelease.version}` }),
      {
        description: releaseTitle,
        duration: 10000,
        action: {
          label: t('updates.updateNow'),
          onClick: () => openWhatsNew(),
        },
      },
    );
  }, [availableRelease, isRTL, openWhatsNew, t]);

  const toggleLanguage = () => {
    const newLang = i18n.language === 'en' ? 'ar' : 'en';
    void i18n.changeLanguage(newLang);
    localStorage.setItem('i18nextLng', newLang);
    applyDocumentDirection(newLang);
  };

  const toggleDarkMode = () => {
    const next = !darkMode;
    setDarkMode(next);
    applyTheme(next ? 'dark' : 'light', true);
  };

  const handleModuleClick = (module: ModuleId) => {
    setModule(module);
    setMobileMenuOpen(false);
  };

  const handleLogout = () => {
    void logout();
  };

  const handleSyncBadgeClick = async () => {
    if (syncStatus === 'conflict') {
      setSyncConflictModalOpen(true);
      return;
    }
    if (manualPulling) return;
    setManualPulling(true);
    setSyncStatus('syncing');
    try {
      const result = await pullLatestFromCloud(user?.teamId);
      if (result.status === 'updated') {
        toast.success(isRTL ? 'تم تحديث البيانات من السحابة بنجاح.' : 'Data updated from cloud.');
      } else if (result.status === 'up_to_date') {
        toast.info(isRTL ? 'بياناتك محدثة بالفعل مع السحابة.' : 'Already up to date with cloud.');
      } else if (result.status === 'conflict') {
        setSyncConflictModalOpen(true);
      } else {
        toast.error(isRTL ? 'تعذّر الاتصال بالسحابة للمزامنة.' : 'Could not reach cloud to sync.');
      }
    } finally {
      setManualPulling(false);
      setSyncStatus(getSyncStatus());
    }
  };

  const handleRetryLicenseVerification = async () => {
    if (!retryLicenseFn || retryingLicense) return;
    const refreshed = await retryLicenseFn();
    if (!refreshed) return;
    if (!refreshed.isReadOnly) {
      toast.success(
        isRTL
          ? 'تم التحقق من الترخيص بنجاح — تم استئناف التعديل والحفظ.'
          : 'License verified — editing and saving resumed.',
      );
    } else if (refreshed.status === 'unverified') {
      toast.error(
        isRTL
          ? 'تعذّر التحقق من الترخيص حالياً. تأكد من الاتصال بالإنترنت أو أعد تسجيل الدخول.'
          : 'Could not verify license yet. Check your internet connection or sign in again.',
      );
    } else {
      toast.warning(
        isRTL
          ? 'انتهت صلاحية الترخيص أو تم إيقافه — أدخل مفتاح التفعيل في الإعدادات.'
          : 'License expired or suspended — enter an activation key in Settings.',
      );
    }
  };

  useEffect(() => {
    if (syncConflictModalOpen) toast.dismiss('sync-conflict');
    if (syncStatus !== 'conflict') {
      setConflictSummary(null);
      setLocalConflictStatus(null);
      return;
    }
    let active = true;
    void inspectLocalConflictStatus().then(status => {
      if (active) setLocalConflictStatus(status);
    });
    if (administrator) {
      void inspectTenantSyncConflict().then(summary => {
        if (active) setConflictSummary(summary);
      });
    } else {
      setConflictSummary(null);
    }
    return () => { active = false; };
  }, [administrator, syncStatus, syncConflictModalOpen, refreshReview, user?.id, user?.teamId]);

  const handleRefreshCleanConflict = async () => {
    if (refreshingClean) return;
    setRefreshingClean(true);
    try {
      const res = await refreshCleanConflictFromCloud();
      setSyncStatus(getSyncStatus());
      if (res.ok && res.healed) {
        setSyncConflictModalOpen(false);
        toast.success(
          isRTL
            ? 'تمت المزامنة من السحابة وتحديث الجهاز بنجاح دون فقدان أي بيانات.'
            : 'Synced from cloud successfully with no local changes lost.',
        );
      } else {
        toast.warning(
          res.hasUnsyncedWork
            ? (isRTL ? 'توجد بيانات محلية غير متزامنة — يلزم مراجعة المالك أو المسؤول.' : 'Unsynced local work detected — administrator review is required.')
            : (isRTL ? 'تعذّر الاتصال بالسحابة للتحقق. حاول مجدداً.' : 'Could not reach cloud to verify. Please retry.'),
        );
        setRefreshReview(n => n + 1);
      }
    } finally {
      setRefreshingClean(false);
    }
  };

  const handleNotifyOwner = async () => {
    if (notifyingOwner) return;
    setNotifyingOwner(true);
    try {
      const sent = await notifyOwnerOfSyncConflict();
      if (sent) {
        toast.success(
          isRTL
            ? 'تم إرسال إشعار بحالة التعارض إلى جهاز المالك / المسؤول.'
            : 'Sync conflict alert sent to the owner / administrator.',
        );
      } else {
        toast.error(isRTL ? 'تعذر إرسال الإشعار حالياً.' : 'Could not send alert right now.');
      }
    } finally {
      setNotifyingOwner(false);
    }
  };

  const handleRecheckConflict = async () => {
    const cleanCheck = await refreshCleanConflictFromCloud().catch(() => null);
    if (cleanCheck?.ok && cleanCheck.healed) {
      setSyncConflictModalOpen(false);
      setSyncStatus(getSyncStatus());
      toast.success(
        isRTL
          ? 'تم فحص المزامنة وتحديث الجهاز تلقائياً بنجاح.'
          : 'Sync rechecked and updated from cloud automatically.',
      );
      return;
    }
    setConflictSummary(null);
    setRefreshReview(n => n + 1);
  };

  const handleResolveConflict = async (strategy: 'accept_cloud' | 'keep_local' | 'merge_local_sales', note: string) => {
    if (!conflictSummary || resolvingConflict) return;
    setResolvingConflict(true);
    try {
      const res = await resolveTenantSyncConflict(strategy, conflictSummary, note);
      if (res.ok) {
        setSyncConflictModalOpen(false);
        setSyncStatus(getSyncStatus());
        if (strategy === 'merge_local_sales') {
          toast.success(
            isRTL
              ? `تمت إعادة ترحيل ${res.mergedCount ?? 0} عملية محلية فوق بيانات السحابة بأرقام متسلسلة جديدة.`
              : `Re-posted ${res.mergedCount ?? 0} local transaction(s) onto cloud data with new sequential numbers.`,
          );
        } else {
          toast.success(
            strategy === 'accept_cloud'
              ? (isRTL ? 'تم اعتماد بيانات السحابة وتحديث الجهاز بنجاح.' : 'Cloud data applied to this device.')
              : (isRTL ? 'تم إرسال بيانات هذا الجهاز إلى السحابة بنجاح.' : 'Local device data pushed to cloud.'),
          );
        }
      } else {
        toast.error(isRTL ? 'لم يتم تأكيد الحل. راجع الاتصال ومساحة النسخ وأعد الفحص.' : 'Resolution unconfirmed. Check connectivity and storage, then review again.');
        setConflictSummary(null);
        setRefreshReview(n => n + 1);
      }
    } finally {
      setResolvingConflict(false);
    }
  };

  const displayName = user?.name || '';
  const userInitials = getInitials(displayName);
  const roleLabel = user?.role === 'owner'
    ? (isRTL ? 'المالك' : 'Owner')
    : currentRole
      ? (isRTL ? currentRole.nameAr : currentRole.name)
      : (user?.role ?? '');
  const visibleModules = MODULE_ORDER.filter(mod => can(mod, 'view'));
  const canCreateSale = can('sales', 'view') && can('sales', 'create');
  const company = state.data.company;
  const companyName = isRTL ? (company.nameAr || company.name) : (company.name || company.nameAr);

  const branches = state.data.branches || [];
  const activeBranch = branches.find(b => b.id === state.data.activeBranchId) || branches.find(b => b.isActive) || branches[0];
  const activeBranchLabel = activeBranch
    ? (isRTL ? (activeBranch.nameAr || activeBranch.name) : (activeBranch.name || activeBranch.nameAr))
    : t('app.mainBranch');

  const conflictAlertText = conflictMessage(conflictSummary, isRTL, state.data.warehouses);
  const syncTitle = syncStatus === 'conflict'
    ? conflictAlertText
    : (isRTL ? 'انقر لتحديث البيانات من السحابة' : 'Click to sync with cloud');
  const syncLabel = syncStatus === 'syncing'
    ? (isRTL ? 'جاري المزامنة...' : 'Syncing...')
    : syncStatus === 'success'
      ? (administrator ? (isRTL ? 'متزامن' : 'Synced') : (isRTL ? 'متزامن حسب الصلاحيات' : 'Synced within access'))
      : syncStatus === 'conflict'
        ? (isRTL ? 'تعارض مزامنة — انقر للحل' : 'Sync Conflict — Resolve')
        : syncStatus === 'error'
          ? (isRTL ? 'خطأ في المزامنة' : 'Sync Error')
          : (isRTL ? 'غير متصل' : 'Offline');

  const handleNewSale = () => {
    if (state.ui.currentModule === 'sales') window.dispatchEvent(new Event('pos-open-terminal'));
    else setModule('sales');
    setMobileMenuOpen(false);
  };

  const supportAlertDot = Boolean(
    availableRelease || recoveryState.status === 'install_incomplete' || recoveryState.status === 'first_run_failed',
  );

  return (
    <div className="min-h-screen bg-background text-foreground">
      <Sidebar
        isRTL={isRTL}
        darkMode={darkMode}
        sidebarCollapsed={sidebarCollapsed}
        mobileMenuOpen={mobileMenuOpen}
        currentModule={state.ui.currentModule}
        visibleModules={visibleModules}
        canCreateSale={canCreateSale}
        companyName={companyName}
        companyLogo={company.logo}
        branchCount={branches.length}
        activeBranchLabel={activeBranchLabel}
        displayName={displayName}
        userInitials={userInitials}
        roleLabel={roleLabel}
        supportAlertDot={supportAlertDot}
        onToggleCollapse={() => setSidebarCollapsed(prev => !prev)}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onSelectModule={handleModuleClick}
        onNewSale={handleNewSale}
        onToggleLanguage={toggleLanguage}
        onToggleDarkMode={toggleDarkMode}
        onLogout={handleLogout}
      />

      <div className={`transition-all duration-200 ${sidebarCollapsed ? 'md:ms-[72px]' : 'md:ms-64'}`}>
        <TopHeader
          isRTL={isRTL}
          currentModule={state.ui.currentModule}
          sidebarCollapsed={sidebarCollapsed}
          canCreateSale={canCreateSale}
          canViewSettings={can('settings', 'view')}
          visibleModules={visibleModules}
          licenseInfo={licenseInfo}
          trialDaysLeft={trialDaysLeft}
          retryingLicense={retryingLicense}
          availableRelease={availableRelease}
          syncStatus={syncStatus}
          manualPulling={manualPulling}
          syncTitle={syncTitle}
          syncLabel={syncLabel}
          conflictAlertText={conflictAlertText}
          peerSyncAlerts={visiblePeerAlerts}
          notifications={state.data.notifications}
          totalUnreadCount={totalUnreadCount}
          displayName={displayName}
          userEmail={user?.email}
          userInitials={userInitials}
          roleLabel={roleLabel}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onNavigateModule={handleModuleClick}
          onRetryLicense={retryLicenseFn ? () => void handleRetryLicenseVerification() : undefined}
          onOpenWhatsNew={openWhatsNew}
          onSyncClick={() => void handleSyncBadgeClick()}
          onOpenConflictModal={() => setSyncConflictModalOpen(true)}
          onRequestPeerRecheck={administrator ? requestPeerRecheck : undefined}
          onDismissPeerAlert={administrator ? dismissPeerSyncAlert : undefined}
          onOpenHelp={() => setHelpOpen(true)}
          onMarkNotificationRead={id => dispatch({ type: 'MARK_NOTIFICATION_READ', payload: id })}
          onNewSale={handleNewSale}
          onLogout={handleLogout}
        />

        <main className="p-4 md:p-6 pb-20 min-h-[calc(100vh-64px)]">
          {licenseInfo && (licenseInfo.status === 'expired' || licenseInfo.isReadOnly) && (
            <div className="mb-4 p-3 rounded-xl border border-destructive/40 bg-destructive/10 text-destructive flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 text-sm font-medium">
                <KeyRound size={16} className="shrink-0" />
                <span>
                  {licenseInfo.status === 'unverified'
                    ? (isRTL ? 'تعذّر التحقق من فترة تجربة الشركة. اتصل بالإنترنت لاستئناف التعديل أو أدخل مفتاح التفعيل.' : 'Could not verify the company trial. Reconnect or enter a license key to resume editing.')
                    : isRTL
                    ? 'انتهت الفترة التجريبية — التطبيق في وضع القراءة فقط. أدخل مفتاح التفعيل في الإعدادات للاستمرار في تعديل وحفظ العمليات.'
                    : 'Trial expired — the app is in read-only mode. Enter a license key in Settings to resume editing and saving transactions.'}
                </span>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {retryLicenseFn && (
                  <button
                    type="button"
                    data-license-retry-banner
                    disabled={retryingLicense}
                    onClick={() => void handleRetryLicenseVerification()}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-[8px] border border-destructive/40 bg-card text-destructive text-xs font-semibold hover:bg-destructive/10 disabled:opacity-60 transition-colors"
                  >
                    <RefreshCw size={13} className={retryingLicense ? 'animate-spin' : ''} />
                    <span>
                      {retryingLicense
                        ? (isRTL ? 'جاري التحقق...' : 'Verifying...')
                        : (isRTL ? 'إعادة التحقق' : 'Retry Verification')}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setModule(can('settings', 'view') ? 'settings' : 'support')}
                  className="h-8 px-3 rounded-[8px] bg-destructive text-destructive-foreground text-xs font-semibold hover:opacity-90 transition-opacity"
                >
                  {can('settings', 'view') ? (isRTL ? 'تفعيل الترخيص' : 'Activate License') : t('nav.support')}
                </button>
              </div>
            </div>
          )}

          {storageFailed && (
            <div
              role="alert"
              className="sticky top-2 z-30 mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive bg-card p-4 text-sm text-destructive shadow-md"
            >
              <span>
                {isRTL
                  ? 'تعذر الحفظ على الجهاز. لا تكرر العملية أو تغلق التطبيق. راجع المساحة المتاحة ثم أعد الحفظ.'
                  : 'Local save failed. Do not repeat the transaction or close the app. Check free space and retry saving.'}
              </span>
              <button
                type="button"
                disabled={retrying}
                onClick={retrySave}
                className="h-9 rounded-[10px] bg-destructive px-4 font-semibold text-destructive-foreground hover:opacity-90 disabled:opacity-50"
              >
                {isRTL ? 'إعادة الحفظ' : 'Retry save'}
              </button>
            </div>
          )}

          <UpdateModals currentModule={state.ui.currentModule} />
          {children}
        </main>
      </div>

      <Suspense fallback={null}>
        <AIChat />
      </Suspense>

      <SyncConflictModal
        open={syncConflictModalOpen}
        isRTL={isRTL}
        administrator={administrator}
        resolving={resolvingConflict}
        busy={readOnly || mandatoryUpdateLock}
        conflictSummary={conflictSummary}
        localConflictStatus={localConflictStatus}
        refreshingClean={refreshingClean}
        notifyingOwner={notifyingOwner}
        warehouses={state.data.warehouses}
        onClose={() => setSyncConflictModalOpen(false)}
        onResolve={(strategy, reason) => void handleResolveConflict(strategy, reason)}
        onRecheck={() => void handleRecheckConflict()}
        onRefreshCleanFromCloud={() => void handleRefreshCleanConflict()}
        onNotifyOwner={() => void handleNotifyOwner()}
      />

      <HelpModal
        open={helpOpen}
        isRTL={isRTL}
        administrator={administrator}
        onClose={() => setHelpOpen(false)}
      />

      <Toaster position={isRTL ? 'bottom-left' : 'bottom-right'} richColors closeButton />
    </div>
  );
}
