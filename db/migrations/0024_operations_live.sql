-- ============================================================================
-- Migration 0024: Operations schema (transfers, check-outs, maintenance, disposals)
-- Reference: docs/plans/operations_implementation_plan.md §7
-- ============================================================================

-- Used by the API only after this transaction commits.
ALTER TYPE app.disposal_method ADD VALUE IF NOT EXISTS 'return_to_vendor';

-- Transfers -----------------------------------------------------------------
ALTER TABLE app.transfers
  ADD COLUMN carrier_note text,
  ADD COLUMN closed_reason text,
  ADD COLUMN client_ref uuid,
  ADD COLUMN dispatch_device_id uuid REFERENCES app.devices(id) ON DELETE RESTRICT,
  ADD COLUMN receive_device_id uuid REFERENCES app.devices(id) ON DELETE RESTRICT,
  ADD CONSTRAINT transfers_two_branches CHECK (from_branch_id <> to_branch_id);
CREATE UNIQUE INDEX uq_transfers_client_ref ON app.transfers (company_id, client_ref) WHERE client_ref IS NOT NULL;

ALTER TABLE app.transfer_items
  ADD COLUMN is_open boolean NOT NULL DEFAULT false,
  ADD COLUMN previous_status text,
  ADD COLUMN resolution text CHECK (resolution IN ('found_at_destination', 'returned_to_sender', 'declared_missing')),
  ADD COLUMN resolved_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  ADD COLUMN resolved_at timestamptz;
CREATE INDEX idx_transfer_items_asset ON app.transfer_items (asset_id);

-- Check-outs ----------------------------------------------------------------
ALTER TABLE app.checkouts
  ADD COLUMN previous_status text,
  ADD COLUMN previous_custodian_id uuid REFERENCES app.employees(id) ON DELETE RESTRICT,
  ADD COLUMN client_ref uuid,
  ADD COLUMN close_method text CHECK (close_method IN ('scan', 'without_scan', 'written_off', 'disposed')),
  ADD COLUMN close_note text,
  ADD COLUMN reminded_at timestamptz,
  ADD CONSTRAINT checkouts_return_after_out CHECK (checked_in_at IS NULL OR checked_in_at >= checked_out_at);
CREATE UNIQUE INDEX uq_checkouts_client_ref ON app.checkouts (company_id, client_ref, asset_id) WHERE client_ref IS NOT NULL;
CREATE INDEX idx_checkouts_employee_open ON app.checkouts (company_id, employee_id) WHERE checked_in_at IS NULL;

ALTER TABLE app.employee_clearances
  ADD COLUMN cleared_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  ADD COLUMN reminded_at timestamptz;
CREATE UNIQUE INDEX uq_employee_clearances_open ON app.employee_clearances (company_id, employee_id) WHERE status = 'open';

-- Maintenance ---------------------------------------------------------------
-- A log row is now also the service visit: open while the asset is away.
ALTER TABLE app.maintenance_logs
  ADD COLUMN state text NOT NULL DEFAULT 'done' CHECK (state IN ('open', 'done', 'cancelled')),
  ADD COLUMN sent_on date,
  ADD COLUMN previous_status text,
  ADD COLUMN certificate_file_id uuid REFERENCES app.files(id) ON DELETE RESTRICT,
  ALTER COLUMN performed_on DROP NOT NULL,
  ADD CONSTRAINT maintenance_logs_done_has_date CHECK (state <> 'done' OR performed_on IS NOT NULL),
  ADD CONSTRAINT maintenance_logs_cost_positive CHECK (cost IS NULL OR cost >= 0);

CREATE TABLE app.maintenance_due (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  schedule_id uuid NOT NULL REFERENCES app.maintenance_schedules(id) ON DELETE CASCADE,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE CASCADE,
  next_due_date date NOT NULL,
  last_done_date date,
  reminded_for date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (schedule_id, asset_id)
);
CREATE INDEX idx_maintenance_due_date ON app.maintenance_due (company_id, next_due_date);
CREATE INDEX idx_maintenance_due_asset ON app.maintenance_due (asset_id);
CREATE TRIGGER trg_maintenance_due_updated_at BEFORE UPDATE ON app.maintenance_due
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

CREATE TABLE app.service_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  vendor_id uuid NOT NULL REFERENCES app.vendors(id) ON DELETE RESTRICT,
  name text NOT NULL,
  starts_on date,
  ends_on date NOT NULL,
  value numeric(18,2) CHECK (value IS NULL OR value >= 0),
  currency char(3),
  note text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  CHECK (starts_on IS NULL OR starts_on <= ends_on)
);
CREATE INDEX idx_service_contracts_ends ON app.service_contracts (company_id, ends_on) WHERE is_active;
CREATE TRIGGER trg_service_contracts_updated_at BEFORE UPDATE ON app.service_contracts
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- Disposals -----------------------------------------------------------------
ALTER TABLE app.disposals
  ADD COLUMN approved_at timestamptz,
  ADD COLUMN collection_date date,
  ADD COLUMN collected_by text,
  ADD COLUMN closed_reason text,
  ADD CONSTRAINT disposals_money_positive CHECK ((sale_value IS NULL OR sale_value >= 0) AND (book_value_total IS NULL OR book_value_total >= 0));

-- One open operation per asset ------------------------------------------------
-- Write-offs are not locks: they sit on a missing case, which is already unique per asset.
CREATE TABLE app.operation_locks (
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE CASCADE,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE CASCADE,
  op_type text NOT NULL CHECK (op_type IN ('transfer', 'checkout', 'service', 'disposal')),
  ref_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operation_locks_one_per_asset PRIMARY KEY (company_id, asset_id)
);
CREATE INDEX idx_operation_locks_ref ON app.operation_locks (ref_id);

CREATE FUNCTION app.set_operation_lock(p_company uuid, p_asset uuid, p_type text, p_ref uuid, p_open boolean)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_open THEN
    -- Re-saving the same record keeps its lock; another record raises operation_locks_one_per_asset
    IF NOT EXISTS (SELECT 1 FROM app.operation_locks WHERE company_id = p_company AND asset_id = p_asset AND ref_id = p_ref) THEN
      INSERT INTO app.operation_locks (company_id, asset_id, op_type, ref_id) VALUES (p_company, p_asset, p_type, p_ref);
    END IF;
  ELSE
    DELETE FROM app.operation_locks WHERE company_id = p_company AND asset_id = p_asset AND ref_id = p_ref;
  END IF;
END
$$;

CREATE FUNCTION app.lock_from_transfer_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM app.set_operation_lock(OLD.company_id, OLD.asset_id, 'transfer', OLD.transfer_id, false);
    RETURN OLD;
  END IF;
  PERFORM app.set_operation_lock(NEW.company_id, NEW.asset_id, 'transfer', NEW.transfer_id, NEW.is_open);
  RETURN NEW;
END
$$;

CREATE FUNCTION app.lock_from_checkout() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM app.set_operation_lock(OLD.company_id, OLD.asset_id, 'checkout', OLD.id, false);
    RETURN OLD;
  END IF;
  PERFORM app.set_operation_lock(NEW.company_id, NEW.asset_id, 'checkout', NEW.id, NEW.checked_in_at IS NULL AND NEW.status IN ('checked_out', 'overdue'));
  RETURN NEW;
END
$$;

CREATE FUNCTION app.lock_from_service() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM app.set_operation_lock(OLD.company_id, OLD.asset_id, 'service', OLD.id, false);
    RETURN OLD;
  END IF;
  PERFORM app.set_operation_lock(NEW.company_id, NEW.asset_id, 'service', NEW.id, NEW.state = 'open');
  RETURN NEW;
END
$$;

CREATE FUNCTION app.lock_from_disposal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_row app.disposals;
BEGIN
  v_row := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  DELETE FROM app.operation_locks WHERE company_id = v_row.company_id AND ref_id = v_row.id;
  IF TG_OP <> 'DELETE' AND v_row.method <> 'write_off' AND v_row.status IN ('pending_approval', 'approved') THEN
    INSERT INTO app.operation_locks (company_id, asset_id, op_type, ref_id)
    SELECT v_row.company_id, x, 'disposal', v_row.id FROM unnest(v_row.asset_ids) x;
  END IF;
  RETURN v_row;
END
$$;

CREATE TRIGGER trg_transfer_items_lock AFTER INSERT OR UPDATE OF is_open OR DELETE ON app.transfer_items
  FOR EACH ROW EXECUTE FUNCTION app.lock_from_transfer_item();
CREATE TRIGGER trg_checkouts_lock AFTER INSERT OR UPDATE OF status, checked_in_at OR DELETE ON app.checkouts
  FOR EACH ROW EXECUTE FUNCTION app.lock_from_checkout();
CREATE TRIGGER trg_maintenance_logs_lock AFTER INSERT OR UPDATE OF state OR DELETE ON app.maintenance_logs
  FOR EACH ROW EXECUTE FUNCTION app.lock_from_service();
CREATE TRIGGER trg_disposals_lock AFTER INSERT OR UPDATE OF status, asset_ids OR DELETE ON app.disposals
  FOR EACH ROW EXECUTE FUNCTION app.lock_from_disposal();

-- Row-level security and grants for the new tables ----------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['maintenance_due', 'service_contracts', 'operation_locks'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON app.%I USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id())', t || '_tenant', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON app.%I TO app_api, app_worker', t);
    EXECUTE format('GRANT SELECT ON app.%I TO app_readonly', t);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION app.set_operation_lock(uuid, uuid, text, uuid, boolean) TO app_api, app_worker;
