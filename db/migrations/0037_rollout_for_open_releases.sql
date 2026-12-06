-- ============================================================================
-- Migration 0037: A release that is rolling out has a rollout row and a pilot group
-- ============================================================================

-- Handhelds already running a version still being rolled out are its pilot group
UPDATE app.devices d SET is_pilot = true
  FROM app.apk_releases r
 WHERE r.company_id = d.company_id AND r.status IN ('rolling_out', 'paused') AND d.app_version_code = r.version_code;

INSERT INTO app.apk_rollouts (company_id, release_id, target, percent, paused, created_by, updated_by)
SELECT r.company_id, r.id, 'group', 100, r.status = 'paused', r.created_by, r.created_by
  FROM app.apk_releases r
 WHERE r.status IN ('rolling_out', 'paused') AND NOT EXISTS (SELECT 1 FROM app.apk_rollouts o WHERE o.release_id = r.id);
