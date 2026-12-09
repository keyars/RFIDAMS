export { api } from '../missing/missingApi';
export { download, num, plural } from '../operations/operationsApi';
export { ago } from '../devices/devicesApi';
export { when } from '../users/usersApi';

export interface CompanySettings {
  name: string; code: string; shortCode: string | null; address: string | null; taxNumber: string | null; currency: string; fiscalYearStartMonth: number;
  timeZone: string; dateFormat: string; language: string; hasLogo: boolean; primaryColour: string;
  hasPdfTemplate?: boolean; pdfTemplateName?: string | null; version: number;
}
export interface SecuritySettings {
  web: { mfa: 'required_all' | 'required_admins' | 'optional'; sessionIdleMinutes: number; passwordMinLength: number; lockoutAttempts: number; lockoutMinutes: number; mfaGraceDays: number; mfaWindowSteps: number; mfaLockoutAttempts: number; mfaLockoutMinutes: number; mfaRecoveryEnabled: boolean; mfaIssuer: string };
  handheld: { pinLength: number; badgeSignIn: boolean; offlineLimitHours: number; weakReadDbm: number };
  network: { allowedIps: string[] };
  version: number;
}
export interface AuditSettings { defaultFrequencyDays: number; autoCompleteIdleSeconds: number; reviewerNoteOverPct: number; misplacedAction: 'flag_to_move' | 'move_automatically' | 'ignore'; foundFromLostAutoRecover: boolean; version: number }
export interface RetentionSettings { activityLogMonths: number; scanReadsMonths: number; exportsDays: number; version: number }
export interface PublicLinksSettings { enabled: boolean; baseUrl: string; contactNote: string; version: number }
export interface SettingsAll {
  publicLinks: PublicLinksSettings; publicAddressDefault: string;
  company: CompanySettings; security: SecuritySettings; audit: AuditSettings; retention: RetentionSettings;
  currencyLocked: boolean; dateFormats: string[]; yourIp: string; can: { manage: boolean; integrations: boolean; restore: boolean };
}
export interface HistoryRow { id: string; section: string; at: string; by: string | null; summary: string }

export interface NumberRule { id: string; branchId: string | null; branch: string | null; pattern: string; nextValue: number; resetPeriod: 'never' | 'yearly' | 'monthly'; version: number; example: string }
export interface NumberKind { kind: string; label: string; help: string; rule: NumberRule | null; branchRules: NumberRule[] }
export interface NumberingData { kinds: NumberKind[]; branches: Array<{ id: string; name: string }>; patternHelp: string }

export interface NotifyEvent { key: string; module: string; label: string; who: string; required: boolean; handheldOk: boolean; lastAt: string | null; email: boolean; inApp: boolean; handheld: boolean; recipientRoleIds: string[] }
export interface NotifyHealth { email: { configured: boolean; waiting: number; failedLast7Days: number; lastSentAt: string | null; lastError: string | null }; handheld: { waiting: number; lastDeliveredAt: string | null } }
export interface NotifyData { events: NotifyEvent[]; roles: Array<{ id: string; name: string }>; emailAvailable: boolean; handheldAvailable: boolean; health: NotifyHealth }
export interface NotifyTest { inApp: { ok: boolean; message: string }; email: { ok: boolean; message: string } }

export interface ApiKeyRow { id: string; name: string; prefix: string; scopes: string[]; allowedIps: string[]; expiresAt: string | null; lastUsedAt: string | null; revokedAt: string | null; createdAt: string; by: string | null; state: 'active' | 'expired' | 'revoked' }
export interface ApiKeysData { scopes: Array<{ key: string; label: string }>; keys: ApiKeyRow[] }
export interface WebhookRow { id: string; url: string; events: string[]; lastDeliveryAt: string | null; lastStatus: string | null; paused: boolean; failingSince: string | null; delivered7d: number }
export interface WebhooksData { events: Array<{ key: string; label: string }>; webhooks: WebhookRow[] }
export interface DeliveryRow { id: string; event: string; status: string; code: number | null; tries: number; at: string; retryAt: string | null }
export interface IntegrationCard { kind: 'erp' | 'sso' | 'email'; provider: string | null; config: Record<string, string | number | boolean>; isEnabled: boolean; lastCheckedAt: string | null; lastCheckOk: boolean | null; message: string | null; connectorBuilt: boolean }

export interface ExportRow { id: string; status: 'queued' | 'running' | 'completed' | 'failed'; at: string; expiresAt: string | null; rows: number | null; size: number | null; name: string | null; by: string | null; error: string | null }
export interface RestoreRow { id: string; restoreTo: string; reason: string; status: string; at: string; approvedAt: string | null; note: string | null; requestedBy: string; approvedBy: string | null; mine: boolean }
export interface DataInfo { exports: ExportRow[]; backup: { at: string; ok: boolean; size: number | null; note: string | null } | null; restores: RestoreRow[]; can: { manage: boolean; restore: boolean } }
export interface RetentionImpact { activityLogMonthsToArchive: number; scanReadMonthsToArchive: number; exportFilesToRemove: number }

export const bytes = (n: number | null) => (n === null ? '—' : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
