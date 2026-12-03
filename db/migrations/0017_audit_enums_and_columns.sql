-- ============================================================================
-- Migration 0017: Audit completion & on_hold enums and columns
-- Reference: docs/DATABASE.md §3, §8, §8.2, §8.3, §8.5
-- ============================================================================

-- 1. Add 'on_hold' to audit_task_status and scan_session_status
ALTER TYPE app.audit_task_status ADD VALUE IF NOT EXISTS 'on_hold' AFTER 'in_progress';
ALTER TYPE app.scan_session_status ADD VALUE IF NOT EXISTS 'on_hold' AFTER 'finished';

-- 2. Replace app.audit_action with the updated 10-value enum
CREATE TYPE app.audit_action_v2 AS ENUM (
  'none',
  'confirmed_missing',
  'linked_existing_asset',
  'created_new_asset',
  'marked_found',
  'marked_misplaced',
  'department_changed',
  'flagged_to_return',
  'reported',
  'ignored'
);

ALTER TABLE app.audit_results ALTER COLUMN action_taken DROP DEFAULT;

ALTER TABLE app.audit_results
  ALTER COLUMN action_taken TYPE app.audit_action_v2
  USING (
    CASE action_taken::text
      WHEN 'none' THEN 'none'
      WHEN 'reported_missing' THEN 'confirmed_missing'
      WHEN 'registered' THEN 'created_new_asset'
      WHEN 'marked_recovered' THEN 'marked_found'
      WHEN 'moved_here' THEN 'department_changed'
      WHEN 'flagged_to_move' THEN 'flagged_to_return'
      WHEN 'sent_for_review' THEN 'reported'
      ELSE 'none'
    END
  )::app.audit_action_v2;

ALTER TABLE app.audit_results ALTER COLUMN action_taken SET DEFAULT 'none'::app.audit_action_v2;

DROP TYPE app.audit_action;
ALTER TYPE app.audit_action_v2 RENAME TO audit_action;

-- 3. Add final audit report & pending decision tracking columns to app.scan_sessions (§8.3)
ALTER TABLE app.scan_sessions
  ADD COLUMN IF NOT EXISTS pending_action_count integer NOT NULL DEFAULT 0 CHECK (pending_action_count >= 0),
  ADD COLUMN IF NOT EXISTS report_generated_at timestamptz,
  ADD COLUMN IF NOT EXISTS report_confirmed_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS report_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS report_file_id uuid REFERENCES app.files(id) ON DELETE RESTRICT;

-- 4. Add action_location_id and linked_asset_id to app.audit_results (§8.5)
ALTER TABLE app.audit_results
  ADD COLUMN IF NOT EXISTS action_location_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS linked_asset_id uuid REFERENCES app.assets(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_audit_results_pending
  ON app.audit_results (company_id, session_id)
  WHERE result IN ('missing', 'unknown', 'misplaced', 'found_from_lost')
    AND action_taken = 'none';
