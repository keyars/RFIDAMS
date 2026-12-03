-- ============================================================================
-- Migration 0009: Operations, approvals, and depreciation tables
-- Reference: docs/DATABASE.md §10.1–10.11, §23 (step 9)
-- ============================================================================

-- 10.1 movements (append-only)
CREATE TABLE app.movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE RESTRICT,
  from_location_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  to_location_id uuid NOT NULL REFERENCES app.locations(id) ON DELETE RESTRICT,
  reason_code text,
  source app.movement_source NOT NULL,
  ref_id uuid,
  actor_user_id uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  device_id uuid REFERENCES app.devices(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_movements_company_asset_occurred ON app.movements (company_id, asset_id, occurred_at DESC);

CREATE TRIGGER trg_movements_append_only
  BEFORE UPDATE OR DELETE ON app.movements
  FOR EACH ROW EXECUTE FUNCTION app.deny_update_delete();

-- 10.2 transfers (std)
CREATE TABLE app.transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  transfer_code text NOT NULL,
  from_branch_id uuid NOT NULL REFERENCES app.branches(id) ON DELETE RESTRICT,
  from_location_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  to_branch_id uuid NOT NULL REFERENCES app.branches(id) ON DELETE RESTRICT,
  to_location_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  reason_code text,
  needed_by date,
  selection_mode text NOT NULL DEFAULT 'register' CHECK (selection_mode IN ('register', 'on_handheld')),
  status app.transfer_status NOT NULL DEFAULT 'requested',
  requested_by uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  approved_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  approved_at timestamptz,
  dispatched_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  dispatched_at timestamptz,
  dispatch_session_id uuid REFERENCES app.scan_sessions(id) ON DELETE RESTRICT,
  received_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  received_at timestamptz,
  receive_session_id uuid REFERENCES app.scan_sessions(id) ON DELETE RESTRICT,
  item_count integer NOT NULL DEFAULT 0 CHECK (item_count >= 0),
  discrepancy_count integer NOT NULL DEFAULT 0 CHECK (discrepancy_count >= 0),
  delivery_note_file_id uuid REFERENCES app.files(id) ON DELETE RESTRICT,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, transfer_code)
);

CREATE INDEX idx_transfers_company_status ON app.transfers (company_id, status, created_at DESC);

CREATE TRIGGER trg_transfers_updated_at
  BEFORE UPDATE ON app.transfers
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 10.3 transfer_items (std)
CREATE TABLE app.transfer_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  transfer_id uuid NOT NULL REFERENCES app.transfers(id) ON DELETE CASCADE,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE RESTRICT,
  dispatched boolean NOT NULL DEFAULT false,
  dispatched_at timestamptz,
  received boolean NOT NULL DEFAULT false,
  received_at timestamptz,
  result app.transfer_item_result NOT NULL DEFAULT 'pending',
  resolution_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (transfer_id, asset_id)
);

CREATE TRIGGER trg_transfer_items_updated_at
  BEFORE UPDATE ON app.transfer_items
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 10.4 checkouts (std)
CREATE TABLE app.checkouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  checkout_code text NOT NULL,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES app.employees(id) ON DELETE RESTRICT,
  checked_out_at timestamptz NOT NULL,
  checked_out_by uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  checked_out_device_id uuid REFERENCES app.devices(id) ON DELETE RESTRICT,
  due_at timestamptz,
  checked_in_at timestamptz,
  checked_in_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  checkin_condition text,
  signature_file_id uuid REFERENCES app.files(id) ON DELETE RESTRICT,
  status app.checkout_status NOT NULL DEFAULT 'checked_out',
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, checkout_code)
);

CREATE UNIQUE INDEX uq_checkouts_one_open_per_asset
  ON app.checkouts (company_id, asset_id)
  WHERE status = 'checked_out';

CREATE INDEX idx_checkouts_company_status_due ON app.checkouts (company_id, status, due_at);

CREATE TRIGGER trg_checkouts_updated_at
  BEFORE UPDATE ON app.checkouts
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 10.5 employee_clearances (std)
CREATE TABLE app.employee_clearances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES app.employees(id) ON DELETE RESTRICT,
  requested_by uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  leaving_on date,
  open_checkout_count integer NOT NULL DEFAULT 0 CHECK (open_checkout_count >= 0),
  custodian_asset_count integer NOT NULL DEFAULT 0 CHECK (custodian_asset_count >= 0),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'cleared', 'cancelled')),
  cleared_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE TRIGGER trg_employee_clearances_updated_at
  BEFORE UPDATE ON app.employee_clearances
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 10.6 maintenance_schedules (std, soft)
CREATE TABLE app.maintenance_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  target_type app.maintenance_target NOT NULL,
  target_id uuid NOT NULL,
  kind app.maintenance_kind NOT NULL DEFAULT 'preventive',
  every_days integer NOT NULL CHECK (every_days > 0),
  vendor_id uuid REFERENCES app.vendors(id) ON DELETE RESTRICT,
  certificate_required boolean NOT NULL DEFAULT false,
  remind_days_before integer DEFAULT 14 CHECK (remind_days_before IS NULL OR remind_days_before >= 0),
  next_due_date date NOT NULL,
  last_done_date date,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE TRIGGER trg_maintenance_schedules_updated_at
  BEFORE UPDATE ON app.maintenance_schedules
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 10.7 maintenance_logs (std)
CREATE TABLE app.maintenance_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE RESTRICT,
  schedule_id uuid REFERENCES app.maintenance_schedules(id) ON DELETE RESTRICT,
  kind app.maintenance_kind NOT NULL,
  performed_on date NOT NULL,
  vendor_id uuid REFERENCES app.vendors(id) ON DELETE RESTRICT,
  cost numeric(18,2),
  currency char(3),
  what_was_done text,
  asset_status_after text,
  report_file_id uuid REFERENCES app.files(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX idx_maintenance_logs_asset_date ON app.maintenance_logs (company_id, asset_id, performed_on DESC);

CREATE TRIGGER trg_maintenance_logs_updated_at
  BEFORE UPDATE ON app.maintenance_logs
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 10.8 disposals (std; also covers missing asset write-offs when method = 'write_off')
CREATE TABLE app.disposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  disposal_code text NOT NULL,
  asset_ids uuid[] NOT NULL CHECK (cardinality(asset_ids) >= 1),
  method app.disposal_method NOT NULL,
  reason_code text NOT NULL,
  evidence_note text,
  evidence_file_ids uuid[] NOT NULL DEFAULT '{}',
  book_value_total numeric(18,2),
  sale_value numeric(18,2),
  currency char(3),
  status app.disposal_status NOT NULL DEFAULT 'pending_approval',
  requested_by uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, disposal_code)
);

CREATE INDEX idx_disposals_company_status ON app.disposals (company_id, status, created_at DESC);

CREATE TRIGGER trg_disposals_updated_at
  BEFORE UPDATE ON app.disposals
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 10.9 approval_rules (std)
CREATE TABLE app.approval_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  entity_type app.approval_entity NOT NULL,
  min_value numeric(18,2),
  steps jsonb NOT NULL CHECK (jsonb_typeof(steps) = 'array'),
  requires_two_people boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE TRIGGER trg_approval_rules_updated_at
  BEFORE UPDATE ON app.approval_rules
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 10.10 approvals (std; two-person rule enforced via approver_not_requester())
CREATE TABLE app.approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  entity_type app.approval_entity NOT NULL,
  entity_id uuid NOT NULL,
  step smallint NOT NULL CHECK (step >= 1),
  approver_role_id uuid REFERENCES app.roles(id) ON DELETE RESTRICT,
  approver_user_id uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  requested_by uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  decision app.approval_decision NOT NULL DEFAULT 'pending',
  comment text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (entity_type, entity_id, step)
);

CREATE INDEX idx_approvals_company_pending ON app.approvals (company_id, entity_type, decision);

CREATE TRIGGER trg_approvals_not_requester
  BEFORE INSERT OR UPDATE ON app.approvals
  FOR EACH ROW EXECUTE FUNCTION app.approver_not_requester();

CREATE TRIGGER trg_approvals_updated_at
  BEFORE UPDATE ON app.approvals
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 10.11 depreciation_runs and depreciation_entries (std)
CREATE TABLE app.depreciation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  period_start date NOT NULL,
  period_end date NOT NULL CHECK (period_end >= period_start),
  status app.job_state NOT NULL DEFAULT 'queued',
  run_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  posted_at timestamptz,
  gl_export_file_id uuid REFERENCES app.files(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE TRIGGER trg_depreciation_runs_updated_at
  BEFORE UPDATE ON app.depreciation_runs
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

CREATE TABLE app.depreciation_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  run_id uuid NOT NULL REFERENCES app.depreciation_runs(id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE RESTRICT,
  opening numeric(18,2) NOT NULL,
  depreciation numeric(18,2) NOT NULL,
  closing numeric(18,2) NOT NULL,
  gl_account_id uuid REFERENCES app.gl_accounts(id) ON DELETE RESTRICT,
  posted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (run_id, asset_id)
);

CREATE TRIGGER trg_depreciation_entries_updated_at
  BEFORE UPDATE ON app.depreciation_entries
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
