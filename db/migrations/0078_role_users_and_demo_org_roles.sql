-- ============================================================================
-- Migration 0078: Seed Asset Officer & Employee demo accounts for all 10
--   industry orgs (reusing existing password_hash — zero plaintext secrets)
--   and return public role login identifiers (NO passwords/PINs) from
--   app.public_list_demo_orgs().
-- ============================================================================

DO $$
DECLARE
  v_comp RECORD;
  v_admin RECORD;
  v_officer_role uuid;
  v_emp_role uuid;
  v_branch_id uuid;
  v_domain text;
  v_prefix text;
BEGIN
  FOR v_comp IN
    SELECT id, code, name
      FROM app.companies
     WHERE is_active = true AND code <> 'ACME-UAE'
       AND (industry_config->>'demoOrder') IS NOT NULL
  LOOP
    SELECT id, password_hash, pin_hash, email::text AS email
      INTO v_admin
      FROM app.users
     WHERE company_id = v_comp.id AND status = 'active' AND password_hash IS NOT NULL
     ORDER BY created_at ASC
     LIMIT 1;

    IF v_admin.id IS NULL THEN CONTINUE; END IF;

    v_domain := split_part(v_admin.email, '@', 2);
    v_prefix := lower(v_comp.code);

    SELECT id INTO v_branch_id FROM app.branches WHERE company_id = v_comp.id ORDER BY created_at ASC LIMIT 1;
    SELECT id INTO v_officer_role FROM app.roles WHERE company_id = v_comp.id AND name = 'Asset Officer' LIMIT 1;
    SELECT id INTO v_emp_role FROM app.roles WHERE company_id = v_comp.id AND name = 'Employee' LIMIT 1;

    -- Asset Officer user
    IF v_officer_role IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM app.users WHERE company_id = v_comp.id AND role_id = v_officer_role AND status = 'active'
    ) THEN
      INSERT INTO app.users (
        company_id, full_name, email, login_id, role_id, signs_in_on, status,
        password_hash, pin_hash, pin_set_at, mfa_enabled, default_branch_id
      ) VALUES (
        v_comp.id, v_comp.name || ' Officer', 'officer@' || v_domain, v_prefix || '_officer',
        v_officer_role, 'both', 'active',
        v_admin.password_hash, v_admin.pin_hash,
        CASE WHEN v_admin.pin_hash IS NOT NULL THEN now() ELSE NULL END,
        false, v_branch_id
      );
      INSERT INTO app.user_scopes (company_id, user_id, scope_all)
      SELECT v_comp.id, u.id, true FROM app.users u
       WHERE u.company_id = v_comp.id AND lower(u.login_id) = v_prefix || '_officer'
         AND NOT EXISTS (SELECT 1 FROM app.user_scopes s WHERE s.user_id = u.id);
    END IF;

    -- Employee self-service user
    IF v_emp_role IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM app.users WHERE company_id = v_comp.id AND role_id = v_emp_role AND status = 'active'
    ) THEN
      INSERT INTO app.users (
        company_id, full_name, email, login_id, role_id, signs_in_on, status,
        password_hash, pin_hash, pin_set_at, mfa_enabled, default_branch_id
      ) VALUES (
        v_comp.id, v_comp.name || ' Employee', 'employee@' || v_domain, v_prefix || '_employee',
        v_emp_role, 'both', 'active',
        v_admin.password_hash, v_admin.pin_hash,
        CASE WHEN v_admin.pin_hash IS NOT NULL THEN now() ELSE NULL END,
        false, v_branch_id
      );
      INSERT INTO app.user_scopes (company_id, user_id, scope_all)
      SELECT v_comp.id, u.id, true FROM app.users u
       WHERE u.company_id = v_comp.id AND lower(u.login_id) = v_prefix || '_employee'
         AND NOT EXISTS (SELECT 1 FROM app.user_scopes s WHERE s.user_id = u.id);
    END IF;
  END LOOP;
END $$;

-- Update return shape cleanly (DROP first because RETURNS TABLE changes)
DROP FUNCTION IF EXISTS app.public_list_demo_orgs();

CREATE FUNCTION app.public_list_demo_orgs()
RETURNS TABLE (
  id uuid,
  code text,
  name text,
  industry_type text,
  industry_config jsonb,
  admin_email text,
  asset_count integer,
  roles jsonb
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
  SELECT
    c.id,
    c.code,
    c.name,
    c.industry_type,
    c.industry_config,
    COALESCE(
      (SELECT u.email::text
         FROM app.users u
         JOIN app.roles r ON r.id = u.role_id
        WHERE u.company_id = c.id
          AND u.status = 'active'
          AND u.signs_in_on IN ('web', 'both')
          AND r.name = 'Company Admin'
        ORDER BY (CASE WHEN lower(u.login_id) = 'sthomas' THEN 0 WHEN u.mfa_enabled THEN 1 ELSE 2 END), u.created_at ASC
        LIMIT 1),
      ''
    ) AS admin_email,
    (SELECT count(*)::int FROM app.assets a WHERE a.company_id = c.id AND a.is_active = true) AS asset_count,
    COALESCE(
      (SELECT jsonb_agg(
                jsonb_build_object(
                  'roleName', pick.role_name,
                  'email', pick.email,
                  'loginId', pick.login_id,
                  'fullName', pick.full_name
                )
                ORDER BY pick.ord
              )
         FROM (
           SELECT DISTINCT ON (r.name)
                  r.name AS role_name,
                  u.email::text AS email,
                  u.login_id AS login_id,
                  u.full_name AS full_name,
                  CASE r.name
                    WHEN 'Company Admin' THEN 1
                    WHEN 'Branch Manager' THEN 2
                    WHEN 'Finance' THEN 3
                    WHEN 'Asset Officer' THEN 4
                    WHEN 'Auditor' THEN 5
                    WHEN 'Employee' THEN 6
                    ELSE 9
                  END AS ord
             FROM app.users u
             JOIN app.roles r ON r.id = u.role_id
            WHERE u.company_id = c.id
              AND u.status = 'active'
              AND u.signs_in_on IN ('web', 'both')
              AND u.email IS NOT NULL
              AND r.name IN ('Company Admin', 'Branch Manager', 'Finance', 'Asset Officer', 'Auditor', 'Employee')
            ORDER BY r.name,
                     (CASE WHEN lower(u.login_id) = 'sthomas' THEN 0 ELSE 1 END),
                     u.created_at ASC
         ) pick),
      '[]'::jsonb
    ) AS roles
  FROM app.companies c
  WHERE c.is_active = true
    AND (c.industry_config->>'demoOrder') IS NOT NULL
  ORDER BY (c.industry_config->>'demoOrder')::int ASC, c.name ASC;
$$;

REVOKE ALL ON FUNCTION app.public_list_demo_orgs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_list_demo_orgs() TO app_api;
