import type { PoolClient } from 'pg';

/** One place that turns a numbering rule into a code. Every ID in the system comes from here. */

export type IdKind = 'asset' | 'transfer' | 'print_batch' | 'audit_plan' | 'audit_session' | 'disposal' | 'checkout' | 'maintenance' | 'issue' | 'tagging_job' | 'write_off';

export const PATTERN_HELP = '{seq} or {seq:N} (required), {yyyy}, {yy}, {mm}, {branch}, {company}';

export interface Parts { seq: string; branch?: string | null; company?: string | null; now?: Date }

/** Fills in a pattern. Used for the real number and for the live example on the Settings page. */
export function formatPattern(pattern: string, p: Parts): string {
  const d = p.now ?? new Date();
  return pattern
    .replace(/\{yyyy\}/g, String(d.getUTCFullYear()))
    .replace(/\{yy\}/g, String(d.getUTCFullYear()).slice(-2))
    .replace(/\{mm\}/g, String(d.getUTCMonth() + 1).padStart(2, '0'))
    .replace(/\{branch\}/g, p.branch ?? 'HQ')
    .replace(/\{company\}/g, p.company ?? 'CO')
    .replace(/\{seq(?::(\d+))?\}/, (_m, pad?: string) => (pad ? p.seq.padStart(Number(pad), '0') : p.seq));
}

export function patternProblem(pattern: string): string | null {
  const p = pattern.trim();
  if (!/\{seq(:\d{1,2})?\}/.test(p)) return 'The pattern must contain {seq} or {seq:6}, where the number goes.';
  if ((p.match(/\{seq/g) ?? []).length > 1) return 'Use {seq} only once.';
  const rest = p.replace(/\{(seq(:\d{1,2})?|yyyy|yy|mm|branch|company)\}/g, '');
  if (/[{}]/.test(rest)) return `Only these parts are known: ${PATTERN_HELP}.`;
  if (!/^[A-Za-z0-9{}:._\/-]+$/.test(p)) return 'Use letters, numbers and - . _ / only.';
  if (p.length > 40) return 'Keep the pattern under 40 characters.';
  return null;
}

/**
 * Takes the next number for a kind. A branch's own rule wins over the company rule.
 * The counter returns to 1 when a yearly or monthly period turns. One locked row, so two callers never get the same number.
 */
export async function takeNumber(client: PoolClient, kind: IdKind, fallbackPrefix: string, branchId: string | null = null): Promise<string> {
  const rule = (
    await client.query<{ id: string; pattern: string; next_value: string; reset_period: string; last_reset_at: Date | null; branch_id: string | null }>(
      `SELECT id, pattern, next_value::text, reset_period, last_reset_at, branch_id FROM app.numbering_rules
        WHERE id_kind = $1::app.id_kind AND (branch_id IS NULL OR branch_id = $2::uuid)
        ORDER BY branch_id NULLS LAST LIMIT 1 FOR UPDATE`,
      [kind, branchId],
    )
  ).rows[0];
  if (!rule) return `${fallbackPrefix}${Date.now().toString().slice(-6)}`;

  const now = new Date();
  const last = rule.last_reset_at ? new Date(rule.last_reset_at) : null;
  const turned =
    last !== null &&
    ((rule.reset_period === 'yearly' && last.getUTCFullYear() !== now.getUTCFullYear()) ||
      (rule.reset_period === 'monthly' && (last.getUTCFullYear() !== now.getUTCFullYear() || last.getUTCMonth() !== now.getUTCMonth())));
  const seq = turned ? '1' : rule.next_value;
  await client.query(`UPDATE app.numbering_rules SET next_value = $2::bigint + 1, last_reset_at = CASE WHEN $3 OR last_reset_at IS NULL THEN now() ELSE last_reset_at END WHERE id = $1`, [rule.id, seq, turned]);

  let branch: string | null = null;
  let company: string | null = null;
  if (rule.pattern.includes('{branch}') && branchId) branch = (await client.query<{ code: string }>(`SELECT code FROM app.branches WHERE id = $1`, [branchId])).rows[0]?.code ?? null;
  if (rule.pattern.includes('{company}')) company = (await client.query<{ c: string | null }>(`SELECT COALESCE(short_code, code) AS c FROM app.companies LIMIT 1`)).rows[0]?.c ?? null;
  return formatPattern(rule.pattern, { seq, branch, company, now });
}
