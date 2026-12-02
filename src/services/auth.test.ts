import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  signIn: vi.fn(),
  signUp: vi.fn(),
  signOut: vi.fn(),
  getSession: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  signInWithOtp: vi.fn(),
  signInWithOAuth: vi.fn(),
  exchangeCodeForSession: vi.fn(),
  verifyOtp: vi.fn(),
  updateUser: vi.fn(),
  from: vi.fn(),
  isTauri: vi.fn(() => false),
  invoke: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: mocks.isTauri,
  invoke: mocks.invoke,
}));
vi.mock('./supabase', () => ({
  supabase: {
    auth: {
      signInWithPassword: mocks.signIn,
      signUp: mocks.signUp,
      signOut: mocks.signOut,
      getSession: mocks.getSession,
      resetPasswordForEmail: mocks.resetPasswordForEmail,
      signInWithOtp: mocks.signInWithOtp,
      signInWithOAuth: mocks.signInWithOAuth,
      exchangeCodeForSession: mocks.exchangeCodeForSession,
      verifyOtp: mocks.verifyOtp,
      updateUser: mocks.updateUser,
    },
    from: mocks.from,
  },
  authSupabase: { auth: { signUp: vi.fn() } },
}));
vi.mock('./roles', () => ({ getRoles: vi.fn().mockResolvedValue([]) }));

import {
  completePasswordReset,
  getCurrentUser,
  listAccounts,
  login,
  loginWithGoogle,
  register,
  requestPasswordResetByEmail,
  requestPasswordResetByEmailOtp,
  verifyPasswordResetOtp,
} from './auth';

const authUser = { id: 'synthetic-user', email: 'demo@example.invalid', user_metadata: { name: 'Demo', role: 'owner' } };
const legacyMember = { id: 'synthetic-member', team_id: 'synthetic-team', user_id: authUser.id, role: 'owner', name: 'Demo', email: authUser.email };
let member: Record<string, unknown> | null;
let lookupError: { code: string } | null;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isTauri.mockReturnValue(false);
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

describe('multi-method password recovery and Google OAuth', () => {
  beforeEach(() => {
    mocks.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    mocks.signInWithOtp.mockResolvedValue({ data: { user: null, session: null }, error: null });
    mocks.signInWithOAuth.mockResolvedValue({ data: { provider: 'google', url: 'https://accounts.google.com/o/oauth2' }, error: null });
    mocks.verifyOtp.mockResolvedValue({ data: { user: authUser, session: { user: authUser } }, error: null });
    mocks.updateUser.mockResolvedValue({ data: { user: authUser }, error: null });
  });

  it('starts Google OAuth sign-in/sign-up flow and maps provider errors cleanly', async () => {
    expect(await loginWithGoogle()).toEqual({ ok: true });
    expect(mocks.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'google',
      options: {
        queryParams: { prompt: 'select_account' },
      },
    });

    mocks.signInWithOAuth.mockResolvedValueOnce({
      data: { provider: 'google', url: null },
      error: { code: 'validation_failed', status: 400, message: 'Unsupported provider: provider is not enabled' },
    });
    expect(await loginWithGoogle()).toEqual({ ok: false, error: 'oauth_provider_disabled' });

    mocks.signInWithOAuth.mockRejectedValueOnce(new Error('network error'));
    expect(await loginWithGoogle()).toEqual({ ok: false, error: 'service_unavailable' });
  });

  it('completes Tauri desktop Google OAuth via system browser + loopback PKCE exchange', async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === 'start_oauth_loopback') return 'http://127.0.0.1:51234/auth/callback';
      if (command === 'open_external_url') return undefined;
      if (command === 'await_oauth_loopback') return 'http://127.0.0.1:51234/auth/callback?code=pkce-code-123';
      return undefined;
    });
    mocks.exchangeCodeForSession.mockResolvedValue({
      data: { user: authUser, session: { user: authUser } },
      error: null,
    });

    const result = await loginWithGoogle();
    expect(result).toMatchObject({ ok: true, user: { id: authUser.id } });
    expect(mocks.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'google',
      options: {
        redirectTo: 'http://127.0.0.1:51234/auth/callback',
        skipBrowserRedirect: true,
        queryParams: { prompt: 'select_account' },
      },
    });
    expect(mocks.invoke).toHaveBeenCalledWith('open_external_url', {
      url: 'https://accounts.google.com/o/oauth2',
    });
    expect(mocks.exchangeCodeForSession).toHaveBeenCalledWith('pkce-code-123');
  });

  it('handles Tauri OAuth cancellation, timeout, and inactive user blocking', async () => {
    mocks.isTauri.mockReturnValue(true);

    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === 'start_oauth_loopback') return 'http://127.0.0.1:51235/auth/callback';
      if (command === 'open_external_url') return undefined;
      if (command === 'await_oauth_loopback') return 'http://127.0.0.1:51235/auth/callback?error=access_denied';
      return undefined;
    });
    expect(await loginWithGoogle()).toEqual({ ok: false, error: 'oauth_cancelled' });
    expect(mocks.exchangeCodeForSession).not.toHaveBeenCalled();

    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === 'start_oauth_loopback') return 'http://127.0.0.1:51236/auth/callback';
      if (command === 'open_external_url') return undefined;
      if (command === 'await_oauth_loopback') throw 'oauth_timeout';
      return undefined;
    });
    expect(await loginWithGoogle()).toEqual({ ok: false, error: 'oauth_timeout' });

    member = { ...legacyMember, status: 'inactive' };
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === 'start_oauth_loopback') return 'http://127.0.0.1:51237/auth/callback';
      if (command === 'open_external_url') return undefined;
      if (command === 'await_oauth_loopback') return 'http://127.0.0.1:51237/auth/callback?code=pkce-inactive';
      return undefined;
    });
    mocks.exchangeCodeForSession.mockResolvedValueOnce({
      data: { user: authUser, session: { user: authUser } },
      error: null,
    });
    expect(await loginWithGoogle()).toEqual({ ok: false, error: 'inactive' });
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });

  it('maps Google OAuth full_name and avatar metadata when restoring session', async () => {
    const googleUser = {
      id: 'google-user-1',
      email: 'ahmed@gmail.com',
      user_metadata: { full_name: 'Ahmed Google', avatar_url: 'https://lh3.googleusercontent.com/avatar.png' },
    };
    mocks.getSession.mockResolvedValueOnce({ data: { session: { user: googleUser } }, error: null });
    member = { id: 'm-g1', team_id: 't-g1', user_id: googleUser.id, role: 'owner', name: '', email: googleUser.email, status: 'active' };

    const restored = await getCurrentUser();
    expect(restored).toMatchObject({
      id: 'google-user-1',
      name: 'Ahmed Google',
      avatar: 'https://lh3.googleusercontent.com/avatar.png',
    });
  });

  it('requests reset via email link and email OTP without creating users', async () => {
    expect(await requestPasswordResetByEmail(' USER@Example.com ')).toEqual({ ok: true });
    expect(mocks.resetPasswordForEmail).toHaveBeenCalledWith('user@example.com', undefined);

    expect(await requestPasswordResetByEmailOtp('user@example.com')).toEqual({ ok: true });
    expect(mocks.signInWithOtp).toHaveBeenCalledWith({
      email: 'user@example.com',
      options: { shouldCreateUser: false },
    });
  });

  it('verifies OTP across email_link (recovery) and email_otp (email) and blocks inactive members', async () => {
    const recoveryRes = await verifyPasswordResetOtp({ method: 'email_link', target: 'demo@example.invalid', token: ' 654321 ' });
    expect(recoveryRes.ok).toBe(true);
    expect(mocks.verifyOtp).toHaveBeenCalledWith({ email: 'demo@example.invalid', token: '654321', type: 'recovery' });

    await verifyPasswordResetOtp({ method: 'email_otp', target: 'demo@example.invalid', token: '111222' });
    expect(mocks.verifyOtp).toHaveBeenCalledWith({ email: 'demo@example.invalid', token: '111222', type: 'email' });

    member = { ...legacyMember, status: 'inactive' };
    const blocked = await verifyPasswordResetOtp({ method: 'email_otp', target: 'demo@example.invalid', token: '111222' });
    expect(blocked).toEqual({ ok: false, error: 'inactive' });
    expect(mocks.signOut).toHaveBeenCalled();
  });

  it('completes password reset only with an active session and valid password', async () => {
    expect(await completePasswordReset('short')).toEqual({ ok: false, error: 'weak_password' });

    mocks.getSession.mockResolvedValueOnce({ data: { session: null }, error: null });
    expect(await completePasswordReset('NewStrongPass123!')).toEqual({ ok: false, error: 'session_expired' });

    const ok = await completePasswordReset('NewStrongPass123!');
    expect(ok.ok).toBe(true);
    expect(mocks.updateUser).toHaveBeenCalledWith({ password: 'NewStrongPass123!' });
  });
});
