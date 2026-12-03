import { useState } from 'react';
import { KeyRound, ShieldCheck, ShieldAlert, Copy, Check, Trash2 } from 'lucide-react';
import { useLicense } from '@/context/LicenseContext';
import { useApp } from '@/context/AppContext';

export function LicenseSettings() {
  const { info, loading, activate, deactivate, trialDaysLeft } = useLicense();
  const { showToast } = useApp();
  const [keyInput, setKeyInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [copiedFp, setCopiedFp] = useState(false);

  const handleCopyFingerprint = async () => {
    if (!info?.deviceFingerprint) return;
    try {
      await navigator.clipboard.writeText(info.deviceFingerprint);
      setCopiedFp(true);
      showToast('تم نسخ بصمة الجهاز بنجاح', 'success');
      setTimeout(() => setCopiedFp(false), 2000);
    } catch {
      showToast('تعذر نسخ بصمة الجهاز', 'error');
    }
  };

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = keyInput.trim();
    if (!cleaned) {
      showToast('أدخل مفتاح التفعيل أولاً', 'warning');
      return;
    }
    setSubmitting(true);
    try {
      const res = await activate(cleaned);
      if (res.ok) {
        showToast('تم تفعيل الترخيص بنجاح', 'success');
        setKeyInput('');
      } else {
        showToast(res.error || 'مفتاح التفعيل غير صالح', 'error');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeactivate = () => {
    deactivate();
    showToast('تم إلغاء تفعيل الترخيص والعودة إلى وضع التجربة', 'info');
  };

  if (loading || !info) return null;

  const isActivated = info.status === 'active';
  const isExpired = info.status === 'expired' || info.isReadOnly;

  return (
    <div className="bg-white rounded-2xl border border-gray-200 p-5 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <div className={`p-2.5 rounded-xl ${isActivated ? 'bg-emerald-50 text-emerald-600' : isExpired ? 'bg-rose-50 text-rose-600' : 'bg-amber-50 text-amber-600'}`}>
            {isActivated ? <ShieldCheck className="w-5 h-5" /> : <ShieldAlert className="w-5 h-5" />}
          </div>
          <div>
            <h3 className="text-base font-bold text-gray-900">حالة الترخيص والتفعيل — Fatora ERP</h3>
            <p className="text-xs text-gray-500">
              {isActivated
                ? `مرخّص لـ ${info.customerName || 'النسخة الاحترافية'}${info.expiryAt ? ` (حتى ${info.expiryAt.slice(0, 10)})` : ' (مدى الحياة)'}`
                : isExpired
                  ? 'انتهت الفترة التجريبية — التطبيق حالياً في وضع القراءة فقط، أدخل مفتاح التفعيل للمتابعة.'
                  : `نسخة تجريبية نشطة — متبقي ${trialDaysLeft} يوم`}
            </p>
          </div>
        </div>
        <span className={`px-3 py-1 rounded-full text-xs font-bold ${isActivated ? 'bg-emerald-100 text-emerald-700' : isExpired ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-700'}`}>
          {isActivated ? 'مفعّل' : isExpired ? 'منتهي (للقراءة فقط)' : `تجريبي (${trialDaysLeft} يوم)`}
        </span>
      </div>

      <div className="bg-gray-50 border border-gray-200 rounded-xl p-3 flex items-center justify-between gap-2 flex-wrap">
        <div className="text-xs text-gray-600">
          <span className="font-semibold text-gray-800">بصمة الجهاز (Device Fingerprint): </span>
          <code className="font-mono text-gray-900 select-all">{info.deviceFingerprint}</code>
        </div>
        <button
          type="button"
          onClick={handleCopyFingerprint}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-gray-300 rounded-lg text-xs font-medium text-gray-700 hover:bg-gray-100 transition"
        >
          {copiedFp ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copiedFp ? 'تم النسخ' : 'نسخ البصمة'}</span>
        </button>
      </div>

      <form onSubmit={handleActivate} className="space-y-2">
        <label className="block text-xs font-semibold text-gray-700">أدخل مفتاح التفعيل (payload.signature):</label>
        <div className="flex gap-2 flex-wrap sm:flex-nowrap">
          <input
            type="text"
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            placeholder="eyJkZXZpY2UiOi..."
            dir="ltr"
            className="flex-1 border border-gray-300 rounded-xl px-3 py-2 text-sm font-mono focus:ring-2 focus:ring-indigo-500 outline-none"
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
      </form>
    </div>
  );
}
