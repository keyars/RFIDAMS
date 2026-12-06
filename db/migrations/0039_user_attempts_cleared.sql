-- Wrong handheld PINs are counted from the append-only sign-in log. An unlock or PIN reset
-- moves this marker instead of deleting log rows; only attempts after it count.
ALTER TABLE app.users ADD COLUMN attempts_cleared_at timestamptz;
