import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound, ShieldCheck, ShieldAlert, Copy, Check, Trash2, Users, RefreshCw } from 'lucide-react';
import { useLicense } from '@/context/LicenseContext';
import { useApp } from '@/context/AppContext';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { CodeToken } from '@/components/ui/CodeToken';
import { Button } from '@/components/ui/button';

export function LicenseSettings() {
  const { i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { info, loading, retrying, teamId, retryVerification, activate, deactivate, trialDaysLeft } = useLicense();
  const { showToast } = useApp();
  const [keyInput, setKeyInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [copiedFp, setCopiedFp] = useState(false);
  const [copiedTeam, setCopiedTeam] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const handleRetryVerification = async () => {
    setFeedback(null);
    const refreshed = await retryVerification();
    if (!refreshed) return;
    if (!refreshed.isReadOnly) {
      const msg = isRTL
        ? 'تم التحقق من حالة الترخيص بنجاح — تم استئناف التعديل والحفظ.'
        : 'License verified successfully — editing and saving resumed.';
      setFeedback({ type: 'success', message: msg });
      showToast(msg, 'success');
    } else if (refreshed.status === 'unverified') {
      const msg = isRTL
        ? 'تعذّر التحقق من الترخيص حالياً. تأكد من الاتصال بالإنترنت أو أعد تسجيل الدخول.'
        : 'Still unable to verify license. Check your internet connection or sign in again.';
      setFeedback({ type: 'error', message: msg });
      showToast(msg, 'error');
    } else {
      const msg = isRTL
        ? 'حالة الترخيص منتهية أو موقوفة — أدخل مفتاح التفعيل للمتابعة.'
        : 'License is expired or suspended — enter an activation key to continue.';
      setFeedback({ type: 'error', message: msg });
      showToast(msg, 'warning');
    }
  };

  const handleCopy = async (value: string | null | undefined, kind: 'fp' | 'team') => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      if (kind === 'fp') {
        setCopiedFp(true);
        showToast(isRTL ? 'تم نسخ بصمة الجهاز بنجاح' : 'Device fingerprint copied', 'success');
        setTimeout(() => setCopiedFp(false), 2000);
      } else {
        setCopiedTeam(true);
        showToast(isRTL ? 'تم نسخ معرّف الفريق بنجاح' : 'Team ID copied', 'success');
        setTimeout(() => setCopiedTeam(false), 2000);
      }
    } catch {
      showToast(isRTL ? 'تعذر النسخ إلى الحافظة' : 'Could not copy to clipboard', 'error');
    }
  };

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = keyInput.trim();
    if (!cleaned) {
      const msg = isRTL ? 'أدخل كود أو مفتاح التفعيل أولاً.' : 'Enter an activation code or key first.';
      setFeedback({ type: 'error', message: msg });
      showToast(msg, 'warning');
      return;
    }
    setFeedback(null);
    setSubmitting(true);
    try {
      const res = await activate(cleaned);
      if (res.ok) {
        const msg = isRTL ? 'تم تفعيل الترخيص بنجاح!' : 'License activated successfully!';
        setFeedback({ type: 'success', message: msg });
        showToast(msg, 'success');
        setKeyInput('');
      } else {
        const msg = res.error || (isRTL ? 'مفتاح التفعيل غير صالح.' : 'Invalid activation key.');
        setFeedback({ type: 'error', message: msg });
        showToast(msg, 'error');
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : isRTL
            ? 'تعذّر التحقق من مفتاح التفعيل — حاول مجدداً.'
            : 'Failed to verify activation key — please try again.';
      setFeedback({ type: 'error', message: msg });
      showToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeactivate = () => {
    deactivate();
    setFeedback(null);
    showToast(
      isRTL
        ? 'تم إلغاء تفعيل الترخيص والعودة إلى وضع التجربة'
        : 'License deactivated; returned to trial mode',
      'info',
    );
  };

  if (loading || !info) return null;

  const isActivated = info.status === 'active';
  const isExpired = info.status === 'expired' || info.isReadOnly;
  const scopeLabel =
    info.scope === 'team'
      ? isRTL
        ? 'الفريق بالكامل'
        : 'Entire Team'
      : isRTL
        ? 'جهاز واحد'
        : 'Single Device';
  const validityLabel =
    info.isLifetime || !info.expiryAt
      ? isRTL
        ? 'مدى الحياة'
        : 'Lifetime'
      : isRTL
        ? `حتى ${info.expiryAt.slice(0, 10)}`
        : `Until ${info.expiryAt.slice(0, 10)}`;

  return (
    <div className="bg-card rounded-2xl border border-border p-5 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <div
            className={`p-2.5 rounded-xl shrink-0 ${
              isActivated
                ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                : isExpired
                  ? 'bg-destructive/10 text-destructive'
                  : 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
            }`}
          >
            {isActivated ? <ShieldCheck className="w-5 h-5" /> : <ShieldAlert className="w-5 h-5" />}
          </div>
          <div>
            <h3 className="text-base font-bold text-foreground">
              {isRTL ? 'حالة الترخيص والتفعيل — Fatora ERP' : 'License & Activation Status — Fatora ERP'}
            </h3>
            <p className="text-xs text-muted-foreground">
              {info.status === 'unverified'
                ? (isRTL ? 'اتصل بالإنترنت للتحقق من فترة تجربة الشركة أو أدخل مفتاح التفعيل.' : 'Reconnect to verify your company trial or enter a license key.')
                : isActivated
                ? isRTL
                  ? `مرخّص لـ ${info.customerName || 'النسخة الاحترافية'} (${validityLabel} — ${scopeLabel})`
                  : `Licensed to ${info.customerName || 'Pro Edition'} (${validityLabel} — ${scopeLabel})`
                : isExpired
                  ? info.revokedReason
                    ? isRTL
                      ? `تم إيقاف الترخيص: ${info.revokedReason}`
                      : `License revoked: ${info.revokedReason}`
                    : isRTL
                      ? 'انتهت الفترة التجريبية — التطبيق حالياً في وضع القراءة فقط، أدخل مفتاح التفعيل للمتابعة.'
                      : 'Trial expired — application is currently read-only. Enter an activation key to continue.'
                  : isRTL
                    ? `نسخة تجريبية نشطة — متبقي ${trialDaysLeft} يوم`
                    : `Active trial — ${trialDaysLeft} day(s) remaining`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {isActivated && info.keyCode && <CodeToken>{info.keyCode}</CodeToken>}
          <StatusBadge
            tone={isActivated ? 'success' : isExpired ? 'error' : 'warning'}
            label={
              info.status === 'unverified'
                ? (isRTL ? 'تعذّر التحقق (للقراءة فقط)' : 'Unverified (Read-only)')
                : isActivated
                ? isRTL
                  ? `مفعّل (${scopeLabel})`
                  : `Active (${scopeLabel})`
                : isExpired
                  ? isRTL
                    ? 'منتهي (للقراءة فقط)'
                    : 'Expired (Read-only)'
                  : isRTL
                    ? `تجريبي (${trialDaysLeft} يوم)`
                    : `Trial (${trialDaysLeft}d)`
            }
          />
          <Button
            type="button"
            variant={info.status === 'unverified' || info.isReadOnly ? 'default' : 'outline'}
            size="sm"
            disabled={retrying}
            onClick={() => void handleRetryVerification()}
            data-license-retry
            className="gap-1.5 h-8 text-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} />
            <span>
              {retrying
                ? (isRTL ? 'جاري التحقق...' : 'Verifying...')
                : info.status === 'unverified'
                  ? (isRTL ? 'إعادة التحقق' : 'Retry Verification')
                  : (isRTL ? 'تحديث الحالة' : 'Re-verify Status')}
            </span>
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2">
        <div className="bg-surface-container-low border border-border/70 rounded-xl p-3 flex items-center justify-between gap-2 flex-wrap">
          <div className="text-xs text-muted-foreground flex items-center gap-1.5 flex-wrap">
            <span className="font-semibold text-foreground">
              {isRTL ? 'بصمة الجهاز (Device Fingerprint):' : 'Device Fingerprint:'}
            </span>
            <CodeToken className="select-all text-foreground">{info.deviceFingerprint}</CodeToken>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleCopy(info.deviceFingerprint, 'fp')}
            className="gap-1.5 h-8 text-xs"
          >
            {copiedFp ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedFp ? (isRTL ? 'تم النسخ' : 'Copied') : (isRTL ? 'نسخ البصمة' : 'Copy Fingerprint')}</span>
          </Button>
        </div>

        {teamId && (
          <div className="bg-primary/5 border border-primary/25 rounded-xl p-3 flex items-center justify-between gap-2 flex-wrap">
            <div className="text-xs text-foreground flex items-center gap-1.5 flex-wrap">
              <Users className="w-3.5 h-3.5 text-primary shrink-0" />
              <span className="font-semibold">
                {isRTL ? 'معرّف الفريق (لتفعيل الفريق بالكامل):' : 'Team ID (for team-wide activation):'}
              </span>
              <CodeToken className="select-all text-primary">{teamId}</CodeToken>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleCopy(teamId, 'team')}
              className="gap-1.5 h-8 text-xs border-primary/30 text-primary hover:bg-primary/10"
            >
              {copiedTeam ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedTeam ? (isRTL ? 'تم النسخ' : 'Copied') : (isRTL ? 'نسخ معرّف الفريق' : 'Copy Team ID')}</span>
            </Button>
          </div>
        )}
      </div>

      <form onSubmit={handleActivate} className="space-y-2">
        <label className="block text-xs font-semibold text-foreground">
          {isRTL
            ? 'أدخل كود التفعيل (FTR-XXXX-XXXX-XXXX) أو مفتاح التفعيل الكامل (payload.signature):'
            : 'Enter activation code (FTR-XXXX-XXXX-XXXX) or full license key (payload.signature):'}
        </label>
        <div className="flex gap-2 flex-wrap sm:flex-nowrap">
          <input
            type="text"
            value={keyInput}
            onChange={(e) => {
              setKeyInput(e.target.value);
              if (feedback) setFeedback(null);
            }}
            placeholder={isRTL ? 'FTR-XXXX-XXXX-XXXX  أو  eyJ...' : 'FTR-XXXX-XXXX-XXXX  or  eyJ...'}
            dir="ltr"
            className="flex-1 border border-border bg-card text-foreground rounded-xl px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/30"
          />
          <Button type="submit" disabled={submitting} className="gap-2">
            <KeyRound className="w-4 h-4" />
            <span>
              {submitting
                ? isRTL
                  ? 'جاري التحقق...'
                  : 'Verifying...'
                : isRTL
                  ? 'تفعيل الترخيص'
                  : 'Activate License'}
            </span>
          </Button>
          {isActivated && (
            <Button type="button" variant="destructive" size="sm" onClick={handleDeactivate} className="gap-1.5">
              <Trash2 className="w-4 h-4" />
              <span>{isRTL ? 'إلغاء التفعيل' : 'Deactivate'}</span>
            </Button>
          )}
        </div>
        {feedback && (
          <div
            role="alert"
            className={`mt-2 rounded-xl px-3 py-2.5 text-xs font-semibold border ${
              feedback.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : 'bg-destructive/10 border-destructive/30 text-destructive'
            }`}
          >
            {feedback.message}
          </div>
        )}
      </form>
    </div>
  );
}
