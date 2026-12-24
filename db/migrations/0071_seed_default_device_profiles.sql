-- ============================================================================
-- Migration 0071: Seed default Settings Profiles for all active companies
--   so "Enrol a handheld" works out of the box across every organization
--   (both RFID Handhelds and Mobile / QR Camera non-scanner devices).
-- 100% additive & idempotent.
-- ============================================================================

DO $$
DECLARE
  v_comp RECORD;
  v_mode text;
BEGIN
  FOR v_comp IN SELECT id, code, industry_config FROM app.companies WHERE is_active = true LOOP
    -- 1. Standard (RFID) profile
    IF NOT EXISTS (
      SELECT 1 FROM app.device_profiles
       WHERE company_id = v_comp.id AND is_active = true
    ) THEN
      INSERT INTO app.device_profiles (
        company_id, name, rfid_power_dbm, gen2_session, default_read_mode,
        default_scan_mode, auto_lock_minutes, offline_limit_hours,
        allowed_branch_ids, beep_enabled, high_contrast, weak_read_dbm, is_active
      ) VALUES (
        v_comp.id, 'Standard Handheld (RFID)', 20, 'S1', 'continuous',
        'rfid', 5, 72,
        '{}'::uuid[], true, false, -65, true
      );
    END IF;

    -- 2. Mobile / QR Camera (Non-Scanner) profile for every org
    IF NOT EXISTS (
      SELECT 1 FROM app.device_profiles
       WHERE company_id = v_comp.id AND lower(name) = lower('Mobile / QR Camera') AND is_active = true
    ) THEN
      v_mode := 'barcode';
      INSERT INTO app.device_profiles (
        company_id, name, rfid_power_dbm, gen2_session, default_read_mode,
        default_scan_mode, auto_lock_minutes, offline_limit_hours,
        allowed_branch_ids, beep_enabled, high_contrast, weak_read_dbm, is_active
      ) VALUES (
        v_comp.id, 'Mobile / QR Camera', 10, 'S1', 'single',
        v_mode, 5, 72,
        '{}'::uuid[], true, false, -65, true
      );
    END IF;
  END LOOP;
END $$;
