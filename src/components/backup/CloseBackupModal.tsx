import { FocusTrap } from '@/components/ui/FocusTrap';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Database, Download, Loader2, LogOut, X } from 'lucide-react';

interface CloseBackupModalProps {
  isOpen: boolean;
  saving: boolean;
  saveFailed: boolean;
  allowExport: boolean;
  onBackupAndClose: () => Promise<void>;
  onDeclineAndClose: () => Promise<void>;
  onCancelStay: () => void;
}

export function CloseBackupModal({
  isOpen,
  saving,
  saveFailed,
  allowExport,
  onBackupAndClose,
  onDeclineAndClose,
  onCancelStay,
}: CloseBackupModalProps) {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  if (!isOpen) return null;

  return (
    <FocusTrap>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="close-backup-title"
        onKeyDown={e => {
          if (e.key === 'Escape' && !saving) onCancelStay();
        }}
        className="fixed inset-0 z-[95] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
      >
        <div
          dir={isRTL ? 'rtl' : 'ltr'}
          className="bg-card rounded-xl border border-border shadow-2xl max-w-md w-full p-6 space-y-5 animate-in zoom-in-95 duration-200"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-[10px] bg-primary/12 text-primary flex items-center justify-center shrink-0">
                <Database size={22} />
              </div>
              <div>
                <h3 id="close-backup-title" className="font-headline text-base font-bold text-foreground">
                  {allowExport ? t('closeBackup.title') : isRTL ? 'إغلاق التطبيق؟' : 'Close the app?'}
                </h3>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                  {allowExport ? t('closeBackup.subtitle') : isRTL ? 'سنتحقق من حفظ البيانات قبل الإغلاق.' : 'Local storage will be verified before closing.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={onCancelStay}
              className="p-1.5 rounded-[8px] hover:bg-surface-container-low text-muted-foreground disabled:opacity-40"
              aria-label={t('common.close')}
            >
              <X size={16} />
            </button>
          </div>

          {saveFailed && (
            <div
              role="alert"
              className="flex items-start gap-2 p-3 rounded-[10px] border border-destructive/40 bg-error-container/30 text-destructive text-sm"
            >
              <AlertTriangle size={18} className="shrink-0 mt-0.5" />
              <span>{t('closeBackup.failed')}</span>
            </div>
          )}

          <div className="space-y-2.5">
            {allowExport && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void onBackupAndClose()}
                className="w-full h-10 flex items-center justify-center gap-2 px-4 rounded-[10px] bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary-hover disabled:opacity-60 transition-colors"
              >
                {saving ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
                <span>{saving ? t('closeBackup.savingBtn') : t('closeBackup.saveAndCloseBtn')}</span>
              </button>
            )}

            <button
              type="button"
              disabled={saving}
              onClick={() => void onDeclineAndClose()}
              className="w-full h-10 flex items-center justify-center gap-2 px-4 rounded-[10px] border border-destructive/40 text-destructive hover:bg-destructive/10 text-sm font-medium disabled:opacity-50 transition-colors"
            >
              <LogOut size={15} />
              <span>{allowExport ? t('closeBackup.declineAndCloseBtn') : t('common.close')}</span>
            </button>

            <button
              type="button"
              disabled={saving}
              onClick={onCancelStay}
              className="w-full h-9 px-4 rounded-[10px] text-xs font-medium text-muted-foreground hover:bg-surface-container-low disabled:opacity-50 transition-colors"
            >
              {t('closeBackup.stayBtn')}
            </button>
          </div>
        </div>
      </div>
    </FocusTrap>
  );
}
