-- Audit tasks get a short code people can quote (AT-0001), a note from the person who assigned them, and attachments.
CREATE SEQUENCE IF NOT EXISTS app.audit_task_code_seq;
GRANT USAGE, SELECT ON SEQUENCE app.audit_task_code_seq TO app_api, app_worker;

ALTER TABLE app.audit_tasks ADD COLUMN IF NOT EXISTS task_code text;
ALTER TABLE app.audit_tasks ADD COLUMN IF NOT EXISTS assigner_note text CHECK (assigner_note IS NULL OR char_length(assigner_note) <= 1000);

-- Old tasks get codes in the order they were made
UPDATE app.audit_tasks t SET task_code = 'AT-' || lpad(n.rn::text, 4, '0')
  FROM (SELECT id, nextval('app.audit_task_code_seq') AS rn FROM (SELECT id FROM app.audit_tasks WHERE task_code IS NULL ORDER BY created_at, id) o) n
 WHERE t.id = n.id;

CREATE OR REPLACE FUNCTION app.set_audit_task_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.task_code IS NULL THEN
    NEW.task_code := 'AT-' || lpad(nextval('app.audit_task_code_seq')::text, 4, '0');
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_audit_tasks_task_code ON app.audit_tasks;
CREATE TRIGGER trg_audit_tasks_task_code BEFORE INSERT ON app.audit_tasks FOR EACH ROW EXECUTE FUNCTION app.set_audit_task_code();
ALTER TABLE app.audit_tasks ALTER COLUMN task_code SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_tasks_company_code ON app.audit_tasks (company_id, task_code);

CREATE TABLE IF NOT EXISTS app.audit_task_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  task_id uuid NOT NULL REFERENCES app.audit_tasks(id) ON DELETE CASCADE,
  file_id uuid NOT NULL REFERENCES app.files(id) ON DELETE RESTRICT,
  caption text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  UNIQUE (task_id, file_id)
);
CREATE INDEX IF NOT EXISTS idx_audit_task_files_task ON app.audit_task_files (task_id);
ALTER TABLE app.audit_task_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.audit_task_files FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_task_files_tenant ON app.audit_task_files USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON app.audit_task_files TO app_api, app_worker;
GRANT SELECT ON app.audit_task_files TO app_readonly;
