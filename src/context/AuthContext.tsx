import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import type { User } from '@/types';
import type { RoleDefinition, PermissionModule, PermissionAction } from '@/types/permissions';
import * as authService from '@/services/auth';
import type { AuthResult } from '@/services/auth';
import { getRoles } from '@/services/roles';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { canHandOffConflict, canDiscardTenantCache, clearTenantLocalCache, forceSync, getActiveTeamId, resetFileStoreSession } from '@/db/fileStore';
import { supabase } from '@/services/supabase';

function clearAssistantHistory() {
  void import('@/services/ai').then(({ aiManager }) => aiManager.clearHistory()).catch(() => {
    console.warn('Assistant history cleanup unavailable');
  });
}

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  hasAccounts: boolean;
  roles: RoleDefinition[];
  currentRole: RoleDefinition | undefined;
  isOwner: boolean;
  isPasswordRecovery: boolean;
  can: (module: PermissionModule, action?: PermissionAction) => boolean;
  login: (email: string, password: string) => Promise<AuthResult>;
  loginWithGoogle: () => Promise<AuthResult>;
  register: (name: string, email: string, password: string) => Promise<AuthResult>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  reloadRoles: () => Promise<void>;
  beginPasswordRecovery: () => void;
  completePasswordReset: (newPassword: string) => Promise<AuthResult>;
  cancelPasswordRecovery: () => Promise<void>;
}

function hasRecoveryUrlHint(): boolean {
  if (typeof window === 'undefined') return false;
  const hash = window.location.hash || '';
  const search = window.location.search || '';
  return hash.includes('type=recovery') || search.includes('type=recovery');
}

function clearRecoveryUrlParams(): void {
  if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') return;
  if (hasRecoveryUrlHint()) {
    window.history.replaceState({}, document.title, window.location.pathname);
  }
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [hasAccounts, setHasAccounts] = useState(false);
  const [roles, setRoles] = useState<RoleDefinition[]>([]);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState<boolean>(() => hasRecoveryUrlHint());

  const reloadRoles = useCallback(async () => {
    setRoles(await getRoles());
  }, []);

  const refresh = useCallback(async () => {
    const [current, any] = await Promise.all([
      authService.getCurrentUser(),
      authService.hasAnyAccount(),
    ]);
    setUser(current);
    setHasAccounts(any);
  }, []);

  useEffect(() => {
    if (typeof supabase?.auth?.onAuthStateChange !== 'function') return;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
        setLoading(false);
      } else if (event === 'SIGNED_IN') {
        if (!hasRecoveryUrlHint()) {
          void Promise.all([refresh(), reloadRoles()]).finally(() => {
            setLoading(false);
          });
        }
      } else if (event === 'SIGNED_OUT') {
        resetFileStoreSession();
        clearAssistantHistory();
        setIsPasswordRecovery(false);
        setUser(null);
      }
    });
    return () => {
      subscription?.unsubscribe();
    };
  }, [refresh, reloadRoles]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        // A network or browser-storage failure must never leave the desktop
        // application on its splash spinner forever.
        await Promise.race([
          Promise.all([refresh(), reloadRoles()]),
          new Promise<void>((resolve) => window.setTimeout(resolve, 6000)),
        ]);
      } catch (err) {
        console.error('Auth init error:', err);
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => { mounted = false; };
  }, [refresh, reloadRoles]);

  const teamId = user?.teamId;
  const teamMemberId = user?.teamMemberId;

  // Real-time synchronization for team_members (e.g., role changes)
  useEffect(() => {
    if (!teamId) return;

    let disposed = false;
    let disposeChannels: (() => void) | null = null;

    // Dynamically import supabase to avoid circular dependencies if any
    import('@/services/supabase').then(({ supabase }) => {
      if (disposed) return;

      const memberChannel = supabase
        .channel('team_members_changes')
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'team_members',
            filter: `team_id=eq.${teamId}`
          },
          () => {
            // Whenever any team member changes (e.g. role updated by owner), refresh our user state
            refresh();
          }
        )
        .subscribe();

      const permissionsChannel = supabase
        .channel(`team_${teamId}`)
        .on(
          'broadcast',
          { event: 'permissions_updated' },
          (payload) => {
             // If the broadcast is for this specific user, or a general update (no ID), refresh!
             if (!payload.payload?.team_member_id || payload.payload.team_member_id === teamMemberId) {
               refresh();
             }
          }
        )
        .subscribe();

      const dataChannel = supabase
        .channel('team_data_roles_changes')
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'team_data',
            filter: `team_id=eq.${teamId}`
          },
          () => {
            // Reload roles in case customRoles were modified in team_data
            reloadRoles();
          }
        )
        .subscribe();

      disposeChannels = () => {
        supabase.removeChannel(memberChannel);
        supabase.removeChannel(permissionsChannel);
        supabase.removeChannel(dataChannel);
      };

      // The component may have unmounted while the dynamic module was loading.
      if (disposed) disposeChannels();
    });

    return () => {
      disposed = true;
      disposeChannels?.();
    };
  }, [teamId, teamMemberId, refresh, reloadRoles]);

  const login = useCallback(async (email: string, password: string) => {
    const result = await authService.login(email, password);
    if (result.ok && result.user) {
      setUser(result.user);
      setHasAccounts(true);
      await reloadRoles();
    }
    return result;
  }, [reloadRoles]);

  const loginWithGoogle = useCallback(async () => {
    const result = await authService.loginWithGoogle();
    if (result.ok && result.user) {
      setUser(result.user);
      setHasAccounts(true);
      await reloadRoles();
    }
    return result;
  }, [reloadRoles]);

  const register = useCallback(async (name: string, email: string, password: string) => {
    const result = await authService.register(name, email, password);
    if (result.ok && result.user) {
      setUser(result.user);
      setHasAccounts(true);
      await reloadRoles();
    }
    return result;
  }, [reloadRoles]);

  const logout = useCallback(async () => {
    const previousTeamId = user?.teamId ?? getActiveTeamId();
    if (previousTeamId && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      await forceSync().catch(() => false);
    }
    if (previousTeamId && !await canDiscardTenantCache(previousTeamId) && !await canHandOffConflict(previousTeamId).catch(() => false)) {
      toast.error(i18n.language === 'ar'
        ? 'لم يتم تسجيل الخروج. توجد بيانات لم نتأكد من مزامنتها. راجع حالة الحفظ والمزامنة ثم حاول مرة أخرى.'
        : 'Sign-out paused. Check local storage and sync pending changes before signing out.');
      return;
    }
    await authService.logout();
    await clearTenantLocalCache(previousTeamId);
    resetFileStoreSession();
    clearAssistantHistory();
    clearRecoveryUrlParams();
    setIsPasswordRecovery(false);
    setUser(null);
  }, [user?.teamId]);

  const beginPasswordRecovery = useCallback(() => {
    setIsPasswordRecovery(true);
  }, []);

  const completePasswordReset = useCallback(async (newPassword: string) => {
    const result = await authService.completePasswordReset(newPassword);
    if (result.ok) {
      clearRecoveryUrlParams();
      setIsPasswordRecovery(false);
      await refresh();
      await reloadRoles();
    }
    return result;
  }, [refresh, reloadRoles]);

  const cancelPasswordRecovery = useCallback(async () => {
    const previousTeamId = user?.teamId ?? getActiveTeamId();
    clearRecoveryUrlParams();
    setIsPasswordRecovery(false);
    await authService.logout();
    await clearTenantLocalCache(previousTeamId);
    resetFileStoreSession();
    clearAssistantHistory();
    setUser(null);
  }, [user?.teamId]);

  const currentRole = user ? roles.find(r => r.id === user.role) : undefined;
  const isOwner = user?.role === 'owner';

  const can = useCallback(
    (module: PermissionModule, action: PermissionAction = 'view') => {
      if (!user) return false;
      if (user.role === 'owner') return true;
      if (user.permissions && user.permissions[module]) {
         const p = user.permissions[module];
         if (action === 'view') return p.can_view;
         if (action === 'create') return p.can_create;
         if (action === 'edit') return p.can_edit;
         if (action === 'delete') return p.can_delete;
      }
      return false; // Fallback to false if no explicit DB permissions
    },
    [user],
  );

  const value: AuthContextValue = {
    user,
    loading,
    hasAccounts,
    roles,
    currentRole,
    isOwner,
    isPasswordRecovery,
    can,
    login,
    loginWithGoogle,
    register,
    logout,
    refresh,
    reloadRoles,
    beginPasswordRecovery,
    completePasswordReset,
    cancelPasswordRecovery,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
