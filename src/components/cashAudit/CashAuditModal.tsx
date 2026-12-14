import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { awaitLatestCloudSync } from '@/db';
import { round2 } from '@/services/tax';
import { performCashAudit } from '@/services/cashAudit';
import { isTreasuryAccountLocked } from '@/services/treasuryControls';
import { DollarSign, CheckCircle2, AlertTriangle, ShieldAlert } from 'lucide-react';
import { ModalShell } from '@/components/ui/ModalShell';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/StatusBadge';

export function CashAuditModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { state, tryCommit, showToast, readOnly } = useApp();
  const { user, can } = useAuth();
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

    if (!can('treasury', 'create')) {
      showToast(isRTL ? 'ليست لديك صلاحية تنفيذ جرد الخزينة.' : 'You do not have permission to run cash audits.', 'error');
      return;
    }
    try {
      const payload = {
        treasuryAccount: currentTreasury,
        actualCashBalance,
        notes,
        createdBy: user?.name || 'System',
      };
      const { auditRecord } = performCashAudit(state.data, payload);

      if (!tryCommit({ type: 'CASH_AUDIT', payload })) return;
      const persist = await awaitLatestCloudSync();

      if (!persist.localOk) {
        showToast(isRTL ? 'تعذر تأكيد حفظ الجرد. استخدم إعادة الحفظ.' : 'Audit save unverified. Use Retry save.', 'error');
      } else if (persist.conflict) {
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
    <ModalShell
      open
      onClose={onClose}
      size="md"
      title={t('cashAudit.title')}
      subtitle={t('cashAudit.subtitle')}
      icon={<DollarSign className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />}
      headerActions={
        isLocked ? (
          <StatusBadge tone="error" label={isRTL ? 'الخزينة مغلقة' : 'Account Locked'} />
        ) : undefined
      }
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            onClick={() => void handleAudit()}
            disabled={isLocked || !isValidActual}
            className="bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>{isLocked ? (isRTL ? 'الخزينة مغلقة' : 'Account Locked') : t('cashAudit.confirmAudit')}</span>
          </Button>
        </div>
      }
    >
      <div className="space-y-4 text-sm">
        <div>
          <label className="block text-xs font-medium text-muted-foreground mb-1">{t('cashAudit.selectTreasury')}</label>
          <select
            value={selectedTreasuryId}
            onChange={e => {
              setSelectedTreasuryId(e.target.value);
              setActualCashInput('');
            }}
            className="w-full border border-border rounded-lg p-2.5 bg-card text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
          >
            {treasuries.map(treasury => (
              <option key={treasury.id} value={treasury.id}>
                {isRTL ? (treasury.nameAr || treasury.name) : treasury.name} ({t('cashAudit.bookBalance')}: {treasury.balance.toFixed(2)} {currencyLabel})
              </option>
            ))}
          </select>
        </div>

        <div className="bg-surface-container-low p-4 rounded-xl space-y-3 border border-border/70">
          <div className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">{t('cashAudit.currentBookBalance')}:</span>
            <bdi dir="ltr" className="bidi-isolate font-bold font-mono text-foreground">
              {bookBalance.toFixed(2)} {currencyLabel}
            </bdi>
          </div>

          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">{t('cashAudit.actualCashBalance')}</label>
            <input
              type="number"
              min={0}
              step="0.01"
              placeholder={isRTL ? 'أدخل المبلغ الفعلي في الخزينة' : 'Enter actual counted balance'}
              value={actualCashInput}
              onChange={e => setActualCashInput(e.target.value)}
              className="w-full border border-border rounded-lg p-2.5 font-bold text-lg font-numeric placeholder:font-sans placeholder:font-normal placeholder:text-sm text-emerald-700 dark:text-emerald-400 bg-card focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
            />
          </div>
        </div>

        {isValidActual &&
          (difference === 0 ? (
            <div className="p-3 border border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 rounded-xl flex items-center gap-2 text-xs font-semibold">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>{t('cashAudit.balanceMatched')}</span>
            </div>
          ) : difference < 0 ? (
            <div className="p-3 border border-destructive/30 bg-destructive/10 text-destructive rounded-xl flex items-center gap-2 text-xs font-semibold">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                {t('cashAudit.deficitAmount')}:{' '}
                <bdi dir="ltr" className="bidi-isolate font-mono">
                  {Math.abs(difference).toFixed(2)} {currencyLabel}
                </bdi>
              </span>
            </div>
          ) : (
            <div className="p-3 border border-primary/30 bg-primary/10 text-primary rounded-xl flex items-center gap-2 text-xs font-semibold">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>
                {t('cashAudit.surplusAmount')}:{' '}
                <bdi dir="ltr" className="bidi-isolate font-mono">
                  {difference.toFixed(2)} {currencyLabel}
                </bdi>
              </span>
            </div>
          ))}

        <div>
          <label className="block text-xs font-medium text-muted-foreground mb-1">{t('cashAudit.auditNotes')}</label>
          <input
            type="text"
            placeholder={t('cashAudit.notesPlaceholder')}
            value={notes}
            onChange={e => setNotes(e.target.value)}
            className="w-full border border-border rounded-lg p-2.5 text-sm bg-card text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
          />
        </div>
      </div>
    </ModalShell>
  );
}
