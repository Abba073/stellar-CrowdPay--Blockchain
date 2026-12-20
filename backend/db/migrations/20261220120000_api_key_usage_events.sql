-- API key usage audit trail (#554). One row per API-key-authenticated request,
-- including requests rejected for a missing scope and attempts with an unknown
-- or revoked key, so a leaked key can be investigated after the fact.
-- IPs are stored as a network prefix and user agents truncated (see
-- src/utils/securityRedaction.js); raw keys and hashes are never stored.

CREATE TABLE IF NOT EXISTS api_key_usage_events (
  id              BIGSERIAL PRIMARY KEY,
  -- NULL for attempts with an unknown or revoked key.
  api_key_id      UUID REFERENCES api_keys(id) ON DELETE CASCADE,
  user_id         UUID REFERENCES users(id) ON DELETE CASCADE,
  -- First 16 characters of the presented key (the public cp_live_ prefix plus
  -- 8 random characters), so unknown-key attempts can still be grouped.
  key_prefix      TEXT,
  -- read | write | withdrawals | developer
  endpoint_class  TEXT NOT NULL,
  method          TEXT NOT NULL,
  -- allowed | scope_denied | invalid_key
  outcome         TEXT NOT NULL,
  ip_prefix       TEXT,
  user_agent      TEXT,
  request_id      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_api_key_usage_key_created
  ON api_key_usage_events (api_key_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_api_key_usage_outcome_created
  ON api_key_usage_events (outcome, created_at DESC);
