import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildSanitizedIncidentPayload,
  createIncidentRef,
  flushPendingUpdateIncidents,
  getOrCreateInstallId,
  readIncidentsOutbox,
  recordUpdateIncident,
  type UpdateIncidentRecord,
} from './updateIncidents';
import {
  clearInstallAttempt,
  reconcileFirstRun,
  recordInstallAttempt,
} from './updateRecovery';
import {
  flushPendingSupportTickets,
  listMySupportTickets,
  submitSupportTicket,
  type SupportTicketItem,
} from './supportTickets';
import { OWNER_SUPPORT_CHANNELS } from './supportChannels';
import { localErrorMonitor } from './reliability';

class MemoryStorage {
  private values = new Map<string, string>();
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}

describe('Phase 1 W5 failure incidents, first-run recovery, and Support tickets', () => {
  let storage: MemoryStorage;
  let idbMap: Map<string, unknown>;

  beforeEach(() => {
    storage = new MemoryStorage();
    idbMap = new Map<string, unknown>();
    localErrorMonitor.clear();
  });

  const idbHelpers = () => ({
    readIdb: async <T>(k: string) => (idbMap.get(k) as T | undefined) ?? null,
    writeIdb: async (k: string, v: unknown) => {
      idbMap.set(k, structuredClone(v));
    },
    deleteIdb: async (k: string) => {
      idbMap.delete(k);
    },
  });

  it('generates stable random installId, readable refs, and queues incidents offline until reconnect (W5)', async () => {
    const id1 = getOrCreateInstallId(storage);
    const id2 = getOrCreateInstallId(storage);
    expect(id1).toBe(id2);
    expect(id1).toMatch(/^[a-f0-9-]{8,64}$/i);

    const ref = createIncidentRef('UPD');
    expect(ref).toMatch(/^FAT-UPD-[A-Z0-9]+$/);

    const sanitized = buildSanitizedIncidentPayload({
      incidentRef: ref,
      installId: id1,
      platform: 'windows',
      arch: 'x86_64',
      channel: 'stable',
      fromVersion: '1.0.0',
      targetVersion: '1.1.0',
      stage: 'download',
      errorCode: 'network_unavailable',
    });
    expect(JSON.stringify(sanitized)).not.toMatch(/password|token|invoice/i);

    // 1. Offline send fails -> persisted in outbox
    const io = idbHelpers();
    const offlineTransport = {
      send: async () => ({ ok: false as const, error: 'offline' }),
    };
    const recorded = await recordUpdateIncident(
      {
        incidentRef: ref,
        installId: id1,
        platform: 'windows',
        arch: 'x86_64',
        channel: 'stable',
        fromVersion: '1.0.0',
        targetVersion: '1.1.0',
        stage: 'download',
        errorCode: 'network_unavailable',
      },
      { storage, transport: offlineTransport, ...io },
    );
    expect(recorded.delivered).toBe(false);
    expect(await readIncidentsOutbox({ storage, ...io })).toHaveLength(1);

    // 2. Duplicate failure on same stage does not double-queue
    await recordUpdateIncident(
      {
        incidentRef: ref,
        installId: id1,
        platform: 'windows',
        arch: 'x86_64',
        channel: 'stable',
        fromVersion: '1.0.0',
        targetVersion: '1.1.0',
        stage: 'download',
        errorCode: 'network_unavailable',
      },
      { storage, transport: offlineTransport, ...io },
    );
    expect(await readIncidentsOutbox({ storage, ...io })).toHaveLength(1);

    // 3. Reconnect flushes logically once and clears outbox
    const sentRecords: UpdateIncidentRecord[] = [];
    const onlineTransport = {
      send: async (r: UpdateIncidentRecord) => {
        sentRecords.push(r);
        return { ok: true as const };
      },
    };
    const flushed = await flushPendingUpdateIncidents({ storage, transport: onlineTransport, ...io });
    expect(flushed.sentCount).toBe(1);
    expect(flushed.remaining).toHaveLength(0);
    expect(sentRecords[0].incidentRef).toBe(ref);
  });

  it('distinguishes install started from first-run verified and detects incomplete/crashed upgrades (W5)', async () => {
    const io = idbHelpers();
    const attempt = {
      incidentRef: 'FAT-UPD-ABC123',
      installId: 'install-1',
      fromVersion: '1.0.0',
      targetVersion: '1.1.0',
      channel: 'stable',
      startedAtUtc: '2026-12-03T10:00:00.000Z',
    };
    await recordInstallAttempt(attempt, { storage, ...io });

    // Still on 1.0.0 on restart -> install_incomplete
    const incomplete = await reconcileFirstRun({
      currentVersion: '1.0.0',
      bootHealthy: true,
      storage,
      ...io,
    });
    expect(incomplete.status).toBe('install_incomplete');

    // On 1.1.0 but boot unhealthy -> first_run_failed
    const crashed = await reconcileFirstRun({
      currentVersion: '1.1.0',
      bootHealthy: false,
      storage,
      ...io,
    });
    expect(crashed.status).toBe('first_run_failed');

    // On 1.1.0 and healthy -> verified and clears marker
    const verified = await reconcileFirstRun({
      currentVersion: '1.1.0',
      bootHealthy: true,
      storage,
      ...io,
    });
    expect(verified.status).toBe('verified');

    const nextBoot = await reconcileFirstRun({
      currentVersion: '1.1.0',
      bootHealthy: true,
      storage,
      ...io,
    });
    expect(nextBoot.status).toBe('none');
    await clearInstallAttempt({ storage, ...io });
  });

  it('queues Support tickets offline without PII and flushes them to the app owner on reconnect', async () => {
    const io = idbHelpers();
    localErrorMonitor.record({
      severity: 'error',
      code: 'network_unavailable',
      area: 'updater',
      message: 'Update failed',
      context: { email: 'cashier@secret.com', password: '123', stage: 'download' },
    });

    const remoteStore: SupportTicketItem[] = [];
    let online = false;
    const transport = {
      insert: async (ticket: SupportTicketItem) => {
        if (!online) return { ok: false as const, error: 'offline' };
        remoteStore.push({ ...ticket, status: 'open' });
        return { ok: true as const };
      },
      listMine: async () => (online ? remoteStore : []),
    };

    const offlineSubmit = await submitSupportTicket(
      {
        category: 'update',
        subject: 'Update stalled on cashier terminal',
        description: 'Download interrupted when Wi-Fi dropped.',
        appVersion: '1.0.0',
        platform: 'windows-x86_64',
        channel: 'stable',
        incidentRef: 'FAT-UPD-TEST01',
      },
      { storage, transport, ...io },
    );

    expect(offlineSubmit.ok).toBe(true);
    if (offlineSubmit.ok) {
      expect(offlineSubmit.delivered).toBe(false);
      expect(offlineSubmit.ticket.status).toBe('queued_offline');
      expect(JSON.stringify(offlineSubmit.ticket.diagnostics)).not.toContain('cashier@secret.com');
      expect(JSON.stringify(offlineSubmit.ticket.diagnostics)).not.toContain('password');
    }

    // Reconnect and flush
    online = true;
    const flushed = await flushPendingSupportTickets({ storage, transport, ...io });
    expect(flushed.sentCount).toBe(1);
    expect(flushed.remaining).toHaveLength(0);

    const mine = await listMySupportTickets({ storage, transport, ...io });
    expect(mine).toHaveLength(1);
    expect(mine[0].status).toBe('open');
    expect(mine[0].incidentRef).toBe('FAT-UPD-TEST01');
  });

  it('exposes HTTPS direct owner support channels for Telegram, WhatsApp, and Gmail', () => {
    expect(OWNER_SUPPORT_CHANNELS.telegramHandle).toBe('@ahmed_mabrouk10');
    expect(OWNER_SUPPORT_CHANNELS.telegramUrl).toBe('https://t.me/ahmed_mabrouk10');
    expect(OWNER_SUPPORT_CHANNELS.whatsappHandle).toBe('ahmed.mabrouk.1');
    expect(OWNER_SUPPORT_CHANNELS.whatsappUrl).toBe('https://wa.me/ahmed.mabrouk.1');
    expect(OWNER_SUPPORT_CHANNELS.gmailAddress).toBe('ahmed.mabrouk.dev@gmail.com');
    expect(OWNER_SUPPORT_CHANNELS.gmailComposeUrl.startsWith('https://')).toBe(true);
  });
});
