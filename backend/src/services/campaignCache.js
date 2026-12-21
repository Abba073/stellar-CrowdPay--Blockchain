/** Safe caching + ETag for public campaign list/detail responses (#526). */
const { createHash } = require('node:crypto');

function etagFor(payload) {
  return `"${createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16)}"`;
}

function cacheResponse(payload, maxAge = 30) {
  const etag = etagFor(payload);
  return {
    etag,
    headers: {
      'Cache-Control': `public, max-age=${maxAge}, stale-while-revalidate=60`,
      ETag: etag,
    },
    payload,
  };
}

function invalidationTags(campaignId) {
  return [`campaigns:list`, `campaigns:detail:${campaignId}`];
}
module.exports = { etagFor, cacheResponse, invalidationTags };
