import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { issueTeamTrial } from '../../supabase/functions/license-manager/trial';
import { getLicenseInfo, getTrialDaysRemaining } from './license';

const { invoke, getSession, refreshSession } = vi.hoisted(() => ({
  invoke: vi.fn(),
  getSession: vi.fn(),
  refreshSession: vi.fn(),
}));
vi.mock('./supabase', () => ({
  supabase: {
    auth: {
      getSession: (...args: unknown[]) => getSession(...args),
      refreshSession: (...args: unknown[]) => refreshSession(...args),
    },
    functions: { invoke },
  },
}));

const teamId = '11111111-1111-4111-8111-111111111111';
const start = '2026-12-01T08:00:00.000Z';
const day = 86400000;
const asBase64 = (value: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(value)));

describe('company trial', () => {
  const cache = new Map<string, string>();
  let privateKey: string;
  beforeEach(async () => {
    invoke.mockReset();
    getSession.mockReset();
    refreshSession.mockReset();
    getSession.mockResolvedValue({ data: { session: null } });
    refreshSession.mockResolvedValue({ data: { session: null } });
    cache.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => cache.get(key) ?? null,
      setItem: (key: string, value: string) => cache.set(key, value),
      removeItem: (key: string) => cache.delete(key),
    });
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse(start) + 12 * day);
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    privateKey = asBase64(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
    vi.stubEnv('VITE_TRIAL_PUBLIC_KEY', asBase64(await crypto.subtle.exportKey('spki', pair.publicKey)));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const connect = async () => invoke.mockResolvedValue({ data: { ok: true, ...await issueTeamTrial(teamId, start, privateKey) } });
  const offline = () => invoke.mockRejectedValue(new Error('offline'));

  it('uses the same server dates after clearing storage, including at the exact cutoff', async () => {
    await connect();
    localStorage.setItem('fatora_trial_start', new Date().toISOString());
    const first = await getLicenseInfo({ teamId });
    expect(first).toMatchObject({ status: 'trial', trialStartedAt: start, trialEndsAt: '2026-12-15T08:00:00.000Z' });
    expect(getTrialDaysRemaining(first)).toBe(2);
    cache.clear();
    vi.setSystemTime(Date.parse(start) + 14 * day);
    await connect();
    vi.setSystemTime(Date.parse(start) + day);
    expect(await getLicenseInfo({ teamId })).toMatchObject({ status: 'expired', isReadOnly: true });
  });

  it('accepts only a signed, matching offline receipt and does not extend it', async () => {
    await connect();
    await getLicenseInfo({ teamId });
    offline();
    expect(getTrialDaysRemaining(await getLicenseInfo({ teamId }))).toBe(2);
    const [key, receipt] = [...cache.entries()][0];
    cache.set(key.replace(teamId, 'other'), receipt);
    expect((await getLicenseInfo({ teamId: 'other' })).status).toBe('unverified');
    vi.setSystemTime(Date.parse(start) + 15 * day);
    expect((await getLicenseInfo({ teamId })).status).toBe('expired');
    cache.set(key, receipt.replace(String(Date.parse(start)), String(Date.now())));
    expect((await getLicenseInfo({ teamId })).status).toBe('unverified');
    cache.clear();
    expect((await getLicenseInfo({ teamId })).isReadOnly).toBe(true);
  });

  it('clears offline access on explicit denial and never caches unsigned replies', async () => {
    await connect();
    await getLicenseInfo({ teamId });
    invoke.mockResolvedValue({ error: {}, response: { status: 403 } });
    expect((await getLicenseInfo({ teamId })).status).toBe('unverified');
    expect(cache.size).toBe(0);
    await expect(issueTeamTrial(teamId, start)).rejects.toThrow('not configured');
    const { receipt } = await issueTeamTrial(teamId, start, privateKey);
    invoke.mockResolvedValue({ data: { ok: true, receipt } });
    expect((await getLicenseInfo({ teamId })).status).toBe('unverified');
    offline();
    expect((await getLicenseInfo({ teamId })).status).toBe('unverified');
  });

  it('F15: recovers from startup 403/401 by refreshing the auth session and retrying once', async () => {
    const validReply = { ok: true, ...await issueTeamTrial(teamId, start, privateKey) };
    // Simulate stale/expired session token on browser restart
    getSession.mockResolvedValue({
      data: { session: { access_token: 'stale-jwt', expires_at: Math.floor(Date.now() / 1000) + 300 } },
    });
    refreshSession.mockResolvedValue({
      data: { session: { access_token: 'fresh-jwt', expires_at: Math.floor(Date.now() / 1000) + 3600 } },
    });
    invoke
      .mockResolvedValueOnce({ error: { message: 'Forbidden' }, response: { status: 403 } })
      .mockResolvedValueOnce({ data: validReply });

    const info = await getLicenseInfo({ teamId });
    expect(info.status).toBe('trial');
    expect(info.isReadOnly).toBe(false);
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1]?.[1]).toMatchObject({
      headers: { Authorization: 'Bearer fresh-jwt' },
    });
  });

  it('F15: proactively refreshes an expired session token before calling license-manager', async () => {
    const validReply = { ok: true, ...await issueTeamTrial(teamId, start, privateKey) };
    getSession.mockResolvedValue({
      data: { session: { access_token: 'expired-jwt', expires_at: Math.floor(Date.now() / 1000) - 10 } },
    });
    refreshSession.mockResolvedValue({
      data: { session: { access_token: 'proactive-fresh-jwt', expires_at: Math.floor(Date.now() / 1000) + 3600 } },
    });
    invoke.mockResolvedValueOnce({ data: validReply });

    const info = await getLicenseInfo({ teamId });
    expect(info.status).toBe('trial');
    expect(info.isReadOnly).toBe(false);
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({
      headers: { Authorization: 'Bearer proactive-fresh-jwt' },
    });
  });

  it('F15: preserves valid signed offline receipt on transient 401 auth expiry instead of wiping cache', async () => {
    await connect();
    const initial = await getLicenseInfo({ teamId });
    expect(initial.status).toBe('trial');
    expect(cache.size).toBe(1);

    refreshSession.mockResolvedValue({ data: { session: null } });
    invoke.mockResolvedValue({ error: { message: 'Unauthorized' }, response: { status: 401 } });

    const fallback = await getLicenseInfo({ teamId });
    expect(fallback.status).toBe('trial');
    expect(fallback.isReadOnly).toBe(false);
    expect(cache.size).toBe(1);
  });
});
