import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FocusTrap } from '@/components/ui/FocusTrap';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { awaitLatestCloudSync } from '@/db';
import { round2 } from '@/services/tax';
import { performCashAudit } from '@/services/cashAudit';
import { isTreasuryAccountLocked } from '@/services/treasuryControls';
import { DollarSign, CheckCircle2, AlertTriangle, ShieldAlert } from 'lucide-react';

export function CashAuditModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { state, dispatch, showToast, readOnly } = useApp();
  const { user } = useAuth();
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const treasuries = state.data.treasuryAccounts || [];
  const currencyLabel = state.data.company.currencySymbol || state.data.company.currency || '';

  const [selectedTreasuryId, setSelectedTreasuryId] = useState(treasuries[0]?.id || '');
  const [actualCashInput, setActualCashInput] = useState<string>('');
  const [notes, setNotes] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const acc = (state.data.treasuryAccounts || []).find(tr => tr.id === selectedTreasuryId) || (state.data.treasuryAccounts || [])[0];
    if (acc && !selectedTreasuryId) {
      setSelectedTreasuryId(acc.id);
    }
    setActualCashInput('');
    setNotes('');
  }, [isOpen, state.data.treasuryAccounts, selectedTreasuryId]);

  if (!isOpen) return null;

  const currentTreasury = treasuries.find(tr => tr.id === selectedTreasuryId) || treasuries[0];
  const isLocked = currentTreasury ? isTreasuryAccountLocked(state.data, currentTreasury.id) : false;
  const bookBalance = round2(currentTreasury ? currentTreasury.balance : 0);
  const parsedActual = actualCashInput.trim() === '' ? NaN : Number(actualCashInput);
  const isValidActual = Number.isFinite(parsedActual) && parsedActual >= 0;
  const actualCashBalance = isValidActual ? round2(parsedActual) : 0;
  const difference = isValidActual ? round2(actualCashBalance - bookBalance) : 0;

  const handleAudit = async () => {
    if (!currentTreasury) return;
    if (readOnly) {
      showToast(isRTL ? 'التطبيق في وضع القراءة فقط.' : 'Application is in read-only mode.', 'warning');
      return;
    }
    if (!isValidActual) {
      showToast(isRTL ? 'أدخل الرصيد النقدي الفعلي المعدود' : 'Enter the actual counted cash balance', 'error');
      return;
    }
    if (isLocked) {
      showToast(
        isRTL
          ? 'هذه الخزينة مغلقة حالياً لإغلاق الوردية ولا يمكن جردها قبل إعادة الفتح.'
          : 'This treasury account shift is closed and cannot be audited until reopened.',
        'error',
      );
      return;
    }

    try {
      const { updatedState, auditRecord } = performCashAudit(state.data, {
        treasuryAccount: currentTreasury,
        actualCashBalance,
        notes,
        createdBy: user?.name || 'System',
      });

      dispatch({ type: 'COMMIT_STATE', payload: updatedState });
      const persist = await awaitLatestCloudSync();

      if (persist.conflict) {
        showToast(isRTL ? 'تعارض في المزامنة — تم حفظ الجرد محليًا فقط.' : 'Sync conflict — cash audit saved locally only.', 'error');
      } else if (!persist.cloudOk) {
        showToast(isRTL ? 'تم حفظ الجرد محليًا وفي انتظار المزامنة السحابية.' : 'Cash audit saved locally; pending cloud sync.', 'warning');
      } else if (auditRecord.status === 'matched') {
        showToast(t('cashAudit.matchedSuccess'), 'success');
      } else if (auditRecord.status === 'deficit') {
        showToast(t('cashAudit.deficitRecorded', { amount: Math.abs(auditRecord.difference) }), 'warning');
      } else {
        showToast(t('cashAudit.surplusRecorded', { amount: auditRecord.difference }), 'info');
      }

      onClose();
    } catch (error) {
      showToast(error instanceof Error ? error.message : (isRTL ? 'تعذر تنفيذ جرد الخزينة.' : 'Could not complete cash audit.'), 'error');
    }
  };

  return (
    <FocusTrap>
    <div role="dialog" aria-modal="true" className={`fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center p-4 ${isRTL ? 'dir-rtl text-right' : 'dir-ltr text-left'}`}>
      <div className="bg-card text-foreground border border-border rounded-2xl max-w-md w-full p-6 shadow-xl space-y-4">
        <div className="flex items-center gap-3 border-b border-border pb-3">
          <div className="p-2 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 rounded-xl">
            <DollarSign className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-lg font-bold">{t('cashAudit.title')}</h3>
            <p className="text-xs text-muted-foreground">{t('cashAudit.subtitle')}</p>
          </div>
        </div>

        <div className="space-y-3 text-sm">
          <div>
            <label className="block font-medium mb-1">{t('cashAudit.selectTreasury')}</label>
            <select
              value={selectedTreasuryId}
              onChange={e => {
                setSelectedTreasuryId(e.target.value);
                setActualCashInput('');
              }}
              className="w-full border border-border rounded-xl p-2.5 bg-background text-sm outline-none"
            >
              {treasuries.map(treasury => (
                <option key={treasury.id} value={treasury.id}>
                  {isRTL ? (treasury.nameAr || treasury.name) : treasury.name} ({t('cashAudit.bookBalance')}: {treasury.balance.toFixed(2)} {currencyLabel})
                </option>
              ))}
            </select>
          </div>

          <div className="bg-muted/40 p-4 rounded-xl space-y-2 border border-border">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">{t('cashAudit.currentBookBalance')}:</span>
              <span className="font-bold font-mono">{bookBalance.toFixed(2)} {currencyLabel}</span>
            </div>

            <div>
              <label className="block font-medium mb-1 mt-2">{t('cashAudit.actualCashBalance')}</label>
              <input
                type="number"
                min={0}
                step="0.01"
                placeholder={isRTL ? 'أدخل المبلغ الفعلي في الخزينة' : 'Enter actual counted balance'}
                value={actualCashInput}
                onChange={e => setActualCashInput(e.target.value)}
                className="w-full border border-border rounded-xl p-2.5 font-bold text-lg font-mono text-emerald-700 dark:text-emerald-400 bg-background"
              />
            </div>
          </div>

          {/* Result Banner */}
          {isValidActual && (difference === 0 ? (
            <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 rounded-xl flex items-center gap-2 text-xs font-semibold">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>{t('cashAudit.balanceMatched')}</span>
            </div>
          ) : difference < 0 ? (
            <div className="p-3 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 rounded-xl flex items-center gap-2 text-xs font-semibold">
              <AlertTriangle className="w-4 h-4 text-rose-600" />
              <span>{t('cashAudit.deficitAmount')}: {Math.abs(difference).toFixed(2)} {currencyLabel}</span>
            </div>
          ) : (
            <div className="p-3 bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-200 rounded-xl flex items-center gap-2 text-xs font-semibold">
              <ShieldAlert className="w-4 h-4 text-blue-600" />
              <span>{t('cashAudit.surplusAmount')}: {difference.toFixed(2)} {currencyLabel}</span>
            </div>
          ))}

          <div>
            <label className="block font-medium mb-1">{t('cashAudit.auditNotes')}</label>
            <input
              type="text"
              placeholder={t('cashAudit.notesPlaceholder')}
              value={notes}
              onChange={e => setNotes(e.target.value)}
              className="w-full border border-border rounded-xl p-2.5 text-sm bg-background"
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-border">
          <button onClick={onClose} className="px-4 py-2 text-muted-foreground bg-muted rounded-xl text-sm font-medium hover:bg-accent">
            {t('common.cancel')}
          </button>
          <button
            onClick={() => void handleAudit()}
            disabled={isLocked || !isValidActual}
            className="px-5 py-2 text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-xl text-sm font-bold transition flex items-center gap-2"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>{isLocked ? (isRTL ? 'الخزينة مغلقة' : 'Account Locked') : t('cashAudit.confirmAudit')}</span>
          </button>
        </div>
      </div>
    </div>
    </FocusTrap>
  );
}
