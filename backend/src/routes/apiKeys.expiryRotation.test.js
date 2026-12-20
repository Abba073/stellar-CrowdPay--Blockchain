/** #555: optional API key expiry and rotation, through the HTTP routes. */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const proxyquire = require('proxyquire').noCallThru();

function build() {
  const keys = [];
  const users = { u1: { role: 'contributor', is_admin: false, is_super_admin: false, is_banned: false, token_version: 0 } };
  const active = (k) => !k.revoked_at && (!k.expires_at || k.expires_at > new Date());
  const db = {
    query: async (text, params = []) => {
      const sql = text.replace(/\s+/g, ' ');
      if (/FROM users WHERE id/.test(sql)) return { rows: users[params[0]] ? [users[params[0]]] : [] };
      if (/INSERT INTO api_keys/.test(sql)) {
        const [user_id, key_prefix, key_hash, label, scopes, expires_at = null, rotated_from = null] = params;
        const row = { id: crypto.randomUUID(), user_id, key_prefix, key_hash, label, scopes, expires_at, rotated_from, rotated_at: null, revoked_at: null, created_at: new Date() };
        keys.push(row);
        return { rows: [row] };
      }
      if (/FROM api_keys WHERE key_hash/.test(sql)) {
        assert.match(sql, /expires_at IS NULL OR expires_at > NOW\(\)/);
        const k = keys.find((r) => r.key_hash === params[0] && active(r));
        return { rows: k ? [k] : [] };
      }
      if (/UPDATE api_keys SET rotated_at/.test(sql)) {
        const k = keys.find((r) => r.id === params[0] && r.user_id === params[1] && active(r) && !r.rotated_at);
        if (!k) return { rows: [] };
        k.rotated_at = new Date();
        k.expires_at = k.expires_at && k.expires_at < params[2] ? k.expires_at : params[2];
        return { rows: [k] };
      }
      return { rows: [] };
    },
  };
  const auth = proxyquire('../middleware/auth', { '../config/database': db, '@sentry/node': { setUser: () => {} } });
  const router = proxyquire('./apiKeys', { '../config/database': db, '../middleware/auth': auth });
  const app = express();
  app.use(express.json());
  app.use('/api/api-keys', router);
  app.get('/api/ping', auth.requireAuth, (req, res) => res.json({ ok: true }));
  const session = `Bearer ${jwt.sign({ userId: 'u1', tv: 0 }, process.env.JWT_SECRET)}`;
  return { app, keys, session };
}

test('keys without expires_in_days never expire (existing behaviour)', async () => {
  const { app, session } = build();
  const res = await request(app).post('/api/api-keys').set('Authorization', session).send({ label: 'a' });
  assert.equal(res.status, 201);
  assert.equal(res.body.expires_at, null);
});

test('expires_in_days sets an expiry, and an expired key stops authenticating', async () => {
  const { app, session, keys } = build();
  const res = await request(app).post('/api/api-keys').set('Authorization', session).send({ label: 'b', expires_in_days: 30 });
  assert.equal(res.status, 201);
  const days = (new Date(res.body.expires_at) - Date.now()) / 86400e3;
  assert.ok(days > 29.9 && days <= 30, `expiry ${days} days`);
  const key = `Bearer ${res.body.api_key}`;
  assert.equal((await request(app).get('/api/ping').set('Authorization', key)).status, 200);
  keys[0].expires_at = new Date(Date.now() - 1000);
  assert.equal((await request(app).get('/api/ping').set('Authorization', key)).status, 401);
});

test('invalid expires_in_days is rejected', async () => {
  const { app, session } = build();
  for (const v of [0, 366, 'soon']) {
    const res = await request(app).post('/api/api-keys').set('Authorization', session).send({ expires_in_days: v });
    assert.equal(res.status, 422, String(v));
  }
});

test('rotate issues a replacement and keeps the old key working through the grace period', async () => {
  const { app, session, keys } = build();
  const created = await request(app).post('/api/api-keys').set('Authorization', session).send({ label: 'ci', scopes: ['read'] });
  const res = await request(app).post(`/api/api-keys/${created.body.id}/rotate`).set('Authorization', session).send({ grace_period_hours: 2 });
  assert.equal(res.status, 201);
  assert.equal(res.body.label, 'ci');
  assert.deepEqual(res.body.scopes, ['read']);
  assert.equal(res.body.rotated_from, created.body.id);
  assert.notEqual(res.body.api_key, created.body.api_key);
  const hours = (new Date(res.body.previous_key.expires_at) - Date.now()) / 3600e3;
  assert.ok(hours > 1.9 && hours <= 2, `grace ${hours}h`);

  // Both keys work during the grace period; the old one stops after it.
  assert.equal((await request(app).get('/api/ping').set('Authorization', `Bearer ${created.body.api_key}`)).status, 200);
  assert.equal((await request(app).get('/api/ping').set('Authorization', `Bearer ${res.body.api_key}`)).status, 200);
  keys[0].expires_at = new Date(Date.now() - 1000);
  assert.equal((await request(app).get('/api/ping').set('Authorization', `Bearer ${created.body.api_key}`)).status, 401);
  assert.equal((await request(app).get('/api/ping').set('Authorization', `Bearer ${res.body.api_key}`)).status, 200);
});

test('a key can be rotated only once, and bad grace periods are rejected', async () => {
  const { app, session } = build();
  const created = await request(app).post('/api/api-keys').set('Authorization', session).send({});
  assert.equal((await request(app).post(`/api/api-keys/${created.body.id}/rotate`).set('Authorization', session).send({ grace_period_hours: 500 })).status, 400);
  assert.equal((await request(app).post(`/api/api-keys/${created.body.id}/rotate`).set('Authorization', session).send({})).status, 201);
  assert.equal((await request(app).post(`/api/api-keys/${created.body.id}/rotate`).set('Authorization', session).send({})).status, 404);
});
