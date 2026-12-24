-- ============================================================================
-- Migration 0073: Phase H2 — Breakdown SLA / Uptime % (MTTR / MTBF) Tracking
--                 & Rich Idle / Downtime Seed Data Across All 10 Demo Orgs
-- 100% additive & idempotent. Never touches ACME-UAE.
-- ============================================================================

-- 1. Equipment Breakdown & Downtime SLA Ledger
CREATE TABLE IF NOT EXISTS app.asset_downtime_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE CASCADE,
  reported_at timestamptz NOT NULL DEFAULT now(),
  vendor_responded_at timestamptz,
  restored_at timestamptz,
  downtime_minutes integer NOT NULL DEFAULT 0 CHECK (downtime_minutes >= 0),
  vendor_name text,
  sla_target_hours integer CHECK (sla_target_hours IS NULL OR sla_target_hours > 0),
  sla_breached boolean NOT NULL DEFAULT false,
  cause text,
  resolution text,
  repair_cost numeric(14,2) DEFAULT 0,
  currency char(3) DEFAULT 'USD',
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'vendor_responded', 'restored')),
  reported_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_asset_downtime_company_status
  ON app.asset_downtime_logs (company_id, status, reported_at DESC);

CREATE INDEX IF NOT EXISTS idx_asset_downtime_asset
  ON app.asset_downtime_logs (company_id, asset_id, reported_at DESC);

DROP TRIGGER IF EXISTS trg_asset_downtime_updated_at ON app.asset_downtime_logs;
CREATE TRIGGER trg_asset_downtime_updated_at
  BEFORE UPDATE ON app.asset_downtime_logs
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE app.asset_downtime_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.asset_downtime_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS asset_downtime_logs_tenant ON app.asset_downtime_logs;
CREATE POLICY asset_downtime_logs_tenant ON app.asset_downtime_logs
  USING (company_id = app.current_company_id())
  WITH CHECK (company_id = app.current_company_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON app.asset_downtime_logs TO app_api, app_worker;
GRANT SELECT ON app.asset_downtime_logs TO app_readonly;

-- 2. Seed realistic breakdown/downtime + idle high-value signals across demo orgs
DO $$
DECLARE
  v_seed jsonb := '[
    {
      "code": "HEALTH",
      "idle_asset": "MED-MON-002",
      "logs": [
        { "asset": "MED-VENT-001", "vendor": "Drager Medical Systems", "sla_h": 4, "reported_days": 14, "resp_h": 3, "down_h": 6, "cost": 1850, "status": "restored", "cause": "Expiratory flow sensor drift during self-test", "res": "Sensor cartridge replaced and flow calibrated" },
        { "asset": "MED-ANES-006", "vendor": "MedCert BioLabs (NABL)", "sla_h": 8, "reported_days": 2, "resp_h": 11, "down_h": 0, "cost": 0, "status": "vendor_responded", "cause": "O2 flush valve sticking on pre-op leak check", "res": "Vendor engineer ordered replacement valve kit" }
      ],
      "extra_usage": [
        { "asset": "MED-DEF-003", "count": 42, "mins": 1680 },
        { "asset": "MED-PMP-004", "count": 115, "mins": 13800 },
        { "asset": "MED-CT-005", "count": 320, "mins": 19200 },
        { "asset": "MED-VENT-001", "count": 88, "mins": 52800 }
      ]
    },
    {
      "code": "MFG",
      "idle_asset": "MFG-TRQ-004",
      "logs": [
        { "asset": "MFG-CNC-001", "vendor": "Haas Automation India", "sla_h": 8, "reported_days": 11, "resp_h": 6, "down_h": 14, "cost": 4600, "status": "restored", "cause": "Spindle cooling pump tripped on thermal overload", "res": "Pump seal replaced and coolant line flushed" },
        { "asset": "MFG-FLT-002", "vendor": "Toyota Material Handling", "sla_h": 12, "reported_days": 1, "resp_h": null, "down_h": 0, "cost": 0, "status": "open", "cause": "Hydraulic hose weeping near mast tilt cylinder", "res": null }
      ],
      "extra_usage": [
        { "asset": "MFG-CNC-001", "count": 210, "mins": 62000 },
        { "asset": "MFG-CMM-003", "count": 95, "mins": 14250 },
        { "asset": "MFG-CMP-005", "count": 180, "mins": 74000 }
      ]
    },
    {
      "code": "CORPIT",
      "idle_asset": "IT-VID-005",
      "logs": [
        { "asset": "IT-SRV-003", "vendor": "Dell Technologies Enterprise", "sla_h": 4, "reported_days": 18, "resp_h": 2, "down_h": 3, "cost": 920, "status": "restored", "cause": "RAID controller battery degraded warning", "res": "Hot-swapped PERC battery module under ProSupport Plus" },
        { "asset": "IT-PRJ-004", "vendor": "OClock IT Desk", "sla_h": 24, "reported_days": 3, "resp_h": 5, "down_h": 0, "cost": 0, "status": "vendor_responded", "cause": "HDMI auto-switching intermittent in Boardroom", "res": "Replacement HDMI matrix cable scheduled" }
      ],
      "extra_usage": [
        { "asset": "IT-MBP-001", "count": 140, "mins": 48000 },
        { "asset": "IT-SRV-003", "count": 365, "mins": 525600 },
        { "asset": "IT-SW-002", "count": 365, "mins": 525600 }
      ]
    },
    {
      "code": "HOSP",
      "idle_asset": "HSP-CRT-005",
      "logs": [
        { "asset": "HSP-CHL-002", "vendor": "Trane Commercial HVAC", "sla_h": 4, "reported_days": 9, "resp_h": 7, "down_h": 12, "cost": 3800, "status": "restored", "cause": "Condenser fan VFD fault during peak afternoon load", "res": "Replaced VFD board and balanced airflow" }
      ],
      "extra_usage": [
        { "asset": "HSP-OVN-001", "count": 290, "mins": 42000 },
        { "asset": "HSP-CHL-002", "count": 360, "mins": 216000 }
      ]
    },
    {
      "code": "EDU",
      "idle_asset": "EDU-DSP-003",
      "logs": [
        { "asset": "EDU-3DP-002", "vendor": "UltiMaker Support", "sla_h": 24, "reported_days": 7, "resp_h": 12, "down_h": 18, "cost": 420, "status": "restored", "cause": "Hotend thermistor open circuit", "res": "Replaced print core AA 0.4" }
      ],
      "extra_usage": [
        { "asset": "EDU-MIC-001", "count": 112, "mins": 16800 },
        { "asset": "EDU-ARM-005", "count": 84, "mins": 12600 }
      ]
    },
    {
      "code": "LOG",
      "idle_asset": "LOG-WRP-005",
      "logs": [
        { "asset": "LOG-PLT-002", "vendor": "Crown Equipment Care", "sla_h": 8, "reported_days": 6, "resp_h": 10, "down_h": 16, "cost": 680, "status": "restored", "cause": "Drive wheel caster bearing seized", "res": "Swapped urethane caster assembly" }
      ],
      "extra_usage": [
        { "asset": "LOG-RCH-001", "count": 280, "mins": 84000 },
        { "asset": "LOG-TMP-003", "count": 365, "mins": 525600 }
      ]
    },
    {
      "code": "CONST",
      "idle_asset": "CST-CMP-004",
      "logs": [
        { "asset": "CST-GEN-001", "vendor": "Caterpillar Power Care", "sla_h": 6, "reported_days": 15, "resp_h": 4, "down_h": 9, "cost": 1650, "status": "restored", "cause": "AVR voltage regulator fault on night shift", "res": "Replaced AVR module and ran 2h load bank test" }
      ],
      "extra_usage": [
        { "asset": "CST-GEN-001", "count": 195, "mins": 70200 },
        { "asset": "CST-TOT-002", "count": 110, "mins": 19800 }
      ]
    },
    {
      "code": "PHARMA",
      "idle_asset": "PHR-PCR-004",
      "logs": [
        { "asset": "PHR-HPL-001", "vendor": "Agilent Technologies", "sla_h": 4, "reported_days": 12, "resp_h": 3, "down_h": 7, "cost": 2400, "status": "restored", "cause": "Quaternary pump seal leak failing pressure test", "res": "Replaced piston seals and re-qualified flow" }
      ],
      "extra_usage": [
        { "asset": "PHR-HPL-001", "count": 420, "mins": 50400 },
        { "asset": "PHR-FRZ-002", "count": 365, "mins": 525600 }
      ]
    },
    {
      "code": "RETAIL",
      "idle_asset": "RTL-SGN-002",
      "logs": [
        { "asset": "RTL-POS-001", "vendor": "Toshiba Commerce Care", "sla_h": 8, "reported_days": 5, "resp_h": 4, "down_h": 6, "cost": 310, "status": "restored", "cause": "Thermal receipt cutter jammed at peak checkout", "res": "Replaced printhead cutter assembly" }
      ],
      "extra_usage": [
        { "asset": "RTL-POS-001", "count": 365, "mins": 175200 },
        { "asset": "RTL-MOB-005", "count": 210, "mins": 25200 }
      ]
    },
    {
      "code": "ENERGY",
      "idle_asset": "ENR-MEG-005",
      "logs": [
        { "asset": "ENR-INV-002", "vendor": "SMA Solar Service", "sla_h": 6, "reported_days": 8, "resp_h": 8, "down_h": 11, "cost": 2150, "status": "restored", "cause": "Cooling fan #2 tachometer warning during peak load", "res": "Replaced DC cabinet fan assembly" }
      ],
      "extra_usage": [
        { "asset": "ENR-TRF-001", "count": 365, "mins": 525600 },
        { "asset": "ENR-UPS-003", "count": 365, "mins": 525600 }
      ]
    }
  ]'::jsonb;
  v_o jsonb;
  v_l jsonb;
  v_u jsonb;
  v_comp_id uuid;
  v_admin_id uuid;
  v_asset_id uuid;
  v_rep_at timestamptz;
  v_resp_at timestamptz;
  v_rest_at timestamptz;
  v_breach boolean;
BEGIN
  FOR v_o IN SELECT * FROM jsonb_array_elements(v_seed) LOOP
    SELECT id INTO v_comp_id FROM app.companies WHERE code = (v_o->>'code') LIMIT 1;
    IF v_comp_id IS NULL THEN CONTINUE; END IF;
    SELECT id INTO v_admin_id FROM app.users WHERE company_id = v_comp_id ORDER BY created_at ASC LIMIT 1;

    -- Mark 1 realistic high-value asset as idle (last used 42 days ago) so Idle Alerts appear
    IF (v_o->>'idle_asset') IS NOT NULL THEN
      UPDATE app.assets
         SET last_used_at = now() - interval '42 days',
             usage_count = GREATEST(usage_count, 2)
       WHERE company_id = v_comp_id AND asset_code = (v_o->>'idle_asset');
    END IF;

    -- Realistic cumulative usage counters for active equipment
    FOR v_u IN SELECT * FROM jsonb_array_elements(v_o->'extra_usage') LOOP
      UPDATE app.assets
         SET usage_count = GREATEST(usage_count, (v_u->>'count')::int),
             total_usage_minutes = GREATEST(total_usage_minutes, (v_u->>'mins')::int),
             last_used_at = COALESCE(last_used_at, now() - interval '1 day')
       WHERE company_id = v_comp_id AND asset_code = (v_u->>'asset');
    END LOOP;

    -- Seed breakdown / SLA downtime logs (idempotent by company + asset + cause)
    FOR v_l IN SELECT * FROM jsonb_array_elements(v_o->'logs') LOOP
      SELECT id INTO v_asset_id FROM app.assets WHERE company_id = v_comp_id AND asset_code = (v_l->>'asset') LIMIT 1;
      IF v_asset_id IS NULL THEN CONTINUE; END IF;
      IF EXISTS (
        SELECT 1 FROM app.asset_downtime_logs
         WHERE company_id = v_comp_id AND asset_id = v_asset_id AND cause = (v_l->>'cause')
      ) THEN CONTINUE; END IF;

      v_rep_at := now() - make_interval(days => (v_l->>'reported_days')::int);
      v_resp_at := CASE WHEN (v_l->>'resp_h') IS NOT NULL THEN v_rep_at + make_interval(hours => (v_l->>'resp_h')::int) ELSE NULL END;
      v_rest_at := CASE WHEN (v_l->>'status') = 'restored' THEN v_rep_at + make_interval(hours => (v_l->>'down_h')::int) ELSE NULL END;
      v_breach := (v_l->>'resp_h') IS NOT NULL AND (v_l->>'resp_h')::int > (v_l->>'sla_h')::int;

      INSERT INTO app.asset_downtime_logs (
        company_id, asset_id, reported_at, vendor_responded_at, restored_at,
        downtime_minutes, vendor_name, sla_target_hours, sla_breached,
        cause, resolution, repair_cost, currency, status, reported_by, updated_by
      ) VALUES (
        v_comp_id, v_asset_id, v_rep_at, v_resp_at, v_rest_at,
        CASE WHEN (v_l->>'status') = 'restored' THEN (v_l->>'down_h')::int * 60 ELSE 0 END,
        v_l->>'vendor', (v_l->>'sla_h')::int, v_breach,
        v_l->>'cause', v_l->>'res', (v_l->>'cost')::numeric, 'USD',
        v_l->>'status', v_admin_id, v_admin_id
      );
    END LOOP;
  END LOOP;
END $$;
