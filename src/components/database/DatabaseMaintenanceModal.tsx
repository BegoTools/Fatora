import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FocusTrap } from '@/components/ui/FocusTrap';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { forceOverwriteTenantState } from '@/db';
import { clearTransactionsOnly, resetCompanyDatabaseAsync } from '@/services/databaseMaintenance';
import { Database, AlertOctagon, RefreshCw, Trash2 } from 'lucide-react';

export function DatabaseMaintenanceModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { state, dispatch, showToast, readOnly } = useApp();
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
    if (readOnly) {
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
        dispatch({ type: 'COMMIT_STATE', payload: cleaned });
        const syncRes = await forceOverwriteTenantState(cleaned);
        showToast(
          syncRes.cloudSynced
            ? t('database.transactionsCleared')
            : (isRTL ? 'تم مسح الحركات محليًا وفي انتظار المزامنة السحابية.' : 'Transactions cleared locally; pending cloud sync.'),
          syncRes.cloudSynced ? 'success' : 'warning',
        );
      } else if (mode === 'entire') {
        const res = await resetCompanyDatabaseAsync(state.data, actor, { preserveCompanyProfile });
        dispatch({ type: 'SET_STATE', payload: res.state });
        showToast(
          res.cloudSynced
            ? (isRTL ? 'تم تصفير جميع بيانات الشركة محليًا وعلى قاعدة البيانات السحابية بنجاح.' : 'All company data was reset locally and in the cloud database.')
            : t('database.factoryResetSuccess'),
          'success',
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

  return (
    <FocusTrap>
    <div role="dialog" aria-modal="true" className={`fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center p-4 ${isRTL ? 'dir-rtl text-right' : 'dir-ltr text-left'}`}>
      <div className="bg-card text-foreground border border-border rounded-2xl max-w-md w-full p-6 shadow-xl space-y-4">
        <div className="flex items-center gap-3 border-b border-border pb-3">
          <div className="p-2 bg-rose-50 dark:bg-rose-950/50 text-rose-600 rounded-xl">
            <Database className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-lg font-bold">{t('database.maintenanceTools')}</h3>
            <p className="text-xs text-muted-foreground">{t('database.maintenanceSubtitle')}</p>
          </div>
        </div>

        {!isOwner ? (
          <div className="p-3 bg-rose-100/70 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200 rounded-xl text-xs">
            {isRTL ? 'صلاحية مالك المتجر مطلوبة للوصول إلى أدوات صيانة قاعدة البيانات.' : 'Store owner permission is required to access database maintenance tools.'}
          </div>
        ) : !mode ? (
          <div className="space-y-3">
            <button
              onClick={() => setMode('transactions')}
              className={`w-full p-4 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/30 hover:bg-amber-100/60 transition space-y-1 ${isRTL ? 'text-right' : 'text-left'}`}
            >
              <div className="font-bold text-amber-900 dark:text-amber-200 flex items-center gap-2">
                <RefreshCw className="w-4 h-4 text-amber-600" />
                <span>{isRTL ? 'مسح الحركات والعمليات المالية فقط (سنة مالية جديدة)' : 'Clear Transactions Only (New Fiscal Year)'}</span>
              </div>
              <p className="text-xs text-amber-700 dark:text-amber-300">
                {t('database.clearTransactionsDesc')}
              </p>
            </button>

            <button
              onClick={() => setMode('entire')}
              className={`w-full p-4 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50/60 dark:bg-rose-950/30 hover:bg-rose-100/60 transition space-y-1 ${isRTL ? 'text-right' : 'text-left'}`}
            >
              <div className="font-bold text-rose-900 dark:text-rose-200 flex items-center gap-2">
                <Trash2 className="w-4 h-4 text-rose-600" />
                <span>{isRTL ? 'تصفير وإعادة ضبط المصنع الشامل (حذف الكل)' : 'Full Factory Reset (Delete Everything)'}</span>
              </div>
              <p className="text-xs text-rose-700 dark:text-rose-300">
                {t('database.factoryResetDesc')}
              </p>
            </button>
          </div>
        ) : (
          <div className="space-y-3 text-sm">
            <div className="p-3 bg-rose-100/70 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200 rounded-xl flex items-center gap-2 text-xs">
              <AlertOctagon className="w-5 h-5 text-rose-600 shrink-0" />
              <span>
                {t('database.warningIrreversible')}
              </span>
            </div>

            {mode === 'transactions' && (
              <label className="flex items-center gap-2 p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={preserveBalances}
                  onChange={e => setPreserveBalances(e.target.checked)}
                  className="rounded border-amber-400"
                />
                <span>{isRTL ? 'ترحيل أرصدة العملاء والموردين والخزينة كأرصدة افتتاحية للسنة الجديدة' : 'Carry forward customer, supplier, and treasury balances as opening balances'}</span>
              </label>
            )}

            {mode === 'entire' && (
              <label className="flex items-center gap-2 p-2.5 rounded-xl bg-muted/40 border border-border text-xs text-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={preserveCompanyProfile}
                  onChange={e => setPreserveCompanyProfile(e.target.checked)}
                  className="rounded border-border"
                />
                <span>{isRTL ? 'الإبقاء على اسم وإعدادات الشركة وتصميم الفاتورة مع تصفير كل البيانات الأخرى' : 'Keep company profile settings and invoice design while resetting all other data'}</span>
              </label>
            )}

            <div>
              <label className="block font-medium mb-1">
                {t('database.typeWord')} <span className="font-bold text-rose-600">"{t('database.confirmWord')}"</span> {t('database.toContinue')}:
              </label>
              <input
                type="text"
                placeholder={isRTL ? `اكتب "${t('database.confirmWord')}" هنا` : `Type "${t('database.confirmWord')}" here`}
                value={confirmText}
                onChange={e => setConfirmText(e.target.value)}
                className="w-full border border-border bg-background rounded-xl p-2.5 text-center font-bold text-base"
              />
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-3 border-t border-border">
          <button
            disabled={busy}
            onClick={() => {
              setMode(null);
              onClose();
            }}
            className="px-4 py-2 text-muted-foreground bg-muted rounded-xl text-sm disabled:opacity-50 hover:bg-accent"
          >
            {t('common.cancel')}
          </button>
          {isOwner && mode && (
            <button
              disabled={busy}
              onClick={() => void handleExecute()}
              className="px-5 py-2 text-white bg-rose-600 hover:bg-rose-700 rounded-xl text-sm font-bold transition disabled:opacity-50"
            >
              {busy ? (isRTL ? 'جاري التصفير...' : 'Resetting...') : t('database.confirmExecution')}
            </button>
          )}
        </div>
      </div>
    </div>
    </FocusTrap>
  );
}
