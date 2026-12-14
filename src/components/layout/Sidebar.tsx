import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  LayoutDashboard, Package, ShoppingCart, Receipt, Landmark,
  BarChart3, Users, Settings, ChevronLeft, ChevronRight, X,
  LogOut, Globe, Moon, Sun, UserSquare2, RotateCcw,
  ArrowLeftRight, PlusCircle, Wallet, LifeBuoy, Store,
} from 'lucide-react';
import type { ModuleId } from '@/types';
import { BrandMark } from '@/components/ui/BrandMark';

export const MODULE_ORDER: readonly Exclude<ModuleId, 'support'>[] = [
  'dashboard',
  'customers',
  'inventory',
  'purchases',
  'sales',
  'returns',
  'exchange',
  'expenses',
  'treasury',
  'reports',
  'hr',
  'settings',
];

const moduleIcons: Record<ModuleId, ReactNode> = {
  dashboard: <LayoutDashboard size={19} />,
  inventory: <Package size={19} />,
  sales: <ShoppingCart size={19} />,
  customers: <UserSquare2 size={19} />,
  returns: <RotateCcw size={19} />,
  exchange: <ArrowLeftRight size={19} />,
  purchases: <Receipt size={19} />,
  expenses: <Wallet size={19} />,
  treasury: <Landmark size={19} />,
  reports: <BarChart3 size={19} />,
  hr: <Users size={19} />,
  settings: <Settings size={19} />,
  support: <LifeBuoy size={18} />,
};

interface SidebarProps {
  isRTL: boolean;
  darkMode: boolean;
  sidebarCollapsed: boolean;
  mobileMenuOpen: boolean;
  currentModule: ModuleId;
  visibleModules: Exclude<ModuleId, 'support'>[];
  canCreateSale: boolean;
  companyName: string;
  companyLogo?: string;
  branchCount: number;
  activeBranchLabel: string;
  displayName: string;
  userInitials: string;
  roleLabel: string;
  supportAlertDot: boolean;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
  onSelectModule: (mod: ModuleId) => void;
  onNewSale: () => void;
  onToggleLanguage: () => void;
  onToggleDarkMode: () => void;
  onLogout: () => void;
}

export function Sidebar({
  isRTL,
  darkMode,
  sidebarCollapsed,
  mobileMenuOpen,
  currentModule,
  visibleModules,
  canCreateSale,
  companyName,
  companyLogo,
  branchCount,
  activeBranchLabel,
  displayName,
  userInitials,
  roleLabel,
  supportAlertDot,
  onToggleCollapse,
  onCloseMobile,
  onSelectModule,
  onNewSale,
  onToggleLanguage,
  onToggleDarkMode,
  onLogout,
}: SidebarProps) {
  const { t } = useTranslation();

  const branchSummary = branchCount > 1
    ? t('app.branchCount', { count: branchCount })
    : branchCount === 1
      ? t('app.singleBranch')
      : t('app.tagline');

  return (
    <>
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 bg-black/45 z-40 md:hidden backdrop-blur-xs"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        className={`fixed top-0 start-0 h-screen bg-sidebar text-sidebar-foreground border-e border-sidebar-border z-50 transition-all duration-200 flex flex-col
          ${sidebarCollapsed ? 'w-[72px]' : 'w-64'}
          ${mobileMenuOpen ? 'translate-x-0' : isRTL ? 'translate-x-full md:translate-x-0' : '-translate-x-full md:translate-x-0'}
        `}
      >
        {/* Company Header */}
        <div
          className={`h-16 shrink-0 flex items-center gap-2.5 border-b border-sidebar-border ${
            sidebarCollapsed ? 'justify-center px-2' : 'px-4'
          }`}
        >
          {sidebarCollapsed ? (
            <div className="w-9 h-9 rounded-[10px] bg-surface-container-low border border-border flex items-center justify-center overflow-hidden shrink-0">
              {companyLogo ? (
                <img src={companyLogo} alt={companyName} className="w-full h-full object-contain p-0.5" />
              ) : (
                <span className="font-headline font-bold text-primary text-sm">{companyName.charAt(0) || 'F'}</span>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="w-10 h-10 rounded-[10px] bg-surface-container-low border border-border flex items-center justify-center overflow-hidden shrink-0">
                {companyLogo ? (
                  <img src={companyLogo} alt={companyName} className="w-full h-full object-contain p-1" />
                ) : (
                  <span className="font-headline font-bold text-primary text-base">{companyName.charAt(0) || 'F'}</span>
                )}
              </div>
              <div className="min-w-0">
                <h1 className="font-headline font-bold text-sidebar-foreground text-sm leading-tight truncate">
                  {companyName}
                </h1>
                <p className="text-[11px] text-muted-foreground truncate">{branchSummary}</p>
              </div>
            </div>
          )}

          <button
            type="button"
            aria-label={t('app.toggleSidebar')}
            aria-expanded={!sidebarCollapsed}
            onClick={onToggleCollapse}
            className="hidden md:inline-flex items-center justify-center w-7 h-7 rounded-[8px] text-muted-foreground hover:bg-surface-container-low hover:text-foreground transition-colors shrink-0"
          >
            {sidebarCollapsed
              ? (isRTL ? <ChevronLeft size={16} /> : <ChevronRight size={16} />)
              : (isRTL ? <ChevronRight size={16} /> : <ChevronLeft size={16} />)}
          </button>

          <button
            type="button"
            aria-label={t('common.close')}
            onClick={onCloseMobile}
            className="md:hidden ms-auto p-1.5 rounded-[8px] text-muted-foreground hover:bg-surface-container-low"
          >
            <X size={18} />
          </button>
        </div>

        {/* Direct New Sale Action (always available when authorized, even collapsed) */}
        {canCreateSale && (
          <div className={`shrink-0 pt-3 ${sidebarCollapsed ? 'px-2' : 'px-3'}`}>
            <button
              type="button"
              onClick={onNewSale}
              aria-label={t('sales.newSale')}
              title={sidebarCollapsed ? t('sales.newSale') : undefined}
              className={`w-full h-10 bg-secondary text-secondary-foreground rounded-[10px] flex items-center justify-center gap-2 hover:brightness-105 transition-all font-semibold text-sm shadow-xs ${
                sidebarCollapsed ? 'px-0' : 'px-3'
              }`}
            >
              <PlusCircle size={18} className="shrink-0" />
              {!sidebarCollapsed && <span className="truncate">{t('sales.newSale')}</span>}
            </button>
          </div>
        )}

        {/* Scrollable Modules List (preserving exact moduleOrder) */}
        <nav
          aria-label={t('nav.modules')}
          className="flex-1 min-h-0 py-3 px-3 space-y-0.5 overflow-y-auto custom-scrollbar"
        >
          {!sidebarCollapsed && (
            <p className="px-2.5 mb-1.5 text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
              {t('nav.modules')}
            </p>
          )}

          {visibleModules.map((mod) => {
            const isActive = currentModule === mod;
            return (
              <button
                key={mod}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                aria-label={t(`nav.${mod}`)}
                onClick={() => onSelectModule(mod)}
                title={sidebarCollapsed ? t(`nav.${mod}`) : undefined}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] transition-colors duration-150 group relative ${
                  isActive
                    ? 'bg-primary text-primary-foreground font-semibold shadow-xs'
                    : 'text-on-surface-variant hover:bg-surface-container-low hover:text-foreground'
                } ${sidebarCollapsed ? 'justify-center px-0' : ''}`}
              >
                <span className={`shrink-0 ${isActive ? 'text-primary-foreground' : 'text-muted-foreground group-hover:text-foreground'}`}>
                  {moduleIcons[mod]}
                </span>
                {!sidebarCollapsed && (
                  <span className="text-sm truncate">{t(`nav.${mod}`)}</span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Fixed Bottom Footer: Branch, System Controls, Account, Fatora Mark */}
        <div className="shrink-0 border-t border-sidebar-border p-3 space-y-2.5 bg-sidebar">
          {!sidebarCollapsed && (
            <div className="px-2.5 py-2 rounded-[10px] bg-surface-container-low border border-border/60 flex items-center gap-2">
              <Store size={15} className="text-secondary shrink-0" aria-hidden="true" />
              <span className="text-xs font-medium text-foreground truncate" title={activeBranchLabel}>
                {activeBranchLabel}
              </span>
            </div>
          )}

          <div className={`grid gap-1 ${sidebarCollapsed ? 'grid-cols-1' : 'grid-cols-2'}`}>
            <button
              type="button"
              onClick={() => onSelectModule('support')}
              title={sidebarCollapsed ? t('nav.support') : undefined}
              aria-label={t('nav.support')}
              className={`w-full flex items-center gap-1.5 px-2 py-2 rounded-[8px] text-xs transition-colors relative ${
                currentModule === 'support'
                  ? 'bg-primary text-primary-foreground font-semibold'
                  : 'text-on-surface-variant hover:bg-surface-container-low hover:text-foreground'
              } ${sidebarCollapsed ? 'justify-center' : ''}`}
            >
              <LifeBuoy size={16} className="shrink-0" />
              {!sidebarCollapsed && <span className="truncate">{t('nav.support')}</span>}
              {supportAlertDot && (
                <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={onToggleLanguage}
              title={sidebarCollapsed ? t('common.language') : undefined}
              aria-label={t('common.language')}
              className={`w-full flex items-center gap-1.5 px-2 py-2 rounded-[8px] text-xs text-on-surface-variant hover:bg-surface-container-low hover:text-foreground transition-colors ${
                sidebarCollapsed ? 'justify-center' : ''
              }`}
            >
              <Globe size={16} className="shrink-0" />
              {!sidebarCollapsed && <span className="truncate">{isRTL ? 'English' : 'العربية'}</span>}
            </button>

            <button
              type="button"
              onClick={onToggleDarkMode}
              title={sidebarCollapsed ? t('app.toggleTheme') : undefined}
              aria-label={t('app.toggleTheme')}
              className={`w-full flex items-center gap-1.5 px-2 py-2 rounded-[8px] text-xs text-on-surface-variant hover:bg-surface-container-low hover:text-foreground transition-colors ${
                sidebarCollapsed ? 'justify-center' : ''
              }`}
            >
              {darkMode ? <Sun size={16} className="shrink-0" /> : <Moon size={16} className="shrink-0" />}
              {!sidebarCollapsed && (
                <span className="truncate">{darkMode ? t('app.lightMode') : t('app.darkMode')}</span>
              )}
            </button>

            <button
              type="button"
              onClick={onLogout}
              title={sidebarCollapsed ? t('nav.logout') : undefined}
              aria-label={t('nav.logout')}
              className={`w-full flex items-center gap-1.5 px-2 py-2 rounded-[8px] text-xs text-on-surface-variant hover:bg-error-container hover:text-on-error-container transition-colors ${
                sidebarCollapsed ? 'justify-center' : ''
              }`}
            >
              <LogOut size={16} className="shrink-0" />
              {!sidebarCollapsed && <span className="truncate">{t('nav.logout')}</span>}
            </button>
          </div>

          {!sidebarCollapsed && (
            <div className="flex items-center gap-2.5 px-1 pt-1">
              <div className="w-8 h-8 rounded-full bg-primary text-primary-foreground flex items-center justify-center font-headline text-xs font-bold shrink-0">
                {userInitials}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-foreground truncate">{displayName}</p>
                <p className="text-[11px] text-muted-foreground truncate">{roleLabel}</p>
              </div>
            </div>
          )}

          <div
            className={`pt-2 border-t border-sidebar-border flex items-center ${
              sidebarCollapsed ? 'justify-center' : 'px-1'
            }`}
          >
            <BrandMark variant={sidebarCollapsed ? 'compact' : 'sidebar-footer'} />
          </div>
        </div>
      </aside>
    </>
  );
}
