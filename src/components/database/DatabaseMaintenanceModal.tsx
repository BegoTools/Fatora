import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { forceOverwriteTenantState } from '@/db';
import { clearTransactionsOnly, resetCompanyDatabaseAsync } from '@/services/databaseMaintenance';
import { Database, AlertOctagon, RefreshCw, Trash2 } from 'lucide-react';
import { ModalShell } from '@/components/ui/ModalShell';
import { Button } from '@/components/ui/button';

export function DatabaseMaintenanceModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { state, replaceState, showToast, readOnly, mandatoryUpdateLock } = useApp();
  const { isOwner, user } = useAuth();
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const [confirmText, setConfirmText] = useState('');
  const [mode, setMode] = useState<'transactions' | 'entire' | null>(null);
  const [preserveBalances, setPreserveBalances] = useState(true);
  const [preserveCompanyProfile, setPreserveCompanyProfile] = useState(true);
  const [busy, setBusy] = useState(false);

  if (!isOpen) return null;

  const handleExecute = async () => {
    if (busy) return;
    if (!isOwner) {
      showToast(isRTL ? 'صلاحية المالك مطلوبة لتنفيذ هذه العملية.' : 'Owner permission is required for this operation.', 'error');
      return;
    }
    if (readOnly || mandatoryUpdateLock) {
      showToast(isRTL ? 'التطبيق في وضع القراءة فقط.' : 'Application is in read-only mode.', 'error');
      return;
    }
    if (confirmText !== t('database.confirmWord')) {
      showToast(t('database.typeConfirmToStart'), 'error');
      return;
    }

    setBusy(true);
    try {
      const actor = { isOwner, readOnly, actorName: user?.name || 'Owner' };
      if (mode === 'transactions') {
        const cleaned = clearTransactionsOnly(state.data, actor, { preserveBalances });
        const syncRes = await forceOverwriteTenantState(cleaned, user?.teamId ?? null);
        if (!syncRes.ok) throw new Error(syncRes.error || 'Unable to save changes');
        if (!replaceState(cleaned, 'maintenance')) throw new Error(isRTL ? 'صلاحية المالك مطلوبة لتنفيذ هذه العملية.' : 'Owner permission is required for this operation.');
        showToast(
          syncRes.cloudSynced
            ? t('database.transactionsCleared')
            : (isRTL ? 'تم مسح الحركات محليًا وفي انتظار المزامنة السحابية.' : 'Transactions cleared locally; pending cloud sync.'),
          syncRes.cloudSynced ? 'success' : 'warning',
        );
      } else if (mode === 'entire') {
        const res = await resetCompanyDatabaseAsync(state.data, actor, { preserveCompanyProfile });
        if (!replaceState(res.state, 'maintenance')) throw new Error(isRTL ? 'صلاحية المالك مطلوبة لتنفيذ هذه العملية.' : 'Owner permission is required for this operation.');
        showToast(
          res.cloudSynced
            ? (isRTL ? 'تم تصفير جميع بيانات الشركة محليًا وعلى قاعدة البيانات السحابية بنجاح.' : 'All company data was reset locally and in the cloud database.')
            : (isRTL ? 'تم التصفير محليًا فقط. راجع المزامنة.' : 'Reset saved locally only. Check sync.'),
          res.cloudSynced ? 'success' : 'warning',
        );
      }
      setMode(null);
      setConfirmText('');
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : (isRTL ? 'تعذر تنفيذ عملية الصيانة.' : 'Could not execute maintenance operation.'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleClose = () => {
    if (busy) return;
    setMode(null);
    setConfirmText('');
    onClose();
  };

  return (
    <ModalShell
      open
      onClose={handleClose}
      preventClose={busy}
      size="md"
      title={t('database.maintenanceTools')}
      subtitle={t('database.maintenanceSubtitle')}
      icon={<Database className="w-5 h-5 text-destructive" />}
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={handleClose}>
            {t('common.cancel')}
          </Button>
          {isOwner && mode && (
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={() => void handleExecute()}
              className="gap-1.5"
            >
              <span>{busy ? (isRTL ? 'جاري التصفير...' : 'Resetting...') : t('database.confirmExecution')}</span>
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        {!isOwner ? (
          <div className="p-3 bg-destructive/10 border border-destructive/30 text-destructive rounded-xl text-xs">
            {isRTL ? 'صلاحية مالك المتجر مطلوبة للوصول إلى أدوات صيانة قاعدة البيانات.' : 'Store owner permission is required to access database maintenance tools.'}
          </div>
        ) : !mode ? (
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => setMode('transactions')}
              className="w-full p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/15 transition text-start space-y-1"
            >
              <div className="font-bold text-amber-800 dark:text-amber-300 flex items-center gap-2 text-sm">
                <RefreshCw className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>{isRTL ? 'مسح الحركات والعمليات المالية فقط (سنة مالية جديدة)' : 'Clear Transactions Only (New Fiscal Year)'}</span>
              </div>
              <p className="text-xs text-amber-700 dark:text-amber-300/90">
                {t('database.clearTransactionsDesc')}
              </p>
            </button>

            <button
              type="button"
              onClick={() => setMode('entire')}
              className="w-full p-4 rounded-xl border border-destructive/30 bg-destructive/10 hover:bg-destructive/15 transition text-start space-y-1"
            >
              <div className="font-bold text-destructive flex items-center gap-2 text-sm">
                <Trash2 className="w-4 h-4 shrink-0" />
                <span>{isRTL ? 'تصفير وإعادة ضبط المصنع الشامل (حذف الكل)' : 'Full Factory Reset (Delete Everything)'}</span>
              </div>
              <p className="text-xs text-destructive/90">
                {t('database.factoryResetDesc')}
              </p>
            </button>
          </div>
        ) : (
          <div className="space-y-3 text-sm">
            <div className="p-3 bg-destructive/10 border border-destructive/30 text-destructive rounded-xl flex items-center gap-2 text-xs">
              <AlertOctagon className="w-5 h-5 shrink-0" />
              <span>{t('database.warningIrreversible')}</span>
            </div>

            {mode === 'transactions' && (
              <label className="flex items-center gap-2 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={preserveBalances}
                  onChange={e => setPreserveBalances(e.target.checked)}
                  className="rounded border-border accent-primary"
                />
                <span>{isRTL ? 'ترحيل أرصدة العملاء والموردين والخزينة كأرصدة افتتاحية للسنة الجديدة' : 'Carry forward customer, supplier, and treasury balances as opening balances'}</span>
              </label>
            )}

            {mode === 'entire' && (
              <label className="flex items-center gap-2 p-3 rounded-xl bg-surface-container-low border border-border text-xs text-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={preserveCompanyProfile}
                  onChange={e => setPreserveCompanyProfile(e.target.checked)}
                  className="rounded border-border accent-primary"
                />
                <span>{isRTL ? 'الإبقاء على اسم وإعدادات الشركة وتصميم الفاتورة مع تصفير كل البيانات الأخرى' : 'Keep company profile settings and invoice design while resetting all other data'}</span>
              </label>
            )}

            <div>
              <label className="block font-medium text-xs text-foreground mb-1">
                {t('database.typeWord')} <span className="font-bold text-destructive">"{t('database.confirmWord')}"</span> {t('database.toContinue')}:
              </label>
              <input
                type="text"
                placeholder={isRTL ? `اكتب "${t('database.confirmWord')}" هنا` : `Type "${t('database.confirmWord')}" here`}
                value={confirmText}
                onChange={e => setConfirmText(e.target.value)}
                className="w-full border border-border bg-card text-foreground rounded-xl p-2.5 text-center font-bold text-base focus:outline-none focus:ring-2 focus:ring-destructive/30"
              />
            </div>
          </div>
        )}
      </div>
    </ModalShell>
  );
}
