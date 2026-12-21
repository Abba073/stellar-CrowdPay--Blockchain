/** #551: admin lockout listing, safe auth-event view and audited unlock. */
const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

function load() {
  const warns = [];
  const mod = proxyquire('./loginLockout', {
    '../config/logger': { warn: (m, meta) => warns.push({ m, meta }), error: () => {}, info: () => {} },
  });
  return { ...mod, warns };
}

test('listActiveLockouts returns only current locks with retry_after_seconds', async () => {
  const { listActiveLockouts } = load();
  const now = new Date('2026-12-20T12:00:00Z');
  let seen;
  const out = await listActiveLockouts(
    {
      query: async (text, params) => {
        seen = { text, params };
        return { rows: [{ email: 'a@x.io', user_id: 'u1', locked_until: '2026-12-20T12:15:00Z', lock_level: 1, last_failed_at: '2026-12-20T11:59:00Z' }] };
      },
    },
    { now }
  );
  assert.match(seen.text, /locked_until > \$1/);
  assert.equal(seen.params[0], now.toISOString());
  assert.deepEqual(out, [{ email: 'a@x.io', user_id: 'u1', locked_until: '2026-12-20T12:15:00Z', lock_level: 1, last_failed_at: '2026-12-20T11:59:00Z', retry_after_seconds: 900 }]);
});

test('listAuthEvents redacts IPs, whitelists details and normalizes the email filter', async () => {
  const { listAuthEvents } = load();
  let params;
  const out = await listAuthEvents(
    {
      query: async (_t, p) => {
        params = p;
        return { rows: [{ id: 7, user_id: null, email: 'a@x.io', event_type: 'login_blocked', ip: '198.51.100.23', details: { reason: 'locked', retryAfterSeconds: 60, password: 'hunter2', token: 't' }, created_at: 'c' }] };
      },
    },
    { email: '  A@X.io ', eventType: 'login_blocked', limit: 10, beforeId: '50' }
  );
  assert.deepEqual(params, ['login_blocked', 'a@x.io', 10, '50']);
  assert.deepEqual(out, [{ id: '7', event_type: 'login_blocked', email: 'a@x.io', user_id: null, ip_prefix: '198.51.100.0/24', details: { reason: 'locked', retryAfterSeconds: 60 }, created_at: 'c' }]);
});

test('unlockLogin returns null and writes nothing when the email is not locked', async () => {
  const { unlockLogin } = load();
  const calls = [];
  const out = await unlockLogin({ query: async (t) => { calls.push(t); return { rows: [] }; } }, 'a@x.io', { adminUserId: 'admin-1' });
  assert.equal(out, null);
  assert.equal(calls.length, 1);
});

test('unlockLogin clears the lock, records login_unlocked with the admin, and alerts', async () => {
  const { unlockLogin, warns } = load();
  const calls = [];
  const db = {
    query: async (text, params) => {
      calls.push({ text, params });
      if (text.startsWith('UPDATE login_failures')) return { rows: [{ email: 'a@x.io', lock_level: 0 }] };
      if (text.includes('FROM users')) return { rows: [{ id: 'u1' }] };
      return { rows: [] };
    },
  };
  const out = await unlockLogin(db, ' A@x.io', { adminUserId: 'admin-1', ip: '203.0.113.5', note: 'verified by phone' });
  assert.deepEqual(out, { email: 'a@x.io', userId: 'u1' });
  assert.match(calls[0].text, /locked_until = NULL, failed_count = 0, lock_level = 0/);
  const event = calls.find((c) => c.text.includes('INSERT INTO auth_events'));
  assert.deepEqual(event.params.slice(0, 4), ['u1', 'a@x.io', 'login_unlocked', '203.0.113.5']);
  assert.deepEqual(JSON.parse(event.params[4]), { unlockedBy: 'admin-1', note: 'verified by phone' });
  assert.equal(warns.length, 1);
  assert.match(warns[0].m, /unlocked by admin/);
});

test('AUTH_EVENT_TYPES lists the new login_unlocked type', () => {
  assert.ok(load().AUTH_EVENT_TYPES.includes('login_unlocked'));
});
