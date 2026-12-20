const crypto = require('crypto');
const router = require('express').Router();
const db = require('../config/database');
const { requireAuth } = require('../middleware/auth');
const { hashApiKey } = require('../middleware/auth');
const { apiKeyCreateValidation, validateRequestUnprocessable } = require('../middleware/requestSchemas');
const { sendErrorResponse } = require('../middleware/errorHandler');
const { listApiKeyUsage, OUTCOMES: USAGE_OUTCOMES } = require('../services/apiKeyUsage');

const ALLOWED_SCOPES = new Set(['read', 'write', 'withdrawals', 'developer', 'full']);
const PRIVILEGED_SCOPES = new Set(['full', 'developer']);

function normalizeScopes(input, user) {
  if (!input || !Array.isArray(input) || !input.length) {
    return ['read', 'write', 'withdrawals'];
  }
  const isAdmin = user && user.is_admin;
  const out = [...new Set(
    input.filter((s) => {
      if (typeof s !== 'string' || !ALLOWED_SCOPES.has(s)) return false;
      // Privileged scopes (full, developer) are restricted to admin users.
      if (PRIVILEGED_SCOPES.has(s) && !isAdmin) return false;
      return true;
    })
  )];
  return out.length ? out : ['read', 'write', 'withdrawals'];
}

/**
 * @openapi
 * /api/api-keys:
 *   get:
 *     summary: List the caller's API keys
 *     description: Returns all API keys owned by the authenticated user, including revoked ones.
 *     tags: [API Keys]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of API keys (never includes the raw key or hash)
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/ApiKey'
 *       401:
 *         description: Missing or invalid authentication
 */
router.get('/', requireAuth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT id, label, scopes, key_prefix, last_used_at, created_at, revoked_at
     FROM api_keys WHERE user_id = $1 ORDER BY created_at DESC`,
    [req.user.userId]
  );
  res.json(rows);
});

/**
 * @openapi
 * /api/api-keys:
 *   post:
 *     summary: Create a new API key
 *     description: >
 *       Creates an API key for the authenticated user. The raw key is returned
 *       exactly once in the `api_key` field and cannot be retrieved again.
 *     tags: [API Keys]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               label:
 *                 type: string
 *                 example: CI deploy key
 *               scopes:
 *                 type: array
 *                 items:
 *                   type: string
 *                   enum: [read, write, withdrawals, developer, full]
 *                 example: [read, write]
 *     responses:
 *       201:
 *         description: API key created; `api_key` contains the raw secret
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiKey'
 *                 - type: object
 *                   properties:
 *                     api_key:
 *                       type: string
 *                       example: cp_live_0123456789abcdef0123456789abcdef0123456789abcdef
 *                     message:
 *                       type: string
 *       401:
 *         description: Missing or invalid authentication
 */
router.post('/', requireAuth, apiKeyCreateValidation, validateRequestUnprocessable, async (req, res) => {
  const label = (req.body && req.body.label) || 'API key';
  const requestedScopes = req.body && req.body.scopes;

  // Reject non-admin users who explicitly request privileged scopes so they
  // get a clear error instead of silently receiving a reduced scope set.
  if (Array.isArray(requestedScopes)) {
    const privilegedRequested = requestedScopes.some((s) => PRIVILEGED_SCOPES.has(s));
    if (privilegedRequested && !req.user.is_admin) {
      return res.status(403).json({
        error: 'The "full" and "developer" scopes require admin privileges',
      });
    }
  }

  const scopes = normalizeScopes(requestedScopes, req.user);
  const rawKey = `cp_live_${crypto.randomBytes(24).toString('hex')}`;
  const keyPrefix = `${rawKey.slice(0, 14)}…`;
  const keyHash = hashApiKey(rawKey);

  const { rows } = await db.query(
    `INSERT INTO api_keys (user_id, key_prefix, key_hash, label, scopes)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, label, scopes, key_prefix, created_at`,
    [req.user.userId, keyPrefix, keyHash, label, scopes]
  );

  res.status(201).json({
    ...rows[0],
    api_key: rawKey,
    message: 'Store this key securely; it cannot be shown again.',
  });
});

/**
 * @openapi
 * /api/api-keys/{id}:
 *   delete:
 *     summary: Revoke an API key
 *     description: Marks the key as revoked. Revoked keys can no longer authenticate.
 *     tags: [API Keys]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Key revoked
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 revoked:
 *                   type: boolean
 *                   example: true
 *                 id:
 *                   type: string
 *                   format: uuid
 *       401:
 *         description: Missing or invalid authentication
 *       404:
 *         description: API key not found or already revoked
 */
router.delete('/:id', requireAuth, async (req, res) => {
  const { rows } = await db.query(
    `UPDATE api_keys SET revoked_at = NOW()
     WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
     RETURNING id`,
    [req.params.id, req.user.userId]
  );
  if (!rows.length) return sendErrorResponse(res, 404, 'API key not found');
  res.json({ revoked: true, id: rows[0].id });
});

/**
 * @openapi
 * /api/api-keys/{id}/usage:
 *   get:
 *     summary: Usage audit for one of the caller's API keys
 *     description: >
 *       Newest first. Each entry has the endpoint class (read, write,
 *       withdrawals, developer), method, outcome (allowed, scope_denied),
 *       the client IP reduced to a network prefix and a truncated user agent.
 *     tags: [API Keys]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *       - { in: query, name: outcome, schema: { type: string, enum: [allowed, scope_denied] } }
 *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100, default: 50 } }
 *       - { in: query, name: before_id, schema: { type: string }, description: Keyset cursor from pagination.next_before_id }
 *     responses:
 *       200: { description: Usage entries }
 *       400: { description: Invalid parameter }
 *       404: { description: Key not found or not owned by the caller }
 */
router.get('/:id/usage', requireAuth, async (req, res) => {
  const { id } = req.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return sendErrorResponse(res, 400, 'id must be a UUID');
  }
  const { limit = '50', before_id: beforeId, outcome } = req.query;
  if (!/^\d+$/.test(String(limit)) || Number(limit) < 1) {
    return sendErrorResponse(res, 400, 'limit must be a positive integer');
  }
  if (beforeId !== undefined && !/^[1-9]\d{0,17}$/.test(String(beforeId))) {
    return sendErrorResponse(res, 400, 'before_id must be a positive integer');
  }
  if (outcome !== undefined && !USAGE_OUTCOMES.has(outcome)) {
    return sendErrorResponse(res, 400, `outcome must be one of: ${[...USAGE_OUTCOMES].join(', ')}`);
  }
  try {
    const owned = await db.query('SELECT id FROM api_keys WHERE id = $1 AND user_id = $2', [id, req.user.userId]);
    if (!owned.rows.length) return sendErrorResponse(res, 404, 'API key not found');
    const limitNum = Math.min(Number(limit), 100);
    const usage = await listApiKeyUsage(db, id, { limit: limitNum, beforeId: beforeId ?? null, outcome: outcome ?? null });
    res.json({
      usage,
      pagination: {
        limit: limitNum,
        next_before_id: usage.length === limitNum ? String(usage[usage.length - 1].id) : null,
      },
    });
  } catch {
    sendErrorResponse(res, 500, 'Failed to load API key usage');
  }
});

module.exports = router;
