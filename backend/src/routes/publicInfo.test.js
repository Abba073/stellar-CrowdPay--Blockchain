/**
 * Tests for the public, unauthenticated GET /api/config and GET /api/stats
 * endpoints (#547): only safe fields, correct values and caching, and
 * failures that neither leak details nor get cached.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const proxyquire = require('proxyquire').noCallThru();
const { TtlCache } = require('../utils/cache');
const { PUBLIC_CAMPAIGN_EXCLUDED_STATUSES } = require('../services/publicStats');

function buildApp({ rows = { campaigns: 3, raised: '1234.5000000', contributions: 7 }, fail = null } = {}) {
  const queries = [];
  const errors = [];
  const cache = new TtlCache();
  const db = {
    query: async (text, params) => {
      queries.push({ text, params });
      if (fail) throw fail;
      if (text.includes('FROM contributions')) return { rows: [{ total: rows.contributions }] };
      if (text.includes('SUM(c.raised_amount)')) return { rows: [{ total: rows.raised }] };
      if (text.includes('COUNT(*)::int AS total FROM campaigns')) return { rows: [{ total: rows.campaigns }] };
      throw new Error(`unexpected query: ${text}`);
    },
  };
  const router = proxyquire('./publicInfo', {
    '../config/database': db,
    '../config/logger': { error: (message, meta) => errors.push({ message, meta }), info() {}, warn() {} },
    '../utils/cache': cache,
  });
  const app = express();
  app.use('/api', router);
  return { app, queries, errors, cache, setRows: (next) => Object.assign(rows, next) };
}

function withFeeBps(value, fn) {
  const previous = process.env.PLATFORM_FEE_BPS;
  if (value === undefined) delete process.env.PLATFORM_FEE_BPS;
  else process.env.PLATFORM_FEE_BPS = value;
  return Promise.resolve(fn()).finally(() => {
    if (previous === undefined) delete process.env.PLATFORM_FEE_BPS;
    else process.env.PLATFORM_FEE_BPS = previous;
  });
}

// ---------------------------------------------------------------- /api/config

test('GET /api/config returns only platform_fee_bps, without authentication', () =>
  withFeeBps('250', async () => {
    const { app } = buildApp();
    const res = await request(app).get('/api/config');
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /application\/json/);
    assert.deepEqual(res.body, { platform_fee_bps: 250 });
  }));

test('GET /api/config defaults the fee to 0 when PLATFORM_FEE_BPS is unset', () =>
  withFeeBps(undefined, async () => {
    const { app } = buildApp();
    assert.deepEqual((await request(app).get('/api/config')).body, { platform_fee_bps: 0 });
  }));

test('GET /api/config reflects the current env value on every request (no stale cache)', () =>
  withFeeBps('100', async () => {
    const { app } = buildApp();
    assert.equal((await request(app).get('/api/config')).body.platform_fee_bps, 100);
    process.env.PLATFORM_FEE_BPS = '300';
    assert.equal((await request(app).get('/api/config')).body.platform_fee_bps, 300);
  }));

test('GET /api/config never exposes other environment values', () =>
  withFeeBps('50', async () => {
    const { app } = buildApp();
    const text = (await request(app).get('/api/config')).text;
    for (const secret of ['JWT_SECRET', 'PLATFORM_SECRET_KEY', 'DATABASE_URL', 'API_KEY_PEPPER']) {
      const value = process.env[secret];
      if (value) assert.ok(!text.includes(value), `${secret} must not appear`);
    }
  }));

test('GET /api/config returns 500 for a misconfigured fee instead of a bogus value', () =>
  withFeeBps('20000', async () => {
    const { app } = buildApp();
    const res = await request(app).get('/api/config');
    assert.equal(res.status, 500);
    assert.equal(res.body.platform_fee_bps, undefined);
  }));

// ---------------------------------------------------------------- /api/stats

test('GET /api/stats returns exactly the three public counters as numbers', async () => {
  const { app } = buildApp();
  const res = await request(app).get('/api/stats');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { total_campaigns: 3, total_raised: 1234.5, total_contributions: 7 });
});

test('GET /api/stats counts only public campaigns with one shared predicate', async () => {
  const { app, queries } = buildApp();
  await request(app).get('/api/stats');
  assert.equal(queries.length, 3);
  for (const { text, params } of queries) {
    assert.match(text, /c\.deleted_at IS NULL AND c\.status <> ALL\(\$1::text\[\]\)/);
    assert.deepEqual(params, [PUBLIC_CAMPAIGN_EXCLUDED_STATUSES]);
  }
  assert.deepEqual(PUBLIC_CAMPAIGN_EXCLUDED_STATUSES, ['draft', 'failed', 'refunded']);
});

test('GET /api/stats reports zeros for an empty platform', async () => {
  const { app } = buildApp({ rows: { campaigns: 0, raised: '0', contributions: 0 } });
  assert.deepEqual((await request(app).get('/api/stats')).body, {
    total_campaigns: 0,
    total_raised: 0,
    total_contributions: 0,
  });
});

test('GET /api/stats is served from cache for 60 s, then refetched', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { app, queries, setRows } = buildApp();
  const first = await request(app).get('/api/stats');
  setRows({ campaigns: 99 });
  const cached = await request(app).get('/api/stats');
  assert.deepEqual(cached.body, first.body, 'second request uses the cached payload');
  assert.equal(queries.length, 3, 'no new queries while cached');

  t.mock.timers.tick(60_001);
  const fresh = await request(app).get('/api/stats');
  assert.equal(fresh.body.total_campaigns, 99);
  assert.equal(queries.length, 6);
});

test('GET /api/stats picks up new data as soon as the stats: prefix is invalidated', async () => {
  const { app, cache, setRows } = buildApp();
  await request(app).get('/api/stats');
  setRows({ contributions: 8 });
  // What ledgerMonitor does after indexing a contribution.
  cache.invalidatePrefix('stats:');
  assert.equal((await request(app).get('/api/stats')).body.total_contributions, 8);
});

test('GET /api/stats failure returns a generic 500, logs the cause and is not cached', async () => {
  const fail = new Error('password authentication failed for user "crowdpay"');
  const { app, errors, cache } = buildApp({ fail });
  const res = await request(app).get('/api/stats');
  assert.equal(res.status, 500);
  assert.match(JSON.stringify(res.body), /Failed to fetch stats/);
  assert.ok(!res.text.includes('password authentication'), 'driver error stays server-side');
  assert.equal(errors[0].meta.error, fail.message);
  assert.equal(cache.get('stats:public'), undefined, 'the failure is not cached');
});
