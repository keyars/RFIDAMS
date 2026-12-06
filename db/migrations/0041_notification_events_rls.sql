-- The list of notification events is the same for every company, like permissions: readable by all, changed only by migrations.
ALTER TABLE app.notification_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.notification_events FORCE ROW LEVEL SECURITY;
CREATE POLICY notification_events_global_read ON app.notification_events FOR SELECT USING (true);
