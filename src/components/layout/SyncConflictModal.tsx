import { AlertTriangle, Bell, CloudDownload, RefreshCw, X } from 'lucide-react';
import { FocusTrap } from '@/components/ui/FocusTrap';
import { SyncReview, RecoveryDownload } from '@/components/SyncReview';
import type { SyncConflictSummary } from '@/services/saleReplay';
import type { Warehouse } from '@/services/warehouse';
import type { LocalConflictStatus } from '@/db/fileStore';

interface SyncConflictModalProps {
  open: boolean;
  isRTL: boolean;
  administrator: boolean;
  resolving: boolean;
  busy: boolean;
  conflictSummary: SyncConflictSummary | null;
  localConflictStatus?: LocalConflictStatus | null;
  refreshingClean?: boolean;
  notifyingOwner?: boolean;
  warehouses?: Warehouse[];
  onClose: () => void;
  onResolve: (strategy: 'accept_cloud' | 'keep_local' | 'merge_local_sales', note: string) => void;
  onRecheck: () => void;
  onRefreshCleanFromCloud?: () => void;
  onNotifyOwner?: () => void;
}

export function SyncConflictModal({
  open,
  isRTL,
  administrator,
  resolving,
  busy,
  conflictSummary,
  localConflictStatus,
  refreshingClean = false,
  notifyingOwner = false,
  warehouses,
  onClose,
  onResolve,
  onRecheck,
  onRefreshCleanFromCloud,
  onNotifyOwner,
}: SyncConflictModalProps) {
  if (!open) return null;

  const isCleanBehind = Boolean(localConflictStatus && !localConflictStatus.hasUnsyncedWork);
  const versionSummary = localConflictStatus && (localConflictStatus.localVersion !== null || localConflictStatus.remoteVersion !== null)
    ? (isRTL
        ? `نسخة هذا الجهاز: v${localConflictStatus.localVersion ?? '—'} · نسخة السحابة: v${localConflictStatus.remoteVersion ?? '—'}`
        : `This device: v${localConflictStatus.localVersion ?? '—'} · Cloud: v${localConflictStatus.remoteVersion ?? '—'}`)
    : null;

  return (
    <FocusTrap>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isRTL ? 'حل تعارض المزامنة' : 'Resolve Sync Conflict'}
        className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
        onKeyDown={e => {
          if (e.key === 'Escape' && !resolving && !refreshingClean) onClose();
        }}
      >
        <div className="bg-card rounded-xl shadow-xl border border-border w-full max-w-xl max-h-[90vh] overflow-y-auto">
          <div className="p-5 border-b border-border flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
              <AlertTriangle size={20} />
              <h3 className="font-headline text-base font-bold text-foreground">
                {isRTL ? 'تعارض في المزامنة السحابية' : 'Cloud Sync Conflict'}
              </h3>
            </div>
            <button
              aria-label={isRTL ? 'إغلاق' : 'Close'}
              type="button"
              disabled={resolving || refreshingClean}
              onClick={onClose}
              className="p-1.5 rounded-[8px] hover:bg-surface-container-low text-muted-foreground disabled:opacity-50"
            >
              <X size={18} />
            </button>
          </div>
          <div className="space-y-3 p-5 text-sm">
            {isCleanBehind && onRefreshCleanFromCloud && (
              <div className="rounded-xl border border-emerald-600/30 bg-emerald-500/10 p-3.5 space-y-2.5">
                <p className="text-xs font-medium text-emerald-900 dark:text-emerald-200">
                  {isRTL
                    ? 'تم التحقق: لا توجد عمليات محلية غير محفوظة في السحابة. هذا الجهاز متأخر فقط عن آخر نسخة سحابية ويمكنك التحديث بأمان دون فقدان أي بيانات.'
                    : 'Verified: no unsynced local work will be lost. This device is simply behind the latest cloud version and can refresh safely.'}
                </p>
                {versionSummary && (
                  <p className="text-[11px] text-muted-foreground font-mono" dir="ltr">{versionSummary}</p>
                )}
                <button
                  type="button"
                  data-sync-clean-refresh
                  disabled={refreshingClean || resolving}
                  onClick={onRefreshCleanFromCloud}
                  className="inline-flex items-center justify-center gap-2 w-full h-10 rounded-[10px] bg-primary text-primary-foreground font-semibold hover:bg-primary-hover disabled:opacity-50 transition-colors"
                >
                  <CloudDownload size={16} />
                  <span>
                    {refreshingClean
                      ? (isRTL ? 'جارٍ التحديث من السحابة...' : 'Syncing from cloud...')
                      : (isRTL ? 'تحديث من السحابة الآن (بدون فقدان بيانات)' : 'Sync from Cloud / Refresh')}
                  </span>
                </button>
              </div>
            )}

            {!administrator ? (
              <div className="space-y-3">
                {!isCleanBehind && (
                  <div className="rounded-xl border border-amber-600/30 bg-amber-500/10 p-3 space-y-1.5 text-amber-900 dark:text-amber-200">
                    <p className="font-medium">
                      {isRTL
                        ? 'البيانات المحلية محفوظة بأمان على هذا الجهاز. توجد عمليات محلية تحتاج مراجعة المالك أو المسؤول قبل متابعة الترحيل.'
                        : 'Local data is safely preserved on this device. Unsynced local changes require an owner or administrator to review.'}
                    </p>
                    {versionSummary && (
                      <p className="text-[11px] opacity-85 font-mono" dir="ltr">{versionSummary}</p>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={resolving || refreshingClean}
                      className="inline-flex items-center gap-1.5 h-9 rounded-[10px] border border-border px-3 text-xs font-medium hover:bg-surface-container-low disabled:opacity-50"
                      onClick={onRecheck}
                    >
                      <RefreshCw size={13} />
                      <span>{isRTL ? 'إعادة الفحص' : 'Recheck'}</span>
                    </button>
                    {onNotifyOwner && !isCleanBehind && (
                      <button
                        type="button"
                        data-sync-notify-owner
                        disabled={notifyingOwner}
                        className="inline-flex items-center gap-1.5 h-9 rounded-[10px] border border-amber-600/40 bg-amber-500/15 px-3 text-xs font-semibold text-amber-900 dark:text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                        onClick={onNotifyOwner}
                      >
                        <Bell size={13} />
                        <span>
                          {notifyingOwner
                            ? (isRTL ? 'جارٍ الإشعار...' : 'Notifying...')
                            : (isRTL ? 'إشعار المالك / المسؤول' : 'Notify Owner')}
                        </span>
                      </button>
                    )}
                  </div>
                  <RecoveryDownload ar={isRTL} />
                </div>
              </div>
            ) : (
              <>
                {conflictSummary ? (
                  <SyncReview
                    ar={isRTL}
                    summary={conflictSummary}
                    warehouses={warehouses}
                    busy={resolving || busy}
                    resolve={onResolve}
                  />
                ) : (
                  <p>{isRTL ? 'نحتاج اتصالًا بالسحابة لعرض المقارنة.' : 'A cloud connection is required for comparison.'}</p>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <button
                    type="button"
                    disabled={resolving || refreshingClean}
                    className="h-9 rounded-[10px] border border-border px-3 text-xs font-medium hover:bg-surface-container-low"
                    onClick={onRecheck}
                  >
                    {isRTL ? 'إعادة الفحص' : 'Recheck'}
                  </button>
                  <RecoveryDownload ar={isRTL} />
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </FocusTrap>
  );
}
