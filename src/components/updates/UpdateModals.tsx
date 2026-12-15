import { displayLocale } from '@/lib/displayLocale';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, CheckCircle2, Download, LifeBuoy, RefreshCw, ShieldAlert, X } from 'lucide-react';
import type { ModuleId } from '@/types';
import { useUpdates } from '@/context/UpdateContext';

export function resolveUpdateErrorText(t: (key: string) => string, errorCode: string | null): string {
  switch (errorCode) {
    case 'release_not_published':
      return t('updates.errorCodes.release_not_published');
    case 'network_unavailable':
      return t('updates.errorCodes.network_unavailable');
    case 'signature_verification_failed':
      return t('updates.errorCodes.signature_verification_failed');
    case 'platform_mismatch':
      return t('updates.errorCodes.platform_mismatch');
    case 'insufficient_disk_space':
      return t('updates.errorCodes.insufficient_disk_space');
    case 'os_permission_denied':
      return t('updates.errorCodes.os_permission_denied');
    case 'durable_save_failed':
      return t('updates.errorCodes.durable_save_failed');
    case 'checkout_in_progress':
      return t('updates.errorCodes.checkout_in_progress');
    default:
      return t('updates.errorCodes.update_failed');
  }
}

export function UpdateModals({ currentModule }: { currentModule: ModuleId }) {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const {
    status,
    availableRelease,
    policy,
    downloadProgress,
    lastErrorCode,
    activeIncidentRef,
    recoveryState,
    whatsNewOpen,
    mandatoryBlocked,
    closeWhatsNew,
    snoozeUpdate,
    requestUpdateInstall,
    confirmSaveDraftAndUpdate,
    cancelWorkPrompt,
    retryUpdate,
    dismissRecoveryBanner,
    openSupportWithIncident,
    openWhatsNew,
  } = useUpdates();

  const localizedNotes = availableRelease
    ? isRTL
      ? availableRelease.notes.ar
      : availableRelease.notes.en
    : null;

  const formattedDeadline =
    policy && (policy.kind === 'update_available' || policy.kind === 'mandatory_enforced') && policy.deadlineUtc
      ? new Date(policy.deadlineUtc).toLocaleString(displayLocale(isRTL))
      : null;

  const showRecoveryBanner =
    recoveryState.status === 'install_incomplete' || recoveryState.status === 'first_run_failed';

  const showGraceBanner =
    policy?.kind === 'update_available' && policy.urgency === 'mandatory_grace' && formattedDeadline;

  const showWhatsNewOrMandatory =
    Boolean(availableRelease) &&
    (whatsNewOpen || (mandatoryBlocked && currentModule !== 'support')) &&
    status !== 'confirm_work' &&
    status !== 'saving_work' &&
    status !== 'downloading' &&
    status !== 'installing' &&
    status !== 'ready_to_restart' &&
    status !== 'error';

  const showProgressOrError =
    status === 'saving_work' ||
    status === 'downloading' ||
    status === 'installing' ||
    status === 'ready_to_restart' ||
    (status === 'error' && currentModule !== 'support');

  return (
    <>
      {showRecoveryBanner && (
        <div className="mb-4 rounded-xl border border-amber-600/35 bg-amber-500/10 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                {t('updates.recoveryIncompleteTitle')}
              </p>
              <p className="text-xs text-amber-800 dark:text-amber-300 mt-0.5">
                {t('updates.recoveryIncompleteDesc', {
                  from: recoveryState.attempt.fromVersion,
                  target: recoveryState.attempt.targetVersion,
                  ref: recoveryState.attempt.incidentRef,
                })}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => void retryUpdate()}
              className="px-3 py-1.5 rounded-[8px] bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700"
            >
              {t('updates.retry')}
            </button>
            <button
              onClick={() => openSupportWithIncident(recoveryState.attempt.incidentRef)}
              className="px-3 py-1.5 rounded-[8px] border border-amber-600/40 text-amber-900 dark:text-amber-200 text-xs font-medium hover:bg-amber-500/15"
            >
              {t('updates.contactSupport')}
            </button>
            <button
              onClick={() => void dismissRecoveryBanner()}
              className="px-2.5 py-1.5 rounded-[8px] text-xs text-amber-800 dark:text-amber-300 hover:bg-amber-500/15"
            >
              {t('updates.dismiss')}
            </button>
          </div>
        </div>
      )}

      {showGraceBanner && (
        <div className="mb-4 rounded-xl border border-primary/30 bg-primary/8 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2 text-xs text-foreground">
            <ShieldAlert className="w-4 h-4 text-primary shrink-0" />
            <span>
              {t('updates.mandatoryGraceBanner', {
                version: availableRelease?.version ?? '',
                deadline: formattedDeadline,
              })}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={openWhatsNew}
              className="px-2.5 py-1 rounded-[8px] border border-border bg-card text-xs hover:bg-surface-container-low"
            >
              {t('updates.whatsNew')}
            </button>
            <button
              onClick={() => void requestUpdateInstall()}
              className="px-3 py-1 rounded-[8px] bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary-hover"
            >
              {t('updates.updateNow')}
            </button>
          </div>
        </div>
      )}

      {showWhatsNewOrMandatory && availableRelease && localizedNotes && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="bg-card rounded-xl shadow-xl border border-border w-full max-w-lg overflow-hidden">
            <div className="p-5 border-b border-border flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                {mandatoryBlocked ? (
                  <ShieldAlert className="w-5 h-5 text-destructive" />
                ) : (
                  <Download className="w-5 h-5 text-primary" />
                )}
                <div>
                  <h3 className="font-headline text-base font-bold text-foreground">
                    {mandatoryBlocked ? t('updates.mandatoryTitle') : localizedNotes.title}
                  </h3>
                  <p className="text-xs text-muted-foreground font-mono" dir="ltr">v{availableRelease.version}</p>
                </div>
              </div>
              {!mandatoryBlocked && (
                <button aria-label={isRTL ? 'إغلاق' : 'Close'} onClick={closeWhatsNew} className="p-1.5 rounded-[8px] hover:bg-surface-container-low text-muted-foreground">
                  <X size={18} />
                </button>
              )}
            </div>

            <div className="p-5 space-y-4 max-h-[65vh] overflow-y-auto">
              {mandatoryBlocked && formattedDeadline && (
                <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
                  {t('updates.mandatoryBlockedDesc', {
                    deadline: formattedDeadline,
                    version: availableRelease.version,
                  })}
                </div>
              )}

              {localizedNotes.features.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-foreground mb-1.5">{t('updates.features')}</p>
                  <ul className="space-y-1 text-sm text-muted-foreground list-disc list-inside">
                    {localizedNotes.features.map((feat, idx) => (
                      <li key={idx}>{feat}</li>
                    ))}
                  </ul>
                </div>
              )}

              {localizedNotes.fixes.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-foreground mb-1.5">{t('updates.fixes')}</p>
                  <ul className="space-y-1 text-sm text-muted-foreground list-disc list-inside">
                    {localizedNotes.fixes.map((fix, idx) => (
                      <li key={idx}>{fix}</li>
                    ))}
                  </ul>
                </div>
              )}

              {localizedNotes.features.length === 0 && localizedNotes.fixes.length === 0 && (
                <p className="text-sm text-muted-foreground">{t('updates.noNotes')}</p>
              )}
            </div>

            <div className="p-4 border-t border-border flex flex-wrap items-center justify-end gap-2">
              <button
                onClick={() => openSupportWithIncident(activeIncidentRef)}
                className="h-9 px-3 rounded-[10px] border border-border text-xs font-medium text-muted-foreground hover:bg-surface-container-low flex items-center gap-1.5"
              >
                <LifeBuoy size={14} /> {t('updates.contactSupport')}
              </button>
              {!mandatoryBlocked && (
                <button
                  onClick={snoozeUpdate}
                  className="h-9 px-4 rounded-[10px] border border-border text-sm text-muted-foreground hover:bg-surface-container-low"
                >
                  {t('updates.later')}
                </button>
              )}
              <button
                onClick={() => void requestUpdateInstall()}
                className="h-9 px-4 rounded-[10px] bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary-hover flex items-center gap-1.5"
              >
                <Download size={16} /> {t('updates.updateNow')}
              </button>
            </div>
          </div>
        </div>
      )}

      {status === 'confirm_work' && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="bg-card rounded-xl shadow-xl border border-border w-full max-w-md p-6 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-6 h-6 text-amber-500 shrink-0 mt-0.5" />
              <div>
                <h3 className="font-headline text-base font-bold text-foreground">{t('updates.openWorkTitle')}</h3>
                <p className="text-sm text-muted-foreground mt-1">{t('updates.openWorkDesc')}</p>
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                onClick={cancelWorkPrompt}
                className="h-10 px-4 rounded-[10px] border border-border text-sm text-foreground hover:bg-surface-container-low"
              >
                {t('updates.finishInvoiceBtn')}
              </button>
              <button
                onClick={() => void confirmSaveDraftAndUpdate()}
                className="h-10 px-4 rounded-[10px] bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary-hover"
              >
                {t('updates.saveDraftAndUpdateBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showProgressOrError && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="bg-card rounded-xl shadow-xl border border-border w-full max-w-md p-6 space-y-4">
            {status === 'error' ? (
              <>
                <div className="flex items-start gap-3">
                  <ShieldAlert className="w-6 h-6 text-destructive shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <h3 className="font-headline text-base font-bold text-destructive">{t('updates.failedTitle')}</h3>
                    <p className="text-sm text-foreground">{resolveUpdateErrorText(t, lastErrorCode)}</p>
                    {activeIncidentRef && (
                      <p className="text-xs text-muted-foreground font-mono">
                        {t('updates.failedDesc', { ref: activeIncidentRef })}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap justify-end gap-2 pt-2">
                  <button
                    onClick={() => openSupportWithIncident(activeIncidentRef)}
                    className="h-9 px-3 rounded-[10px] border border-border text-xs font-medium text-foreground hover:bg-surface-container-low flex items-center gap-1.5"
                  >
                    <LifeBuoy size={14} /> {t('updates.contactSupport')}
                  </button>
                  {!mandatoryBlocked && (
                    <button
                      onClick={cancelWorkPrompt}
                      className="h-9 px-4 rounded-[10px] border border-border text-sm text-muted-foreground hover:bg-surface-container-low"
                    >
                      {t('updates.later')}
                    </button>
                  )}
                  <button
                    onClick={() => void retryUpdate()}
                    className="h-9 px-4 rounded-[10px] bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary-hover flex items-center gap-1.5"
                  >
                    <RefreshCw size={15} /> {t('updates.retry')}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-3">
                  {status === 'ready_to_restart' ? (
                    <CheckCircle2 className="w-6 h-6 text-emerald-500 shrink-0" />
                  ) : (
                    <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin shrink-0" />
                  )}
                  <h3 className="text-base font-semibold text-foreground">
                    {status === 'saving_work'
                      ? t('updates.savingWork')
                      : status === 'downloading'
                        ? t('updates.downloading')
                        : status === 'installing'
                          ? t('updates.installing')
                          : t('updates.readyToRestart')}
                  </h3>
                </div>
                {status === 'downloading' && (
                  <div className="space-y-1.5">
                    <div className="w-full h-2.5 bg-muted rounded-full overflow-hidden">
                      <div
                        className="h-full bg-primary transition-all duration-200"
                        style={{ width: `${downloadProgress.percent ?? 15}%` }}
                      />
                    </div>
                    <p className="text-xs text-muted-foreground font-mono text-end">
                      {downloadProgress.percent !== null ? `${downloadProgress.percent}%` : `${Math.round(downloadProgress.downloadedBytes / 1024)} KB`}
                    </p>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
