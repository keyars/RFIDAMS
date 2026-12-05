-- ============================================================================
-- Migration 0021: Audits live (plan status + generator cursor, review decisions)
-- Reference: audits_implementation_plan.md §5
-- ============================================================================

ALTER TABLE app.audit_plans
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'ended')),
  ADD COLUMN IF NOT EXISTS generated_through date,
  ADD COLUMN IF NOT EXISTS paused_at timestamptz,
  ADD COLUMN IF NOT EXISTS ended_reason text,
  ADD COLUMN IF NOT EXISTS default_device_id uuid REFERENCES app.devices(id) ON DELETE RESTRICT;

UPDATE app.audit_plans SET status = CASE WHEN is_active THEN 'active' ELSE 'ended' END WHERE status = 'active' AND NOT is_active;

ALTER TABLE app.audit_tasks
  ADD COLUMN IF NOT EXISTS cancel_reason text;

CREATE INDEX IF NOT EXISTS idx_audit_tasks_plan_due ON app.audit_tasks (company_id, plan_id, due_date);
CREATE INDEX IF NOT EXISTS idx_audit_tasks_location_open ON app.audit_tasks (company_id, location_id, status);

ALTER TABLE app.audit_results
  ADD COLUMN IF NOT EXISTS review_decision text CHECK (review_decision IS NULL OR review_decision IN ('mark_missing', 're_audit', 'watchlist', 'accept')),
  ADD COLUMN IF NOT EXISTS review_note text,
  ADD COLUMN IF NOT EXISTS watchlist_id uuid REFERENCES app.watchlists(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS read_count integer,
  ADD COLUMN IF NOT EXISTS rssi_best smallint,
  ADD COLUMN IF NOT EXISTS seen_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_audit_results_session_result_asset ON app.audit_results (session_id, result, asset_id);

ALTER TABLE app.scan_sessions
  ADD COLUMN IF NOT EXISTS counter_note text;

-- One summary row per (company, branch, day) so approvals can upsert
DELETE FROM app.summary_audit_daily a
 USING app.summary_audit_daily b
 WHERE a.company_id = b.company_id AND a.branch_id = b.branch_id AND a.day = b.day AND a.id > b.id;
CREATE UNIQUE INDEX IF NOT EXISTS uq_summary_audit_daily_branch_day
  ON app.summary_audit_daily (company_id, branch_id, day);

-- Numbering must continue after the seeded codes
UPDATE app.numbering_rules SET next_value = GREATEST(next_value, 3) WHERE id_kind = 'audit_plan' AND branch_id IS NULL;
UPDATE app.numbering_rules SET next_value = GREATEST(next_value, 500) WHERE id_kind = 'audit_session' AND branch_id IS NULL;

-- Seeded plans: split into room-level tasks (branch-wide tasks are too large to count)
UPDATE app.audit_plans
   SET split_large_locations = true,
       split_threshold = COALESCE(split_threshold, 3000),
       tolerance_pct = COALESCE(tolerance_pct, 1.00)
 WHERE plan_code IN ('AP-0001', 'AP-0002');
