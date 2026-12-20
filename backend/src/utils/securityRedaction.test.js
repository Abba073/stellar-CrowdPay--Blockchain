const test = require('node:test');
const assert = require('node:assert/strict');
const { redactIp, redactUserAgent, USER_AGENT_MAX_LENGTH } = require('./securityRedaction');

test('redactIp keeps the /24 of an IPv4 address', () => {
  assert.equal(redactIp('203.0.113.42'), '203.0.113.0/24');
});

test('redactIp unwraps IPv4-mapped IPv6 addresses', () => {
  assert.equal(redactIp('::ffff:198.51.100.7'), '198.51.100.0/24');
});

test('redactIp keeps the /48 of an IPv6 address, expanding ::', () => {
  assert.equal(redactIp('2001:db8:abcd:12::1'), '2001:db8:abcd::/48');
  assert.equal(redactIp('2001:db8::1'), '2001:db8:0::/48');
  assert.equal(redactIp('::1'), '0:0:0::/48');
});

test('redactIp returns null for empty or unparseable input', () => {
  for (const v of [undefined, null, '', 'not-an-ip', 42]) assert.equal(redactIp(v), null);
});

test('redactUserAgent strips control characters and truncates', () => {
  assert.equal(redactUserAgent('curl/8.4.0\r\nX-Injected: 1'), 'curl/8.4.0 X-Injected: 1');
  const long = redactUserAgent('a'.repeat(500));
  assert.equal(long.length, USER_AGENT_MAX_LENGTH + 1);
  assert.ok(long.endsWith('…'));
  assert.equal(redactUserAgent('   '), null);
  assert.equal(redactUserAgent(undefined), null);
});
