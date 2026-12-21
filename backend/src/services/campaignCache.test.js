const assert = require('node:assert/strict');
const { test } = require('node:test');
const { cacheResponse, invalidationTags } = require('./campaignCache');

test('produces a stable ETag and cache headers', () => {
  const a = cacheResponse({ id: 'c1' });
  const b = cacheResponse({ id: 'c1' });
  assert.equal(a.etag, b.etag);
  assert.match(a.headers['Cache-Control'], /public, max-age/);
  assert.notEqual(a.etag, cacheResponse({ id: 'c2' }).etag);
});
test('tags both list and detail for invalidation on updates', () => {
  assert.deepEqual(invalidationTags('c1'), ['campaigns:list', 'campaigns:detail:c1']);
});
