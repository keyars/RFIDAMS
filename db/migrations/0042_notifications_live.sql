-- ============================================================================
-- Migration 0042: Notifications live (inbox, dedupe, delivery queue, personal
-- choices, more events)
-- ============================================================================

-- ---- The inbox and the delivery queue share app.notifications ----
ALTER TABLE app.notifications
  ADD COLUMN dedupe_key text,
  ADD COLUMN link text,
  ADD COLUMN area text,
  ADD COLUMN cleared_at timestamptz,
  ADD COLUMN attempts smallint NOT NULL DEFAULT 0,
  ADD COLUMN last_attempt_at timestamptz,
  ADD COLUMN error text,
  ADD COLUMN delivered_at timestamptz;

CREATE UNIQUE INDEX uq_notifications_dedupe ON app.notifications (user_id, channel, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX idx_notifications_inbox ON app.notifications (user_id, created_at DESC) WHERE channel = 'in_app' AND cleared_at IS NULL;
CREATE INDEX idx_notifications_waiting ON app.notifications (channel, created_at) WHERE sent_at IS NULL AND channel <> 'in_app';
CREATE INDEX idx_notifications_age ON app.notifications (created_at);

-- ---- Event catalogue: defaults, required, handheld, more events ----
ALTER TABLE app.notification_events
  ADD COLUMN required boolean NOT NULL DEFAULT false,
  ADD COLUMN handheld_ok boolean NOT NULL DEFAULT false,
  ADD COLUMN default_in_app boolean NOT NULL DEFAULT true,
  ADD COLUMN default_email boolean NOT NULL DEFAULT false,
  ADD COLUMN default_handheld boolean NOT NULL DEFAULT false;

INSERT INTO app.notification_events (key, module, label, who, sort_order, required) VALUES
  ('transfer_dispatched', 'operations', 'A transfer was sent', 'The receiving branch', 32, false),
  ('audit_overdue', 'audits', 'An audit is overdue', 'The auditor and branch managers', 22, false),
  ('user_locked', 'users', 'Someone was locked out', 'People who manage users', 52, true),
  ('export_failed', 'reports', 'A report or export failed', 'The person who asked', 61, false),
  ('restore_requested', 'settings', 'A restore waits for a second administrator', 'Other administrators', 70, true),
  ('webhook_paused', 'settings', 'A webhook was paused after failing', 'People who manage integrations', 71, true);

UPDATE app.notification_events SET required = true WHERE key IN ('writeoff_requested', 'transfer_requested', 'disposal_requested', 'audit_submitted', 'user_reset_requested', 'device_enrol_pending');
UPDATE app.notification_events SET handheld_ok = true WHERE key IN ('asset_missing', 'watchlist_hit', 'audit_rejected', 'audit_overdue', 'transfer_dispatched', 'transfer_received', 'checkout_overdue');

INSERT INTO app.notification_rules (company_id, event_key, email, in_app, handheld)
SELECT c.id, e.key, false, true, false FROM app.companies c CROSS JOIN app.notification_events e
ON CONFLICT (company_id, event_key) DO NOTHING;

-- Backfill what the list needs
UPDATE app.notifications n SET link = n.payload->>'link', area = e.module
  FROM app.notification_events e WHERE e.key = n.event_key;
UPDATE app.notifications SET area = 'other' WHERE area IS NULL;

-- ---- Each person's own choices (they can turn a channel off, never on) ----
CREATE TABLE app.notification_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  event_key text NOT NULL REFERENCES app.notification_events(key),
  in_app boolean NOT NULL DEFAULT true,
  email boolean NOT NULL DEFAULT true,
  handheld boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, event_key)
);
ALTER TABLE app.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.notification_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY notification_preferences_tenant ON app.notification_preferences USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON app.notification_preferences TO app_api, app_worker;
GRANT SELECT ON app.notification_preferences TO app_readonly;
CREATE TRIGGER trg_notification_preferences_updated_at BEFORE UPDATE ON app.notification_preferences FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- ---- Housekeeping, run by the daily job ----
CREATE FUNCTION app.clean_notifications() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_catalog AS $$
DECLARE n integer;
BEGIN
  DELETE FROM app.notifications
   WHERE (read_at IS NOT NULL AND read_at < now() - interval '90 days')
      OR created_at < now() - interval '12 months'
      OR (channel <> 'in_app' AND error IS NOT NULL AND created_at < now() - interval '30 days');
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION app.clean_notifications() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.clean_notifications() TO app_api, app_worker;

-- Email queue: who is waiting, across companies (the sender runs without a company)
CREATE FUNCTION app.waiting_email(p_limit integer)
RETURNS TABLE (id uuid, company_id uuid, user_id uuid, title text, body text, link text, attempts smallint, email text)
LANGUAGE sql SECURITY DEFINER SET search_path = app, pg_catalog AS $$
  SELECT n.id, n.company_id, n.user_id, n.title, n.body, n.link, n.attempts, u.email::text
    FROM app.notifications n JOIN app.users u ON u.id = n.user_id
   WHERE n.channel = 'email' AND n.sent_at IS NULL AND n.error IS NULL AND u.status = 'active' AND u.email IS NOT NULL
     AND (n.last_attempt_at IS NULL OR n.last_attempt_at < now() - (CASE n.attempts WHEN 0 THEN 0 WHEN 1 THEN 1 WHEN 2 THEN 5 WHEN 3 THEN 30 ELSE 120 END) * interval '1 minute')
   ORDER BY n.created_at LIMIT p_limit
$$;
REVOKE ALL ON FUNCTION app.waiting_email(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.waiting_email(integer) TO app_api, app_worker;

CREATE FUNCTION app.mark_email(p_id uuid, p_ok boolean, p_error text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = app, pg_catalog AS $$
  UPDATE app.notifications SET attempts = attempts + 1, last_attempt_at = now(),
         sent_at = CASE WHEN p_ok THEN now() ELSE NULL END,
         error = CASE WHEN p_ok THEN NULL WHEN attempts + 1 >= 5 THEN left(coalesce(p_error, 'Could not send.'), 300) ELSE NULL END
   WHERE id = p_id AND channel = 'email'
$$;
REVOKE ALL ON FUNCTION app.mark_email(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mark_email(uuid, boolean, text) TO app_api, app_worker;
