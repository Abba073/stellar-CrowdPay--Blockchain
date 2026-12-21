const assert = require('node:assert/strict');
const { test } = require('node:test');
const { deadLetterEntries, adminDeadLetterView } = require('./webhookDeadLetter');

const rows = [
  { id: 'd1', campaignId: 'c1', url: 'https://x', attempts: 3, maxAttempts: 3, status: 'failed', lastError: 'timeout' },
  { id: 'd2', campaignId: 'c1', url: 'https://y', attempts: 1, maxAttempts: 3, status: 'pending' },
  { id: 'd3', campaignId: 'c2', url: 'https://z', attempts: 3, maxAttempts: 3, status: 'delivered' },
];
test('surfaces terminal failures with the last error', () => {
  const r = deadLetterEntries(rows);
  assert.equal(r.length, 1);
  assert.deepEqual(r[0], { id: 'd1', campaignId: 'c1', url: 'https://x', attempts: 3, lastError: 'timeout', lastAttemptAt: null, retryable: false });
});
test('admin view reports a count', () => {
  assert.equal(adminDeadLetterView(rows).count, 1);
});
