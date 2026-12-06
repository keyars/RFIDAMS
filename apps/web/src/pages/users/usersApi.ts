export { api } from '../missing/missingApi';
export { download, num, plural } from '../operations/operationsApi';
export { ago } from '../devices/devicesApi';

export type UserState = 'active' | 'locked' | 'disabled' | 'invited';
export type SignsIn = 'web' | 'handheld' | 'both';

export interface UserRow {
  id: string;
  name: string;
  email: string | null;
  loginId: string | null;
  roleId: string;
  role: string;
  roleColour: string | null;
  signsIn: SignsIn;
  state: UserState;
  twoStep: boolean;
  pinSet: boolean;
  lastActiveAt: string | null;
  device: string | null;
  branches: Array<{ id: string; name: string }> | null;
  allBranches: boolean;
}
export interface UserList { rows: UserRow[]; total: number; page: number; pageSize: number }

export interface UsersSummary {
  total: number; active: number; locked: number; disabled: number; invited: number; invites: number;
  roles: Array<{ id: string; name: string }>;
  branches: Array<{ id: string; name: string }>;
  can: { manage: boolean; roles: boolean };
}
export interface UserOptions {
  roles: Array<{ id: string; name: string; dataScope: string; colour: string | null; assignable: boolean }>;
  branches: Array<{ id: string; name: string }>;
  pinLength: number;
  passwordMinLength: number;
}
export interface UserDetail extends UserRow {
  isSelf: boolean; hasPassword: boolean; passwordChangedAt: string | null; twoStepEnrolledAt: string | null; twoStepLastUsedAt: string | null; twoStepLockedUntil: string | null; recoveryCodesLeft: number; pinSetAt: string | null; pinMustChange: boolean;
  lastSignInAt: string | null; webFailedAttempts: number; handheldFailedToday: number; attemptLimit: number; lockedUntil: string | null; deactivatedReason: string | null;
  addedAt: string; addedBy: string | null; employee: { id: string; code: string | null; name: string | null } | null; dataScope: string; branchIds: string[];
}
export interface UserSession { id: string; client: 'web' | 'handheld'; since: string; lastSeenAt: string | null; ip: string | null; device: string | null; model: string | null; branch: string | null; browser: string | null; current: boolean }
export interface UserActivity { id: string; at: string; action: string; text: string; by: string | null }
export interface UserImpact { checkedOut: number; employeeLinked: boolean; auditTasks: number; sessions: number; isAdmin: boolean }

export interface InviteRow {
  id: string; name: string | null; email: string; signsIn: SignsIn; loginId: string | null; state: 'pending' | 'expired' | 'accepted' | 'revoked';
  role: string; roleColour: string | null; branches: string[]; invitedBy: string; sentAt: string; expiresAt: string; resentAt: string | null; resendCount: number; acceptedAt: string | null; revokedAt: string | null;
}

export interface RoleCard { id: string; name: string; description: string | null; builtIn: boolean; dataScope: string; colour: string | null; users: number; permissions: number }
export interface RoleFull { id: string; name: string; description: string | null; builtIn: boolean; dataScope: string; colour: string | null; version: number; users: number; permissions: string[]; canEdit: boolean; cannotGrant: string[] }
export interface Catalog { modules: Array<{ module: string; permissions: Array<{ key: string; label: string; supportsScope: boolean; secondPerson: boolean }> }> }
export interface Matrix {
  roles: Array<{ id: string; name: string; colour: string | null }>;
  modules: Array<{ module: string; permissions: Array<{ key: string; label: string; secondPerson: boolean; levels: Record<string, 'full' | 'own' | 'none'> }> }>;
}

export const SCOPE_LABEL: Record<string, string> = { all_branches: 'All branches', own_branches: 'Own branches', own_locations: 'Own locations' };
export const SIGNS_LABEL: Record<SignsIn, string> = { web: 'Web', handheld: 'Handheld', both: 'Web and handheld' };
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('');
export const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
