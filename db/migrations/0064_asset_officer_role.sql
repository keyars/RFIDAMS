-- Seed official "Asset Officer" non-audit operations role and user "keyar"
-- Additive, idempotent migration (safe on all environments).

DO $$
DECLARE
  v_comp RECORD;
  v_role_id uuid;
  v_ref_pw text;
  v_ref_pin text;
  v_default_branch uuid;
BEGIN
  FOR v_comp IN SELECT id FROM app.companies LOOP
    -- 1. Create built-in Asset Officer role (full non-audit operations, zero Audit / RFID Scanner perms)
    INSERT INTO app.roles (company_id, name, description, is_system, data_scope, colour)
    VALUES (
      v_comp.id,
      'Asset Officer',
      'Manages assets, check-outs, usage logs, transfers, maintenance and reports without audit access',
      true,
      'all_branches',
      '#0F5C5C'
    )
    ON CONFLICT (company_id, name) DO NOTHING;

    SELECT id INTO v_role_id
      FROM app.roles
     WHERE company_id = v_comp.id AND name = 'Asset Officer';

    INSERT INTO app.role_permissions (company_id, role_id, permission_key, level)
    SELECT v_comp.id, v_role_id, p.key, 'full'
      FROM app.permissions p
     WHERE p.key IN (
       'asset.read', 'asset.create', 'asset.update', 'asset.report_issue', 'asset.resolve_issue',
       'location.read', 'master.read', 'operation.read', 'transfer.request',
       'checkout.manage', 'maintenance.manage', 'report.read', 'report.export'
     )
    ON CONFLICT (role_id, permission_key) DO NOTHING;

    -- 2. Reuse existing demo password/PIN hash from sthomas (never hardcode secrets in SQL)
    SELECT password_hash, pin_hash
      INTO v_ref_pw, v_ref_pin
      FROM app.users
     WHERE company_id = v_comp.id AND lower(login_id) = 'sthomas'
     LIMIT 1;

    SELECT id INTO v_default_branch
      FROM app.branches
     WHERE company_id = v_comp.id AND is_active = true
     ORDER BY created_at ASC
     LIMIT 1;

    -- 3. Create user "keyar" assigned to Asset Officer role (both Web & Mobile sign-in)
    IF NOT EXISTS (
      SELECT 1 FROM app.users
       WHERE company_id = v_comp.id AND (lower(login_id) = 'keyar' OR lower(email::text) = 'keyar@oclocksoftware.com')
    ) THEN
      INSERT INTO app.users (
        company_id, full_name, email, login_id, role_id, signs_in_on, status,
        password_hash, pin_hash, pin_set_at, mfa_enabled, default_branch_id
      ) VALUES (
        v_comp.id,
        'Keyar',
        'keyar@oclocksoftware.com',
        'keyar',
        v_role_id,
        'both',
        'active',
        v_ref_pw,
        v_ref_pin,
        CASE WHEN v_ref_pin IS NOT NULL THEN now() ELSE NULL END,
        false,
        v_default_branch
      );
    END IF;
  END LOOP;
END $$;
