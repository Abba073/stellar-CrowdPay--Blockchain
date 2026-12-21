/** #554: GET /api/api-keys/:id/usage is owner-only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const proxyquire = require('proxyquire').noCallThru();

const KEY_ID = '7d1c0e2a-3b4c-4d5e-8f60-718293a4b5c6';

function build({ owned = true, rows = [] } = {}) {
  const seen = [];
  const router = proxyquire('./apiKeys', {
    '../config/database': {
      query: async (text, params) => {
        seen.push({ text, params });
        return { rows: text.includes('FROM api_keys') && owned ? [{ id: KEY_ID }] : [] };
      },
    },
    '../middleware/auth': {
      requireAuth: (req, _res, next) => { req.user = { userId: 'user-1' }; next(); },
      hashApiKey: () => 'h',
    },
    '../services/apiKeyUsage': {
      OUTCOMES: new Set(['allowed', 'scope_denied', 'invalid_key']),
      listApiKeyUsage: async (_db, id, opts) => { seen.push({ id, opts }); return rows; },
    },
  });
  const app = express();
  app.use('/api/api-keys', router);
  return { app, seen };
}

test('returns 404 for a key the caller does not own', async () => {
  const { app, seen } = build({ owned: false });
  const res = await request(app).get(`/api/api-keys/${KEY_ID}/usage`);
  assert.equal(res.status, 404);
  assert.deepEqual(seen[0].params, [KEY_ID, 'user-1']);
  assert.equal(seen.length, 1, 'usage is not read for foreign keys');
});

test('returns usage for an owned key with pagination', async () => {
  const { app, seen } = build({ rows: [{ id: '12', outcome: 'allowed' }] });
  const res = await request(app).get(`/api/api-keys/${KEY_ID}/usage?limit=1&before_id=40&outcome=allowed`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { usage: [{ id: '12', outcome: 'allowed' }], pagination: { limit: 1, next_before_id: '12' } });
  assert.deepEqual(seen[1], { id: KEY_ID, opts: { limit: 1, beforeId: '40', outcome: 'allowed' } });
});

test('rejects bad ids and parameters', async () => {
  const { app } = build();
  assert.equal((await request(app).get('/api/api-keys/x/usage')).status, 400);
  assert.equal((await request(app).get(`/api/api-keys/${KEY_ID}/usage?limit=-1`)).status, 400);
  assert.equal((await request(app).get(`/api/api-keys/${KEY_ID}/usage?before_id=0`)).status, 400);
  assert.equal((await request(app).get(`/api/api-keys/${KEY_ID}/usage?outcome=x`)).status, 400);
});
