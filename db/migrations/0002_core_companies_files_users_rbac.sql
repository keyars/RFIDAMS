-- ============================================================================
-- Migration 0002: companies, files, permissions, roles, role_permissions, users
-- Reference: docs/DATABASE.md §4.1, §6.4, §11.1, §11.4, §11.5, §11.6, §23 (step 2)
-- ============================================================================

-- 4.1 companies (tenant root — no company_id)
CREATE TABLE app.companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  logo_file_id uuid,
  address jsonb,
  tax_number text,
  base_currency char(3) NOT NULL DEFAULT 'AED',
  fiscal_year_start_month smallint NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  time_zone text NOT NULL DEFAULT 'Asia/Dubai',
  date_format text NOT NULL DEFAULT 'DD MMM YYYY',
  default_language text NOT NULL DEFAULT 'en',
  settings jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(settings) = 'object'),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1
);

CREATE TRIGGER trg_companies_updated_at
  BEFORE UPDATE ON app.companies
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 6.4 files (metadata for private Supabase Storage / object storage buckets)
CREATE TABLE app.files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  bucket text NOT NULL CHECK (bucket IN ('assets', 'documents', 'imports', 'exports', 'zpl', 'apk', 'logos')),
  object_key text NOT NULL,
  original_name text,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  sha256 char(64) NOT NULL,
  scanned_status app.file_scan_status NOT NULL DEFAULT 'pending',
  uploaded_by uuid,
  uploaded_device_id uuid,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (bucket, object_key)
);

CREATE INDEX idx_files_company_bucket ON app.files (company_id, bucket);
CREATE INDEX idx_files_expires_at ON app.files (expires_at) WHERE expires_at IS NOT NULL;

CREATE TRIGGER trg_files_updated_at
  BEFORE UPDATE ON app.files
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE app.companies
  ADD CONSTRAINT fk_companies_logo_file
  FOREIGN KEY (logo_file_id) REFERENCES app.files(id) ON DELETE RESTRICT;

-- 11.5 permissions (global, no company_id)
CREATE TABLE app.permissions (
  key text PRIMARY KEY,
  module text NOT NULL,
  label text NOT NULL,
  supports_scope boolean NOT NULL DEFAULT true,
  needs_second_person boolean NOT NULL DEFAULT false
);

-- 11.4 roles (std)
CREATE TABLE app.roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  name text NOT NULL,
  description text,
  is_system boolean NOT NULL DEFAULT false,
  data_scope app.data_scope NOT NULL DEFAULT 'own_branches',
  colour text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, name)
);

CREATE TRIGGER trg_roles_updated_at
  BEFORE UPDATE ON app.roles
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 11.6 role_permissions
CREATE TABLE app.role_permissions (
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  role_id uuid NOT NULL REFERENCES app.roles(id) ON DELETE CASCADE,
  permission_key text NOT NULL REFERENCES app.permissions(key) ON DELETE RESTRICT,
  level text NOT NULL DEFAULT 'full' CHECK (level IN ('full', 'own_branches')),
  PRIMARY KEY (role_id, permission_key)
);

CREATE INDEX idx_role_permissions_company ON app.role_permissions (company_id, role_id);

-- 11.1 users (std; FKs to employees/branches added in migration 0014)
CREATE TABLE app.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  full_name text NOT NULL,
  email citext,
  login_id text,
  employee_id uuid,
  role_id uuid NOT NULL REFERENCES app.roles(id) ON DELETE RESTRICT,
  signs_in_on app.sign_in_client NOT NULL DEFAULT 'web',
  status app.user_status NOT NULL DEFAULT 'invited',
  password_hash text,
  pin_hash text,
  pin_set_at timestamptz,
  mfa_enabled boolean NOT NULL DEFAULT false,
  mfa_secret_enc bytea,
  mfa_enrolled_at timestamptz,
  failed_attempts smallint NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until timestamptz,
  last_login_at timestamptz,
  last_active_at timestamptz,
  password_changed_at timestamptz,
  must_change_password boolean NOT NULL DEFAULT false,
  default_branch_id uuid,
  avatar_file_id uuid REFERENCES app.files(id) ON DELETE RESTRICT,
  deactivated_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX uq_users_company_email ON app.users (company_id, email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX uq_users_company_login_id ON app.users (company_id, login_id) WHERE login_id IS NOT NULL;
CREATE INDEX idx_users_company_status ON app.users (company_id, status);
CREATE INDEX idx_users_company_role ON app.users (company_id, role_id);

CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON app.users
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- Wire created_by/updated_by FKs on files and roles now that users exists
ALTER TABLE app.files
  ADD CONSTRAINT fk_files_uploaded_by FOREIGN KEY (uploaded_by) REFERENCES app.users(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_files_created_by FOREIGN KEY (created_by) REFERENCES app.users(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_files_updated_by FOREIGN KEY (updated_by) REFERENCES app.users(id) ON DELETE RESTRICT;

ALTER TABLE app.roles
  ADD CONSTRAINT fk_roles_created_by FOREIGN KEY (created_by) REFERENCES app.users(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_roles_updated_by FOREIGN KEY (updated_by) REFERENCES app.users(id) ON DELETE RESTRICT;
