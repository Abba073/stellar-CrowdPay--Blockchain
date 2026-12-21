const assert = require('node:assert/strict');
const { test } = require('node:test');
const { RetryNotAllowed, canRetryProvisioning, retryProvisioning } = require('./retrySorobanProvisioning');

test('allows retry only when failed with no valid contract ids', () => {
  assert.equal(canRetryProvisioning({ soroban_status: 'failed' }), true);
  assert.throws(() => canRetryProvisioning({ soroban_status: 'verified' }), RetryNotAllowed);
  assert.throws(() => canRetryProvisioning({ soroban_status: 'failed', contract_id: 'C123' }), RetryNotAllowed);
});
test('calls provision only on an allowed retry', async () => {
  let called = false;
  await retryProvisioning({ soroban_status: 'failed' }, async () => { called = true; return 'ok'; });
  assert.equal(called, true);
});
