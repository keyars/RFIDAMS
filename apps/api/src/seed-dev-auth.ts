/**
 * Local/Dev Web Auth Credential Seeder (NEVER runs in production).
 * Sets real Argon2id password hashes and AES-256-GCM encrypted TOTP secrets
 * on the seeded web accounts so login, 2FA verification, 2FA first-time setup,
 * and handheld-only rejection can be exercised against real PostgreSQL 15.
 */
import { pool } from './db.js';
import { encryptSecret, hashPassword, sha256Hex } from './security/crypto.js';

if (process.env.NODE_ENV === 'production') {
  throw new Error('Refusing to seed dev auth credentials in production.');
}

export const DEV_PASSWORD = process.env.DEV_SEED_PASSWORD || 'Admin@RFID2026!';

/** Handheld PIN for the development users below (never used outside local development). */
export const DEV_PIN = '246810';
export const DEV_HANDHELD_LOGINS = ['sthomas', 'ohaddad', 'rmenon'] as const;

export const DEV_ACCOUNTS = [
  {
    email: 'sara.thomas@company.example',
    role: 'Company Admin',
    mfaEnabled: true,
    totpSecret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
    recoveryCodes: ['4F7K-92QX', 'M2PD-7HCW', 'X9RT-4LBN', 'Q6ZA-8VME', 'T3GJ-5YKU'],
  },
  {
    email: 'omar.haddad@company.example',
    role: 'Branch Manager',
    mfaEnabled: true,
    totpSecret: 'OMARHADDADDEV2FAOMARHADDADDEV2FA',
    recoveryCodes: ['B8NC-1WFP', 'H5ES-6QDR'],
  },
  {
    email: 'leena.george@company.example',
    role: 'Finance',
    mfaEnabled: true,
    totpSecret: 'LEENAGEORGEDEV2FLEENAGEORGEDEV2F',
    recoveryCodes: ['K7VL-3ZAX', 'P2MW-9TGB'],
  },
  {
    email: 'amina.almansoori@company.example',
    role: 'Company Admin (First-time 2FA setup)',
    mfaEnabled: false,
    totpSecret: null,
    recoveryCodes: [],
  },
] as const;

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const compRes = await client.query<{ id: string }>(
      `SELECT id FROM app.companies WHERE code = 'ACME-UAE'`,
    );
    if (!compRes.rows[0]) {
      throw new Error('Company ACME-UAE not found. Run db seed:synthetic first.');
    }
    const companyId = compRes.rows[0].id;
    await client.query(`SELECT set_config('app.company_id', $1, true)`, [companyId]);
    await client.query(`SELECT set_config('app.scope_all', 'true', true)`);

    const pwHash = await hashPassword(DEV_PASSWORD);

    for (const acc of DEV_ACCOUNTS) {
      const secretEnc = acc.totpSecret ? encryptSecret(acc.totpSecret) : null;
      const uRes = await client.query<{ id: string }>(
        `UPDATE app.users
            SET password_hash = $2,
                mfa_enabled = $3,
                mfa_secret_enc = $4,
                mfa_enrolled_at = CASE WHEN $3 THEN COALESCE(mfa_enrolled_at, now()) ELSE NULL END,
                failed_attempts = 0,
                locked_until = NULL,
                status = 'active'
          WHERE company_id = $1 AND email = $5
          RETURNING id`,
        [companyId, pwHash, acc.mfaEnabled, secretEnc, acc.email],
      );
      const userId = uRes.rows[0]?.id;
      if (!userId) {
        console.warn(`Skipped ${acc.email} (user row not found)`);
        continue;
      }

      await client.query(`DELETE FROM app.mfa_recovery_codes WHERE user_id = $1`, [userId]);
      for (const rc of acc.recoveryCodes) {
        await client.query(
          `INSERT INTO app.mfa_recovery_codes (company_id, user_id, code_hash)
           VALUES ($1, $2, $3)`,
          [companyId, userId, sha256Hex(rc)],
        );
      }
    }

    await client.query(`UPDATE app.users SET pin_hash = $2, pin_set_at = now() WHERE company_id = $1 AND login_id = ANY($3::text[])`, [companyId, await hashPassword(DEV_PIN), [...DEV_HANDHELD_LOGINS]]);

    await client.query('COMMIT');
    console.log('Dev auth credentials configured (Argon2id + AES-256-GCM TOTP):');
    for (const acc of DEV_ACCOUNTS) {
      console.log(`  - ${acc.email} (${acc.role}) | MFA: ${acc.mfaEnabled ? 'Enabled' : 'First-time setup required'}`);
    }
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
