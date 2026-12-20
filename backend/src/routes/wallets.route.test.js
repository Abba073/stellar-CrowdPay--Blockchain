'use strict';

/**
 * Route-level tests for /api/wallets (#541).
 *
 * wallets.test.js covers the recover endpoint's happy and ownership paths.
 * This file runs every endpoint behind the real requireAuth middleware
 * (JWT and API-key checks against a stubbed database), and covers ownership,
 * the limit query parameter, and failures from Horizon or the database.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const proxyquire = require('proxyquire').noCallThru();

// npm test sets JWT_SECRET; default it so the file also runs on its own.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'testsecret';

const CREATOR = 'creator-1';
const CAMPAIGN = 'camp-1';
const WALLET = 'GCAMPAIGNWALLET';

function token(userId = CREATOR, extra = {}) {
  return jwt.sign({ userId, ...extra }, process.env.JWT_SECRET);
}

/**
 * @param {object} opts
 * @param {Function} [opts.campaignQuery]  replaces the campaigns lookup
 * @param {object}   [opts.user]           row returned for the auth users lookup
 * @param {object}   [opts.stellar]        overrides for stellarService
 * @param {Function} [opts.decryptSecret]
 */
function buildApp({ campaignQuery, user = { role: 'creator', is_banned: false, token_version: 0 }, stellar = {}, decryptSecret } = {}) {
  const calls = { stellar: [] };
  const query = async (text, params) => {
    if (text.includes('FROM users WHERE id')) return { rows: user ? [user] : [] };
    if (text.includes('FROM api_keys')) return { rows: [] };
    if (text.includes('FROM campaigns WHERE id')) {
      if (campaignQuery) return campaignQuery(text, params);
      return {
        rows: [{ wallet_public_key: WALLET, creator_id: CREATOR, wallet_secret_encrypted: 'enc' }],
      };
    }
    return { rows: [] };
  };
  const db = { query };

  const auth = proxyquire('../middleware/auth', {
    '../config/database': db,
    '@sentry/node': { setUser: () => {} },
  });

  const record = (name, fn) => async (...args) => {
    calls.stellar.push({ name, args });
    return fn(...args);
  };

  const router = proxyquire('./wallets', {
    '../config/database': db,
    '../middleware/auth': auth,
    '../services/stellarService': {
      getAccountMultisigConfig: record('config', stellar.getAccountMultisigConfig || (async () => ({ signers: [], thresholds: {} }))),
      getWalletTransactionHistory: record('transactions', stellar.getWalletTransactionHistory || (async () => [])),
      getWalletPayments: record('payments', stellar.getWalletPayments || (async () => [])),
      recoverWalletFromSecret: record('recover', stellar.recoverWalletFromSecret || (async () => ({ publicKey: WALLET }))),
    },
    '../services/walletService': { decryptSecret: decryptSecret || (() => 'SSECRET') },
  });

  const { errorHandler } = proxyquire('../middleware/errorHandler', {
    '../config/logger': { error: () => {}, warn: () => {}, info: () => {} },
  });

  const app = express();
  app.use(express.json());
  app.use('/api/wallets', router);
  app.use(errorHandler);
  return { app, calls };
}

/** Run `fn` as in production, where the error handler hides internal messages. */
async function inProduction(fn) {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    return await fn();
  } finally {
    process.env.NODE_ENV = previous;
  }
}

const ENDPOINTS = [
  ['get', `/api/wallets/${CAMPAIGN}/config`],
  ['get', `/api/wallets/${CAMPAIGN}/transactions`],
  ['get', `/api/wallets/${CAMPAIGN}/payments`],
  ['post', `/api/wallets/${CAMPAIGN}/recover`],
];

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

for (const [method, path] of ENDPOINTS) {
  test(`${method.toUpperCase()} ${path} returns 401 without a token`, async () => {
    const { app, calls } = buildApp();
    const res = await request(app)[method](path);
    assert.equal(res.status, 401);
    assert.equal(calls.stellar.length, 0, 'no Horizon call without auth');
  });

  test(`${method.toUpperCase()} ${path} returns 401 for a token signed with another secret`, async () => {
    const { app, calls } = buildApp();
    const forged = jwt.sign({ userId: CREATOR }, 'not-the-server-secret');
    const res = await request(app)[method](path).set('Authorization', `Bearer ${forged}`);
    assert.equal(res.status, 401);
    assert.equal(calls.stellar.length, 0);
  });
}

test('an expired token is rejected with 401', async () => {
  const { app } = buildApp();
  const expired = jwt.sign({ userId: CREATOR, exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET);
  const res = await request(app).get(`/api/wallets/${CAMPAIGN}/config`).set('Authorization', `Bearer ${expired}`);
  assert.equal(res.status, 401);
});

test('a token issued before a password reset (stale token_version) is rejected with 401', async () => {
  const { app } = buildApp({ user: { role: 'creator', is_banned: false, token_version: 3 } });
  const res = await request(app)
    .get(`/api/wallets/${CAMPAIGN}/config`)
    .set('Authorization', `Bearer ${token(CREATOR, { tv: 2 })}`);
  assert.equal(res.status, 401);
});

test('an unknown API key is rejected with 401', async () => {
  const { app } = buildApp();
  const res = await request(app).get(`/api/wallets/${CAMPAIGN}/config`).set('Authorization', 'Bearer cp_live_unknown');
  assert.equal(res.status, 401);
});

test('a banned creator is refused with 403 even for their own campaign', async () => {
  const { app, calls } = buildApp({ user: { role: 'creator', is_banned: true, token_version: 0 } });
  const res = await request(app).get(`/api/wallets/${CAMPAIGN}/config`).set('Authorization', `Bearer ${token()}`);
  assert.equal(res.status, 403);
  assert.equal(calls.stellar.length, 0);
});

test('the auth cookie is accepted in place of the Authorization header', async () => {
  const { app } = buildApp();
  const cookieParser = require('cookie-parser');
  const outer = express();
  outer.use(cookieParser());
  outer.use(app);
  const res = await request(outer).get(`/api/wallets/${CAMPAIGN}/config`).set('Cookie', `cp_token=${token()}`);
  assert.equal(res.status, 200);
});

// ---------------------------------------------------------------------------
// Ownership and missing campaigns
// ---------------------------------------------------------------------------

for (const [method, path] of ENDPOINTS) {
  test(`${method.toUpperCase()} ${path} returns 403 for a signed-in user who is not the creator`, async () => {
    const { app, calls } = buildApp();
    const res = await request(app)[method](path).set('Authorization', `Bearer ${token('someone-else')}`);
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code !== undefined, true, 'standard error envelope');
    assert.equal(calls.stellar.length, 0, 'never reads the wallet of a campaign the caller does not own');
  });

  test(`${method.toUpperCase()} ${path} returns 404 for an unknown campaign`, async () => {
    const { app, calls } = buildApp({ campaignQuery: async () => ({ rows: [] }) });
    const res = await request(app)[method](path).set('Authorization', `Bearer ${token()}`);
    assert.equal(res.status, 404);
    assert.equal(calls.stellar.length, 0);
  });
}

test('the campaign id from the path is passed to the database as a parameter', async () => {
  let seen;
  const { app } = buildApp({
    campaignQuery: async (_text, params) => {
      seen = params;
      return { rows: [] };
    },
  });
  await request(app)
    .get(`/api/wallets/${encodeURIComponent("1' OR '1'='1")}/config`)
    .set('Authorization', `Bearer ${token()}`);
  assert.deepEqual(seen, ["1' OR '1'='1"]);
});

// ---------------------------------------------------------------------------
// Happy paths and query validation
// ---------------------------------------------------------------------------

test('GET config returns the multisig configuration of the campaign wallet', async () => {
  const config = { signers: [{ key: WALLET, weight: 1 }], thresholds: { med_threshold: 2 } };
  const { app, calls } = buildApp({ stellar: { getAccountMultisigConfig: async () => config } });
  const res = await request(app).get(`/api/wallets/${CAMPAIGN}/config`).set('Authorization', `Bearer ${token()}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, config);
  assert.deepEqual(calls.stellar[0], { name: 'config', args: [WALLET] });
});

for (const [kind, fallback] of [['transactions', 50], ['payments', 100]]) {
  const path = `/api/wallets/${CAMPAIGN}/${kind}`;

  test(`GET ${kind} defaults the limit to ${fallback}`, async () => {
    const { app, calls } = buildApp();
    const res = await request(app).get(path).set('Authorization', `Bearer ${token()}`);
    assert.equal(res.status, 200);
    assert.deepEqual(calls.stellar[0].args, [WALLET, fallback]);
  });

  test(`GET ${kind} caps the limit at 200`, async () => {
    const { app, calls } = buildApp();
    await request(app).get(path).query({ limit: 100000 }).set('Authorization', `Bearer ${token()}`);
    assert.deepEqual(calls.stellar[0].args, [WALLET, 200]);
  });

  test(`GET ${kind} falls back to ${fallback} for a non-numeric or zero limit`, async () => {
    for (const limit of ['abc', '0', '']) {
      const { app, calls } = buildApp();
      await request(app).get(path).query({ limit }).set('Authorization', `Bearer ${token()}`);
      assert.deepEqual(calls.stellar[0].args, [WALLET, fallback], `limit=${limit}`);
    }
  });

  test(`GET ${kind} passes an in-range limit through`, async () => {
    const { app, calls } = buildApp();
    await request(app).get(path).query({ limit: '25' }).set('Authorization', `Bearer ${token()}`);
    assert.deepEqual(calls.stellar[0].args, [WALLET, 25]);
  });
}

// ---------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------

for (const [kind, override] of [
  ['config', 'getAccountMultisigConfig'],
  ['transactions', 'getWalletTransactionHistory'],
  ['payments', 'getWalletPayments'],
]) {
  test(`GET ${kind} answers 500 with the error envelope when Horizon fails`, async () => {
    const { app } = buildApp({
      stellar: {
        [override]: async () => {
          throw new Error('Horizon timeout at https://horizon-testnet.stellar.org');
        },
      },
    });
    const res = await inProduction(() =>
      request(app).get(`/api/wallets/${CAMPAIGN}/${kind}`).set('Authorization', `Bearer ${token()}`),
    );
    assert.equal(res.status, 500);
    assert.equal(res.body.error.code, 'INTERNAL_ERROR');
    assert.doesNotMatch(JSON.stringify(res.body), /horizon-testnet/, 'internal details are not leaked in production');
  });
}

test('a database failure on the campaign lookup answers 500 instead of hanging', async () => {
  const { app } = buildApp({
    campaignQuery: async () => {
      throw new Error('connection terminated');
    },
  });
  const res = await inProduction(() =>
    request(app).get(`/api/wallets/${CAMPAIGN}/payments`).set('Authorization', `Bearer ${token()}`),
  );
  assert.equal(res.status, 500);
  assert.doesNotMatch(JSON.stringify(res.body), /connection terminated/);
});

test('POST recover answers 500 without leaking the error when decryption fails', async () => {
  const { app, calls } = buildApp({
    decryptSecret: () => {
      throw new Error('bad KEK: SDEADBEEF');
    },
  });
  const res = await request(app).post(`/api/wallets/${CAMPAIGN}/recover`).set('Authorization', `Bearer ${token()}`);
  assert.equal(res.status, 500);
  assert.doesNotMatch(JSON.stringify(res.body), /SDEADBEEF|KEK/);
  assert.equal(calls.stellar.length, 0);
});

test('POST recover never returns the secret, only the public key', async () => {
  const { app } = buildApp({ stellar: { recoverWalletFromSecret: async (secret) => ({ publicKey: WALLET, secret }) } });
  const res = await request(app).post(`/api/wallets/${CAMPAIGN}/recover`).set('Authorization', `Bearer ${token()}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { publicKey: WALLET, verified: true });
});
