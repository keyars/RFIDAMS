-- ============================================================================
-- Migration 0003: branches, location_level_names, locations, cost_centres
-- Reference: docs/DATABASE.md §4.2–4.5, §23 (step 3)
-- ============================================================================

-- 4.2 branches (std, soft; location_root_id FK added in migration 0014)
CREATE TABLE app.branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  address jsonb,
  lat numeric(9,6),
  lng numeric(9,6),
  manager_user_id uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  time_zone text,
  location_root_id uuid,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, code)
);

CREATE INDEX idx_branches_company_active ON app.branches (company_id, is_active);

CREATE TRIGGER trg_branches_updated_at
  BEFORE UPDATE ON app.branches
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 4.3 location_level_names (std)
CREATE TABLE app.location_level_names (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  level smallint NOT NULL CHECK (level >= 1),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, level)
);

CREATE TRIGGER trg_location_level_names_updated_at
  BEFORE UPDATE ON app.location_level_names
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 4.4 locations (std, soft; custodian_employee_id FK added in migration 0014)
CREATE TABLE app.locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL REFERENCES app.branches(id) ON DELETE RESTRICT,
  parent_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  path ltree NOT NULL,
  depth smallint NOT NULL DEFAULT 1 CHECK (depth >= 1),
  code text NOT NULL,
  name text NOT NULL,
  type app.location_type NOT NULL DEFAULT 'room',
  department_location_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  location_tag_epc text,
  location_tag_qr text,
  custodian_employee_id uuid,
  audit_frequency_days integer CHECK (audit_frequency_days IS NULL OR audit_frequency_days > 0),
  next_audit_due date,
  last_audited_at timestamptz,
  expected_asset_count integer NOT NULL DEFAULT 0 CHECK (expected_asset_count >= 0),
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, code)
);

CREATE UNIQUE INDEX uq_locations_company_tag_epc
  ON app.locations (company_id, location_tag_epc)
  WHERE location_tag_epc IS NOT NULL;

CREATE UNIQUE INDEX uq_locations_company_tag_qr
  ON app.locations (company_id, location_tag_qr)
  WHERE location_tag_qr IS NOT NULL;

CREATE INDEX idx_locations_path_gist ON app.locations USING gist (path);
CREATE INDEX idx_locations_company_parent ON app.locations (company_id, parent_id);
CREATE INDEX idx_locations_company_branch ON app.locations (company_id, branch_id);
CREATE INDEX idx_locations_name_trgm ON app.locations USING gin (name gin_trgm_ops);

CREATE TRIGGER trg_locations_init_path
  BEFORE INSERT ON app.locations
  FOR EACH ROW EXECUTE FUNCTION app.init_location_path();

CREATE TRIGGER trg_locations_rewrite_paths
  AFTER UPDATE OF parent_id ON app.locations
  FOR EACH ROW EXECUTE FUNCTION app.rewrite_location_paths();

CREATE TRIGGER trg_locations_updated_at
  BEFORE UPDATE ON app.locations
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 4.5 cost_centres (std, soft)
CREATE TABLE app.cost_centres (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, code)
);

CREATE TRIGGER trg_cost_centres_updated_at
  BEFORE UPDATE ON app.cost_centres
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
