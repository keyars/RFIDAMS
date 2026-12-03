-- ============================================================================
-- Migration 0004: Masters (reference lists)
-- Reference: docs/DATABASE.md §5.1–5.10, §23 (step 4)
-- ============================================================================

-- 5.9 tag_types (std, soft)
CREATE TABLE app.tag_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  surface app.tag_surface NOT NULL,
  width_mm numeric(6,2) NOT NULL CHECK (width_mm > 0),
  height_mm numeric(6,2) NOT NULL CHECK (height_mm > 0),
  chip text,
  epc_bits smallint NOT NULL DEFAULT 96 CHECK (epc_bits > 0),
  user_memory_bits smallint CHECK (user_memory_bits IS NULL OR user_memory_bits >= 0),
  supports_lock boolean NOT NULL DEFAULT true,
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, code)
);

CREATE TRIGGER trg_tag_types_updated_at
  BEFORE UPDATE ON app.tag_types
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 5.6 gl_accounts (std, soft)
CREATE TABLE app.gl_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  type app.gl_account_type NOT NULL,
  external_ref text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, code)
);

CREATE TRIGGER trg_gl_accounts_updated_at
  BEFORE UPDATE ON app.gl_accounts
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 5.1 categories (std, soft)
CREATE TABLE app.categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  icon text,
  colour text,
  default_depreciation_method app.depreciation_method NOT NULL DEFAULT 'none',
  default_useful_life_months integer CHECK (default_useful_life_months IS NULL OR default_useful_life_months > 0),
  default_salvage_pct numeric(5,2) CHECK (default_salvage_pct IS NULL OR (default_salvage_pct >= 0 AND default_salvage_pct <= 100)),
  default_gl_account_id uuid REFERENCES app.gl_accounts(id) ON DELETE RESTRICT,
  default_tag_type_id uuid REFERENCES app.tag_types(id) ON DELETE RESTRICT,
  default_audit_frequency_days integer CHECK (default_audit_frequency_days IS NULL OR default_audit_frequency_days > 0),
  risk_weight smallint,
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, code)
);

CREATE TRIGGER trg_categories_updated_at
  BEFORE UPDATE ON app.categories
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 5.2 sub_categories (std, soft)
CREATE TABLE app.sub_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  category_id uuid NOT NULL REFERENCES app.categories(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  depreciation_method app.depreciation_method,
  useful_life_months integer CHECK (useful_life_months IS NULL OR useful_life_months > 0),
  salvage_pct numeric(5,2) CHECK (salvage_pct IS NULL OR (salvage_pct >= 0 AND salvage_pct <= 100)),
  gl_account_id uuid REFERENCES app.gl_accounts(id) ON DELETE RESTRICT,
  tag_type_id uuid REFERENCES app.tag_types(id) ON DELETE RESTRICT,
  audit_frequency_days integer CHECK (audit_frequency_days IS NULL OR audit_frequency_days > 0),
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, category_id, code)
);

CREATE INDEX idx_sub_categories_category ON app.sub_categories (company_id, category_id);

CREATE TRIGGER trg_sub_categories_updated_at
  BEFORE UPDATE ON app.sub_categories
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 5.3 manufacturers (std, soft)
CREATE TABLE app.manufacturers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  name text NOT NULL,
  country char(2),
  website text,
  support_contact jsonb,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX uq_manufacturers_company_name_lower
  ON app.manufacturers (company_id, lower(name));

CREATE TRIGGER trg_manufacturers_updated_at
  BEFORE UPDATE ON app.manufacturers
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 5.4 models (std, soft)
CREATE TABLE app.models (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  manufacturer_id uuid NOT NULL REFERENCES app.manufacturers(id) ON DELETE RESTRICT,
  name text NOT NULL,
  category_id uuid REFERENCES app.categories(id) ON DELETE RESTRICT,
  specs jsonb,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX uq_models_company_mfg_name_lower
  ON app.models (company_id, manufacturer_id, lower(name));

CREATE TRIGGER trg_models_updated_at
  BEFORE UPDATE ON app.models
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 5.5 vendors (std, soft)
CREATE TABLE app.vendors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  contact jsonb,
  tax_number text,
  payment_terms text,
  is_service_provider boolean NOT NULL DEFAULT false,
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, code)
);

CREATE TRIGGER trg_vendors_updated_at
  BEFORE UPDATE ON app.vendors
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 5.7 employees (std, soft)
CREATE TABLE app.employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  employee_code text NOT NULL,
  full_name text NOT NULL,
  department_location_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  branch_id uuid REFERENCES app.branches(id) ON DELETE RESTRICT,
  job_title text,
  email citext,
  phone text,
  badge_value text,
  user_id uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  left_on date,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, employee_code)
);

CREATE UNIQUE INDEX uq_employees_company_badge
  ON app.employees (company_id, badge_value)
  WHERE badge_value IS NOT NULL;

CREATE INDEX idx_employees_company_branch ON app.employees (company_id, branch_id);

CREATE TRIGGER trg_employees_updated_at
  BEFORE UPDATE ON app.employees
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 5.8 custom_field_defs (std, soft)
CREATE TABLE app.custom_field_defs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  scope_type app.custom_field_scope NOT NULL,
  scope_id uuid NOT NULL,
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  label text NOT NULL,
  field_type app.custom_field_type NOT NULL,
  options jsonb,
  is_mandatory boolean NOT NULL DEFAULT false,
  show_on_mobile boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, scope_type, scope_id, key)
);

CREATE TRIGGER trg_custom_field_defs_updated_at
  BEFORE UPDATE ON app.custom_field_defs
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 5.10 lookup_values (std, soft)
CREATE TABLE app.lookup_values (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  list_type text NOT NULL CHECK (list_type IN (
    'condition', 'asset_status', 'disposal_reason', 'missing_reason',
    'transfer_reason', 'move_reason', 'write_off_reason', 'issue_reason', 'maintenance_type'
  )),
  code text NOT NULL,
  label text NOT NULL,
  colour text,
  sort_order integer NOT NULL DEFAULT 0,
  is_system boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, list_type, code)
);

CREATE TRIGGER trg_lookup_values_updated_at
  BEFORE UPDATE ON app.lookup_values
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
