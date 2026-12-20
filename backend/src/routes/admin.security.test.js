/** #551 / #554: admin security endpoints (lockouts, auth events, unlock, key usage). */
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const proxyquire = require('proxyquire').noCallThru();

function build({ isAdmin = true, lockout = {}, usage = {} } = {}) {
  const queries = [];
  const calls = { unlock: [], events: [], usage: [] };
  const router = proxyquire('./admin', {
    '../config/database': { query: async (text, params) => { queries.push({ text, params }); return { rows: [] }; } },
    '../config/logger': { info: () => {}, warn: () => {}, error: () => {} },
    '../services/reconciliation': { reconcileSingleCampaign: async () => ({}) },
    '../utils/cache': { invalidate: () => {}, invalidatePrefix: () => {} },
    '../middleware/requestContext': { getRequestContext: () => null },
    '../services/loginLockout': {
      AUTH_EVENT_TYPES: ['login_failed', 'login_succeeded', 'login_locked', 'login_blocked', 'login_unlocked'],
      listActiveLockouts: async () => lockout.list ?? [],
      listAuthEvents: async (_db, opts) => { calls.events.push(opts); return lockout.events ?? []; },
      unlockLogin: async (_db, email, opts) => { calls.unlock.push({ email, ...opts }); return lockout.unlockResult ?? null; },
    },
    '../services/apiKeyUsage': {
      OUTCOMES: new Set(['allowed', 'scope_denied', 'invalid_key']),
      listApiKeyUsage: async (_db, id, opts) => { calls.usage.push({ id, ...opts }); return usage.rows ?? []; },
    },
    '../middleware/auth': {
      requireAuth: (req, _res, next) => { req.user = { userId: 'admin-1', is_admin: isAdmin }; next(); },
      requireAdmin: (req, res, next) => (req.user.is_admin ? next() : res.status(403).json({ error: 'forbidden' })),
      requireSuperAdmin: (_req, res) => res.status(403).end(),
    },
  });
  const app = express();
  app.use(express.json());
  app.use('/api/admin', router);
  return { app, queries, calls };
}

const KEY_ID = '7d1c0e2a-3b4c-4d5e-8f60-718293a4b5c6';

test('non-admins cannot reach the security endpoints', async () => {
  const { app } = build({ isAdmin: false });
  for (const [m, p] of [['get', '/security/lockouts'], ['get', '/security/auth-events'], ['post', '/security/lockouts/unlock'], ['get', `/security/api-keys/${KEY_ID}/usage`]]) {
    const res = await request(app)[m](`/api/admin${p}`);
    assert.equal(res.status, 403, p);
  }
});

test('GET /security/lockouts returns active lockouts', async () => {
  const list = [{ email: 'a@x.io', retry_after_seconds: 30 }];
  const { app } = build({ lockout: { list } });
  const res = await request(app).get('/api/admin/security/lockouts');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { lockouts: list });
});

test('GET /security/auth-events validates filters and paginates', async () => {
  const events = [{ id: '9' }, { id: '8' }];
  const { app, calls } = build({ lockout: { events } });
  assert.equal((await request(app).get('/api/admin/security/auth-events?event_type=password_dump')).status, 400);
  assert.equal((await request(app).get('/api/admin/security/auth-events?limit=0')).status, 400);
  assert.equal((await request(app).get('/api/admin/security/auth-events?before_id=abc')).status, 400);
  const res = await request(app).get('/api/admin/security/auth-events?event_type=login_locked&email=a@x.io&limit=2&before_id=20');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.pagination, { limit: 2, next_before_id: '8' });
  assert.deepEqual(calls.events.at(-1), { eventType: 'login_locked', email: 'a@x.io', limit: 2, beforeId: '20' });
});

test('POST /security/lockouts/unlock validates input and 404s when not locked', async () => {
  const { app } = build();
  assert.equal((await request(app).post('/api/admin/security/lockouts/unlock').send({})).status, 400);
  assert.equal((await request(app).post('/api/admin/security/lockouts/unlock').send({ email: 'a@x.io', note: 5 })).status, 400);
  const res = await request(app).post('/api/admin/security/lockouts/unlock').send({ email: 'a@x.io' });
  assert.equal(res.status, 404);
});

test('POST /security/lockouts/unlock unlocks and writes an admin_actions row for accounts', async () => {
  const { app, calls, queries } = build({ lockout: { unlockResult: { email: 'a@x.io', userId: '11111111-1111-4111-8111-111111111111' } } });
  const res = await request(app).post('/api/admin/security/lockouts/unlock').set('User-Agent', 'admin-ui').send({ email: 'A@x.io', note: 'verified' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { unlocked: true, email: 'a@x.io' });
  assert.equal(calls.unlock[0].adminUserId, 'admin-1');
  assert.equal(calls.unlock[0].note, 'verified');
  const audit = queries.find((q) => q.text.includes('INSERT INTO admin_actions'));
  assert.ok(audit, 'admin_actions row written');
  assert.deepEqual(audit.params.slice(0, 4), ['admin-1', 'unlock_login', 'user', '11111111-1111-4111-8111-111111111111']);
  assert.equal(audit.params[6], 'admin-ui');
});

test('unlocking an email with no account skips admin_actions (target_id is a UUID)', async () => {
  const { app, queries } = build({ lockout: { unlockResult: { email: 'ghost@x.io', userId: null } } });
  const res = await request(app).post('/api/admin/security/lockouts/unlock').send({ email: 'ghost@x.io' });
  assert.equal(res.status, 200);
  assert.equal(queries.filter((q) => q.text.includes('admin_actions')).length, 0);
});

test('GET /security/api-keys/:id/usage validates and passes filters', async () => {
  const { app, calls } = build({ usage: { rows: [{ id: 3 }] } });
  assert.equal((await request(app).get('/api/admin/security/api-keys/nope/usage')).status, 400);
  assert.equal((await request(app).get(`/api/admin/security/api-keys/${KEY_ID}/usage?outcome=bogus`)).status, 400);
  const res = await request(app).get(`/api/admin/security/api-keys/${KEY_ID}/usage?outcome=invalid_key&limit=1`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { usage: [{ id: 3 }], pagination: { limit: 1, next_before_id: '3' } });
  assert.deepEqual(calls.usage[0], { id: KEY_ID, limit: 1, beforeId: null, outcome: 'invalid_key' });
});
