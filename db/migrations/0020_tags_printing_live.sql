-- ============================================================================
-- Migration 0020: Tags & Printing live (download log, batch scope, EPC sequence)
-- Reference: tags_printing_implementation_plan.md §5
-- ============================================================================

-- 1. Print batch extras for the live UI
ALTER TABLE app.print_batches
  ADD COLUMN IF NOT EXISTS scope_label text,
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES app.branches(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS file_count integer NOT NULL DEFAULT 0 CHECK (file_count >= 0),
  ADD COLUMN IF NOT EXISTS progress_pct smallint NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS reprint_of_batch_id uuid REFERENCES app.print_batches(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS voided_at timestamptz,
  ADD COLUMN IF NOT EXISTS voided_by uuid REFERENCES app.users(id) ON DELETE RESTRICT;

ALTER TABLE app.print_batch_items
  ADD COLUMN IF NOT EXISTS void_reason text;

CREATE INDEX IF NOT EXISTS idx_print_batch_items_batch_state
  ON app.print_batch_items (company_id, print_batch_id, state);

CREATE INDEX IF NOT EXISTS idx_tagging_jobs_print_batch
  ON app.tagging_jobs (company_id, print_batch_id);

-- 2. Download log + 5-minute single-use download tokens
CREATE TABLE IF NOT EXISTS app.print_batch_downloads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  print_batch_id uuid NOT NULL REFERENCES app.print_batches(id) ON DELETE CASCADE,
  file_index integer NOT NULL DEFAULT 1 CHECK (file_index >= 1),
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  ip inet,
  is_reprint boolean NOT NULL DEFAULT false,
  token_hash char(64) NOT NULL,
  expires_at timestamptz NOT NULL,
  downloaded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (token_hash)
);

CREATE INDEX IF NOT EXISTS idx_print_batch_downloads_batch
  ON app.print_batch_downloads (company_id, print_batch_id, downloaded_at DESC);

ALTER TABLE app.print_batch_downloads ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.print_batch_downloads FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'app' AND tablename = 'print_batch_downloads'
  ) THEN
    CREATE POLICY print_batch_downloads_tenant ON app.print_batch_downloads
      USING (company_id = app.current_company_id())
      WITH CHECK (company_id = app.current_company_id());
  END IF;
END
$$;

GRANT SELECT, INSERT, UPDATE ON app.print_batch_downloads TO app_api, app_worker;
GRANT SELECT ON app.print_batch_downloads TO app_readonly;
GRANT ALL ON app.print_batch_downloads TO app_migrator;

-- 3. Default system EPC sequence (96-bit: 12-hex company prefix + 12-hex serial)
INSERT INTO app.epc_sequences (company_id, scheme, prefix_hex, next_serial)
SELECT c.id, 'company_prefix_serial', 'E28011606001', 1
  FROM app.companies c
ON CONFLICT (company_id, scheme) DO NOTHING;

-- 4. Backfill scope/branch on existing batches
UPDATE app.print_batches pb
   SET file_count = GREATEST(1, CEIL(pb.asset_count::numeric / pb.labels_per_file)::int),
       progress_pct = 100,
       scope_label = COALESCE(pb.scope_label, 'Seeded batch')
 WHERE pb.file_count = 0 AND pb.status = 'ready';
