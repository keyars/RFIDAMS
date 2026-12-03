-- ============================================================================
-- Migration 0005: Assets, child tables, asset_history (partitioned), import_batches
-- Reference: docs/DATABASE.md §6.1–6.7, §23 (step 5)
-- ============================================================================

-- 6.7 import_batches (std)
CREATE TABLE app.import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  kind app.import_kind NOT NULL,
  file_id uuid NOT NULL REFERENCES app.files(id) ON DELETE RESTRICT,
  mapping jsonb NOT NULL CHECK (jsonb_typeof(mapping) = 'object'),
  options jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(options) = 'object'),
  status app.job_state NOT NULL DEFAULT 'queued',
  total_rows integer NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
  ok_rows integer NOT NULL DEFAULT 0 CHECK (ok_rows >= 0),
  error_rows integer NOT NULL DEFAULT 0 CHECK (error_rows >= 0),
  error_file_id uuid REFERENCES app.files(id) ON DELETE RESTRICT,
  job_id uuid,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX idx_import_batches_company_status ON app.import_batches (company_id, status, created_at DESC);

CREATE TRIGGER trg_import_batches_updated_at
  BEFORE UPDATE ON app.import_batches
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 6.1 assets (std, soft; last_seen_device_id FK added in migration 0014)
CREATE TABLE app.assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  asset_code text NOT NULL,
  name text NOT NULL,
  description text,
  category_id uuid NOT NULL REFERENCES app.categories(id) ON DELETE RESTRICT,
  sub_category_id uuid REFERENCES app.sub_categories(id) ON DELETE RESTRICT,
  manufacturer_id uuid REFERENCES app.manufacturers(id) ON DELETE RESTRICT,
  model_id uuid REFERENCES app.models(id) ON DELETE RESTRICT,
  serial_number text,
  branch_id uuid NOT NULL REFERENCES app.branches(id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES app.locations(id) ON DELETE RESTRICT,
  location_path ltree NOT NULL,
  last_seen_location_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  last_seen_at timestamptz,
  last_seen_device_id uuid,
  last_audited_at timestamptz,
  custodian_employee_id uuid REFERENCES app.employees(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'in_use',
  condition text,
  tag_state app.tag_state NOT NULL DEFAULT 'not_tagged',
  current_epc text,
  barcode_value text NOT NULL,
  qr_value text,
  vendor_id uuid REFERENCES app.vendors(id) ON DELETE RESTRICT,
  po_number text,
  invoice_number text,
  invoice_file_id uuid REFERENCES app.files(id) ON DELETE RESTRICT,
  purchase_date date,
  in_service_date date,
  cost numeric(18,2),
  currency char(3),
  gl_account_id uuid REFERENCES app.gl_accounts(id) ON DELETE RESTRICT,
  cost_centre_id uuid REFERENCES app.cost_centres(id) ON DELETE RESTRICT,
  depreciation_method app.depreciation_method,
  useful_life_months integer CHECK (useful_life_months IS NULL OR useful_life_months > 0),
  salvage_value numeric(18,2),
  book_value numeric(18,2),
  warranty_start date,
  warranty_end date,
  amc_end date,
  insurance_end date,
  parent_asset_id uuid REFERENCES app.assets(id) ON DELETE RESTRICT,
  custom jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(custom) = 'object'),
  missing_since timestamptz,
  import_batch_id uuid REFERENCES app.import_batches(id) ON DELETE RESTRICT,
  disposed_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, asset_code),
  UNIQUE (company_id, barcode_value)
);

CREATE UNIQUE INDEX uq_assets_company_current_epc
  ON app.assets (company_id, current_epc)
  WHERE current_epc IS NOT NULL;

CREATE INDEX idx_assets_company_location ON app.assets (company_id, location_id);
CREATE INDEX idx_assets_company_category_sub ON app.assets (company_id, category_id, sub_category_id);
CREATE INDEX idx_assets_company_status ON app.assets (company_id, status);
CREATE INDEX idx_assets_company_loc_tag_state ON app.assets (company_id, location_id, tag_state);
CREATE INDEX idx_assets_location_path_gist ON app.assets USING gist (location_path);
CREATE INDEX idx_assets_code_trgm ON app.assets USING gin (asset_code gin_trgm_ops);
CREATE INDEX idx_assets_name_trgm ON app.assets USING gin (name gin_trgm_ops);
CREATE INDEX idx_assets_serial_trgm ON app.assets USING gin (serial_number gin_trgm_ops);
CREATE INDEX idx_assets_company_updated_id ON app.assets (company_id, updated_at, id);
CREATE INDEX idx_assets_company_custodian ON app.assets (company_id, custodian_employee_id);
CREATE INDEX idx_assets_company_missing_since
  ON app.assets (company_id, missing_since)
  WHERE missing_since IS NOT NULL;

CREATE TRIGGER trg_assets_sync_location_path
  BEFORE INSERT OR UPDATE OF location_id ON app.assets
  FOR EACH ROW EXECUTE FUNCTION app.sync_asset_location_path();

CREATE TRIGGER trg_assets_updated_at
  BEFORE UPDATE ON app.assets
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 6.2 asset_photos (std)
CREATE TABLE app.asset_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE CASCADE,
  file_id uuid NOT NULL REFERENCES app.files(id) ON DELETE RESTRICT,
  caption text,
  is_primary boolean NOT NULL DEFAULT false,
  taken_on_device_id uuid,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX uq_asset_photos_one_primary
  ON app.asset_photos (asset_id)
  WHERE is_primary = true;

CREATE INDEX idx_asset_photos_asset ON app.asset_photos (company_id, asset_id, sort_order);

CREATE TRIGGER trg_asset_photos_updated_at
  BEFORE UPDATE ON app.asset_photos
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 6.3 asset_documents (std)
CREATE TABLE app.asset_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE CASCADE,
  file_id uuid NOT NULL REFERENCES app.files(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('invoice', 'warranty', 'manual', 'certificate', 'service_report', 'other')),
  caption text,
  valid_until date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX idx_asset_documents_asset ON app.asset_documents (company_id, asset_id);

CREATE TRIGGER trg_asset_documents_updated_at
  BEFORE UPDATE ON app.asset_documents
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 6.5 asset_history (append-only, partitioned by month on occurred_at)
CREATE TABLE app.asset_history (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE RESTRICT,
  event_type app.asset_event_type NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  actor_user_id uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  device_id uuid,
  scan_session_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);

CREATE INDEX idx_asset_history_company_asset_occurred
  ON app.asset_history (company_id, asset_id, occurred_at DESC);

CREATE TRIGGER trg_asset_history_append_only
  BEFORE UPDATE OR DELETE ON app.asset_history
  FOR EACH ROW EXECUTE FUNCTION app.deny_update_delete();

-- 6.6 asset_issues (std)
CREATE TABLE app.asset_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  issue_code text NOT NULL,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE RESTRICT,
  type app.issue_type NOT NULL,
  reason_code text,
  note text,
  photo_file_ids uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(photo_file_ids) <= 3),
  reported_by uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  reported_device_id uuid,
  location_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  status app.issue_status NOT NULL DEFAULT 'open',
  add_to_next_print_batch boolean NOT NULL DEFAULT false,
  resolved_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  resolved_at timestamptz,
  resolution_note text,
  client_ref uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, issue_code)
);

CREATE UNIQUE INDEX uq_asset_issues_company_client_ref
  ON app.asset_issues (company_id, client_ref)
  WHERE client_ref IS NOT NULL;

CREATE INDEX idx_asset_issues_company_status ON app.asset_issues (company_id, status, created_at DESC);
CREATE INDEX idx_asset_issues_asset ON app.asset_issues (company_id, asset_id);

CREATE TRIGGER trg_asset_issues_updated_at
  BEFORE UPDATE ON app.asset_issues
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
