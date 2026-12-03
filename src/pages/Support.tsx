import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Inbox,
  LifeBuoy,
  Mail,
  MessageCircle,
  MessageSquarePlus,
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
import { getPlatformAdminStatus } from '@/services/ai/providers';
import {
  adminUpdateSupportTicketStatus,
  buildSanitizedSupportDiagnostics,
  getSupportUsageQuota,
  listAllSupportTicketsForAdmin,
  listMySupportTickets,
  listSupportMessages,
  markSupportTicketRead,
  sendSupportMessage,
  submitSupportTicket,
  subscribeToSupportMessages,
  type SupportMessageItem,
  type SupportTicketCategory,
  type SupportTicketItem,
  type SupportTicketStatus,
  type SupportUsageQuota,
} from '@/services/supportTickets';
import { resolveUpdateErrorText } from '@/components/updates/UpdateModals';

const REPLY_COOLDOWN_MS = 3000;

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
  const [adminTickets, setAdminTickets] = useState<SupportTicketItem[]>([]);
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false);
  const [inboxMode, setInboxMode] = useState<'mine' | 'admin'>('mine');

  const [activeTicketRef, setActiveTicketRef] = useState<string | null>(null);
  const [panelMode, setPanelMode] = useState<'new' | 'chat'>('new');
  const [messages, setMessages] = useState<SupportMessageItem[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [sendingReply, setSendingReply] = useState(false);
  const [lastReplyAt, setLastReplyAt] = useState(0);
  const [quota, setQuota] = useState<SupportUsageQuota | null>(null);

  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (pendingSupportIncidentRef) {
      setIncidentRef(pendingSupportIncidentRef);
      setCategory('update');
      setPanelMode('new');
      clearPendingSupportIncidentRef();
    }
  }, [pendingSupportIncidentRef, clearPendingSupportIncidentRef]);

  useEffect(() => {
    let active = true;
    void getPlatformAdminStatus().then((isAdmin) => {
      if (active) setIsPlatformAdmin(isAdmin);
    });
    return () => {
      active = false;
    };
  }, [user?.id]);

  const refreshTickets = useCallback(async () => {
    const [mine, usage] = await Promise.all([listMySupportTickets(), getSupportUsageQuota()]);
    setTickets(mine);
    setQuota(usage);
    if (isPlatformAdmin) {
      const all = await listAllSupportTicketsForAdmin();
      setAdminTickets(all);
    }
  }, [isPlatformAdmin]);

  useEffect(() => {
    void refreshTickets();
  }, [refreshTickets]);

  const displayedTickets = inboxMode === 'admin' && isPlatformAdmin ? adminTickets : tickets;

  const activeTicket = useMemo(
    () =>
      displayedTickets.find((item) => item.ticketRef === activeTicketRef) ||
      tickets.find((item) => item.ticketRef === activeTicketRef) ||
      adminTickets.find((item) => item.ticketRef === activeTicketRef) ||
      null,
    [activeTicketRef, adminTickets, displayedTickets, tickets],
  );

  const loadMessagesForTicket = useCallback(
    async (ticket: SupportTicketItem) => {
      setLoadingMessages(true);
      try {
        if (ticket.status === 'queued_offline') {
          setMessages([
            {
              id: `offline-${ticket.ticketRef}`,
              ticketId: ticket.ticketRef,
              ticketRef: ticket.ticketRef,
              senderType: 'user',
              senderUserId: user?.id ?? null,
              senderName: null,
              body: ticket.description,
              deliveredVia: 'in_app',
              createdAtUtc: ticket.createdAtUtc,
            },
          ]);
          return;
        }
        const loaded = await listSupportMessages(ticket.ticketRef);
        setMessages(loaded);
        if ((ticket.unreadByUser ?? 0) > 0 && inboxMode === 'mine') {
          await markSupportTicketRead(ticket.ticketRef);
          setTickets((prev) =>
            prev.map((item) =>
              item.ticketRef === ticket.ticketRef ? { ...item, unreadByUser: 0 } : item,
            ),
          );
        }
      } finally {
        setLoadingMessages(false);
      }
    },
    [inboxMode, user?.id],
  );

  useEffect(() => {
    if (panelMode !== 'chat' || !activeTicket) return;
    void loadMessagesForTicket(activeTicket);
  }, [activeTicket, loadMessagesForTicket, panelMode]);

  useEffect(() => {
    if (panelMode !== 'chat' || !activeTicket?.id) return;
    const unsubscribe = subscribeToSupportMessages(activeTicket.id, (incoming) => {
      setMessages((prev) => (prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]));
      if (incoming.senderType === 'support' && inboxMode === 'mine') {
        void markSupportTicketRead(activeTicket.ticketRef);
      }
      void refreshTickets();
    });
    return unsubscribe;
  }, [activeTicket?.id, activeTicket?.ticketRef, inboxMode, panelMode, refreshTickets]);

  useEffect(() => {
    if (panelMode === 'chat') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, panelMode]);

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
        if (result.errorCode === 'support_ticket_rate_limited') {
          toast.error(t('support.chatRateLimited'));
        } else {
          toast.error(t('support.ticketValidation'));
        }
        return;
      }

      if (result.delivered) {
        toast.success(t('support.ticketSent', { ref: result.ticket.ticketRef }));
        if (result.emailReason === 'email_not_configured') {
          toast.info(t('support.chatEmailNotConfigured'));
        }
      } else {
        toast.info(t('support.ticketQueued', { ref: result.ticket.ticketRef }));
      }
      setSubject('');
      setDescription('');
      await refreshTickets();
      setInboxMode('mine');
      setActiveTicketRef(result.ticket.ticketRef);
      setPanelMode('chat');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTicket || sendingReply) return;
    const trimmed = replyText.trim();
    if (!trimmed) return;

    const now = Date.now();
    if (now - lastReplyAt < REPLY_COOLDOWN_MS) {
      toast.warning(t('support.chatCooldown'));
      return;
    }

    setSendingReply(true);
    try {
      const asAdmin = inboxMode === 'admin' && isPlatformAdmin;
      const res = await sendSupportMessage(activeTicket.ticketRef, trimmed, {
        asSupportAdmin: asAdmin,
      });

      if (!res.ok) {
        if (
          res.errorCode === 'support_message_hourly_limit' ||
          res.errorCode === 'support_message_daily_limit' ||
          res.errorCode === 'support_ticket_message_limit'
        ) {
          toast.error(t('support.chatRateLimited'));
        } else if (res.errorCode === 'support_ticket_closed') {
          toast.warning(t('support.chatClosedNotice'));
        } else {
          toast.error(t('support.ticketValidation'));
        }
        return;
      }

      setReplyText('');
      setLastReplyAt(Date.now());
      setMessages((prev) => (prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]));
      await refreshTickets();
    } finally {
      setSendingReply(false);
    }
  };

  const handleAdminStatusChange = async (newStatus: Exclude<SupportTicketStatus, 'queued_offline'>) => {
    if (!activeTicket || !isPlatformAdmin) return;
    const ok = await adminUpdateSupportTicketStatus(activeTicket.ticketRef, newStatus);
    if (ok) {
      await refreshTickets();
    }
  };

  const openChatForTicket = (ticket: SupportTicketItem) => {
    setActiveTicketRef(ticket.ticketRef);
    setPanelMode('chat');
    document.getElementById('in-app-support-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const startNewChat = () => {
    setPanelMode('new');
    setActiveTicketRef(null);
    document.getElementById('in-app-support-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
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

  const copySupportEmail = async () => {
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
    document.getElementById('in-app-support-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
    <div className="space-y-6 max-w-6xl mx-auto">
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

      {/* 2. Direct Technical Support Channels */}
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

          {/* 3. In-App Support Chat Card */}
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
                onClick={() => void copySupportEmail()}
                className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs font-medium hover:bg-accent text-foreground"
              >
                <Copy size={13} />
                <span>{t('support.copyEmailBtn')}</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Technical Support Chat Workspace + Conversations List */}
      <div id="in-app-support-form" className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Conversations Sidebar */}
        <section className="lg:col-span-4 space-y-4">
          <div className="bg-card rounded-xl border border-border p-5 space-y-3">
            <div className={`flex items-center justify-between gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-base font-bold text-foreground">{t('support.myTicketsTitle')}</h3>
              <button
                type="button"
                onClick={startNewChat}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 transition"
              >
                <MessageSquarePlus size={14} />
                <span>{t('support.newChatBtn')}</span>
              </button>
            </div>

            {isPlatformAdmin && (
              <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-muted/50 border border-border">
                <button
                  type="button"
                  onClick={() => setInboxMode('mine')}
                  className={`px-2 py-1.5 rounded-md text-xs font-medium transition ${
                    inboxMode === 'mine'
                      ? 'bg-card text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {t('support.adminTabMine')}
                </button>
                <button
                  type="button"
                  onClick={() => setInboxMode('admin')}
                  className={`flex items-center justify-center gap-1 px-2 py-1.5 rounded-md text-xs font-medium transition ${
                    inboxMode === 'admin'
                      ? 'bg-card text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Inbox size={12} />
                  <span>{t('support.adminTabInbox')}</span>
                </button>
              </div>
            )}

            {displayedTickets.length === 0 ? (
              <p className="text-xs text-muted-foreground py-6 text-center">{t('support.noTickets')}</p>
            ) : (
              <div className="space-y-2 max-h-[380px] overflow-y-auto">
                {displayedTickets.map((ticket) => {
                  const selected = panelMode === 'chat' && activeTicketRef === ticket.ticketRef;
                  const unread = ticket.unreadByUser ?? 0;
                  return (
                    <button
                      key={ticket.ticketRef}
                      type="button"
                      onClick={() => openChatForTicket(ticket)}
                      className={`w-full text-start rounded-xl border p-3 space-y-1.5 transition ${
                        selected
                          ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
                          : 'border-border hover:bg-muted/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-mono font-semibold text-primary">{ticket.ticketRef}</span>
                        <div className="flex items-center gap-1.5">
                          {unread > 0 && (
                            <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-bold">
                              {unread}
                            </span>
                          )}
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-muted text-foreground">
                            {statusLabel(ticket.status)}
                          </span>
                        </div>
                      </div>
                      <p className="text-sm font-medium text-foreground truncate">{ticket.subject}</p>
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                        <span>{categoryLabel(ticket.category)}</span>
                        <span>
                          {new Date(ticket.lastMessageAt || ticket.createdAtUtc).toLocaleDateString(
                            isRTL ? 'ar-EG' : 'en-US',
                          )}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="bg-card rounded-xl border border-border p-5 space-y-3">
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

        {/* Main Panel: Either New Conversation Form OR Live Chat Thread */}
        <section className="lg:col-span-8 bg-card rounded-xl border border-border p-6 flex flex-col">
          {panelMode === 'chat' && activeTicket ? (
            <div className="flex flex-col h-full min-h-[520px] space-y-4">
              {/* Chat Header */}
              <div className="border-b border-border pb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-mono font-bold text-primary bg-primary/10 px-2 py-0.5 rounded">
                      {activeTicket.ticketRef}
                    </span>
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                      {t('support.chatLiveBadge')}
                    </span>
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-muted text-foreground">
                      {statusLabel(activeTicket.status)}
                    </span>
                  </div>
                  <h3 className="text-base font-bold text-foreground truncate">{activeTicket.subject}</h3>
                  <p className="text-xs text-muted-foreground">{categoryLabel(activeTicket.category)}</p>
                </div>

                <div className="flex items-center gap-2">
                  {isPlatformAdmin && activeTicket.status !== 'queued_offline' && (
                    <select
                      aria-label={t('support.adminStatusLabel')}
                      value={activeTicket.status}
                      onChange={(e) =>
                        void handleAdminStatusChange(
                          e.target.value as Exclude<SupportTicketStatus, 'queued_offline'>,
                        )
                      }
                      className="px-2.5 py-1.5 rounded-lg border border-border bg-card text-xs text-foreground"
                    >
                      <option value="open">{t('support.statuses.open')}</option>
                      <option value="in_progress">{t('support.statuses.in_progress')}</option>
                      <option value="resolved">{t('support.statuses.resolved')}</option>
                      <option value="closed">{t('support.statuses.closed')}</option>
                    </select>
                  )}
                  <button
                    type="button"
                    onClick={() => void loadMessagesForTicket(activeTicket)}
                    className="p-2 rounded-lg border border-border hover:bg-accent text-muted-foreground"
                    title={t('common.refresh')}
                  >
                    <RefreshCw size={14} className={loadingMessages ? 'animate-spin' : ''} />
                  </button>
                  <button
                    type="button"
                    onClick={startNewChat}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs font-medium hover:bg-accent"
                  >
                    <MessageSquarePlus size={14} />
                    <span>{t('support.newChatBtn')}</span>
                  </button>
                </div>
              </div>

              {/* Chat Messages Feed */}
              <div className="flex-1 overflow-y-auto max-h-[380px] space-y-3 p-3 rounded-xl bg-muted/20 border border-border/60">
                {messages.map((msg) => {
                  const isSupport = msg.senderType === 'support';
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isSupport ? 'items-start' : 'items-end'}`}
                    >
                      <div
                        className={`max-w-[82%] rounded-2xl px-4 py-2.5 text-sm shadow-sm ${
                          isSupport
                            ? 'bg-card border border-border text-foreground rounded-tl-sm'
                            : 'bg-primary text-primary-foreground rounded-tr-sm'
                        }`}
                      >
                        <div className="flex items-center gap-2 mb-1 text-[11px] opacity-80">
                          <span className="font-semibold">
                            {isSupport ? msg.senderName || t('support.chatSenderSupport') : t('support.chatSenderUser')}
                          </span>
                          {msg.deliveredVia === 'gmail_reply' && (
                            <span className="px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px]">
                              {t('support.chatViaGmailBadge')}
                            </span>
                          )}
                        </div>
                        <p className="whitespace-pre-wrap leading-relaxed">{msg.body}</p>
                        <p className="text-[10px] opacity-70 mt-1 text-end">
                          {new Date(msg.createdAtUtc).toLocaleTimeString(isRTL ? 'ar-EG' : 'en-US', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>
                      </div>
                    </div>
                  );
                })}
                <div ref={chatEndRef} />
              </div>

              {/* Reply Composer */}
              {activeTicket.status === 'closed' ? (
                <div className="rounded-xl border border-border bg-muted/40 p-3 text-xs text-muted-foreground text-center">
                  {t('support.chatClosedNotice')}
                </div>
              ) : (
                <form onSubmit={handleSendReply} className="space-y-2">
                  <div className="flex gap-2">
                    <textarea
                      rows={2}
                      maxLength={2000}
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleSendReply(e);
                        }
                      }}
                      placeholder={t('support.chatReplyPlaceholder')}
                      disabled={sendingReply || activeTicket.status === 'queued_offline'}
                      className="flex-1 px-3 py-2 border border-border rounded-xl text-sm bg-card text-foreground focus:outline-none focus:ring-2 focus:ring-primary resize-none"
                    />
                    <button
                      type="submit"
                      disabled={sendingReply || !replyText.trim() || activeTicket.status === 'queued_offline'}
                      className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50 flex items-center gap-1.5 self-end"
                    >
                      <Send size={15} />
                      <span>{sendingReply ? t('support.chatSending') : t('support.chatSendBtn')}</span>
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span>
                      {quota
                        ? t('support.chatQuotaLabel', {
                            used: quota.messagesLastHour,
                            max: quota.maxMessagesPerHour,
                            ticketsUsed: quota.ticketsToday,
                            ticketsMax: quota.maxTicketsPerDay,
                          })
                        : ''}
                    </span>
                    <span dir="ltr">{replyText.length}/2000</span>
                  </div>
                </form>
              )}
            </div>
          ) : (
            <div className="space-y-4">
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

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
                  >
                    <Send size={15} />
                    {submitting ? t('support.submittingTicket') : t('support.submitTicket')}
                  </button>
                  {quota && (
                    <span className="text-[11px] text-muted-foreground">
                      {t('support.chatQuotaLabel', {
                        used: quota.messagesLastHour,
                        max: quota.maxMessagesPerHour,
                        ticketsUsed: quota.ticketsToday,
                        ticketsMax: quota.maxTicketsPerDay,
                      })}
                    </span>
                  )}
                </div>
              </form>
            </div>
          )}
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
