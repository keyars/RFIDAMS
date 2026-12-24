-- ============================================================================
-- Migration 0069: Phase H1 — Coverage/AMC/CMC Contracts, Calibration Lockout,
--                 and Clinical/Hospital Asset Metadata
-- 100% additive & idempotent (safe on all environments).
-- ============================================================================

-- 1. Clinical & calibration metadata columns on app.assets
ALTER TABLE app.assets
  ADD COLUMN IF NOT EXISTS risk_tier text NOT NULL DEFAULT 'general'
    CHECK (risk_tier IN ('life_support', 'critical', 'general')),
  ADD COLUMN IF NOT EXISTS ownership_mode text NOT NULL DEFAULT 'owned'
    CHECK (ownership_mode IN ('owned', 'leased', 'demo', 'consignment')),
  ADD COLUMN IF NOT EXISTS udi_code text,
  ADD COLUMN IF NOT EXISTS calibration_interval_days integer
    CHECK (calibration_interval_days IS NULL OR calibration_interval_days > 0),
  ADD COLUMN IF NOT EXISTS last_calibrated_at timestamptz,
  ADD COLUMN IF NOT EXISTS next_calibration_due date,
  ADD COLUMN IF NOT EXISTS sanitization_status text NOT NULL DEFAULT 'ready'
    CHECK (sanitization_status IN ('ready', 'in_use', 'needs_sanitization', 'in_sterilization', 'quarantined'));

CREATE INDEX IF NOT EXISTS idx_assets_company_next_calibration
  ON app.assets (company_id, next_calibration_due)
  WHERE is_active = true AND next_calibration_due IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_assets_company_risk_tier
  ON app.assets (company_id, risk_tier)
  WHERE is_active = true AND risk_tier IN ('life_support', 'critical');

-- 2. Coverage contracts ledger (Warranty, AMC, CMC, Calibration, Insurance, Lease)
CREATE TABLE IF NOT EXISTS app.asset_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE CASCADE,
  contract_type text NOT NULL
    CHECK (contract_type IN ('warranty', 'amc', 'cmc', 'calibration', 'insurance', 'lease')),
  contract_number text,
  vendor_name text NOT NULL,
  coverage_scope text,
  start_date date NOT NULL,
  end_date date NOT NULL,
  annual_cost numeric(14,2),
  currency char(3) DEFAULT 'USD',
  sla_response_hours integer,
  sla_uptime_pct numeric(5,2),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'expired', 'cancelled', 'renewed')),
  notes text,
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_asset_contracts_asset_end
  ON app.asset_contracts (company_id, asset_id, end_date DESC);

CREATE INDEX IF NOT EXISTS idx_asset_contracts_active_end
  ON app.asset_contracts (company_id, end_date)
  WHERE status = 'active';

DROP TRIGGER IF EXISTS trg_asset_contracts_updated_at ON app.asset_contracts;
CREATE TRIGGER trg_asset_contracts_updated_at
  BEFORE UPDATE ON app.asset_contracts
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE app.asset_contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.asset_contracts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS asset_contracts_tenant ON app.asset_contracts;
CREATE POLICY asset_contracts_tenant ON app.asset_contracts
  USING (company_id = app.current_company_id())
  WITH CHECK (company_id = app.current_company_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON app.asset_contracts TO app_api, app_worker;
GRANT SELECT ON app.asset_contracts TO app_readonly;

-- 3. Calibration certificate & history log
CREATE TABLE IF NOT EXISTS app.asset_calibrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE CASCADE,
  calibrated_at timestamptz NOT NULL DEFAULT now(),
  next_due_date date NOT NULL,
  result text NOT NULL DEFAULT 'pass'
    CHECK (result IN ('pass', 'fail', 'conditional')),
  certificate_number text NOT NULL,
  calibrated_by text NOT NULL,
  lab_name text,
  standard_ref text DEFAULT 'NABH / ISO 17025',
  notes text,
  recorded_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_asset_calibrations_asset_time
  ON app.asset_calibrations (company_id, asset_id, calibrated_at DESC);

ALTER TABLE app.asset_calibrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.asset_calibrations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS asset_calibrations_tenant ON app.asset_calibrations;
CREATE POLICY asset_calibrations_tenant ON app.asset_calibrations
  USING (company_id = app.current_company_id())
  WITH CHECK (company_id = app.current_company_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON app.asset_calibrations TO app_api, app_worker;
GRANT SELECT ON app.asset_calibrations TO app_readonly;

-- 4. Idempotent seed data for XYZ Medical Center (code = 'HEALTH')
DO $$
DECLARE
  v_comp_id uuid;
  v_admin_id uuid;
  v_vent uuid;
  v_mon uuid;
  v_def uuid;
  v_pmp uuid;
  v_ct uuid;
  v_anes uuid;
BEGIN
  SELECT id INTO v_comp_id FROM app.companies WHERE code = 'HEALTH' LIMIT 1;
  IF v_comp_id IS NULL THEN
    RETURN;
  END IF;

  SELECT id INTO v_admin_id
    FROM app.users
   WHERE company_id = v_comp_id
   ORDER BY created_at ASC
   LIMIT 1;

  -- Update the 6 healthcare assets with realistic clinical, ownership & calibration metadata
  UPDATE app.assets
     SET risk_tier = 'life_support',
         ownership_mode = 'owned',
         udi_code = '0104026704008100',
         calibration_interval_days = 180,
         last_calibrated_at = now() - interval '192 days',
         next_calibration_due = current_date - 12,
         sanitization_status = 'quarantined',
         amc_end = current_date + 18
   WHERE company_id = v_comp_id AND asset_code = 'MED-VENT-001'
   RETURNING id INTO v_vent;

  UPDATE app.assets
     SET risk_tier = 'critical',
         ownership_mode = 'owned',
         udi_code = '0100884838008012',
         calibration_interval_days = 365,
         last_calibrated_at = now() - interval '225 days',
         next_calibration_due = current_date + 140,
         sanitization_status = 'ready',
         warranty_end = current_date + 180
   WHERE company_id = v_comp_id AND asset_code = 'MED-MON-002'
   RETURNING id INTO v_mon;

  UPDATE app.assets
     SET risk_tier = 'life_support',
         ownership_mode = 'owned',
         udi_code = '0100847946003319',
         calibration_interval_days = 180,
         last_calibrated_at = now() - interval '164 days',
         next_calibration_due = current_date + 16,
         sanitization_status = 'ready',
         amc_end = current_date + 45
   WHERE company_id = v_comp_id AND asset_code = 'MED-DEF-003'
   RETURNING id INTO v_def;

  UPDATE app.assets
     SET risk_tier = 'critical',
         ownership_mode = 'leased',
         udi_code = '0104046963004015',
         calibration_interval_days = 365,
         last_calibrated_at = now() - interval '270 days',
         next_calibration_due = current_date + 95,
         sanitization_status = 'in_use'
   WHERE company_id = v_comp_id AND asset_code = 'MED-PMP-004'
   RETURNING id INTO v_pmp;

  UPDATE app.assets
     SET risk_tier = 'critical',
         ownership_mode = 'owned',
         udi_code = '0100840682005501',
         calibration_interval_days = 180,
         last_calibrated_at = now() - interval '105 days',
         next_calibration_due = current_date + 75,
         sanitization_status = 'ready',
         amc_end = current_date + 22
   WHERE company_id = v_comp_id AND asset_code = 'MED-CT-005'
   RETURNING id INTO v_ct;

  UPDATE app.assets
     SET risk_tier = 'life_support',
         ownership_mode = 'owned',
         udi_code = '0106944904006608',
         calibration_interval_days = 180,
         last_calibrated_at = now() - interval '155 days',
         next_calibration_due = current_date + 25,
         sanitization_status = 'needs_sanitization'
   WHERE company_id = v_comp_id AND asset_code = 'MED-ANES-006'
   RETURNING id INTO v_anes;

  -- Seed coverage contracts (idempotent via contract_number + asset_id check)
  IF v_vent IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.asset_contracts WHERE company_id = v_comp_id AND asset_id = v_vent AND contract_number = 'CMC-XYZ-2026-001'
  ) THEN
    INSERT INTO app.asset_contracts (
      company_id, asset_id, contract_type, contract_number, vendor_name, coverage_scope,
      start_date, end_date, annual_cost, currency, sla_response_hours, sla_uptime_pct, status, notes, created_by, updated_by
    ) VALUES (
      v_comp_id, v_vent, 'cmc', 'CMC-XYZ-2026-001', 'Drager Medical Systems',
      'Comprehensive parts, preventive maintenance, O2 sensor & flow transducer calibration',
      current_date - 347, current_date + 18, 4200.00, 'USD', 4, 99.00, 'active',
      'Priority ICU SLA — renewal quote requested from vendor.', v_admin_id, v_admin_id
    );
  END IF;

  IF v_def IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.asset_contracts WHERE company_id = v_comp_id AND asset_id = v_def AND contract_number = 'AMC-XYZ-2026-003'
  ) THEN
    INSERT INTO app.asset_contracts (
      company_id, asset_id, contract_type, contract_number, vendor_name, coverage_scope,
      start_date, end_date, annual_cost, currency, sla_response_hours, sla_uptime_pct, status, notes, created_by, updated_by
    ) VALUES (
      v_comp_id, v_def, 'amc', 'AMC-XYZ-2026-003', 'Zoll Lifesaving Care',
      'Bi-annual energy discharge verification, battery health test & firmware updates',
      current_date - 320, current_date + 45, 1850.00, 'USD', 6, 98.50, 'active',
      'ER trauma bay standby coverage.', v_admin_id, v_admin_id
    );
  END IF;

  IF v_ct IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.asset_contracts WHERE company_id = v_comp_id AND asset_id = v_ct AND contract_number = 'CMC-XYZ-2026-005'
  ) THEN
    INSERT INTO app.asset_contracts (
      company_id, asset_id, contract_type, contract_number, vendor_name, coverage_scope,
      start_date, end_date, annual_cost, currency, sla_response_hours, sla_uptime_pct, status, notes, created_by, updated_by
    ) VALUES (
      v_comp_id, v_ct, 'cmc', 'CMC-XYZ-2026-005', 'GE HealthCare Imaging',
      'Full tube & detector coverage, quarterly QA phantom checks, 24x7 remote diagnostics',
      current_date - 343, current_date + 22, 28500.00, 'USD', 4, 98.50, 'active',
      'High-value radiology contract — review uptime SLA before renewal.', v_admin_id, v_admin_id
    );
  END IF;

  IF v_mon IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.asset_contracts WHERE company_id = v_comp_id AND asset_id = v_mon AND contract_number = 'WRN-XYZ-2026-002'
  ) THEN
    INSERT INTO app.asset_contracts (
      company_id, asset_id, contract_type, contract_number, vendor_name, coverage_scope,
      start_date, end_date, annual_cost, currency, sla_response_hours, sla_uptime_pct, status, notes, created_by, updated_by
    ) VALUES (
      v_comp_id, v_mon, 'warranty', 'WRN-XYZ-2026-002', 'Philips Healthcare',
      'OEM manufacturer warranty covering mainboard, display & SpO2/ECG modules',
      current_date - 185, current_date + 180, 0.00, 'USD', 8, 98.00, 'active',
      'Included with capital purchase.', v_admin_id, v_admin_id
    );
  END IF;

  IF v_pmp IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.asset_contracts WHERE company_id = v_comp_id AND asset_id = v_pmp AND contract_number = 'LSE-XYZ-2026-004'
  ) THEN
    INSERT INTO app.asset_contracts (
      company_id, asset_id, contract_type, contract_number, vendor_name, coverage_scope,
      start_date, end_date, annual_cost, currency, sla_response_hours, sla_uptime_pct, status, notes, created_by, updated_by
    ) VALUES (
      v_comp_id, v_pmp, 'lease', 'LSE-XYZ-2026-004', 'B. Braun Medical Leasing',
      'Operating lease including loaner swap within 24h on pump failure',
      current_date - 280, current_date + 85, 960.00, 'USD', 24, 99.00, 'active',
      'Option to buy out or renew at end of term.', v_admin_id, v_admin_id
    );
  END IF;

  IF v_anes IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.asset_contracts WHERE company_id = v_comp_id AND asset_id = v_anes AND contract_number = 'CAL-XYZ-2026-006'
  ) THEN
    INSERT INTO app.asset_contracts (
      company_id, asset_id, contract_type, contract_number, vendor_name, coverage_scope,
      start_date, end_date, annual_cost, currency, sla_response_hours, sla_uptime_pct, status, notes, created_by, updated_by
    ) VALUES (
      v_comp_id, v_anes, 'calibration', 'CAL-XYZ-2026-006', 'MedCert BioLabs (NABL)',
      'Traceable vaporizer output, pressure & leak-rate calibration per NABH/ISO 17025',
      current_date - 310, current_date + 55, 2100.00, 'USD', 12, 99.00, 'active',
      'Includes stamped calibration certificates for OT audits.', v_admin_id, v_admin_id
    );
  END IF;

  -- Seed calibration certificates (idempotent via certificate_number + asset_id check)
  IF v_vent IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.asset_calibrations WHERE company_id = v_comp_id AND asset_id = v_vent AND certificate_number = 'NABH-CAL-2026-101'
  ) THEN
    INSERT INTO app.asset_calibrations (
      company_id, asset_id, calibrated_at, next_due_date, result, certificate_number,
      calibrated_by, lab_name, standard_ref, notes, recorded_by
    ) VALUES (
      v_comp_id, v_vent, now() - interval '192 days', current_date - 12, 'pass', 'NABH-CAL-2026-101',
      'R. Sundaram (BME)', 'MedCert BioLabs', 'NABH / ISO 17025',
      'Flow, tidal volume, PEEP and O2 FiO2 verified within +/-2%. Next calibration now OVERDUE.', v_admin_id
    );
  END IF;

  IF v_def IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.asset_calibrations WHERE company_id = v_comp_id AND asset_id = v_def AND certificate_number = 'NABH-CAL-2026-203'
  ) THEN
    INSERT INTO app.asset_calibrations (
      company_id, asset_id, calibrated_at, next_due_date, result, certificate_number,
      calibrated_by, lab_name, standard_ref, notes, recorded_by
    ) VALUES (
      v_comp_id, v_def, now() - interval '164 days', current_date + 16, 'pass', 'NABH-CAL-2026-203',
      'A. Krishnan (BME)', 'MedCert BioLabs', 'IEC 60601-2-4 / NABH',
      'Biphasic energy output checked at 50J, 120J, 200J. Schedule re-calibration soon.', v_admin_id
    );
  END IF;

  IF v_ct IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.asset_calibrations WHERE company_id = v_comp_id AND asset_id = v_ct AND certificate_number = 'NABH-CAL-2026-305'
  ) THEN
    INSERT INTO app.asset_calibrations (
      company_id, asset_id, calibrated_at, next_due_date, result, certificate_number,
      calibrated_by, lab_name, standard_ref, notes, recorded_by
    ) VALUES (
      v_comp_id, v_ct, now() - interval '105 days', current_date + 75, 'pass', 'NABH-CAL-2026-305',
      'GE Field Physicist', 'AERB / GE HealthCare', 'AERB QA / JCI FMS',
      'CTDIvol, slice thickness, Hounsfield linearity and laser alignment passed.', v_admin_id
    );
  END IF;

  IF v_mon IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.asset_calibrations WHERE company_id = v_comp_id AND asset_id = v_mon AND certificate_number = 'NABH-CAL-2026-402'
  ) THEN
    INSERT INTO app.asset_calibrations (
      company_id, asset_id, calibrated_at, next_due_date, result, certificate_number,
      calibrated_by, lab_name, standard_ref, notes, recorded_by
    ) VALUES (
      v_comp_id, v_mon, now() - interval '225 days', current_date + 140, 'pass', 'NABH-CAL-2026-402',
      'R. Sundaram (BME)', 'XYZ In-House BME Lab', 'NABH / ISO 17025',
      'ECG, NIBP, SpO2 simulator verification passed.', v_admin_id
    );
  END IF;

  IF v_anes IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.asset_calibrations WHERE company_id = v_comp_id AND asset_id = v_anes AND certificate_number = 'NABH-CAL-2026-506'
  ) THEN
    INSERT INTO app.asset_calibrations (
      company_id, asset_id, calibrated_at, next_due_date, result, certificate_number,
      calibrated_by, lab_name, standard_ref, notes, recorded_by
    ) VALUES (
      v_comp_id, v_anes, now() - interval '155 days', current_date + 25, 'pass', 'NABH-CAL-2026-506',
      'M. Venkat (BME)', 'MedCert BioLabs', 'NABH / ISO 80601-2-13',
      'Vaporizer concentration & circuit leak test passed.', v_admin_id
    );
  END IF;
END $$;
