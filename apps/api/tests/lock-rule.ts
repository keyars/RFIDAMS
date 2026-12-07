import { pool } from '../src/db.js';
import { clearPolicyCache } from '../src/lib/settings.js';

/**
 * Sets "lock after N wrong attempts" for the length of a test and returns a function that puts back the value
 * it found. Only that one key is touched, so tests that check the lock rule do not depend on what another test
 * (or a person in the web settings) left behind, and nothing else in the company settings is overwritten.
 */
export async function useLockRule(attempts: number): Promise<() => Promise<void>> {
  const before = (await pool.query<{ v: unknown }>(`SELECT settings #> '{security,web,lockout_attempts}' AS v FROM app.companies LIMIT 1`)).rows[0]?.v ?? null;
  const set = async (v: unknown) => {
    await pool.query(
      v === null
        ? `UPDATE app.companies SET settings = settings #- '{security,web,lockout_attempts}'`
        : `UPDATE app.companies SET settings = jsonb_set(jsonb_set(settings, '{security}', coalesce(settings->'security', '{}'::jsonb)), '{security,web}', coalesce(settings #> '{security,web}', '{}'::jsonb) || jsonb_build_object('lockout_attempts', $1::jsonb))`,
      v === null ? [] : [JSON.stringify(v)],
    );
    clearPolicyCache();
  };
  await set(attempts);
  return () => set(before);
}
