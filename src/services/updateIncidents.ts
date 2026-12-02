import { idbGet, idbSet } from '@/db/idb';
import { sanitizeDiagnosticContext } from '@/services/reliability';
import { supabase } from '@/services/supabase';

export const INSTALL_ID_KEY = 'fatora.install_id.v1';
export const INCIDENTS_OUTBOX_KEY = 'fatora.update.incidents.outbox.v1';

export type UpdateIncidentStage =
  | 'check'
  | 'precheck'
  | 'download'
  | 'verify'
  | 'install'
  | 'first_run_failed'
  | 'first_run_verified';

export interface UpdateIncidentRecord {
  incidentRef: string;
  installId: string;
  teamId: string | null;
  platform: string;
  arch: string;
  channel: string;
  fromVersion: string;
  targetVersion: string | null;
  stage: UpdateIncidentStage;
  errorCode: string | null;
  occurredAtUtc: string;
}

function getStorage(): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  return typeof window !== 'undefined' ? window.localStorage : undefined;
}

function randomUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const part = () => Math.floor(Math.random() * 0xffff).toString(16).padStart(4, '0');
  return `${part()}${part()}-${part()}-4${part().slice(1)}-a${part().slice(1)}-${part()}${part()}${part()}`;
}

export function getOrCreateInstallId(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = getStorage()): string {
  try {
    const existing = storage?.getItem(INSTALL_ID_KEY);
    if (existing && /^[a-z0-9-]{8,64}$/i.test(existing)) {
      return existing;
    }
  } catch {
    /* ignore */
  }
  const created = randomUuid();
  try {
    storage?.setItem(INSTALL_ID_KEY, created);
  } catch {
    /* ignore */
  }
  return created;
}

export function createIncidentRef(prefix: 'UPD' | 'SUP' = 'UPD'): string {
  const timePart = Date.now().toString(36).toUpperCase().slice(-4);
  const randPart = Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4).padEnd(4, '0');
  return `FAT-${prefix}-${timePart}${randPart}`;
}

function cleanCode(value: string | null | undefined, fallback: string): string {
  if (!value) return fallback;
  const normalized = value.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 64);
  return normalized || fallback;
}

export function buildSanitizedIncidentPayload(input: {
  incidentRef: string;
  installId: string;
  teamId?: string | null;
  platform: string;
  arch: string;
  channel: string;
  fromVersion: string;
  targetVersion?: string | null;
  stage: UpdateIncidentStage;
  errorCode?: string | null;
  occurredAtUtc?: string;
}): UpdateIncidentRecord {
  const safeCtx = sanitizeDiagnosticContext({
    platform: input.platform,
    arch: input.arch,
    channel: input.channel,
    fromVersion: input.fromVersion,
    targetVersion: input.targetVersion ?? undefined,
    errorCode: input.errorCode ?? undefined,
  });

  return {
    incidentRef: cleanCode(input.incidentRef, createIncidentRef('UPD')),
    installId: cleanCode(input.installId, 'unknown-install'),
    teamId: input.teamId ?? null,
    platform: String(safeCtx?.platform || 'windows'),
    arch: String(safeCtx?.arch || 'x86_64'),
    channel: String(safeCtx?.channel || 'stable'),
    fromVersion: String(safeCtx?.fromVersion || '0.0.0'),
    targetVersion: safeCtx?.targetVersion ? String(safeCtx.targetVersion) : null,
    stage: input.stage,
    errorCode: input.errorCode ? cleanCode(input.errorCode, 'unknown_error') : null,
    occurredAtUtc: input.occurredAtUtc || new Date().toISOString(),
  };
}

export async function readIncidentsOutbox(options?: {
  storage?: Pick<Storage, 'getItem'>;
  readIdb?: <T>(key: string, strict?: boolean) => Promise<T | null>;
}): Promise<UpdateIncidentRecord[]> {
  const readIdbFn = options?.readIdb ?? idbGet;
  try {
    const idbList = await readIdbFn<UpdateIncidentRecord[]>(INCIDENTS_OUTBOX_KEY, false);
    if (Array.isArray(idbList)) return idbList;
  } catch {
    /* fallback to localStorage */
  }
  const storage = options?.storage ?? getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(INCIDENTS_OUTBOX_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as UpdateIncidentRecord[]) : [];
  } catch {
    return [];
  }
}

async function writeIncidentsOutbox(
  items: UpdateIncidentRecord[],
  options?: {
    storage?: Pick<Storage, 'setItem'>;
    writeIdb?: (key: string, value: unknown, strict?: boolean) => Promise<void>;
  },
): Promise<void> {
  const trimmed = items.slice(-100);
  const storage = options?.storage ?? getStorage();
  try {
    storage?.setItem(INCIDENTS_OUTBOX_KEY, JSON.stringify(trimmed));
  } catch {
    /* ignore */
  }
  const writeIdbFn = options?.writeIdb ?? idbSet;
  await writeIdbFn(INCIDENTS_OUTBOX_KEY, trimmed, false).catch(() => {});
}

export interface IncidentTransport {
  send: (record: UpdateIncidentRecord) => Promise<{ ok: true } | { ok: false; error: string }>;
}

const supabaseIncidentTransport: IncidentTransport = {
  async send(record) {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const userId = sessionData.session?.user?.id;
      if (!userId) {
        return { ok: false, error: 'unauthenticated' };
      }
      const { error } = await supabase.from('update_incidents').upsert(
        {
          incident_ref: record.incidentRef,
          install_id: record.installId,
          team_id: record.teamId,
          reporter_user_id: userId,
          platform: record.platform,
          arch: record.arch,
          channel: record.channel,
          from_version: record.fromVersion,
          target_version: record.targetVersion,
          stage: record.stage,
          error_code: record.errorCode,
          occurred_at: record.occurredAtUtc,
        },
        { onConflict: 'incident_ref,stage', ignoreDuplicates: true },
      );
      if (error) return { ok: false, error: error.message };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'network_error' };
    }
  },
};

export async function recordUpdateIncident(
  input: Parameters<typeof buildSanitizedIncidentPayload>[0],
  options?: {
    transport?: IncidentTransport;
    storage?: Pick<Storage, 'getItem' | 'setItem'>;
    readIdb?: <T>(key: string, strict?: boolean) => Promise<T | null>;
    writeIdb?: (key: string, value: unknown, strict?: boolean) => Promise<void>;
  },
): Promise<{ record: UpdateIncidentRecord; delivered: boolean }> {
  const record = buildSanitizedIncidentPayload(input);
  const current = await readIncidentsOutbox(options);
  const exists = current.some(
    (entry) => entry.incidentRef === record.incidentRef && entry.stage === record.stage,
  );
  const next = exists ? current : [...current, record];
  await writeIncidentsOutbox(next, options);

  const flushResult = await flushPendingUpdateIncidents(options);
  const stillPending = flushResult.remaining.some(
    (entry) => entry.incidentRef === record.incidentRef && entry.stage === record.stage,
  );
  return { record, delivered: !stillPending };
}

export async function flushPendingUpdateIncidents(options?: {
  transport?: IncidentTransport;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  readIdb?: <T>(key: string, strict?: boolean) => Promise<T | null>;
  writeIdb?: (key: string, value: unknown, strict?: boolean) => Promise<void>;
}): Promise<{ sentCount: number; remaining: UpdateIncidentRecord[] }> {
  const transport = options?.transport ?? supabaseIncidentTransport;
  const outbox = await readIncidentsOutbox(options);
  if (outbox.length === 0) return { sentCount: 0, remaining: [] };

  const remaining: UpdateIncidentRecord[] = [];
  let sentCount = 0;

  for (const item of outbox) {
    const res = await transport.send(item);
    if (res.ok) {
      sentCount += 1;
    } else {
      remaining.push(item);
    }
  }

  await writeIncidentsOutbox(remaining, options);
  return { sentCount, remaining };
}
