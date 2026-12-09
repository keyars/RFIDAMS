-- Track real-time UHF scanning state reported by handheld heartbeat pings
ALTER TABLE app.devices
  ADD COLUMN IF NOT EXISTS is_scanning boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS scanning_updated_at timestamptz;
