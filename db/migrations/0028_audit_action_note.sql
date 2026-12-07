-- M5 decisions: the handheld's note on a decision (for example why an unknown tag was reported).
ALTER TABLE app.audit_results ADD COLUMN IF NOT EXISTS action_note text CHECK (action_note IS NULL OR char_length(action_note) <= 500);
