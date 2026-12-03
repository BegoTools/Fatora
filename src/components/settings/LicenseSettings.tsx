import { useState } from 'react';
import { KeyRound, ShieldCheck, ShieldAlert, Copy, Check, Trash2, Users } from 'lucide-react';
import { useLicense } from '@/context/LicenseContext';
import { useApp } from '@/context/AppContext';

export function LicenseSettings() {
  const { info, loading, teamId, activate, deactivate, trialDaysLeft } = useLicense();
  const { showToast } = useApp();
  const [keyInput, setKeyInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [copiedFp, setCopiedFp] = useState(false);
  const [copiedTeam, setCopiedTeam] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const handleCopy = async (value: string | null | undefined, kind: 'fp' | 'team') => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      if (kind === 'fp') {
        setCopiedFp(true);
        showToast('تم نسخ بصمة الجهاز بنجاح', 'success');
        setTimeout(() => setCopiedFp(false), 2000);
      } else {
        setCopiedTeam(true);
        showToast('تم نسخ معرّف الفريق بنجاح', 'success');
        setTimeout(() => setCopiedTeam(false), 2000);
      }
    } catch {
      showToast('تعذر النسخ إلى الحافظة', 'error');
    }
  };

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = keyInput.trim();
    if (!cleaned) {
      const msg = 'أدخل كود أو مفتاح التفعيل أولاً.';
      setFeedback({ type: 'error', message: msg });
      showToast(msg, 'warning');
      return;
    }
    setFeedback(null);
    setSubmitting(true);
    try {
      const res = await activate(cleaned);
      if (res.ok) {
        const msg = 'تم تفعيل الترخيص بنجاح!';
        setFeedback({ type: 'success', message: msg });
        showToast(msg, 'success');
        setKeyInput('');
      } else {
        const msg = res.error || 'مفتاح التفعيل غير صالح.';
        setFeedback({ type: 'error', message: msg });
        showToast(msg, 'error');
      }
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : 'تعذّر التحقق من مفتاح التفعيل — حاول مجدداً.';
      setFeedback({ type: 'error', message: msg });
      showToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeactivate = () => {
    deactivate();
    setFeedback(null);
    showToast('تم إلغاء تفعيل الترخيص والعودة إلى وضع التجربة', 'info');
  };

  if (loading || !info) return null;

  const isActivated = info.status === 'active';
  const isExpired = info.status === 'expired' || info.isReadOnly;
  const scopeLabel = info.scope === 'team' ? 'الفريق بالكامل' : 'جهاز واحد';
  const validityLabel = info.isLifetime || !info.expiryAt ? 'مدى الحياة' : `حتى ${info.expiryAt.slice(0, 10)}`;

  return (
    <div className="bg-white dark:bg-card rounded-2xl border border-gray-200 dark:border-border p-5 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <div className={`p-2.5 rounded-xl ${isActivated ? 'bg-emerald-50 text-emerald-600' : isExpired ? 'bg-rose-50 text-rose-600' : 'bg-amber-50 text-amber-600'}`}>
            {isActivated ? <ShieldCheck className="w-5 h-5" /> : <ShieldAlert className="w-5 h-5" />}
          </div>
          <div>
            <h3 className="text-base font-bold text-gray-900 dark:text-foreground">حالة الترخيص والتفعيل — Fatora ERP</h3>
            <p className="text-xs text-gray-500 dark:text-muted-foreground">
              {isActivated
                ? `مرخّص لـ ${info.customerName || 'النسخة الاحترافية'} (${validityLabel} — ${scopeLabel})`
                : isExpired
                  ? info.revokedReason
                    ? `تم إيقاف الترخيص: ${info.revokedReason}`
                    : 'انتهت الفترة التجريبية — التطبيق حالياً في وضع القراءة فقط، أدخل مفتاح التفعيل للمتابعة.'
                  : `نسخة تجريبية نشطة — متبقي ${trialDaysLeft} يوم`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {isActivated && info.keyCode && (
            <span className="px-2.5 py-1 rounded-full text-xs font-mono font-semibold bg-slate-100 text-slate-700">
              {info.keyCode}
            </span>
          )}
          <span className={`px-3 py-1 rounded-full text-xs font-bold ${isActivated ? 'bg-emerald-100 text-emerald-700' : isExpired ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-700'}`}>
            {isActivated ? `مفعّل (${scopeLabel})` : isExpired ? 'منتهي (للقراءة فقط)' : `تجريبي (${trialDaysLeft} يوم)`}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2">
        <div className="bg-gray-50 dark:bg-muted/40 border border-gray-200 dark:border-border rounded-xl p-3 flex items-center justify-between gap-2 flex-wrap">
          <div className="text-xs text-gray-600 dark:text-muted-foreground">
            <span className="font-semibold text-gray-800 dark:text-foreground">بصمة الجهاز (Device Fingerprint): </span>
            <code className="font-mono text-gray-900 dark:text-foreground select-all">{info.deviceFingerprint}</code>
          </div>
          <button
            type="button"
            onClick={() => void handleCopy(info.deviceFingerprint, 'fp')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-card border border-gray-300 dark:border-border rounded-lg text-xs font-medium text-gray-700 dark:text-foreground hover:bg-gray-100 transition"
          >
            {copiedFp ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedFp ? 'تم النسخ' : 'نسخ البصمة'}</span>
          </button>
        </div>

        {teamId && (
          <div className="bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900 rounded-xl p-3 flex items-center justify-between gap-2 flex-wrap">
            <div className="text-xs text-indigo-900 dark:text-indigo-200 flex items-center gap-1.5 flex-wrap">
              <Users className="w-3.5 h-3.5 text-indigo-600" />
              <span className="font-semibold">معرّف الفريق (لتفعيل الفريق بالكامل): </span>
              <code className="font-mono select-all">{teamId}</code>
            </div>
            <button
              type="button"
              onClick={() => void handleCopy(teamId, 'team')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-card border border-indigo-300 dark:border-indigo-800 rounded-lg text-xs font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 transition"
            >
              {copiedTeam ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedTeam ? 'تم النسخ' : 'نسخ معرّف الفريق'}</span>
            </button>
          </div>
        )}
      </div>

      <form onSubmit={handleActivate} className="space-y-2">
        <label className="block text-xs font-semibold text-gray-700 dark:text-foreground">
          أدخل كود التفعيل (FTR-XXXX-XXXX-XXXX) أو مفتاح التفعيل الكامل (payload.signature):
        </label>
        <div className="flex gap-2 flex-wrap sm:flex-nowrap">
          <input
            type="text"
            value={keyInput}
            onChange={(e) => {
              setKeyInput(e.target.value);
              if (feedback) setFeedback(null);
            }}
            placeholder="FTR-XXXX-XXXX-XXXX  أو  eyJ..."
            dir="ltr"
            className="flex-1 border border-gray-300 dark:border-border dark:bg-background rounded-xl px-3 py-2 text-sm font-mono focus:ring-2 focus:ring-indigo-500 outline-none"
          />
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-sm font-bold transition"
          >
            <KeyRound className="w-4 h-4" />
            <span>{submitting ? 'جاري التحقق...' : 'تفعيل الترخيص'}</span>
          </button>
          {isActivated && (
            <button
              type="button"
              onClick={handleDeactivate}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-semibold transition"
            >
              <Trash2 className="w-4 h-4" />
              <span>إلغاء التفعيل</span>
            </button>
          )}
        </div>
        {feedback && (
          <div
            role="alert"
            className={`mt-2 rounded-xl px-3 py-2.5 text-xs font-semibold border ${
              feedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-200'
                : 'bg-rose-50 border-rose-200 text-rose-800 dark:bg-rose-950/40 dark:border-rose-800 dark:text-rose-200'
            }`}
          >
            {feedback.message}
          </div>
        )}
      </form>
    </div>
  );
}
