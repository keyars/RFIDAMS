import { logActivity } from './activity.js';
import { BlockList, isIP } from 'node:net';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { AuditHttpError } from './audit-engine.js';

/** Company settings: validation, saving with history, and the few rules read on every request. */

export const SECTIONS = ['company', 'security', 'audit-rules', 'retention', 'public-links'] as const;
export type Section = (typeof SECTIONS)[number];

const DATE_FORMATS = ['DD MMM YYYY', 'DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'] as const;
export const DATE_FORMAT_LIST = [...DATE_FORMATS];

export function cidrProblem(value: string): string | null {
  const [addr, bits, extra] = value.trim().split('/');
  const v = isIP(addr);
  if (!v || extra !== undefined) return `"${value}" is not an IP address or range such as 203.0.113.0/24.`;
  if (bits !== undefined && !(/^\d{1,3}$/.test(bits) && Number(bits) <= (v === 4 ? 32 : 128))) return `"${value}" has a wrong range length.`;
  return null;
}

export function ipAllowed(ip: string | null | undefined, list: string[]): boolean {
  if (list.length === 0) return true;
  if (!ip) return false;
  const plain = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  const family = isIP(plain) === 6 ? 'ipv6' : 'ipv4';
  const block = new BlockList();
  for (const entry of list) {
    const [addr, bits] = entry.split('/');
    const fam = isIP(addr) === 6 ? 'ipv6' : 'ipv4';
    if (bits === undefined) block.addAddress(addr, fam);
    else block.addSubnet(addr, Number(bits), fam);
  }
  return block.check(plain, family);
}

export const companySchema = z.object({
  version: z.number().int().min(0),
  name: z.string().trim().min(2, 'Enter the company name.').max(120),
  shortCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,8}$/, 'The short code is 2 to 8 letters or numbers.').nullable().optional().or(z.literal('').transform(() => null)),
  address: z.string().trim().max(300).nullable().optional(),
  taxNumber: z.string().trim().max(40).nullable().optional(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code such as AED.'),
  fiscalYearStartMonth: z.number().int().min(1).max(12),
  timeZone: z.string().trim().refine((z) => { try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; } }, 'Choose a real time zone.'),
  dateFormat: z.enum(DATE_FORMATS),
  language: z.enum(['en']),
  primaryColour: z.string().trim().regex(/^#[0-9A-Fa-f]{6}$/, 'Use a colour such as #006A71.'),
});

export const securitySchema = z.object({
  version: z.number().int().min(0),
  web: z.object({
    mfa: z.enum(['required_all', 'required_admins', 'optional']),
    mfaGraceDays: z.number().int().min(0).max(14),
    mfaWindowSteps: z.number().int().min(0).max(2),
    mfaLockoutAttempts: z.number().int().min(3, 'At least 3.').max(10),
    mfaLockoutMinutes: z.number().int().min(1).max(1440),
    mfaRecoveryEnabled: z.boolean(),
    mfaIssuer: z.string().trim().max(60),
    sessionIdleMinutes: z.number().int().min(5, 'At least 5 minutes.').max(480),
    passwordMinLength: z.number().int().min(8, 'At least 8.').max(64),
    lockoutAttempts: z.number().int().min(3, 'At least 3.').max(10),
    lockoutMinutes: z.number().int().min(1).max(1440),
  }),
  handheld: z.object({
    pinLength: z.number().int().min(4).max(8),
    badgeSignIn: z.boolean(),
    offlineLimitHours: z.number().int().min(1).max(720),
    weakReadDbm: z.number().int().min(-100).max(-30).optional().default(-70),
  }),
  network: z.object({ allowedIps: z.array(z.string().trim()).max(50) }),
});

export const auditSchema = z.object({
  version: z.number().int().min(0),
  defaultFrequencyDays: z.number().int().min(1).max(365),
  autoCompleteIdleSeconds: z.number().int().min(3).max(120),
  reviewerNoteOverPct: z.number().min(0).max(100),
  misplacedAction: z.enum(['flag_to_move', 'move_automatically', 'ignore']),
  foundFromLostAutoRecover: z.boolean(),
});

export const retentionSchema = z.object({
  version: z.number().int().min(0),
  activityLogMonths: z.number().int().min(12, 'Keep the activity log at least 12 months.').max(240),
  scanReadsMonths: z.number().int().min(3).max(120),
  exportsDays: z.number().int().min(1).max(30),
  confirm: z.boolean().optional(),
});

export interface SettingsDoc {
  [key: string]: unknown;
  _v?: Record<string, number>;
  audit?: Record<string, unknown>;
  security?: { web?: Record<string, unknown>; handheld?: Record<string, unknown>; network?: Record<string, unknown> };
  retention?: Record<string, unknown>;
  branding?: Record<string, unknown>;
  public_links?: Record<string, unknown>;
}

export const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export interface CompanyRow {
  id: string; code: string; name: string; short_code: string | null; address: string | null; tax_number: string | null; base_currency: string; fiscal_year_start_month: number;
  time_zone: string; date_format: string; default_language: string; logo_file_id: string | null; settings: SettingsDoc; version: number;
}

export async function loadCompany(client: PoolClient, lock = false): Promise<CompanyRow> {
  return (await client.query<CompanyRow>(`SELECT id, code, name, short_code, address, tax_number, base_currency, fiscal_year_start_month, time_zone, date_format, default_language, logo_file_id, settings, version FROM app.companies LIMIT 1 ${lock ? 'FOR UPDATE' : ''}`)).rows[0];
}

export const sectionVersion = (s: SettingsDoc, section: string) => s._v?.[section] ?? 0;

/** Plain shapes for the page, with the stored defaults filled in. */
export function view(c: CompanyRow) {
  const s = c.settings ?? {};
  const sec = s.security ?? {};
  const web = sec.web ?? {};
  const hand = sec.handheld ?? {};
  const a = s.audit ?? {};
  const r = s.retention ?? {};
  const pl = s.public_links ?? {};
  return {
    publicLinks: { enabled: pl.enabled !== false, baseUrl: String(pl.base_url ?? ''), contactNote: String(pl.contact_note ?? ''), version: sectionVersion(s, 'public-links') },
    company: {
      name: c.name, code: c.code, shortCode: c.short_code, address: c.address, taxNumber: c.tax_number, currency: c.base_currency, fiscalYearStartMonth: c.fiscal_year_start_month,
      timeZone: c.time_zone, dateFormat: c.date_format, language: c.default_language, hasLogo: Boolean(c.logo_file_id), primaryColour: String(s.branding?.primary_colour ?? '#006A71'),
      hasPdfTemplate: Boolean(s.branding?.pdf_template_file_id),
      pdfTemplateName: typeof s.branding?.pdf_template_name === 'string' ? s.branding.pdf_template_name : null,
      version: sectionVersion(s, 'company'),
    },
    security: {
      web: {
        mfa: String(web.mfa ?? 'required_all'), sessionIdleMinutes: num(web.session_idle_minutes, 30), passwordMinLength: num(web.password_min_length, 12),
        lockoutAttempts: num(web.lockout_attempts, 5), lockoutMinutes: num(web.lockout_minutes, 15),
        mfaGraceDays: num(web.mfa_grace_days, 0), mfaWindowSteps: num(web.mfa_window_steps, 1),
        mfaLockoutAttempts: num(web.mfa_lockout_attempts, 5), mfaLockoutMinutes: num(web.mfa_lockout_minutes, 15),
        mfaRecoveryEnabled: web.mfa_recovery_enabled !== false, mfaIssuer: String(web.mfa_issuer ?? ''),
      },
      handheld: { pinLength: num(hand.pin_length, 6), badgeSignIn: hand.badge_sign_in === true, offlineLimitHours: num(hand.offline_limit_hours, 72), weakReadDbm: num(hand.weak_read_dbm, -70) },
      network: { allowedIps: Array.isArray(sec.network?.allowed_ips) ? (sec.network!.allowed_ips as string[]) : [] },
      version: sectionVersion(s, 'security'),
    },
    audit: {
      defaultFrequencyDays: num(a.default_frequency_days, 30), autoCompleteIdleSeconds: num(a.auto_complete_idle_seconds, 10), reviewerNoteOverPct: num(a.require_reviewer_note_when_missing_pct_over, 5),
      misplacedAction: String(a.misplaced_action ?? 'flag_to_move'), foundFromLostAutoRecover: a.found_from_lost_auto_recover !== false, version: sectionVersion(s, 'audit-rules'),
    },
    retention: { activityLogMonths: num(r.activity_log_months, 84), scanReadsMonths: num(r.scan_reads_months, 24), exportsDays: num(r.exports_days, 7), version: sectionVersion(s, 'retention') },
  };
}

const LABELS: Record<string, string> = {
  name: 'Company name', shortCode: 'Short code', address: 'Address', taxNumber: 'Tax number', currency: 'Currency', fiscalYearStartMonth: 'Financial year starts in month', timeZone: 'Time zone',
  dateFormat: 'Date format', language: 'Language', primaryColour: 'Primary colour', mfa: 'Two-step verification', sessionIdleMinutes: 'Session idle minutes', passwordMinLength: 'Password length',
  mfaGraceDays: 'Two-step grace days', mfaWindowSteps: 'Code window steps', mfaLockoutAttempts: 'Lock after wrong codes', mfaLockoutMinutes: 'Code lock minutes', mfaRecoveryEnabled: 'Recovery codes allowed', mfaIssuer: 'Name in the phone app',
  lockoutAttempts: 'Lock after wrong attempts', lockoutMinutes: 'Lock minutes', pinLength: 'PIN length', badgeSignIn: 'Badge sign-in', offlineLimitHours: 'Offline work limit hours', weakReadDbm: 'Weak tag read limit (dBm)',
  allowedIps: 'Allowed IP addresses', defaultFrequencyDays: 'Default audit frequency days', autoCompleteIdleSeconds: 'Auto-complete after idle seconds',
  reviewerNoteOverPct: 'Reviewer note needed above missing %', misplacedAction: 'Found in a wrong place', foundFromLostAutoRecover: 'Recover found assets automatically',
  activityLogMonths: 'Keep activity log months', scanReadsMonths: 'Keep scan data months', exportsDays: 'Keep exports days', enabled: 'Public links', baseUrl: 'Public address', contactNote: 'Note on public pages',
};

/** "Lock after wrong attempts: 5 → 3" for every value that changed. */
export function describeChange(before: unknown, after: unknown): string {
  const out: string[] = [];
  const walk = (b: unknown, a: unknown, key: string) => {
    if (a && typeof a === 'object' && !Array.isArray(a)) {
      for (const k of Object.keys(a as object)) walk((b as Record<string, unknown> | undefined)?.[k], (a as Record<string, unknown>)[k], k);
    } else if (JSON.stringify(b) !== JSON.stringify(a) && key !== 'version' && key !== 'confirm') {
      const show = (v: unknown) => (Array.isArray(v) ? (v.length ? v.join(', ') : 'none') : v === null || v === undefined || v === '' ? 'empty' : String(v));
      out.push(`${LABELS[key] ?? key}: ${show(b)} → ${show(a)}`);
    }
  };
  walk(before, after, '');
  return out.join('; ');
}

export async function recordChange(client: PoolClient, who: { companyId: string; userId: string; ip?: string | null }, section: string, before: unknown, after: unknown, version: number) {
  const text = describeChange(before, after);
  if (!text) return false;
  const stored = ({ 'company-details': 'company', 'company-logo': 'company', 'company-pdf-template': 'company', restore: 'data', retention: 'data' } as Record<string, string>)[section] ?? section.replace('-', '_');
  await client.query(`INSERT INTO app.settings_history (company_id, section, before, after, changed_by, version) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6)`, [who.companyId, stored, JSON.stringify(before), JSON.stringify(after), who.userId, version]);
  await logActivity(client, who, { category: 'settings', module: 'settings', action: `settings.${section.replace('-', '_')}`, entityType: 'settings', summary: `Settings › ${section.replace('-', ' ')}: ${text}`, before, after });
  clearPolicyCache();
  return true;
}

/** Writes one JSON section of company settings if nobody else saved since the page was opened. */
export async function saveSettingsSection(client: PoolClient, who: { companyId: string; userId: string; ip?: string | null }, section: Section, version: number, mutate: (s: SettingsDoc) => void, snapshot: (c: CompanyRow) => unknown) {
  const c = await loadCompany(client, true);
  if (sectionVersion(c.settings, section) !== version) throw new AuditHttpError(409, 'Someone else changed this section. Reload and try again.');
  const before = snapshot(c);
  const next: SettingsDoc = JSON.parse(JSON.stringify(c.settings ?? {}));
  mutate(next);
  next._v = { ...(next._v ?? {}), [section]: version + 1 };
  await client.query(`UPDATE app.companies SET settings = $1::jsonb WHERE id = $2`, [JSON.stringify(next), c.id]);
  const after = snapshot({ ...c, settings: next });
  await recordChange(client, who, section, before, after, version + 1);
  return view({ ...c, settings: next });
}

// ---- Rules read on every request, kept for a short time ----
export interface Policy {
  idleMinutes: number; mfa: 'required_all' | 'required_admins' | 'optional'; allowedIps: string[];
  mfaGraceDays: number; mfaWindowSteps: number; mfaLockoutAttempts: number; mfaLockoutMinutes: number; mfaRecoveryEnabled: boolean;
  /** Name shown in the phone app: the one set in Settings, else the company name */
  mfaIssuer: string;
}
const cache = new Map<string, { at: number; policy: Policy }>();
export function clearPolicyCache() { cache.clear(); }

export async function securityPolicy(companyId: string): Promise<Policy> {
  const hit = cache.get(companyId);
  if (hit && Date.now() - hit.at < 30_000) return hit.policy;
  const policy = await withTenantContext({ companyId, scopeAll: true }, async (client) => {
    const s = view(await loadCompany(client)).security;
    const w = s.web;
    return {
      idleMinutes: w.sessionIdleMinutes, mfa: w.mfa as Policy['mfa'], allowedIps: s.network.allowedIps,
      mfaGraceDays: w.mfaGraceDays, mfaWindowSteps: w.mfaWindowSteps, mfaLockoutAttempts: w.mfaLockoutAttempts, mfaLockoutMinutes: w.mfaLockoutMinutes,
      mfaRecoveryEnabled: w.mfaRecoveryEnabled, mfaIssuer: w.mfaIssuer.trim() || view(await loadCompany(client)).company.name,
    };
  });
  cache.set(companyId, { at: Date.now(), policy });
  return policy;
}

export const getAuditRules = async (client: PoolClient) => view(await loadCompany(client)).audit;
