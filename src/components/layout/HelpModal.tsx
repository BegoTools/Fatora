import { useTranslation } from 'react-i18next';
import { FocusTrap } from '@/components/ui/FocusTrap';
import { RecoveryDownload } from '@/components/SyncReview';

interface HelpModalProps {
  open: boolean;
  isRTL: boolean;
  administrator: boolean;
  onClose: () => void;
}

export function HelpModal({ open, isRTL, administrator, onClose }: HelpModalProps) {
  const { t } = useTranslation();
  if (!open) return null;

  return (
    <FocusTrap>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isRTL ? 'المساعدة' : 'Help'}
        className="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
        onKeyDown={e => {
          if (e.key === 'Escape') onClose();
        }}
      >
        <div className="max-w-lg w-full rounded-xl bg-card border border-border p-6 space-y-4 shadow-xl">
          <h2 className="font-headline text-lg font-bold text-foreground">
            {isRTL ? 'دليل الاستخدام السريع' : 'Quick help'}
          </h2>
          <p className="text-sm text-on-surface-variant leading-relaxed">
            {isRTL
              ? 'يمكنك تعديل مسودة الفاتورة قبل اعتمادها. عند الترحيل تُسجّل حركة المخزون والخزينة وحساب العميل، لذلك لا يمكن تعديل الفاتورة المرحّلة أو حذفها. للتصحيح افتح المرتجعات أو الاستبدال واختر الفاتورة الأصلية.'
              : 'Edit a draft before approval. Posting records inventory, treasury and customer movements, so posted invoices cannot be edited or deleted. To make a correction, select the original invoice in Returns or Exchange.'}
          </p>
          <p className="text-sm text-on-surface-variant leading-relaxed">
            {isRTL
              ? 'زر Excel يحفظ التقرير الحالي. زر PDF أو الطباعة يفتح المعاينة؛ اضغط طباعة / حفظ PDF ثم اختر الطابعة أو Microsoft Print to PDF.'
              : 'Excel saves the current report. PDF or Print opens a preview; select Print / Save PDF and choose a printer or Microsoft Print to PDF.'}
          </p>
          {administrator && (
            <div className="pt-1">
              <RecoveryDownload ar={isRTL} />
            </div>
          )}
          <div className="flex justify-end pt-2">
            <button
              type="button"
              onClick={onClose}
              className="h-10 px-5 bg-primary text-primary-foreground rounded-[10px] text-sm font-semibold hover:bg-primary-hover transition-colors"
            >
              {t('common.close')}
            </button>
          </div>
        </div>
      </div>
    </FocusTrap>
  );
}
