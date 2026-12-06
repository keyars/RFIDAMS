-- app.set_updated_at() also bumps a version column, which this small table does not have; use a plain timestamp trigger instead.
DROP TRIGGER trg_notification_preferences_updated_at ON app.notification_preferences;
CREATE FUNCTION app.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
CREATE TRIGGER trg_notification_preferences_updated_at BEFORE UPDATE ON app.notification_preferences FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
