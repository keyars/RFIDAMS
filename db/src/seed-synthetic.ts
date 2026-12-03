/**
 * Synthetic local/staging seed script (docs/DATABASE.md §22)
 * NEVER run against production data.
 * Populates the approved web admin sample entities (Dubai HQ, Abu Dhabi, AST-000412..442,
 * PB-2041, CW-C72-014, AUD-2026-Q4, TR-121, missing cases, watchlists, hash-chained activity log).
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';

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

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

async function main() {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    await client.query('BEGIN');

    // 1. Company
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

    // Set tenant context for this transaction
    await client.query(`SELECT set_config('app.company_id', $1, true)`, [companyId]);
    await client.query(`SELECT set_config('app.scope_all', 'true', true)`);

    // 2. Seed company defaults (§22)
    await client.query(`SELECT app.seed_company_defaults($1)`, [companyId]);

    const rolesRes = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM app.roles WHERE company_id = $1`,
      [companyId],
    );
    const roleByName = new Map(rolesRes.rows.map((r) => [r.name, r.id]));

    // 3. Users
    const upsertUser = async (
      fullName: string,
      email: string,
      loginId: string,
      roleName: string,
      signsInOn: 'web' | 'handheld' | 'both',
    ) => {
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM app.users WHERE company_id = $1 AND email = $2`,
        [companyId, email],
      );
      if (existing.rows[0]) return existing.rows[0].id;
      const ins = await client.query<{ id: string }>(
        `INSERT INTO app.users (
           company_id, full_name, email, login_id, role_id, signs_in_on, status,
           password_hash, pin_hash, mfa_enabled, mfa_enrolled_at
         ) VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$8,true,now())
         RETURNING id`,
        [
          companyId,
          fullName,
          email,
          loginId,
          roleByName.get(roleName),
          signsInOn,
          `$argon2id$v=19$m=65536,t=3,p=4$synthetic$${sha256(email).slice(0, 32)}`,
          `$argon2id$v=19$m=65536,t=3,p=4$syntheticpin$${sha256(loginId).slice(0, 32)}`,
        ],
      );
      return ins.rows[0].id;
    };

    const adminId = await upsertUser('Amina Al Mansoori', 'amina@alnoor.ae', 'amina', 'Company Admin', 'web');
    const raviId = await upsertUser('Ravi Menon', 'ravi.menon@alnoor.ae', 'rmenon', 'Branch Manager', 'both');
    const tariqId = await upsertUser('Tariq Hassan', 'tariq.hassan@alnoor.ae', 'thassan', 'Auditor', 'handheld');
    const financeId = await upsertUser('Nadia Khalil', 'nadia.khalil@alnoor.ae', 'nkhalil', 'Finance', 'web');

    // 4. Branches
    const upsertBranch = async (code: string, name: string, managerId: string) => {
      const res = await client.query<{ id: string }>(
        `INSERT INTO app.branches (company_id, code, name, manager_user_id, time_zone)
         VALUES ($1, $2, $3, $4, 'Asia/Dubai')
         ON CONFLICT (company_id, code) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [companyId, code, name, managerId],
      );
      return res.rows[0].id;
    };

    const dubaiBranchId = await upsertBranch('DXB-HQ', 'Dubai HQ', raviId);
    const abudhabiBranchId = await upsertBranch('AUH-01', 'Abu Dhabi Logistics', raviId);

    // User scopes
    await client.query(
      `INSERT INTO app.user_scopes (company_id, user_id, scope_all)
       SELECT $1, $2, true
       WHERE NOT EXISTS (SELECT 1 FROM app.user_scopes WHERE company_id = $1 AND user_id = $2)`,
      [companyId, adminId],
    );
    await client.query(
      `INSERT INTO app.user_scopes (company_id, user_id, scope_all, branch_id)
       SELECT $1, $2, false, $3
       WHERE NOT EXISTS (SELECT 1 FROM app.user_scopes WHERE company_id = $1 AND user_id = $2 AND branch_id = $3)`,
      [companyId, raviId, dubaiBranchId],
    );

    // 5. Location tree (Dubai HQ -> Tower A -> Floor 3 -> IT Store / Room 304 / Room 309 / Room 312)
    const upsertLocation = async (
      branchId: string,
      parentId: string | null,
      code: string,
      name: string,
      type: string,
      expectedCount = 0,
    ) => {
      const existing = await client.query<{ id: string; path: string }>(
        `SELECT id, path::text FROM app.locations WHERE company_id = $1 AND code = $2`,
        [companyId, code],
      );
      if (existing.rows[0]) return existing.rows[0];
      const res = await client.query<{ id: string; path: string }>(
        `INSERT INTO app.locations (company_id, branch_id, parent_id, code, name, type, expected_asset_count)
         VALUES ($1, $2, $3, $4, $5, $6::app.location_type, $7)
         RETURNING id, path::text`,
        [companyId, branchId, parentId, code, name, type, expectedCount],
      );
      return res.rows[0];
    };

    const locDxbRoot = await upsertLocation(dubaiBranchId, null, 'DXB-TA', 'Dubai HQ · Tower A', 'building', 1200);
    await client.query(`UPDATE app.branches SET location_root_id = $1 WHERE id = $2`, [locDxbRoot.id, dubaiBranchId]);

    const locFloor3 = await upsertLocation(dubaiBranchId, locDxbRoot.id, 'DXB-TA-F03', 'Floor 3', 'floor', 420);
    const locItStore = await upsertLocation(dubaiBranchId, locFloor3.id, 'DXB-TA-F03-ITS', 'IT Store', 'store', 180);
    const locRoom304 = await upsertLocation(dubaiBranchId, locFloor3.id, 'DXB-TA-F03-304', 'Room 304', 'room', 64);
    const locRoom309 = await upsertLocation(dubaiBranchId, locFloor3.id, 'DXB-TA-F03-309', 'Room 309', 'room', 52);
    const locRoom312 = await upsertLocation(dubaiBranchId, locFloor3.id, 'DXB-TA-F03-312', 'Room 312', 'room', 48);

    const locAuhRoot = await upsertLocation(abudhabiBranchId, null, 'AUH-WH1', 'Warehouse 1', 'building', 850);
    await client.query(`UPDATE app.branches SET location_root_id = $1 WHERE id = $2`, [locAuhRoot.id, abudhabiBranchId]);
    const locAuhBay = await upsertLocation(abudhabiBranchId, locAuhRoot.id, 'AUH-WH1-B02', 'Bay 02', 'store', 210);

    // 6. Masters: GL account, cost centre, categories, sub_categories, manufacturers, models, vendors, employees
    const glRes = await client.query<{ id: string }>(
      `INSERT INTO app.gl_accounts (company_id, code, name, type)
       VALUES ($1, '1410-IT', 'IT & Computer Equipment', 'asset')
       ON CONFLICT (company_id, code) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [companyId],
    );
    const glId = glRes.rows[0].id;

    const ccRes = await client.query<{ id: string }>(
      `INSERT INTO app.cost_centres (company_id, code, name)
       VALUES ($1, 'CC-100', 'Corporate IT')
       ON CONFLICT (company_id, code) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [companyId],
    );
    const ccId = ccRes.rows[0].id;

    const tagTypeRes = await client.query<{ id: string }>(
      `SELECT id FROM app.tag_types WHERE company_id = $1 AND code = 'ONM-50x20'`,
      [companyId],
    );
    const onMetalTagTypeId = tagTypeRes.rows[0].id;

    const catRes = await client.query<{ id: string }>(
      `INSERT INTO app.categories (
         company_id, code, name, icon, colour, default_depreciation_method,
         default_useful_life_months, default_salvage_pct, default_gl_account_id,
         default_tag_type_id, default_audit_frequency_days, risk_weight
       ) VALUES ($1, 'IT', 'IT Equipment', 'laptop', '#1F5EFF', 'straight_line', 36, 5.00, $2, $3, 30, 8)
       ON CONFLICT (company_id, code) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [companyId, glId, onMetalTagTypeId],
    );
    const itCatId = catRes.rows[0].id;

    const subCatRes = await client.query<{ id: string }>(
      `INSERT INTO app.sub_categories (company_id, category_id, code, name)
       VALUES ($1, $2, 'LAP', 'Laptops')
       ON CONFLICT (company_id, category_id, code) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [companyId, itCatId],
    );
    const laptopsSubCatId = subCatRes.rows[0].id;

    const upsertMfg = async (name: string) => {
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM app.manufacturers WHERE company_id = $1 AND lower(name) = lower($2)`,
        [companyId, name],
      );
      if (existing.rows[0]) return existing.rows[0].id;
      const r = await client.query<{ id: string }>(
        `INSERT INTO app.manufacturers (company_id, name) VALUES ($1, $2) RETURNING id`,
        [companyId, name],
      );
      return r.rows[0].id;
    };

    const dellId = await upsertMfg('Dell');
    const lenovoId = await upsertMfg('Lenovo');
    const hpId = await upsertMfg('HP');
    const appleId = await upsertMfg('Apple');

    const upsertModel = async (mfgId: string, name: string) => {
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM app.models WHERE company_id = $1 AND manufacturer_id = $2 AND lower(name) = lower($3)`,
        [companyId, mfgId, name],
      );
      if (existing.rows[0]) return existing.rows[0].id;
      const r = await client.query<{ id: string }>(
        `INSERT INTO app.models (company_id, manufacturer_id, name, category_id) VALUES ($1, $2, $3, $4) RETURNING id`,
        [companyId, mfgId, name, itCatId],
      );
      return r.rows[0].id;
    };

    const mLat7450 = await upsertModel(dellId, 'Latitude 7450');
    const mLat5440 = await upsertModel(dellId, 'Latitude 5440');
    const mThinkT14 = await upsertModel(lenovoId, 'ThinkPad T14');
    const mElite840 = await upsertModel(hpId, 'EliteBook 840');
    const mMbp14 = await upsertModel(appleId, 'MacBook Pro 14');

    const vendorRes = await client.query<{ id: string }>(
      `INSERT INTO app.vendors (company_id, code, name, is_service_provider)
       VALUES ($1, 'VND-001', 'Gulf Tech Distributors LLC', true)
       ON CONFLICT (company_id, code) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [companyId],
    );
    const vendorId = vendorRes.rows[0].id;

    const empRes = await client.query<{ id: string }>(
      `INSERT INTO app.employees (company_id, employee_code, full_name, branch_id, job_title, email, user_id)
       VALUES ($1, 'EMP-1042', 'Ravi Menon', $2, 'Branch Manager', 'ravi.menon@alnoor.ae', $3)
       ON CONFLICT (company_id, employee_code) DO UPDATE SET full_name = EXCLUDED.full_name
       RETURNING id`,
      [companyId, dubaiBranchId, raviId],
    );
    const raviEmpId = empRes.rows[0].id;

    // 7. Chainway handheld device CW-C72-014
    const profileRes = await client.query<{ id: string }>(
      `SELECT id FROM app.device_profiles WHERE company_id = $1 AND name = 'Standard'`,
      [companyId],
    );
    const profileId = profileRes.rows[0].id;

    const devRes = await client.query<{ id: string }>(
      `INSERT INTO app.devices (
         company_id, name, serial_number, model, branch_id, profile_id,
         public_key, status, approved_by, approved_at, app_version, app_version_code,
         os_version, reader_firmware, battery_pct, is_charging, current_user_id,
         last_seen_at, last_sync_at, pending_upload_count
       ) VALUES (
         $1, 'CW-C72-014', 'C72-2026-0014', 'C72', $2, $3,
         '-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEsynthetic\n-----END PUBLIC KEY-----',
         'active', $4, now() - interval '30 days', '2.4.1', 20401,
         'Android 11', 'UHF-R2000-4.2', 84, false, $5,
         now() - interval '4 minutes', now() - interval '4 minutes', 0
       )
       ON CONFLICT (company_id, name) DO UPDATE SET last_seen_at = now()
       RETURNING id`,
      [companyId, dubaiBranchId, profileId, adminId, tariqId],
    );
    const deviceId = devRes.rows[0].id;

    // 8. Sample assets matching apps/web/src/mocks/assets.ts
    const sampleAssets = [
      { code: 'AST-000412', name: 'Dell Latitude 7450', serial: 'DL7450-8KQ2', mfg: dellId, model: mLat7450, loc: locItStore.id, status: 'in_use', tagState: 'verified', epc: 'E280116060000207A1B30412', cost: 5850 },
      { code: 'AST-000413', name: 'Dell Latitude 7450', serial: 'DL7450-8KQ7', mfg: dellId, model: mLat7450, loc: locItStore.id, status: 'in_store', tagState: 'tagged', epc: 'E280116060000207A1B30413', cost: 5850 },
      { code: 'AST-000418', name: 'Lenovo ThinkPad T14', serial: 'PF4X21LM', mfg: lenovoId, model: mThinkT14, loc: locRoom304.id, status: 'checked_out', tagState: 'verified', epc: 'E280116060000207A1B30418', cost: 5120 },
      { code: 'AST-000421', name: 'HP EliteBook 840', serial: '5CG3345KXT', mfg: hpId, model: mElite840, loc: locRoom309.id, status: 'missing', tagState: 'verified', epc: 'E280116060000207A1B30421', cost: 4900 },
      { code: 'AST-000427', name: 'Dell Latitude 5440', serial: 'DL5440-2PQ1', mfg: dellId, model: mLat5440, loc: locItStore.id, status: 'in_store', tagState: 'printed', epc: null, cost: 4350 },
      { code: 'AST-000430', name: 'MacBook Pro 14', serial: 'C02FK3XMD6', mfg: appleId, model: mMbp14, loc: locRoom312.id, status: 'in_use', tagState: 'verified', epc: 'E280116060000207A1B30430', cost: 8400 },
      { code: 'AST-000436', name: 'Dell Latitude 7450', serial: 'DL7450-8KR4', mfg: dellId, model: mLat7450, loc: locItStore.id, status: 'in_store', tagState: 'not_tagged', epc: null, cost: 5850 },
    ] as const;

    const assetIds = new Map<string, string>();
    for (const a of sampleAssets) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO app.assets (
           company_id, asset_code, name, category_id, sub_category_id, manufacturer_id, model_id,
           serial_number, branch_id, location_id, last_seen_location_id, last_seen_at,
           last_seen_device_id, custodian_employee_id, status, condition, tag_state,
           current_epc, barcode_value, vendor_id, purchase_date, cost, currency,
           gl_account_id, cost_centre_id, book_value, missing_since, created_by
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,
           CASE WHEN $12 IN ('verified','tagged') THEN now() - interval '2 days' ELSE NULL END,
           CASE WHEN $12 IN ('verified','tagged') THEN $11::uuid ELSE NULL END,
           $13, $14, 'good', $12::app.tag_state,
           $15, $2, $16, '2026-03-14', $17, 'AED',
           $18, $19, $17,
           CASE WHEN $14 = 'missing' THEN now() - interval '41 days' ELSE NULL END,
           $20
         )
         ON CONFLICT (company_id, asset_code) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [
          companyId, a.code, a.name, itCatId, laptopsSubCatId, a.mfg, a.model,
          a.serial, dubaiBranchId, a.loc, deviceId, a.tagState,
          raviEmpId, a.status, a.epc, vendorId, a.cost,
          glId, ccId, adminId,
        ],
      );
      const assetId = res.rows[0].id;
      assetIds.set(a.code, assetId);

      // Active handheld-bound RFID tag for tagged/verified assets
      if (a.epc) {
        await client.query(
          `INSERT INTO app.asset_tags (
             company_id, asset_id, epc, state, tag_type_id, bound_at, bound_by, bound_device_id, method
           )
           SELECT $1, $2, $3, 'active', $4, now() - interval '20 days', $5, $6, 'guided_queue'
           WHERE NOT EXISTS (
             SELECT 1 FROM app.asset_tags WHERE company_id = $1 AND asset_id = $2 AND state = 'active'
           )`,
          [companyId, assetId, a.epc, onMetalTagTypeId, tariqId, deviceId],
        );
      }
    }

    // 9. Print batch PB-2041
    const tplRes = await client.query<{ id: string }>(
      `SELECT id FROM app.zpl_templates WHERE company_id = $1 AND is_current = true LIMIT 1`,
      [companyId],
    );
    const pbRes = await client.query<{ id: string }>(
      `INSERT INTO app.print_batches (
         company_id, batch_code, template_id, template_version, tag_type_id,
         asset_count, applied_count, status, created_by
       ) VALUES ($1, 'PB-2041', $2, 1, $3, 1, 0, 'ready', $4)
       ON CONFLICT (company_id, batch_code) DO UPDATE SET status = EXCLUDED.status
       RETURNING id`,
      [companyId, tplRes.rows[0].id, onMetalTagTypeId, adminId],
    );
    await client.query(
      `INSERT INTO app.print_batch_items (company_id, print_batch_id, asset_id, sequence, epc_planned, state)
       VALUES ($1, $2, $3, 1, 'E280116060000207A1B30427', 'printed')
       ON CONFLICT (print_batch_id, sequence) DO NOTHING`,
      [companyId, pbRes.rows[0].id, assetIds.get('AST-000427')],
    );

    // 10. Audit plan + task + submitted handheld scan session
    const planRes = await client.query<{ id: string }>(
      `INSERT INTO app.audit_plans (
         company_id, plan_code, name, type, location_scope, cover_every_days,
         requires_approval, starts_on, created_by
       ) VALUES ($1, 'AP-0001', 'Q4 Dubai HQ Cycle Count', 'cycle_count', ARRAY[$2::ltree], 30, true, '2026-10-01', $3)
       ON CONFLICT (company_id, plan_code) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [companyId, locDxbRoot.path, adminId],
    );

    const existingSession = await client.query<{ id: string }>(
      `SELECT id FROM app.scan_sessions WHERE company_id = $1 AND session_code = 'AUD-2026-0412'`,
      [companyId],
    );
    let sessionId = existingSession.rows[0]?.id;
    if (!sessionId) {
      const taskRes = await client.query<{ id: string }>(
        `INSERT INTO app.audit_tasks (
           company_id, plan_id, location_id, due_date, assigned_user_id, assigned_device_id,
           expected_count, status, progress_pct, started_at, created_by
         ) VALUES ($1, $2, $3, '2026-12-03', $4, $5, 7, 'in_progress', 100, now() - interval '2 hours', $6)
         RETURNING id`,
        [companyId, planRes.rows[0].id, locFloor3.id, tariqId, deviceId, adminId],
      );

      const sessRes = await client.query<{ id: string }>(
        `INSERT INTO app.scan_sessions (
           company_id, session_code, purpose, audit_task_id, location_id, started_by, device_id,
           rfid_power_dbm, status, started_at, finished_at, report_generated_at, duration_seconds,
           expected_count, found_count, missing_count, found_pct, client_session_id, app_version
         ) VALUES (
           $1, 'AUD-2026-0412', 'audit', $2, $3, $4, $5,
           24, 'on_hold', now() - interval '2 hours', now() - interval '35 minutes', now() - interval '34 minutes', 5100,
           7, 6, 1, 85.71, gen_random_uuid(), '2.4.1'
         )
         RETURNING id`,
        [companyId, taskRes.rows[0].id, locFloor3.id, tariqId, deviceId],
      );
      sessionId = sessRes.rows[0].id;

      // Confirm missing item so pending_action_count = 0, then confirm & submit report
      await client.query(
        `INSERT INTO app.audit_results (
           company_id, session_id, asset_id, epc, result, home_location_id,
           action_taken, action_location_id, action_by, action_at, book_value
         ) VALUES ($1, $2, $3, 'E280116060000207A1B30421', 'missing', $4, 'confirmed_missing', $4, $5, now() - interval '31 minutes', 4900.00)
         ON CONFLICT DO NOTHING`,
        [companyId, sessionId, assetIds.get('AST-000421'), locRoom309.id, tariqId],
      );

      await client.query(
        `UPDATE app.scan_sessions
            SET status = 'submitted',
                report_confirmed_by = $2,
                report_confirmed_at = now() - interval '30 minutes',
                submitted_at = now() - interval '30 minutes'
          WHERE id = $1`,
        [sessionId, tariqId],
      );

      await client.query(
        `UPDATE app.audit_tasks
            SET latest_session_id = $1, status = 'to_review', submitted_at = now() - interval '30 minutes'
          WHERE id = $2`,
        [sessionId, taskRes.rows[0].id],
      );
    } else {
      // Ensure pre-existing AUD-2026-0412 has its missing item confirmed and report confirmed
      await client.query(
        `UPDATE app.audit_results
            SET action_taken = 'confirmed_missing',
                action_location_id = COALESCE(action_location_id, home_location_id),
                action_by = COALESCE(action_by, $2),
                action_at = COALESCE(action_at, now() - interval '31 minutes')
          WHERE session_id = $1 AND result = 'missing' AND action_taken = 'none'`,
        [sessionId, tariqId],
      );
      await client.query(
        `UPDATE app.scan_sessions
            SET status = 'submitted',
                report_generated_at = COALESCE(report_generated_at, now() - interval '34 minutes'),
                report_confirmed_by = COALESCE(report_confirmed_by, $2),
                report_confirmed_at = COALESCE(report_confirmed_at, now() - interval '30 minutes'),
                submitted_at = COALESCE(submitted_at, now() - interval '30 minutes')
          WHERE id = $1`,
        [sessionId, tariqId],
      );
      await client.query(
        `UPDATE app.audit_tasks
            SET status = 'to_review', submitted_at = COALESCE(submitted_at, now() - interval '30 minutes')
          WHERE latest_session_id = $1 AND status = 'on_hold'`,
        [sessionId],
      );
    }

    // 10b. Second session AUD-2026-0413 currently on_hold (1 unresolved unknown tag -> pending_action_count = 1)
    const existingHold = await client.query<{ id: string }>(
      `SELECT id FROM app.scan_sessions WHERE company_id = $1 AND session_code = 'AUD-2026-0413'`,
      [companyId],
    );
    if (!existingHold.rows[0]) {
      const holdTask = await client.query<{ id: string }>(
        `INSERT INTO app.audit_tasks (
           company_id, plan_id, location_id, due_date, assigned_user_id, assigned_device_id,
           expected_count, status, progress_pct, started_at, created_by
         ) VALUES ($1, $2, $3, '2026-12-04', $4, $5, 48, 'on_hold', 100, now() - interval '1 hour', $6)
         RETURNING id`,
        [companyId, planRes.rows[0].id, locRoom312.id, tariqId, deviceId, adminId],
      );
      const holdSess = await client.query<{ id: string }>(
        `INSERT INTO app.scan_sessions (
           company_id, session_code, purpose, audit_task_id, location_id, started_by, device_id,
           rfid_power_dbm, status, started_at, finished_at, report_generated_at, duration_seconds,
           expected_count, found_count, unknown_count, found_pct, client_session_id, app_version
         ) VALUES (
           $1, 'AUD-2026-0413', 'audit', $2, $3, $4, $5,
           22, 'on_hold', now() - interval '1 hour', now() - interval '15 minutes', now() - interval '14 minutes', 2700,
           48, 48, 1, 100.00, gen_random_uuid(), '2.4.1'
         )
         RETURNING id`,
        [companyId, holdTask.rows[0].id, locRoom312.id, tariqId, deviceId],
      );
      await client.query(`UPDATE app.audit_tasks SET latest_session_id = $1 WHERE id = $2`, [
        holdSess.rows[0].id,
        holdTask.rows[0].id,
      ]);
      await client.query(
        `INSERT INTO app.audit_results (company_id, session_id, epc, result, action_taken)
         VALUES ($1, $2, 'E280116060000207FFFF9901', 'unknown', 'none')`,
        [companyId, holdSess.rows[0].id],
      );
    }

    // 11. Missing case & watchlist for AST-000421
    await client.query(
      `INSERT INTO app.missing_cases (
         company_id, asset_id, opened_by_session_id, last_seen_at, last_seen_location_id,
         missing_since, reason_code, book_value, status
       )
       SELECT $1, $2, $3, now() - interval '41 days', $4, now() - interval '41 days', 'not_found_audit', 4900.00, 'watching'
       WHERE NOT EXISTS (
         SELECT 1 FROM app.missing_cases
          WHERE company_id = $1 AND asset_id = $2 AND status IN ('missing', 'watching', 'write_off_requested')
       )`,
      [companyId, assetIds.get('AST-000421'), sessionId, locRoom309.id],
    );

    // 12. Transfer TR-121
    const trRes = await client.query<{ id: string }>(
      `INSERT INTO app.transfers (
         company_id, transfer_code, from_branch_id, from_location_id, to_branch_id, to_location_id,
         reason_code, needed_by, status, requested_by, approved_by, approved_at, item_count
       ) VALUES (
         $1, 'TR-121', $2, $3, $4, $5,
         'reallocation', '2026-12-10', 'in_transit', $6, $7, now() - interval '1 day', 1
       )
       ON CONFLICT (company_id, transfer_code) DO UPDATE SET status = EXCLUDED.status
       RETURNING id`,
      [companyId, dubaiBranchId, locItStore.id, abudhabiBranchId, locAuhBay.id, raviId, adminId],
    );
    await client.query(
      `INSERT INTO app.transfer_items (company_id, transfer_id, asset_id, dispatched, dispatched_at, result)
       VALUES ($1, $2, $3, true, now() - interval '12 hours', 'pending')
       ON CONFLICT (transfer_id, asset_id) DO NOTHING`,
      [companyId, trRes.rows[0].id, assetIds.get('AST-000413')],
    );

    // 13. Activity log entries (hash-chained by trigger) + integrity check
    const logCountRes = await client.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM app.activity_log WHERE company_id = $1`,
      [companyId],
    );
    if (Number(logCountRes.rows[0].cnt) === 0) {
      await client.query(
        `INSERT INTO app.activity_log (
           company_id, actor_user_id, category, module, action, entity_type, entity_id,
           branch_id, summary, after
         ) VALUES
         ($1, $2, 'settings', 'settings', 'company.seeded', 'company', $1, $3, 'Initialised company defaults and synthetic dataset', '{"branches":2}'::jsonb),
         ($1, $4, 'data', 'tags', 'print_batch.created', 'print_batch', $5, $3, 'Generated ZPL print batch PB-2041', '{"batch_code":"PB-2041","asset_count":1}'::jsonb),
         ($1, $6, 'data', 'operations', 'transfer.approved', 'transfer', $7, $3, 'Approved transfer TR-121 (Dubai HQ → Abu Dhabi Logistics)', '{"transfer_code":"TR-121"}'::jsonb)`,
        [companyId, adminId, dubaiBranchId, adminId, pbRes.rows[0].id, financeId, trRes.rows[0].id],
      );
      await client.query(`SELECT app.verify_activity_log_chain($1)`, [companyId]);
    }

    await client.query('COMMIT');
    console.log(`Synthetic seed complete for company ACME-UAE (${companyId}).`);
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
