const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createPollerLifecycle } = require('./webhookPollerLifecycle');

test('stops interval and tracked timers exactly once', async () => {
  let cleared = [];
  const lifecycle = createPollerLifecycle({
    setIntervalFn: () => 'interval', clearIntervalFn: (i) => cleared.push(i),
  });
  lifecycle.start(() => {}, 1000);
  lifecycle.trackTimer({ unref() {} });
  assert.equal(lifecycle.size(), 1);
  await lifecycle.stop('SIGTERM');
  await lifecycle.stop('SIGINT');
  assert.deepEqual(cleared, ['interval']);
  assert.equal(lifecycle.size(), 0);
});
