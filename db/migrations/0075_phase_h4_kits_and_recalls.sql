-- ============================================================================
-- Migration 0075: Phase H4 — Parent–Child Equipment Kits & Recall Quarantine
-- 100% additive & idempotent. Never touches ACME-UAE.
-- ============================================================================

CREATE TABLE IF NOT EXISTS app.recall_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  title text NOT NULL,
  search_query text NOT NULL,
  serial_prefix text,
  reason text NOT NULL,
  affected_asset_ids uuid[] NOT NULL DEFAULT '{}',
  affected_count integer NOT NULL DEFAULT 0 CHECK (affected_count >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'resolved')),
  issued_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  resolved_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_recall_events_company_status
  ON app.recall_events (company_id, status, created_at DESC);

DROP TRIGGER IF EXISTS trg_recall_events_updated_at ON app.recall_events;
CREATE TRIGGER trg_recall_events_updated_at
  BEFORE UPDATE ON app.recall_events
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE app.recall_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.recall_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS recall_events_tenant ON app.recall_events;
CREATE POLICY recall_events_tenant ON app.recall_events
  USING (company_id = app.current_company_id())
  WITH CHECK (company_id = app.current_company_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON app.recall_events TO app_api, app_worker;
GRANT SELECT ON app.recall_events TO app_readonly;

-- Seed realistic Parent–Child equipment kits (using existing parent_asset_id) across demo orgs
DO $$
DECLARE
  v_comp_id uuid;
  v_parent uuid;
  v_child uuid;
  v_pairs jsonb := '[
    { "code": "HEALTH", "parent": "MED-VENT-001", "child": "MED-MON-002" },
    { "code": "HEALTH", "parent": "MED-ANES-006", "child": "MED-PMP-004" },
    { "code": "CORPIT", "parent": "IT-SRV-003", "child": "IT-SW-002" },
    { "code": "MFG", "parent": "MFG-CNC-001", "child": "MFG-TRQ-004" },
    { "code": "EDU", "parent": "EDU-ARM-005", "child": "EDU-OSC-004" }
  ]'::jsonb;
  v_p jsonb;
BEGIN
  FOR v_p IN SELECT * FROM jsonb_array_elements(v_pairs) LOOP
    SELECT id INTO v_comp_id FROM app.companies WHERE code = (v_p->>'code') LIMIT 1;
    IF v_comp_id IS NULL THEN CONTINUE; END IF;
    SELECT id INTO v_parent FROM app.assets WHERE company_id = v_comp_id AND asset_code = (v_p->>'parent') LIMIT 1;
    SELECT id INTO v_child FROM app.assets WHERE company_id = v_comp_id AND asset_code = (v_p->>'child') LIMIT 1;
    IF v_parent IS NOT NULL AND v_child IS NOT NULL THEN
      UPDATE app.assets
         SET parent_asset_id = v_parent
       WHERE id = v_child AND parent_asset_id IS NULL;
    END IF;
  END LOOP;
END $$;
