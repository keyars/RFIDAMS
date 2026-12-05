-- ============================================================================
-- Migration 0028: maintenance_due needs the standard columns its update trigger writes
-- ============================================================================

ALTER TABLE app.maintenance_due
  ADD COLUMN created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  ADD COLUMN updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  ADD COLUMN version integer NOT NULL DEFAULT 1;
