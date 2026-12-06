import type { User, UserRole } from '@/types';
import { supabase, authSupabase } from './supabase';
import type { User as SupabaseUser } from '@supabase/supabase-js';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { getRoles } from './roles';

export interface AuthResult {
  ok: boolean;
  user?: User;
  error?: 'email_exists' | 'invalid_credentials' | 'not_found' | 'inactive' | 'weak_password' | 'invalid_input' | 'owner_protected' | string;
}

// Map supabase user and team to our User type
async function getUserWithTeam(supabaseUser: SupabaseUser | undefined | null): Promise<User | null> {
  if (!supabaseUser) return null;
  const { data: teamMember, error } = await supabase
    .from('team_members')
    // Older installations predate status. Selecting the existing row keeps
    // those accounts readable while still honoring status when it is present.
    .select('*')
    .eq('user_id', supabaseUser.id)
    .maybeSingle();

  if (error) throw new Error('profile_unavailable');
  if (!teamMember) return null;

  // Fetch explicit permissions (safely handle if permissions table is not initialized)
  const permissions: Record<string, { can_view: boolean, can_create: boolean, can_edit: boolean, can_delete: boolean }> = {};
  try {
    const { data: perms } = await supabase
      .from('permissions')
      .select('module, can_view, can_create, can_edit, can_delete')
      .eq('team_member_id', teamMember.id);

    if (perms) {
      for (const p of perms) {
        permissions[p.module] = {
          can_view: p.can_view,
          can_create: p.can_create,
          can_edit: p.can_edit,
          can_delete: p.can_delete,
        };
      }
    }
  } catch (permErr) {
    console.warn('Could not fetch permissions table:', permErr);
  }

  return {
    id: supabaseUser.id,
    name: teamMember.name || supabaseUser.user_metadata?.name || supabaseUser.user_metadata?.full_name || supabaseUser.email || '',
    email: teamMember.email || supabaseUser.email || '',
    avatar: supabaseUser.user_metadata?.avatar_url || supabaseUser.user_metadata?.picture || undefined,
    role: teamMember.role as UserRole,
    isActive: teamMember.status == null || teamMember.status === 'active',
    teamId: teamMember.team_id,
    teamMemberId: teamMember.id,
    permissions,
  };
}

export async function hasAnyAccount(): Promise<boolean> {
  return true;
}

type AccountPermission = 'view' | 'create' | 'edit' | 'delete';

/**
 * UI visibility is not an authorization boundary.  Keep the same permission
 * check next to every account-management mutation so imports, future screens,
 * and direct service callers cannot provision or change colleagues by bypassing
 * the Settings buttons.
 */
function canManageAccounts(user: User, action: AccountPermission): boolean {
  if (user.role === 'owner') return true;
  const permission = user.permissions?.users;
  return action === 'view' ? permission?.can_view === true
    : action === 'create' ? permission?.can_create === true
      : action === 'edit' ? permission?.can_edit === true
        : permission?.can_delete === true;
}

export async function register(name: string, email: string, password: string): Promise<AuthResult> {
  const cleanName = name.trim();
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanName || !cleanEmail) return { ok: false, error: 'invalid_input' };
  if (password.length < 8) return { ok: false, error: 'weak_password' };
  
  try {
    const { data, error } = await supabase.auth.signUp({
      email: cleanEmail,
      password,
      options: {
        data: { name: cleanName },
      }
    });

    if (error) {
      if (error.code === 'user_already_exists' || error.message.includes('already registered')) return { ok: false, error: 'email_exists' };
      if (error.code === 'weak_password') return { ok: false, error: 'weak_password' };
      return { ok: false, error: authenticationErrorCode(error) };
    }

    if (!data.user) return { ok: false, error: 'unknown_error' };

    // No session means confirmation is still required. Do not present an Auth
    // account as an application login or suggest disabling email verification.
    if (!data.session) {
      return { ok: false, error: 'email_not_confirmed' };
    }

    // Fetch created user with team (auto-created by DB trigger)
    let user = await getUserWithTeam(data.user);
    if (!user) {
      await new Promise(r => setTimeout(r, 600));
      user = await getUserWithTeam(data.user);
    }

    if (!user) {
      return { ok: false, error: 'membership_missing' };
    }
    if (!user.isActive) { await logout(); return { ok: false, error: 'inactive' }; }
    return { ok: true, user };
  } catch (error) {
    return { ok: false, error: error instanceof Error && error.message === 'profile_unavailable' ? 'profile_unavailable' : 'service_unavailable' };
  }
}

function authenticationErrorCode(error: { code?: string; status?: number }): string {
  if (error.code === 'email_not_confirmed') return 'email_not_confirmed';
  if (error.status === 429 || error.code === 'over_request_rate_limit' || error.code === 'over_email_send_rate_limit') return 'rate_limited';
  if (!error.status || error.status >= 500) return 'service_unavailable';
  return 'invalid_credentials';
}

export async function login(email: string, password: string): Promise<AuthResult> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !password) return { ok: false, error: 'invalid_input' };
  try {
    const { data, error } = await supabase.auth.signInWithPassword({ email: cleanEmail, password });
  
    if (error) {
      return { ok: false, error: authenticationErrorCode(error) };
    }
  
    const user = await getUserWithTeam(data.user);
    if (!user) return { ok: false, error: 'membership_missing' };
    if (!user.isActive) {
      // Authentication succeeded, but the employee was deactivated by the owner.
      // Drop the just-created session so an inactive account cannot retain access.
      await logout();
      return { ok: false, error: 'inactive' };
    }
  
    return { ok: true, user };
  } catch (error) {
    return { ok: false, error: error instanceof Error && error.message === 'profile_unavailable' ? 'profile_unavailable' : 'service_unavailable' };
  }
}

export async function getCurrentUser(): Promise<User | null> {
  try {
    const sessionPromise = supabase.auth.getSession();
    const timeoutPromise = new Promise<{ data: { session: null }, error: null }>((resolve) => {
      setTimeout(() => resolve({ data: { session: null }, error: null }), 3000);
    });
    
    const { data: { session } } = await Promise.race([sessionPromise, timeoutPromise]);
    if (!session) return null;
    const user = await getUserWithTeam(session.user);
    if (user && !user.isActive) {
      await logout();
      return null;
    }
    return user?.isActive ? user : null;
  } catch (err) {
    console.error('getCurrentUser error or timeout:', err);
    return null;
  }
}

export async function logout(): Promise<void> {
  await supabase.auth.signOut();
}

export async function verifyManagerOverride(
  email: string,
  password: string,
): Promise<{ ok: true; approverName: string; approverRole: UserRole } | { ok: false; error: string }> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !password) return { ok: false, error: 'invalid_input' };
  const currentUser = await getCurrentUser();
  if (!currentUser?.teamId) return { ok: false, error: 'not_found' };

  try {
    const { data, error } = await authSupabase.auth.signInWithPassword({ email: cleanEmail, password });
    if (error || !data.user) {
      return { ok: false, error: 'invalid_credentials' };
    }
    const { data: member } = await supabase
      .from('team_members')
      .select('role, name, status')
      .eq('user_id', data.user.id)
      .eq('team_id', currentUser.teamId)
      .maybeSingle();

    await authSupabase.auth.signOut().catch(() => {});

    if (!member || (member.status && member.status !== 'active')) {
      return { ok: false, error: 'inactive' };
    }
    if (!['owner', 'admin', 'manager'].includes(String(member.role))) {
      return { ok: false, error: 'forbidden' };
    }
    return {
      ok: true,
      approverName: member.name || cleanEmail,
      approverRole: member.role as UserRole,
    };
  } catch {
    return { ok: false, error: 'service_unavailable' };
  }
}

export async function listAccounts(): Promise<User[]> {
  const user = await getCurrentUser();
  if (!user || !user.teamId || !canManageAccounts(user, 'view')) return [];
  
  const { data, error } = await supabase
    .from('team_members')
    .select('*')
    .eq('team_id', user.teamId);
    
  if (error || !data) return [];
  
  return data.map(member => ({
    id: member.user_id,
    name: member.name || '',
    email: member.email || '',
    role: member.role as UserRole,
    isActive: member.status == null || member.status === 'active',
    teamId: user.teamId
  }));
}

export async function adminCreateAccount(
  name: string,
  email: string,
  password: string,
  role: UserRole,
): Promise<AuthResult> {
  const cleanName = name.trim();
  const cleanEmail = email.trim().toLowerCase();
  
  if (!cleanName || !cleanEmail) return { ok: false, error: 'invalid_input' };
  if (password.length < 8) return { ok: false, error: 'weak_password' };
  if (role === 'owner') return { ok: false, error: 'owner_protected' };

  const currentUser = await getCurrentUser();
  if (!currentUser || !currentUser.teamId) return { ok: false, error: 'not_found' };
  if (!canManageAccounts(currentUser, 'create')) return { ok: false, error: 'forbidden' };

  const roles = await getRoles();
  if (!roles.some(candidate => candidate.id === role) || role === 'owner') return { ok: false, error: 'invalid_input' };

  // Create a short-lived, email-bound invitation first.  The database trigger
  // consumes it when the employee account is created, so the employee joins
  // the owner's team instead of receiving a second, private team.
  const inviteToken = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 7 * 86400_000).toISOString();
  const { error: invitationError } = await supabase
    .from('team_invitations')
    .insert([{
      team_id: currentUser.teamId,
      email: cleanEmail,
      name: cleanName,
      role,
      token: inviteToken,
      expires_at: expiresAt,
    }]);

  if (invitationError) {
    console.error('Team invitation error:', invitationError);
    return { ok: false, error: invitationError.message };
  }

  // Use a secondary client so provisioning does not replace the owner's
  // session. The trigger uses the invitation, not client-supplied team data.
  const { data, error } = await authSupabase.auth.signUp({
    email: cleanEmail,
    password,
    options: {
      data: { name: cleanName, invite_token: inviteToken },
    }
  });

  if (error) {
    await supabase.from('team_invitations').delete().eq('token', inviteToken);
    if (error.message.includes('already registered')) return { ok: false, error: 'email_exists' };
    return { ok: false, error: error.message };
  }
  if (!data.user) return { ok: false, error: 'unknown_error' };

  // Wait for the trigger to create the team_member record
  let memberId = null;
  for (let i = 0; i < 5; i++) {
    const { data: memberData } = await supabase
      .from('team_members')
      .select('id')
      .eq('user_id', data.user.id)
      .eq('team_id', currentUser.teamId)
      .maybeSingle();
      
    if (memberData) {
      memberId = memberData.id;
      break;
    }
    await new Promise(r => setTimeout(r, 400));
  }

  if (memberId) {
    const syncRes = await syncUserPermissions(memberId, role);
    if (!syncRes.ok) {
      return { ok: false, error: syncRes.error || 'permissions_sync_failed' };
    }
  }

  return { 
    ok: true, 
    user: {
      id: data.user.id,
      name: cleanName,
      email: cleanEmail,
      role,
      isActive: true,
      teamId: currentUser.teamId
    } 
  };
}

export async function updateAccount(
  id: string,
  changes: { name?: string; role?: UserRole; isActive?: boolean },
): Promise<AuthResult> {
  const currentUser = await getCurrentUser();
  if (!currentUser || !currentUser.teamId) return { ok: false, error: 'not_found' };
  if (!canManageAccounts(currentUser, 'edit')) return { ok: false, error: 'forbidden' };

  if (changes.name !== undefined && !changes.name.trim()) return { ok: false, error: 'invalid_input' };
  if (changes.role !== undefined) {
    const roles = await getRoles();
    if (changes.role === 'owner' || !roles.some(candidate => candidate.id === changes.role)) return { ok: false, error: 'invalid_input' };
  }

  const updateData: Record<string, string | boolean> = {};
  if (changes.name !== undefined) updateData.name = changes.name.trim();
  if (changes.role !== undefined) updateData.role = changes.role;
  if (changes.isActive !== undefined) updateData.status = changes.isActive ? 'active' : 'inactive';

  if (Object.keys(updateData).length === 0) return { ok: true };

  const { data: memberData, error } = await supabase
    .from('team_members')
    .update(updateData)
    .eq('user_id', id)
    .eq('team_id', currentUser.teamId)
    .neq('role', 'owner')
    .select('id')
    .single();

  if (error) return { ok: false, error: error.message };
  
  if (changes.role && memberData) {
    const syncRes = await syncUserPermissions(memberData.id, changes.role);
    if (!syncRes.ok) return { ok: false, error: syncRes.error || 'permissions_sync_failed' };
    // Broadcast the change to immediately update connected clients
    await supabase.channel(`team_${currentUser.teamId}`).send({
      type: 'broadcast',
      event: 'permissions_updated',
      payload: { team_member_id: memberData.id }
    });
  }
  
  return { ok: true };
}

export async function deleteAccount(id: string): Promise<AuthResult> {
  const currentUser = await getCurrentUser();
  if (!currentUser || !currentUser.teamId) return { ok: false, error: 'not_found' };
  if (!canManageAccounts(currentUser, 'delete')) return { ok: false, error: 'forbidden' };
  if (id === currentUser.id) return { ok: false, error: 'owner_protected' };

  const { error } = await supabase
    .from('team_members')
    .delete()
    .eq('user_id', id)
    .eq('team_id', currentUser.teamId)
    .neq('role', 'owner');

  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export async function changePassword(userId: string, oldPassword: string, newPassword: string): Promise<AuthResult> {
  if (newPassword.length < 8) return { ok: false, error: 'weak_password' };
  
  const { data: { session } } = await supabase.auth.getSession();
  if (!session || session.user.id !== userId) return { ok: false, error: 'not_found' };
  if (!oldPassword || !session.user.email) return { ok: false, error: 'invalid_credentials' };

  // Supabase allows changing the password from an existing session.  Requiring
  // the current password here prevents an unattended, unlocked cashier screen
  // from silently replacing the owner's credentials.
  const { error: reauthError } = await supabase.auth.signInWithPassword({
    email: session.user.email,
    password: oldPassword,
  });
  if (reauthError) return { ok: false, error: 'invalid_credentials' };

  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) return { ok: false, error: error.message };

  return { ok: true };
}

export async function syncUserPermissions(teamMemberId: string, roleId: string): Promise<{ ok: boolean; error?: string }> {
  if (roleId === 'owner') return { ok: true }; // Owners bypass everything anyway
  const roles = await getRoles();
  const role = roles.find(r => r.id === roleId);
  if (!role) return { ok: false, error: 'role_not_found' };

  // Resolve the team_id for this member (needed by the permissions table)
  let teamId: string | null = null;
  try {
    const { data: memberRow, error: memberErr } = await supabase
      .from('team_members')
      .select('team_id')
      .eq('id', teamMemberId)
      .single();
    if (memberErr || !memberRow?.team_id) {
      return { ok: false, error: memberErr?.message || 'team_member_not_found' };
    }
    teamId = memberRow.team_id;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'team_lookup_failed' };
  }

  const permsToInsert = Object.entries(role.permissions).map(([module, p]) => ({
    team_member_id: teamMemberId,
    module,
    can_view: p.view || false,
    can_create: p.create || false,
    can_edit: p.edit || false,
    can_delete: p.delete || false,
    updated_at: new Date().toISOString(),
    team_id: teamId,
  }));

  if (permsToInsert.length > 0) {
    try {
      const { error } = await supabase.from('permissions').upsert(permsToInsert, { onConflict: 'team_member_id, module' });
      if (error) {
        console.warn('syncUserPermissions database warning:', error.message);
        return { ok: false, error: error.message };
      }
    } catch (err) {
      console.warn('syncUserPermissions exception:', err);
      return { ok: false, error: err instanceof Error ? err.message : 'permissions_sync_failed' };
    }
  }
  return { ok: true };
}

export type RecoveryMethod = 'email_link' | 'email_otp';

function recoveryErrorCode(
  error: { code?: string; status?: number; message?: string },
  fallback: string = 'invalid_otp',
): string {
  const code = error.code || '';
  const msg = (error.message || '').toLowerCase();
  if (
    error.status === 429 ||
    code === 'over_request_rate_limit' ||
    code === 'over_email_send_rate_limit'
  ) {
    return 'rate_limited';
  }
  if (
    msg.includes('provider is not enabled') ||
    msg.includes('unsupported provider') ||
    code === 'validation_failed'
  ) {
    return 'oauth_provider_disabled';
  }
  if (code === 'otp_disabled' || msg.includes('otp_disabled') || msg.includes('signups not allowed for otp')) {
    return 'otp_disabled';
  }
  if (code === 'otp_expired' || msg.includes('expired')) {
    return 'otp_expired';
  }
  if (code === 'same_password' || msg.includes('different from the old password')) {
    return 'same_password';
  }
  if (code === 'weak_password') {
    return 'weak_password';
  }
  if (!error.status || error.status >= 500) {
    return 'service_unavailable';
  }
  return fallback;
}

function resolveRecoveryRedirect(): string | undefined {
  if (typeof window === 'undefined' || isTauri()) return undefined;
  if (window.location.origin.includes('tauri.localhost')) return undefined;
  return /^https?:$/i.test(window.location.protocol) ? window.location.origin : undefined;
}

export async function loginWithGoogle(): Promise<AuthResult> {
  if (isTauri()) {
    try {
      const redirectTo = await invoke<string>('start_oauth_loopback');
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
          skipBrowserRedirect: true,
          queryParams: { prompt: 'select_account' },
        },
      });

      if (error || !data?.url) {
        await invoke('cancel_oauth_loopback').catch(() => {});
        return {
          ok: false,
          error: error ? recoveryErrorCode(error, 'service_unavailable') : 'service_unavailable',
        };
      }

      await invoke('open_external_url', { url: data.url });
      const callbackUrl = await invoke<string>('await_oauth_loopback');

      const parsed = new URL(callbackUrl);
      if (parsed.searchParams.get('error')) {
        return { ok: false, error: 'oauth_cancelled' };
      }

      const code = parsed.searchParams.get('code');
      if (!code) {
        return { ok: false, error: 'service_unavailable' };
      }

      const { data: sessionData, error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
      if (exchangeError) {
        return { ok: false, error: recoveryErrorCode(exchangeError, 'service_unavailable') };
      }

      let user = await getUserWithTeam(sessionData.user);
      if (!user) {
        await new Promise(r => setTimeout(r, 600));
        user = await getUserWithTeam(sessionData.user);
      }

      if (!user) return { ok: false, error: 'membership_missing' };
      if (!user.isActive) {
        await logout();
        return { ok: false, error: 'inactive' };
      }

      return { ok: true, user };
    } catch (err) {
      await invoke('cancel_oauth_loopback').catch(() => {});
      if (err === 'oauth_cancelled' || err === 'oauth_timeout') {
        return { ok: false, error: err };
      }
      if (err instanceof Error && err.message === 'profile_unavailable') {
        return { ok: false, error: 'profile_unavailable' };
      }
      return { ok: false, error: 'service_unavailable' };
    }
  }

  try {
    const redirectTo = resolveRecoveryRedirect();
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        ...(redirectTo ? { redirectTo } : {}),
        queryParams: { prompt: 'select_account' },
      },
    });
    if (error) return { ok: false, error: recoveryErrorCode(error, 'service_unavailable') };
    return { ok: true };
  } catch {
    return { ok: false, error: 'service_unavailable' };
  }
}

export async function requestPasswordResetByEmail(email: string): Promise<AuthResult> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) return { ok: false, error: 'invalid_input' };
  try {
    const redirectTo = resolveRecoveryRedirect();
    const { error } = await supabase.auth.resetPasswordForEmail(
      cleanEmail,
      redirectTo ? { redirectTo } : undefined,
    );
    if (error) return { ok: false, error: recoveryErrorCode(error, 'service_unavailable') };
    return { ok: true };
  } catch {
    return { ok: false, error: 'service_unavailable' };
  }
}

export async function requestPasswordResetByEmailOtp(email: string): Promise<AuthResult> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) return { ok: false, error: 'invalid_input' };
  try {
    const { error } = await supabase.auth.signInWithOtp({
      email: cleanEmail,
      options: { shouldCreateUser: false },
    });
    if (error) return { ok: false, error: recoveryErrorCode(error, 'otp_disabled') };
    return { ok: true };
  } catch {
    return { ok: false, error: 'service_unavailable' };
  }
}

export async function verifyPasswordResetOtp(params: {
  method: RecoveryMethod;
  target: string;
  token: string;
}): Promise<AuthResult> {
  const cleanToken = params.token.trim().replace(/\s+/g, '');
  if (cleanToken.length < 6) return { ok: false, error: 'invalid_otp' };

  const cleanEmail = params.target.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) return { ok: false, error: 'invalid_input' };

  try {
    const verifyRes = await supabase.auth.verifyOtp({
      email: cleanEmail,
      token: cleanToken,
      type: params.method === 'email_link' ? 'recovery' : 'email',
    });

    if (verifyRes.error) {
      return { ok: false, error: recoveryErrorCode(verifyRes.error, 'invalid_otp') };
    }

    const user = await getUserWithTeam(verifyRes.data?.user);
    if (!user) {
      await logout();
      return { ok: false, error: 'membership_missing' };
    }
    if (!user.isActive) {
      await logout();
      return { ok: false, error: 'inactive' };
    }
    return { ok: true, user };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error && err.message === 'profile_unavailable'
        ? 'profile_unavailable'
        : 'service_unavailable',
    };
  }
}

export async function completePasswordReset(newPassword: string): Promise<AuthResult> {
  if (newPassword.length < 8) return { ok: false, error: 'weak_password' };
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return { ok: false, error: 'session_expired' };

    const user = await getUserWithTeam(session.user);
    if (!user) {
      await logout();
      return { ok: false, error: 'membership_missing' };
    }
    if (!user.isActive) {
      await logout();
      return { ok: false, error: 'inactive' };
    }

    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) return { ok: false, error: recoveryErrorCode(error, 'service_unavailable') };
    return { ok: true, user };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error && err.message === 'profile_unavailable'
        ? 'profile_unavailable'
        : 'service_unavailable',
    };
  }
}
