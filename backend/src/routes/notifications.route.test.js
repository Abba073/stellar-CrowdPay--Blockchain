/**
 * Route tests for /api/notifications (#546): listing, read-all, per-item read,
 * preference read/upsert validation, and authorization.
 *
 * Uses the real requireAuth middleware (JWT verification) and the real
 * notifications service, over an in-memory `notifications` /
 * `notification_preferences` store, so ownership is enforced by the same SQL
 * predicates the route sends.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const proxyquire = require('proxyquire').noCallThru();

process.env.JWT_SECRET = process.env.JWT_SECRET || 'notifications-test-secret';

const ALICE = crypto.randomUUID();
const BOB = crypto.randomUUID();
const PREF_TYPES = ['system', 'message', 'listing', 'order', 'review', 'marketing'];

function tokenFor(userId) {
  return `Bearer ${jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: '5m' })}`;
}

function notification(userId, overrides = {}) {
  return {
    id: crypto.randomUUID(),
    user_id: userId,
    type: 'system',
    title: 'Hello',
    body: 'Body',
    link: null,
    read_at: null,
    created_at: new Date(Date.now() - Math.floor(Math.random() * 1e6)),
    ...overrides,
  };
}

function buildApp({ seed = [], failWith = null } = {}) {
  const notifications = [...seed];
  const prefs = new Map();
  const queries = [];
  const logger = { info() {}, warn() {}, error() {}, debug() {} };

  const db = {
    query: async (text, params = []) => {
      queries.push({ text, params });
      if (failWith && !text.includes('FROM users')) throw failWith;
      if (text.includes('FROM users WHERE id')) {
        return { rows: [{ role: 'user', is_admin: false, is_super_admin: false, is_banned: false, token_version: 0 }] };
      }
      if (text.startsWith('SELECT id, type, title') || text.includes('FROM notifications\n')) {
        const [userId] = params;
        const rows = notifications
          .filter((n) => n.user_id === userId)
          .sort((a, b) => b.created_at - a.created_at)
          .slice(0, 20)
          .map(({ user_id: _owner, ...rest }) => rest);
        return { rows };
      }
      if (text.includes('UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL')) {
        let rowCount = 0;
        for (const n of notifications) {
          if (n.user_id === params[0] && n.read_at === null) {
            n.read_at = new Date();
            rowCount += 1;
          }
        }
        return { rows: [], rowCount };
      }
      if (text.includes('UPDATE notifications SET read_at = COALESCE(read_at, NOW())')) {
        const [id, userId] = params;
        const n = notifications.find((x) => x.id === id && x.user_id === userId);
        if (!n) return { rows: [] };
        n.read_at = n.read_at || new Date();
        return { rows: [{ id: n.id }] };
      }
      if (text.includes('FROM notification_preferences')) {
        const row = prefs.get(params[0]);
        return { rows: row ? [row] : [] };
      }
      if (text.includes('INSERT INTO notification_preferences')) {
        const [userId, ...values] = params;
        const row = {};
        PREF_TYPES.forEach((t, i) => {
          row[`${t}_enabled`] = values[i];
        });
        prefs.set(userId, row);
        return { rows: [] };
      }
      throw new Error(`unexpected query: ${text}`);
    },
  };

  const sentry = { setUser() {} };
  const auth = proxyquire('../middleware/auth', { '../config/database': db, '@sentry/node': sentry });
  const service = proxyquire('../services/notifications', {
    '../config/database': db,
    '../config/logger': logger,
  });
  const router = proxyquire('./notifications', {
    '../config/database': db,
    '../middleware/auth': auth,
    '../services/notifications': service,
  });
  const { errorHandler } = require('../middleware/errorHandler');

  const app = express();
  app.use(express.json());
  app.use('/api/notifications', router);
  app.use(errorHandler);
  const notificationQueries = () => queries.filter((q) => /notification/.test(q.text));
  return { app, notifications, prefs, notificationQueries };
}

// ---------------------------------------------------------------- authz

const ENDPOINTS = [
  ['get', '/api/notifications'],
  ['patch', '/api/notifications/read-all'],
  ['get', '/api/notifications/preferences'],
  ['put', '/api/notifications/preferences'],
  ['patch', `/api/notifications/${crypto.randomUUID()}/read`],
];

for (const [method, path] of ENDPOINTS) {
  test(`${method.toUpperCase()} ${path.replace(/[0-9a-f-]{36}/, ':id')} requires authentication`, async () => {
    const { app, notificationQueries } = buildApp({ seed: [notification(ALICE)] });
    const missing = await request(app)[method](path).send({ marketing: false });
    assert.equal(missing.status, 401);
    const forged = await request(app)[method](path)
      .set('Authorization', `Bearer ${jwt.sign({ userId: ALICE }, 'wrong-secret')}`)
      .send({ marketing: false });
    assert.equal(forged.status, 401);
    assert.equal(notificationQueries().length, 0, 'no notification data is touched');
  });
}

// ---------------------------------------------------------------- list

test('GET / lists only the caller\'s notifications, newest first, capped at 20', async () => {
  const mine = Array.from({ length: 25 }, (_, i) => notification(ALICE, { created_at: new Date(2026, 0, 1, 0, i) }));
  const theirs = notification(BOB, { title: 'Bob only' });
  const { app } = buildApp({ seed: [...mine, theirs] });

  const res = await request(app).get('/api/notifications').set('Authorization', tokenFor(ALICE));
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 20);
  assert.ok(res.body.every((n) => n.title !== 'Bob only'));
  const times = res.body.map((n) => Date.parse(n.created_at));
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
  assert.deepEqual(Object.keys(res.body[0]).sort(), ['body', 'created_at', 'id', 'link', 'read_at', 'title', 'type']);
});

// ---------------------------------------------------------------- read-all

test('PATCH /read-all marks every unread notification of the caller only, and is idempotent', async () => {
  const earlier = new Date('2026-01-01T00:00:00Z');
  const seed = [
    notification(ALICE),
    notification(ALICE),
    notification(ALICE, { read_at: earlier }),
    notification(BOB),
  ];
  const { app, notifications } = buildApp({ seed });

  const res = await request(app).patch('/api/notifications/read-all').set('Authorization', tokenFor(ALICE));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  assert.ok(notifications.filter((n) => n.user_id === ALICE).every((n) => n.read_at));
  assert.equal(notifications[2].read_at, earlier, 'already-read keeps its original read_at');
  assert.equal(notifications[3].read_at, null, 'another user\'s notification is untouched');

  const again = await request(app).patch('/api/notifications/read-all').set('Authorization', tokenFor(ALICE));
  assert.equal(again.status, 200);
});

// ---------------------------------------------------------------- per-item read

test('PATCH /:id/read marks the caller\'s own notification', async () => {
  const n = notification(ALICE);
  const { app, notifications } = buildApp({ seed: [n] });
  const res = await request(app).patch(`/api/notifications/${n.id}/read`).set('Authorization', tokenFor(ALICE));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  assert.ok(notifications[0].read_at instanceof Date);
});

test('PATCH /:id/read keeps the first read_at when called twice', async () => {
  const first = new Date('2026-02-02T00:00:00Z');
  const n = notification(ALICE, { read_at: first });
  const { app, notifications } = buildApp({ seed: [n] });
  const res = await request(app).patch(`/api/notifications/${n.id}/read`).set('Authorization', tokenFor(ALICE));
  assert.equal(res.status, 200);
  assert.equal(notifications[0].read_at, first);
});

test('PATCH /:id/read returns 404 for another user\'s notification and leaves it unread', async () => {
  const n = notification(BOB);
  const { app, notifications } = buildApp({ seed: [n] });
  const res = await request(app).patch(`/api/notifications/${n.id}/read`).set('Authorization', tokenFor(ALICE));
  assert.equal(res.status, 404);
  assert.equal(notifications[0].read_at, null);
});

test('PATCH /:id/read returns 404 for an id that does not exist', async () => {
  const { app } = buildApp();
  const res = await request(app)
    .patch(`/api/notifications/${crypto.randomUUID()}/read`)
    .set('Authorization', tokenFor(ALICE));
  assert.equal(res.status, 404);
});

test('PATCH /:id/read rejects malformed ids with 400 before any query', async () => {
  const { app, notificationQueries } = buildApp();
  for (const bad of ['abc', '123', "1' OR '1'='1", `${crypto.randomUUID()}x`]) {
    const res = await request(app)
      .patch(`/api/notifications/${encodeURIComponent(bad)}/read`)
      .set('Authorization', tokenFor(ALICE));
    assert.equal(res.status, 400, bad);
  }
  assert.equal(notificationQueries().length, 0);
});

// ---------------------------------------------------------------- preferences

test('GET /preferences returns every type enabled when nothing is stored', async () => {
  const { app } = buildApp();
  const res = await request(app).get('/api/notifications/preferences').set('Authorization', tokenFor(ALICE));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, Object.fromEntries(PREF_TYPES.map((t) => [t, true])));
});

test('PUT /preferences merges a partial patch and persists it per user', async () => {
  const { app, prefs } = buildApp();
  const res = await request(app)
    .put('/api/notifications/preferences')
    .set('Authorization', tokenFor(ALICE))
    .send({ marketing: false });
  assert.equal(res.status, 200);
  assert.equal(res.body.marketing, false);
  assert.equal(res.body.order, true, 'unspecified types keep their value');

  const second = await request(app)
    .put('/api/notifications/preferences')
    .set('Authorization', tokenFor(ALICE))
    .send({ review: false });
  assert.equal(second.body.marketing, false, 'earlier change survives the next upsert');
  assert.equal(second.body.review, false);

  const read = await request(app).get('/api/notifications/preferences').set('Authorization', tokenFor(ALICE));
  assert.deepEqual(read.body, second.body);
  assert.equal(prefs.has(BOB), false, 'no row is written for anyone else');
  const bob = await request(app).get('/api/notifications/preferences').set('Authorization', tokenFor(BOB));
  assert.equal(bob.body.marketing, true);
});

test('PUT /preferences with an empty object is a no-op that returns current values', async () => {
  const { app } = buildApp();
  const res = await request(app)
    .put('/api/notifications/preferences')
    .set('Authorization', tokenFor(ALICE))
    .send({});
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, Object.fromEntries(PREF_TYPES.map((t) => [t, true])));
});

const INVALID_PREFERENCES = [
  ['an unknown key', { sms: true }, /unknown preference "sms"/],
  ['a string flag', { marketing: 'false' }, /marketing must be a boolean/],
  ['a numeric flag', { order: 0 }, /order must be a boolean/],
  ['a null flag', { review: null }, /review must be a boolean/],
  ['an array body', [true], /must be an object/],
  ['a prototype key', JSON.parse('{"__proto__": {"marketing": false}}'), /unknown preference|must be/],
];

for (const [label, body, message] of INVALID_PREFERENCES) {
  test(`PUT /preferences rejects ${label} with 400 and writes nothing`, async () => {
    const { app, prefs } = buildApp();
    const res = await request(app)
      .put('/api/notifications/preferences')
      .set('Authorization', tokenFor(ALICE))
      .send(body);
    assert.equal(res.status, 400);
    assert.match(res.body.error, message);
    assert.equal(prefs.size, 0);
  });
}

// ---------------------------------------------------------------- failures

test('a database failure returns 500 instead of hanging the request', async () => {
  const { app } = buildApp({ failWith: new Error('connection terminated') });
  for (const [method, path] of [
    ['get', '/api/notifications'],
    ['patch', '/api/notifications/read-all'],
    ['patch', `/api/notifications/${crypto.randomUUID()}/read`],
  ]) {
    const res = await request(app)[method](path).set('Authorization', tokenFor(ALICE)).timeout(2000);
    assert.equal(res.status, 500, `${method} ${path}`);
  }
});
