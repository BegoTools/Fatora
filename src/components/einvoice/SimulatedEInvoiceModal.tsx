import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApp } from '@/context/AppContext';
import { simulateEInvoicePackage, type SimulatedEInvoicePackage } from '@/services/einvoice';
import type { SaleInvoice } from '@/types';
import { FileCode, AlertCircle, Copy, Check } from 'lucide-react';
import { ModalShell } from '@/components/ui/ModalShell';
import { Button } from '@/components/ui/button';
import { CodeToken } from '@/components/ui/CodeToken';

export function SimulatedEInvoiceModal({
  isOpen,
  onClose,
  invoice,
}: {
  isOpen: boolean;
  onClose: () => void;
  invoice: SaleInvoice | null;
}) {
  const { state, showToast } = useApp();
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const [pkg, setPkg] = useState<SimulatedEInvoicePackage | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (invoice) {
      simulateEInvoicePackage(invoice, state.data.company).then(setPkg);
    }
  }, [invoice, state.data.company]);

  if (!isOpen || !invoice || !pkg) return null;

  const handleCopyXml = () => {
    navigator.clipboard.writeText(pkg.xmlPayload);
    setCopied(true);
    showToast(t('einvoice.xmlCopiedSuccess'), 'success');
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <ModalShell
      open
      onClose={onClose}
      size="2xl"
      title={t('einvoice.previewTitle')}
      subtitle={
        <span>
          {t('einvoice.invoiceNumber')}:{' '}
          <bdi dir="ltr" className="bidi-isolate font-mono">{invoice.invoiceNumber}</bdi>
        </span>
      }
      icon={<FileCode className="w-5 h-5 text-primary" />}
      footer={
        <div className="flex justify-end">
          <Button type="button" onClick={onClose}>
            {t('einvoice.closePreview')}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Disclaimer Banner */}
        <div className="p-3 bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 rounded-xl text-xs flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <span>
            {isRTL
              ? pkg.disclaimerAr
              : 'Structural compliance preview only (local ZATCA / ETA GS1 simulation — no external tax authority transmission).'}
          </span>
        </div>

        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="bg-surface-container-low p-3 rounded-xl border border-border/70 space-y-1">
              <div className="font-semibold text-foreground">{t('einvoice.uuidLabel')}:</div>
              <CodeToken className="text-primary break-all">{pkg.uuid}</CodeToken>
            </div>

            <div className="bg-surface-container-low p-3 rounded-xl border border-border/70 space-y-1">
              <div className="font-semibold text-foreground">{t('einvoice.hashLabel')}:</div>
              <CodeToken className="text-muted-foreground break-all">{pkg.invoiceHash}</CodeToken>
            </div>
          </div>

          <div className="bg-surface-container-low p-3 rounded-xl border border-border/70 space-y-1">
            <div className="font-semibold text-foreground">{t('einvoice.gs1Label')}:</div>
            <div className="font-mono text-emerald-700 dark:text-emerald-400 font-bold break-all">
              <bdi dir="ltr" className="bidi-isolate">{pkg.gs1CodeMapped}</bdi>
            </div>
          </div>

          <div>
            <div className="flex justify-between items-center mb-1.5">
              <span className="font-semibold text-foreground">{t('einvoice.xmlLabel')}:</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleCopyXml}
                className="h-7 px-2.5 text-xs text-primary hover:bg-primary/10 gap-1"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? t('einvoice.copied') : t('einvoice.copyXml')}</span>
              </Button>
            </div>
            <textarea
              readOnly
              rows={8}
              dir="ltr"
              value={pkg.xmlPayload}
              className="w-full font-mono text-[11px] p-3 border border-border rounded-xl bg-surface-container-low text-emerald-700 dark:text-emerald-300 text-start focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
        </div>
      </div>
    </ModalShell>
  );
}
