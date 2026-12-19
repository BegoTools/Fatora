import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle, Bell, Download, HelpCircle, KeyRound, LogOut, Menu, PlusCircle, RefreshCw, Search, Settings,
} from 'lucide-react';
import type { AppNotification, ModuleId } from '@/types';
import type { PeerSyncConflictAlert, SyncStatus } from '@/db/fileStore';
import type { LicenseInfo } from '@/services/license';
import type { ProductReleaseEntry } from '@/services/updateCatalog';

interface TopHeaderProps {
  isRTL: boolean;
  currentModule: ModuleId;
  sidebarCollapsed: boolean;
  canCreateSale: boolean;
  canViewSettings: boolean;
  visibleModules: Exclude<ModuleId, 'support'>[];
  licenseInfo: LicenseInfo | null;
  trialDaysLeft: number;
  retryingLicense?: boolean;
  availableRelease: ProductReleaseEntry | null;
  syncStatus: SyncStatus;
  manualPulling: boolean;
  syncTitle: string;
  syncLabel: string;
  conflictAlertText: string;
  peerSyncAlerts?: PeerSyncConflictAlert[];
  notifications: AppNotification[];
  totalUnreadCount: number;
  displayName: string;
  userEmail?: string;
  userInitials: string;
  roleLabel: string;
  onOpenMobileMenu: () => void;
  onNavigateModule: (mod: ModuleId) => void;
  onRetryLicense?: () => void;
  onOpenWhatsNew: () => void;
  onSyncClick: () => void;
  onOpenConflictModal: () => void;
  onRequestPeerRecheck?: (deviceId?: string) => void;
  onDismissPeerAlert?: (deviceId: string) => void;
  onOpenHelp: () => void;
  onMarkNotificationRead: (id: string) => void;
  onNewSale: () => void;
  onLogout: () => void;
}

export function TopHeader({
  isRTL,
  currentModule,
  sidebarCollapsed,
  canCreateSale,
  canViewSettings,
  visibleModules,
  licenseInfo,
  trialDaysLeft,
  retryingLicense = false,
  availableRelease,
  syncStatus,
  manualPulling,
  syncTitle,
  syncLabel,
  conflictAlertText,
  peerSyncAlerts = [],
  notifications,
  totalUnreadCount,
  displayName,
  userEmail,
  userInitials,
  roleLabel,
  onOpenMobileMenu,
  onNavigateModule,
  onRetryLicense,
  onOpenWhatsNew,
  onSyncClick,
  onOpenConflictModal,
  onRequestPeerRecheck,
  onDismissPeerAlert,
  onOpenHelp,
  onMarkNotificationRead,
  onNewSale,
  onLogout,
}: TopHeaderProps) {
  const { t } = useTranslation();
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [allNotifications, setAllNotifications] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const searchRef = useRef<HTMLDivElement>(null);
  const searchBtnRef = useRef<HTMLButtonElement>(null);
  const notificationsRef = useRef<HTMLDivElement>(null);
  const notificationsBtnRef = useRef<HTMLButtonElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);
  const profileBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (searchRef.current && !searchRef.current.contains(target)) {
        setSearchOpen(false);
      }
      if (notificationsRef.current && !notificationsRef.current.contains(target)) {
        setNotificationsOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(target)) {
        setProfileOpen(false);
      }
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      if (searchOpen) {
        setSearchOpen(false);
        searchBtnRef.current?.focus();
      } else if (notificationsOpen) {
        setNotificationsOpen(false);
        notificationsBtnRef.current?.focus();
      } else if (profileOpen) {
        setProfileOpen(false);
        profileBtnRef.current?.focus();
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    if (searchOpen || notificationsOpen || profileOpen) {
      document.addEventListener('keydown', handleEscape);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [searchOpen, notificationsOpen, profileOpen]);

  const filteredModules = visibleModules.filter(mod =>
    t(`nav.${mod}`).toLowerCase().includes(searchQuery.trim().toLowerCase()),
  );

  return (
    <header className="sticky top-0 z-30 bg-card/95 backdrop-blur-md border-b border-border">
      <div className="min-h-16 px-4 md:px-6 py-2 flex flex-wrap items-center justify-between gap-2 md:gap-3">
        {/* Start side: mobile toggle + module title */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            aria-label={t('nav.modules')}
            onClick={onOpenMobileMenu}
            className="md:hidden inline-flex items-center justify-center w-10 h-10 rounded-[10px] border border-border bg-card text-muted-foreground hover:bg-surface-container-low shrink-0"
          >
            <Menu size={20} />
          </button>
          <div className="min-w-0">
            <h2 className="font-headline text-lg md:text-[22px] leading-tight font-semibold text-foreground truncate">
              {t(`${currentModule}.title`)}
            </h2>
            <p className="text-xs text-muted-foreground hidden sm:block truncate">
              {t(`${currentModule}.subtitle`)}
            </p>
          </div>
        </div>

        {/* End side: status pills, utilities, direct New Sale, profile */}
        <div className="flex flex-wrap items-center gap-2 max-w-full min-w-0">
          {licenseInfo && licenseInfo.status !== 'active' && (
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onNavigateModule(canViewSettings ? 'settings' : 'support')}
                className={`${licenseInfo.status === 'unverified' ? 'inline-flex' : 'hidden sm:inline-flex'} items-center gap-1.5 h-8 px-2.5 rounded-full border text-xs font-medium transition-colors ${
                  licenseInfo.status === 'expired' || licenseInfo.isReadOnly
                    ? 'border-destructive/35 bg-destructive/12 text-destructive hover:bg-destructive/20'
                    : 'border-amber-600/30 bg-amber-500/12 text-amber-900 dark:text-amber-200 hover:bg-amber-500/20'
                }`}
              >
                <KeyRound size={13} aria-hidden="true" />
                <span>
                  {licenseInfo.status === 'unverified'
                    ? (isRTL ? 'تعذّر التحقق' : 'Verification needed')
                    : licenseInfo.status === 'expired' || licenseInfo.isReadOnly
                    ? (isRTL ? 'منتهي — فعّل الآن' : 'Expired — Activate')
                    : (isRTL ? `تجريبي: ${trialDaysLeft} يوم` : `Trial: ${trialDaysLeft}d left`)}
                </span>
              </button>
              {(licenseInfo.status === 'unverified' || licenseInfo.isReadOnly) && onRetryLicense && (
                <button
                  type="button"
                  data-license-retry-header
                  disabled={retryingLicense}
                  onClick={onRetryLicense}
                  title={isRTL ? 'إعادة التحقق من حالة الترخيص الآن' : 'Retry license verification now'}
                  className="inline-flex items-center gap-1 h-8 px-2.5 rounded-full border border-destructive/40 bg-destructive text-destructive-foreground hover:opacity-90 disabled:opacity-60 text-xs font-semibold transition-opacity"
                >
                  <RefreshCw size={12} className={retryingLicense ? 'animate-spin' : ''} aria-hidden="true" />
                  <span>
                    {retryingLicense
                      ? (isRTL ? 'جاري التحقق...' : 'Verifying...')
                      : (isRTL ? 'إعادة الاتصال' : 'Reconnect')}
                  </span>
                </button>
              )}
            </div>
          )}

          {availableRelease && (
            <button
              type="button"
              onClick={onOpenWhatsNew}
              className="hidden sm:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-full bg-primary/12 text-primary border border-primary/30 hover:bg-primary/20 transition-colors text-xs font-medium"
            >
              <Download size={13} aria-hidden="true" />
              <span>{t('updates.availablePill', { version: `v${availableRelease.version}` })}</span>
            </button>
          )}

          {/* Sync Status Pill */}
          <button
            type="button"
            onClick={onSyncClick}
            disabled={manualPulling}
            title={syncTitle}
            className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-full border text-[11px] font-medium transition-colors cursor-pointer ${
              syncStatus === 'conflict'
                ? 'border-amber-600/40 bg-amber-500/15 text-amber-900 dark:text-amber-200 hover:bg-amber-500/25 font-semibold'
                : 'border-border bg-surface-container-low text-on-surface-variant hover:bg-surface-container'
            }`}
          >
            {syncStatus === 'syncing' && <span className="h-2 w-2 rounded-full bg-primary animate-pulse shrink-0" />}
            {syncStatus === 'success' && <span className="h-2 w-2 rounded-full bg-emerald-600 dark:bg-emerald-400 shrink-0" />}
            {syncStatus === 'error' && <span className="h-2 w-2 rounded-full bg-destructive shrink-0" />}
            {syncStatus === 'conflict' && <span className="h-2 w-2 rounded-full bg-amber-500 animate-pulse shrink-0" />}
            {syncStatus === 'offline' && <span className="h-2 w-2 rounded-full bg-outline shrink-0" />}
            <span className={syncStatus === 'conflict' ? '' : 'hidden sm:inline'}>{syncLabel}</span>
          </button>

          {/* Module Search */}
          <div className="relative" ref={searchRef}>
            <button
              ref={searchBtnRef}
              type="button"
              aria-label={t('common.search')}
              aria-expanded={searchOpen}
              onClick={() => {
                setNotificationsOpen(false);
                setProfileOpen(false);
                setSearchOpen(prev => !prev);
              }}
              className="inline-flex items-center justify-center w-10 h-10 rounded-[10px] border border-border bg-card text-on-surface-variant hover:bg-surface-container-low hover:text-foreground transition-colors"
            >
              <Search size={18} />
            </button>
            {searchOpen && (
              <div
                onKeyDown={e => {
                  if (e.key === 'Escape') {
                    setSearchOpen(false);
                    searchBtnRef.current?.focus();
                  }
                }}
                className="absolute end-0 top-full mt-2 w-72 bg-card rounded-xl shadow-lg border border-border p-3 z-50"
              >
                <input
                  type="text"
                  aria-label={t('common.search')}
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder={t('common.search')}
                  className="w-full h-9 px-3 bg-surface-container-low border border-input rounded-[8px] text-sm text-foreground focus:bg-card focus:outline-none focus:ring-2 focus:ring-ring"
                  autoFocus
                />
                <div className="mt-2 max-h-60 overflow-y-auto space-y-0.5">
                  {filteredModules.map(mod => (
                    <button
                      key={mod}
                      type="button"
                      className="block w-full text-start rounded-[8px] px-2.5 py-2 text-sm text-foreground hover:bg-surface-container-low transition-colors"
                      onClick={() => {
                        onNavigateModule(mod);
                        setSearchOpen(false);
                        setSearchQuery('');
                      }}
                    >
                      {t(`nav.${mod}`)}
                    </button>
                  ))}
                  {filteredModules.length === 0 && (
                    <p className="text-xs text-muted-foreground p-2">
                      {isRTL ? 'لا توجد أقسام مطابقة' : 'No matching sections'}
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Help */}
          <button
            type="button"
            onClick={onOpenHelp}
            aria-label={isRTL ? 'المساعدة' : 'Help'}
            className="hidden sm:inline-flex items-center justify-center w-10 h-10 rounded-[10px] border border-border bg-card text-on-surface-variant hover:bg-surface-container-low hover:text-foreground transition-colors"
          >
            <HelpCircle size={18} />
          </button>

          {/* Notifications */}
          <div className="relative" ref={notificationsRef}>
            <button
              ref={notificationsBtnRef}
              type="button"
              aria-label={isRTL ? 'الإشعارات' : 'Notifications'}
              aria-expanded={notificationsOpen}
              onClick={() => {
                setSearchOpen(false);
                setProfileOpen(false);
                setNotificationsOpen(prev => !prev);
              }}
              className="relative inline-flex items-center justify-center w-10 h-10 rounded-[10px] border border-border bg-card text-on-surface-variant hover:bg-surface-container-low hover:text-foreground transition-colors"
            >
              <Bell size={18} />
              {totalUnreadCount > 0 && (
                <span className="absolute -top-1 -end-1 min-w-4 h-4 px-1 bg-destructive text-destructive-foreground rounded-full flex items-center justify-center text-[10px] font-bold tabular-nums">
                  {totalUnreadCount > 9 ? '9+' : totalUnreadCount}
                </span>
              )}
            </button>

            {notificationsOpen && (
              <div
                onKeyDown={e => {
                  if (e.key === 'Escape') {
                    setNotificationsOpen(false);
                    notificationsBtnRef.current?.focus();
                  }
                }}
                className="absolute end-0 top-full mt-2 w-80 bg-card rounded-xl shadow-lg border border-border z-50 overflow-hidden"
              >
                <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                  <h3 className="font-headline font-semibold text-sm text-foreground">{t('dashboard.alerts.title')}</h3>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {totalUnreadCount} {t('common.new')}
                  </span>
                </div>
                <div className="max-h-72 overflow-y-auto">
                  {syncStatus === 'conflict' && (
                    <button
                      data-sync-alert
                      type="button"
                      className="w-full p-3.5 text-start text-xs font-medium border-b border-border bg-amber-500/12 text-amber-900 dark:text-amber-200 hover:bg-amber-500/20 transition-colors"
                      onClick={() => {
                        setNotificationsOpen(false);
                        onOpenConflictModal();
                      }}
                    >
                      {conflictAlertText}
                    </button>
                  )}
                  {peerSyncAlerts.map(alert => (
                    <div
                      key={alert.deviceId}
                      data-peer-sync-alert
                      className="p-3.5 border-b border-border bg-amber-500/10 text-xs space-y-2"
                    >
                      <div className="flex items-start gap-2 text-amber-900 dark:text-amber-200">
                        <AlertTriangle size={14} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold">
                            {isRTL
                              ? `تعارض مزامنة على جهاز آخر: ${alert.userName || alert.role || 'نقطة بيع'}`
                              : `Terminal sync conflict: ${alert.userName || alert.role || 'Staff terminal'}`}
                          </p>
                          <p className="text-[11px] text-muted-foreground font-mono mt-0.5" dir="ltr">
                            {`v${alert.localVersion ?? '?'} / cloud v${alert.remoteVersion ?? '?'} · ${alert.pendingOps} ops`}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {onRequestPeerRecheck && (
                          <button
                            type="button"
                            onClick={() => onRequestPeerRecheck(alert.deviceId)}
                            className="h-7 px-2.5 rounded-md bg-amber-600 text-white text-[11px] font-semibold hover:bg-amber-700 transition-colors"
                          >
                            {isRTL ? 'طلب إعادة فحص' : 'Request Sync Check'}
                          </button>
                        )}
                        {onDismissPeerAlert && (
                          <button
                            type="button"
                            onClick={() => onDismissPeerAlert(alert.deviceId)}
                            className="h-7 px-2 rounded-md border border-border text-[11px] text-muted-foreground hover:bg-surface-container-low"
                          >
                            {isRTL ? 'تجاهل' : 'Dismiss'}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                  {availableRelease && (
                    <button
                      type="button"
                      onClick={() => {
                        setNotificationsOpen(false);
                        onOpenWhatsNew();
                      }}
                      className="w-full px-4 py-3 text-start border-b border-border bg-primary/8 hover:bg-primary/14 transition-colors flex items-start gap-2.5"
                    >
                      <Download size={16} className="text-primary shrink-0 mt-0.5" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-primary truncate">
                          {t('updates.availablePill', { version: `v${availableRelease.version}` })}
                        </p>
                        <p className="text-xs text-muted-foreground line-clamp-2 mt-0.5">
                          {isRTL ? availableRelease.notes.ar.title : availableRelease.notes.en.title}
                        </p>
                        <span className="inline-block mt-1 text-[11px] font-semibold text-primary underline">
                          {t('updates.updateNow')}
                        </span>
                      </div>
                    </button>
                  )}
                  {notifications.length === 0 && !availableRelease && syncStatus !== 'conflict' && peerSyncAlerts.length === 0 ? (
                    <p className="p-4 text-sm text-muted-foreground text-center">{t('notifications.empty')}</p>
                  ) : (
                    notifications.slice(0, allNotifications ? undefined : 5).map(notif => (
                      <div
                        key={notif.id}
                        onClick={() => onMarkNotificationRead(notif.id)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={e => {
                          if (e.key === 'Enter' || e.key === ' ') onMarkNotificationRead(notif.id);
                        }}
                        className={`px-4 py-3 border-b border-border hover:bg-surface-container-low cursor-pointer transition-colors ${
                          !notif.isRead ? 'bg-primary/5' : ''
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          <div
                            className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${
                              notif.type === 'error'
                                ? 'bg-destructive'
                                : notif.type === 'warning'
                                  ? 'bg-amber-500'
                                  : notif.type === 'success'
                                    ? 'bg-emerald-600 dark:bg-emerald-400'
                                    : 'bg-primary'
                            }`}
                          />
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
                  <button
                    type="button"
                    onClick={() => setAllNotifications(prev => !prev)}
                    className="text-xs text-primary font-semibold hover:underline"
                  >
                    {allNotifications ? (isRTL ? 'عرض أقل' : 'Show less') : t('dashboard.alerts.viewAll')}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Primary New Sale CTA in Header (visible on desktop or whenever sidebar is collapsed) */}
          {canCreateSale && (
            <button
              type="button"
              onClick={onNewSale}
              className={`${
                sidebarCollapsed ? 'inline-flex' : 'hidden lg:inline-flex'
              } items-center justify-center gap-1.5 h-10 px-4 rounded-[10px] bg-primary text-primary-foreground hover:bg-primary-hover text-sm font-semibold transition-colors whitespace-nowrap`}
            >
              <PlusCircle size={16} aria-hidden="true" />
              <span>{t('sales.newSale')}</span>
            </button>
          )}

          {/* Profile Menu */}
          <div className="relative" ref={profileRef}>
            <button
              ref={profileBtnRef}
              type="button"
              aria-expanded={profileOpen}
              aria-label={displayName || t('nav.settings')}
              onClick={() => {
                setSearchOpen(false);
                setNotificationsOpen(false);
                setProfileOpen(prev => !prev);
              }}
              className="flex items-center gap-2 px-2 py-1.5 rounded-[10px] hover:bg-surface-container-low transition-colors"
            >
              <div className="w-8 h-8 rounded-full bg-primary text-primary-foreground flex items-center justify-center font-headline text-xs font-bold shrink-0">
                {userInitials}
              </div>
              <div className="hidden xl:block text-start">
                <p className="text-xs font-semibold text-foreground leading-tight">{displayName}</p>
                <p className="text-[10px] text-muted-foreground">{roleLabel}</p>
              </div>
            </button>

            {profileOpen && (
              <div
                onKeyDown={e => {
                  if (e.key === 'Escape') {
                    setProfileOpen(false);
                    profileBtnRef.current?.focus();
                  }
                }}
                className="absolute end-0 top-full mt-2 w-56 bg-card rounded-xl shadow-lg border border-border z-50 overflow-hidden"
              >
                <div className="px-4 py-3 border-b border-border">
                  <p className="text-sm font-semibold text-foreground truncate">{displayName}</p>
                  {userEmail && <p className="text-xs text-muted-foreground truncate">{userEmail}</p>}
                </div>
                <div className="py-1">
                  {canViewSettings && (
                    <button
                      type="button"
                      onClick={() => {
                        onNavigateModule('settings');
                        setProfileOpen(false);
                      }}
                      className="w-full px-4 py-2 text-start text-sm text-on-surface-variant hover:bg-surface-container-low hover:text-foreground transition-colors flex items-center gap-2"
                    >
                      <Settings size={14} /> {t('nav.settings')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onLogout}
                    className="w-full px-4 py-2 text-start text-sm text-destructive hover:bg-destructive/10 transition-colors flex items-center gap-2"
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
  );
}
