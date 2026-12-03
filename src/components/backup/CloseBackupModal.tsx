import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Clock, Database, Download, Loader2, LogOut, X } from 'lucide-react';

export const CLOSE_BACKUP_COUNTDOWN_SECONDS = 60;

interface CloseBackupModalProps {
  isOpen: boolean;
  saving: boolean;
  onBackupAndClose: () => Promise<void>;
  onDeclineAndClose: () => Promise<void>;
  onCancelStay: () => void;
}

export function CloseBackupModal({
  isOpen,
  saving,
  onBackupAndClose,
  onDeclineAndClose,
  onCancelStay,
}: CloseBackupModalProps) {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const [secondsLeft, setSecondsLeft] = useState(CLOSE_BACKUP_COUNTDOWN_SECONDS);
  const autoClosedRef = useRef(false);

  useEffect(() => {
    if (!isOpen) {
      setSecondsLeft(CLOSE_BACKUP_COUNTDOWN_SECONDS);
      autoClosedRef.current = false;
      return;
    }

    if (saving) return;

    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [isOpen, saving]);

  useEffect(() => {
    if (!isOpen || saving || secondsLeft > 0 || autoClosedRef.current) return;
    autoClosedRef.current = true;
    void onDeclineAndClose();
  }, [isOpen, onDeclineAndClose, saving, secondsLeft]);

  if (!isOpen) return null;

  const progressPct = Math.max(0, Math.min(100, (secondsLeft / CLOSE_BACKUP_COUNTDOWN_SECONDS) * 100));
  const formattedTime = `00:${String(secondsLeft).padStart(2, '0')}`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="close-backup-title"
      className="fixed inset-0 z-[95] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
    >
      <div
        dir={isRTL ? 'rtl' : 'ltr'}
        className="bg-card rounded-2xl border border-border shadow-2xl max-w-md w-full p-6 space-y-5 animate-in zoom-in-95 duration-200"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-primary/15 text-primary flex items-center justify-center shrink-0">
              <Database size={22} />
            </div>
            <div>
              <h3 id="close-backup-title" className="text-base font-bold text-foreground">
                {t('closeBackup.title')}
              </h3>
              <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                {t('closeBackup.subtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onCancelStay}
            className="p-1.5 rounded-lg hover:bg-accent text-muted-foreground disabled:opacity-40"
            aria-label={t('common.close')}
          >
            <X size={16} />
          </button>
        </div>

        {/* 60-Second Countdown Bar */}
        <div className="rounded-xl border border-border bg-muted/30 p-3.5 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 font-medium text-foreground">
              <Clock size={14} className="text-primary" />
              <span>{t('closeBackup.countdownLabel', { seconds: secondsLeft })}</span>
            </span>
            <span dir="ltr" className="font-mono font-bold text-primary">
              {formattedTime}
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
            <div
              className="h-full bg-primary transition-all duration-1000 ease-linear"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>

        <div className="space-y-2.5">
          <button
            type="button"
            disabled={saving}
            onClick={() => void onBackupAndClose()}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 disabled:opacity-60 transition"
          >
            {saving ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
            <span>{saving ? t('closeBackup.savingBtn') : t('closeBackup.saveAndCloseBtn')}</span>
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={() => void onDeclineAndClose()}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-destructive/40 text-destructive hover:bg-destructive/10 text-sm font-medium disabled:opacity-50 transition"
          >
            <LogOut size={15} />
            <span>{t('closeBackup.declineAndCloseBtn')}</span>
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={onCancelStay}
            className="w-full px-4 py-2 rounded-xl text-xs font-medium text-muted-foreground hover:bg-accent disabled:opacity-50 transition"
          >
            {t('closeBackup.stayBtn')}
          </button>
        </div>
      </div>
    </div>
  );
}
