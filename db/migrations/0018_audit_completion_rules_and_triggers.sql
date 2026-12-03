-- ============================================================================
-- Migration 0018: Audit completion constraints, pending_action_count trigger,
--                 and updated location rewrite trigger
-- Reference: docs/DATABASE.md §8 (Audit completion rule), §8.2, §8.3, §8.5
-- ============================================================================

-- 1. Backfill any existing pre-migration rows so constraints apply cleanly on live DBs
--    (Any pre-existing submitted audit with unresolved missing items is transitioned to on_hold
--     unless already confirmed; confirmed items get report timestamps.)
UPDATE app.scan_sessions s
   SET pending_action_count = COALESCE((
         SELECT count(*)::integer
           FROM app.audit_results r
          WHERE r.session_id = s.id
            AND r.result IN ('missing', 'unknown', 'misplaced', 'found_from_lost')
            AND r.action_taken = 'none'
       ), 0);

UPDATE app.scan_sessions
   SET status = 'on_hold',
       submitted_at = NULL,
       report_generated_at = COALESCE(report_generated_at, finished_at, now()),
       report_confirmed_at = NULL,
       report_confirmed_by = NULL
 WHERE purpose = 'audit'
   AND status IN ('submitted', 'approved', 'rejected')
   AND (pending_action_count > 0 OR report_confirmed_at IS NULL OR report_confirmed_by IS NULL);

UPDATE app.audit_tasks t
   SET status = 'on_hold',
       submitted_at = NULL
  FROM app.scan_sessions s
 WHERE t.latest_session_id = s.id
   AND s.status = 'on_hold'
   AND t.status = 'to_review';

-- 2. Enforce audit completion rule on app.scan_sessions:
--    - Cannot be submitted/approved/rejected until pending_action_count = 0 AND report is generated & confirmed
--    - While on_hold, report_confirmed_at MUST remain NULL
ALTER TABLE app.scan_sessions
  ADD CONSTRAINT chk_scan_sessions_audit_completion CHECK (
    purpose <> 'audit'
    OR status NOT IN ('submitted', 'approved', 'rejected')
    OR (
      pending_action_count = 0
      AND report_generated_at IS NOT NULL
      AND report_confirmed_by IS NOT NULL
      AND report_confirmed_at IS NOT NULL
    )
  ),
  ADD CONSTRAINT chk_scan_sessions_on_hold_unconfirmed CHECK (
    status <> 'on_hold'
    OR report_confirmed_at IS NULL
  );

-- 3. Enforce valid (result -> action_taken) transitions & required link columns on app.audit_results
ALTER TABLE app.audit_results
  ADD CONSTRAINT chk_audit_results_action_for_result CHECK (
    (result = 'found' AND action_taken = 'none')
    OR (result = 'missing' AND action_taken IN ('none', 'confirmed_missing', 'reported', 'ignored'))
    OR (result = 'unknown' AND action_taken IN ('none', 'linked_existing_asset', 'created_new_asset', 'reported', 'ignored'))
    OR (result = 'found_from_lost' AND action_taken IN ('none', 'marked_found', 'marked_misplaced', 'reported', 'ignored'))
    OR (result = 'misplaced' AND action_taken IN ('none', 'department_changed', 'flagged_to_return', 'reported', 'ignored'))
  ),
  ADD CONSTRAINT chk_audit_results_linked_asset_required CHECK (
    action_taken NOT IN ('linked_existing_asset', 'created_new_asset')
    OR linked_asset_id IS NOT NULL
  ),
  ADD CONSTRAINT chk_audit_results_department_location_required CHECK (
    action_taken <> 'department_changed'
    OR action_location_id IS NOT NULL
  );

-- 4. Automatically maintain scan_sessions.pending_action_count from audit_results
CREATE OR REPLACE FUNCTION app.sync_session_pending_action_count() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_session_id uuid;
  v_pending integer;
BEGIN
  v_session_id := COALESCE(NEW.session_id, OLD.session_id);

  SELECT count(*)::integer
    INTO v_pending
    FROM app.audit_results
   WHERE session_id = v_session_id
     AND result IN ('missing', 'unknown', 'misplaced', 'found_from_lost')
     AND action_taken = 'none';

  UPDATE app.scan_sessions
     SET pending_action_count = v_pending
   WHERE id = v_session_id
     AND pending_action_count IS DISTINCT FROM v_pending;

  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER trg_audit_results_sync_pending_count
  AFTER INSERT OR UPDATE OF result, action_taken OR DELETE ON app.audit_results
  FOR EACH ROW EXECUTE FUNCTION app.sync_session_pending_action_count();

-- 5. Enforce task completion gate: audit_tasks cannot move to to_review/approved while latest session is on_hold or has pending actions
CREATE OR REPLACE FUNCTION app.check_audit_task_submission_ready() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_status app.scan_session_status;
  v_pending integer;
  v_confirmed_at timestamptz;
BEGIN
  IF NEW.status IN ('to_review', 'approved') AND NEW.latest_session_id IS NOT NULL THEN
    SELECT status, pending_action_count, report_confirmed_at
      INTO v_status, v_pending, v_confirmed_at
      FROM app.scan_sessions
     WHERE id = NEW.latest_session_id;

    IF v_status = 'on_hold' OR COALESCE(v_pending, 0) > 0 OR v_confirmed_at IS NULL THEN
      RAISE EXCEPTION 'Audit task % cannot move to % while session % is on hold or has % pending action(s)',
        NEW.id, NEW.status, NEW.latest_session_id, COALESCE(v_pending, 0)
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_audit_tasks_check_submission_ready
  BEFORE INSERT OR UPDATE OF status, latest_session_id ON app.audit_tasks
  FOR EACH ROW EXECUTE FUNCTION app.check_audit_task_submission_ready();

-- 6. Update rewrite_location_paths() to also keep on_hold audit_tasks.location_path in sync
CREATE OR REPLACE FUNCTION app.rewrite_location_paths() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_parent_path ltree;
  v_new_prefix ltree;
  v_old_level integer;
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  IF NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id THEN
    RETURN NEW;
  END IF;

  IF NEW.parent_id IS NULL THEN
    v_new_prefix := app.location_ltree_label(NEW.id);
  ELSE
    SELECT path INTO v_parent_path
      FROM app.locations
     WHERE id = NEW.parent_id
       AND company_id = NEW.company_id;

    IF v_parent_path IS NULL THEN
      RAISE EXCEPTION 'Parent location % not found in company %', NEW.parent_id, NEW.company_id
        USING ERRCODE = 'foreign_key_violation';
    END IF;

    IF v_parent_path <@ OLD.path THEN
      RAISE EXCEPTION 'Cannot move location % into its own descendant %', NEW.id, NEW.parent_id
        USING ERRCODE = 'check_violation';
    END IF;

    v_new_prefix := v_parent_path || app.location_ltree_label(NEW.id);
  END IF;

  v_old_level := nlevel(OLD.path);

  UPDATE app.locations
     SET path = CASE
                  WHEN id = NEW.id THEN v_new_prefix
                  ELSE v_new_prefix || subpath(path, v_old_level)
                END,
         depth = CASE
                  WHEN id = NEW.id THEN nlevel(v_new_prefix)::smallint
                  ELSE nlevel(v_new_prefix || subpath(path, v_old_level))::smallint
                END
   WHERE company_id = NEW.company_id
     AND path <@ OLD.path;

  UPDATE app.assets a
     SET location_path = l.path
    FROM app.locations l
   WHERE a.company_id = NEW.company_id
     AND l.company_id = NEW.company_id
     AND a.location_id = l.id
     AND l.path <@ v_new_prefix;

  UPDATE app.audit_tasks t
     SET location_path = l.path
    FROM app.locations l
   WHERE t.company_id = NEW.company_id
     AND l.company_id = NEW.company_id
     AND t.location_id = l.id
     AND l.path <@ v_new_prefix
     AND t.status IN ('not_started', 'in_progress', 'on_hold', 'to_review');

  RETURN NEW;
END;
$$;

-- 7. Grant EXECUTE on new trigger functions to runtime roles
GRANT EXECUTE ON FUNCTION
  app.sync_session_pending_action_count(),
  app.check_audit_task_submission_ready()
TO app_api, app_worker;
