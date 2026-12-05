-- ============================================================================
-- Migration 0034: Due maintenance in date order
-- ============================================================================

CREATE INDEX idx_maintenance_due_company_date ON app.maintenance_due (company_id, next_due_date, id);

ANALYZE app.maintenance_due;
