const duration = 14 * 86400000;
// SPKI public verification key for Fatora. The private key stays in Supabase.
const trialPublicKey = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEnwLH17MxNq76Ia1vIjK8kqq3vp7u6zBO3RNWVb0y3MeT0XcEDIkyBC5ne8xIg46pK3oy3TVwT9+KX4XgDgRw+g==';

interface Receipt {
  receipt: string;
  signature?: string;
}

async function verifyReceipt(reply: Receipt, publicKey: string) {
  if (!publicKey || !reply.signature) return false;
  const bytes = (value: string) => Uint8Array.from(atob(value), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    'spki', bytes(publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
  );
  return crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' }, key, bytes(reply.signature), new TextEncoder().encode(reply.receipt),
  );
}

interface TrialInvokeResult {
  data?: (Receipt & { ok?: boolean; reason?: string }) | null;
  error?: { context?: Response | { status?: number }; status?: number; message?: string } | null;
  response?: { status?: number } | null;
}

type AuthCapableSupabase = {
  auth?: {
    getSession?: () => Promise<{ data?: { session?: { access_token?: string; expires_at?: number } | null } }>;
    refreshSession?: () => Promise<{ data?: { session?: { access_token?: string; expires_at?: number } | null } }>;
  };
  functions: {
    invoke: (fnName: string, options: Record<string, unknown>) => Promise<TrialInvokeResult>;
  };
};

async function resolveAccessToken(
  client: AuthCapableSupabase,
  forceRefresh = false,
): Promise<string | null> {
  if (!client.auth) return null;
  try {
    if (!forceRefresh && typeof client.auth.getSession === 'function') {
      const { data } = await client.auth.getSession();
      const session = data?.session;
      const nowSec = Math.floor(Date.now() / 1000);
      if (session?.access_token && (!session.expires_at || session.expires_at > nowSec + 60)) {
        return session.access_token;
      }
    }
    if (typeof client.auth.refreshSession === 'function') {
      const { data } = await client.auth.refreshSession();
      if (data?.session?.access_token) {
        return data.session.access_token;
      }
    }
    if (typeof client.auth.getSession === 'function') {
      const { data } = await client.auth.getSession();
      return data?.session?.access_token ?? null;
    }
  } catch {
    /* Fall back to default client headers when auth refresh is unavailable. */
  }
  return null;
}

function extractStatus(result: TrialInvokeResult): number | undefined {
  return result.response?.status ?? result.error?.context?.status ?? result.error?.status;
}

async function invokeTrialOnce(
  client: AuthCapableSupabase,
  teamId: string,
  accessToken: string | null,
): Promise<TrialInvokeResult> {
  const options: Record<string, unknown> = {
    body: { action: 'trial', teamId },
    timeout: 6000,
  };
  if (accessToken) {
    options.headers = { Authorization: `Bearer ${accessToken}` };
  }
  return client.functions.invoke('license-manager', options);
}

async function requestTrial(teamId: string): Promise<Receipt | 'denied' | null> {
  const mod = await import('./supabase');
  const client = mod.supabase as unknown as AuthCapableSupabase;
  const initialToken = await resolveAccessToken(client, false);
  let result = await invokeTrialOnce(client, teamId, initialToken);
  let status = extractStatus(result);

  // On browser restart, an expired/unhydrated JWT can briefly cause a 401 or
  // legacy 403 from license-manager. Refresh the auth session and retry once
  // before treating it as a real denial.
  if (
    result.error
    && (status === 401 || status === 403)
    && typeof client.auth?.refreshSession === 'function'
  ) {
    const refreshedToken = await resolveAccessToken(client, true);
    if (refreshedToken) {
      result = await invokeTrialOnce(client, teamId, refreshedToken);
      status = extractStatus(result);
    } else if (status === 401) {
      // Session refresh failed (e.g. offline/transient auth error) — keep
      // any valid signed offline receipt instead of wiping it.
      return null;
    }
  }

  if (!result.error) {
    if (result.data?.ok === true) return result.data;
    if (result.data?.reason === 'auth_required') return null;
    return 'denied';
  }
  if (status === 401) return null;
  if (status === 403) return 'denied';
  return null;
}

export async function getTeamTrial(teamId: string) {
  const storageKey = `fatora_team_trial_v1:${teamId}`;
  const publicKey = import.meta.env.VITE_TRIAL_PUBLIC_KEY || trialPublicKey;
  const online = await requestTrial(teamId).catch(() => null);
  try {
    if (online === 'denied') {
      localStorage.removeItem(storageKey);
      return null;
    }
    const reply: Receipt = online ?? JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (!reply || typeof reply.receipt !== 'string') return null;
    if (!await verifyReceipt(reply, publicKey)) return null;
    const payload = JSON.parse(reply.receipt);
    const { startedAt, checkedAt } = payload;
    if (payload.type !== 'team-trial-v1' || payload.teamId !== teamId
      || !Number.isSafeInteger(startedAt) || !Number.isSafeInteger(checkedAt)
      || startedAt <= 0 || checkedAt < startedAt) return null;
    const localNow = Date.now();
    if (!online && localNow < checkedAt - 60000) return null;
    const now = online ? checkedAt : Math.max(localNow, checkedAt);
    const endsAt = startedAt + duration;
    if (online) {
      try {
        localStorage.setItem(storageKey, JSON.stringify({ receipt: reply.receipt, signature: reply.signature }));
      } catch { /* Online verification also works without writable local storage. */ }
    }
    return {
      trialStartedAt: new Date(startedAt).toISOString(),
      trialEndsAt: new Date(endsAt).toISOString(),
      trialClockOffset: now - localNow,
      isReadOnly: now >= endsAt,
    };
  } catch {
    return null;
  }
}
