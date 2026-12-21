'use strict';

/**
 * Route-level tests for /api/webhooks (#544), on top of webhooks.test.js.
 *
 * Covers registration (validation, body limit, secret handling), revoke and
 * delivery listing (ownership, filters, limits), inbound KYC signature
 * verification, the outbound delivery signature, and the SSRF guard.
 *
 * Where SSRF is enforced: the route only accepts https URLs (plus
 * http://localhost and http://127.0.0.1 for development). Private and
 * link-local targets are blocked when a delivery is attempted, by
 * assertSafeWebhookUrl in services/webhookDispatcher, after DNS resolution.
 * The last section drives processDelivery end to end to show that block.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const proxyquire = require('proxyquire').noCallThru();

const KYC_SECRET = 'route-test-kyc-secret';
const EVENTS = ['contribution.received', 'campaign.funded', 'campaign.failed', 'withdrawal.approved', 'milestone.approved'];

function buildApp({ userId = 'user-1', query, globalJson = true } = {}) {
  const statements = [];
  const defaultQuery = async (text, params) => {
    if (text.includes('INSERT INTO webhooks')) {
      return { rows: [{ id: 'wh-new', url: params[1], events: params[2], created_at: new Date().toISOString() }] };
    }
    if (text.includes('UPDATE users')) {
      return { rows: [{ id: 'user-1', kyc_status: params[0], kyc_completed_at: null }] };
    }
    return { rows: [] };
  };
  const db = {
    query: async (text, params) => {
      statements.push({ text, params });
      return (query || defaultQuery)(text, params);
    },
  };
  const router = proxyquire('./webhooks', {
    '../config/database': db,
    '../middleware/auth': {
      requireAuth: (req, _res, next) => {
        req.user = { userId };
        next();
      },
    },
    '../services/webhookDispatcher': { ALL_WEBHOOK_EVENTS: EVENTS },
    '../services/kycProvider': {
      extractWebhookResult: (payload = {}) => ({
        kycStatus: payload.status || 'verified',
        providerReference: payload.inquiry_id || null,
      }),
    },
    '../services/emailService': { suppressEmail: async () => {} },
  });
  const app = express();
  if (globalJson) app.use(express.json());
  app.use('/api/webhooks', router);
  return { app, statements };
}

const register = (app, body) => request(app).post('/api/webhooks').send(body);

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

test('registration returns a 64-hex whsec_ secret once, and stores exactly that secret', async () => {
  const { app, statements } = buildApp();
  const res = await register(app, { url: 'https://hooks.example.com/crowdpay', events: ['campaign.funded'] });
  assert.equal(res.status, 201);
  assert.match(res.body.secret, /^whsec_[0-9a-f]{64}$/);
  const insert = statements.find((s) => s.text.includes('INSERT INTO webhooks'));
  assert.deepEqual(insert.params, ['user-1', 'https://hooks.example.com/crowdpay', ['campaign.funded'], res.body.secret]);
});

test('every registration gets a different secret', async () => {
  const { app } = buildApp();
  const a = await register(app, { url: 'https://a.example', events: ['campaign.funded'] });
  const b = await register(app, { url: 'https://a.example', events: ['campaign.funded'] });
  assert.notEqual(a.body.secret, b.body.secret);
});

test('events are de-duplicated and unknown or non-string entries dropped', async () => {
  const { app, statements } = buildApp();
  const res = await register(app, {
    url: 'https://hooks.example.com',
    events: ['campaign.funded', 'campaign.funded', 'admin.everything', 42, null, 'milestone.approved'],
  });
  assert.equal(res.status, 201);
  const insert = statements.find((s) => s.text.includes('INSERT INTO webhooks'));
  assert.deepEqual(insert.params[2], ['campaign.funded', 'milestone.approved']);
});

test('events must be an array of known events', async () => {
  const { app, statements } = buildApp();
  for (const events of ['campaign.funded', {}, [], ['nope']]) {
    const res = await register(app, { url: 'https://hooks.example.com', events });
    assert.equal(res.status, 400, JSON.stringify(events));
  }
  assert.equal(statements.length, 0, 'nothing is stored for an invalid registration');
});

test("the router's own 10kb registration body limit answers 413", async () => {
  // Without an app-level JSON parser in front, so the router's parser (#280)
  // is the one that reads the body.
  const { app, statements } = buildApp({ globalJson: false });
  const res = await request(app)
    .post('/api/webhooks')
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ url: `https://hooks.example.com/${'a'.repeat(11 * 1024)}`, events: ['campaign.funded'] }));
  assert.equal(res.status, 413);
  assert.equal(statements.length, 0);
});

test('the webhook list never returns the full secret', async () => {
  const { app } = buildApp({
    query: async (text) => {
      assert.match(text, /CONCAT\(LEFT\(secret, 10\)/, 'only a hint is selected');
      assert.doesNotMatch(text, /(?:^|,)\s*secret\s*(?:,|$)/m, 'the raw secret column is not selected');
      return { rows: [{ id: 'wh-1', url: 'https://x.example', events: [], secret_hint: 'whsec_abcd…wxyz' }] };
    },
  });
  const res = await request(app).get('/api/webhooks');
  assert.equal(res.status, 200);
  assert.equal(res.body[0].secret, undefined);
});

test('the list is scoped to the signed-in user', async () => {
  const { app, statements } = buildApp({ userId: 'user-42' });
  await request(app).get('/api/webhooks');
  assert.deepEqual(statements[0].params, ['user-42']);
});

// ---------------------------------------------------------------------------
// SSRF: what the route rejects at registration
// ---------------------------------------------------------------------------

for (const url of [
  'http://10.0.0.5/hook',
  'http://169.254.169.254/latest/meta-data',
  'http://192.168.1.10/hook',
  'http://[::1]/hook',
  'http://0.0.0.0/hook',
  'http://localhost.evil.example/hook',
  'http://localhost@evil.example/hook',
  'file:///etc/passwd',
  'ftp://files.example.com/hook',
  'gopher://127.0.0.1:6379/_FLUSHALL',
  'javascript:alert(1)',
  'not a url',
  '//hooks.example.com',
]) {
  test(`registration rejects ${url}`, async () => {
    const { app, statements } = buildApp();
    const res = await register(app, { url, events: ['campaign.funded'] });
    assert.equal(res.status, 400);
    assert.equal(statements.length, 0);
  });
}

test('http is only allowed for localhost and 127.0.0.1 (local development)', async () => {
  const { app } = buildApp();
  for (const url of ['http://localhost:4000/hook', 'http://127.0.0.1:4000/hook']) {
    assert.equal((await register(app, { url, events: ['campaign.funded'] })).status, 201, url);
  }
});

// ---------------------------------------------------------------------------
// Revoke
// ---------------------------------------------------------------------------

test('revoke is scoped to the owner and to webhooks not already revoked', async () => {
  const { app, statements } = buildApp({
    userId: 'user-7',
    query: async (_text, params) => ({ rows: [{ id: params[0] }] }),
  });
  const res = await request(app).delete('/api/webhooks/wh-9');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { revoked: true, id: 'wh-9' });
  assert.deepEqual(statements[0].params, ['wh-9', 'user-7']);
  assert.match(statements[0].text, /user_id = \$2 AND revoked_at IS NULL/);
});

test('revoking twice answers 404 the second time', async () => {
  let revoked = false;
  const { app } = buildApp({
    query: async (_text, params) => {
      if (revoked) return { rows: [] };
      revoked = true;
      return { rows: [{ id: params[0] }] };
    },
  });
  assert.equal((await request(app).delete('/api/webhooks/wh-1')).status, 200);
  assert.equal((await request(app).delete('/api/webhooks/wh-1')).status, 404);
});

// ---------------------------------------------------------------------------
// Deliveries
// ---------------------------------------------------------------------------

test('deliveries are scoped to the user, newest first, limit 50 by default', async () => {
  const { app, statements } = buildApp({ userId: 'user-3' });
  await request(app).get('/api/webhooks/deliveries');
  const [s] = statements;
  assert.match(s.text, /WHERE w\.user_id = \$1/);
  assert.match(s.text, /ORDER BY d\.created_at DESC/);
  assert.deepEqual(s.params, ['user-3', 50]);
});

test('deliveries can be filtered by webhook, still within the user', async () => {
  const { app, statements } = buildApp({ userId: 'user-3' });
  await request(app).get('/api/webhooks/deliveries').query({ webhook_id: 'wh-5', limit: 10 });
  const [s] = statements;
  assert.match(s.text, /AND w\.id = \$2/);
  assert.deepEqual(s.params, ['user-3', 'wh-5', 10]);
});

test('the deliveries limit is capped at 200 and falls back to 50 when invalid', async () => {
  for (const [limit, expected] of [['5000', 200], ['abc', 50], ['0', 50], ['-1', -1]]) {
    const { app, statements } = buildApp();
    await request(app).get('/api/webhooks/deliveries').query({ limit });
    assert.equal(statements[0].params.at(-1), expected, `limit=${limit}`);
  }
});

test('deliveries expose status and error details but never the payload or secret', async () => {
  const { app, statements } = buildApp({
    query: async () => ({ rows: [{ id: 'd-1', status: 'failed', last_error: 'HTTP 500', attempt_count: 6 }] }),
  });
  const res = await request(app).get('/api/webhooks/deliveries');
  assert.equal(res.body[0].status, 'failed');
  assert.doesNotMatch(statements[0].text, /d\.payload|w\.secret/);
});

// ---------------------------------------------------------------------------
// Inbound KYC signature
// ---------------------------------------------------------------------------

function signKyc(body, { secret = KYC_SECRET, timestamp = Math.floor(Date.now() / 1000) } = {}) {
  const digest = crypto.createHmac('sha256', secret).update(`${timestamp}.${JSON.stringify(body)}`).digest('hex');
  return `t=${timestamp},v1=${digest}`;
}

function withKycSecret(value, fn) {
  const previous = process.env.KYC_WEBHOOK_SECRET;
  if (value === undefined) delete process.env.KYC_WEBHOOK_SECRET;
  else process.env.KYC_WEBHOOK_SECRET = value;
  return Promise.resolve(fn()).finally(() => {
    if (previous === undefined) delete process.env.KYC_WEBHOOK_SECRET;
    else process.env.KYC_WEBHOOK_SECRET = previous;
  });
}

const kycBody = { inquiry_id: 'inq_1', status: 'verified' };
const kyc = (app, body, signature, header = 'Persona-Signature') => {
  const req = request(app).post('/api/webhooks/kyc');
  if (signature !== undefined) req.set(header, signature);
  return req.send(body);
};

test('a correctly signed KYC webhook is accepted (Persona-Signature or X-KYC-Signature)', async () => {
  await withKycSecret(KYC_SECRET, async () => {
    const { app } = buildApp();
    assert.equal((await kyc(app, kycBody, signKyc(kycBody))).status, 200);
    assert.equal((await kyc(app, kycBody, signKyc(kycBody), 'X-KYC-Signature')).status, 200);
  });
});

for (const [name, signature] of [
  ['signed with another secret', () => signKyc(kycBody, { secret: 'attacker' })],
  ['older than five minutes (replay)', () => signKyc(kycBody, { timestamp: Math.floor(Date.now() / 1000) - 301 })],
  ['dated more than five minutes ahead', () => signKyc(kycBody, { timestamp: Math.floor(Date.now() / 1000) + 301 })],
  ['missing v1', () => `t=${Math.floor(Date.now() / 1000)}`],
  ['missing t', () => `v1=${'0'.repeat(64)}`],
  ['with a non-numeric timestamp', () => signKyc(kycBody).replace(/t=\d+/, 't=soon')],
  ['with a truncated digest', () => signKyc(kycBody).slice(0, -2)],
  ['with a non-hex digest', () => signKyc(kycBody).replace(/v1=.*/, `v1=${'z'.repeat(64)}`)],
  ['empty', () => ''],
]) {
  test(`a KYC webhook ${name} is rejected with 401 and changes nothing`, async () => {
    await withKycSecret(KYC_SECRET, async () => {
      const { app, statements } = buildApp();
      const res = await kyc(app, kycBody, signature());
      assert.equal(res.status, 401);
      assert.equal(statements.length, 0, 'no database write');
    });
  });
}

test('a signature over a different body is rejected (tampered payload)', async () => {
  await withKycSecret(KYC_SECRET, async () => {
    const { app, statements } = buildApp();
    const signature = signKyc({ inquiry_id: 'inq_1', status: 'rejected' });
    const res = await kyc(app, kycBody, signature);
    assert.equal(res.status, 401);
    assert.equal(statements.length, 0);
  });
});

test('with KYC_WEBHOOK_SECRET unset every KYC webhook is rejected (fail closed)', async () => {
  await withKycSecret(undefined, async () => {
    const { app, statements } = buildApp();
    const res = await kyc(app, kycBody, signKyc(kycBody));
    assert.equal(res.status, 401);
    assert.equal(statements.length, 0);
  });
});

// ---------------------------------------------------------------------------
// Outbound delivery: signature and SSRF block
// ---------------------------------------------------------------------------

function loadDispatcher({ url, resolvesTo = ['93.184.216.34'] }) {
  const statements = [];
  const db = {
    query: async (text, params) => {
      statements.push({ text, params });
      if (text.includes('FROM webhook_deliveries d')) {
        return {
          rows: [{
            id: 'd-1',
            attempt_count: 0,
            status: 'pending',
            payload: { event: 'campaign.funded', data: { id: 'camp-1' } },
            event_type: 'campaign.funded',
            url,
            secret: 'whsec_test',
            revoked_at: null,
          }],
        };
      }
      return { rows: [] };
    },
  };
  const dispatcher = proxyquire('../services/webhookDispatcher', {
    '../config/database': db,
    dns: { promises: { resolve: async () => resolvesTo } },
  });
  return { dispatcher, statements };
}

async function withFetch(stub, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

test('an outbound delivery carries a timestamped HMAC the receiver can verify', async () => {
  const { dispatcher } = loadDispatcher({ url: 'https://hooks.example.com/in' });
  let sent;
  await withFetch(
    async (url, init) => {
      sent = { url, init };
      return { ok: true, status: 200, text: async () => 'ok' };
    },
    () => dispatcher.processDelivery('d-1'),
  );
  const headers = sent.init.headers;
  const expected = crypto
    .createHmac('sha256', 'whsec_test')
    .update(`${headers['X-CrowdPay-Timestamp']}.${sent.init.body}`)
    .digest('hex');
  assert.equal(headers['X-CrowdPay-Signature'], `sha256=${expected}`);
  assert.equal(headers['X-CrowdPay-Event'], 'campaign.funded');
  assert.equal(headers['X-CrowdPay-Delivery-Id'], 'd-1');
});

for (const [name, url, resolvesTo] of [
  ['an https URL with a private IP literal', 'https://10.0.0.5/hook', undefined],
  ['the cloud metadata address', 'https://169.254.169.254/latest/meta-data', undefined],
  ['a hostname that resolves to a private address', 'https://internal.example.com/hook', ['192.168.0.10']],
  ['https://localhost', 'https://localhost/hook', undefined],
  ['an http URL, even for localhost', 'http://localhost:4000/hook', undefined],
]) {
  test(`delivery to ${name} is blocked before any request is made`, async () => {
    const { dispatcher, statements } = loadDispatcher({ url, resolvesTo });
    let fetched = false;
    await withFetch(
      async () => {
        fetched = true;
        return { ok: true, status: 200, text: async () => '' };
      },
      () => dispatcher.processDelivery('d-1'),
    );
    assert.equal(fetched, false, 'no outbound request');
    const failed = statements.find((s) => s.text.includes("SET status = 'failed'"));
    assert.ok(failed, 'the delivery is marked failed');
    assert.match(failed.params[1], /private|link-local|forbidden|HTTPS|loopback/i);
  });
}
