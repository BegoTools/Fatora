import { idbGet, idbSet } from '@/db/idb';
import { localErrorMonitor, sanitizeDiagnosticContext } from '@/services/reliability';
import { supabase } from '@/services/supabase';
import { createIncidentRef, getOrCreateInstallId } from '@/services/updateIncidents';

export const SUPPORT_OUTBOX_KEY = 'fatora.support.tickets.outbox.v1';

export type SupportTicketCategory = 'update' | 'crash' | 'bug' | 'question' | 'other';
export type SupportTicketStatus = 'open' | 'in_progress' | 'resolved' | 'closed' | 'queued_offline';

export interface SupportTicketItem {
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
  insert: (ticket: SupportTicketItem) => Promise<{ ok: true } | { ok: false; error: string }>;
  listMine: () => Promise<SupportTicketItem[]>;
}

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
        // Unique conflict means this ticket was already accepted by the server.
        if (error.code === '23505') return { ok: true };
        return { ok: false, error: error.message };
      }

      try {
        await supabase.functions.invoke('notify-support-ticket', {
          body: { ticketRef: ticket.ticketRef },
        });
      } catch {
        /* non-blocking: ticket is already safely persisted in Supabase */
      }

      return { ok: true };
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
        .select('ticket_ref, install_id, team_id, category, subject, description, app_version, platform, channel, incident_ref, diagnostics, status, created_at')
        .eq('reporter_user_id', userId)
        .order('created_at', { ascending: false })
        .limit(25);
      if (error || !data) return [];
      return data.map((row) => ({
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
      }));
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
): Promise<{ ok: true; ticket: SupportTicketItem; delivered: boolean } | { ok: false; errorCode: string }> {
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
  };

  const transport = options?.transport ?? supabaseSupportTransport;
  const sent = await transport.insert(ticket);
  if (sent.ok) {
    return { ok: true, ticket, delivered: true };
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
