-- ============================================================================
-- Migration 0016: Monthly partitions (current + 3 months), global seed data,
--                 and company onboarding seed function
-- Reference: docs/DATABASE.md §21, §22, §23 (step 16)
-- ============================================================================

-- 1. Partition management function (creates monthly partitions for all 5 partitioned tables)
CREATE OR REPLACE FUNCTION app.ensure_monthly_partitions(
  p_months_back integer DEFAULT 1,
  p_months_ahead integer DEFAULT 3
) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  v_tables text[] := ARRAY[
    'asset_history',
    'scan_reads',
    'device_telemetry',
    'webhook_deliveries',
    'activity_log'
  ];
  v_tbl text;
  v_offset integer;
  v_month_start date;
  v_month_end date;
  v_part_name text;
  v_created integer := 0;
BEGIN
  FOREACH v_tbl IN ARRAY v_tables
  LOOP
    FOR v_offset IN (-p_months_back)..p_months_ahead
    LOOP
      v_month_start := (date_trunc('month', now() AT TIME ZONE 'UTC')::date + make_interval(months => v_offset))::date;
      v_month_end := (v_month_start + interval '1 month')::date;
      v_part_name := format('%s_%s', v_tbl, to_char(v_month_start, 'YYYY_MM'));

      IF to_regclass(format('app.%I', v_part_name)) IS NULL THEN
        EXECUTE format(
          'CREATE TABLE app.%I PARTITION OF app.%I FOR VALUES FROM (%L) TO (%L);',
          v_part_name,
          v_tbl,
          (v_month_start::text || ' 00:00:00+00')::timestamptz,
          (v_month_end::text || ' 00:00:00+00')::timestamptz
        );

        -- Keep RLS enabled/forced & append-only grants on child partition
        EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY;', v_part_name);
        EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY;', v_part_name);
        EXECUTE format('REVOKE ALL ON app.%I FROM PUBLIC;', v_part_name);
        EXECUTE format('GRANT SELECT, INSERT ON app.%I TO app_api, app_worker;', v_part_name);
        EXECUTE format('GRANT SELECT ON app.%I TO app_readonly;', v_part_name);

        v_created := v_created + 1;
      END IF;
    END LOOP;
  END LOOP;

  RETURN v_created;
END;
$$;

-- Create partitions for last month, current month, and 3 months ahead immediately
SELECT app.ensure_monthly_partitions(1, 3);

-- 2. Global seed: app.permissions (matches packages/shared/permissions.ts)
INSERT INTO app.permissions (key, module, label, supports_scope, needs_second_person) VALUES
  ('asset.read', 'assets', 'View assets', true, false),
  ('asset.create', 'assets', 'Create assets', true, false),
  ('asset.update', 'assets', 'Edit assets', true, false),
  ('asset.import', 'assets', 'Import assets', true, false),
  ('asset.export', 'assets', 'Export assets', true, false),
  ('asset.view_financial', 'assets', 'View financial values', true, false),
  ('asset.report_issue', 'assets', 'Report asset or tag issue', true, false),
  ('asset.resolve_issue', 'assets', 'Resolve asset issues', true, false),

  ('location.read', 'locations', 'View locations', true, false),
  ('location.manage', 'locations', 'Create, edit and move locations', true, false),

  ('master.read', 'masters', 'View master lists', false, false),
  ('master.manage', 'masters', 'Manage master lists and custom fields', false, false),

  ('tag.read', 'tags', 'View tags and print batches', true, false),
  ('tag.print', 'tags', 'Generate ZPL print batches', true, false),
  ('tag.bind_handheld', 'tags', 'Bind or replace RFID tags on handheld', true, false),
  ('tag.template_manage', 'tags', 'Manage ZPL templates', false, false),

  ('audit.read', 'audits', 'View audits and results', true, false),
  ('audit.plan', 'audits', 'Create audit plans and assign tasks', true, false),
  ('audit.execute_handheld', 'audits', 'Count audits on handheld', true, false),
  ('audit.approve', 'audits', 'Approve or reject submitted audits', true, true),

  ('missing.read', 'missing', 'View missing assets and watchlists', true, false),
  ('missing.manage', 'missing', 'Manage watchlists and recoveries', true, false),
  ('writeoff.request', 'missing', 'Request asset write-off', true, false),
  ('writeoff.approve', 'missing', 'Approve asset write-off', true, true),

  ('operation.read', 'operations', 'View operations', true, false),
  ('transfer.request', 'operations', 'Request transfers', true, false),
  ('transfer.approve', 'operations', 'Approve transfers', true, true),
  ('transfer.scan_handheld', 'operations', 'Scan out / receive transfers on handheld', true, false),
  ('checkout.manage', 'operations', 'Manage check-outs and employee clearance', true, false),
  ('maintenance.manage', 'operations', 'Schedule and log maintenance', true, false),
  ('disposal.request', 'operations', 'Request disposal', true, false),
  ('disposal.approve', 'operations', 'Approve disposal', true, true),

  ('report.read', 'reports', 'View and run reports', true, false),
  ('report.schedule', 'reports', 'Schedule recurring reports', true, false),
  ('report.export', 'reports', 'Export reports', true, false),

  ('device.read', 'devices', 'View handheld devices', true, false),
  ('device.enrol', 'devices', 'Enrol and approve handhelds', true, false),
  ('device.manage', 'devices', 'Configure or disable handhelds', true, false),
  ('device.wipe', 'devices', 'Approve remote handheld wipe', true, true),
  ('device.release_manage', 'devices', 'Publish and roll out handheld APK releases', false, false),

  ('user.read', 'users', 'View users and roles', true, false),
  ('user.manage', 'users', 'Invite, edit and deactivate users', true, false),
  ('role.manage', 'users', 'Manage roles and permissions', false, false),

  ('settings.read', 'settings', 'View company settings', false, false),
  ('settings.manage', 'settings', 'Update company, security and numbering settings', false, false),
  ('integration.manage', 'settings', 'Manage API keys, webhooks and integrations', false, false),
  ('backup.restore', 'settings', 'Request or approve point-in-time restore', false, true),

  ('activity.read', 'activity', 'View activity log', true, false),
  ('activity.export', 'activity', 'Export activity log', true, false)
ON CONFLICT (key) DO UPDATE SET
  module = EXCLUDED.module,
  label = EXCLUDED.label,
  supports_scope = EXCLUDED.supports_scope,
  needs_second_person = EXCLUDED.needs_second_person;

-- 3. Global seed: app.report_definitions (8 report groups)
INSERT INTO app.report_definitions (key, group_key, title, required_permission, default_filters, supports_chart) VALUES
  -- Assets
  ('asset_register_summary', 'assets', 'Asset register by branch and category', 'report.read', '{}'::jsonb, true),
  ('assets_by_status_condition', 'assets', 'Assets by status and condition', 'report.read', '{}'::jsonb, true),
  ('warranty_amc_expiring', 'assets', 'Warranty and AMC expiring soon', 'report.read', '{"days":90}'::jsonb, false),

  -- Tags
  ('tagging_progress_by_branch', 'tags', 'Tagging coverage by branch', 'report.read', '{}'::jsonb, true),
  ('print_batch_reconciliation', 'tags', 'Print batches vs applied tags', 'report.read', '{}'::jsonb, true),

  -- Audits
  ('audit_coverage_by_branch', 'audits', 'Audit coverage and accuracy', 'report.read', '{"period":"last_quarter"}'::jsonb, true),
  ('audit_exceptions_summary', 'audits', 'Audit exceptions (missing, misplaced, unknown)', 'report.read', '{}'::jsonb, true),

  -- Missing
  ('missing_assets_aging', 'missing', 'Missing assets aging report', 'missing.read', '{}'::jsonb, true),
  ('recovered_assets_log', 'missing', 'Recovered assets and watchlist hits', 'missing.read', '{}'::jsonb, true),

  -- Operations
  ('transfer_discrepancies', 'operations', 'Inter-branch transfers and discrepancies', 'operation.read', '{}'::jsonb, true),
  ('overdue_checkouts', 'operations', 'Overdue employee check-outs', 'operation.read', '{}'::jsonb, false),
  ('maintenance_compliance', 'operations', 'Maintenance schedule compliance and cost', 'operation.read', '{}'::jsonb, true),

  -- Devices
  ('handheld_fleet_health', 'devices', 'Handheld fleet sync and battery health', 'device.read', '{}'::jsonb, true),

  -- Users
  ('user_access_review', 'users', 'User roles, MFA and last sign-in review', 'user.read', '{}'::jsonb, false),

  -- Finance
  ('asset_valuation_book_value', 'finance', 'Asset valuation and net book value', 'asset.view_financial', '{}'::jsonb, true),
  ('write_offs_and_disposals', 'finance', 'Disposals and write-offs register', 'asset.view_financial', '{}'::jsonb, true)
ON CONFLICT (key) DO UPDATE SET
  group_key = EXCLUDED.group_key,
  title = EXCLUDED.title,
  required_permission = EXCLUDED.required_permission,
  default_filters = EXCLUDED.default_filters,
  supports_chart = EXCLUDED.supports_chart;

-- 4. Per-company onboarding seed function (docs/DATABASE.md §22)
CREATE OR REPLACE FUNCTION app.seed_company_defaults(p_company_id uuid)
RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_admin_role_id uuid;
  v_branch_mgr_role_id uuid;
  v_auditor_role_id uuid;
  v_tagger_role_id uuid;
  v_finance_role_id uuid;
  v_viewer_role_id uuid;
  v_tag_on_metal_id uuid;
  v_tag_standard_id uuid;
BEGIN
  -- 4a. System roles
  INSERT INTO app.roles (company_id, name, description, is_system, data_scope, colour)
  VALUES
    (p_company_id, 'Company Admin', 'Full access across all branches and settings', true, 'all_branches', '#1F5EFF'),
    (p_company_id, 'Branch Manager', 'Manages assets, audits, operations and approvals within assigned branches', true, 'own_branches', '#0D9488'),
    (p_company_id, 'Auditor', 'Runs RFID audits on handhelds and reviews own audit tasks', true, 'own_locations', '#D97706'),
    (p_company_id, 'Tagger', 'Prints ZPL batches and binds RFID tags on handhelds', true, 'own_branches', '#7C3AED'),
    (p_company_id, 'Finance', 'Views financial values, depreciation, disposals and approves write-offs', true, 'all_branches', '#059669'),
    (p_company_id, 'Viewer', 'Read-only access to assigned branches without financial values', true, 'own_branches', '#475569')
  ON CONFLICT (company_id, name) DO NOTHING;

  SELECT id INTO v_admin_role_id FROM app.roles WHERE company_id = p_company_id AND name = 'Company Admin';
  SELECT id INTO v_branch_mgr_role_id FROM app.roles WHERE company_id = p_company_id AND name = 'Branch Manager';
  SELECT id INTO v_auditor_role_id FROM app.roles WHERE company_id = p_company_id AND name = 'Auditor';
  SELECT id INTO v_tagger_role_id FROM app.roles WHERE company_id = p_company_id AND name = 'Tagger';
  SELECT id INTO v_finance_role_id FROM app.roles WHERE company_id = p_company_id AND name = 'Finance';
  SELECT id INTO v_viewer_role_id FROM app.roles WHERE company_id = p_company_id AND name = 'Viewer';

  -- Company Admin: all permissions (full)
  INSERT INTO app.role_permissions (company_id, role_id, permission_key, level)
  SELECT p_company_id, v_admin_role_id, p.key, 'full'
    FROM app.permissions p
  ON CONFLICT (role_id, permission_key) DO NOTHING;

  -- Branch Manager: operational permissions (own_branches)
  INSERT INTO app.role_permissions (company_id, role_id, permission_key, level)
  SELECT p_company_id, v_branch_mgr_role_id, p.key, CASE WHEN p.supports_scope THEN 'own_branches' ELSE 'full' END
    FROM app.permissions p
   WHERE p.key IN (
     'asset.read', 'asset.create', 'asset.update', 'asset.import', 'asset.export',
     'asset.report_issue', 'asset.resolve_issue', 'location.read', 'location.manage',
     'master.read', 'tag.read', 'tag.print', 'audit.read', 'audit.plan', 'audit.approve',
     'missing.read', 'missing.manage', 'writeoff.request', 'operation.read',
     'transfer.request', 'transfer.approve', 'checkout.manage', 'maintenance.manage',
     'disposal.request', 'report.read', 'report.schedule', 'report.export',
     'device.read', 'device.enrol', 'device.manage', 'user.read', 'activity.read'
   )
  ON CONFLICT (role_id, permission_key) DO NOTHING;

  -- Auditor
  INSERT INTO app.role_permissions (company_id, role_id, permission_key, level)
  SELECT p_company_id, v_auditor_role_id, p.key, 'own_branches'
    FROM app.permissions p
   WHERE p.key IN (
     'asset.read', 'asset.report_issue', 'location.read',
     'audit.read', 'audit.execute_handheld', 'missing.read', 'operation.read', 'transfer.scan_handheld'
   )
  ON CONFLICT (role_id, permission_key) DO NOTHING;

  -- Tagger
  INSERT INTO app.role_permissions (company_id, role_id, permission_key, level)
  SELECT p_company_id, v_tagger_role_id, p.key, 'own_branches'
    FROM app.permissions p
   WHERE p.key IN (
     'asset.read', 'asset.report_issue', 'location.read', 'tag.read', 'tag.print', 'tag.bind_handheld'
   )
  ON CONFLICT (role_id, permission_key) DO NOTHING;

  -- Finance
  INSERT INTO app.role_permissions (company_id, role_id, permission_key, level)
  SELECT p_company_id, v_finance_role_id, p.key, 'full'
    FROM app.permissions p
   WHERE p.key IN (
     'asset.read', 'asset.view_financial', 'asset.export', 'location.read', 'master.read',
     'audit.read', 'missing.read', 'writeoff.approve', 'operation.read', 'disposal.approve',
     'report.read', 'report.schedule', 'report.export', 'activity.read'
   )
  ON CONFLICT (role_id, permission_key) DO NOTHING;

  -- Viewer
  INSERT INTO app.role_permissions (company_id, role_id, permission_key, level)
  SELECT p_company_id, v_viewer_role_id, p.key, 'own_branches'
    FROM app.permissions p
   WHERE p.key IN (
     'asset.read', 'location.read', 'master.read', 'tag.read', 'audit.read',
     'missing.read', 'operation.read', 'report.read', 'device.read'
   )
  ON CONFLICT (role_id, permission_key) DO NOTHING;

  -- 4b. lookup_values
  INSERT INTO app.lookup_values (company_id, list_type, code, label, colour, sort_order, is_system) VALUES
    -- System asset statuses
    (p_company_id, 'asset_status', 'in_use', 'In use', '#126B34', 10, true),
    (p_company_id, 'asset_status', 'in_store', 'In store', '#035C8F', 20, true),
    (p_company_id, 'asset_status', 'checked_out', 'Checked out', '#9A3A06', 30, true),
    (p_company_id, 'asset_status', 'under_repair', 'Under maintenance', '#8A4B00', 40, true),
    (p_company_id, 'asset_status', 'missing', 'Missing', '#A61B1B', 50, true),
    (p_company_id, 'asset_status', 'disposed', 'Disposed', '#475569', 60, true),
    -- Conditions
    (p_company_id, 'condition', 'good', 'Good', '#126B34', 10, false),
    (p_company_id, 'condition', 'fair', 'Fair', '#8A4B00', 20, false),
    (p_company_id, 'condition', 'damaged', 'Damaged', '#A61B1B', 30, false),
    -- Starter reasons
    (p_company_id, 'disposal_reason', 'end_of_life', 'End of useful life', NULL, 10, false),
    (p_company_id, 'disposal_reason', 'beyond_repair', 'Beyond economical repair', NULL, 20, false),
    (p_company_id, 'missing_reason', 'not_found_audit', 'Not found during scheduled audit', NULL, 10, false),
    (p_company_id, 'missing_reason', 'unrecorded_move', 'Suspected unrecorded move', NULL, 20, false),
    (p_company_id, 'transfer_reason', 'reallocation', 'Department / branch reallocation', NULL, 10, false),
    (p_company_id, 'transfer_reason', 'project_deployment', 'Project deployment', NULL, 20, false),
    (p_company_id, 'move_reason', 'office_relocation', 'Office relocation', NULL, 10, false),
    (p_company_id, 'move_reason', 'store_restock', 'Returned to store', NULL, 20, false),
    (p_company_id, 'write_off_reason', 'lost_unrecoverable', 'Lost — unrecoverable after search', NULL, 10, false),
    (p_company_id, 'write_off_reason', 'theft_reported', 'Theft (police report filed)', NULL, 20, false),
    (p_company_id, 'issue_reason', 'tag_peeled', 'Tag peeled or scratched', NULL, 10, false),
    (p_company_id, 'issue_reason', 'physical_damage', 'Physical damage observed', NULL, 20, false),
    (p_company_id, 'maintenance_type', 'annual_service', 'Annual preventive service', NULL, 10, false),
    (p_company_id, 'maintenance_type', 'calibration', 'Calibration check', NULL, 20, false)
  ON CONFLICT (company_id, list_type, code) DO NOTHING;

  -- 4c. location_level_names (1 Building, 2 Floor, 3 Room, 4 Cabinet)
  INSERT INTO app.location_level_names (company_id, level, name) VALUES
    (p_company_id, 1, 'Building'),
    (p_company_id, 2, 'Floor'),
    (p_company_id, 3, 'Room'),
    (p_company_id, 4, 'Cabinet')
  ON CONFLICT (company_id, level) DO NOTHING;

  -- 4d. numbering_rules for every id_kind
  INSERT INTO app.numbering_rules (company_id, id_kind, branch_id, pattern, next_value, reset_period) VALUES
    (p_company_id, 'asset', NULL, 'AST-{seq:6}', 1, 'never'),
    (p_company_id, 'transfer', NULL, 'TR-{seq}', 1, 'never'),
    (p_company_id, 'print_batch', NULL, 'PB-{seq}', 1, 'never'),
    (p_company_id, 'audit_plan', NULL, 'AP-{seq:4}', 1, 'never'),
    (p_company_id, 'audit_session', NULL, 'AUD-{yyyy}-{seq:4}', 1, 'yearly'),
    (p_company_id, 'disposal', NULL, 'DSP-{seq:4}', 1, 'never'),
    (p_company_id, 'checkout', NULL, 'CHK-{seq:5}', 1, 'never'),
    (p_company_id, 'maintenance', NULL, 'MNT-{seq:5}', 1, 'never'),
    (p_company_id, 'issue', NULL, 'ISS-{seq:5}', 1, 'never'),
    (p_company_id, 'tagging_job', NULL, 'TJ-{seq:4}', 1, 'never')
  ON CONFLICT DO NOTHING;

  -- 4e. notification_rules (in-app enabled by default)
  INSERT INTO app.notification_rules (company_id, event_key, email, in_app, handheld) VALUES
    (p_company_id, 'audit_submitted', true, true, false),
    (p_company_id, 'audit_rejected', true, true, true),
    (p_company_id, 'asset_missing', true, true, false),
    (p_company_id, 'watchlist_hit', true, true, true),
    (p_company_id, 'transfer_received', false, true, false),
    (p_company_id, 'checkout_overdue', true, true, false),
    (p_company_id, 'writeoff_requested', true, true, false),
    (p_company_id, 'device_offline', false, true, false),
    (p_company_id, 'device_enrol_pending', true, true, false)
  ON CONFLICT (company_id, event_key) DO NOTHING;

  -- 4f. Default device profile ("Standard")
  INSERT INTO app.device_profiles (company_id, name, rfid_power_dbm, gen2_session, default_read_mode, auto_lock_minutes, offline_limit_hours)
  VALUES (p_company_id, 'Standard', 20, 'S1', 'continuous', 5, 72)
  ON CONFLICT (company_id, name) DO NOTHING;

  -- 4g. Starter tag types + example ZPL templates (is_example = true)
  INSERT INTO app.tag_types (company_id, code, name, surface, width_mm, height_mm, chip, epc_bits, supports_lock)
  VALUES
    (p_company_id, 'ONM-50x20', 'On-metal 50 × 20 mm', 'on_metal', 50.00, 20.00, 'Impinj M781', 96, true),
    (p_company_id, 'LBL-70x30', 'Standard UHF label 70 × 30 mm', 'label', 70.00, 30.00, 'Impinj M730', 96, true)
  ON CONFLICT (company_id, code) DO NOTHING;

  SELECT id INTO v_tag_on_metal_id FROM app.tag_types WHERE company_id = p_company_id AND code = 'ONM-50x20';
  SELECT id INTO v_tag_standard_id FROM app.tag_types WHERE company_id = p_company_id AND code = 'LBL-70x30';

  INSERT INTO app.zpl_templates (
    company_id, tag_type_id, name, version_number, body, placeholders, dpi,
    label_width_dots, label_height_dots, encodes_epc, is_current, safety_check, is_example, notes
  ) VALUES
    (
      p_company_id,
      v_tag_on_metal_id,
      'On-metal 50 × 20 mm (Example)',
      1,
      E'^XA\n^CI28\n^PW400\n^LL160\n^RFW,H^FD{{epc}}^FS\n^FO18,16^A0N,24,24^FH\\^FD{{asset_code}}^FS\n^FO18,46^A0N,18,18^FH\\^FD{{asset_name}}^FS\n^FO18,74^BY2,2,42^BCN,42,N,N,N^FH\\^FD{{barcode_value}}^FS\n^XZ',
      ARRAY['epc', 'asset_code', 'asset_name', 'barcode_value'],
      203,
      400,
      160,
      true,
      true,
      '{"valid_frame":true,"no_forbidden_commands":true,"epc_only_in_rfw":true,"fh_escaped":true,"placeholders_known":true}'::jsonb,
      true,
      'Example starter template until final tag format is supplied'
    ),
    (
      p_company_id,
      v_tag_standard_id,
      'Standard UHF 70 × 30 mm (Example)',
      1,
      E'^XA\n^CI28\n^PW560\n^LL240\n^RFW,H^FD{{epc}}^FS\n^FO24,20^A0N,28,28^FH\\^FD{{asset_code}}^FS\n^FO24,56^A0N,22,22^FH\\^FD{{asset_name}}^FS\n^FO24,88^A0N,18,18^FH\\^FD{{location}}^FS\n^FO24,122^BY2,2,56^BCN,56,N,N,N^FH\\^FD{{barcode_value}}^FS\n^XZ',
      ARRAY['epc', 'asset_code', 'asset_name', 'location', 'barcode_value'],
      203,
      560,
      240,
      true,
      true,
      '{"valid_frame":true,"no_forbidden_commands":true,"epc_only_in_rfw":true,"fh_escaped":true,"placeholders_known":true}'::jsonb,
      true,
      'Example starter template until final tag format is supplied'
    )
  ON CONFLICT (company_id, tag_type_id, version_number) DO NOTHING;
END;
$$;
