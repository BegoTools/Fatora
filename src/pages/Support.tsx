import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  LifeBuoy,
  Mail,
  MessageCircle,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import telegramQrImg from '@/assets/telegram-qr.jpg';
import { isTauri } from '@/db/fileStore';
import { useAuth } from '@/context/AuthContext';
import { useUpdates } from '@/context/UpdateContext';
import { OWNER_SUPPORT_CHANNELS } from '@/services/supportChannels';
import {
  buildSanitizedSupportDiagnostics,
  listMySupportTickets,
  submitSupportTicket,
  type SupportTicketCategory,
  type SupportTicketItem,
  type SupportTicketStatus,
} from '@/services/supportTickets';
import { resolveUpdateErrorText } from '@/components/updates/UpdateModals';

export function Support() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { user } = useAuth();
  const {
    status,
    currentVersion,
    platform,
    arch,
    channel,
    installId,
    availableRelease,
    lastCheckedAt,
    lastErrorCode,
    activeIncidentRef,
    supportUrl,
    supportContact,
    pendingSupportIncidentRef,
    checkForUpdates,
    openWhatsNew,
    requestUpdateInstall,
    clearPendingSupportIncidentRef,
  } = useUpdates();

  const [category, setCategory] = useState<SupportTicketCategory>(
    pendingSupportIncidentRef ? 'update' : 'bug',
  );
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [incidentRef, setIncidentRef] = useState(pendingSupportIncidentRef || activeIncidentRef || '');
  const [submitting, setSubmitting] = useState(false);
  const [tickets, setTickets] = useState<SupportTicketItem[]>([]);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);

  useEffect(() => {
    if (pendingSupportIncidentRef) {
      setIncidentRef(pendingSupportIncidentRef);
      setCategory('update');
      clearPendingSupportIncidentRef();
    }
  }, [pendingSupportIncidentRef, clearPendingSupportIncidentRef]);

  const refreshTickets = useCallback(async () => {
    const items = await listMySupportTickets();
    setTickets(items);
  }, []);

  useEffect(() => {
    void refreshTickets();
  }, [refreshTickets]);

  const sanitizedDiagnostics = useMemo(
    () =>
      buildSanitizedSupportDiagnostics({
        installId,
        appVersion: currentVersion,
        platform: `${platform}-${arch}`,
        channel,
        incidentRef: incidentRef || activeIncidentRef,
      }),
    [activeIncidentRef, arch, channel, currentVersion, incidentRef, installId, platform],
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    try {
      const result = await submitSupportTicket({
        category,
        subject,
        description,
        appVersion: currentVersion,
        platform: `${platform}-${arch}`,
        channel,
        teamId: user?.teamId ?? null,
        incidentRef: incidentRef || null,
      });

      if (!result.ok) {
        toast.error(t('support.ticketValidation'));
        return;
      }

      if (result.delivered) {
        toast.success(t('support.ticketSent', { ref: result.ticket.ticketRef }));
      } else {
        toast.info(t('support.ticketQueued', { ref: result.ticket.ticketRef }));
      }
      setSubject('');
      setDescription('');
      await refreshTickets();
    } finally {
      setSubmitting(false);
    }
  };

  const copyInstallId = async () => {
    try {
      await navigator.clipboard.writeText(installId);
      toast.success(t('support.diagnosticsCopied'));
    } catch {
      /* ignore */
    }
  };

  const copyDiagnosticsSummary = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(sanitizedDiagnostics, null, 2));
      toast.success(t('support.diagnosticsCopied'));
    } catch {
      /* ignore */
    }
  };

  const copyOwnerEmail = async () => {
    try {
      await navigator.clipboard.writeText(OWNER_SUPPORT_CHANNELS.gmailAddress);
      toast.success(t('support.emailCopied'));
    } catch {
      /* ignore */
    }
  };

  const openExternalUrl = async (targetUrl: string) => {
    if (!targetUrl.startsWith('https://')) return;
    if (isTauri()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('open_external_url', { url: targetUrl });
        return;
      } catch {
        /* fallback */
      }
    }
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
  };

  const scrollToInAppForm = () => {
    const formEl = document.getElementById('in-app-support-form');
    if (formEl) {
      formEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const statusLabel = (s: SupportTicketStatus): string => {
    switch (s) {
      case 'open':
        return t('support.statuses.open');
      case 'in_progress':
        return t('support.statuses.in_progress');
      case 'resolved':
        return t('support.statuses.resolved');
      case 'closed':
        return t('support.statuses.closed');
      case 'queued_offline':
        return t('support.statuses.queued_offline');
    }
  };

  const categoryLabel = (c: SupportTicketCategory): string => {
    switch (c) {
      case 'update':
        return t('support.categories.update');
      case 'crash':
        return t('support.categories.crash');
      case 'bug':
        return t('support.categories.bug');
      case 'question':
        return t('support.categories.question');
      case 'other':
        return t('support.categories.other');
    }
  };

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      {/* 1. Application Version & Updates */}
      <section className="bg-card rounded-xl border border-border p-6 space-y-4">
        <div className={`flex flex-wrap items-center justify-between gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
          <div className="flex items-center gap-2.5">
            <LifeBuoy className="w-5 h-5 text-primary" />
            <h3 className="text-base font-bold text-foreground">{t('support.appInfoTitle')}</h3>
          </div>
          <button
            onClick={() => void checkForUpdates({ manual: true })}
            disabled={status === 'checking' || status === 'downloading' || status === 'installing'}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
          >
            <RefreshCw size={15} className={status === 'checking' ? 'animate-spin' : ''} />
            {status === 'checking' ? t('support.checkingUpdates') : t('support.checkUpdates')}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-lg border border-border p-3 bg-muted/20">
            <p className="text-xs text-muted-foreground">{t('support.currentVersion')}</p>
            <p className="text-sm font-bold font-mono text-foreground mt-0.5">v{currentVersion}</p>
          </div>
          <div className="rounded-lg border border-border p-3 bg-muted/20">
            <p className="text-xs text-muted-foreground">{t('support.platformArch')}</p>
            <p className="text-sm font-semibold font-mono text-foreground mt-0.5">{platform} / {arch}</p>
          </div>
          <div className="rounded-lg border border-border p-3 bg-muted/20">
            <p className="text-xs text-muted-foreground">{t('support.channel')}</p>
            <p className="text-sm font-semibold font-mono text-foreground mt-0.5">{channel}</p>
          </div>
          <div className="rounded-lg border border-border p-3 bg-muted/20">
            <p className="text-xs text-muted-foreground">{t('support.lastChecked')}</p>
            <p className="text-xs font-medium text-foreground mt-1">
              {lastCheckedAt ? new Date(lastCheckedAt).toLocaleString(isRTL ? 'ar-EG' : 'en-US') : t('support.neverChecked')}
            </p>
          </div>
        </div>

        <div className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 bg-muted/10 ${isRTL ? 'flex-row-reverse' : ''}`}>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>{t('support.installId')}:</span>
            <code className="font-mono text-foreground">{installId}</code>
          </div>
          <button
            type="button"
            onClick={() => void copyInstallId()}
            className="text-xs text-primary hover:underline flex items-center gap-1"
          >
            <Copy size={13} /> {t('support.copyDiagnostics')}
          </button>
        </div>

        {status === 'up_to_date' && (
          <div className="flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 size={15} />
            <span>{t('support.upToDate')}</span>
          </div>
        )}

        {status === 'error' && lastErrorCode && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive space-y-1">
            <p className="font-semibold">{resolveUpdateErrorText(t, lastErrorCode)}</p>
            {activeIncidentRef && (
              <p className="font-mono">{t('updates.failedDesc', { ref: activeIncidentRef })}</p>
            )}
          </div>
        )}

        {availableRelease && (
          <div className="rounded-xl border border-primary/30 bg-primary/5 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-foreground">
                {t('updates.availablePill', { version: `v${availableRelease.version}` })}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {isRTL ? availableRelease.notes.ar.title : availableRelease.notes.en.title}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={openWhatsNew}
                className="px-3 py-1.5 rounded-lg border border-border text-xs font-medium hover:bg-accent"
              >
                {t('updates.whatsNew')}
              </button>
              <button
                onClick={() => void requestUpdateInstall()}
                className="px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 flex items-center gap-1.5"
              >
                <Download size={14} /> {t('updates.updateNow')}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 2. Direct Owner Contact Channels (Telegram + QR, WhatsApp, In-App Auto-Gmail, Direct Gmail) */}
      <section className="bg-card rounded-xl border border-border p-6 space-y-5">
        <div className={`flex flex-wrap items-center justify-between gap-2 ${isRTL ? 'flex-row-reverse text-right' : ''}`}>
          <div>
            <h3 className="text-base font-bold text-foreground">{t('support.directChannelsTitle')}</h3>
            <p className="text-xs text-muted-foreground mt-1">{t('support.directChannelsDesc')}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* 1. Telegram Card + QR */}
          <div className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-4 flex flex-col justify-between gap-3">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center">
                    <Send size={16} />
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-foreground">{t('support.telegramTitle')}</h4>
                    <p dir="ltr" className="text-xs font-mono text-sky-600 dark:text-sky-400">
                      {OWNER_SUPPORT_CHANNELS.telegramHandle}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setQrModalOpen(true)}
                  title={t('support.telegramQrZoom')}
                  className="p-1.5 rounded-lg border border-border hover:bg-accent text-muted-foreground"
                >
                  <QrCode size={15} />
                </button>
              </div>

              <button
                type="button"
                onClick={() => setQrModalOpen(true)}
                className="w-36 h-40 mx-auto block rounded-xl overflow-hidden border border-border shadow-sm bg-neutral-900 hover:ring-2 hover:ring-sky-500/50 transition"
                aria-label={t('support.telegramQrZoom')}
              >
                <img
                  src={telegramQrImg}
                  alt={t('support.telegramQrAlt')}
                  className="w-full h-full object-cover object-center"
                />
              </button>
              <p className="text-[11px] text-center text-muted-foreground">
                {t('support.telegramQrHint')}
              </p>
            </div>

            <button
              type="button"
              onClick={() => void openExternalUrl(OWNER_SUPPORT_CHANNELS.telegramUrl)}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-[#229ED9] hover:bg-[#1b8cc2] text-white text-xs font-semibold transition"
            >
              <Send size={14} />
              <span>{t('support.openTelegramBtn')}</span>
              <ExternalLink size={12} />
            </button>
          </div>

          {/* 2. WhatsApp Card */}
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                  <MessageCircle size={17} />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-foreground">{t('support.whatsappTitle')}</h4>
                  <p dir="ltr" className="text-xs font-mono text-emerald-600 dark:text-emerald-400">
                    {OWNER_SUPPORT_CHANNELS.whatsappHandle}
                  </p>
                </div>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {t('support.whatsappDesc')}
              </p>
            </div>

            <button
              type="button"
              onClick={() => void openExternalUrl(OWNER_SUPPORT_CHANNELS.whatsappUrl)}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition"
            >
              <MessageCircle size={14} />
              <span>{t('support.openWhatsappBtn')}</span>
              <ExternalLink size={12} />
            </button>
          </div>

          {/* 3. In-App Form -> Auto Gmail Card */}
          <div className="rounded-xl border border-primary/30 bg-primary/5 p-4 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-primary/15 text-primary flex items-center justify-center">
                  <LifeBuoy size={17} />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-foreground">{t('support.inAppChannelTitle')}</h4>
                  <p className="text-[11px] font-medium text-primary">
                    {t('support.inAppAutoGmailBadge')}
                  </p>
                </div>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {t('support.inAppChannelDesc')}
              </p>
            </div>

            <button
              type="button"
              onClick={scrollToInAppForm}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold transition"
            >
              <Send size={14} />
              <span>{t('support.jumpToInAppFormBtn')}</span>
            </button>
          </div>

          {/* 4. Direct Gmail Card */}
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-4 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center">
                  <Mail size={17} />
                </div>
                <div className="min-w-0">
                  <h4 className="text-sm font-bold text-foreground">{t('support.gmailTitle')}</h4>
                  <p dir="ltr" className="text-[11px] font-mono text-rose-600 dark:text-rose-400 truncate">
                    {OWNER_SUPPORT_CHANNELS.gmailAddress}
                  </p>
                </div>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {t('support.gmailDesc')}
              </p>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => void openExternalUrl(OWNER_SUPPORT_CHANNELS.gmailComposeUrl)}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition"
              >
                <Mail size={14} />
                <span>{t('support.openGmailBtn')}</span>
                <ExternalLink size={12} />
              </button>
              <button
                type="button"
                onClick={() => void copyOwnerEmail()}
                className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs font-medium hover:bg-accent text-foreground"
              >
                <Copy size={13} />
                <span>{t('support.copyEmailBtn')}</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Contact App Owner Form (Auto-forwarded to Gmail) + Recent Tickets */}
      <div id="in-app-support-form" className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <section className="lg:col-span-3 bg-card rounded-xl border border-border p-6 space-y-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-bold text-foreground">{t('support.contactOwnerTitle')}</h3>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium border border-emerald-500/20">
                <Mail size={12} />
                {t('support.autoForwardGmailTag')}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">{t('support.contactOwnerDesc')}</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  {t('support.category')}
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as SupportTicketCategory)}
                  className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                >
                  <option value="update">{t('support.categories.update')}</option>
                  <option value="crash">{t('support.categories.crash')}</option>
                  <option value="bug">{t('support.categories.bug')}</option>
                  <option value="question">{t('support.categories.question')}</option>
                  <option value="other">{t('support.categories.other')}</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  {t('support.incidentRef')}
                </label>
                <input
                  type="text"
                  value={incidentRef}
                  onChange={(e) => setIncidentRef(e.target.value)}
                  placeholder={t('support.incidentRefPlaceholder')}
                  dir="ltr"
                  className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono bg-card text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {t('support.subject')}
              </label>
              <input
                type="text"
                required
                minLength={3}
                maxLength={160}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={t('support.subjectPlaceholder')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {t('support.description')}
              </label>
              <textarea
                required
                minLength={5}
                maxLength={2000}
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t('support.descriptionPlaceholder')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>

            <div className="rounded-lg border border-border bg-muted/20 p-3">
              <button
                type="button"
                onClick={() => setShowDiagnostics((prev) => !prev)}
                className="flex items-center gap-2 text-xs font-medium text-foreground"
              >
                <ShieldCheck size={14} className="text-emerald-600" />
                <span>{t('support.diagnosticsPreview')}</span>
              </button>
              {showDiagnostics && (
                <pre dir="ltr" className="mt-2 text-[11px] font-mono text-muted-foreground overflow-x-auto">
                  {JSON.stringify(sanitizedDiagnostics, null, 2)}
                </pre>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
            >
              <Send size={15} />
              {submitting ? t('support.submittingTicket') : t('support.submitTicket')}
            </button>
          </form>
        </section>

        <section className="lg:col-span-2 space-y-4">
          <div className="bg-card rounded-xl border border-border p-6 space-y-3">
            <h3 className="text-base font-bold text-foreground">{t('support.myTicketsTitle')}</h3>
            {tickets.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4 text-center">{t('support.noTickets')}</p>
            ) : (
              <div className="space-y-2.5 max-h-80 overflow-y-auto">
                {tickets.map((ticket) => (
                  <div key={ticket.ticketRef} className="rounded-lg border border-border p-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-mono font-semibold text-primary">{ticket.ticketRef}</span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-muted text-foreground">
                        {statusLabel(ticket.status)}
                      </span>
                    </div>
                    <p className="text-sm font-medium text-foreground truncate">{ticket.subject}</p>
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>{categoryLabel(ticket.category)}</span>
                      <span>{new Date(ticket.createdAtUtc).toLocaleDateString(isRTL ? 'ar-EG' : 'en-US')}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-card rounded-xl border border-border p-6 space-y-3">
            <h3 className="text-base font-bold text-foreground">{t('support.externalSupportTitle')}</h3>
            {supportContact && (
              <p className="text-xs text-foreground font-mono">{supportContact}</p>
            )}
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => void copyDiagnosticsSummary()}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-border text-xs font-medium hover:bg-accent"
              >
                <Copy size={14} /> {t('support.copyDiagnostics')}
              </button>
              <button
                type="button"
                onClick={() => void openExternalUrl(supportUrl)}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-border text-xs font-medium hover:bg-accent"
              >
                <ExternalLink size={14} /> {t('support.openExternalChannel')}
              </button>
              <a
                href="./support-recovery.html"
                target="_blank"
                rel="noopener noreferrer"
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-border text-xs font-medium hover:bg-accent text-foreground"
              >
                <LifeBuoy size={14} /> {t('support.openRecoveryPage')}
              </a>
            </div>
          </div>
        </section>
      </div>

      {/* Enlarged Telegram QR Modal */}
      {qrModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setQrModalOpen(false)}
          className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/60"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-card rounded-2xl border border-border shadow-2xl max-w-sm w-full p-5 space-y-4"
          >
            <div className={`flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h4 className="text-sm font-bold text-foreground">{t('support.telegramTitle')}</h4>
              <button
                type="button"
                onClick={() => setQrModalOpen(false)}
                className="p-1 rounded-lg hover:bg-accent text-muted-foreground"
                aria-label={t('common.close')}
              >
                <X size={18} />
              </button>
            </div>
            <div className="rounded-xl overflow-hidden border border-border bg-neutral-900">
              <img
                src={telegramQrImg}
                alt={t('support.telegramQrAlt')}
                className="w-full max-h-[60vh] object-contain mx-auto"
              />
            </div>
            <button
              type="button"
              onClick={() => void openExternalUrl(OWNER_SUPPORT_CHANNELS.telegramUrl)}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#229ED9] hover:bg-[#1b8cc2] text-white text-sm font-semibold transition"
            >
              <Send size={15} />
              <span>{t('support.openTelegramBtn')}</span>
              <ExternalLink size={13} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
