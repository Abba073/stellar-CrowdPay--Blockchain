-- #555: optional API key expiry and rotation. All columns are nullable, so
-- existing keys keep working exactly as before (no expiry, never rotated).
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
-- The key this one replaced, when it was created by POST /api/api-keys/:id/rotate.
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS rotated_from UUID REFERENCES api_keys(id) ON DELETE SET NULL;
-- When this key was rotated out; it keeps working until expires_at (the grace period).
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS rotated_at TIMESTAMPTZ;
