/**
 * API key usage audit logging (#554).
 *
 * Every request authenticated with an API key (and every attempt with an
 * unknown or revoked key) is recorded with the key id, a coarse endpoint
 * class, the method, the outcome and a redacted IP / user agent. Recording is
 * best effort: a failed insert is logged and never affects the request.
 */
const logger = require('../config/logger');
const { redactIp, redactUserAgent } = require('../utils/securityRedaction');

const KEY_PREFIX_LENGTH = 16;
const OUTCOMES = new Set(['allowed', 'scope_denied', 'invalid_key']);

/**
 * Coarse class for an API path, mirroring the scope rules in
 * middleware/auth.js#assertApiKeyScopes: developer resources, withdrawals,
 * then reads vs writes. Paths and ids are deliberately not stored.
 */
function classifyEndpoint(method, path) {
  const p = String(path || '').split('?')[0];
  if (p.startsWith('/api/api-keys') || p.startsWith('/api/webhooks')) return 'developer';
  if (p.startsWith('/api/withdrawals')) return method === 'GET' || method === 'HEAD' ? 'read' : 'withdrawals';
  return method === 'GET' || method === 'HEAD' ? 'read' : 'write';
}

/** Public prefix of a presented key, never the full secret. */
function keyPrefixOf(rawKey) {
  return typeof rawKey === 'string' && rawKey ? rawKey.slice(0, KEY_PREFIX_LENGTH) : null;
}

function requestIdOf(req) {
  return req.id || req.requestId || req.get?.('x-request-id') || null;
}

/** Builds the row that will be stored; exported for tests. */
function buildUsageRecord(req, { apiKeyId = null, userId = null, rawKey = null, outcome }) {
  if (!OUTCOMES.has(outcome)) throw new Error(`unknown api key usage outcome: ${outcome}`);
  return {
    apiKeyId,
    userId,
    keyPrefix: keyPrefixOf(rawKey),
    endpointClass: classifyEndpoint(req.method, req.originalUrl || req.url),
    method: req.method,
    outcome,
    ipPrefix: redactIp(req.ip),
    userAgent: redactUserAgent(req.get?.('user-agent') ?? req.headers?.['user-agent']),
    requestId: requestIdOf(req),
  };
}

async function recordApiKeyUsage(db, req, opts) {
  try {
    const r = buildUsageRecord(req, opts);
    await db.query(
      `INSERT INTO api_key_usage_events
         (api_key_id, user_id, key_prefix, endpoint_class, method, outcome, ip_prefix, user_agent, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [r.apiKeyId, r.userId, r.keyPrefix, r.endpointClass, r.method, r.outcome, r.ipPrefix, r.userAgent, r.requestId]
    );
    if (r.outcome !== 'allowed') {
      logger.warn('security_alert: api key request rejected', {
        outcome: r.outcome,
        apiKeyId: r.apiKeyId,
        keyPrefix: r.keyPrefix,
        endpointClass: r.endpointClass,
        ipPrefix: r.ipPrefix,
      });
    }
  } catch (err) {
    logger.error('Failed to record api key usage', { error: err.message });
  }
}

/**
 * Usage rows for one key, newest first, keyset-paginated by `beforeId`.
 * The caller is responsible for checking the key belongs to the requester.
 */
async function listApiKeyUsage(db, apiKeyId, { limit = 50, beforeId = null, outcome = null } = {}) {
  const { rows } = await db.query(
    `SELECT id, endpoint_class, method, outcome, ip_prefix, user_agent, request_id, created_at
       FROM api_key_usage_events
      WHERE api_key_id = $1
        AND ($3::text IS NULL OR outcome = $3)
        AND ($4::bigint IS NULL OR id < $4)
      ORDER BY id DESC
      LIMIT $2`,
    [apiKeyId, limit, outcome, beforeId]
  );
  return rows;
}

module.exports = {
  classifyEndpoint,
  keyPrefixOf,
  buildUsageRecord,
  recordApiKeyUsage,
  listApiKeyUsage,
  OUTCOMES,
};
