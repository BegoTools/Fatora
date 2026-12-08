import { lazy, Suspense, useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  LayoutDashboard, Package, ShoppingCart, Receipt, Landmark,
  BarChart3, Users, Settings, ChevronLeft, ChevronRight, Bell,
  Search, Menu, X, LogOut, Globe, Moon, Sun, HelpCircle,
  UserSquare2, RotateCcw, ArrowLeftRight, PlusCircle, Wallet,
  LifeBuoy, Download, KeyRound, AlertTriangle, RefreshCw
} from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { useLicense } from '@/context/LicenseContext';
import { useUpdates } from '@/context/UpdateContext';
import {
  getSyncStatus,
  inspectTenantSyncConflict,
  pullLatestFromCloud,
  resolveTenantSyncConflict,
  type SyncStatus,
} from '@/db/fileStore';
import type { SyncConflictSummary } from '@/services/saleReplay';
import type { ModuleId } from '@/types';
import { Toaster } from './ui/sonner';
import { toast } from 'sonner';
import { FocusTrap } from './ui/FocusTrap';
import { UpdateModals } from './updates/UpdateModals';

// The assistant is useful, but it is not needed to draw the shell or the
// first business page.  Keep its AI/action dependencies out of the initial
// route and show its floating button as soon as that small chunk is ready.
const AIChat = lazy(() => import('./ai/AIChat').then(module => ({ default: module.AIChat })));

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 0 || !parts[0]) return '?';
  if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

const moduleIcons: Record<ModuleId, React.ReactNode> = {
  dashboard: <LayoutDashboard size={20} />,
  inventory: <Package size={20} />,
  sales: <ShoppingCart size={20} />,
  customers: <UserSquare2 size={20} />,
  returns: <RotateCcw size={20} />,
  exchange: <ArrowLeftRight size={20} />,
  purchases: <Receipt size={20} />,
  expenses: <Wallet size={20} />,
  treasury: <Landmark size={20} />,
  reports: <BarChart3 size={20} />,
  hr: <Users size={20} />,
  settings: <Settings size={20} />,
  support: <LifeBuoy size={20} />,
};

const moduleOrder: Exclude<ModuleId, 'support'>[] = [
  'dashboard', 'customers', 'inventory', 'purchases', 'sales', 'returns', 'exchange',
  'expenses', 'treasury', 'reports', 'hr', 'settings',
];

export function Layout({ children }: { children: React.ReactNode }) {
  const { state, setModule, dispatch } = useApp();
  const { user, logout, currentRole, can } = useAuth();
  const { info: licenseInfo, trialDaysLeft } = useLicense();
  const { availableRelease, recoveryState, openWhatsNew } = useUpdates();
  const { t, i18n } = useTranslation();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [allNotifications, setAllNotifications] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [darkMode, setDarkMode] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() => getSyncStatus());
  const [syncConflictModalOpen, setSyncConflictModalOpen] = useState(false);
  const [conflictSummary, setConflictSummary] = useState<SyncConflictSummary | null>(null);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [manualPulling, setManualPulling] = useState(false);
  const notificationsRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);
  const notifiedUpdateVersionRef = useRef<string | null>(null);

  const isRTL = i18n.language === 'ar';

  useEffect(() => {
    const initialStatus = getSyncStatus();
    setSyncStatus(initialStatus);
    if (initialStatus === 'conflict') {
      toast.error(isRTL ? 'تعارض في المزامنة: توجد بيانات مختلفة على السحابة. انقر على شارة المزامنة للحل.' : 'Sync conflict: cloud data differs from this device. Click the sync badge to resolve.');
    }

    const handleSync = (event: Event) => {
      const status = (event as CustomEvent<SyncStatus>).detail;
      if (status === 'success' || status === 'syncing' || status === 'error' || status === 'offline' || status === 'conflict') {
        setSyncStatus(status);
        if (status === 'conflict') {
          toast.error(isRTL ? 'تعارض في المزامنة: تم تحديث البيانات على جهاز آخر. انقر على شارة المزامنة للحل.' : 'Sync conflict: newer data exists on another device. Click the sync badge to resolve.');
        }
      }
    };
    const handleOnline = () => {
      setSyncStatus('syncing');
      void pullLatestFromCloud();
    };
    const handleOffline = () => setSyncStatus('offline');
    
    window.addEventListener('sync-status', handleSync);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    
    if (!navigator.onLine) {
      setSyncStatus('offline');
    }
    
    return () => {
      window.removeEventListener('sync-status', handleSync);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [isRTL]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (notificationsRef.current && !notificationsRef.current.contains(e.target as Node)) {
        setNotificationsOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setProfileOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    document.documentElement.dir = isRTL ? 'rtl' : 'ltr';
    document.documentElement.lang = i18n.language;
  }, [isRTL, i18n.language]);

  useEffect(() => {
    const saved = localStorage.getItem('theme');
    if (saved === 'dark' || (!saved && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
      document.documentElement.classList.add('dark');
      setDarkMode(true);
    } else {
      document.documentElement.classList.remove('dark');
      setDarkMode(false);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    const current = state.ui.currentModule;
    if (current === 'support') return;
    if (!can(current, 'view')) {
      const first = moduleOrder.find(mod => can(mod, 'view'));
      if (first && first !== current) setModule(first);
    }
  }, [user, state.ui.currentModule, can, setModule]);

  const unreadCount = state.data.notifications.filter(n => !n.isRead).length;
  const totalUnreadCount = unreadCount + (availableRelease ? 1 : 0);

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
    i18n.changeLanguage(newLang);
    localStorage.setItem('i18nextLng', newLang);
  };

  const toggleDarkMode = () => {
    const isDark = !darkMode;
    setDarkMode(isDark);
    if (isDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    localStorage.setItem('theme', isDark ? 'dark' : 'light');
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

  useEffect(() => {
    if (!syncConflictModalOpen) {
      setConflictSummary(null);
      return;
    }
    let active = true;
    void inspectTenantSyncConflict().then(summary => {
      if (active) setConflictSummary(summary);
    });
    return () => { active = false; };
  }, [syncConflictModalOpen]);

  const handleResolveConflict = async (strategy: 'accept_cloud' | 'keep_local' | 'merge_local_sales') => {
    if (resolvingConflict) return;
    setResolvingConflict(true);
    try {
      const res = await resolveTenantSyncConflict(strategy);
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
        toast.error(res.error || (isRTL ? 'تعذّر حل تعارض المزامنة.' : 'Failed to resolve sync conflict.'));
      }
    } finally {
      setResolvingConflict(false);
    }
  };

  const displayName = user?.name || '';
  const roleLabel = currentRole ? (isRTL ? currentRole.nameAr : currentRole.name) : (user?.role ?? '');
  const visibleModules = moduleOrder.filter(mod => can(mod, 'view'));
  const company = state.data.company;
  const companyName = isRTL ? (company.nameAr || company.name) : (company.name || company.nameAr);
  const handleNewSale = () => { setModule('sales'); setMobileMenuOpen(false); };

  return (
    <>
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 bg-black/40 z-40 md:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      <aside
        className={`fixed top-0 ${isRTL ? 'right-0' : 'left-0'} h-screen bg-tertiary text-tertiary-foreground z-50 transition-all duration-300 flex flex-col overflow-y-auto custom-scrollbar
          ${sidebarCollapsed ? 'w-[72px]' : 'w-[280px]'}
          ${mobileMenuOpen ? 'translate-x-0' : ''}
          ${isRTL && !mobileMenuOpen ? 'translate-x-full md:translate-x-0' : ''}
          ${!isRTL && !mobileMenuOpen ? '-translate-x-full md:translate-x-0' : ''}
        `}
      >
        <div className={`h-16 shrink-0 flex items-center border-b border-tertiary-foreground/10 ${sidebarCollapsed ? 'justify-center px-2' : 'px-5'} ${isRTL ? 'flex-row-reverse' : ''}`}>
          {sidebarCollapsed ? (
            <div className="w-9 h-9 bg-white rounded-lg flex items-center justify-center overflow-hidden">
              {company.logo ? (
                <img src={company.logo} alt={company.name || 'Company Logo'} className="w-full h-full object-contain" />
              ) : (
                <span className="text-tertiary font-bold text-sm">{companyName.charAt(0)}</span>
              )}
            </div>
          ) : (
            <div className={`flex items-center gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
              <div className="w-10 h-10 bg-white rounded-lg flex items-center justify-center overflow-hidden p-1">
                {company.logo ? (
                  <img src={company.logo} alt={company.name || 'Company Logo'} className="w-full h-full object-contain" />
                ) : (
                  <span className="text-tertiary font-bold text-base">{companyName.charAt(0)}</span>
                )}
              </div>
              <div className="min-w-0">
                <h1 className="font-bold text-tertiary-foreground text-sm leading-tight truncate">{companyName}</h1>
                <p className="text-[10px] text-tertiary-foreground/70 truncate">{t('app.tagline')}</p>
              </div>
            </div>
          )}
          <button
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            className="hidden md:flex ml-auto text-tertiary-foreground/70 hover:text-tertiary-foreground transition-colors"
          >
            {sidebarCollapsed
              ? (isRTL ? <ChevronLeft size={16} /> : <ChevronRight size={16} />)
              : (isRTL ? <ChevronRight size={16} /> : <ChevronLeft size={16} />)
            }
          </button>
          <button
            onClick={() => setMobileMenuOpen(false)}
            className="md:hidden absolute top-4 text-tertiary-foreground/70"
            style={{ [isRTL ? 'left' : 'right']: '1rem' }}
          >
            <X size={20} />
          </button>
        </div>

        {!sidebarCollapsed && (
          <div className="px-4 pt-4">
            <button
              onClick={handleNewSale}
              className="w-full bg-success text-success-foreground py-3 rounded-xl flex items-center justify-center gap-2 hover:brightness-110 transition-all font-semibold text-sm"
            >
              <PlusCircle size={18} />
              {t('sales.newSale')}
            </button>
          </div>
        )}

        <nav className="flex-1 min-h-0 py-4 px-3 space-y-1 overflow-y-auto custom-scrollbar">
          {!sidebarCollapsed && (
            <p className="px-3 mb-2 text-[10px] font-semibold text-tertiary-foreground/50 uppercase tracking-wider">
              {t('nav.modules')}
            </p>
          )}

          {visibleModules.map((mod) => {
            const isActive = state.ui.currentModule === mod;
            return (
              <button
                key={mod}
                onClick={() => handleModuleClick(mod)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 group relative
                  ${isActive
                    ? 'bg-tertiary-container text-tertiary-on-container font-semibold'
                    : 'text-tertiary-foreground/80 hover:bg-tertiary-container/50 hover:text-tertiary-foreground'
                  }
                  ${sidebarCollapsed ? 'justify-center' : ''}
                  ${isRTL ? 'flex-row-reverse' : ''}
                `}
                title={sidebarCollapsed ? t(`nav.${mod}`) : undefined}
              >
                <span className={isActive ? 'text-tertiary-on-container' : 'text-tertiary-foreground/70 group-hover:text-tertiary-foreground'}>
                  {moduleIcons[mod]}
                </span>
                {!sidebarCollapsed && (
                  <span className="text-sm">{t(`nav.${mod}`)}</span>
                )}
                {sidebarCollapsed && (
                  <span className={`absolute ${isRTL ? 'right-full mr-2' : 'left-full ml-2'} px-2 py-1 bg-foreground text-background text-xs rounded opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap pointer-events-none z-50`}>
                    {t(`nav.${mod}`)}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="shrink-0 p-3 border-t border-tertiary-foreground/10 space-y-1">
          {!sidebarCollapsed && (
            <p className="px-3 mb-2 text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
              {t('nav.system')}
            </p>
          )}
          <button
            onClick={() => handleModuleClick('support')}
            title={sidebarCollapsed ? t('nav.support') : undefined}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition-colors relative ${
              state.ui.currentModule === 'support'
                ? 'bg-tertiary-container text-tertiary-on-container font-semibold'
                : 'text-tertiary-foreground/80 hover:bg-tertiary-container/50'
            } ${sidebarCollapsed ? 'justify-center' : ''} ${isRTL ? 'flex-row-reverse' : ''}`}
          >
            <LifeBuoy size={18} />
            {!sidebarCollapsed && <span className="text-sm">{t('nav.support')}</span>}
            {(availableRelease || recoveryState.status === 'install_incomplete' || recoveryState.status === 'first_run_failed') && (
              <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
            )}
          </button>
          <button
            onClick={toggleLanguage}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-tertiary-foreground/80 hover:bg-tertiary-container/50 transition-colors ${sidebarCollapsed ? 'justify-center' : ''} ${isRTL ? 'flex-row-reverse' : ''}`}
            aria-label={sidebarCollapsed ? t('common.language') : undefined}
          >
            <Globe size={18} />
            {!sidebarCollapsed && <span className="text-sm">{isRTL ? 'English' : 'العربية'}</span>}
          </button>
          <button
            onClick={toggleDarkMode}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-tertiary-foreground/80 hover:bg-tertiary-container/50 transition-colors ${sidebarCollapsed ? 'justify-center' : ''} ${isRTL ? 'flex-row-reverse' : ''}`}
          >
            {darkMode ? <Sun size={18} /> : <Moon size={18} />}
            {!sidebarCollapsed && <span className="text-sm">{darkMode ? 'Light' : 'Dark'}</span>}
          </button>
          <button
            onClick={handleLogout}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-tertiary-foreground/80 hover:bg-error-container hover:text-on-error-container transition-colors ${sidebarCollapsed ? 'justify-center' : ''} ${isRTL ? 'flex-row-reverse' : ''}`}
          >
            <LogOut size={18} />
            {!sidebarCollapsed && <span className="text-sm">{t('nav.logout')}</span>}
          </button>
        </div>
      </aside>

      <div className={`transition-all duration-300 ${
        sidebarCollapsed 
          ? (isRTL ? 'md:mr-[72px] md:ml-0' : 'md:ml-[72px] md:mr-0')
          : (isRTL ? 'md:mr-[280px] md:ml-0' : 'md:ml-[280px] md:mr-0')
      }`}>
        <header className="sticky top-0 z-30 bg-background/80 backdrop-blur-md border-b border-border">
          <div className="h-16 px-4 md:px-6 flex items-center justify-between">
            <div className={`flex items-center gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
              <button
                onClick={() => setMobileMenuOpen(true)}
                className="md:hidden p-2 rounded-lg hover:bg-accent text-muted-foreground"
              >
                <Menu size={20} />
              </button>
              <div>
                <h2 className="text-lg font-semibold text-primary">
                  {t(`${state.ui.currentModule}.title`)}
                </h2>
                <p className="text-xs text-muted-foreground hidden sm:block">
                  {t(`${state.ui.currentModule}.subtitle`)}
                </p>
              </div>
            </div>

            <div className={`flex items-center gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
              {licenseInfo && licenseInfo.status !== 'active' && (
                <button
                  type="button"
                  onClick={() => setModule('settings')}
                  className={`hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                    licenseInfo.status === 'expired' || licenseInfo.isReadOnly
                      ? 'bg-destructive/15 text-destructive hover:bg-destructive/25'
                      : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 hover:bg-amber-500/25'
                  }`}
                >
                  <KeyRound size={13} />
                  <span>
                    {licenseInfo.status === 'expired' || licenseInfo.isReadOnly
                      ? (isRTL ? 'منتهي — فعّل الآن' : 'Expired — Activate')
                      : (isRTL ? `تجريبي: ${trialDaysLeft} يوم` : `Trial: ${trialDaysLeft}d left`)}
                  </span>
                </button>
              )}
              {availableRelease && (
                <button
                  type="button"
                  onClick={openWhatsNew}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-primary/15 text-primary border border-primary/30 hover:bg-primary/25 transition-colors text-xs font-medium"
                >
                  <Download size={13} />
                  <span>{t('updates.availablePill', { version: `v${availableRelease.version}` })}</span>
                </button>
              )}
              {/* Sync Status Indicator */}
              <button
                type="button"
                onClick={() => void handleSyncBadgeClick()}
                disabled={manualPulling}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full transition-colors cursor-pointer ${
                  syncStatus === 'conflict'
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 hover:bg-amber-500/25 border border-amber-500/40'
                    : 'bg-muted hover:bg-accent'
                }`}
                title={
                  syncStatus === 'conflict'
                    ? (isRTL ? 'انقر لحل تعارض المزامنة' : 'Click to resolve sync conflict')
                    : (isRTL ? 'انقر لتحديث البيانات من السحابة' : 'Click to sync with cloud')
                }
              >
                {syncStatus === 'syncing' && <span className="flex h-2 w-2 rounded-full bg-blue-500 animate-pulse"></span>}
                {syncStatus === 'success' && <span className="flex h-2 w-2 rounded-full bg-emerald-500"></span>}
                {syncStatus === 'error' && <span className="flex h-2 w-2 rounded-full bg-red-500"></span>}
                {syncStatus === 'conflict' && <span className="flex h-2 w-2 rounded-full bg-amber-500 animate-pulse"></span>}
                {syncStatus === 'offline' && <span className="flex h-2 w-2 rounded-full bg-gray-400"></span>}
                <span className={`text-[10px] font-medium ${
                  syncStatus === 'conflict'
                    ? 'text-amber-800 dark:text-amber-200 font-semibold'
                    : 'text-muted-foreground hidden sm:block'
                }`}>
                  {syncStatus === 'syncing' ? (isRTL ? 'جاري المزامنة...' : 'Syncing...') :
                   syncStatus === 'success' ? (isRTL ? 'متزامن' : 'Synced') :
                   syncStatus === 'conflict' ? (isRTL ? 'تعارض مزامنة — انقر للحل' : 'Sync Conflict — Resolve') :
                   syncStatus === 'error' ? (isRTL ? 'خطأ في المزامنة' : 'Sync Error') :
                   (isRTL ? 'غير متصل' : 'Offline')}
                </span>
              </button>
              <div className="relative">
                <button
                  onClick={() => setSearchOpen(!searchOpen)}
                  className="p-2 rounded-lg hover:bg-accent text-muted-foreground transition-colors relative"
                >
                  <Search size={20} />
                </button>
                {searchOpen && (
                  <div className={`absolute ${isRTL ? 'left-0' : 'right-0'} top-full mt-2 w-72 bg-card rounded-xl shadow-lg border border-border p-3 z-50`}>
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={t('common.search')}
                      className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent"
                      autoFocus
                    />
                    <div className="mt-2 max-h-60 overflow-y-auto">
                      {visibleModules.filter(mod => t(`nav.${mod}`).toLowerCase().includes(searchQuery.trim().toLowerCase())).map(mod => <button key={mod} className="block w-full text-start rounded p-2 text-sm hover:bg-accent" onClick={() => { handleModuleClick(mod); setSearchOpen(false); setSearchQuery(''); }}>{t(`nav.${mod}`)}</button>)}
                      {visibleModules.every(mod => !t(`nav.${mod}`).toLowerCase().includes(searchQuery.trim().toLowerCase())) && <p className="text-sm p-2">{isRTL ? 'لا توجد أقسام مطابقة' : 'No matching sections'}</p>}
                    </div>
                  </div>
                )}
              </div>

              <button onClick={() => setHelpOpen(true)} aria-label={isRTL ? 'المساعدة' : 'Help'} className="hidden sm:flex p-2 rounded-lg hover:bg-accent text-muted-foreground transition-colors">
                <HelpCircle size={20} />
              </button>

              <div className="relative" ref={notificationsRef}>
                <button
                  onClick={() => setNotificationsOpen(!notificationsOpen)}
                  className="p-2 rounded-lg hover:bg-accent text-muted-foreground transition-colors relative"
                >
                  <Bell size={20} />
                  {totalUnreadCount > 0 && (
                    <span className="absolute top-1 right-1 w-4 h-4 bg-destructive rounded-full flex items-center justify-center">
                      <span className="text-[10px] text-destructive-foreground font-bold">{totalUnreadCount > 9 ? '9+' : totalUnreadCount}</span>
                    </span>
                  )}
                </button>

                {notificationsOpen && (
                  <div className={`absolute ${isRTL ? 'left-0' : 'right-0'} top-full mt-2 w-80 bg-card rounded-xl shadow-lg border border-border z-50 overflow-hidden`}>
                    <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                      <h3 className="font-semibold text-sm text-foreground">{t('dashboard.alerts.title')}</h3>
                      <span className="text-xs text-muted-foreground">{totalUnreadCount} {t('common.new')}</span>
                    </div>
                    <div className="max-h-72 overflow-y-auto">
                      {availableRelease && (
                        <div
                          onClick={() => {
                            setNotificationsOpen(false);
                            openWhatsNew();
                          }}
                          role="button"
                          tabIndex={0}
                          onKeyDown={e => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              setNotificationsOpen(false);
                              openWhatsNew();
                            }
                          }}
                          className="px-4 py-3 border-b border-border bg-primary/10 hover:bg-primary/15 cursor-pointer transition-colors"
                        >
                          <div className={`flex items-start gap-2.5 ${isRTL ? 'flex-row-reverse text-right' : ''}`}>
                            <Download size={16} className="text-primary shrink-0 mt-0.5" />
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-semibold text-primary truncate">
                                {t('updates.availablePill', { version: `v${availableRelease.version}` })}
                              </p>
                              <p className="text-xs text-muted-foreground line-clamp-2 mt-0.5">
                                {isRTL ? availableRelease.notes.ar.title : availableRelease.notes.en.title}
                              </p>
                              <span className="inline-block mt-1.5 text-[11px] font-semibold text-primary underline">
                                {t('updates.updateNow')}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                      {state.data.notifications.length === 0 && !availableRelease ? (
                        <p className="p-4 text-sm text-muted-foreground text-center">{t('notifications.empty')}</p>
                      ) : (
                        state.data.notifications.slice(0, allNotifications ? undefined : 5).map(notif => (
                          <div
                            key={notif.id}
                            onClick={() => dispatch({ type: 'MARK_NOTIFICATION_READ', payload: notif.id })}
                            role="button" tabIndex={0}
                            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') dispatch({ type: 'MARK_NOTIFICATION_READ', payload: notif.id }); }}
                            className={`px-4 py-3 border-b border-border hover:bg-accent cursor-pointer transition-colors ${!notif.isRead ? 'bg-primary/5' : ''}`}
                          >
                            <div className="flex items-start gap-2">
                              <div className={`w-2 h-2 rounded-full mt-1.5 flex-shrink-0 ${
                                notif.type === 'error' ? 'bg-red-500 dark:bg-red-400' :
                                notif.type === 'warning' ? 'bg-amber-500 dark:bg-amber-400' :
                                notif.type === 'success' ? 'bg-emerald-500 dark:bg-emerald-400' : 'bg-primary'
                              }`} />
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium text-foreground truncate">
                                  {isRTL ? notif.titleAr : notif.title}
                                </p>
                                <p className="text-xs text-muted-foreground line-clamp-2">
                                  {isRTL ? notif.messageAr : notif.message}
                                </p>
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                    <div className="px-4 py-2 border-t border-border text-center">
                      <button onClick={() => setAllNotifications(!allNotifications)} className="text-xs text-primary font-medium hover:underline">
                        {allNotifications ? (isRTL ? 'عرض أقل' : 'Show less') : t('dashboard.alerts.viewAll')}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="relative" ref={profileRef}>
                <button
                  onClick={() => setProfileOpen(!profileOpen)}
                  className={`flex items-center gap-2 pl-2 pr-3 py-1.5 rounded-lg hover:bg-accent transition-colors ${isRTL ? 'flex-row-reverse pl-3 pr-2' : ''}`}
                >
                  <div className="w-8 h-8 rounded-full bg-primary flex items-center justify-center">
                    <span className="text-primary-foreground text-xs font-bold">{getInitials(displayName)}</span>
                  </div>
                  <div className={`hidden md:block ${isRTL ? 'text-right' : 'text-left'}`}>
                    <p className="text-sm font-medium text-foreground leading-tight">{displayName}</p>
                    <p className="text-[10px] text-muted-foreground">{roleLabel}</p>
                  </div>
                </button>

                {profileOpen && (
                  <div className={`absolute ${isRTL ? 'left-0' : 'right-0'} top-full mt-2 w-56 bg-card rounded-xl shadow-lg border border-border z-50 overflow-hidden`}>
                    <div className="px-4 py-3 border-b border-border">
                      <p className="text-sm font-semibold text-foreground">{displayName}</p>
                      <p className="text-xs text-muted-foreground">{user?.email}</p>
                    </div>
                    <div className="py-1">
                      <button
                        onClick={() => { setModule('settings'); setProfileOpen(false); }}
                        className={`w-full px-4 py-2 text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors flex items-center gap-2 ${isRTL ? 'flex-row-reverse text-right' : 'text-left'}`}
                      >
                        <Settings size={14} /> {t('nav.settings')}
                      </button>
                      <button
                        onClick={handleLogout}
                        className={`w-full px-4 py-2 text-sm text-destructive hover:bg-destructive/10 transition-colors flex items-center gap-2 ${isRTL ? 'flex-row-reverse text-right' : 'text-left'}`}
                      >
                        <LogOut size={14} /> {t('nav.logout')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>

        <main className="p-4 md:p-6 min-h-[calc(100vh-64px)]">
          {licenseInfo && (licenseInfo.status === 'expired' || licenseInfo.isReadOnly) && (
            <div className={`mb-4 p-3 rounded-xl border border-destructive/40 bg-destructive/10 text-destructive flex items-center justify-between gap-3 flex-wrap ${isRTL ? 'flex-row-reverse' : ''}`}>
              <div className="flex items-center gap-2 text-sm font-medium">
                <KeyRound size={16} />
                <span>
                  {isRTL
                    ? 'انتهت الفترة التجريبية — التطبيق في وضع القراءة فقط. أدخل مفتاح التفعيل في الإعدادات للاستمرار في تعديل وحفظ العمليات.'
                    : 'Trial expired — the app is in read-only mode. Enter a license key in Settings to resume editing and saving transactions.'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setModule('settings')}
                className="px-3 py-1.5 rounded-lg bg-destructive text-destructive-foreground text-xs font-bold hover:opacity-90 transition"
              >
                {isRTL ? 'تفعيل الترخيص' : 'Activate License'}
              </button>
            </div>
          )}
          <UpdateModals currentModule={state.ui.currentModule} />
          {children}
        </main>
      </div>

      <Suspense fallback={null}><AIChat /></Suspense>
      {syncConflictModalOpen && (
        <FocusTrap>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={isRTL ? 'حل تعارض المزامنة' : 'Resolve Sync Conflict'}
            className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
            onKeyDown={e => { if (e.key === 'Escape' && !resolvingConflict) setSyncConflictModalOpen(false); }}
          >
            <div className="bg-card rounded-2xl shadow-xl border border-border w-full max-w-md overflow-hidden">
              <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
                <div className={`flex items-center gap-2 text-amber-600 dark:text-amber-400 ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <AlertTriangle size={20} />
                  <h3 className="text-base font-bold text-foreground">
                    {isRTL ? 'تعارض في المزامنة السحابية' : 'Cloud Sync Conflict'}
                  </h3>
                </div>
                <button
                  type="button"
                  disabled={resolvingConflict}
                  onClick={() => setSyncConflictModalOpen(false)}
                  className="p-1.5 rounded hover:bg-accent text-muted-foreground disabled:opacity-50"
                >
                  <X size={18} />
                </button>
              </div>
              <div className={`p-5 space-y-3 text-sm text-muted-foreground ${isRTL ? 'text-right' : 'text-left'}`}>
                <p>
                  {isRTL
                    ? 'توجد تغييرات محلية على هذا الجهاز لم تُرفع بعد، بينما تم تحديث بيانات الشركة على السحابة من جهاز آخر.'
                    : 'This device has unsynced local changes, while newer company data exists on the cloud from another device.'}
                </p>
                {conflictSummary && (conflictSummary.unsyncedSalesCount > 0 || conflictSummary.unsyncedReturnsCount > 0 || conflictSummary.unsyncedExchangesCount > 0) && (
                  <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                    <p className="font-semibold">
                      {isRTL
                        ? `عمليات محلية غير مرفوعة: ${conflictSummary.unsyncedSalesCount} فاتورة بيع (${conflictSummary.unsyncedSalesTotal.toFixed(2)})`
                        : `Unsynced local entries: ${conflictSummary.unsyncedSalesCount} sale(s) totaling ${conflictSummary.unsyncedSalesTotal.toFixed(2)}`}
                    </p>
                    {conflictSummary.unsyncedSalesNumbers.length > 0 && (
                      <p className="font-mono text-[11px] opacity-85">
                        {conflictSummary.unsyncedSalesNumbers.slice(0, 6).join(', ')}
                        {conflictSummary.unsyncedSalesNumbers.length > 6 ? ' ...' : ''}
                      </p>
                    )}
                  </div>
                )}
                <p className="text-xs text-foreground font-medium">
                  {isRTL
                    ? 'اختر طريقة الحل:'
                    : 'Choose how to resolve:'}
                </p>
              </div>
              <div className="p-4 border-t border-border flex flex-col gap-2">
                <button
                  type="button"
                  disabled={resolvingConflict}
                  onClick={() => void handleResolveConflict('merge_local_sales')}
                  className="w-full px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  <RefreshCw size={16} className={resolvingConflict ? 'animate-spin' : ''} />
                  <span>
                    {isRTL
                      ? 'إعادة ترحيل مبيعاتي فوق بيانات السحابة بأرقام جديدة (موصى به)'
                      : 'Re-post My Sales on Cloud Data with New Numbers (Recommended)'}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={resolvingConflict}
                  onClick={() => void handleResolveConflict('accept_cloud')}
                  className="w-full px-4 py-2.5 rounded-xl border border-rose-300 text-rose-700 dark:text-rose-300 text-sm font-medium hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-50"
                >
                  {isRTL
                    ? 'اعتماد بيانات السحابة فقط (سيتجاهل العمليات المحلية غير المرفوعة)'
                    : 'Accept Cloud Only (Discards unsynced local changes)'}
                </button>
                {(user?.role === 'owner' || user?.role === 'admin') && (
                  <button
                    type="button"
                    disabled={resolvingConflict}
                    onClick={() => void handleResolveConflict('keep_local')}
                    className="w-full px-4 py-2.5 rounded-xl border border-border text-sm font-medium text-foreground hover:bg-accent disabled:opacity-50"
                  >
                    {isRTL
                      ? 'فرض إرسال بيانات هذا الجهاز واستبدال السحابة (للمالك فقط)'
                      : 'Overwrite Cloud with This Device Data (Owner Only)'}
                  </button>
                )}
              </div>
            </div>
          </div>
        </FocusTrap>
      )}
      {helpOpen && <FocusTrap><div role="dialog" aria-modal="true" aria-label={isRTL ? 'المساعدة' : 'Help'} className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onKeyDown={e => { if (e.key === 'Escape') setHelpOpen(false); }}><div className="max-w-lg rounded-xl bg-card p-6 space-y-4 shadow-xl">
        <h2 className="text-lg font-bold">{isRTL ? 'دليل الاستخدام السريع' : 'Quick help'}</h2>
        <p>{isRTL ? 'الفاتورة الجديدة تُحفظ كمسودة. من قائمة فواتير المبيعات اختر اعتماد ثم ترحيل لتسجيل أثرها في المخزون والخزينة وكشف العميل والتقارير.' : 'New invoices are drafts. In Sales invoices, choose Approve then Post to record their effect on inventory, treasury, customer balances and reports.'}</p>
        <p>{isRTL ? 'زر Excel يحفظ التقرير الحالي. زر PDF أو الطباعة يفتح المعاينة؛ اضغط طباعة / حفظ PDF ثم اختر الطابعة أو Microsoft Print to PDF.' : 'Excel saves the current report. PDF or Print opens a preview; select Print / Save PDF and choose a printer or Microsoft Print to PDF.'}</p>
        <button onClick={() => setHelpOpen(false)} className="px-4 py-2 bg-primary text-primary-foreground rounded">{t('common.close')}</button>
      </div></div></FocusTrap>}
      <Toaster position={isRTL ? 'bottom-left' : 'bottom-right'} richColors closeButton />
    </>
  );
}
