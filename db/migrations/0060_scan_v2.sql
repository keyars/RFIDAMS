-- 0060_scan_v2.sql: Scan module v2 (Audit, Assign tags, Verify) — backwards-safe schema additions (§3 D1-D14)

-- D4: audit_result enum
ALTER TYPE app.audit_result ADD VALUE IF NOT EXISTS 'not_tagged';

-- D5: audit_action enum
ALTER TYPE app.audit_action ADD VALUE IF NOT EXISTS 'tag_assigned';
ALTER TYPE app.audit_action ADD VALUE IF NOT EXISTS 'tag_changed';
ALTER TYPE app.audit_action ADD VALUE IF NOT EXISTS 'seen_no_tag';
ALTER TYPE app.audit_action ADD VALUE IF NOT EXISTS 'not_here';

-- D6: tag_bind_method enum
ALTER TYPE app.tag_bind_method ADD VALUE IF NOT EXISTS 'code_then_tag';
ALTER TYPE app.tag_bind_method ADD VALUE IF NOT EXISTS 'label_code_scan';

-- D10: asset_event_type enum
ALTER TYPE app.asset_event_type ADD VALUE IF NOT EXISTS 'verified';

-- D11: read_classification enum
ALTER TYPE app.read_classification ADD VALUE IF NOT EXISTS 'old_tag';
ALTER TYPE app.read_classification ADD VALUE IF NOT EXISTS 'weak';

-- D8: tag_replace_reason enum
DO $$
BEGIN
  CREATE TYPE app.tag_replace_reason AS ENUM ('damaged', 'lost', 'wrong_tag', 'other');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- D1, D2, D3: scan_sessions
ALTER TABLE app.scan_sessions
  ADD COLUMN IF NOT EXISTS not_tagged_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tag_method app.tag_bind_method,
  ADD COLUMN IF NOT EXISTS print_batch_id uuid REFERENCES app.print_batches(id);

ALTER TABLE app.scan_sessions DROP CONSTRAINT IF EXISTS scan_sessions_location_chosen_by_check;
ALTER TABLE app.scan_sessions
  ADD CONSTRAINT scan_sessions_location_chosen_by_check
  CHECK (location_chosen_by IN ('list', 'search', 'qr_scan', 'location_tag_scan', 'task'));

ALTER TABLE app.audit_results DROP CONSTRAINT IF EXISTS chk_audit_results_action_for_result;
ALTER TABLE app.audit_results
  ADD CONSTRAINT chk_audit_results_action_for_result
  CHECK (
    ((result = 'found'::app.audit_result) AND (action_taken = ANY (ARRAY['none'::app.audit_action, 'tag_changed'::app.audit_action])))
    OR ((result = 'missing'::app.audit_result) AND (action_taken = ANY (ARRAY['none'::app.audit_action, 'confirmed_missing'::app.audit_action, 'tag_changed'::app.audit_action, 'reported'::app.audit_action, 'ignored'::app.audit_action])))
    OR ((result = 'unknown'::app.audit_result) AND (action_taken = ANY (ARRAY['none'::app.audit_action, 'linked_existing_asset'::app.audit_action, 'created_new_asset'::app.audit_action, 'reported'::app.audit_action, 'ignored'::app.audit_action])))
    OR ((result = 'found_from_lost'::app.audit_result) AND (action_taken = ANY (ARRAY['none'::app.audit_action, 'marked_found'::app.audit_action, 'marked_misplaced'::app.audit_action, 'reported'::app.audit_action, 'ignored'::app.audit_action])))
    OR ((result = 'misplaced'::app.audit_result) AND (action_taken = ANY (ARRAY['none'::app.audit_action, 'department_changed'::app.audit_action, 'flagged_to_return'::app.audit_action, 'reported'::app.audit_action, 'ignored'::app.audit_action])))
    OR ((result = 'not_tagged'::app.audit_result) AND (action_taken = ANY (ARRAY['none'::app.audit_action, 'tag_assigned'::app.audit_action, 'seen_no_tag'::app.audit_action, 'not_here'::app.audit_action, 'reported'::app.audit_action, 'ignored'::app.audit_action])))
  );

UPDATE app.scan_sessions
   SET location_chosen_by = 'qr_scan'
 WHERE location_chosen_by = 'location_tag_scan';

-- D7, D8: asset_tags label codes & replace reason
ALTER TABLE app.asset_tags
  ADD COLUMN IF NOT EXISTS label_barcode text,
  ADD COLUMN IF NOT EXISTS label_qr text,
  ADD COLUMN IF NOT EXISTS replace_reason app.tag_replace_reason,
  ADD COLUMN IF NOT EXISTS replace_note text;

CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_tags_label_barcode
  ON app.asset_tags (company_id, label_barcode)
  WHERE label_barcode IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_tags_label_qr
  ON app.asset_tags (company_id, label_qr)
  WHERE label_qr IS NOT NULL;

-- D9: print_batch_items label codes (backfilled with epc_planned)
ALTER TABLE app.print_batch_items
  ADD COLUMN IF NOT EXISTS label_barcode text,
  ADD COLUMN IF NOT EXISTS label_qr text;

UPDATE app.print_batch_items
   SET label_barcode = COALESCE(label_barcode, epc_planned),
       label_qr = COALESCE(label_qr, epc_planned)
 WHERE label_barcode IS NULL OR label_qr IS NULL;

CREATE INDEX IF NOT EXISTS ix_print_batch_items_label_qr
  ON app.print_batch_items (company_id, label_qr)
  WHERE label_qr IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_print_batch_items_label_barcode
  ON app.print_batch_items (company_id, label_barcode)
  WHERE label_barcode IS NOT NULL;

-- D12: device_profiles weak_read_dbm (default -65)
ALTER TABLE app.device_profiles
  ADD COLUMN IF NOT EXISTS weak_read_dbm smallint NOT NULL DEFAULT -65;

-- D13: scan_reads source ('rfid' | 'label_code')
ALTER TABLE app.scan_reads
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'rfid';

-- D14 & §7 performance indexes for location QR & subtree counts
CREATE INDEX IF NOT EXISTS ix_locations_qr
  ON app.locations (company_id, upper(location_tag_qr))
  WHERE location_tag_qr IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_assets_loc_tag_state
  ON app.assets (company_id, location_id, tag_state)
  WHERE is_active;
