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

async function requestTrial(teamId: string): Promise<Receipt | 'denied' | null> {
  const { supabase } = await import('./supabase');
  const { data, error, response } = await supabase.functions.invoke('license-manager', {
    body: { action: 'trial', teamId }, timeout: 6000,
  });
  if (!error) return data?.ok === true ? data : 'denied';
  if (response?.status === 401 || response?.status === 403) return 'denied';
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
