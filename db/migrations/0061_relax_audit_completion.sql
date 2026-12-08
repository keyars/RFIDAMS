-- 0061_relax_audit_completion.sql: Allow partial audits to submit/auto-approve without pending_action_count = 0,
-- and auto-approve any legacy submitted sessions / to_review tasks.

ALTER TABLE app.scan_sessions DROP CONSTRAINT IF EXISTS chk_scan_sessions_audit_completion;
ALTER TABLE app.scan_sessions
  ADD CONSTRAINT chk_scan_sessions_audit_completion
  CHECK (
    (purpose <> 'audit'::app.scan_purpose)
    OR (status <> ALL (ARRAY['submitted'::app.scan_session_status, 'approved'::app.scan_session_status, 'rejected'::app.scan_session_status]))
    OR (report_generated_at IS NOT NULL AND report_confirmed_by IS NOT NULL AND report_confirmed_at IS NOT NULL)
  );

UPDATE app.scan_sessions
   SET status = 'approved',
       reviewed_at = COALESCE(reviewed_at, now())
 WHERE purpose = 'audit' AND status = 'submitted';

UPDATE app.audit_tasks
   SET status = 'approved',
       approved_at = COALESCE(approved_at, now())
 WHERE status = 'to_review';
