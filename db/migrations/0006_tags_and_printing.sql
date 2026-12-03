-- ============================================================================
-- Migration 0006: Tags, ZPL templates, print batches, tagging jobs, EPC sequences
-- Reference: docs/DATABASE.md §7.1–7.6, §23 (step 6)
-- ============================================================================

-- 7.2 zpl_templates (std; versions are immutable — Save as vN inserts a new row)
CREATE TABLE app.zpl_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  tag_type_id uuid NOT NULL REFERENCES app.tag_types(id) ON DELETE RESTRICT,
  name text NOT NULL,
  version_number integer NOT NULL CHECK (version_number >= 1),
  body text NOT NULL,
  placeholders text[] NOT NULL DEFAULT '{}',
  dpi smallint NOT NULL CHECK (dpi IN (203, 300, 600)),
  label_width_dots integer NOT NULL CHECK (label_width_dots > 0),
  label_height_dots integer NOT NULL CHECK (label_height_dots > 0),
  encodes_epc boolean NOT NULL DEFAULT false,
  is_current boolean NOT NULL DEFAULT false,
  safety_check jsonb NOT NULL CHECK (jsonb_typeof(safety_check) = 'object'),
  is_example boolean NOT NULL DEFAULT false,
  approved_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  approved_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, tag_type_id, version_number)
);

CREATE UNIQUE INDEX uq_zpl_templates_one_current
  ON app.zpl_templates (company_id, tag_type_id)
  WHERE is_current = true;

CREATE TRIGGER trg_zpl_templates_updated_at
  BEFORE UPDATE ON app.zpl_templates
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 7.3 print_batches (std; tagging_job_id FK added in migration 0014)
CREATE TABLE app.print_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  batch_code text NOT NULL,
  template_id uuid NOT NULL REFERENCES app.zpl_templates(id) ON DELETE RESTRICT,
  template_version integer NOT NULL,
  tag_type_id uuid NOT NULL REFERENCES app.tag_types(id) ON DELETE RESTRICT,
  filter jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(filter) = 'object'),
  sort_order text NOT NULL DEFAULT 'walk' CHECK (sort_order IN ('walk', 'asset_code')),
  labels_per_file integer NOT NULL DEFAULT 500 CHECK (labels_per_file > 0),
  asset_count integer NOT NULL DEFAULT 0 CHECK (asset_count >= 0),
  applied_count integer NOT NULL DEFAULT 0 CHECK (applied_count >= 0),
  status app.print_batch_status NOT NULL DEFAULT 'queued',
  file_ids uuid[] NOT NULL DEFAULT '{}',
  job_id uuid,
  tagging_job_id uuid,
  voided_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, batch_code)
);

CREATE INDEX idx_print_batches_company_status ON app.print_batches (company_id, status, created_at DESC);

CREATE TRIGGER trg_print_batches_updated_at
  BEFORE UPDATE ON app.print_batches
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 7.4 print_batch_items (std)
CREATE TABLE app.print_batch_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  print_batch_id uuid NOT NULL REFERENCES app.print_batches(id) ON DELETE CASCADE,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE RESTRICT,
  sequence integer NOT NULL CHECK (sequence >= 1),
  epc_planned text,
  state app.print_item_state NOT NULL DEFAULT 'printed',
  applied_at timestamptz,
  reprint_of_item_id uuid REFERENCES app.print_batch_items(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (print_batch_id, sequence)
);

CREATE INDEX idx_print_batch_items_asset ON app.print_batch_items (company_id, asset_id);

CREATE TRIGGER trg_print_batch_items_updated_at
  BEFORE UPDATE ON app.print_batch_items
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 7.5 tagging_jobs (std; assigned_device_id FK added in migration 0014)
CREATE TABLE app.tagging_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  job_code text NOT NULL,
  print_batch_id uuid REFERENCES app.print_batches(id) ON DELETE RESTRICT,
  filter jsonb,
  location_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  method app.tag_bind_method NOT NULL DEFAULT 'guided_queue',
  target_count integer NOT NULL DEFAULT 0 CHECK (target_count >= 0),
  done_count integer NOT NULL DEFAULT 0 CHECK (done_count >= 0),
  skipped_count integer NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
  problem_count integer NOT NULL DEFAULT 0 CHECK (problem_count >= 0),
  assigned_user_id uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  assigned_device_id uuid,
  due_date date,
  status app.tagging_job_status NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, job_code)
);

CREATE INDEX idx_tagging_jobs_company_status ON app.tagging_jobs (company_id, status, due_date);

CREATE TRIGGER trg_tagging_jobs_updated_at
  BEFORE UPDATE ON app.tagging_jobs
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 7.1 asset_tags (std; bound ONLY by handheld via API — bound_device_id is NOT NULL)
-- bound_device_id and scan_session_id FKs added in migration 0014
CREATE TABLE app.asset_tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE RESTRICT,
  epc text NOT NULL CHECK (epc = upper(epc)),
  tid text,
  state app.asset_tag_state NOT NULL DEFAULT 'active',
  tag_type_id uuid REFERENCES app.tag_types(id) ON DELETE RESTRICT,
  bound_at timestamptz NOT NULL,
  bound_by uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  bound_device_id uuid NOT NULL,
  method app.tag_bind_method NOT NULL,
  scan_session_id uuid,
  print_batch_item_id uuid REFERENCES app.print_batch_items(id) ON DELETE RESTRICT,
  locked boolean NOT NULL DEFAULT false,
  access_password_ref text,
  ended_at timestamptz,
  end_reason text,
  replaced_by_tag_id uuid REFERENCES app.asset_tags(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

-- One active tag cannot be on two assets
CREATE UNIQUE INDEX uq_asset_tags_active_epc
  ON app.asset_tags (company_id, epc)
  WHERE state = 'active';

-- One active tag per asset
CREATE UNIQUE INDEX uq_asset_tags_active_asset
  ON app.asset_tags (company_id, asset_id)
  WHERE state = 'active';

-- One active TID per company
CREATE UNIQUE INDEX uq_asset_tags_active_tid
  ON app.asset_tags (company_id, tid)
  WHERE state = 'active' AND tid IS NOT NULL;

CREATE INDEX idx_asset_tags_company_epc ON app.asset_tags (company_id, epc);
CREATE INDEX idx_asset_tags_company_asset ON app.asset_tags (company_id, asset_id, bound_at DESC);

CREATE TRIGGER trg_asset_tags_updated_at
  BEFORE UPDATE ON app.asset_tags
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 7.6 epc_sequences (std)
CREATE TABLE app.epc_sequences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  scheme text NOT NULL,
  prefix_hex text NOT NULL,
  next_serial bigint NOT NULL DEFAULT 1 CHECK (next_serial >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, scheme)
);

CREATE TRIGGER trg_epc_sequences_updated_at
  BEFORE UPDATE ON app.epc_sequences
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
