import React, { createContext, useContext, useMemo, useState } from 'react';
import {
  ROLE_PERMISSIONS,
  type PermissionKey,
  type RoleId,
} from '../config/permissions';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  initials: string;
  roleId: RoleId;
  roleLabel: string;
  branches: string[];
  mfaVerified: boolean;
}

interface AuthContextValue {
  user: AuthUser;
  isAuthenticated: boolean;
  hasPermission: (permission: PermissionKey | string) => boolean;
  setRole: (roleId: RoleId) => void;
  signIn: (email: string) => void;
  signOut: () => void;
}

const DEFAULT_USER: AuthUser = {
  id: 'usr-001',
  name: 'Company Admin',
  email: 'admin@company.com',
  initials: 'CA',
  roleId: 'company_admin',
  roleLabel: 'Company Admin',
  branches: ['all'],
  mfaVerified: true,
};

const ROLE_LABELS: Record<RoleId, string> = {
  company_admin: 'Company Admin',
  branch_manager: 'Branch Manager',
  finance: 'Finance',
  asset_officer: 'Asset Officer',
  auditor: 'Auditor',
  read_only: 'Read only',
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser>(DEFAULT_USER);
  const [isAuthenticated, setIsAuthenticated] = useState(true);

  const value = useMemo<AuthContextValue>(() => {
    const perms = new Set<string>(ROLE_PERMISSIONS[user.roleId]);
    return {
      user,
      isAuthenticated,
      hasPermission: (permission: PermissionKey | string) =>
        perms.has(permission),
      setRole: (roleId: RoleId) => {
        setUser((prev) => ({
          ...prev,
          roleId,
          roleLabel: ROLE_LABELS[roleId],
          name: ROLE_LABELS[roleId],
          initials: ROLE_LABELS[roleId]
            .split(' ')
            .map((w) => w[0])
            .join('')
            .toUpperCase()
            .slice(0, 2),
        }));
      },
      signIn: (email: string) => {
        setUser((prev) => ({ ...prev, email, mfaVerified: true }));
        setIsAuthenticated(true);
      },
      signOut: () => {
        setIsAuthenticated(false);
      },
    };
  }, [user, isAuthenticated]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
