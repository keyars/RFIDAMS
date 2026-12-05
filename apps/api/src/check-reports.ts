/**
 * Reconciliation: report totals must equal direct counts of the same tables.
 * Exits non-zero if anything disagrees.
 */
import { pool, withTenantContext } from './db.js';
import { loadUserContext } from './middleware/auth.js';
import { summary } from './reports/service.js';
import { DEV_ACCOUNTS } from './seed-dev-auth.js';

const LIVE = `app.assets a WHERE a.company_id = $1 AND a.is_active AND a.status <> 'disposed'`;

/** Report key → the same figure counted straight from the tables. `$1` is the company. */
const CHECKS: Array<{ key: string; sql: string }> = [
  { key: 'asset_register', sql: `SELECT count(*) AS n FROM ${LIVE}` },
  { key: 'assets_by_location', sql: `SELECT count(*) AS n FROM ${LIVE}` },
  { key: 'assets_by_category', sql: `SELECT count(*) AS n FROM ${LIVE}` },
  { key: 'tagging_progress', sql: `SELECT count(*) AS n FROM ${LIVE}` },
  { key: 'untagged_assets', sql: `SELECT count(*) AS n FROM ${LIVE} AND a.tag_state NOT IN ('tagged','verified')` },
  { key: 'missing_assets_aging', sql: `SELECT count(*) AS n FROM app.missing_cases WHERE company_id = $1 AND status IN ('missing','watching','write_off_requested')` },
  { key: 'checkouts_overdue', sql: `SELECT count(*) AS n FROM app.checkouts WHERE company_id = $1 AND checked_in_at IS NULL AND status <> 'lost'` },
];

async function main() {
  const user = (await pool.query<{ id: string; company_id: string }>(`SELECT id, company_id FROM app.users WHERE email = $1`, [DEV_ACCOUNTS[0].email])).rows[0];
  if (!user) throw new Error('Company Admin dev account not found. Run seed:dev-auth first.');
  const auth = await loadUserContext(user.company_id, user.id);
  if (!auth) throw new Error('Company Admin dev account is not active.');

  let failed = 0;
  for (const check of CHECKS) {
    const [report, direct] = await withTenantContext({ companyId: user.company_id, userId: user.id, scopeAll: true }, async (client) => {
      const s = await summary(client, auth, check.key, { refresh: '1' });
      const row = (await client.query<{ n: string }>(check.sql, [user.company_id])).rows[0];
      return [s.total, Number(row.n)] as const;
    });
    const ok = report === direct;
    if (!ok) failed++;
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${check.key}: report ${report}, tables ${direct}`);
  }
  console.log(failed ? `${failed} report(s) disagree with the tables.` : 'All report totals agree with the tables.');
  await pool.end();
  process.exit(failed ? 1 : 0);
}

void main();
