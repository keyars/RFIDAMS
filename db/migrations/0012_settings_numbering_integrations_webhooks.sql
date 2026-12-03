-- ============================================================================
-- Migration 0012: Settings, numbering rules, API keys, webhooks, integrations, restores
-- Reference: docs/DATABASE.md §16.2–16.7, §23 (step 12)
-- ============================================================================

-- 16.2 numbering_rules (std)
CREATE TABLE app.numbering_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  id_kind app.id_kind NOT NULL,
  branch_id uuid REFERENCES app.branches(id) ON DELETE RESTRICT,
  pattern text NOT NULL,
  next_value bigint NOT NULL DEFAULT 1 CHECK (next_value >= 1),
  reset_period text NOT NULL DEFAULT 'never' CHECK (reset_period IN ('never', 'yearly', 'monthly')),
  last_reset_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, id_kind, branch_id)
);

CREATE UNIQUE INDEX uq_numbering_rules_company_global
  ON app.numbering_rules (company_id, id_kind)
  WHERE branch_id IS NULL;

CREATE TRIGGER trg_numbering_rules_updated_at
  BEFORE UPDATE ON app.numbering_rules
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 16.3 api_keys (std; raw key shown once on creation, only SHA-256 hash stored)
CREATE TABLE app.api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  name text NOT NULL,
  key_prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL,
  allowed_ips cidr[] NOT NULL DEFAULT '{}',
  expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX idx_api_keys_company_active ON app.api_keys (company_id) WHERE revoked_at IS NULL;

CREATE TRIGGER trg_api_keys_updated_at
  BEFORE UPDATE ON app.api_keys
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 16.4 webhooks (std, soft; HTTPS only, private/internal addresses blocked)
CREATE TABLE app.webhooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  url text NOT NULL CHECK (
    url ~* '^https://'
    AND url !~* '^https://(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2[0-9]|3[0-1])\.|\[::1\])'
  ),
  events text[] NOT NULL,
  secret_enc bytea NOT NULL,
  last_delivery_at timestamptz,
  last_status app.webhook_delivery_status,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE TRIGGER trg_webhooks_updated_at
  BEFORE UPDATE ON app.webhooks
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 16.5 webhook_deliveries (append-only, partitioned by month on created_at)
CREATE TABLE app.webhook_deliveries (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  webhook_id uuid NOT NULL REFERENCES app.webhooks(id) ON DELETE RESTRICT,
  event text NOT NULL,
  payload jsonb NOT NULL,
  attempt smallint NOT NULL DEFAULT 1 CHECK (attempt >= 1),
  status app.webhook_delivery_status NOT NULL,
  response_code smallint,
  next_retry_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE INDEX idx_webhook_deliveries_webhook_time
  ON app.webhook_deliveries (company_id, webhook_id, created_at DESC);

CREATE TRIGGER trg_webhook_deliveries_append_only
  BEFORE UPDATE OR DELETE ON app.webhook_deliveries
  FOR EACH ROW EXECUTE FUNCTION app.deny_update_delete();

-- 16.6 integrations (std)
CREATE TABLE app.integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('erp', 'sso', 'email')),
  provider text,
  config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
  secret_ref text,
  is_enabled boolean NOT NULL DEFAULT false,
  last_checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, kind)
);

CREATE TRIGGER trg_integrations_updated_at
  BEFORE UPDATE ON app.integrations
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 16.7 restore_requests (std; requires second Company Admin via app.approvals)
CREATE TABLE app.restore_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  requested_by uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  restore_to timestamptz NOT NULL,
  reason text NOT NULL,
  status app.restore_status NOT NULL DEFAULT 'requested',
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE TRIGGER trg_restore_requests_updated_at
  BEFORE UPDATE ON app.restore_requests
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
