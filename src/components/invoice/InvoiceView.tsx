// ============================================================
// Fatora ERP - نافذة عرض وطباعة وتصدير PDF للفاتورة (Invoice View)
// ------------------------------------------------------------
// تعرض نسخة الإصدار الأصلية افتراضيًا، مع خيار مستقل «بيان محدّث»
// لعرض التحصيلات والمرتجعات والتسويات اللاحقة، وتدعم الطباعة
// وتوليد ملف PDF محلي بدون إنترنت من نفس النموذج الموحد.
// ============================================================

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, FileText, History, Loader2, Printer, X } from 'lucide-react';
import { toast } from 'sonner';
import { FocusTrap } from '@/components/ui/FocusTrap';
import { Button } from '@/components/ui/button';
import type {
  Customer,
  ExchangeInvoice,
  InvoiceType,
  PurchaseInvoice,
  ReturnInvoice,
  SaleInvoice,
  Supplier,
} from '@/types';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { loadPaper, originalPrintHtml, trustedShare, originalPdf, requestShare, waiting } from './invoiceShare';
import { InvoiceDocument } from './InvoiceDocument';
import { buildUnifiedInvoiceModel, type InvoiceViewMode } from './invoiceModel';
import { buildInvoicePrintHtml, printInvoice } from './invoicePrint';

interface InvoiceViewProps {
  invoice: SaleInvoice | PurchaseInvoice | ReturnInvoice | ExchangeInvoice;
  type: InvoiceType;
  party?: Customer | Supplier;
  initialMode?: InvoiceViewMode;
  onClose: () => void;
}

export function InvoiceView({ invoice, type, party, initialMode = 'original', onClose }: InvoiceViewProps) {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state } = useApp();
  const { user } = useAuth();

  const supportsStatementMode = type === 'sale' || type === 'purchase';
  const [mode, setMode] = useState<InvoiceViewMode>(supportsStatementMode ? initialMode : 'original');
  const [exportingPdf, setExportingPdf] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );

  // Restore focus cleanly to the opening button when InvoiceView closes (T28)
  useEffect(() => {
    const trigger = triggerRef.current;
    return () => {
      if (trigger && trigger.isConnected) {
        trigger.focus();
      }
    };
  }, []);

  // Escape closes InvoiceView unless print preview overlay is currently on top
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.getElementById('document-print-preview')) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const hasSubsequentActivity = useMemo(() => {
    if (!supportsStatementMode) return false;
    const inv = invoice as SaleInvoice | PurchaseInvoice;
    const hasAlloc = (state.data.paymentAllocations || []).some((a) => a.invoiceId === inv.id);
    if (hasAlloc) return true;
    if (typeof inv.paidAtIssue === 'number' && inv.paid > inv.paidAtIssue + 0.005) return true;
    const postDay = (inv.businessDate || inv.postedAt || inv.createdAt || '').slice(0, 10);
    if ((inv.tenders || []).some((tr) => !tr.reversesTenderId && tr.createdAt.slice(0, 10) > postDay)) return true;
    if (type === 'sale') {
      if ((state.data.returns || []).some((r) => r.originalInvoiceId === inv.id)) return true;
      if ((state.data.exchanges || []).some((ex) => ex.originalInvoiceId === inv.id)) return true;
      if ((state.data.creditDebitNotes || []).some((n) => n.originalInvoiceId === inv.id)) return true;
    }
    return false;
  }, [invoice, state.data, supportsStatementMode, type]);

  const sale = type === 'sale' ? state.data.salesInvoices.find((s) => s.id === invoice.id) : undefined;
  const team = user?.teamId;
  const link = team && mode === 'original' && trustedShare(sale?.pdfShare) ? sale.pdfShare : undefined;
  const share = sale?.lifecycleStatus === 'posted' ? link : undefined;
  const [revoking, setRevoking] = useState(false);
  const [reason, setReason] = useState('');
  const [paper, setPaper] = useState<{ url: string; pages: string[] }>();
  const [status, setStatus] = useState('pending');
  useEffect(() => {
    setStatus('pending');
    setRevoking(false);
    setReason('');
    if (!link || !team) return;
    let active = true;
    const load = () =>
      loadPaper(team, link)
        .then((pages) => {
          if (active) setPaper({ url: link.url, pages });
        })
        .catch(() => {
          if (active) setPaper({ url: link.url, pages: [] });
        });
    if (share) void load();
    const check = async () => {
      try {
        const result = await fetch(link.url, { method: 'HEAD', cache: 'no-store', redirect: 'error' });
        if (active)
          setStatus(
            result.status === 410
              ? 'revoked'
              : result.ok && result.headers.get('x-sha256') === link.sha256
                ? 'ready'
                : 'pending',
          );
      } catch {
        /* Offline, keep the local paper available. */
      }
    };
    void check();
    window.addEventListener('invoice-published', check);
    return () => {
      active = false;
      window.removeEventListener('invoice-published', check);
    };
  }, [team, link, share]);
  const current = share && paper?.url === share.url ? paper : undefined;
  const { company, invoiceDesign } = state.data;
  const normalized = useMemo(
    () =>
      buildUnifiedInvoiceModel(state.data, sale ?? invoice, type, {
        mode: supportsStatementMode ? mode : 'original',
        party,
        isRTL,
      }),
    [state.data, sale, invoice, type, supportsStatementMode, mode, party, isRTL],
  );

  const handleSavePdf = async () => {
    if (exportingPdf) return;
    setExportingPdf(true);
    try {
      if (share && team) {
        const { saveFile } = await import('@/services/saveFile');
        await saveFile(
          await originalPdf(team, share),
          'invoice-' + share.number.replace(/[^a-zA-Z0-9_-]/g, '_') + '.pdf',
        );
        return;
      }
      const { downloadInvoicePdf } = await import('./invoicePdf');
      const result = await downloadInvoicePdf(normalized, company, invoiceDesign, type, isRTL);
      if (result.saved) {
        toast.success(
          isRTL ? `تم حفظ ملف PDF (${result.pdf?.fileName || ''})` : `PDF saved (${result.pdf?.fileName || ''})`,
        );
      }
    } catch {
      toast.error(isRTL ? 'تعذر إنشاء ملف PDF. حاول مرة أخرى.' : 'Could not generate PDF file.');
    } finally {
      setExportingPdf(false);
    }
  };

  const handlePrint = () => {
    if (share && status === 'pending') toast.info(waiting(isRTL));
    const html = current
      ? originalPrintHtml(current.pages)
      : buildInvoicePrintHtml(normalized, company, invoiceDesign, type, isRTL);
    printInvoice(html, { onSavePdf: handleSavePdf });
  };

  return (
    <FocusTrap>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('invoice.view')}
        data-testid="invoice-view-modal"
        className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/50 backdrop-blur-[1px]"
      >
        <div className="bg-card border border-border rounded-2xl shadow-xl w-full max-w-5xl max-h-[94vh] overflow-hidden flex flex-col">
          {/* Modal Toolbar */}
          <div className="px-4 sm:px-5 py-3.5 border-b border-border bg-surface-container-low flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3 flex-wrap min-w-0">
              <div className="min-w-0">
                <h3 className="font-headline text-base sm:text-lg font-bold text-foreground truncate">
                  {t('invoice.view')} ·{' '}
                  <bdi dir="ltr" className="font-mono text-primary">
                    {normalized.invoiceNumber}
                  </bdi>
                </h3>
              </div>

              {supportsStatementMode && (
                <div
                  role="tablist"
                  aria-label={t('invoice.copyMode')}
                  className="inline-flex items-center gap-1 rounded-[10px] border border-border bg-card p-0.5"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'original'}
                    data-testid="invoice-mode-original"
                    onClick={() => setMode('original')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] text-xs font-semibold transition-colors ${
                      mode === 'original'
                        ? 'bg-primary text-primary-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground hover:bg-surface-container-low'
                    }`}
                  >
                    <FileText size={13} aria-hidden="true" />
                    {t('invoice.originalCopy')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'statement'}
                    data-testid="invoice-mode-statement"
                    onClick={() => setMode('statement')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] text-xs font-semibold transition-colors ${
                      mode === 'statement'
                        ? 'bg-primary text-primary-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground hover:bg-surface-container-low'
                    }`}
                  >
                    <History size={13} aria-hidden="true" />
                    {t('invoice.updatedStatement')}
                    {hasSubsequentActivity && (
                      <span
                        className={`inline-block w-2 h-2 rounded-full ${mode === 'statement' ? 'bg-primary-foreground' : 'bg-secondary'}`}
                        aria-label={isRTL ? 'توجد حركات لاحقة' : 'Has subsequent activity'}
                      />
                    )}
                  </button>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="invoice-save-pdf-btn"
                onClick={() => void handleSavePdf()}
                disabled={exportingPdf}
                className="h-9"
              >
                {exportingPdf ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
                <span>{t('invoice.savePdf')}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                data-testid="invoice-print-btn"
                disabled={Boolean(share && !current?.pages.length)}
                onClick={handlePrint}
                className="h-9"
              >
                <Printer size={15} />
                <span>{t('invoice.print')}</span>
              </Button>
              <button
                type="button"
                aria-label={isRTL ? 'إغلاق' : 'Close'}
                data-testid="invoice-close-btn"
                onClick={onClose}
                className="p-2 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          {link && team && (
            <div className="flex flex-wrap gap-3 items-center px-5 py-2 text-sm border-b" role="status">
              {status === 'ready' ? (
                <button
                  className="underline"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(link.url)
                      .then(() => toast.success(isRTL ? 'تم النسخ' : 'Copied'))
                  }
                >
                  {isRTL ? 'الرابط جاهز · نسخ الرابط' : 'Link ready · Copy link'}
                </button>
              ) : status === 'revoked' ? (
                isRTL ? (
                  'تم إيقاف الرابط'
                ) : (
                  'Link disabled'
                )
              ) : status === 'error' ? (
                isRTL ? (
                  'تعذّر تحميل الرمز'
                ) : (
                  'QR unavailable'
                )
              ) : (
                waiting(isRTL)
              )}
              {status !== 'revoked' &&
                user?.role === 'owner' &&
                (revoking ? (
                  <form
                    className="flex gap-2"
                    onSubmit={async (event) => {
                      event.preventDefault();
                      if (!reason.trim()) return;
                      const result = await requestShare(link, team, invoice.id, reason.trim()).catch(() => null);
                      if (result?.ok) setStatus('revoked');
                      else toast.error(isRTL ? 'تعذّر إيقاف الرابط' : 'Could not disable link');
                    }}
                  >
                    <input
                      className="border rounded px-2"
                      required
                      maxLength={300}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder={isRTL ? 'سبب الإيقاف' : 'Reason'}
                    />
                    <button className="text-destructive">{isRTL ? 'إيقاف نهائي' : 'Disable permanently'}</button>
                    <button type="button" onClick={() => setRevoking(false)}>
                      {isRTL ? 'إلغاء' : 'Cancel'}
                    </button>
                  </form>
                ) : (
                  <button className="text-destructive underline" onClick={() => setRevoking(true)}>
                    {isRTL ? 'إيقاف الرابط' : 'Disable link'}
                  </button>
                ))}
            </div>
          )}
          {/* White Paper A4 Viewport (stays readable even when app is in Dark Mode) */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-surface-container">
            <div className="mx-auto w-full max-w-[820px]">
              {share ? (
                current?.pages.length ? (
                  current.pages.map((src, i) => (
                    <img key={i} className="block w-full mb-3" src={src} alt={share.number + ' · ' + (i + 1)} />
                  ))
                ) : current ? (
                  <p role="alert">
                    {isRTL
                      ? 'نسخة الإصدار غير متاحة على هذا الجهاز. أعد الفتح بعد الاتصال والمزامنة.'
                      : 'Original unavailable on this device. Reopen after reconnecting and syncing.'}
                  </p>
                ) : (
                  <Loader2 className="animate-spin mx-auto" />
                )
              ) : (
                <InvoiceDocument
                  invoice={normalized}
                  company={company}
                  design={invoiceDesign}
                  type={type}
                  isRTL={isRTL}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </FocusTrap>
  );
}
