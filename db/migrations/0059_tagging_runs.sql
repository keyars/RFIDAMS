-- M6 Tag assign: every tagging job keeps its own frozen list of assets, with what happened to each one
-- (done, skipped, problem and why), so the handheld, the web and the counts all read the same rows.

ALTER TABLE app.tagging_jobs ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES app.branches(id) ON DELETE RESTRICT;
ALTER TABLE app.tagging_jobs ADD COLUMN IF NOT EXISTS scope_kind text CHECK (scope_kind IS NULL OR scope_kind IN ('location', 'category', 'sub_category', 'print_batch', 'selection'));
ALTER TABLE app.tagging_jobs ADD COLUMN IF NOT EXISTS scope_label text;
ALTER TABLE app.tagging_jobs ADD COLUMN IF NOT EXISTS client_job_id uuid;
ALTER TABLE app.tagging_jobs ADD COLUMN IF NOT EXISTS finished_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS uq_tagging_jobs_client ON app.tagging_jobs (company_id, client_job_id) WHERE client_job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tagging_jobs_branch ON app.tagging_jobs (company_id, branch_id, status);

-- Optional EPC ranges per tag type (hex prefixes). Empty = the handheld does not check the tag type automatically.
ALTER TABLE app.tag_types ADD COLUMN IF NOT EXISTS epc_prefixes text[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS app.tagging_job_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  job_id uuid NOT NULL REFERENCES app.tagging_jobs(id) ON DELETE CASCADE,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE RESTRICT,
  sequence integer NOT NULL CHECK (sequence >= 1),
  print_batch_item_id uuid REFERENCES app.print_batch_items(id) ON DELETE RESTRICT,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'done', 'skipped', 'problem')),
  problem_kind text CHECK (problem_kind IS NULL OR problem_kind IN ('already_used', 'wrong_type', 'weak_read', 'other_label', 'other')),
  reason text CHECK (reason IS NULL OR char_length(reason) <= 200),
  note text CHECK (note IS NULL OR char_length(note) <= 500),
  epc text,
  done_at timestamptz,
  done_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  device_id uuid REFERENCES app.devices(id) ON DELETE RESTRICT,
  last_op_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, asset_id)
);
CREATE INDEX IF NOT EXISTS idx_tagging_job_assets_job ON app.tagging_job_assets (job_id, state, sequence);
CREATE INDEX IF NOT EXISTS idx_tagging_job_assets_asset ON app.tagging_job_assets (company_id, asset_id);
ALTER TABLE app.tagging_job_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tagging_job_assets FORCE ROW LEVEL SECURITY;
CREATE POLICY tagging_job_assets_tenant ON app.tagging_job_assets USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON app.tagging_job_assets TO app_api, app_worker;
GRANT SELECT ON app.tagging_job_assets TO app_readonly;

-- Each skip, problem, reset or move a handheld sends once; a retry with the same id changes nothing.
CREATE TABLE IF NOT EXISTS app.tagging_ops (
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  op_id uuid NOT NULL,
  kind text NOT NULL,
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, op_id)
);
ALTER TABLE app.tagging_ops ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tagging_ops FORCE ROW LEVEL SECURITY;
CREATE POLICY tagging_ops_tenant ON app.tagging_ops USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON app.tagging_ops TO app_api, app_worker;
GRANT SELECT ON app.tagging_ops TO app_readonly;

-- ---- Old jobs: branch, scope and their asset lists ---------------------------------------------------------
UPDATE app.tagging_jobs j SET branch_id = pb.branch_id, scope_kind = coalesce(j.scope_kind, 'print_batch'), scope_label = coalesce(j.scope_label, j.filter->>'scopeLabel', pb.batch_code)
  FROM app.print_batches pb WHERE pb.id = j.print_batch_id AND j.branch_id IS NULL;
UPDATE app.tagging_jobs j SET branch_id = l.branch_id, scope_kind = coalesce(j.scope_kind, 'location'), scope_label = coalesce(j.scope_label, l.name)
  FROM app.locations l WHERE l.id = j.location_id AND j.branch_id IS NULL;
UPDATE app.tagging_jobs j SET branch_id = (j.filter->>'branch')::uuid, scope_kind = coalesce(j.scope_kind, 'selection'), scope_label = coalesce(j.scope_label, j.filter->>'scopeLabel')
  WHERE j.branch_id IS NULL AND j.filter->>'branch' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

-- Print-batch jobs: their labels, done when the label was applied
INSERT INTO app.tagging_job_assets (company_id, job_id, asset_id, sequence, print_batch_item_id, state, done_at)
SELECT j.company_id, j.id, i.asset_id, row_number() OVER (PARTITION BY j.id ORDER BY i.sequence), i.id,
       CASE WHEN i.state = 'applied' OR a.tag_state IN ('tagged', 'verified') THEN 'done' ELSE 'pending' END,
       CASE WHEN i.state = 'applied' THEN i.applied_at END
  FROM app.tagging_jobs j
  JOIN app.print_batch_items i ON i.print_batch_id = j.print_batch_id AND i.state <> 'voided'
  JOIN app.assets a ON a.id = i.asset_id
 WHERE j.status IN ('open', 'in_progress')
ON CONFLICT (job_id, asset_id) DO NOTHING;

-- Location jobs without labels: every asset of the place (and below) that needed a tag
INSERT INTO app.tagging_job_assets (company_id, job_id, asset_id, sequence, state)
SELECT j.company_id, j.id, a.id, row_number() OVER (PARTITION BY j.id ORDER BY a.location_path, a.asset_code), 'pending'
  FROM app.tagging_jobs j
  JOIN app.locations l ON l.id = j.location_id
  JOIN app.assets a ON a.location_path <@ l.path AND a.is_active AND a.status <> 'disposed' AND a.tag_state IN ('not_tagged', 'printed')
 WHERE j.status IN ('open', 'in_progress') AND j.print_batch_id IS NULL
ON CONFLICT (job_id, asset_id) DO NOTHING;
