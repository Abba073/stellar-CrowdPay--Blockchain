'use strict';

/**
 * Route-level tests for /api/anchor (#543): deposit status transitions on
 * refresh, malformed anchor (provider) responses, ownership, the SEP-10
 * re-authentication flow, and input validation on deposit start.
 *
 * The database is a small fake that records every statement, so tests can
 * assert both the response and what was written.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const proxyquire = require('proxyquire').noCallThru();

const USER = 'user-1';
const ANCHOR = { id: 'moneygram', assetCode: 'USDC' };

function depositRow(overrides = {}) {
  return {
    id: 'deposit-1',
    user_id: USER,
    campaign_id: 'camp-1',
    anchor_id: ANCHOR.id,
    anchor_transaction_id: 'anchor-tx',
    anchor_asset: 'USDC',
    anchor_amount: '10',
    contribution_amount: '10',
    contribution_flow: null,
    deposit_type: 'campaign',
    status: 'pending_anchor',
    last_anchor_status: 'pending_user_transfer_start',
    last_anchor_payload: {},
    interactive_url: 'https://anchor.example/flow',
    anchor_auth_token: 'cached-token',
    anchor_auth_expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    contribution_tx_hash: null,
    contribution_id: null,
    contribution_submitting_at: null,
    completed_at: null,
    last_error: null,
    wallet_public_key: 'GUSER',
    wallet_secret_encrypted: 'enc',
    ...overrides,
  };
}

/**
 * A fake database holding one deposit row. UPDATEs are recorded, and the
 * status ones are applied so the final SELECT reflects them.
 */
function fakeDb({ deposit = depositRow(), campaignActive = true, claimAvailable = true, failOn } = {}) {
  const state = { row: deposit ? { ...deposit } : null, statements: [] };
  const query = async (text, params = []) => {
    state.statements.push({ text, params });
    if (failOn && failOn.test(text)) throw new Error('db failure');
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/.test(text)) return { rows: [] };
    if (text.includes('FROM anchor_deposits ad')) {
      // Ownership: the lookup is scoped to the caller.
      if (!state.row || params[0] !== state.row.id || params[1] !== state.row.user_id) return { rows: [] };
      return { rows: [{ ...state.row }] };
    }
    if (text.includes('FROM campaigns c JOIN users u')) {
      return { rows: campaignActive ? [{ id: 'camp-1', asset_type: 'USDC', creator_email: 'c@example.com' }] : [] };
    }
    if (text.includes('SET contribution_submitting_at = NOW()')) {
      if (!claimAvailable) return { rows: [] };
      state.row.contribution_submitting_at = new Date().toISOString();
      return { rows: [{ id: state.row.id }] };
    }
    if (text.includes('UPDATE anchor_deposits')) {
      if (text.includes('last_anchor_status = $2')) {
        const [status, remoteStatus] = params;
        // Mirrors the guard in the SQL: never step back from a submitted contribution.
        if (!(state.row.contribution_tx_hash && status === 'deposit_completed')) {
          state.row.status = status;
          state.row.last_anchor_status = remoteStatus;
          if (['completed', 'failed'].includes(status)) state.row.completed_at ??= 'now';
        }
      } else if (text.includes("SET status = 'contribution_submitted'")) {
        state.row.status = 'contribution_submitted';
        state.row.contribution_tx_hash = params[0];
        state.row.last_error = null;
      } else if (text.includes("SET status = 'deposit_completed'")) {
        state.row.status = 'deposit_completed';
        state.row.contribution_submitting_at = null;
        state.row.last_error = params[0];
      } else if (text.includes("SET status = 'failed'")) {
        state.row.status = 'failed';
        state.row.last_error = params[0];
        state.row.completed_at ??= 'now';
      } else if (text.includes("SET status = 'completed'")) {
        state.row.status = 'completed';
        state.row.completed_at ??= 'now';
      } else if (text.includes('anchor_auth_token = $1')) {
        state.row.anchor_auth_token = params[0];
      }
      return { rows: [] };
    }
    if (text.includes('SELECT * FROM anchor_deposits WHERE id = $1')) return { rows: [{ ...state.row }] };
    if (text.includes('FROM users WHERE id = $1')) {
      return { rows: [{ id: USER, wallet_public_key: 'GUSER', wallet_secret_encrypted: 'enc' }] };
    }
    if (text.includes('INSERT INTO anchor_deposits')) {
      return { rows: [depositRow({ id: 'deposit-new', anchor_transaction_id: params[3] })] };
    }
    return { rows: [] };
  };
  state.query = query;
  state.ran = (pattern) => state.statements.some((s) => pattern.test(s.text));
  return state;
}

function buildApp({ db = fakeDb(), userId = USER, anchor = {}, contribution = {}, stellar = {} } = {}) {
  const calls = { submit: 0, auth: 0, getTx: [] };
  const router = proxyquire('./anchor', {
    '../config/database': {
      query: db.query,
      pool: { connect: async () => ({ query: db.query, release: () => {} }) },
    },
    '../config/logger': { error: () => {}, warn: () => {}, info: () => {} },
    '../middleware/auth': {
      requireAuth: (req, _res, next) => {
        req.user = { userId };
        next();
      },
    },
    '../services/walletSecrets': {
      withDecryptedWalletSecret: async (_c, _ctx, fn) => fn('SUSER'),
    },
    '../services/stellarService': {
      ensureCustodialAccountFundedAndTrusted: async () => null,
      getSupportedAssetCodes: () => ['USDC'],
      getCampaignBalance: async () => null,
      ...stellar,
    },
    '../services/contributionService': {
      buildContributionIntent: async () => ({ kind: 'payment', conversionQuote: null }),
      submitCustodialContribution: async () => {
        calls.submit += 1;
        return { txHash: 'tx-123', stellarTransactionId: 'stx-1' };
      },
      ...contribution,
    },
    '../services/anchorService': {
      getAvailableAnchors: () => [ANCHOR],
      getAnchorById: (id) => (id === ANCHOR.id ? ANCHOR : null),
      publicAnchorInfo: (a) => ({ id: a.id, asset: a.assetCode }),
      isAnchorConfigured: () => true,
      authenticateWithAnchor: async () => {
        calls.auth += 1;
        return { token: `fresh-token-${calls.auth}`, expiresAt: new Date(Date.now() + 60_000).toISOString() };
      },
      startInteractiveDeposit: async () => ({ id: 'anchor-tx-new', url: 'https://anchor.example/flow', status: 'incomplete' }),
      getAnchorTransaction: async (args) => {
        calls.getTx.push(args);
        return { transaction: { status: 'pending_anchor' } };
      },
      isAnchorFailureStatus: (s) => ['error', 'expired', 'refunded', 'no_market', 'too_small', 'too_large'].includes(s),
      ...anchor,
    },
  });
  const app = express();
  app.use(express.json());
  app.use('/api/anchor', router);
  return { app, calls, db };
}

const refresh = (app, id = 'deposit-1') => request(app).get(`/api/anchor/deposits/${id}`);
const remote = (transaction) => ({ getAnchorTransaction: async () => ({ transaction }) });

// ---------------------------------------------------------------------------
// Status transitions on refresh
// ---------------------------------------------------------------------------

test('a pending anchor status keeps the session pending_anchor', async () => {
  const { app, db, calls } = buildApp({ anchor: remote({ status: 'pending_user_transfer_complete' }) });
  const res = await refresh(app);
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'pending_anchor');
  assert.equal(res.body.anchor_status, 'pending_user_transfer_complete');
  assert.equal(calls.submit, 0);
  assert.ok(db.ran(/^\s*COMMIT/));
});

for (const failure of ['error', 'expired', 'refunded']) {
  test(`anchor status "${failure}" fails the session and stamps completed_at`, async () => {
    const { app, calls } = buildApp({ anchor: remote({ status: failure }) });
    const res = await refresh(app);
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'failed');
    assert.ok(res.body.completed_at);
    assert.equal(calls.submit, 0, 'a failed deposit never funds the campaign');
  });
}

test('a completed campaign deposit submits the contribution once and records the hash', async () => {
  const { app, calls } = buildApp({ anchor: remote({ status: 'completed' }) });
  const res = await refresh(app);
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'contribution_submitted');
  assert.equal(res.body.contribution_tx_hash, 'tx-123');
  assert.equal(calls.submit, 1);
});

test('refreshing again after submission does not submit a second time', async () => {
  const db = fakeDb({ deposit: depositRow({ status: 'contribution_submitted', contribution_tx_hash: 'tx-123' }) });
  const { app, calls } = buildApp({ db, anchor: remote({ status: 'completed' }) });
  const res = await refresh(app);
  assert.equal(res.body.status, 'contribution_submitted');
  assert.equal(calls.submit, 0);
});

test('a contribution already linked to the deposit marks it completed', async () => {
  const db = fakeDb({ deposit: depositRow({ contribution_tx_hash: 'tx-1', contribution_id: 'contrib-1' }) });
  const { app, calls } = buildApp({ db, anchor: remote({ status: 'completed' }) });
  const res = await refresh(app);
  assert.equal(res.body.status, 'completed');
  assert.equal(calls.submit, 0);
});

test('when another poll holds the submission claim, this one does not submit', async () => {
  const db = fakeDb({ claimAvailable: false });
  const { app, calls } = buildApp({ db, anchor: remote({ status: 'completed' }) });
  const res = await refresh(app);
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'deposit_completed');
  assert.equal(calls.submit, 0);
});

test('a failed submission returns the session to deposit_completed with the error, so a later poll retries', async () => {
  const db = fakeDb();
  const { app } = buildApp({
    db,
    anchor: remote({ status: 'completed' }),
    contribution: {
      submitCustodialContribution: async () => {
        throw new Error('op_underfunded');
      },
    },
  });
  const res = await refresh(app);
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'deposit_completed');
  assert.equal(res.body.last_error, 'op_underfunded');
  assert.equal(db.row.contribution_submitting_at, null, 'the claim is released');
});

test('a deposit that completes after its campaign closed is failed with an explanation', async () => {
  const db = fakeDb({ campaignActive: false });
  const { app, calls } = buildApp({ db, anchor: remote({ status: 'completed' }) });
  const res = await refresh(app);
  assert.equal(res.body.status, 'failed');
  assert.match(res.body.last_error, /no longer accepting contributions/);
  assert.equal(calls.submit, 0);
});

test('a completed wallet top-up completes without any contribution', async () => {
  const db = fakeDb({ deposit: depositRow({ deposit_type: 'wallet', campaign_id: null }) });
  const { app, calls } = buildApp({ db, anchor: remote({ status: 'completed' }) });
  const res = await refresh(app);
  assert.equal(res.body.status, 'completed');
  assert.equal(calls.submit, 0);
  assert.equal(res.body.campaign_id, undefined, 'wallet sessions omit campaign fields');
});

// ---------------------------------------------------------------------------
// Malformed provider responses
// ---------------------------------------------------------------------------

test('a provider response without a status keeps the last known anchor status', async () => {
  const { app } = buildApp({ anchor: remote({ id: 'anchor-tx' }) });
  const res = await refresh(app);
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'pending_anchor');
  assert.equal(res.body.anchor_status, 'pending_user_transfer_start');
});

test('a bare transaction object (no { transaction } wrapper) is accepted', async () => {
  const { app } = buildApp({ anchor: { getAnchorTransaction: async () => ({ status: 'completed' }) } });
  const res = await refresh(app);
  assert.equal(res.body.status, 'contribution_submitted');
});

test('an unknown status string is treated as still pending, never as completed', async () => {
  const { app, calls } = buildApp({ anchor: remote({ status: 'COMPLETED ' }) });
  const res = await refresh(app);
  assert.equal(res.body.status, 'pending_anchor');
  assert.equal(calls.submit, 0);
});

test('a provider error answers 502 and rolls the transaction back', async () => {
  const db = fakeDb();
  const { app } = buildApp({
    db,
    anchor: {
      getAnchorTransaction: async () => {
        throw new Error('anchor returned HTML');
      },
    },
  });
  const res = await refresh(app);
  assert.equal(res.status, 502);
  assert.ok(db.ran(/^\s*ROLLBACK/));
  assert.ok(!db.ran(/^\s*COMMIT/));
  assert.equal(db.row.status, 'pending_anchor', 'nothing was written');
});

test("a provider error's own HTTP status is passed through", async () => {
  const err = Object.assign(new Error('Transaction not found'), { statusCode: 404 });
  const { app } = buildApp({
    anchor: {
      getAnchorTransaction: async () => {
        throw err;
      },
    },
  });
  const res = await refresh(app);
  assert.equal(res.status, 404);
});

test('a unique violation during refresh answers 409 (and the handler does not crash)', async () => {
  const db = fakeDb();
  const original = db.query;
  db.query = async (text, params) => {
    if (/last_anchor_status = \$2/.test(text)) {
      throw Object.assign(new Error('duplicate key'), { code: '23505' });
    }
    return original(text, params);
  };
  const { app } = buildApp({ db, anchor: remote({ status: 'pending_anchor' }) });
  const res = await refresh(app);
  assert.equal(res.status, 409);
  assert.match(res.body.error.message, /already in progress/);
});

// ---------------------------------------------------------------------------
// SEP-10 auth on refresh
// ---------------------------------------------------------------------------

test('a cached, unexpired anchor token is reused without re-authenticating', async () => {
  const { app, calls } = buildApp();
  await refresh(app);
  assert.equal(calls.auth, 0);
  assert.equal(calls.getTx[0].authToken, 'cached-token');
});

test('an expired anchor token is replaced before polling, and stored', async () => {
  const db = fakeDb({ deposit: depositRow({ anchor_auth_expires_at: new Date(Date.now() - 1000).toISOString() }) });
  const { app, calls } = buildApp({ db });
  await refresh(app);
  assert.equal(calls.auth, 1);
  assert.equal(calls.getTx[0].authToken, 'fresh-token-1');
  assert.equal(db.row.anchor_auth_token, 'fresh-token-1');
});

test('a 401 from the anchor triggers one re-authentication and a retry', async () => {
  let attempts = 0;
  const { app, calls, db } = buildApp({
    anchor: {
      getAnchorTransaction: async ({ authToken }) => {
        attempts += 1;
        if (authToken === 'cached-token') throw Object.assign(new Error('expired'), { statusCode: 401 });
        return { transaction: { status: 'pending_anchor' } };
      },
    },
  });
  const res = await refresh(app);
  assert.equal(res.status, 200);
  assert.equal(attempts, 2);
  assert.equal(calls.auth, 1);
  assert.equal(db.row.anchor_auth_token, 'fresh-token-1');
});

test('a second 401 after re-authenticating is reported, not retried forever', async () => {
  let attempts = 0;
  const { app } = buildApp({
    anchor: {
      getAnchorTransaction: async () => {
        attempts += 1;
        throw Object.assign(new Error('still unauthorized'), { statusCode: 401 });
      },
    },
  });
  const res = await refresh(app);
  assert.equal(res.status, 401);
  assert.equal(attempts, 2);
});

// ---------------------------------------------------------------------------
// Ownership and configuration
// ---------------------------------------------------------------------------

test("another user's deposit is not found, and the anchor is never contacted", async () => {
  const { app, calls } = buildApp({ userId: 'someone-else' });
  const res = await refresh(app);
  assert.equal(res.status, 404);
  assert.equal(calls.getTx.length, 0);
});

test('an unknown deposit id is 404', async () => {
  const { app } = buildApp();
  assert.equal((await refresh(app, 'nope')).status, 404);
});

test('a deposit whose anchor was removed from configuration answers 503', async () => {
  const db = fakeDb({ deposit: depositRow({ anchor_id: 'retired-anchor' }) });
  const { app, calls } = buildApp({ db });
  const res = await refresh(app);
  assert.equal(res.status, 503);
  assert.equal(calls.getTx.length, 0);
  assert.ok(db.ran(/^\s*ROLLBACK/));
});

test('the session returned to the client never includes the anchor auth token', async () => {
  const { app } = buildApp();
  const res = await refresh(app);
  assert.equal(JSON.stringify(res.body).includes('cached-token'), false);
  assert.equal(res.body.wallet_secret_encrypted, undefined);
});

// ---------------------------------------------------------------------------
// Starting a deposit: validation
// ---------------------------------------------------------------------------

const start = (app, body) => request(app).post('/api/anchor/deposits/start').send(body);
const validStart = { campaign_id: 'camp-1', amount: '10', anchor_id: ANCHOR.id };

test('start requires campaign_id, amount and anchor_id', async () => {
  const { app } = buildApp();
  for (const missing of ['campaign_id', 'amount', 'anchor_id']) {
    const body = { ...validStart };
    delete body[missing];
    assert.equal((await start(app, body)).status, 400, missing);
  }
});

test('start rejects malformed and non-positive amounts with 422', async () => {
  const { app } = buildApp();
  for (const amount of ['-5', '0', 'abc', '1.12345678', '1e3']) {
    const res = await start(app, { ...validStart, amount });
    assert.equal(res.status, 422, amount);
    assert.ok(res.body.error.fields?.amount || res.body.error.message, amount);
  }
});

test('start answers 404 for an unknown anchor and 503 for an unconfigured one', async () => {
  assert.equal((await start(buildApp().app, { ...validStart, anchor_id: 'nope' })).status, 404);
  const { app } = buildApp({ anchor: { isAnchorConfigured: () => false } });
  assert.equal((await start(app, validStart)).status, 503);
});

test("start answers 409 when the anchor's asset is not enabled", async () => {
  const { app } = buildApp({ stellar: { getSupportedAssetCodes: () => ['XLM'] } });
  assert.equal((await start(app, validStart)).status, 409);
});

test('start answers 404 for an inactive campaign before contacting the anchor', async () => {
  const { app, calls } = buildApp({ db: fakeDb({ campaignActive: false }) });
  const res = await start(app, validStart);
  assert.equal(res.status, 404);
  assert.equal(calls.auth, 0);
});

test('start answers 409 when a deposit for the campaign is already in progress', async () => {
  const db = fakeDb();
  const original = db.query;
  db.query = async (text, params) => {
    if (text.includes('INSERT INTO anchor_deposits')) throw Object.assign(new Error('dup'), { code: '23505' });
    return original(text, params);
  };
  const res = await start(buildApp({ db }).app, validStart);
  assert.equal(res.status, 409);
});

test('start passes through the status of an anchor that rejects authentication', async () => {
  const { app } = buildApp({
    anchor: {
      authenticateWithAnchor: async () => {
        throw Object.assign(new Error('SEP-10 challenge rejected'), { statusCode: 502 });
      },
    },
  });
  const res = await start(app, validStart);
  assert.equal(res.status, 502);
});

test('a started deposit returns the interactive URL and public anchor info only', async () => {
  const { app } = buildApp();
  const res = await start(app, validStart);
  assert.equal(res.status, 201);
  assert.equal(res.body.anchor_transaction_id, 'anchor-tx-new');
  assert.deepEqual(res.body.anchor, { id: ANCHOR.id, asset: 'USDC' });
  assert.equal(JSON.stringify(res.body).includes('anchor_auth_token'), false);
});
