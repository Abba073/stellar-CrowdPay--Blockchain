const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

function load() {
  const logs = { warn: [], error: [] };
  const mod = proxyquire('./apiKeyUsage', {
    '../config/logger': {
      warn: (m, meta) => logs.warn.push({ m, meta }),
      error: (m, meta) => logs.error.push({ m, meta }),
      info: () => {},
    },
  });
  return { ...mod, logs };
}

function fakeReq({ method = 'GET', url = '/api/campaigns', ip = '203.0.113.9', ua = 'sdk/1.0', id = 'req-1' } = {}) {
  const headers = { 'user-agent': ua };
  return { method, originalUrl: url, ip, id, headers, get: (h) => headers[h.toLowerCase()] };
}

test('classifyEndpoint mirrors the API key scope rules', () => {
  const { classifyEndpoint } = load();
  assert.equal(classifyEndpoint('GET', '/api/campaigns?x=1'), 'read');
  assert.equal(classifyEndpoint('POST', '/api/contributions'), 'write');
  assert.equal(classifyEndpoint('GET', '/api/withdrawals/1'), 'read');
  assert.equal(classifyEndpoint('POST', '/api/withdrawals/request'), 'withdrawals');
  assert.equal(classifyEndpoint('GET', '/api/api-keys'), 'developer');
  assert.equal(classifyEndpoint('DELETE', '/api/webhooks/1'), 'developer');
});

test('buildUsageRecord stores the key id, class, redacted IP/UA and never the full key', () => {
  const { buildUsageRecord } = load();
  const rawKey = 'cp_live_' + 'ab'.repeat(24);
  const r = buildUsageRecord(fakeReq({ method: 'POST', url: '/api/withdrawals/request', ua: 'x\ny' }), {
    apiKeyId: 'k1',
    userId: 'u1',
    rawKey,
    outcome: 'scope_denied',
  });
  assert.deepEqual(r, {
    apiKeyId: 'k1',
    userId: 'u1',
    keyPrefix: rawKey.slice(0, 16),
    endpointClass: 'withdrawals',
    method: 'POST',
    outcome: 'scope_denied',
    ipPrefix: '203.0.113.0/24',
    userAgent: 'x y',
    requestId: 'req-1',
  });
  assert.ok(!JSON.stringify(r).includes(rawKey));
});

test('buildUsageRecord rejects unknown outcomes', () => {
  const { buildUsageRecord } = load();
  assert.throws(() => buildUsageRecord(fakeReq(), { outcome: 'maybe' }), /unknown api key usage outcome/);
});

test('recordApiKeyUsage inserts one row with the redacted values', async () => {
  const { recordApiKeyUsage, logs } = load();
  const calls = [];
  await recordApiKeyUsage({ query: async (text, params) => calls.push({ text, params }) }, fakeReq(), {
    apiKeyId: 'k1',
    userId: 'u1',
    outcome: 'allowed',
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].text, /INSERT INTO api_key_usage_events/);
  assert.deepEqual(calls[0].params, ['k1', 'u1', null, 'read', 'GET', 'allowed', '203.0.113.0/24', 'sdk/1.0', 'req-1']);
  assert.equal(logs.warn.length, 0);
});

test('rejected requests also raise a security_alert log without the key', async () => {
  const { recordApiKeyUsage, logs } = load();
  await recordApiKeyUsage({ query: async () => ({}) }, fakeReq(), { rawKey: 'cp_live_deadbeefcafe0000secret', outcome: 'invalid_key' });
  assert.equal(logs.warn.length, 1);
  assert.match(logs.warn[0].m, /security_alert/);
  assert.equal(logs.warn[0].meta.keyPrefix, 'cp_live_deadbeef');
  assert.ok(!JSON.stringify(logs.warn).includes('secret'));
});

test('recordApiKeyUsage never throws when the insert fails', async () => {
  const { recordApiKeyUsage, logs } = load();
  await recordApiKeyUsage({ query: async () => { throw new Error('db down'); } }, fakeReq(), { outcome: 'allowed' });
  assert.equal(logs.error.length, 1);
});

test('listApiKeyUsage filters by key, outcome and cursor, newest first', async () => {
  const { listApiKeyUsage } = load();
  let seen;
  const rows = await listApiKeyUsage(
    { query: async (text, params) => { seen = { text, params }; return { rows: [{ id: '9' }] }; } },
    'k1',
    { limit: 10, beforeId: '20', outcome: 'scope_denied' }
  );
  assert.deepEqual(rows, [{ id: '9' }]);
  assert.match(seen.text, /ORDER BY id DESC/);
  assert.doesNotMatch(seen.text, /key_prefix|user_id/);
  assert.deepEqual(seen.params, ['k1', 10, 'scope_denied', '20']);
});
