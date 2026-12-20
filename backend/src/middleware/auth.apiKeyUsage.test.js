/**
 * #554: requireAuth records API key usage for allowed, scope-denied and
 * unknown-key requests. Also checks the JWT path tags cookie vs bearer
 * sessions (#553) and loads the user with a single, valid query.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const proxyquire = require('proxyquire').noCallThru();

const KEY = 'cp_live_' + '1f'.repeat(24);

function build({ keyRow = { id: 'key-1', user_id: 'user-1', scopes: ['read'] }, userRow = { role: 'creator', is_admin: false, is_super_admin: false, is_banned: false, token_version: 0 } } = {}) {
  const usage = [];
  const queries = [];
  const { requireAuth } = proxyquire('./auth', {
    '../config/database': {
      query: async (text, params) => {
        queries.push({ text, params });
        if (text.includes('FROM api_keys')) return { rows: keyRow ? [keyRow] : [] };
        if (text.includes('FROM users')) return { rows: userRow ? [userRow] : [] };
        return { rows: [] };
      },
    },
    '@sentry/node': { setUser: () => {} },
    '../services/apiKeyUsage': {
      recordApiKeyUsage: (db, req, opts) => usage.push({ method: req.method, url: req.originalUrl, ...opts }),
    },
  });
  const app = express();
  app.use(cookieParser());
  app.all('/api/*', requireAuth, (req, res) => res.json({ via: req.auth.via ?? null, kind: req.auth.kind }));
  return { app, usage, queries };
}

test('an allowed API key request is recorded with outcome allowed', async () => {
  const { app, usage } = build();
  const res = await request(app).get('/api/campaigns').set('Authorization', `Bearer ${KEY}`);
  assert.equal(res.status, 200);
  assert.deepEqual(usage, [{ method: 'GET', url: '/api/campaigns', apiKeyId: 'key-1', userId: 'user-1', outcome: 'allowed' }]);
});

test('a request outside the key scopes is recorded as scope_denied and gets 403', async () => {
  const { app, usage } = build();
  const res = await request(app).post('/api/withdrawals/request').set('Authorization', `Bearer ${KEY}`);
  assert.equal(res.status, 403);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].outcome, 'scope_denied');
  assert.equal(usage[0].apiKeyId, 'key-1');
});

test('an unknown or revoked key is recorded as invalid_key and gets 401', async () => {
  const { app, usage } = build({ keyRow: null });
  const res = await request(app).get('/api/campaigns').set('Authorization', `Bearer ${KEY}`);
  assert.equal(res.status, 401);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].outcome, 'invalid_key');
  assert.equal(usage[0].rawKey, KEY, 'the service receives the key only to derive its prefix');
});

test('JWT requests are not recorded as API key usage and are tagged cookie or bearer', async () => {
  const { app, usage } = build();
  const token = jwt.sign({ userId: 'user-1', tv: 0 }, process.env.JWT_SECRET);
  const viaCookie = await request(app).get('/api/me').set('Cookie', `cp_token=${token}`);
  const viaBearer = await request(app).get('/api/me').set('Authorization', `Bearer ${token}`);
  assert.deepEqual(viaCookie.body, { via: 'cookie', kind: 'jwt' });
  assert.deepEqual(viaBearer.body, { via: 'bearer', kind: 'jwt' });
  assert.equal(usage.length, 0);
});

test('the user row is loaded with one SQL string and an array of params', async () => {
  const { app, queries } = build();
  const token = jwt.sign({ userId: 'user-1', tv: 0 }, process.env.JWT_SECRET);
  await request(app).get('/api/me').set('Authorization', `Bearer ${token}`);
  const userQuery = queries.find((q) => q.text.includes('FROM users'));
  assert.ok(Array.isArray(userQuery.params), 'second argument to db.query must be the params array');
  assert.deepEqual(userQuery.params, ['user-1']);
  assert.match(userQuery.text, /token_version/);
});
