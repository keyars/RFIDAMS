-- Notices about two-step sign-in. All are security notices, so people cannot switch them off.
INSERT INTO app.notification_events (key, module, label, who, sort_order, required) VALUES
  ('mfa_changed', 'users', 'Your two-step sign-in was changed', 'The person concerned', 53, true),
  ('mfa_recovery_used', 'users', 'A recovery code was used to sign in', 'The person concerned', 54, true),
  ('mfa_recovery_low', 'users', 'You are running low on recovery codes', 'The person concerned', 55, true),
  ('mfa_locked', 'users', 'Two-step sign-in was locked after wrong codes', 'The person concerned', 56, true),
  ('mfa_admin_change', 'users', 'Someone''s two-step sign-in was reset or turned off', 'People who manage users', 57, true)
ON CONFLICT (key) DO NOTHING;

INSERT INTO app.notification_rules (company_id, event_key, email, in_app, handheld)
SELECT c.id, e.key, false, true, false FROM app.companies c CROSS JOIN app.notification_events e
WHERE e.key IN ('mfa_changed', 'mfa_recovery_used', 'mfa_recovery_low', 'mfa_locked', 'mfa_admin_change')
ON CONFLICT (company_id, event_key) DO NOTHING;
