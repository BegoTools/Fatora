import { idbGet, idbSet } from '@/db/idb';
import { localErrorMonitor, sanitizeDiagnosticContext } from '@/services/reliability';
import { supabase } from '@/services/supabase';
import { createIncidentRef, getOrCreateInstallId } from '@/services/updateIncidents';

export const SUPPORT_OUTBOX_KEY = 'fatora.support.tickets.outbox.v1';

export type SupportTicketCategory = 'update' | 'crash' | 'bug' | 'question' | 'other';
export type SupportTicketStatus = 'open' | 'in_progress' | 'resolved' | 'closed' | 'queued_offline';
export type SupportEmailDeliveryStatus = 'pending' | 'sent' | 'not_configured' | 'failed' | 'rate_limited';

export interface SupportTicketItem {
  id?: string;
  ticketRef: string;
  installId: string;
  teamId: string | null;
  category: SupportTicketCategory;
  subject: string;
  description: string;
  appVersion: string;
  platform: string;
  channel: string;
  incidentRef: string | null;
  diagnostics: Record<string, string | number | boolean>;
  status: SupportTicketStatus;
  createdAtUtc: string;
  lastMessageAt?: string;
  unreadByUser?: number;
  emailDeliveryStatus?: SupportEmailDeliveryStatus;
}

export interface SupportMessageItem {
  id: string;
  ticketId: string;
  ticketRef: string;
  senderType: 'user' | 'support';
  senderUserId: string | null;
  senderName: string | null;
  body: string;
  deliveredVia: 'in_app' | 'gmail_reply' | 'email_sync';
  createdAtUtc: string;
}

export interface SupportUsageQuota {
  ticketsToday: number;
  maxTicketsPerDay: number;
  messagesLastHour: number;
  maxMessagesPerHour: number;
  messagesToday: number;
  maxMessagesPerDay: number;
}

export interface SubmitSupportTicketInput {
  category: SupportTicketCategory;
  subject: string;
  description: string;
  appVersion: string;
  platform: string;
  channel: string;
  teamId?: string | null;
  incidentRef?: string | null;
  extraDiagnostics?: Record<string, unknown>;
}

function getStorage(): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  return typeof window !== 'undefined' ? window.localStorage : undefined;
}

export function buildSanitizedSupportDiagnostics(input: {
  installId: string;
  appVersion: string;
  platform: string;
  channel: string;
  incidentRef?: string | null;
  extraDiagnostics?: Record<string, unknown>;
}): Record<string, string | number | boolean> {
  const recentCodes = localErrorMonitor
    .list()
    .slice(-5)
    .map((evt) => `${evt.area}:${evt.code}`)
    .join(',');

  return (
    sanitizeDiagnosticContext({
      installId: input.installId,
      appVersion: input.appVersion,
      platform: input.platform,
      channel: input.channel,
      incidentRef: input.incidentRef ?? undefined,
      recentEventCodes: recentCodes || undefined,
      ...(input.extraDiagnostics || {}),
    }) || {}
  );
}

export async function readSupportOutbox(options?: {
  storage?: Pick<Storage, 'getItem'>;
  readIdb?: <T>(key: string, strict?: boolean) => Promise<T | null>;
}): Promise<SupportTicketItem[]> {
  const readIdbFn = options?.readIdb ?? idbGet;
  try {
    const idbList = await readIdbFn<SupportTicketItem[]>(SUPPORT_OUTBOX_KEY, false);
    if (Array.isArray(idbList)) return idbList;
  } catch {
    /* fallback to localStorage */
  }
  const storage = options?.storage ?? getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(SUPPORT_OUTBOX_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SupportTicketItem[]) : [];
  } catch {
    return [];
  }
}

async function writeSupportOutbox(
  items: SupportTicketItem[],
  options?: {
    storage?: Pick<Storage, 'setItem'>;
    writeIdb?: (key: string, value: unknown, strict?: boolean) => Promise<void>;
  },
): Promise<void> {
  const trimmed = items.slice(-50);
  const storage = options?.storage ?? getStorage();
  try {
    storage?.setItem(SUPPORT_OUTBOX_KEY, JSON.stringify(trimmed));
  } catch {
    /* ignore */
  }
  const writeIdbFn = options?.writeIdb ?? idbSet;
  await writeIdbFn(SUPPORT_OUTBOX_KEY, trimmed, false).catch(() => {});
}

export interface SupportTicketTransport {
  insert: (
    ticket: SupportTicketItem,
  ) => Promise<{ ok: true; emailed?: boolean; emailReason?: string } | { ok: false; error: string }>;
  listMine: () => Promise<SupportTicketItem[]>;
}

function mapTicketRow(row: Record<string, unknown>): SupportTicketItem {
  return {
    id: row.id ? String(row.id) : undefined,
    ticketRef: String(row.ticket_ref),
    installId: String(row.install_id),
    teamId: (row.team_id as string | null) ?? null,
    category: row.category as SupportTicketCategory,
    subject: String(row.subject),
    description: String(row.description),
    appVersion: String(row.app_version),
    platform: String(row.platform),
    channel: String(row.channel),
    incidentRef: (row.incident_ref as string | null) ?? null,
    diagnostics: (row.diagnostics as Record<string, string | number | boolean>) || {},
    status: row.status as SupportTicketStatus,
    createdAtUtc: String(row.created_at),
    lastMessageAt: row.last_message_at ? String(row.last_message_at) : String(row.created_at),
    unreadByUser: typeof row.unread_by_user === 'number' ? row.unread_by_user : 0,
    emailDeliveryStatus: (row.email_delivery_status as SupportEmailDeliveryStatus | undefined) ?? 'pending',
  };
}

function mapMessageRow(row: Record<string, unknown>): SupportMessageItem {
  return {
    id: String(row.id),
    ticketId: String(row.ticket_id),
    ticketRef: String(row.ticket_ref),
    senderType: row.sender_type === 'support' ? 'support' : 'user',
    senderUserId: row.sender_user_id ? String(row.sender_user_id) : null,
    senderName: row.sender_name ? String(row.sender_name) : null,
    body: String(row.body),
    deliveredVia:
      row.delivered_via === 'gmail_reply'
        ? 'gmail_reply'
        : row.delivered_via === 'email_sync'
          ? 'email_sync'
          : 'in_app',
    createdAtUtc: String(row.created_at),
  };
}

const TICKET_SELECT_COLS =
  'id, ticket_ref, install_id, team_id, category, subject, description, app_version, platform, channel, incident_ref, diagnostics, status, created_at, last_message_at, unread_by_user, email_delivery_status';

const supabaseSupportTransport: SupportTicketTransport = {
  async insert(ticket) {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const userId = sessionData.session?.user?.id;
      if (!userId) return { ok: false, error: 'unauthenticated' };

      const { error } = await supabase.from('support_tickets').insert({
        ticket_ref: ticket.ticketRef,
        install_id: ticket.installId,
        team_id: ticket.teamId,
        reporter_user_id: userId,
        category: ticket.category,
        subject: ticket.subject,
        description: ticket.description,
        app_version: ticket.appVersion,
        platform: ticket.platform,
        channel: ticket.channel,
        incident_ref: ticket.incidentRef,
        diagnostics: ticket.diagnostics,
        status: 'open',
      });
      if (error) {
        if (error.code === '23505') return { ok: true };
        if (error.message?.includes('support_ticket_rate_limited')) {
          return { ok: false, error: 'support_ticket_rate_limited' };
        }
        return { ok: false, error: error.message };
      }

      let emailed = false;
      let emailReason: string | undefined;
      try {
        const { data: fnData } = await supabase.functions.invoke('notify-support-ticket', {
          body: { ticketRef: ticket.ticketRef },
        });
        if (fnData && typeof fnData === 'object') {
          emailed = Boolean((fnData as { emailed?: boolean }).emailed);
          const r = (fnData as { reason?: string }).reason;
          if (typeof r === 'string') emailReason = r;
        }
      } catch {
        /* non-blocking: ticket is already safely persisted in Supabase */
      }

      return { ok: true, emailed, emailReason };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'network_error' };
    }
  },
  async listMine() {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const userId = sessionData.session?.user?.id;
      if (!userId) return [];
      const { data, error } = await supabase
        .from('support_tickets')
        .select(TICKET_SELECT_COLS)
        .eq('reporter_user_id', userId)
        .order('last_message_at', { ascending: false })
        .limit(30);
      if (error || !data) return [];
      return data.map((row) => mapTicketRow(row as Record<string, unknown>));
    } catch {
      return [];
    }
  },
};

export async function submitSupportTicket(
  input: SubmitSupportTicketInput,
  options?: {
    transport?: SupportTicketTransport;
    storage?: Pick<Storage, 'getItem' | 'setItem'>;
    readIdb?: <T>(key: string, strict?: boolean) => Promise<T | null>;
    writeIdb?: (key: string, value: unknown, strict?: boolean) => Promise<void>;
  },
): Promise<
  | { ok: true; ticket: SupportTicketItem; delivered: boolean; emailed?: boolean; emailReason?: string }
  | { ok: false; errorCode: string }
> {
  const subject = input.subject.trim();
  const description = input.description.trim();
  if (subject.length < 3 || subject.length > 160) {
    return { ok: false, errorCode: 'invalid_subject_length' };
  }
  if (description.length < 5 || description.length > 2000) {
    return { ok: false, errorCode: 'invalid_description_length' };
  }

  const installId = getOrCreateInstallId(options?.storage);
  const ticketRef = createIncidentRef('SUP');
  const incidentRef = input.incidentRef?.trim() || null;
  const diagnostics = buildSanitizedSupportDiagnostics({
    installId,
    appVersion: input.appVersion,
    platform: input.platform,
    channel: input.channel,
    incidentRef,
    extraDiagnostics: input.extraDiagnostics,
  });

  const ticket: SupportTicketItem = {
    ticketRef,
    installId,
    teamId: input.teamId ?? null,
    category: input.category,
    subject,
    description,
    appVersion: input.appVersion,
    platform: input.platform,
    channel: input.channel,
    incidentRef,
    diagnostics,
    status: 'open',
    createdAtUtc: new Date().toISOString(),
    lastMessageAt: new Date().toISOString(),
    unreadByUser: 0,
  };

  const transport = options?.transport ?? supabaseSupportTransport;
  const sent = await transport.insert(ticket);
  if (sent.ok) {
    return { ok: true, ticket, delivered: true, emailed: sent.emailed, emailReason: sent.emailReason };
  }

  if (sent.error === 'support_ticket_rate_limited') {
    return { ok: false, errorCode: 'support_ticket_rate_limited' };
  }

  const queuedTicket: SupportTicketItem = { ...ticket, status: 'queued_offline' };
  const current = await readSupportOutbox(options);
  await writeSupportOutbox([queuedTicket, ...current], options);
  return { ok: true, ticket: queuedTicket, delivered: false };
}

export async function flushPendingSupportTickets(options?: {
  transport?: SupportTicketTransport;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  readIdb?: <T>(key: string, strict?: boolean) => Promise<T | null>;
  writeIdb?: (key: string, value: unknown, strict?: boolean) => Promise<void>;
}): Promise<{ sentCount: number; remaining: SupportTicketItem[] }> {
  const transport = options?.transport ?? supabaseSupportTransport;
  const outbox = await readSupportOutbox(options);
  if (outbox.length === 0) return { sentCount: 0, remaining: [] };

  const remaining: SupportTicketItem[] = [];
  let sentCount = 0;

  for (const ticket of outbox) {
    const res = await transport.insert(ticket);
    if (res.ok) {
      sentCount += 1;
    } else {
      remaining.push(ticket);
    }
  }

  await writeSupportOutbox(remaining, options);
  return { sentCount, remaining };
}

export async function listMySupportTickets(options?: {
  transport?: SupportTicketTransport;
  storage?: Pick<Storage, 'getItem'>;
  readIdb?: <T>(key: string, strict?: boolean) => Promise<T | null>;
}): Promise<SupportTicketItem[]> {
  const transport = options?.transport ?? supabaseSupportTransport;
  const [queued, remote] = await Promise.all([readSupportOutbox(options), transport.listMine()]);
  const remoteRefs = new Set(remote.map((t) => t.ticketRef));
  const pendingOnly = queued.filter((t) => !remoteRefs.has(t.ticketRef));
  return [...pendingOnly, ...remote];
}

export async function listSupportMessages(ticketRef: string): Promise<SupportMessageItem[]> {
  try {
    const { data, error } = await supabase
      .from('support_messages')
      .select('id, ticket_id, ticket_ref, sender_type, sender_user_id, sender_name, body, delivered_via, created_at')
      .eq('ticket_ref', ticketRef)
      .order('created_at', { ascending: true })
      .limit(150);

    if (error || !data) return [];
    return data.map((row) => mapMessageRow(row as Record<string, unknown>));
  } catch {
    return [];
  }
}

export async function sendSupportMessage(
  ticketRef: string,
  rawBody: string,
  options?: { asSupportAdmin?: boolean; senderName?: string },
): Promise<
  | { ok: true; message: SupportMessageItem; emailed?: boolean; emailReason?: string }
  | { ok: false; errorCode: string }
> {
  const body = rawBody.trim();
  if (body.length < 1 || body.length > 2000) {
    return { ok: false, errorCode: 'invalid_message_length' };
  }

  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const user = sessionData.session?.user;
    if (!user) return { ok: false, errorCode: 'unauthenticated' };

    const { data: ticketRow, error: ticketErr } = await supabase
      .from('support_tickets')
      .select('id, ticket_ref')
      .eq('ticket_ref', ticketRef)
      .maybeSingle();

    if (ticketErr || !ticketRow) {
      return { ok: false, errorCode: 'ticket_not_found' };
    }

    const senderType = options?.asSupportAdmin ? 'support' : 'user';
    const { data: inserted, error: insertErr } = await supabase
      .from('support_messages')
      .insert({
        ticket_id: ticketRow.id,
        ticket_ref: ticketRow.ticket_ref,
        sender_type: senderType,
        sender_user_id: user.id,
        sender_name: options?.senderName || (senderType === 'support' ? 'الدعم الفني' : null),
        body,
        delivered_via: 'in_app',
      })
      .select('id, ticket_id, ticket_ref, sender_type, sender_user_id, sender_name, body, delivered_via, created_at')
      .single();

    if (insertErr || !inserted) {
      const msg = insertErr?.message || '';
      if (msg.includes('support_ticket_closed')) return { ok: false, errorCode: 'support_ticket_closed' };
      if (msg.includes('support_ticket_message_limit')) return { ok: false, errorCode: 'support_ticket_message_limit' };
      if (msg.includes('support_message_hourly_limit')) return { ok: false, errorCode: 'support_message_hourly_limit' };
      if (msg.includes('support_message_daily_limit')) return { ok: false, errorCode: 'support_message_daily_limit' };
      return { ok: false, errorCode: 'send_failed' };
    }

    const mapped = mapMessageRow(inserted as Record<string, unknown>);
    let emailed = false;
    let emailReason: string | undefined;

    if (senderType === 'user') {
      try {
        const { data: fnData } = await supabase.functions.invoke('notify-support-ticket', {
          body: { ticketRef: ticketRow.ticket_ref, messageId: mapped.id },
        });
        if (fnData && typeof fnData === 'object') {
          emailed = Boolean((fnData as { emailed?: boolean }).emailed);
          const r = (fnData as { reason?: string }).reason;
          if (typeof r === 'string') emailReason = r;
        }
      } catch {
        /* non-blocking */
      }
    }

    return { ok: true, message: mapped, emailed, emailReason };
  } catch {
    return { ok: false, errorCode: 'network_error' };
  }
}

export async function markSupportTicketRead(ticketRef: string): Promise<void> {
  try {
    await supabase.rpc('mark_support_ticket_read', { p_ticket_ref: ticketRef });
  } catch {
    /* ignore */
  }
}

export async function getSupportUsageQuota(): Promise<SupportUsageQuota> {
  const fallback: SupportUsageQuota = {
    ticketsToday: 0,
    maxTicketsPerDay: 5,
    messagesLastHour: 0,
    maxMessagesPerHour: 30,
    messagesToday: 0,
    maxMessagesPerDay: 100,
  };
  try {
    const { data, error } = await supabase.rpc('get_my_support_usage');
    if (error || !data || typeof data !== 'object') return fallback;
    const d = data as Record<string, unknown>;
    return {
      ticketsToday: Number(d.ticketsToday ?? 0),
      maxTicketsPerDay: Number(d.maxTicketsPerDay ?? 5),
      messagesLastHour: Number(d.messagesLastHour ?? 0),
      maxMessagesPerHour: Number(d.maxMessagesPerHour ?? 30),
      messagesToday: Number(d.messagesToday ?? 0),
      maxMessagesPerDay: Number(d.maxMessagesPerDay ?? 100),
    };
  } catch {
    return fallback;
  }
}

export async function listAllSupportTicketsForAdmin(): Promise<SupportTicketItem[]> {
  try {
    const { data, error } = await supabase
      .from('support_tickets')
      .select(TICKET_SELECT_COLS)
      .order('last_message_at', { ascending: false })
      .limit(50);
    if (error || !data) return [];
    return data.map((row) => mapTicketRow(row as Record<string, unknown>));
  } catch {
    return [];
  }
}

export async function adminUpdateSupportTicketStatus(
  ticketRef: string,
  status: Exclude<SupportTicketStatus, 'queued_offline'>,
): Promise<boolean> {
  try {
    const { error } = await supabase.rpc('admin_update_support_ticket_status', {
      p_ticket_ref: ticketRef,
      p_status: status,
    });
    return !error;
  } catch {
    return false;
  }
}

export function subscribeToSupportMessages(
  ticketId: string,
  onMessage: (msg: SupportMessageItem) => void,
): () => void {
  if (!ticketId || typeof supabase.channel !== 'function') {
    return () => {};
  }
  const channel = supabase
    .channel(`support_messages_${ticketId}`)
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'support_messages',
        filter: `ticket_id=eq.${ticketId}`,
      },
      (payload) => {
        if (payload?.new && typeof payload.new === 'object') {
          onMessage(mapMessageRow(payload.new as Record<string, unknown>));
        }
      },
    )
    .subscribe();

  return () => {
    void supabase.removeChannel(channel);
  };
}
