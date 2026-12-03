-- ============================================================================
-- Migration 0014: Late / circular foreign keys
-- Reference: docs/DATABASE.md §23 (step 14)
-- ============================================================================

ALTER TABLE app.files
  ADD CONSTRAINT fk_files_uploaded_device
  FOREIGN KEY (uploaded_device_id) REFERENCES app.devices(id) ON DELETE RESTRICT;

ALTER TABLE app.users
  ADD CONSTRAINT fk_users_employee
  FOREIGN KEY (employee_id) REFERENCES app.employees(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_users_default_branch
  FOREIGN KEY (default_branch_id) REFERENCES app.branches(id) ON DELETE RESTRICT;

ALTER TABLE app.branches
  ADD CONSTRAINT fk_branches_location_root
  FOREIGN KEY (location_root_id) REFERENCES app.locations(id) ON DELETE RESTRICT;

ALTER TABLE app.locations
  ADD CONSTRAINT fk_locations_custodian_employee
  FOREIGN KEY (custodian_employee_id) REFERENCES app.employees(id) ON DELETE RESTRICT;

ALTER TABLE app.assets
  ADD CONSTRAINT fk_assets_last_seen_device
  FOREIGN KEY (last_seen_device_id) REFERENCES app.devices(id) ON DELETE RESTRICT;

ALTER TABLE app.asset_photos
  ADD CONSTRAINT fk_asset_photos_taken_device
  FOREIGN KEY (taken_on_device_id) REFERENCES app.devices(id) ON DELETE RESTRICT;

ALTER TABLE app.asset_history
  ADD CONSTRAINT fk_asset_history_device
  FOREIGN KEY (device_id) REFERENCES app.devices(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_asset_history_scan_session
  FOREIGN KEY (scan_session_id) REFERENCES app.scan_sessions(id) ON DELETE RESTRICT;

ALTER TABLE app.asset_issues
  ADD CONSTRAINT fk_asset_issues_reported_device
  FOREIGN KEY (reported_device_id) REFERENCES app.devices(id) ON DELETE RESTRICT;

ALTER TABLE app.print_batches
  ADD CONSTRAINT fk_print_batches_tagging_job
  FOREIGN KEY (tagging_job_id) REFERENCES app.tagging_jobs(id) ON DELETE RESTRICT;

ALTER TABLE app.tagging_jobs
  ADD CONSTRAINT fk_tagging_jobs_assigned_device
  FOREIGN KEY (assigned_device_id) REFERENCES app.devices(id) ON DELETE RESTRICT;

ALTER TABLE app.asset_tags
  ADD CONSTRAINT fk_asset_tags_bound_device
  FOREIGN KEY (bound_device_id) REFERENCES app.devices(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_asset_tags_scan_session
  FOREIGN KEY (scan_session_id) REFERENCES app.scan_sessions(id) ON DELETE RESTRICT;

ALTER TABLE app.audit_tasks
  ADD CONSTRAINT fk_audit_tasks_latest_session
  FOREIGN KEY (latest_session_id) REFERENCES app.scan_sessions(id) ON DELETE RESTRICT;

ALTER TABLE app.missing_cases
  ADD CONSTRAINT fk_missing_cases_disposal
  FOREIGN KEY (disposal_id) REFERENCES app.disposals(id) ON DELETE RESTRICT;
