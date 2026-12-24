import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  ROLE_PERMISSIONS,
  type PermissionKey,
  type RoleId,
} from '../config/permissions';
import {
  getLastRefreshTimestamp,
  notifySessionExpired,
  onSessionExpired,
  refreshAccessToken,
} from '../lib/apiClient';

export interface AuthUser {
  id: string;
  companyId: string;
  companyName: string;
  industryType?: string;
  industryConfig?: {
    industryLabel?: string;
    shortLabel?: string;
    colour?: string;
    tagline?: string;
  };
  name: string;
  email: string;
  initials: string;
  roleId: RoleId;
  roleLabel: string;
  branches: string[];
  permissions: string[];
  mfaVerified: boolean;
}

export interface LoginPasswordResult {
  ok: boolean;
  next?: 'mfa_verify' | 'mfa_setup' | 'signed_in';
  email?: string;
  fullName?: string;
  recoveryEnabled?: boolean;
  error?: string;
  locked?: boolean;
  attemptsLeft?: number;
}

export interface MfaVerifyResult {
  ok: boolean;
  error?: string;
  /** MFA_INVALID, MFA_USED or MFA_LOCKED */
  code?: string;
  /** Two wrong codes in a row: the phone's clock may be off */
  clockHint?: boolean;
  attemptsLeft?: number;
}

export interface MfaSetupStartResult {
  ok: boolean;
  email?: string;
  otpauthUrl?: string;
  manualKey?: string;
  issuer?: string;
  error?: string;
}

export interface MfaSetupConfirmResult {
  ok: boolean;
  recoveryCodes?: string[];
  error?: string;
  clockHint?: boolean;
}

interface ApiUserPayload {
  userId: string;
  companyId: string;
  companyName: string;
  industryType?: string;
  industryConfig?: {
    industryLabel?: string;
    shortLabel?: string;
    colour?: string;
    tagline?: string;
  };
  fullName: string;
  email: string;
  roleName: string;
  scopeAll: boolean;
  branchIds: string[];
  permissions: string[];
  mfaVerified: boolean;
}

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  explicitlySignedOut: boolean;
  sessionExpired: boolean;
  hasPermission: (permission: PermissionKey | string) => boolean;
  setRole: (roleId: RoleId) => void;
  loginWithPassword: (
    email: string,
    password: string,
    rememberMe?: boolean,
  ) => Promise<LoginPasswordResult>;
  verifyMfa: (code: string, useRecoveryCode?: boolean) => Promise<MfaVerifyResult>;
  startMfaSetup: () => Promise<MfaSetupStartResult>;
  confirmMfaSetup: (code: string) => Promise<MfaSetupConfirmResult>;
  forgotPassword: (email: string) => Promise<{ ok: boolean; message?: string; error?: string }>;
  refreshSession: () => Promise<boolean>;
  signOut: () => Promise<void>;
}

const ROLE_LABELS: Record<RoleId, string> = {
  company_admin: 'Company Admin',
  branch_manager: 'Branch Manager',
  finance: 'Finance',
  asset_officer: 'Asset Officer',
  auditor: 'Auditor',
  read_only: 'Read only',
};

const PERMISSION_ALIASES: Record<string, string[]> = {
  view_dashboard: ['asset.read', 'report.read', 'audit.read'],
  view_assets: ['asset.read'],
  edit_assets: ['asset.create', 'asset.update'],
  view_financial: ['asset.view_financial'],
  view_locations: ['location.read'],
  manage_locations: ['location.manage'],
  view_masters: ['master.read'],
  manage_masters: ['master.manage'],
  view_tags: ['tag.read', 'tag.print'],
  manage_zpl_templates: ['tag.template_manage'],
  view_audits: ['audit.read'],
  approve_audits: ['audit.approve'],
  view_missing: ['missing.read'],
  approve_write_offs: ['writeoff.approve'],
  view_operations: ['operation.read'],
  view_reports: ['report.read'],
  view_devices: ['device.read'],
  wipe_devices: ['device.wipe'],
  view_users: ['user.read'],
  manage_users: ['user.manage', 'role.manage'],
  manage_settings: ['settings.read', 'settings.manage'],
  view_activity: ['activity.read'],
};

function mapRoleNameToId(roleName: string): RoleId {
  const n = roleName.toLowerCase();
  if (n.includes('admin')) return 'company_admin';
  if (n.includes('branch manager')) return 'branch_manager';
  if (n.includes('finance')) return 'finance';
  if (n.includes('store') || n.includes('tagger') || n.includes('officer')) return 'asset_officer';
  if (n.includes('auditor')) return 'auditor';
  return 'read_only';
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function mapApiUser(payload: ApiUserPayload): AuthUser {
  return {
    id: payload.userId,
    companyId: payload.companyId,
    companyName: payload.companyName,
    industryType: payload.industryType,
    industryConfig: payload.industryConfig,
    name: payload.fullName,
    email: payload.email,
    initials: getInitials(payload.fullName),
    roleId: mapRoleNameToId(payload.roleName),
    roleLabel: payload.roleName,
    branches: payload.scopeAll ? ['all'] : payload.branchIds,
    permissions: payload.permissions ?? [],
    mfaVerified: Boolean(payload.mfaVerified),
  };
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [explicitlySignedOut, setExplicitlySignedOut] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);

  const fetchMe = useCallback(async (): Promise<AuthUser | null> => {
    try {
      const res = await fetch('/api/auth/me', {
        method: 'GET',
        credentials: 'include',
      });
      if (res.ok) {
        const data = (await res.json()) as { user: ApiUserPayload };
        return mapApiUser(data.user);
      }
      if (res.status === 401) {
        // Attempt deduplicated silent refresh using HttpOnly refresh token cookie
        const refreshed = await refreshAccessToken();
        if (refreshed) {
          const retry = await fetch('/api/auth/me', {
            method: 'GET',
            credentials: 'include',
          });
          if (retry.ok) {
            const data = (await retry.json()) as { user: ApiUserPayload };
            return mapApiUser(data.user);
          }
        }
      }
    } catch {
      // Network unreachable -> strictly fail closed (unauthenticated)
    }
    return null;
  }, []);

  const refreshSession = useCallback(async (): Promise<boolean> => {
    const hydrated = await fetchMe();
    setUser(hydrated);
    setIsLoading(false);
    if (hydrated) {
      setSessionExpired(false);
    }
    return Boolean(hydrated && hydrated.mfaVerified);
  }, [fetchMe]);

  // Listen for global 401 session-expired events from apiFetch
  useEffect(() => {
    return onSessionExpired(() => {
      setUser(null);
      setExplicitlySignedOut(false);
      setSessionExpired(true);
      setIsLoading(false);
    });
  }, []);

  useEffect(() => {
    let active = true;
    fetchMe().then((hydrated) => {
      if (!active) return;
      setUser(hydrated);
      setIsLoading(false);
    });
    return () => {
      active = false;
    };
  }, [fetchMe]);

  // Proactive keep-alive refresh while authenticated (keeps Remember Me sessions alive
  // seamlessly across idle/sleep, and redirects immediately to Login if session was revoked/expired)
  useEffect(() => {
    if (!user || !user.mfaVerified) return;

    const REFRESH_INTERVAL_MS = 12 * 60 * 1000; // 12 min (before 15 min access cookie expires)
    const VISIBILITY_STALE_MS = 10 * 60 * 1000;

    const runSilentRefresh = async () => {
      const ok = await refreshAccessToken();
      if (!ok) {
        void fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
        notifySessionExpired();
      }
    };

    const timer = window.setInterval(() => {
      void runSilentRefresh();
    }, REFRESH_INTERVAL_MS);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        const elapsed = Date.now() - getLastRefreshTimestamp();
        if (elapsed >= VISIBILITY_STALE_MS) {
          void runSilentRefresh();
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [user]);

  const loginWithPassword = useCallback(
    async (
      email: string,
      password: string,
      rememberMe = false,
    ): Promise<LoginPasswordResult> => {
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ email, password, rememberMe }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          next?: 'mfa_verify' | 'mfa_setup' | 'signed_in';
          user?: ApiUserPayload;
          email?: string;
          fullName?: string;
          recoveryEnabled?: boolean;
          error?: string;
          locked?: boolean;
          attemptsLeft?: number;
        };
        if (!res.ok) {
          return {
            ok: false,
            error: data.error || 'Email or password is incorrect.',
            locked: data.locked,
            attemptsLeft: data.attemptsLeft,
          };
        }
        if (data.next === 'signed_in' && data.user) {
          setUser(mapApiUser(data.user));
          setExplicitlySignedOut(false);
          setSessionExpired(false);
          setIsLoading(false);
        }
        return {
          ok: true,
          next: data.next,
          email: data.email,
          fullName: data.fullName,
          recoveryEnabled: data.recoveryEnabled,
        };
      } catch {
        return {
          ok: false,
          error: 'Could not reach the authentication server. Check that the API is running.',
        };
      }
    },
    [],
  );

  const verifyMfa = useCallback(
    async (code: string, useRecoveryCode = false): Promise<MfaVerifyResult> => {
      try {
        const res = await fetch('/api/auth/mfa/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ code, useRecoveryCode }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          user?: ApiUserPayload;
          error?: string;
          code?: string;
          clockHint?: boolean;
          attemptsLeft?: number;
        };
        if (!res.ok || !data.user) {
          return {
            ok: false,
            error: data.error || 'Verification code is incorrect.',
            code: data.code,
            clockHint: data.clockHint,
            attemptsLeft: data.attemptsLeft,
          };
        }
        setUser(mapApiUser(data.user));
        setExplicitlySignedOut(false);
        setSessionExpired(false);
        setIsLoading(false);
        return { ok: true };
      } catch {
        return {
          ok: false,
          error: 'Could not verify code. Check your connection.',
        };
      }
    },
    [],
  );

  const startMfaSetup = useCallback(async (): Promise<MfaSetupStartResult> => {
    try {
      const res = await fetch('/api/auth/mfa/setup/start', {
        method: 'POST',
        credentials: 'include',
      });
      const data = (await res.json().catch(() => ({}))) as {
        email?: string;
        otpauthUrl?: string;
        manualKey?: string;
        issuer?: string;
        error?: string;
      };
      if (!res.ok) {
        return { ok: false, error: data.error || 'Sign in first to set up two-step verification.' };
      }
      return {
        ok: true,
        email: data.email,
        otpauthUrl: data.otpauthUrl,
        manualKey: data.manualKey,
        issuer: data.issuer,
      };
    } catch {
      return { ok: false, error: 'Could not reach authentication server.' };
    }
  }, []);

  const confirmMfaSetup = useCallback(async (code: string): Promise<MfaSetupConfirmResult> => {
    try {
      const res = await fetch('/api/auth/mfa/setup/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ code }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        recoveryCodes?: string[];
        user?: ApiUserPayload;
        error?: string;
        clockHint?: boolean;
      };
      if (!res.ok || !data.user) {
        return { ok: false, error: data.error || 'That 6-digit code did not match.', clockHint: data.clockHint };
      }
      setUser(mapApiUser(data.user));
      setExplicitlySignedOut(false);
      setSessionExpired(false);
      setIsLoading(false);
      return { ok: true, recoveryCodes: data.recoveryCodes ?? [] };
    } catch {
      return { ok: false, error: 'Could not confirm setup. Check your connection.' };
    }
  }, []);

  const forgotPassword = useCallback(async (email: string) => {
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email }),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!res.ok) return { ok: false, error: data.error || 'Enter a valid work email.' };
      return { ok: true, message: data.message };
    } catch {
      return { ok: false, error: 'Could not reach authentication server.' };
    }
  }, []);

  const signOut = useCallback(async () => {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
      });
    } catch {
      // Clear local state regardless
    } finally {
      setExplicitlySignedOut(true);
      setSessionExpired(false);
      setUser(null);
      setIsLoading(false);
    }
  }, []);

  const value = useMemo<AuthContextValue>(() => {
    const dbPerms = new Set<string>(user?.permissions ?? []);
    const isAuthenticated = Boolean(user && user.mfaVerified);

    return {
      user,
      isLoading,
      isAuthenticated,
      explicitlySignedOut,
      sessionExpired,
      hasPermission: (permission: PermissionKey | string) => {
        if (!user) return false;
        if (dbPerms.has(permission)) return true;
        const mapped = PERMISSION_ALIASES[permission];
        if (mapped && mapped.some((k) => dbPerms.has(k))) return true;
        return false;
      },
      // Preview role switch
      setRole: (roleId: RoleId) => {
        setUser((prev) => {
          if (!prev) return prev;
          const fallbackPerms = ROLE_PERMISSIONS[roleId].flatMap((p) => PERMISSION_ALIASES[p] ?? []);
          return {
            ...prev,
            roleId,
            roleLabel: ROLE_LABELS[roleId],
            permissions: [...new Set([...ROLE_PERMISSIONS[roleId], ...fallbackPerms])],
          };
        });
      },
      loginWithPassword,
      verifyMfa,
      startMfaSetup,
      confirmMfaSetup,
      forgotPassword,
      refreshSession,
      signOut,
    };
  }, [
    user,
    isLoading,
    explicitlySignedOut,
    sessionExpired,
    loginWithPassword,
    verifyMfa,
    startMfaSetup,
    confirmMfaSetup,
    forgotPassword,
    refreshSession,
    signOut,
  ]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
