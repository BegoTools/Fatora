import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  signIn: vi.fn(), signUp: vi.fn(), signOut: vi.fn(), getSession: vi.fn(), from: vi.fn(),
}));
vi.mock('./supabase', () => ({
  supabase: { auth: { signInWithPassword: mocks.signIn, signUp: mocks.signUp, signOut: mocks.signOut, getSession: mocks.getSession }, from: mocks.from },
  authSupabase: { auth: { signUp: vi.fn() } },
}));
vi.mock('./roles', () => ({ getRoles: vi.fn().mockResolvedValue([]) }));

import { getCurrentUser, listAccounts, login, register } from './auth';

const authUser = { id: 'synthetic-user', email: 'demo@example.invalid', user_metadata: { name: 'Demo', role: 'owner' } };
const legacyMember = { id: 'synthetic-member', team_id: 'synthetic-team', user_id: authUser.id, role: 'owner', name: 'Demo', email: authUser.email };
let member: Record<string, unknown> | null;
let lookupError: { code: string } | null;

beforeEach(() => {
  vi.clearAllMocks();
  member = { ...legacyMember };
  lookupError = null;
  mocks.signIn.mockResolvedValue({ data: { user: authUser, session: { user: authUser } }, error: null });
  mocks.signUp.mockResolvedValue({ data: { user: authUser, session: { user: authUser } }, error: null });
  mocks.signOut.mockResolvedValue({ error: null });
  mocks.getSession.mockResolvedValue({ data: { session: { user: authUser } }, error: null });
  mocks.from.mockImplementation((table: string) => {
    let selection = '';
    const filters: Record<string, string> = {};
    const result = () => {
      // Reproduce the live legacy schema: explicitly selecting status raises
      // 42703, while SELECT * returns its actual columns without that field.
      if (table === 'team_members' && selection.split(',').map(value => value.trim()).includes('status')) return { data: null, error: { code: '42703' } };
      if (table === 'permissions') return { data: [], error: null };
      return { data: lookupError ? null : filters.user_id ? member : member ? [member] : [], error: lookupError };
    };
    const builder = {
      select: (value: string) => { selection = value; return builder; },
      eq: (key: string, value: string) => { filters[key] = value; return builder; },
      single: () => Promise.resolve(result()),
      maybeSingle: () => Promise.resolve(result()),
      then: (resolve: (value: ReturnType<typeof result>) => unknown) => Promise.resolve(result()).then(resolve),
    };
    return builder;
  });
});

describe('account login and registration', () => {
  it('signs in an existing legacy account without the optional status column', async () => {
    expect(await login('  DEMO@example.invalid ', 'synthetic-password')).toMatchObject({ ok: true, user: { id: authUser.id, teamId: 'synthetic-team', isActive: true } });
    expect(mocks.signIn).toHaveBeenCalledWith({ email: authUser.email, password: 'synthetic-password' });
  });

  it('completes signup and a subsequent login against the legacy schema', async () => {
    expect(await register(' Demo ', authUser.email, 'synthetic-password')).toMatchObject({ ok: true, user: { teamMemberId: legacyMember.id } });
    expect(await login(authUser.email, 'synthetic-password')).toMatchObject({ ok: true });
  });

  it('restores the session and lists legacy accounts without requesting absent fields', async () => {
    expect(await getCurrentUser()).toMatchObject({ id: authUser.id, isActive: true });
    expect(await listAccounts()).toMatchObject([{ id: authUser.id, isActive: true }]);
  });

  it('continues rejecting disabled accounts when status exists', async () => {
    member = { ...legacyMember, status: 'inactive' };
    expect(await login(authUser.email, 'synthetic-password')).toEqual({ ok: false, error: 'inactive' });
    expect(mocks.signOut).toHaveBeenCalledOnce();
    expect(await getCurrentUser()).toBeNull();
  });

  it('does not turn a profile database error into account-not-found or bypass RLS', async () => {
    lookupError = { code: '42501' };
    expect(await login(authUser.email, 'synthetic-password')).toEqual({ ok: false, error: 'profile_unavailable' });
    expect(mocks.from).toHaveBeenCalledTimes(1);
  });

  it('distinguishes a missing team membership from an absent authentication account', async () => {
    member = null;
    expect(await login(authUser.email, 'synthetic-password')).toEqual({ ok: false, error: 'membership_missing' });
  });

  it('does not choose an arbitrary team when multiple membership rows exist', async () => {
    lookupError = { code: 'PGRST116' };
    expect(await login(authUser.email, 'synthetic-password')).toEqual({ ok: false, error: 'profile_unavailable' });
  });

  it('keeps the database role instead of trusting user metadata', async () => {
    member = { ...legacyMember, role: 'cashier', status: 'active' };
    expect(await login(authUser.email, 'synthetic-password')).toMatchObject({ ok: true, user: { role: 'cashier' } });
  });

  it('requests email confirmation without attempting another password login', async () => {
    mocks.signUp.mockResolvedValue({ data: { user: authUser, session: null }, error: null });
    expect(await register('Demo', authUser.email, 'synthetic-password')).toEqual({ ok: false, error: 'email_not_confirmed' });
    expect(mocks.signIn).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid_credentials', 400, 'invalid_credentials'],
    ['email_not_confirmed', 400, 'email_not_confirmed'],
    ['over_request_rate_limit', 429, 'rate_limited'],
    ['unexpected_failure', 503, 'service_unavailable'],
  ])('maps auth error %s without exposing the provider message', async (code, status, expected) => {
    mocks.signIn.mockResolvedValue({ data: { user: null }, error: { code, status, message: 'private provider message' } });
    expect(await login(authUser.email, 'synthetic-password')).toEqual({ ok: false, error: expected });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('handles thrown network failures for both signup and login', async () => {
    mocks.signIn.mockRejectedValue(new Error('network failed'));
    mocks.signUp.mockRejectedValue(new Error('network failed'));
    expect(await login(authUser.email, 'synthetic-password')).toEqual({ ok: false, error: 'service_unavailable' });
    expect(await register('Demo', authUser.email, 'synthetic-password')).toEqual({ ok: false, error: 'service_unavailable' });
  });
});
