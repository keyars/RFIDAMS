-- ============================================================================
-- Migration 0031: The Reports catalogue as designed (28 reports in 8 groups)
-- ============================================================================

ALTER TABLE app.report_definitions DROP CONSTRAINT IF EXISTS report_definitions_group_key_check;
ALTER TABLE app.report_definitions
  ADD COLUMN view_type text NOT NULL DEFAULT 'list' CHECK (view_type IN ('graph', 'list', 'detail')),
  ADD COLUMN sort_order integer NOT NULL DEFAULT 0,
  ADD COLUMN description text,
  ADD COLUMN is_active boolean NOT NULL DEFAULT true;

-- Keys from the first seed are kept (rows may reference them) but hidden
UPDATE app.report_definitions SET is_active = false;

INSERT INTO app.report_definitions (key, group_key, title, required_permission, default_filters, supports_chart, view_type, sort_order, description, is_active)
VALUES
  ('asset_register', 'register', 'Asset register', 'asset.read', '{}', false, 'list', 101, 'Every asset with its location, custodian and status', true),
  ('assets_by_location', 'register', 'Assets by location', 'asset.read', '{}', true, 'graph', 102, 'Assets, tagging and missing by branch or location', true),
  ('assets_by_category', 'register', 'Assets by category', 'asset.read', '{}', true, 'graph', 103, 'Asset mix by category and sub-category', true),
  ('assets_by_custodian', 'register', 'Assets by custodian', 'asset.read', '{}', false, 'list', 104, 'What each employee holds', true),
  ('asset_history', 'register', 'Asset history', 'asset.read', '{}', false, 'detail', 105, 'Everything that happened to one asset', true),

  ('tagging_progress', 'tagging', 'Tagging progress', 'tag.read', '{}', true, 'graph', 201, 'Tagged and not tagged by branch', true),
  ('untagged_assets', 'tagging', 'Untagged assets', 'tag.read', '{}', false, 'list', 202, 'Assets still waiting for a tag', true),
  ('tag_replacements', 'tagging', 'Tag replacements', 'tag.read', '{"period":"last_12_months"}', false, 'list', 203, 'Old and new tags and why they changed', true),
  ('voided_labels', 'tagging', 'Voided and unapplied labels', 'tag.read', '{"period":"last_12_months"}', true, 'graph', 204, 'Print batches against applied tags', true),

  ('audit_coverage_by_branch', 'audits', 'Audit coverage and accuracy by branch', 'audit.read', '{"period":"this_month"}', true, 'graph', 301, 'How much was audited and how much was found', true),
  ('audit_detail', 'audits', 'Audit detail', 'audit.read', '{}', false, 'detail', 302, 'Counts and every result of one audit session', true),
  ('audit_comparison', 'audits', 'Audit comparison', 'audit.read', '{"period":"this_month","compare":"last_month"}', true, 'graph', 303, 'Two periods side by side', true),
  ('counter_productivity', 'audits', 'Counter productivity', 'audit.read', '{"period":"last_quarter_to_date"}', true, 'graph', 304, 'Sessions, reads and speed per counter', true),

  ('missing_assets_aging', 'missing', 'Missing assets with aging', 'missing.read', '{}', true, 'graph', 401, 'What is missing and for how long', true),
  ('recovered_assets', 'missing', 'Recovered assets', 'missing.read', '{"period":"last_12_months"}', true, 'graph', 402, 'What came back, where and how', true),
  ('write_off_register', 'missing', 'Write-off register', 'missing.read', '{"period":"last_12_months"}', false, 'list', 403, 'Write-off requests and their approvals', true),

  ('transfers_in_transit', 'movements', 'Transfers and in transit', 'operation.read', '{"period":"last_12_months"}', false, 'list', 501, 'Transfers with discrepancies and days on the road', true),
  ('location_moves', 'movements', 'Location moves', 'operation.read', '{"period":"last_12_months"}', false, 'list', 502, 'Every recorded change of location', true),
  ('checkouts_overdue', 'movements', 'Check-outs and overdue', 'operation.read', '{}', false, 'list', 503, 'Items out with employees', true),
  ('employee_clearance', 'movements', 'Employee clearance', 'operation.read', '{}', false, 'detail', 504, 'What one employee still has to return', true),

  ('maintenance_due', 'maintenance', 'Due and overdue maintenance', 'operation.read', '{}', false, 'list', 601, 'Maintenance that is due or late', true),
  ('service_cost', 'maintenance', 'Service cost', 'operation.read', '{"period":"last_12_months"}', true, 'graph', 602, 'Service jobs and cost over time', true),
  ('warranty_expiry', 'maintenance', 'Warranty and certificate expiry', 'asset.read', '{}', false, 'list', 603, 'Cover and certificates about to end', true),

  ('depreciation_schedule', 'finance', 'Depreciation schedule', 'asset.view_financial', '{"period":"this_year"}', true, 'graph', 701, 'Calculated depreciation by month', true),
  ('book_value_by_gl', 'finance', 'Book value by GL', 'asset.view_financial', '{}', true, 'graph', 702, 'Cost and book value per GL account', true),
  ('additions_disposals', 'finance', 'Additions and disposals', 'asset.view_financial', '{"period":"last_12_months"}', true, 'graph', 703, 'What was bought and what left', true),

  ('handheld_usage', 'system', 'Handheld usage and sync', 'device.read', '{"period":"last_quarter_to_date"}', true, 'graph', 801, 'How each handheld is used and when it last synced', true),
  ('user_activity', 'system', 'User activity', 'activity.read', '{"period":"last_month_to_date"}', false, 'list', 802, 'Who did what', true)
ON CONFLICT (key) DO UPDATE SET
  group_key = EXCLUDED.group_key,
  title = EXCLUDED.title,
  required_permission = EXCLUDED.required_permission,
  default_filters = EXCLUDED.default_filters,
  supports_chart = EXCLUDED.supports_chart,
  view_type = EXCLUDED.view_type,
  sort_order = EXCLUDED.sort_order,
  description = EXCLUDED.description,
  is_active = true;
