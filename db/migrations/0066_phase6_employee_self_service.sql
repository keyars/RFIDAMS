-- Phase 6: Employee Self-Service Role
-- 100% additive, idempotent migration (safe on all environments).

DO $$
DECLARE
  v_comp RECORD;
  v_role_id uuid;
BEGIN
  FOR v_comp IN SELECT id FROM app.companies LOOP
    INSERT INTO app.roles (company_id, name, description, is_system, data_scope, colour)
    VALUES (
      v_comp.id,
      'Employee',
      'Self-service employee role: view held assets, confirm custody, and report issues. No admin or audit access.',
      true,
      'own_branches',
      '#1D4ED8'
    )
    ON CONFLICT (company_id, name) DO NOTHING;

    SELECT id INTO v_role_id
      FROM app.roles
     WHERE company_id = v_comp.id AND name = 'Employee';

    INSERT INTO app.role_permissions (company_id, role_id, permission_key, level)
    SELECT v_comp.id, v_role_id, p.key, 'full'
      FROM app.permissions p
     WHERE p.key IN ('asset.read', 'dashboard.read')
    ON CONFLICT (role_id, permission_key) DO NOTHING;
  END LOOP;
END $$;
