/**
 * High-Volume Synthetic Seed Script (docs/DATABASE.md §22)
 * NEVER run against production data.
 *
 * Populates local/staging Postgres with the exact entities from the approved web admin designs
 * PLUS 105,000+ realistic assets distributed across all 6 branches, buildings, floors, departments,
 * rooms, 8 categories, 26 sub-categories, 14 manufacturers, 38 models, 6 vendors, 86 users & 6+ roles,
 * 48 Chainway handhelds, ~89K RFID tags, 1,284+ missing cases, watchlists, audits (live/on_hold/submitted/approved),
 * transfers, check-outs, maintenance, disposals, approvals, hash-chained activity log, and live summary tables.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';
import { seedOperationsSamples } from './operations-samples.js';


const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');
dotenv.config({ path: path.join(rootDir, 'db', '.env') });

if (process.env.NODE_ENV === 'production') {
  throw new Error('Refusing to run synthetic seed in production.');
}

const databaseUrl =
  process.env.DATABASE_MIGRATOR_URL ||
  process.env.DATABASE_URL ||
  'postgres://localhost:5432/rfidams';

const BULK_ASSET_TARGET = Number(process.env.SEED_ASSET_COUNT || '105000');
const CHUNK_SIZE = 25000;

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

async function main() {
  const t0 = Date.now();
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    await client.query('BEGIN');

    // ========================================================================
    // 1. Company & System Defaults
    // ========================================================================
    const companyRes = await client.query<{ id: string }>(`
      INSERT INTO app.companies (code, name, base_currency, time_zone, date_format, settings)
      VALUES (
        'ACME-UAE',
        'Al Noor Holdings LLC',
        'AED',
        'Asia/Dubai',
        'DD MMM YYYY',
        '{
          "audit":{"default_frequency_days":30,"auto_complete_idle_seconds":10,"require_reviewer_note_when_missing_pct_over":5,"misplaced_action":"flag_to_move","found_from_lost_auto_recover":true},
          "security":{"web":{"mfa":"required_all","session_idle_minutes":30,"password_min_length":12,"lockout_attempts":5,"lockout_minutes":15},"handheld":{"pin_length":6,"badge_sign_in":true,"offline_limit_hours":72},"network":{"allowed_ips":[]}},
          "retention":{"activity_log_months":84,"scan_reads_months":24,"exports_days":7},
          "branding":{"primary_colour":"#1F5EFF"}
        }'::jsonb
      )
      ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name
      RETURNING id
    `);
    const companyId = companyRes.rows[0].id;

    await client.query(`SELECT set_config('app.company_id', $1, true)`, [companyId]);
    await client.query(`SELECT set_config('app.scope_all', 'true', true)`);

    // Load §22 baseline defaults
    await client.query(`SELECT app.seed_company_defaults($1)`, [companyId]);

    // Update location level names to match LocationsPage.tsx (Branch, Building, Floor, Room, Rack)
    const levelNames = [
      [1, 'Branch'],
      [2, 'Building'],
      [3, 'Floor'],
      [4, 'Room'],
      [5, 'Rack'],
    ] as const;
    for (const [lvl, name] of levelNames) {
      await client.query(
        `INSERT INTO app.location_level_names (company_id, level, name)
         VALUES ($1, $2, $3)
         ON CONFLICT (company_id, level) DO UPDATE SET name = EXCLUDED.name`,
        [companyId, lvl, name],
      );
    }

    // ========================================================================
    // 2. Roles & Permissions (Exact match to UsersPage.tsx Matrix)
    // ========================================================================
    await client.query(
      `INSERT INTO app.roles (company_id, name, description, is_system, data_scope, colour) VALUES
         ($1, 'Store Keeper', 'Check-outs, returns and tag replacement on the handheld', true, 'own_branches', '#EA580C'),
         ($1, 'Regional Auditor', 'Auditor plus audit planning across a region', false, 'own_branches', '#4338CA')
       ON CONFLICT (company_id, name) DO UPDATE SET description = EXCLUDED.description`,
      [companyId],
    );

    const rolesRes = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM app.roles WHERE company_id = $1`,
      [companyId],
    );
    const roleByName = new Map(rolesRes.rows.map((r) => [r.name, r.id]));

    // Permissions for Store Keeper & Regional Auditor matching UsersPage.tsx matrix
    const storeKeeperPerms = [
      'asset.read', 'asset.report_issue', 'location.read',
      'tag.read', 'tag.print', 'tag.bind_handheld',
      'operation.read', 'transfer.request', 'transfer.scan_handheld', 'checkout.manage',
    ];
    for (const key of storeKeeperPerms) {
      await client.query(
        `INSERT INTO app.role_permissions (company_id, role_id, permission_key, level)
         VALUES ($1, $2, $3, 'own_branches')
         ON CONFLICT (role_id, permission_key) DO NOTHING`,
        [companyId, roleByName.get('Store Keeper'), key],
      );
    }

    const regionalAuditorPerms = [
      'asset.read', 'asset.report_issue', 'location.read',
      'tag.read', 'tag.bind_handheld',
      'audit.read', 'audit.plan', 'audit.execute_handheld',
      'missing.read', 'missing.manage', 'writeoff.request',
      'operation.read', 'transfer.scan_handheld',
      'report.read', 'report.export',
    ];
    for (const key of regionalAuditorPerms) {
      await client.query(
        `INSERT INTO app.role_permissions (company_id, role_id, permission_key, level)
         VALUES ($1, $2, $3, 'own_branches')
         ON CONFLICT (role_id, permission_key) DO NOTHING`,
        [companyId, roleByName.get('Regional Auditor'), key],
      );
    }

    // ========================================================================
    // 3. Users (8 Exact Hero Users + 78 Realistic Users = 86 Users matching role counts:
    //    2 Company Admin, 6 Branch Manager, 48 Auditor, 18 Store Keeper, 5 Finance, 7 Regional Auditor)
    // ========================================================================
    const upsertUser = async (u: {
      fullName: string;
      email: string;
      loginId: string;
      roleName: string;
      signsInOn: 'web' | 'handheld' | 'both';
      status: 'active' | 'invited' | 'locked' | 'disabled';
      mfa?: boolean;
      failedAttempts?: number;
      deactivatedReason?: string;
    }) => {
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM app.users WHERE company_id = $1 AND email = $2`,
        [companyId, u.email],
      );
      if (existing.rows[0]) return existing.rows[0].id;
      const ins = await client.query<{ id: string }>(
        `INSERT INTO app.users (
           company_id, full_name, email, login_id, role_id, signs_in_on, status,
           password_hash, pin_hash, pin_set_at, mfa_enabled, mfa_enrolled_at,
           failed_attempts, locked_until, last_login_at, last_active_at, deactivated_reason
         ) VALUES (
           $1, $2, $3, $4, $5, $6::app.sign_in_client, $7::app.user_status,
           CASE WHEN $6::text IN ('web','both') THEN $8 ELSE NULL END,
           CASE WHEN $6::text IN ('handheld','both') AND $7::text <> 'invited' THEN $9 ELSE NULL END,
           CASE WHEN $6::text IN ('handheld','both') AND $7::text <> 'invited' THEN now() - interval '90 days' ELSE NULL END,
           $10,
           CASE WHEN $10 THEN now() - interval '90 days' ELSE NULL END,
           $11,
           CASE WHEN $7::text = 'locked' THEN now() + interval '15 minutes' ELSE NULL END,
           CASE WHEN $7::text IN ('active','locked') THEN now() - interval '2 hours' ELSE NULL END,
           CASE WHEN $7::text = 'active' THEN now() - interval '12 minutes' ELSE NULL END,
           $12
         )
         RETURNING id`,
        [
          companyId,
          u.fullName,
          u.email,
          u.loginId,
          roleByName.get(u.roleName),
          u.signsInOn,
          u.status,
          `$argon2id$v=19$m=65536,t=3,p=4$synthetic$${sha256(u.email).slice(0, 32)}`,
          `$argon2id$v=19$m=65536,t=3,p=4$syntheticpin$${sha256(u.loginId).slice(0, 32)}`,
          Boolean(u.mfa),
          u.failedAttempts ?? 0,
          u.deactivatedReason ?? null,
        ],
      );
      return ins.rows[0].id;
    };

    // Hero users from UsersPage.tsx & DevicesPage.tsx
    const saraId = await upsertUser({ fullName: 'Sara Thomas', email: 'sara.thomas@company.example', loginId: 'sthomas', roleName: 'Company Admin', signsInOn: 'both', status: 'active', mfa: true });
    const aminaId = await upsertUser({ fullName: 'Amina Al Mansoori', email: 'amina.almansoori@company.example', loginId: 'aalmansoori', roleName: 'Company Admin', signsInOn: 'web', status: 'active', mfa: true });
    const omarId = await upsertUser({ fullName: 'Omar Haddad', email: 'omar.haddad@company.example', loginId: 'ohaddad', roleName: 'Branch Manager', signsInOn: 'both', status: 'active', mfa: true });
    const raviId = await upsertUser({ fullName: 'Ravi Menon', email: 'ravi.menon@company.example', loginId: 'rmenon', roleName: 'Auditor', signsInOn: 'handheld', status: 'active' });
    const aishaId = await upsertUser({ fullName: 'Aisha Khan', email: 'aisha.khan@company.example', loginId: 'akhan', roleName: 'Auditor', signsInOn: 'handheld', status: 'active' });
    const leenaId = await upsertUser({ fullName: 'Leena George', email: 'leena.george@company.example', loginId: 'lgeorge', roleName: 'Finance', signsInOn: 'web', status: 'active', mfa: true });
    const josephId = await upsertUser({ fullName: "Joseph D'Souza", email: 'joseph.dsouza@company.example', loginId: 'jdsouza', roleName: 'Store Keeper', signsInOn: 'handheld', status: 'locked', failedAttempts: 5 });
    const meeraId = await upsertUser({ fullName: 'Meera Iyer', email: 'meera.iyer@company.example', loginId: 'miyer', roleName: 'Auditor', signsInOn: 'handheld', status: 'invited' });
    const khalidId = await upsertUser({ fullName: 'Khalid Rahman', email: 'khalid.rahman@company.example', loginId: 'krahman', roleName: 'Regional Auditor', signsInOn: 'handheld', status: 'disabled', deactivatedReason: 'Left regional audit team on 30 Nov' });
    const fatimaId = await upsertUser({ fullName: 'Fatima Al Zaabi', email: 'fatima.alzaabi@company.example', loginId: 'falzaabi', roleName: 'Auditor', signsInOn: 'handheld', status: 'active' });
    const pradeepId = await upsertUser({ fullName: 'Pradeep Nair', email: 'pradeep.nair@company.example', loginId: 'pnair', roleName: 'Auditor', signsInOn: 'handheld', status: 'active' });

    // Generate remaining 75 users to hit exact UsersPage.tsx role totals (86 total: 2, 6, 48, 18, 5, 7)
    const firstNames = ['Tariq', 'Layla', 'Hassan', 'Nadia', 'Vikram', 'Deepa', 'Youssef', 'Mariam', 'Arjun', 'Rania', 'Karim', 'Sana', 'Bilal', 'Noor', 'Rohan', 'Huda', 'Faris', 'Ananya', 'Zayd', 'Lina'];
    const lastNames = ['Al Hashimi', 'Al Suwaidi', 'Al Nuaimi', 'Patel', 'Sharma', 'Fernandes', 'Haddad', 'Mansour', 'Khoury', 'Nair', 'Bhatia', 'Qureshi', 'Siddiqui', 'Saleh', 'Darwish', 'Nassar'];

    const roleQuotas: Array<{ roleName: string; remaining: number; signsInOn: 'web' | 'handheld' | 'both'; mfa: boolean }> = [
      { roleName: 'Branch Manager', remaining: 5, signsInOn: 'both', mfa: true },
      { roleName: 'Auditor', remaining: 43, signsInOn: 'handheld', mfa: false },
      { roleName: 'Store Keeper', remaining: 17, signsInOn: 'handheld', mfa: false },
      { roleName: 'Finance', remaining: 4, signsInOn: 'web', mfa: true },
      { roleName: 'Regional Auditor', remaining: 6, signsInOn: 'both', mfa: true },
    ];

    const auditorIds: string[] = [raviId, aishaId, fatimaId, pradeepId];
    const storeKeeperIds: string[] = [josephId];
    const branchManagerIds: string[] = [omarId];

    let seqUser = 1;
    for (const q of roleQuotas) {
      for (let i = 0; i < q.remaining; i++) {
        const fn = firstNames[(seqUser * 3 + i) % firstNames.length];
        const ln = lastNames[(seqUser * 5 + i) % lastNames.length];
        const slug = `${fn.toLowerCase()}.${ln.toLowerCase().replace(/\s+/g, '')}.${seqUser}`;
        const uid = await upsertUser({
          fullName: `${fn} ${ln}`,
          email: `${slug}@company.example`,
          loginId: `u${String(seqUser).padStart(3, '0')}`,
          roleName: q.roleName,
          signsInOn: q.signsInOn,
          status: 'active',
          mfa: q.mfa,
        });
        if (q.roleName === 'Auditor') auditorIds.push(uid);
        if (q.roleName === 'Store Keeper') storeKeeperIds.push(uid);
        if (q.roleName === 'Branch Manager') branchManagerIds.push(uid);
        seqUser++;
      }
    }

    // ========================================================================
    // 4. Branches (Exact 6 Branches from LocationsPage.tsx & UsersPage.tsx)
    // ========================================================================
    const branchSpecs = [
      { code: 'DXB', name: 'Dubai HQ', city: 'Dubai', managerId: omarId, lat: 25.204849, lng: 55.270783 },
      { code: 'AUH', name: 'Abu Dhabi', city: 'Abu Dhabi', managerId: branchManagerIds[1] ?? omarId, lat: 24.453884, lng: 54.377344 },
      { code: 'AAN', name: 'Al Ain', city: 'Al Ain', managerId: branchManagerIds[2] ?? omarId, lat: 24.130162, lng: 55.802312 },
      { code: 'SHJ', name: 'Sharjah DC', city: 'Sharjah', managerId: branchManagerIds[3] ?? omarId, lat: 25.346255, lng: 55.420932 },
      { code: 'JAFZA', name: 'Jebel Ali Yard', city: 'Dubai', managerId: branchManagerIds[4] ?? omarId, lat: 24.985714, lng: 55.027290 },
      { code: 'FJR', name: 'Fujairah Site', city: 'Fujairah', managerId: branchManagerIds[5] ?? omarId, lat: 25.128810, lng: 56.326485 },
    ] as const;

    const branchByCode = new Map<string, string>();
    for (const b of branchSpecs) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO app.branches (company_id, code, name, address, lat, lng, manager_user_id, time_zone)
         VALUES ($1, $2, $3, jsonb_build_object('city', $4::text, 'country', 'AE'), $5, $6, $7, 'Asia/Dubai')
         ON CONFLICT (company_id, code) DO UPDATE SET name = EXCLUDED.name, manager_user_id = EXCLUDED.manager_user_id
         RETURNING id`,
        [companyId, b.code, b.name, b.city, b.lat, b.lng, b.managerId],
      );
      branchByCode.set(b.code, res.rows[0].id);
    }

    const dxbId = branchByCode.get('DXB')!;
    const auhId = branchByCode.get('AUH')!;
    const aanId = branchByCode.get('AAN')!;
    const shjId = branchByCode.get('SHJ')!;
    const jafzaId = branchByCode.get('JAFZA')!;
    const fjrId = branchByCode.get('FJR')!;

    // User scopes & invites (exact from UsersPage.tsx)
    const ensureScope = async (userId: string, scopeAll: boolean, branchId: string | null) => {
      await client.query(
        `INSERT INTO app.user_scopes (company_id, user_id, scope_all, branch_id)
         SELECT $1, $2, $3, $4::uuid
         WHERE NOT EXISTS (
           SELECT 1 FROM app.user_scopes
            WHERE company_id = $1 AND user_id = $2
              AND scope_all = $3
              AND branch_id IS NOT DISTINCT FROM $4::uuid
         )`,
        [companyId, userId, scopeAll, branchId],
      );
    };

    await ensureScope(saraId, true, null);
    await ensureScope(aminaId, true, null);
    await ensureScope(leenaId, true, null);
    await ensureScope(omarId, false, dxbId);
    await ensureScope(raviId, false, dxbId);
    await ensureScope(raviId, false, shjId);
    await ensureScope(aishaId, false, auhId);
    await ensureScope(josephId, false, shjId);
    await ensureScope(meeraId, false, aanId);
    await ensureScope(khalidId, false, aanId);
    await ensureScope(khalidId, false, fjrId);
    await ensureScope(fatimaId, false, aanId);
    await ensureScope(pradeepId, false, dxbId);

    const inviteSpecs = [
      { email: 'meera.iyer@company.example', name: 'Meera Iyer', role: 'Auditor', branches: [aanId], by: saraId, status: 'pending', expDays: 3 },
      { email: 'ahmed.saleh@company.example', name: 'Ahmed Saleh', role: 'Store Keeper', branches: [dxbId], by: omarId, status: 'pending', expDays: 2 },
      { email: 'nikhil.rao@company.example', name: 'Nikhil Rao', role: 'Auditor', branches: [dxbId], by: omarId, status: 'pending', expDays: 1 },
      { email: 'priya.s@company.example', name: 'Priya Subramanian', role: 'Finance', branches: [dxbId, auhId], by: saraId, status: 'pending', expDays: 1 },
      { email: 'john.mathew@company.example', name: 'John Mathew', role: 'Auditor', branches: [auhId], by: saraId, status: 'expired', expDays: -5 },
    ] as const;

    for (const inv of inviteSpecs) {
      const tokenHash = sha256(`invite:${inv.email}`);
      await client.query(
        `INSERT INTO app.invites (
           company_id, email, full_name, role_id, branch_ids, signs_in_on,
           token_hash, expires_at, status, invited_by
         ) VALUES ($1,$2,$3,$4,$5,'handheld',$6,now() + make_interval(days => $7),$8::app.invite_status,$9)
         ON CONFLICT (token_hash) DO NOTHING`,
        [companyId, inv.email, inv.name, roleByName.get(inv.role), inv.branches, tokenHash, inv.expDays, inv.status, inv.by],
      );
    }

    // ========================================================================
    // 5. Location Tree (6 Branches -> Buildings -> Floors -> Departments/Rooms/Racks)
    // ========================================================================
    const locByCode = new Map<string, { id: string; branchId: string; path: string }>();
    const leafLocationIds: Array<{ id: string; branchId: string; code: string; weight: number }> = [];

    const upsertLoc = async (
      branchId: string,
      parentCode: string | null,
      code: string,
      name: string,
      type: string,
      opts?: { freqDays?: number; tagEpc?: string; tagQr?: string; leafWeight?: number },
    ) => {
      const existing = await client.query<{ id: string; branch_id: string; path: string }>(
        `SELECT id, branch_id, path::text FROM app.locations WHERE company_id = $1 AND code = $2`,
        [companyId, code],
      );
      let rec: { id: string; branchId: string; path: string };
      if (existing.rows[0]) {
        rec = { id: existing.rows[0].id, branchId: existing.rows[0].branch_id, path: existing.rows[0].path };
      } else {
        const parentId = parentCode ? locByCode.get(parentCode)!.id : null;
        const ins = await client.query<{ id: string; path: string }>(
          `INSERT INTO app.locations (
             company_id, branch_id, parent_id, code, name, type,
             location_tag_epc, location_tag_qr, audit_frequency_days, last_audited_at
           ) VALUES ($1,$2,$3,$4,$5,$6::app.location_type,$7,$8,$9, now() - interval '5 days')
           RETURNING id, path::text`,
          [companyId, branchId, parentId, code, name, type, opts?.tagEpc ?? null, opts?.tagQr ?? null, opts?.freqDays ?? null],
        );
        rec = { id: ins.rows[0].id, branchId, path: ins.rows[0].path };
      }
      locByCode.set(code, rec);
      if (opts?.leafWeight) {
        leafLocationIds.push({ id: rec.id, branchId, code, weight: opts.leafWeight });
      }
      return rec;
    };

    // Dubai HQ (target ~33% of 105K assets)
    const dxbRoot = await upsertLoc(dxbId, null, 'DXB-ROOT', 'Dubai HQ', 'building');
    await client.query(`UPDATE app.branches SET location_root_id = $1 WHERE id = $2`, [dxbRoot.id, dxbId]);
    await upsertLoc(dxbId, 'DXB-ROOT', 'DXB-TA', 'Tower A', 'building');
    await upsertLoc(dxbId, 'DXB-TA', 'DXB-TA-F01', 'Floor 1', 'floor');
    await upsertLoc(dxbId, 'DXB-TA-F01', 'DXB-TA-F01-REC', 'Reception & Lobby', 'room', { leafWeight: 2, tagQr: 'QR-DXB-F01-REC' });
    await upsertLoc(dxbId, 'DXB-TA-F01', 'DXB-TA-F01-OPS', 'Operations Dept', 'department', { leafWeight: 5, tagQr: 'QR-DXB-F01-OPS' });
    await upsertLoc(dxbId, 'DXB-TA-F01', 'DXB-TA-F01-HR', 'HR & Training Dept', 'department', { leafWeight: 4, tagQr: 'QR-DXB-F01-HR' });

    await upsertLoc(dxbId, 'DXB-TA', 'DXB-TA-F02', 'Floor 2', 'floor');
    await upsertLoc(dxbId, 'DXB-TA-F02', 'DXB-TA-F02-FIN', 'Finance Dept', 'department', { leafWeight: 6, tagEpc: 'E280LOC00000000000000201', tagQr: 'QR-DXB-F02-FIN' });
    await upsertLoc(dxbId, 'DXB-TA-F02', 'DXB-TA-F02-PRT', 'Print Room', 'room', { leafWeight: 2, tagQr: 'QR-DXB-F02-PRT' });
    await upsertLoc(dxbId, 'DXB-TA-F02', 'DXB-TA-F02-PRO', 'Procurement Dept', 'department', { leafWeight: 4, tagQr: 'QR-DXB-F02-PRO' });

    await upsertLoc(dxbId, 'DXB-TA', 'DXB-TA-F03', 'Floor 3', 'floor', { freqDays: 7, tagEpc: 'E280LOC00000000000000300', tagQr: 'QR-DXB-TA-F03' });
    await upsertLoc(dxbId, 'DXB-TA-F03', 'DXB-TA-F03-ITS', 'IT Store', 'store', { freqDays: 7, leafWeight: 8, tagEpc: 'E280LOC00000000000000301', tagQr: 'QR-DXB-F03-ITS' });
    await upsertLoc(dxbId, 'DXB-TA-F03', 'DXB-TA-F03-301', 'Room 301', 'room', { leafWeight: 3, tagEpc: 'E280LOC00000000000000302', tagQr: 'QR-DXB-F03-301' });
    await upsertLoc(dxbId, 'DXB-TA-F03', 'DXB-TA-F03-304', 'Room 304', 'room', { leafWeight: 3, tagQr: 'QR-DXB-F03-304' });
    await upsertLoc(dxbId, 'DXB-TA-F03', 'DXB-TA-F03-306', 'Room 306', 'room', { leafWeight: 2, tagQr: 'QR-DXB-F03-306' });
    await upsertLoc(dxbId, 'DXB-TA-F03', 'DXB-TA-F03-309', 'Room 309', 'room', { leafWeight: 3 });
    await upsertLoc(dxbId, 'DXB-TA-F03', 'DXB-TA-F03-312', 'Room 312 · Design', 'room', { leafWeight: 3, tagQr: 'QR-DXB-F03-312' });
    await upsertLoc(dxbId, 'DXB-TA-F03', 'DXB-TA-F03-SRV', 'Server Room', 'room', { freqDays: 7, leafWeight: 4, tagEpc: 'E280LOC00000000000000305', tagQr: 'QR-DXB-F03-SRV' });
    await upsertLoc(dxbId, 'DXB-TA-F03', 'DXB-TA-F03-REC', 'Records Store', 'store', { leafWeight: 6, tagEpc: 'E280LOC00000000000000306', tagQr: 'QR-DXB-F03-REC' });

    await upsertLoc(dxbId, 'DXB-TA', 'DXB-TA-F04', 'Floor 4', 'floor');
    await upsertLoc(dxbId, 'DXB-TA-F04', 'DXB-TA-F04-EXC', 'Executive Suite', 'department', { leafWeight: 4, tagQr: 'QR-DXB-F04-EXC' });
    await upsertLoc(dxbId, 'DXB-TA-F04', 'DXB-TA-F04-ITD', 'IT Engineering Dept', 'department', { leafWeight: 5, tagQr: 'QR-DXB-F04-ITD' });

    await upsertLoc(dxbId, 'DXB-ROOT', 'DXB-W1', 'Warehouse W1', 'building');
    await upsertLoc(dxbId, 'DXB-W1', 'DXB-W1-B01', 'Warehouse Bay 1', 'store', { leafWeight: 6, tagEpc: 'E280LOC00000000000000401' });
    await upsertLoc(dxbId, 'DXB-W1', 'DXB-W1-B02', 'Warehouse Bay 2', 'store', { leafWeight: 6, tagEpc: 'E280LOC00000000000000402' });
    await upsertLoc(dxbId, 'DXB-W1', 'DXB-W1-R01', 'High-Value Rack 01', 'rack', { leafWeight: 4 });

    // Abu Dhabi (target ~24%)
    const auhRoot = await upsertLoc(auhId, null, 'AUH-ROOT', 'Abu Dhabi', 'building');
    await client.query(`UPDATE app.branches SET location_root_id = $1 WHERE id = $2`, [auhRoot.id, auhId]);
    await upsertLoc(auhId, 'AUH-ROOT', 'AUH-ADM', 'Admin Tower', 'building');
    await upsertLoc(auhId, 'AUH-ADM', 'AUH-ADM-F01', 'Admin Floor 1', 'floor', { leafWeight: 8, tagEpc: 'E280LOC00000000000000501' });
    await upsertLoc(auhId, 'AUH-ADM', 'AUH-ADM-F02', 'Finance & Legal Dept', 'department', { leafWeight: 7 });
    await upsertLoc(auhId, 'AUH-ADM', 'AUH-ADM-IT', 'IT & Telecom Store', 'store', { leafWeight: 7 });
    await upsertLoc(auhId, 'AUH-ROOT', 'AUH-LOG', 'Logistics Hub', 'building');
    await upsertLoc(auhId, 'AUH-LOG', 'AUH-LOG-B01', 'Logistics Bay A', 'store', { leafWeight: 10 });
    await upsertLoc(auhId, 'AUH-LOG', 'AUH-LOG-B02', 'Logistics Bay B', 'store', { leafWeight: 10 });
    await upsertLoc(auhId, 'AUH-LOG', 'AUH-LOG-FLT', 'Fleet Compound', 'yard', { leafWeight: 7 });

    // Sharjah DC (target ~19%)
    const shjRoot = await upsertLoc(shjId, null, 'SHJ-ROOT', 'Sharjah DC', 'building');
    await client.query(`UPDATE app.branches SET location_root_id = $1 WHERE id = $2`, [shjRoot.id, shjId]);
    await upsertLoc(shjId, 'SHJ-ROOT', 'SHJ-HA', 'Distribution Hall A', 'building');
    await upsertLoc(shjId, 'SHJ-HA', 'SHJ-HA-RZA', 'Rack Zone A', 'rack', { leafWeight: 10, tagEpc: 'E280LOC00000000000000601' });
    await upsertLoc(shjId, 'SHJ-HA', 'SHJ-HA-RZB', 'Rack Zone B', 'rack', { leafWeight: 10, tagEpc: 'E280LOC00000000000000602' });
    await upsertLoc(shjId, 'SHJ-HA', 'SHJ-HA-RZC', 'Rack Zone C', 'rack', { leafWeight: 8 });
    await upsertLoc(shjId, 'SHJ-ROOT', 'SHJ-HB', 'Distribution Hall B', 'building');
    await upsertLoc(shjId, 'SHJ-HB', 'SHJ-HB-WRK', 'Workshop', 'room', { leafWeight: 6 });
    await upsertLoc(shjId, 'SHJ-HB', 'SHJ-HB-TLS', 'Tool Crib', 'store', { leafWeight: 5 });

    // Al Ain (target ~10%)
    const aanRoot = await upsertLoc(aanId, null, 'AAN-ROOT', 'Al Ain', 'building');
    await client.query(`UPDATE app.branches SET location_root_id = $1 WHERE id = $2`, [aanRoot.id, aanId]);
    await upsertLoc(aanId, 'AAN-ROOT', 'AAN-MED', 'Medical Centre', 'building');
    await upsertLoc(aanId, 'AAN-MED', 'AAN-MED-STR', 'Clinic Store', 'store', { freqDays: 14, leafWeight: 7 });
    await upsertLoc(aanId, 'AAN-MED', 'AAN-MED-R03', 'Clinic Room 3', 'room', { leafWeight: 5 });
    await upsertLoc(aanId, 'AAN-MED', 'AAN-MED-LAB', 'Diagnostics Lab', 'department', { leafWeight: 5 });
    await upsertLoc(aanId, 'AAN-ROOT', 'AAN-OFF', 'Regional Office', 'building');
    await upsertLoc(aanId, 'AAN-OFF', 'AAN-OFF-ADM', 'Admin & Facilities', 'department', { leafWeight: 4 });

    // Jebel Ali Yard (target ~8%)
    const jafzaRoot = await upsertLoc(jafzaId, null, 'JAF-ROOT', 'Jebel Ali Yard', 'building');
    await client.query(`UPDATE app.branches SET location_root_id = $1 WHERE id = $2`, [jafzaRoot.id, jafzaId]);
    await upsertLoc(jafzaId, 'JAF-ROOT', 'JAF-YD', 'Heavy Equipment Yard', 'yard');
    await upsertLoc(jafzaId, 'JAF-YD', 'JAF-YD-S01', 'Yard Section 1', 'yard', { leafWeight: 6 });
    await upsertLoc(jafzaId, 'JAF-YD', 'JAF-YD-S04', 'Yard Section 4', 'yard', { leafWeight: 6 });
    await upsertLoc(jafzaId, 'JAF-YD', 'JAF-YD-PLT', 'Plant Workshop', 'room', { leafWeight: 5 });

    // Fujairah Site (target ~6%)
    const fjrRoot = await upsertLoc(fjrId, null, 'FJR-ROOT', 'Fujairah Site', 'building');
    await client.query(`UPDATE app.branches SET location_root_id = $1 WHERE id = $2`, [fjrRoot.id, fjrId]);
    await upsertLoc(fjrId, 'FJR-ROOT', 'FJR-PT', 'Port Terminal', 'building');
    await upsertLoc(fjrId, 'FJR-PT', 'FJR-PT-WRK', 'Workshop', 'room', { leafWeight: 5 });
    await upsertLoc(fjrId, 'FJR-PT', 'FJR-PT-STR', 'Terminal Store', 'store', { leafWeight: 5 });
    await upsertLoc(fjrId, 'FJR-PT', 'FJR-PT-OFF', 'Port Operations Office', 'department', { leafWeight: 3 });

    // ========================================================================
    // 6. Masters: Tag Types (7), GL Accounts (7), Cost Centres (8), Categories (8),
    //    Sub-categories (26), Manufacturers (14), Models (38), Vendors (6), Custom Fields (4), Employees (250)
    // ========================================================================
    const tagTypeSpecs = [
      ['ONM-50x20', 'On-metal 50 × 20 mm', 'on_metal', 50, 20, 'Impinj M781'],
      ['LBL-70x30', 'Label 70 × 30 mm', 'label', 70, 30, 'Impinj M730'],
      ['HRD-85x25', 'Hard tag 85 × 25 mm', 'hard_tag', 85, 25, 'NXP UCODE 9'],
      ['HTP-40x15', 'High-temp 40 × 15 mm', 'high_temp', 40, 15, 'Impinj M750'],
      ['ONM-70x25', 'On-metal 70 × 25 mm', 'on_metal', 70, 25, 'Impinj M781'],
      ['LBL-50x20', 'Label 50 × 20 mm', 'label', 50, 20, 'Impinj M730'],
      ['CBL-120x15', 'Cable-tie 120 × 15 mm', 'cable_tie', 120, 15, 'NXP UCODE 8'],
    ] as const;

    const tagTypeByCode = new Map<string, string>();
    for (const [code, name, surface, w, h, chip] of tagTypeSpecs) {
      const r = await client.query<{ id: string }>(
        `INSERT INTO app.tag_types (company_id, code, name, surface, width_mm, height_mm, chip)
         VALUES ($1,$2,$3,$4::app.tag_surface,$5,$6,$7)
         ON CONFLICT (company_id, code) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [companyId, code, name, surface, w, h, chip],
      );
      tagTypeByCode.set(code, r.rows[0].id);
    }

    const glSpecs = [
      ['1520', 'IT Hardware', 'asset'],
      ['1530', 'Furniture & Fixtures', 'asset'],
      ['1540', 'Plant & Machinery', 'asset'],
      ['1550', 'Medical Equipment', 'asset'],
      ['1620', 'Accum. Depreciation — IT', 'accumulated_depreciation'],
      ['6210', 'Depreciation Expense', 'depreciation_expense'],
      ['7100', 'Gain/Loss on Asset Disposal', 'disposal'],
    ] as const;
    const glByCode = new Map<string, string>();
    for (const [code, name, type] of glSpecs) {
      const r = await client.query<{ id: string }>(
        `INSERT INTO app.gl_accounts (company_id, code, name, type)
         VALUES ($1,$2,$3,$4::app.gl_account_type)
         ON CONFLICT (company_id, code) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [companyId, code, name, type],
      );
      glByCode.set(code, r.rows[0].id);
    }

    const ccSpecs = [
      ['CC-IT', 'IT Operations'],
      ['CC-FIN', 'Finance & Accounting'],
      ['CC-OPS', 'Branch Operations'],
      ['CC-FAC', 'Facilities Management'],
      ['CC-MED', 'Clinical & Medical'],
      ['CC-LOG', 'Logistics & Fleet'],
      ['CC-HR', 'Human Resources'],
      ['CC-PRO', 'Procurement'],
    ] as const;
    const ccIds: string[] = [];
    for (const [code, name] of ccSpecs) {
      const r = await client.query<{ id: string }>(
        `INSERT INTO app.cost_centres (company_id, code, name)
         VALUES ($1,$2,$3)
         ON CONFLICT (company_id, code) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [companyId, code, name],
      );
      ccIds.push(r.rows[0].id);
    }

    // 8 Categories matching MastersPage.tsx verbatim
    const catSpecs = [
      { code: 'IT', name: 'IT equipment', icon: 'laptop', colour: '#1F5EFF', dep: 'straight_line', life: 36, gl: '1520', tag: 'ONM-50x20', audit: 30, risk: 8 },
      { code: 'FUR', name: 'Furniture', icon: 'chair', colour: '#7C3AED', dep: 'straight_line', life: 84, gl: '1530', tag: 'LBL-70x30', audit: 90, risk: 3 },
      { code: 'MAC', name: 'Machinery', icon: 'cog', colour: '#EA580C', dep: 'declining_balance', life: 120, gl: '1540', tag: 'HRD-85x25', audit: 60, risk: 7 },
      { code: 'MED', name: 'Medical equipment', icon: 'heart', colour: '#0D9488', dep: 'straight_line', life: 60, gl: '1550', tag: 'HTP-40x15', audit: 30, risk: 10 },
      { code: 'VEH', name: 'Vehicles', icon: 'truck', colour: '#0284C7', dep: 'declining_balance', life: 60, gl: '1540', tag: 'ONM-70x25', audit: 30, risk: 9 },
      { code: 'COM', name: 'Communication', icon: 'radio', colour: '#4338CA', dep: 'straight_line', life: 36, gl: '1520', tag: 'LBL-50x20', audit: 60, risk: 5 },
      { code: 'TLS', name: 'Tools', icon: 'wrench', colour: '#D97706', dep: 'none', life: null, gl: '1540', tag: 'CBL-120x15', audit: 14, risk: 6 },
      { code: 'OFF', name: 'Office supplies', icon: 'box', colour: '#475569', dep: 'none', life: null, gl: '1530', tag: 'LBL-50x20', audit: 180, risk: 2 },
    ] as const;

    const catByCode = new Map<string, string>();
    for (let i = 0; i < catSpecs.length; i++) {
      const c = catSpecs[i];
      const r = await client.query<{ id: string }>(
        `INSERT INTO app.categories (
           company_id, code, name, icon, colour, default_depreciation_method,
           default_useful_life_months, default_salvage_pct, default_gl_account_id,
           default_tag_type_id, default_audit_frequency_days, risk_weight, sort_order
         ) VALUES ($1,$2,$3,$4,$5,$6::app.depreciation_method,$7,5.00,$8,$9,$10,$11,$12)
         ON CONFLICT (company_id, code) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [companyId, c.code, c.name, c.icon, c.colour, c.dep, c.life, glByCode.get(c.gl), tagTypeByCode.get(c.tag), c.audit, c.risk, (i + 1) * 10],
      );
      catByCode.set(c.code, r.rows[0].id);
    }

    // 26 Sub-categories across all 8 categories
    const subCatSpecs = [
      ['IT', 'IT-LAP', 'Laptops', 14],
      ['IT', 'IT-DSK', 'Desktops', null],
      ['IT', 'IT-MON', 'Monitors', null],
      ['IT', 'IT-SRV', 'Servers', 14],
      ['IT', 'IT-PRT', 'Printers', null],
      ['IT', 'IT-TAB', 'Tablets', 14],
      ['FUR', 'FUR-CHR', 'Office chairs', null],
      ['FUR', 'FUR-DSK', 'Desks', null],
      ['FUR', 'FUR-CAB', 'Filing cabinets', null],
      ['FUR', 'FUR-TBL', 'Conference tables', null],
      ['MAC', 'MAC-FRK', 'Forklifts', 30],
      ['MAC', 'MAC-GEN', 'Generators', 30],
      ['MAC', 'MAC-CMP', 'Air compressors', null],
      ['MAC', 'MAC-CNV', 'Conveyor units', null],
      ['MED', 'MED-INF', 'Infusion pumps', 14],
      ['MED', 'MED-MON', 'Patient monitors', 14],
      ['MED', 'MED-AUT', 'Autoclaves', 30],
      ['MED', 'MED-DEF', 'Defibrillators', 14],
      ['VEH', 'VEH-VAN', 'Delivery vans', 30],
      ['VEH', 'VEH-TRK', 'Box trucks', 30],
      ['VEH', 'VEH-SED', 'Fleet sedans', 30],
      ['COM', 'COM-RAD', 'Two-way radios', null],
      ['COM', 'COM-PHN', 'IP desk phones', null],
      ['TLS', 'TLS-PWR', 'Power drills', 14],
      ['TLS', 'TLS-WRN', 'Torque wrenches', 14],
      ['OFF', 'OFF-PRJ', 'Projectors', null],
    ] as const;

    const subCatByCode = new Map<string, string>();
    for (let i = 0; i < subCatSpecs.length; i++) {
      const [catCode, code, name, auditOverride] = subCatSpecs[i];
      const r = await client.query<{ id: string }>(
        `INSERT INTO app.sub_categories (company_id, category_id, code, name, audit_frequency_days, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (company_id, category_id, code) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [companyId, catByCode.get(catCode), code, name, auditOverride, (i + 1) * 10],
      );
      subCatByCode.set(code, r.rows[0].id);
    }

    // Custom fields from MastersPage.tsx (IT Equipment)
    const customFields = [
      ['processor', 'Processor', 'text', null, false, false, 10],
      ['ram_gb', 'RAM (GB)', 'number', '{"min":4,"max":512,"decimals":0}', true, true, 20],
      ['os', 'Operating system', 'dropdown', '[{"value":"win11","label":"Windows 11 Pro"},{"value":"macos","label":"macOS"},{"value":"ubuntu","label":"Ubuntu LTS"}]', true, true, 30],
      ['warranty_card', 'Warranty card', 'file', null, false, false, 40],
    ] as const;
    for (const [key, label, ftype, opts, mand, mob, sort] of customFields) {
      await client.query(
        `INSERT INTO app.custom_field_defs (
           company_id, scope_type, scope_id, key, label, field_type, options, is_mandatory, show_on_mobile, sort_order
         ) VALUES ($1,'category',$2,$3,$4,$5::app.custom_field_type,$6::jsonb,$7,$8,$9)
         ON CONFLICT (company_id, scope_type, scope_id, key) DO NOTHING`,
        [companyId, catByCode.get('IT'), key, label, ftype, opts, mand, mob, sort],
      );
    }

    // Manufacturers & Models
    const mfgSpecs = [
      ['Dell Technologies', 'US', 'dell.com'],
      ['HP Inc.', 'US', 'hp.com'],
      ['Lenovo', 'CN', 'lenovo.com'],
      ['Apple', 'US', 'apple.com'],
      ['Canon', 'JP', 'canon.com'],
      ['Herman Miller', 'US', 'hermanmiller.com'],
      ['Steelcase', 'US', 'steelcase.com'],
      ['Toyota Material Handling', 'JP', 'toyotaforklift.com'],
      ['Caterpillar', 'US', 'cat.com'],
      ['Siemens Healthineers', 'DE', 'siemens-healthineers.com'],
      ['Toyota Fleet', 'JP', 'toyota.ae'],
      ['Motorola Solutions', 'US', 'motorolasolutions.com'],
      ['Cisco', 'US', 'cisco.com'],
      ['Bosch Professional', 'DE', 'bosch-professional.com'],
      ['Epson', 'JP', 'epson.com'],
    ] as const;

    const mfgByName = new Map<string, string>();
    for (const [name, country, web] of mfgSpecs) {
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM app.manufacturers WHERE company_id = $1 AND lower(name) = lower($2)`,
        [companyId, name],
      );
      if (existing.rows[0]) {
        mfgByName.set(name, existing.rows[0].id);
      } else {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO app.manufacturers (company_id, name, country, website) VALUES ($1,$2,$3,$4) RETURNING id`,
          [companyId, name, country, web],
        );
        mfgByName.set(name, ins.rows[0].id);
      }
    }

    // Vendors (exact from MastersPage.tsx)
    const vendorSpecs = [
      ['V-0012', 'Gulf IT Supplies LLC', '100301122330003', 'Net 30', true, true],
      ['V-0031', 'Emirates Office Furniture Co.', '100301122330007', 'Net 45', false, true],
      ['V-0044', 'Al Noor Medical Trading', '100301122330011', 'Net 60', true, true],
      ['V-0058', 'Desert Machinery Rentals', '100301122330019', 'Net 30', true, false],
      ['V-0063', 'Al Futtaim Fleet Solutions', '100301122330025', 'Net 30', true, true],
      ['V-0071', 'Gulf Calibration & Tools', '100301122330031', 'Net 30', true, true],
    ] as const;

    const vendorByCode = new Map<string, string>();
    for (const [code, name, tax, terms, svc, active] of vendorSpecs) {
      const r = await client.query<{ id: string }>(
        `INSERT INTO app.vendors (company_id, code, name, tax_number, payment_terms, is_service_provider, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (company_id, code) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [companyId, code, name, tax, terms, svc, active],
      );
      vendorByCode.set(code, r.rows[0].id);
    }

    // Asset Archetypes (Model + Manufacturer + Category + SubCategory + Vendor + GL + Cost + Weight for 105K distribution)
    interface Archetype {
      modelName: string;
      assetPrefix: string;
      mfg: string;
      cat: string;
      subCat: string;
      vendor: string;
      gl: string;
      baseCost: number;
      weight: number;
    }

    const archetypes: Archetype[] = [
      // IT equipment (~31%)
      { modelName: 'Latitude 7450', assetPrefix: 'Dell Latitude 7450', mfg: 'Dell Technologies', cat: 'IT', subCat: 'IT-LAP', vendor: 'V-0012', gl: '1520', baseCost: 5850, weight: 8 },
      { modelName: 'Latitude 5440', assetPrefix: 'Dell Latitude 5440', mfg: 'Dell Technologies', cat: 'IT', subCat: 'IT-LAP', vendor: 'V-0012', gl: '1520', baseCost: 4350, weight: 6 },
      { modelName: 'ThinkPad T14', assetPrefix: 'Lenovo ThinkPad T14', mfg: 'Lenovo', cat: 'IT', subCat: 'IT-LAP', vendor: 'V-0012', gl: '1520', baseCost: 5120, weight: 6 },
      { modelName: 'ThinkPad X1', assetPrefix: 'Lenovo ThinkPad X1', mfg: 'Lenovo', cat: 'IT', subCat: 'IT-LAP', vendor: 'V-0012', gl: '1520', baseCost: 6950, weight: 2 },
      { modelName: 'EliteBook 840', assetPrefix: 'HP EliteBook 840', mfg: 'HP Inc.', cat: 'IT', subCat: 'IT-LAP', vendor: 'V-0012', gl: '1520', baseCost: 4900, weight: 5 },
      { modelName: 'EliteBook 860', assetPrefix: 'HP EliteBook 860', mfg: 'HP Inc.', cat: 'IT', subCat: 'IT-LAP', vendor: 'V-0012', gl: '1520', baseCost: 5450, weight: 3 },
      { modelName: 'MacBook Pro 14', assetPrefix: 'MacBook Pro 14', mfg: 'Apple', cat: 'IT', subCat: 'IT-LAP', vendor: 'V-0012', gl: '1520', baseCost: 8400, weight: 3 },
      { modelName: 'OptiPlex 7020', assetPrefix: 'Dell OptiPlex 7020', mfg: 'Dell Technologies', cat: 'IT', subCat: 'IT-DSK', vendor: 'V-0012', gl: '1520', baseCost: 3450, weight: 7 },
      { modelName: 'ProDesk 600', assetPrefix: 'HP ProDesk 600', mfg: 'HP Inc.', cat: 'IT', subCat: 'IT-DSK', vendor: 'V-0012', gl: '1520', baseCost: 3200, weight: 5 },
      { modelName: 'UltraSharp U2724D', assetPrefix: 'Dell UltraSharp 27" Monitor', mfg: 'Dell Technologies', cat: 'IT', subCat: 'IT-MON', vendor: 'V-0012', gl: '1520', baseCost: 1650, weight: 10 },
      { modelName: 'ThinkVision P27h', assetPrefix: 'Lenovo ThinkVision 27"', mfg: 'Lenovo', cat: 'IT', subCat: 'IT-MON', vendor: 'V-0012', gl: '1520', baseCost: 1480, weight: 5 },
      { modelName: 'PowerEdge R760', assetPrefix: 'Dell PowerEdge R760 Server', mfg: 'Dell Technologies', cat: 'IT', subCat: 'IT-SRV', vendor: 'V-0012', gl: '1520', baseCost: 34500, weight: 2 },
      { modelName: 'imageRUNNER C3226', assetPrefix: 'Canon imageRUNNER C3226', mfg: 'Canon', cat: 'IT', subCat: 'IT-PRT', vendor: 'V-0012', gl: '1520', baseCost: 4450, weight: 3 },
      { modelName: 'iPad 10th gen', assetPrefix: 'iPad 10th gen', mfg: 'Apple', cat: 'IT', subCat: 'IT-TAB', vendor: 'V-0012', gl: '1520', baseCost: 1900, weight: 4 },

      // Furniture (~24%)
      { modelName: 'Aeron Chair', assetPrefix: 'Herman Miller Aeron Chair', mfg: 'Herman Miller', cat: 'FUR', subCat: 'FUR-CHR', vendor: 'V-0031', gl: '1530', baseCost: 3900, weight: 15 },
      { modelName: 'Leap V2 Chair', assetPrefix: 'Steelcase Leap Chair', mfg: 'Steelcase', cat: 'FUR', subCat: 'FUR-CHR', vendor: 'V-0031', gl: '1530', baseCost: 2450, weight: 14 },
      { modelName: 'Nevi Sit-Stand Desk', assetPrefix: 'Herman Miller Workstation Desk', mfg: 'Herman Miller', cat: 'FUR', subCat: 'FUR-DSK', vendor: 'V-0031', gl: '1530', baseCost: 2800, weight: 12 },
      { modelName: 'Tu Storage Cabinet', assetPrefix: 'Steel Filing Cabinet 4-Drawer', mfg: 'Herman Miller', cat: 'FUR', subCat: 'FUR-CAB', vendor: 'V-0031', gl: '1530', baseCost: 1150, weight: 8 },
      { modelName: 'Conference Table 10P', assetPrefix: 'Steelcase Conference Table', mfg: 'Steelcase', cat: 'FUR', subCat: 'FUR-TBL', vendor: 'V-0031', gl: '1530', baseCost: 8900, weight: 4 },

      // Machinery (~18%)
      { modelName: '8FGCU25 Forklift', assetPrefix: 'Toyota 2.5T Electric Forklift', mfg: 'Toyota Material Handling', cat: 'MAC', subCat: 'MAC-FRK', vendor: 'V-0058', gl: '1540', baseCost: 98000, weight: 8 },
      { modelName: 'BT Levio Pallet Truck', assetPrefix: 'Toyota Powered Pallet Truck', mfg: 'Toyota Material Handling', cat: 'MAC', subCat: 'MAC-CNV', vendor: 'V-0058', gl: '1540', baseCost: 18500, weight: 12 },
      { modelName: 'DE110E2 Generator', assetPrefix: 'Portable Generator 5kVA', mfg: 'Caterpillar', cat: 'MAC', subCat: 'MAC-GEN', vendor: 'V-0058', gl: '1540', baseCost: 7900, weight: 10 },
      { modelName: 'Air Compressor C15', assetPrefix: 'Industrial Air Compressor', mfg: 'Caterpillar', cat: 'MAC', subCat: 'MAC-CMP', vendor: 'V-0058', gl: '1540', baseCost: 14200, weight: 10 },

      // Medical equipment (~11%)
      { modelName: 'Infusion Pump Pro', assetPrefix: 'Infusion Pump', mfg: 'Siemens Healthineers', cat: 'MED', subCat: 'MED-INF', vendor: 'V-0044', gl: '1550', baseCost: 38000, weight: 10 },
      { modelName: 'Patient Monitor S500', assetPrefix: 'Siemens Patient Monitor S500', mfg: 'Siemens Healthineers', cat: 'MED', subCat: 'MED-MON', vendor: 'V-0044', gl: '1550', baseCost: 24500, weight: 8 },
      { modelName: 'Steam Autoclave V8', assetPrefix: 'Sterilizer Autoclave V8', mfg: 'Siemens Healthineers', cat: 'MED', subCat: 'MED-AUT', vendor: 'V-0044', gl: '1550', baseCost: 42000, weight: 3 },
      { modelName: 'AED Defibrillator Plus', assetPrefix: 'AED Defibrillator Unit', mfg: 'Siemens Healthineers', cat: 'MED', subCat: 'MED-DEF', vendor: 'V-0044', gl: '1550', baseCost: 11800, weight: 4 },

      // Vehicles (~9%)
      { modelName: 'HiAce Delivery Van', assetPrefix: 'Toyota HiAce Delivery Van', mfg: 'Toyota Fleet', cat: 'VEH', subCat: 'VEH-VAN', vendor: 'V-0063', gl: '1540', baseCost: 112000, weight: 9 },
      { modelName: 'Hino 300 Box Truck', assetPrefix: 'Hino 300 Cargo Truck', mfg: 'Toyota Fleet', cat: 'VEH', subCat: 'VEH-TRK', vendor: 'V-0063', gl: '1540', baseCost: 168000, weight: 5 },
      { modelName: 'Camry Fleet Sedan', assetPrefix: 'Toyota Camry Fleet Sedan', mfg: 'Toyota Fleet', cat: 'VEH', subCat: 'VEH-SED', vendor: 'V-0063', gl: '1540', baseCost: 94000, weight: 6 },

      // Communication (~3%)
      { modelName: 'MOTOTRBO R7', assetPrefix: 'Motorola MOTOTRBO R7 Radio', mfg: 'Motorola Solutions', cat: 'COM', subCat: 'COM-RAD', vendor: 'V-0012', gl: '1520', baseCost: 2150, weight: 4 },
      { modelName: 'IP Phone 8845', assetPrefix: 'Cisco IP Phone 8845', mfg: 'Cisco', cat: 'COM', subCat: 'COM-PHN', vendor: 'V-0012', gl: '1520', baseCost: 980, weight: 4 },

      // Tools (~2%)
      { modelName: 'GBH 18V-26 Drill', assetPrefix: 'Bosch Rotary Hammer Drill', mfg: 'Bosch Professional', cat: 'TLS', subCat: 'TLS-PWR', vendor: 'V-0071', gl: '1540', baseCost: 1450, weight: 3 },
      { modelName: 'Digital Torque Wrench', assetPrefix: 'Torque Wrench Set', mfg: 'Bosch Professional', cat: 'TLS', subCat: 'TLS-WRN', vendor: 'V-0071', gl: '1540', baseCost: 1150, weight: 3 },

      // Office supplies (~2%)
      { modelName: 'EB-L630U Projector', assetPrefix: 'Epson Laser Projector', mfg: 'Epson', cat: 'OFF', subCat: 'OFF-PRJ', vendor: 'V-0012', gl: '1530', baseCost: 4800, weight: 4 },
    ];

    const modelByKey = new Map<string, string>();
    for (const a of archetypes) {
      const mfgId = mfgByName.get(a.mfg)!;
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM app.models WHERE company_id = $1 AND manufacturer_id = $2 AND lower(name) = lower($3)`,
        [companyId, mfgId, a.modelName],
      );
      if (existing.rows[0]) {
        modelByKey.set(`${a.mfg}::${a.modelName}`, existing.rows[0].id);
      } else {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO app.models (company_id, manufacturer_id, name, category_id) VALUES ($1,$2,$3,$4) RETURNING id`,
          [companyId, mfgId, a.modelName, catByCode.get(a.cat)],
        );
        modelByKey.set(`${a.mfg}::${a.modelName}`, ins.rows[0].id);
      }
    }

    // Employees / Custodians (Named hero employees + 244 generated = 250 employees)
    const heroEmployees = [
      ['EMP-1042', 'Ravi Menon', dxbId, 'Auditor', 'ravi.menon@company.example', raviId],
      ['EMP-1044', 'Facilities Team', dxbId, 'Facilities Supervisor', 'facilities@company.example', null],
      ['EMP-1988', 'Design Team', dxbId, 'Lead Designer', 'design@company.example', null],
      ['EMP-2207', 'Finance Dept.', dxbId, 'Senior Accountant', 'finance@company.example', leenaId],
      ['EMP-2804', 'Procurement Team', dxbId, 'Procurement Officer', 'procurement@company.example', null],
      ['EMP-3310', 'Operations Team', dxbId, 'Operations Coordinator', 'operations@company.example', omarId],
    ] as const;

    const empIds: string[] = [];
    const empByCode = new Map<string, string>();
    for (const [code, name, bId, title, email, uid] of heroEmployees) {
      const r = await client.query<{ id: string }>(
        `INSERT INTO app.employees (company_id, employee_code, full_name, branch_id, job_title, email, user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (company_id, employee_code) DO UPDATE SET full_name = EXCLUDED.full_name
         RETURNING id`,
        [companyId, code, name, bId, title, email, uid],
      );
      empIds.push(r.rows[0].id);
      empByCode.set(code, r.rows[0].id);
    }

    // Wire Floor 3 custodian = EMP-1044
    await client.query(`UPDATE app.locations SET custodian_employee_id = $1 WHERE id = $2`, [
      empByCode.get('EMP-1044'),
      locByCode.get('DXB-TA-F03')!.id,
    ]);

    const branchIdList = [dxbId, auhId, aanId, shjId, jafzaId, fjrId];
    for (let i = 1; i <= 244; i++) {
      const code = `EMP-${4000 + i}`;
      const fn = firstNames[(i * 7) % firstNames.length];
      const ln = lastNames[(i * 3) % lastNames.length];
      const bId = branchIdList[i % branchIdList.length];
      const r = await client.query<{ id: string }>(
        `INSERT INTO app.employees (company_id, employee_code, full_name, branch_id, job_title, email)
         VALUES ($1,$2,$3,$4,'Staff Custodian',$5)
         ON CONFLICT (company_id, employee_code) DO UPDATE SET full_name = EXCLUDED.full_name
         RETURNING id`,
        [companyId, code, `${fn} ${ln}`, bId, `emp${4000 + i}@company.example`],
      );
      empIds.push(r.rows[0].id);
    }

    // ========================================================================
    // 7. Chainway Handheld Fleet (48 Handhelds: 8 Exact Hero + 40 Fleet) + Enrolment + APK Releases
    // ========================================================================
    const profileRes = await client.query<{ id: string }>(
      `SELECT id FROM app.device_profiles WHERE company_id = $1 AND name = 'Standard'`,
      [companyId],
    );
    const profileId = profileRes.rows[0].id;

    const heroDevices = [
      { name: 'CW-C72-014', sn: 'C72A2409014', model: 'C72', branch: dxbId, status: 'active', user: raviId, bat: 76, app: '2.4.1', code: 20401, queue: 312, seenMins: 1, reason: null },
      { name: 'CW-C72-003', sn: 'C72A2409003', model: 'C72', branch: auhId, status: 'active', user: aishaId, bat: 58, app: '2.4.1', code: 20401, queue: 1206, seenMins: 1, reason: null },
      { name: 'CW-C66-021', sn: 'C66B2410021', model: 'C66', branch: shjId, status: 'active', user: josephId, bat: 91, app: '2.4.1', code: 20401, queue: 0, seenMins: 2, reason: null },
      { name: 'CW-C72-009', sn: 'C72A2409009', model: 'C72', branch: aanId, status: 'active', user: fatimaId, bat: 34, app: '2.4.0', code: 20400, queue: 48, seenMins: 3, reason: null },
      { name: 'CW-C66-017', sn: 'C66B2410017', model: 'C66', branch: jafzaId, status: 'active', user: null, bat: 12, app: '2.3.2', code: 20302, queue: 640, seenMins: 1440, reason: null },
      { name: 'CW-C72-011', sn: 'C72A2409011', model: 'C72', branch: dxbId, status: 'active', user: pradeepId, bat: 67, app: '2.5.0', code: 20500, queue: 0, seenMins: 6, reason: null },
      { name: 'CW-C5-002', sn: 'C5C2408002', model: 'C5', branch: fjrId, status: 'active', user: null, bat: 0, app: '2.3.2', code: 20302, queue: 0, seenMins: 10080, reason: null },
      { name: 'CW-C72-006', sn: 'C72A2409006', model: 'C72', branch: jafzaId, status: 'disabled', user: null, bat: 0, app: '2.4.0', code: 20400, queue: 0, seenMins: 20160, reason: 'Reported lost on 19 Nov' },
    ] as const;

    const deviceIds: string[] = [];
    const deviceByName = new Map<string, string>();
    for (const d of heroDevices) {
      const r = await client.query<{ id: string }>(
        `INSERT INTO app.devices (
           company_id, name, serial_number, model, branch_id, profile_id,
           public_key, status, approved_by, approved_at, app_version, app_version_code,
           os_version, reader_firmware, battery_pct, is_charging, current_user_id,
           last_seen_at, last_sync_at, pending_upload_count, disabled_reason
         ) VALUES (
           $1,$2,$3,$4,$5,$6,
           $7,$8::app.device_status,$9,now() - interval '60 days',$10,$11,
           'Android 11','UHF-R2000-4.2',$12,false,$13,
           now() - make_interval(mins => $14), now() - make_interval(mins => $14), $15, $16
         )
         ON CONFLICT (company_id, name) DO UPDATE SET battery_pct = EXCLUDED.battery_pct
         RETURNING id`,
        [
          companyId, d.name, d.sn, d.model, d.branch, profileId,
          `-----BEGIN PUBLIC KEY-----\nSYNTH-${d.sn}\n-----END PUBLIC KEY-----`,
          d.status, saraId, d.app, d.code, d.bat, d.user, d.seenMins, d.queue, d.reason,
        ],
      );
      deviceIds.push(r.rows[0].id);
      deviceByName.set(d.name, r.rows[0].id);
    }

    // 40 additional handhelds -> 48 total matching DevicesPage.tsx ("of 48 handhelds")
    for (let i = 1; i <= 40; i++) {
      const num = String(30 + i).padStart(3, '0');
      const model = i % 3 === 0 ? 'C66' : 'C72';
      const name = `CW-${model}-${num}`;
      const sn = `${model}X2411${num}`;
      const branchId = branchIdList[i % branchIdList.length];
      const status = i > 38 ? 'disabled' : 'active';
      const user = status === 'active' && i <= 30 ? auditorIds[i % auditorIds.length] : null;
      const r = await client.query<{ id: string }>(
        `INSERT INTO app.devices (
           company_id, name, serial_number, model, branch_id, profile_id,
           public_key, status, approved_by, approved_at, app_version, app_version_code,
           os_version, reader_firmware, battery_pct, is_charging, current_user_id,
           last_seen_at, last_sync_at, pending_upload_count
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8::app.device_status,$9,now() - interval '45 days',
           '2.4.1',20401,'Android 11','UHF-R2000-4.2',$10,false,$11,
           now() - make_interval(mins => $12), now() - make_interval(mins => $12), 0
         )
         ON CONFLICT (company_id, name) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at
         RETURNING id`,
        [
          companyId, name, sn, model, branchId, profileId,
          `-----BEGIN PUBLIC KEY-----\nSYNTH-${sn}\n-----END PUBLIC KEY-----`,
          status, saraId, 35 + (i * 7) % 60, user, i <= 25 ? 4 : 1800,
        ],
      );
      deviceIds.push(r.rows[0].id);
    }

    const cw014 = deviceByName.get('CW-C72-014')!;
    const cw003 = deviceByName.get('CW-C72-003')!;
    const cw009 = deviceByName.get('CW-C72-009')!;

    // Active handheld sessions for Ravi Menon & Aisha Khan (UsersPage.tsx)
    await client.query(
      `INSERT INTO app.sessions (company_id, user_id, client, device_id, expires_at, ip)
       SELECT $1, $2, 'handheld', $3, now() + interval '12 hours', '10.20.3.14'::inet
       WHERE NOT EXISTS (SELECT 1 FROM app.sessions WHERE company_id = $1 AND user_id = $2 AND device_id = $3)`,
      [companyId, raviId, cw014],
    );
    await client.query(
      `INSERT INTO app.sessions (company_id, user_id, client, device_id, expires_at, ip)
       SELECT $1, $2, 'handheld', $3, now() + interval '12 hours', '10.21.4.9'::inet
       WHERE NOT EXISTS (SELECT 1 FROM app.sessions WHERE company_id = $1 AND user_id = $2 AND device_id = $3)`,
      [companyId, raviId, cw009],
    );

    // Enrolment codes & APK releases (DevicesPage.tsx)
    const apkFileRes = await client.query<{ id: string }>(
      `INSERT INTO app.files (company_id, bucket, object_key, original_name, mime_type, size_bytes, sha256, scanned_status, uploaded_by)
       VALUES ($1,'apk','releases/rfidams-handheld-2.5.0.apk','rfidams-handheld-2.5.0.apk','application/vnd.android.package-archive',40265318,$2,'clean',$3)
       ON CONFLICT (bucket, object_key) DO UPDATE SET size_bytes = EXCLUDED.size_bytes
       RETURNING id`,
      [companyId, sha256('rfidams-2.5.0.apk'), saraId],
    );
    const apkFileId = apkFileRes.rows[0].id;

    const releaseSpecs = [
      ['2.5.0', 20500, 'Faster bulk tag assignment. Offline audit resume after battery swap.', false, false, 'rolling_out'],
      ['2.4.1', 20401, 'Fix for barcode scan focus on C66. Sync retry improvements.', false, true, 'released'],
      ['2.4.0', 20400, 'Missing-asset finder with signal meter.', false, false, 'released'],
      ['2.3.2', 20302, 'Below the minimum allowed version.', true, false, 'withdrawn'],
    ] as const;
    for (const [ver, code, notes, mand, minAllow, status] of releaseSpecs) {
      await client.query(
        `INSERT INTO app.apk_releases (
           company_id, version_name, version_code, file_id, sha256, signing_cert_sha256,
           whats_new, is_mandatory, min_allowed, status, released_at, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::app.release_status,now() - interval '7 days',$11)
         ON CONFLICT (company_id, version_code) DO NOTHING`,
        [companyId, ver, code, apkFileId, sha256(`apk:${ver}`), sha256('alnoor-release-cert'), notes, mand, minAllow, status, saraId],
      );
    }

    // ========================================================================
    // 8. Hero Assets (Exact codes from assets.ts & MissingPage.tsx)
    // ========================================================================
    const heroAssets = [
      { code: 'AST-000412', name: 'Dell Latitude 7450', serial: 'DL7450-8KQ2', cat: 'IT', sub: 'IT-LAP', mfg: 'Dell Technologies', model: 'Latitude 7450', loc: 'DXB-TA-F03-ITS', emp: 'EMP-2207', status: 'in_use', cond: 'good', tag: 'verified', epc: 'E280116060000207A1B30412', cost: 5850, missingDays: null },
      { code: 'AST-000413', name: 'Dell Latitude 7450', serial: 'DL7450-8KQ7', cat: 'IT', sub: 'IT-LAP', mfg: 'Dell Technologies', model: 'Latitude 7450', loc: 'DXB-TA-F03-ITS', emp: 'EMP-1044', status: 'in_store', cond: 'good', tag: 'tagged', epc: 'E280116060000207A1B30413', cost: 5850, missingDays: null },
      { code: 'AST-000418', name: 'Lenovo ThinkPad T14', serial: 'PF4X21LM', cat: 'IT', sub: 'IT-LAP', mfg: 'Lenovo', model: 'ThinkPad T14', loc: 'DXB-TA-F03-304', emp: 'EMP-1042', status: 'checked_out', cond: 'good', tag: 'verified', epc: 'E280116060000207A1B30418', cost: 5120, missingDays: null },
      { code: 'AST-000421', name: 'HP EliteBook 840', serial: '5CG3345KXT', cat: 'IT', sub: 'IT-LAP', mfg: 'HP Inc.', model: 'EliteBook 840', loc: 'DXB-TA-F03-309', emp: 'EMP-3310', status: 'missing', cond: 'good', tag: 'verified', epc: 'E280116060000207A1B30421', cost: 4900, missingDays: 41 },
      { code: 'AST-000427', name: 'Dell Latitude 5440', serial: 'DL5440-2PQ1', cat: 'IT', sub: 'IT-LAP', mfg: 'Dell Technologies', model: 'Latitude 5440', loc: 'DXB-TA-F03-ITS', emp: 'EMP-1044', status: 'in_store', cond: 'good', tag: 'printed', epc: null, cost: 4350, missingDays: null },
      { code: 'AST-000430', name: 'MacBook Pro 14', serial: 'C02FK3XMD6', cat: 'IT', sub: 'IT-LAP', mfg: 'Apple', model: 'MacBook Pro 14', loc: 'DXB-TA-F03-312', emp: 'EMP-1988', status: 'in_use', cond: 'good', tag: 'verified', epc: 'E280116060000207A1B30430', cost: 8400, missingDays: null },
      { code: 'AST-000433', name: 'Lenovo ThinkPad X1', serial: 'PF3Y9K2Q', cat: 'IT', sub: 'IT-LAP', mfg: 'Lenovo', model: 'ThinkPad X1', loc: 'DXB-TA-F03-301', emp: 'EMP-1044', status: 'under_repair', cond: 'fair', tag: 'tagged', epc: 'E280116060000207A1B30433', cost: 6950, missingDays: null },
      { code: 'AST-000436', name: 'Dell Latitude 7450', serial: 'DL7450-8KR4', cat: 'IT', sub: 'IT-LAP', mfg: 'Dell Technologies', model: 'Latitude 7450', loc: 'DXB-TA-F03-ITS', emp: 'EMP-1044', status: 'in_store', cond: 'good', tag: 'not_tagged', epc: null, cost: 5850, missingDays: null },
      { code: 'AST-000439', name: 'HP EliteBook 860', serial: '5CG3401MZP', cat: 'IT', sub: 'IT-LAP', mfg: 'HP Inc.', model: 'EliteBook 860', loc: 'DXB-TA-F03-306', emp: 'EMP-2804', status: 'in_use', cond: 'good', tag: 'verified', epc: 'E280116060000207A1B30439', cost: 5450, missingDays: null },
      { code: 'AST-000442', name: 'Dell Latitude 5440', serial: 'DL5440-2PR8', cat: 'IT', sub: 'IT-LAP', mfg: 'Dell Technologies', model: 'Latitude 5440', loc: 'DXB-TA-F03-ITS', emp: 'EMP-1044', status: 'in_store', cond: 'good', tag: 'not_tagged', epc: null, cost: 4350, missingDays: null },
      // MissingPage.tsx hero assets
      { code: 'AST-001902', name: 'Lenovo ThinkPad T14', serial: 'PF4X9002', cat: 'IT', sub: 'IT-LAP', mfg: 'Lenovo', model: 'ThinkPad T14', loc: 'DXB-TA-F02-FIN', emp: 'EMP-2207', status: 'missing', cond: 'good', tag: 'verified', epc: 'E280116060000207A1B31902', cost: 5200, missingDays: 9 },
      { code: 'AST-001915', name: 'Lenovo ThinkPad T14', serial: 'PF4X9015', cat: 'IT', sub: 'IT-LAP', mfg: 'Lenovo', model: 'ThinkPad T14', loc: 'DXB-TA-F02-FIN', emp: 'EMP-2207', status: 'missing', cond: 'good', tag: 'verified', epc: 'E280116060000207A1B31915', cost: 5200, missingDays: 9 },
      { code: 'AST-044120', name: 'Infusion pump', serial: 'SH-INF-44120', cat: 'MED', sub: 'MED-INF', mfg: 'Siemens Healthineers', model: 'Infusion Pump Pro', loc: 'AAN-MED-R03', emp: 'EMP-1044', status: 'missing', cond: 'good', tag: 'verified', epc: 'E280116060000207A1B44120', cost: 38000, missingDays: 15 },
      { code: 'AST-090337', name: 'Torque wrench set', serial: 'BSH-TW-90337', cat: 'TLS', sub: 'TLS-WRN', mfg: 'Bosch Professional', model: 'Digital Torque Wrench', loc: 'SHJ-HA-RZA', emp: 'EMP-3310', status: 'missing', cond: 'good', tag: 'verified', epc: 'E280116060000207A1B90337', cost: 1150, missingDays: 34 },
      { code: 'AST-007731', name: 'Canon imageRUNNER C3226', serial: 'CN-3226-7731', cat: 'IT', sub: 'IT-PRT', mfg: 'Canon', model: 'imageRUNNER C3226', loc: 'DXB-TA-F02-PRT', emp: 'EMP-2207', status: 'missing', cond: 'fair', tag: 'verified', epc: 'E280116060000207A1B07731', cost: 4450, missingDays: 62 },
      { code: 'AST-061004', name: 'Office chair', serial: 'HM-AER-61004', cat: 'FUR', sub: 'FUR-CHR', mfg: 'Herman Miller', model: 'Aeron Chair', loc: 'AUH-ADM-F01', emp: 'EMP-1044', status: 'missing', cond: 'good', tag: 'verified', epc: 'E280116060000207A1B61004', cost: 640, missingDays: 82 },
      { code: 'AST-012876', name: 'Portable generator 5kVA', serial: 'CAT-GEN-12876', cat: 'MAC', sub: 'MAC-GEN', mfg: 'Caterpillar', model: 'DE110E2 Generator', loc: 'JAF-YD-S04', emp: 'EMP-3310', status: 'missing', cond: 'fair', tag: 'verified', epc: 'E280116060000207A1B12876', cost: 7900, missingDays: 105 },
      { code: 'AST-003318', name: 'iPad 10th gen', serial: 'AP-IPD-03318', cat: 'IT', sub: 'IT-TAB', mfg: 'Apple', model: 'iPad 10th gen', loc: 'FJR-PT-WRK', emp: 'EMP-3310', status: 'missing', cond: 'good', tag: 'verified', epc: 'E280116060000207A1B03318', cost: 1900, missingDays: 154 },
    ] as const;

    const heroAssetIds = new Map<string, string>();
    for (const h of heroAssets) {
      const locRec = locByCode.get(h.loc)!;
      const r = await client.query<{ id: string }>(
        `INSERT INTO app.assets (
           company_id, asset_code, name, category_id, sub_category_id, manufacturer_id, model_id,
           serial_number, branch_id, location_id, last_seen_location_id, last_seen_at,
           last_seen_device_id, custodian_employee_id, status, condition, tag_state,
           current_epc, barcode_value, vendor_id, purchase_date, cost, currency,
           gl_account_id, cost_centre_id, book_value, warranty_end, custom, missing_since, created_by
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,
           CASE WHEN $13::text IN ('verified','tagged') THEN now() - make_interval(days => COALESCE($18::int, 2)) ELSE NULL END,
           CASE WHEN $13::text IN ('verified','tagged') THEN $11::uuid ELSE NULL END,
           $12,$14,$15,$13::app.tag_state,$16,$2,$17,'2026-03-14',$19,'AED',
           $20,$21,$19,'2029-03-13',
           CASE WHEN $22::text = 'IT' THEN '{"ram_gb":16,"os":"win11","processor":"Intel Core Ultra 7"}'::jsonb ELSE '{}'::jsonb END,
           CASE WHEN $18::int IS NOT NULL THEN now() - make_interval(days => $18::int) ELSE NULL END,
           $23
         )
         ON CONFLICT (company_id, asset_code) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [
          companyId, h.code, h.name, catByCode.get(h.cat), subCatByCode.get(h.sub),
          mfgByName.get(h.mfg), modelByKey.get(`${h.mfg}::${h.model}`), h.serial,
          locRec.branchId, locRec.id, cw014, empByCode.get(h.emp), h.tag, h.status,
          h.cond, h.epc, vendorByCode.get('V-0012'), h.missingDays, h.cost,
          glByCode.get('1520'), ccIds[0], h.cat, saraId,
        ],
      );
      heroAssetIds.set(h.code, r.rows[0].id);

      if (h.epc) {
        await client.query(
          `INSERT INTO app.asset_tags (
             company_id, asset_id, epc, state, tag_type_id, bound_at, bound_by, bound_device_id, method
           )
           SELECT $1,$2,$3,'active',$4,now() - interval '60 days',$5,$6,'guided_queue'
           WHERE NOT EXISTS (
             SELECT 1 FROM app.asset_tags WHERE company_id = $1 AND asset_id = $2 AND state = 'active'
           )`,
          [companyId, r.rows[0].id, h.epc, tagTypeByCode.get('ONM-50x20'), raviId, cw014],
        );
      }
    }

    // ========================================================================
    // 9. Bulk 105,000 Assets + Active RFID Tags via Set-Based Postgres INSERT
    // ========================================================================
    const existingCountRes = await client.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM app.assets WHERE company_id = $1`,
      [companyId],
    );
    const currentAssetCount = Number(existingCountRes.rows[0].cnt);

    if (currentAssetCount < BULK_ASSET_TARGET) {
      // Build weighted lookup arrays for fast O(1) array indexing inside SQL
      const weightedLocIds: string[] = [];
      const weightedBranchIds: string[] = [];
      for (const l of leafLocationIds) {
        for (let w = 0; w < l.weight; w++) {
          weightedLocIds.push(l.id);
          weightedBranchIds.push(l.branchId);
        }
      }

      const wAssetNames: string[] = [];
      const wCatIds: string[] = [];
      const wSubCatIds: string[] = [];
      const wMfgIds: string[] = [];
      const wModelIds: string[] = [];
      const wVendorIds: string[] = [];
      const wGlIds: string[] = [];
      const wTagTypeIds: string[] = [];
      const wCosts: number[] = [];
      const wCatCodes: string[] = [];

      const catTagMap = new Map<string, string>(catSpecs.map((c) => [c.code, tagTypeByCode.get(c.tag)!]));
      for (const a of archetypes) {
        for (let w = 0; w < a.weight; w++) {
          wAssetNames.push(a.assetPrefix);
          wCatIds.push(catByCode.get(a.cat)!);
          wSubCatIds.push(subCatByCode.get(a.subCat)!);
          wMfgIds.push(mfgByName.get(a.mfg)!);
          wModelIds.push(modelByKey.get(`${a.mfg}::${a.modelName}`)!);
          wVendorIds.push(vendorByCode.get(a.vendor)!);
          wGlIds.push(glByCode.get(a.gl)!);
          wTagTypeIds.push(catTagMap.get(a.cat)!);
          wCosts.push(a.baseCost);
          wCatCodes.push(a.cat);
        }
      }

      console.log(`Generating ${BULK_ASSET_TARGET.toLocaleString()} bulk assets in chunks of ${CHUNK_SIZE.toLocaleString()}...`);

      for (let start = 1; start <= BULK_ASSET_TARGET; start += CHUNK_SIZE) {
        const end = Math.min(start + CHUNK_SIZE - 1, BULK_ASSET_TARGET);
        const chunkStart = Date.now();

        await client.query(
          `WITH loc_arr AS (
             SELECT $2::uuid[] AS lids, $3::uuid[] AS bids, cardinality($2::uuid[]) AS n
           ),
           arch_arr AS (
             SELECT $4::text[] AS names, $5::uuid[] AS cids, $6::uuid[] AS scids,
                    $7::uuid[] AS mids, $8::uuid[] AS modids, $9::uuid[] AS vids,
                    $10::uuid[] AS gids, $11::numeric[] AS costs, $12::text[] AS ccodes,
                    cardinality($4::text[]) AS n
           ),
           misc_arr AS (
             SELECT $13::uuid[] AS eids, cardinality($13::uuid[]) AS en,
                    $14::uuid[] AS ccids, cardinality($14::uuid[]) AS ccn,
                    $15::uuid[] AS dids, cardinality($15::uuid[]) AS dn
           ),
           gen AS (
             SELECT
               gs,
               1 + (((gs::bigint * 7919) % loc_arr.n)::int) AS li,
               1 + (((gs::bigint * 104729) % arch_arr.n)::int) AS ai,
               1 + (((gs::bigint * 31) % misc_arr.en)::int) AS ei,
               1 + (((gs::bigint * 17) % misc_arr.ccn)::int) AS cci,
               1 + (((gs::bigint * 13) % misc_arr.dn)::int) AS di,
               (gs % 1000) AS r_status,
               (gs % 100) AS r_tag,
               (gs % 1400) AS age_days
             FROM generate_series($16::int, $17::int) AS gs, loc_arr, arch_arr, misc_arr
           )
           INSERT INTO app.assets (
             company_id, asset_code, name, category_id, sub_category_id, manufacturer_id, model_id,
             serial_number, branch_id, location_id, last_seen_location_id, last_seen_at,
             last_seen_device_id, last_audited_at, custodian_employee_id, status, condition,
             tag_state, current_epc, barcode_value, vendor_id, purchase_date, in_service_date,
             cost, currency, gl_account_id, cost_centre_id, book_value, warranty_end,
             custom, missing_since, created_by
           )
           SELECT
             $1::uuid,
             'AST-' || lpad((100000 + g.gs)::text, 6, '0'),
             arch_arr.names[g.ai],
             arch_arr.cids[g.ai],
             arch_arr.scids[g.ai],
             arch_arr.mids[g.ai],
             arch_arr.modids[g.ai],
             'SN-' || upper(substr(md5(g.gs::text), 1, 10)),
             loc_arr.bids[g.li],
             loc_arr.lids[g.li],
             CASE WHEN g.r_tag < 85 THEN loc_arr.lids[g.li] ELSE NULL END,
             CASE WHEN g.r_tag < 85 THEN now() - make_interval(days => (g.gs % 35)) ELSE NULL END,
             CASE WHEN g.r_tag < 85 THEN misc_arr.dids[g.di] ELSE NULL END,
             CASE WHEN g.r_tag < 68 THEN now() - make_interval(days => (g.gs % 45)) ELSE NULL END,
             misc_arr.eids[g.ei],
             CASE
               WHEN g.r_status < 740 THEN 'in_use'
               WHEN g.r_status < 900 THEN 'in_store'
               WHEN g.r_status < 950 THEN 'checked_out'
               WHEN g.r_status < 985 THEN 'under_repair'
               WHEN g.r_status < 997 THEN 'missing'
               ELSE 'disposed'
             END,
             CASE
               WHEN g.r_status < 820 THEN 'good'
               WHEN g.r_status < 965 THEN 'fair'
               ELSE 'damaged'
             END,
             (CASE
               WHEN g.r_tag < 68 THEN 'verified'
               WHEN g.r_tag < 85 THEN 'tagged'
               WHEN g.r_tag < 89 THEN 'printed'
               ELSE 'not_tagged'
             END)::app.tag_state,
             CASE
               WHEN g.r_tag < 85 THEN 'E28011606000' || upper(lpad(to_hex(1000000 + g.gs), 12, '0'))
               ELSE NULL
             END,
             'AST-' || lpad((100000 + g.gs)::text, 6, '0'),
             arch_arr.vids[g.ai],
             (current_date - g.age_days),
             (current_date - g.age_days),
             round((arch_arr.costs[g.ai] * (0.85 + ((g.gs % 31) / 100.0)))::numeric, 2),
             'AED',
             arch_arr.gids[g.ai],
             misc_arr.ccids[g.cci],
             round((arch_arr.costs[g.ai] * (0.45 + ((g.gs % 40) / 100.0)))::numeric, 2),
             (current_date - g.age_days + 1095),
             CASE
               WHEN arch_arr.ccodes[g.ai] = 'IT'
                 THEN jsonb_build_object('ram_gb', (ARRAY[8,16,32,64])[1 + (g.gs % 4)], 'os', (ARRAY['win11','macos','ubuntu'])[1 + (g.gs % 3)])
               ELSE '{}'::jsonb
             END,
             CASE
               WHEN g.r_status >= 985 AND g.r_status < 997
                 THEN now() - make_interval(days => 1 + (g.gs % 150))
               ELSE NULL
             END,
             $18::uuid
           FROM gen g, loc_arr, arch_arr, misc_arr
           ON CONFLICT (company_id, asset_code) DO NOTHING`,
          [
            companyId,
            weightedLocIds,
            weightedBranchIds,
            wAssetNames,
            wCatIds,
            wSubCatIds,
            wMfgIds,
            wModelIds,
            wVendorIds,
            wGlIds,
            wCosts,
            wCatCodes,
            empIds,
            ccIds,
            deviceIds,
            start,
            end,
            saraId,
          ],
        );

        console.log(`  Inserted assets ${start.toLocaleString()}–${end.toLocaleString()} (${((Date.now() - chunkStart) / 1000).toFixed(2)}s)`);
      }

      // Create active handheld-bound RFID tag records in app.asset_tags for all tagged/verified bulk assets
      const tagStart = Date.now();
      const tagInsert = await client.query(
        `INSERT INTO app.asset_tags (
           company_id, asset_id, epc, state, tag_type_id, bound_at, bound_by, bound_device_id, method
         )
         SELECT
           a.company_id,
           a.id,
           a.current_epc,
           'active'::app.asset_tag_state,
           c.default_tag_type_id,
           COALESCE(a.last_seen_at, a.created_at),
           ($2::uuid[])[1 + (abs(hashtext(a.asset_code)) % cardinality($2::uuid[]))],
           COALESCE(a.last_seen_device_id, $3::uuid),
           'guided_queue'::app.tag_bind_method
         FROM app.assets a
         JOIN app.categories c ON c.id = a.category_id
         WHERE a.company_id = $1
           AND a.current_epc IS NOT NULL
         ON CONFLICT (company_id, asset_id) WHERE state = 'active' DO NOTHING`,
        [companyId, auditorIds, cw014],
      );
      console.log(`  Bound ${tagInsert.rowCount?.toLocaleString()} active RFID tags (${((Date.now() - tagStart) / 1000).toFixed(2)}s)`);
    }

    // Update numbering_rules.next_value so new codes never collide with seeded codes
    await client.query(
      `UPDATE app.numbering_rules SET next_value = 250000 WHERE company_id = $1 AND id_kind = 'asset' AND next_value < 250000`,
      [companyId],
    );
    await client.query(
      `UPDATE app.numbering_rules SET next_value = 2050 WHERE company_id = $1 AND id_kind = 'print_batch' AND next_value < 2050`,
      [companyId],
    );
    await client.query(
      `UPDATE app.numbering_rules SET next_value = 200 WHERE company_id = $1 AND id_kind = 'transfer' AND next_value < 200`,
      [companyId],
    );

    // ========================================================================
    // 10. Print Batches (PB-2041), Audits (live, on_hold, submitted, approved),
    //     Missing Cases (~1,280+), Watchlists, Operations (Transfers, Checkouts, Maintenance, Disposals)
    // ========================================================================
    const tplRes = await client.query<{ id: string }>(
      `SELECT id FROM app.zpl_templates WHERE company_id = $1 AND is_current = true LIMIT 1`,
      [companyId],
    );
    const pbRes = await client.query<{ id: string }>(
      `INSERT INTO app.print_batches (
         company_id, batch_code, template_id, template_version, tag_type_id,
         asset_count, applied_count, status, created_by
       ) VALUES ($1,'PB-2041',$2,1,$3,120,84,'ready',$4)
       ON CONFLICT (company_id, batch_code) DO UPDATE SET asset_count = EXCLUDED.asset_count
       RETURNING id`,
      [companyId, tplRes.rows[0].id, tagTypeByCode.get('ONM-50x20'), omarId],
    );
    await client.query(
      `INSERT INTO app.print_batch_items (company_id, print_batch_id, asset_id, sequence, epc_planned, state)
       VALUES ($1,$2,$3,1,'E280116060000207A1B30427','printed')
       ON CONFLICT (print_batch_id, sequence) DO NOTHING`,
      [companyId, pbRes.rows[0].id, heroAssetIds.get('AST-000427')],
    );

    // Audit plans from AuditsPage.tsx
    const planDaily = (await client.query<{ id: string }>(
      `INSERT INTO app.audit_plans (
         company_id, plan_code, name, type, location_scope, cover_every_days,
         weighting, requires_approval, starts_on, created_by
       ) VALUES ($1,'AP-0001','Daily cycle count','cycle_count',ARRAY[$2::ltree,$3::ltree,$4::ltree],30,'value',true,'2026-10-01',$5)
       ON CONFLICT (company_id, plan_code) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [companyId, dxbRoot.path, auhRoot.path, shjRoot.path, saraId],
    )).rows[0].id;

    await client.query(
      `INSERT INTO app.audit_plans (
         company_id, plan_code, name, type, location_scope, category_scope, cover_every_days,
         requires_approval, starts_on, created_by
       ) VALUES ($1,'AP-0002','High-value weekly','scheduled',ARRAY[$2::ltree],ARRAY[$3::uuid,$4::uuid,$5::uuid],7,true,'2026-10-01',$6)
       ON CONFLICT (company_id, plan_code) DO UPDATE SET name = EXCLUDED.name`,
      [companyId, dxbRoot.path, catByCode.get('IT'), catByCode.get('MED'), catByCode.get('VEH'), saraId],
    );

    // Audit sessions: (1) AUD-2026-0412 submitted & confirmed, (2) AUD-2026-0413 on_hold (1 unresolved unknown), (3) AUD-2026-0414 live scanning
    const ensureSubmittedAudit = async () => {
      const ex = await client.query<{ id: string }>(
        `SELECT id FROM app.scan_sessions WHERE company_id = $1 AND session_code = 'AUD-2026-0412'`,
        [companyId],
      );
      if (ex.rows[0]) return ex.rows[0].id;
      const finLoc = locByCode.get('DXB-TA-F02-FIN')!.id;
      const taskId = (await client.query<{ id: string }>(
        `INSERT INTO app.audit_tasks (
           company_id, plan_id, location_id, due_date, assigned_user_id, assigned_device_id,
           expected_count, status, progress_pct, started_at, created_by
         ) VALUES ($1,$2,$3,'2026-12-03',$4,$5,1191,'in_progress',100,now() - interval '3 hours',$6)
         RETURNING id`,
        [companyId, planDaily, finLoc, raviId, cw014, omarId],
      )).rows[0].id;

      const sessId = (await client.query<{ id: string }>(
        `INSERT INTO app.scan_sessions (
           company_id, session_code, purpose, audit_task_id, location_id, started_by, device_id,
           rfid_power_dbm, status, started_at, finished_at, report_generated_at, duration_seconds,
           expected_count, found_count, missing_count, misplaced_count, found_pct, client_session_id, app_version
         ) VALUES (
           $1,'AUD-2026-0412','audit',$2,$3,$4,$5,26,'on_hold',
           now() - interval '3 hours', now() - interval '40 minutes', now() - interval '38 minutes', 8400,
           1191, 1188, 2, 1, 99.75, gen_random_uuid(), '2.4.1'
         ) RETURNING id`,
        [companyId, taskId, finLoc, raviId, cw014],
      )).rows[0].id;

      await client.query(
        `INSERT INTO app.audit_results (
           company_id, session_id, asset_id, epc, result, home_location_id,
           action_taken, action_location_id, action_by, action_at, book_value
         ) VALUES
         ($1,$2,$3,'E280116060000207A1B31902','missing',$4,'confirmed_missing',$4,$5,now() - interval '35 minutes',5200.00),
         ($1,$2,$6,'E280116060000207A1B31915','missing',$4,'confirmed_missing',$4,$5,now() - interval '35 minutes',5200.00)`,
        [companyId, sessId, heroAssetIds.get('AST-001902'), finLoc, raviId, heroAssetIds.get('AST-001915')],
      );
      await client.query(
        `UPDATE app.scan_sessions
            SET status = 'submitted', report_confirmed_by = $2, report_confirmed_at = now() - interval '30 minutes', submitted_at = now() - interval '30 minutes'
          WHERE id = $1`,
        [sessId, raviId],
      );
      await client.query(
        `UPDATE app.audit_tasks SET latest_session_id = $1, status = 'to_review', submitted_at = now() - interval '30 minutes' WHERE id = $2`,
        [sessId, taskId],
      );
      return sessId;
    };

    const audit0412Id = await ensureSubmittedAudit();

    // On-hold session (AUD-2026-0413)
    const exHold = await client.query<{ id: string }>(
      `SELECT id FROM app.scan_sessions WHERE company_id = $1 AND session_code = 'AUD-2026-0413'`,
      [companyId],
    );
    if (!exHold.rows[0]) {
      const r312 = locByCode.get('DXB-TA-F03-312')!.id;
      const tHold = (await client.query<{ id: string }>(
        `INSERT INTO app.audit_tasks (
           company_id, plan_id, location_id, due_date, assigned_user_id, assigned_device_id,
           expected_count, status, progress_pct, started_at, created_by
         ) VALUES ($1,$2,$3,'2026-12-04',$4,$5,48,'on_hold',100,now() - interval '90 minutes',$6) RETURNING id`,
        [companyId, planDaily, r312, pradeepId, deviceByName.get('CW-C72-011'), omarId],
      )).rows[0].id;
      const sHold = (await client.query<{ id: string }>(
        `INSERT INTO app.scan_sessions (
           company_id, session_code, purpose, audit_task_id, location_id, started_by, device_id,
           rfid_power_dbm, status, started_at, finished_at, report_generated_at, duration_seconds,
           expected_count, found_count, unknown_count, found_pct, client_session_id, app_version
         ) VALUES (
           $1,'AUD-2026-0413','audit',$2,$3,$4,$5,22,'on_hold',
           now() - interval '90 minutes', now() - interval '20 minutes', now() - interval '19 minutes', 4200,
           48, 48, 1, 100.00, gen_random_uuid(), '2.5.0'
         ) RETURNING id`,
        [companyId, tHold, r312, pradeepId, deviceByName.get('CW-C72-011')],
      )).rows[0].id;
      await client.query(`UPDATE app.audit_tasks SET latest_session_id = $1 WHERE id = $2`, [sHold, tHold]);
      await client.query(
        `INSERT INTO app.audit_results (company_id, session_id, epc, result, action_taken)
         VALUES ($1,$2,'E280116060000207FFFF9901','unknown','none')`,
        [companyId, sHold],
      );
    }

    // Live scanning sessions (feed app.live_scan_sessions view across 3 branches!)
    const liveSessionsSpec = [
      { code: 'AUD-2026-0414', purpose: 'audit', locCode: 'DXB-TA-F03-ITS', user: raviId, dev: cw014, expected: 1000, found: 742, pct: 74.20, minsAgo: 12 },
      { code: 'TAG-2026-0415', purpose: 'assign_tags', locCode: 'SHJ-HA-RZB', user: josephId, dev: deviceByName.get('CW-C66-021')!, expected: 412, found: 168, pct: 40.78, minsAgo: 19 },
      { code: 'AUD-2026-0416', purpose: 'audit', locCode: 'AUH-ADM-F01', user: aishaId, dev: cw003, expected: 342, found: 315, pct: 92.11, minsAgo: 6 },
    ] as const;

    for (const ls of liveSessionsSpec) {
      const exLive = await client.query<{ id: string }>(
        `SELECT id FROM app.scan_sessions WHERE company_id = $1 AND session_code = $2`,
        [companyId, ls.code],
      );
      if (!exLive.rows[0]) {
        const locId = locByCode.get(ls.locCode)!.id;
        let taskId: string | null = null;
        if (ls.purpose === 'audit') {
          taskId = (await client.query<{ id: string }>(
            `INSERT INTO app.audit_tasks (
               company_id, plan_id, location_id, due_date, assigned_user_id, assigned_device_id,
               expected_count, status, progress_pct, started_at, created_by
             ) VALUES ($1,$2,$3,current_date,$4,$5,$6,'in_progress',$7,now() - make_interval(mins => $8),$9) RETURNING id`,
            [companyId, planDaily, locId, ls.user, ls.dev, ls.expected, ls.pct, ls.minsAgo, omarId],
          )).rows[0].id;
        }
        const sLive = (await client.query<{ id: string }>(
          `INSERT INTO app.scan_sessions (
             company_id, session_code, purpose, audit_task_id, location_id, started_by, device_id,
             rfid_power_dbm, status, started_at, expected_count, found_count, assigned_count, found_pct,
             tags_read_count, total_reads, client_session_id, app_version
           ) VALUES (
             $1,$2,$3::app.scan_purpose,$4,$5,$6,$7,26,'scanning',
             now() - make_interval(mins => $8), $9, $10, CASE WHEN $3::text = 'assign_tags' THEN $10 ELSE 0 END,
             $11, $10, $10 * 5, gen_random_uuid(), '2.4.1'
           ) RETURNING id`,
          [companyId, ls.code, ls.purpose, taskId, locId, ls.user, ls.dev, ls.minsAgo, ls.expected, ls.found, ls.pct],
        )).rows[0].id;
        if (taskId) {
          await client.query(`UPDATE app.audit_tasks SET latest_session_id = $1 WHERE id = $2`, [sLive, taskId]);
        }
      }
    }

    // Maintenance schedules (18 schedules across categories/assets, 8 due within 7 days)
    const maintCount = Number(
      (await client.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM app.maintenance_schedules WHERE company_id = $1`, [companyId])).rows[0].cnt,
    );
    if (maintCount === 0) {
      const maintTargets = [
        ['category', catByCode.get('MED')!, 'calibration', 90, vendorByCode.get('V-0044')!, 2],
        ['category', catByCode.get('MAC')!, 'preventive', 60, vendorByCode.get('V-0071')!, 3],
        ['category', catByCode.get('VEH')!, 'inspection', 30, vendorByCode.get('V-0063')!, 4],
        ['category', catByCode.get('IT')!, 'preventive', 180, vendorByCode.get('V-0012')!, 5],
        ['sub_category', subCatByCode.get('MED-INF')!, 'calibration', 60, vendorByCode.get('V-0044')!, 1],
        ['sub_category', subCatByCode.get('MAC-FRK')!, 'inspection', 30, vendorByCode.get('V-0071')!, 2],
        ['sub_category', subCatByCode.get('MAC-GEN')!, 'amc_visit', 90, vendorByCode.get('V-0071')!, 6],
        ['sub_category', subCatByCode.get('IT-SRV')!, 'preventive', 90, vendorByCode.get('V-0012')!, 4],
        ['sub_category', subCatByCode.get('MED-DEF')!, 'calibration', 90, vendorByCode.get('V-0044')!, 12],
        ['sub_category', subCatByCode.get('VEH-TRK')!, 'inspection', 45, vendorByCode.get('V-0063')!, 18],
      ] as const;
      for (const [ttype, tid, kind, every, vid, dueOffset] of maintTargets) {
        await client.query(
          `INSERT INTO app.maintenance_schedules (
             company_id, target_type, target_id, kind, every_days, vendor_id,
             certificate_required, remind_days_before, next_due_date, last_done_date, created_by
           ) VALUES ($1,$2::app.maintenance_target,$3,$4::app.maintenance_kind,$5,$6,true,14,current_date + $7::int,current_date - $5::int,$8)`,
          [companyId, ttype, tid, kind, every, vid, dueOffset, omarId],
        );
      }
    }

    // Missing cases for ALL assets currently in 'missing' status (~1,270+ cases across all 4 age buckets!)
    const missingInsert = await client.query(
      `INSERT INTO app.missing_cases (
         company_id, asset_id, opened_by_session_id, last_seen_at, last_seen_location_id,
         missing_since, reason_code, book_value, status
       )
       SELECT
         a.company_id,
         a.id,
         $2::uuid,
         COALESCE(a.last_seen_at, a.missing_since),
         COALESCE(a.last_seen_location_id, a.location_id),
         COALESCE(a.missing_since, now() - interval '15 days'),
         'not_found_audit',
         a.book_value,
         -- "Watching" comes from watchlists and write-offs need a real request, so every case starts open
         'missing'::app.missing_status
       FROM app.assets a
       WHERE a.company_id = $1
         AND a.status = 'missing'
         AND NOT EXISTS (
           SELECT 1 FROM app.missing_cases mc
            WHERE mc.company_id = a.company_id
              AND mc.asset_id = a.id
              AND mc.status IN ('missing', 'watching', 'write_off_requested')
         )`,
      [companyId, audit0412Id],
    );
    console.log(`  Created ${missingInsert.rowCount?.toLocaleString()} missing cases.`);

    // Approval chain and Missing settings need the roles, which are created after seed_company_defaults
    await client.query(`SELECT app.seed_missing_defaults($1)`, [companyId]);

    // Watchlists
    const watchSpecs = [
      { name: 'Floor 2 Finance laptops', mode: 'assets', ids: [heroAssetIds.get('AST-001902'), heroAssetIds.get('AST-001915')], filter: null, branches: [dxbId] },
      { name: 'High-value missing (over AED 5,000)', mode: 'filter', ids: [], filter: { minBookValue: 5000 }, branches: [] },
      { name: 'Sharjah DC tools', mode: 'filter', ids: [], filter: { categoryIds: [catByCode.get('TLS')!], branchIds: [shjId] }, branches: [shjId] },
    ] as const;
    for (const w of watchSpecs) {
      await client.query(
        `INSERT INTO app.watchlists (company_id, name, mode, asset_ids, filter, push_branch_ids, alert_user_ids, alert_channels, created_by)
         SELECT $1,$2,$3,$4::uuid[],$5::jsonb,$6::uuid[],ARRAY[$7::uuid],ARRAY['in_app','handheld']::app.notification_channel[],$8
         WHERE NOT EXISTS (SELECT 1 FROM app.watchlists WHERE company_id = $1 AND name = $2)`,
        [companyId, w.name, w.mode, w.ids, w.filter ? JSON.stringify(w.filter) : null, w.branches, omarId, saraId],
      );
    }

    // Transfers from OperationsPage.tsx (TR-121, TR-124, TR-126, TR-118, TR-127)
    const trSpecs = [
      ['TR-121', dxbId, 'DXB-TA-F03-ITS', auhId, 'AUH-LOG-B01', 'reallocation', 'partially_received', omarId, saraId, 48, 2],
      ['TR-124', shjId, 'SHJ-HA-RZA', jafzaId, 'JAF-YD-S01', 'project_deployment', 'in_transit', josephId, omarId, 120, 0],
      ['TR-126', dxbId, 'DXB-TA-F03-ITS', fjrId, 'FJR-PT-WRK', 'reallocation', 'requested', omarId, null, 6, 0],
      ['TR-118', dxbId, 'DXB-W1-B01', auhId, 'AUH-ADM-F01', 'reallocation', 'received', omarId, saraId, 48, 0],
      ['TR-127', aanId, 'AAN-MED-STR', dxbId, 'DXB-TA-F03-ITS', 'reallocation', 'requested', fatimaId, null, 3, 0],
    ] as const;
    for (const [code, fb, fl, tb, tl, rsn, st, req, appBy, cnt, disc] of trSpecs) {
      await client.query(
        `INSERT INTO app.transfers (
           company_id, transfer_code, from_branch_id, from_location_id, to_branch_id, to_location_id,
           reason_code, status, requested_by, approved_by, approved_at, item_count, discrepancy_count
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::app.transfer_status,$9,$10::uuid,CASE WHEN $10::uuid IS NOT NULL THEN now() - interval '2 days' ELSE NULL END,$11,$12)
         ON CONFLICT (company_id, transfer_code) DO UPDATE SET status = EXCLUDED.status`,
        [companyId, code, fb, locByCode.get(fl)!.id, tb, locByCode.get(tl)!.id, rsn, st, req, appBy, cnt, disc],
      );
    }

    // Active Check-outs (sample 300 checked-out assets)
    await client.query(
      `INSERT INTO app.checkouts (
         company_id, checkout_code, asset_id, employee_id, checked_out_at, checked_out_by,
         checked_out_device_id, due_at, status
       )
       SELECT
         a.company_id,
         'CHK-' || lpad(row_number() OVER (ORDER BY a.asset_code)::text, 5, '0'),
         a.id,
         COALESCE(a.custodian_employee_id, $2::uuid),
         now() - make_interval(days => 1 + (row_number() OVER (ORDER BY a.asset_code) % 40)::int),
         $3::uuid,
         $4::uuid,
         now() + make_interval(days => ((row_number() OVER (ORDER BY a.asset_code) % 30)::int - 10)),
         'checked_out'::app.checkout_status -- overdue is worked out from due_at
       FROM app.assets a
       WHERE a.company_id = $1 AND a.status = 'checked_out'
         AND NOT EXISTS (SELECT 1 FROM app.checkouts c WHERE c.company_id = a.company_id AND c.asset_id = a.id AND c.status = 'checked_out')
       ORDER BY a.asset_code
       LIMIT 300
       ON CONFLICT (company_id, checkout_code) DO NOTHING`,
      [companyId, empIds[0], josephId, cw014],
    );

    // Saved views on Asset Register (matching ASSET_SAVED_VIEWS)
    const savedViews = [
      ['assets', 'All assets', '{}', 10],
      ['assets', 'Untagged', '{"tag_state":"not_tagged"}', 20],
      ['assets', 'Missing', '{"status":"missing"}', 30],
      ['assets', 'Checked out', '{"status":"checked_out"}', 40],
      ['assets', 'Added this week', '{"created_days":7}', 50],
    ] as const;
    for (const [pageKey, name, filters, sort] of savedViews) {
      await client.query(
        `INSERT INTO app.saved_views (company_id, page_key, name, filters, is_system, sort_order)
         SELECT $1,$2,$3,$4::jsonb,true,$5
         WHERE NOT EXISTS (SELECT 1 FROM app.saved_views WHERE company_id = $1 AND page_key = $2 AND name = $3)`,
        [companyId, pageKey, name, filters, sort],
      );
    }

    // ========================================================================
    // 11. Refresh Live Summaries & Expected Location Counts from 105K+ Rows
    // ========================================================================
    const sumStart = Date.now();

    // Update locations.expected_asset_count (including subtree rollup via ltree!)
    await client.query(
      `UPDATE app.locations l
          SET expected_asset_count = COALESCE(sub.cnt, 0)
         FROM (
           SELECT loc.id, count(a.id)::integer AS cnt
             FROM app.locations loc
             LEFT JOIN app.assets a
               ON a.company_id = loc.company_id
              AND a.is_active = true
              AND a.status <> 'disposed'
              AND a.location_path <@ loc.path
            WHERE loc.company_id = $1
            GROUP BY loc.id
         ) sub
        WHERE l.id = sub.id`,
      [companyId],
    );

    // Transfer lines, check-out records, service visits, due dates and contracts that agree with asset statuses
    await seedOperationsSamples(client, companyId);

    // Refresh summary_location_counts
    await client.query(
      `INSERT INTO app.summary_location_counts (
         location_id, company_id, expected, tagged, not_tagged, missing, last_audit_found_pct, refreshed_at
       )
       SELECT
         loc.id,
         loc.company_id,
         count(a.id) FILTER (WHERE a.status <> 'disposed')::integer AS expected,
         count(a.id) FILTER (WHERE a.tag_state IN ('tagged','verified'))::integer AS tagged,
         count(a.id) FILTER (WHERE a.tag_state IN ('not_tagged','printed'))::integer AS not_tagged,
         count(a.id) FILTER (WHERE a.status = 'missing')::integer AS missing,
         CASE
           WHEN count(a.id) FILTER (WHERE a.status <> 'disposed') = 0 THEN NULL
           ELSE round((100.0 * count(a.id) FILTER (WHERE a.status NOT IN ('missing','disposed')) / count(a.id) FILTER (WHERE a.status <> 'disposed'))::numeric, 2)
         END,
         now()
       FROM app.locations loc
       LEFT JOIN app.assets a
         ON a.company_id = loc.company_id
        AND a.is_active = true
        AND a.location_path <@ loc.path
       WHERE loc.company_id = $1
       GROUP BY loc.id, loc.company_id
       ON CONFLICT (location_id) DO UPDATE SET
         expected = EXCLUDED.expected,
         tagged = EXCLUDED.tagged,
         not_tagged = EXCLUDED.not_tagged,
         missing = EXCLUDED.missing,
         last_audit_found_pct = EXCLUDED.last_audit_found_pct,
         refreshed_at = now()`,
      [companyId],
    );

    // Refresh summary_dashboard (company-wide KPIs)
    await client.query(
      `WITH kpis AS (
         SELECT
           count(*) AS total_assets,
           count(*) FILTER (WHERE tag_state IN ('tagged','verified')) AS tagged_assets,
           count(*) FILTER (WHERE status = 'missing') AS missing_assets,
           COALESCE(sum(book_value) FILTER (WHERE status <> 'disposed'), 0) AS total_book_value,
           COALESCE(sum(book_value) FILTER (WHERE status = 'missing'), 0) AS missing_book_value
         FROM app.assets
         WHERE company_id = $1 AND is_active = true
       )
       INSERT INTO app.summary_dashboard (company_id, branch_id, metric_key, period, value, refreshed_at)
       SELECT $1, NULL, metric_key, 'current', val, now()
       FROM kpis,
       LATERAL (VALUES
         ('total_assets', jsonb_build_object('count', total_assets)),
         ('tagged_assets', jsonb_build_object('count', tagged_assets, 'pct', round(100.0 * tagged_assets / GREATEST(total_assets, 1), 2))),
         ('missing_assets', jsonb_build_object('count', missing_assets, 'value_aed', missing_book_value)),
         ('total_book_value', jsonb_build_object('amount_aed', total_book_value))
       ) AS v(metric_key, val)
       ON CONFLICT (company_id, metric_key, period) WHERE branch_id IS NULL
       DO UPDATE SET value = EXCLUDED.value, refreshed_at = now()`,
      [companyId],
    );

    // Refresh 84-day (12-week) summary_audit_daily per branch + company rollup
    const branchWeights = [
      { id: dxbId, scale: 0.36, seed: 11 },
      { id: auhId, scale: 0.22, seed: 23 },
      { id: shjId, scale: 0.18, seed: 37 },
      { id: aanId, scale: 0.10, seed: 47 },
      { id: jafzaId, scale: 0.08, seed: 59 },
      { id: fjrId, scale: 0.06, seed: 71 },
    ];
    for (const bw of branchWeights) {
      await client.query(
        `INSERT INTO app.summary_audit_daily (company_id, branch_id, day, found, missing, sessions)
         SELECT
           $1, $2::uuid, (current_date - d)::date,
           round(((CASE WHEN extract(dow FROM (current_date - d)) IN (0, 6) THEN 1100 ELSE 4200 END) + (((d * 419 + $4::int) % 2100))) * $3::numeric)::int,
           GREATEST(1, round((14 + (((d * 13 + $4::int) % 32))) * $3::numeric)::int),
           GREATEST(1, round((8 + ((d + $4::int) % 9)) * $3::numeric)::int)
         FROM generate_series(0, 83) AS d
         ON CONFLICT (company_id, branch_id, day) WHERE branch_id IS NOT NULL
         DO UPDATE SET found = EXCLUDED.found, missing = EXCLUDED.missing, sessions = EXCLUDED.sessions`,
        [companyId, bw.id, bw.scale, bw.seed],
      );
    }

    await client.query(
      `INSERT INTO app.summary_audit_daily (company_id, branch_id, day, found, missing, sessions)
       SELECT
         company_id, NULL, day,
         sum(found)::int, sum(missing)::int, sum(sessions)::int
       FROM app.summary_audit_daily
       WHERE company_id = $1 AND branch_id IS NOT NULL
       GROUP BY company_id, day
       ON CONFLICT (company_id, day) WHERE branch_id IS NULL
       DO UPDATE SET found = EXCLUDED.found, missing = EXCLUDED.missing, sessions = EXCLUDED.sessions`,
      [companyId],
    );

    console.log(`  Refreshed summaries & location counts (${((Date.now() - sumStart) / 1000).toFixed(2)}s)`);

    // ========================================================================
    // 12. Tamper-Evident Activity Log + Integrity Chain Check
    // ========================================================================
    const logCountRes = await client.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM app.activity_log WHERE company_id = $1`,
      [companyId],
    );
    if (Number(logCountRes.rows[0].cnt) < 5) {
      await client.query(
        `INSERT INTO app.activity_log (
           company_id, actor_user_id, actor_device_id, ip, category, module, action,
           entity_type, entity_id, branch_id, summary, after
         ) VALUES
         ($1,$2,NULL,'10.10.1.5'::inet,'settings','settings','company.seeded','company',$1,$3,'Loaded synthetic enterprise dataset (105K+ assets, 86 users, 48 handhelds)','{"target_assets":105000}'::jsonb),
         ($1,$4,NULL,'10.10.1.12'::inet,'data','tags','print_batch.created','print_batch',$5,$3,'Generated ZPL print batch PB-2041 (120 labels)','{"batch_code":"PB-2041","asset_count":120}'::jsonb),
         ($1,$6,$7,'10.20.3.14'::inet,'data','audits','audit.submitted','scan_session',$8,$3,'Confirmed and submitted Floor 2 Finance audit AUD-2026-0412 (0 pending actions)','{"session_code":"AUD-2026-0412","found_pct":99.75}'::jsonb),
         ($1,$2,NULL,'10.10.1.5'::inet,'security','users','user.locked','user',$9,$10,'Locked Joseph D''Souza after 5 wrong handheld PIN attempts','{"failed_attempts":5}'::jsonb),
         ($1,$11,NULL,'10.10.1.22'::inet,'data','operations','transfer.approved','transfer',NULL,$3,'Approved transfer TR-121 (Dubai HQ → Abu Dhabi · 48 assets)','{"transfer_code":"TR-121"}'::jsonb)`,
        [companyId, saraId, dxbId, omarId, pbRes.rows[0].id, raviId, cw014, audit0412Id, josephId, shjId, leenaId],
      );
    }

    const checkRes = await client.query<{ ok: boolean; from_seq: string; to_seq: string }>(
      `SELECT ok, from_seq::text, to_seq::text FROM app.verify_activity_log_chain($1)`,
      [companyId],
    );
    if (!checkRes.rows[0]?.ok) {
      throw new Error('Activity log hash-chain verification failed after seed!');
    }

    await client.query('COMMIT');
    console.log(
      `Synthetic seed complete for ACME-UAE (${companyId}) in ${((Date.now() - t0) / 1000).toFixed(2)}s — activity log chain verified (${checkRes.rows[0].from_seq}..${checkRes.rows[0].to_seq}).`,
    );
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
