'use strict';

/**
 * Edge cases for GET /api/seo/head (#542), on top of seo.test.js.
 *
 * The repository has no sitemap.xml or robots.txt route (nothing under
 * backend/ or frontend/ serves either), so this covers the one SEO endpoint
 * that exists: the head fragment nginx splices into campaign pages.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const proxyquire = require('proxyquire').noCallThru();

const TtlCache = require('../utils/cache').constructor;

const CAMPAIGN_ID = '3f1c2b4a-5d6e-4f70-8a91-b2c3d4e5f607';
const HOST = 'crowdpay.test';

const campaign = {
  id: CAMPAIGN_ID,
  title: 'Community Garden',
  description: 'A garden',
  cover_image_url: '/uploads/garden.jpg',
};

function buildApp(queryImpl, { mountAtApi = true } = {}) {
  const router = proxyquire('./seo', {
    '../config/database': { query: queryImpl },
    '../utils/cache': new TtlCache(),
  });
  const app = express();
  // index.js mounts this router at /api; the nginx SSI include and API.md use /api/seo/head.
  app.use(mountAtApi ? '/api' : '/', router);
  return app;
}

function head(app, path, headers = {}) {
  const req = request(app).get('/api/seo/head').set('Host', HOST);
  for (const [k, v] of Object.entries(headers)) req.set(k, v);
  return path === undefined ? req : req.query({ path });
}

function withEnv(vars, fn) {
  const previous = {};
  for (const [k, v] of Object.entries(vars)) {
    previous[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve(fn()).finally(() => {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

const noOrigin = { CANONICAL_FRONTEND_URL: undefined, FRONTEND_URL: undefined };

test('the route is served at /api/seo/head, the path nginx requests', async () => {
  const app = buildApp(async () => ({ rows: [campaign] }));
  const res = await head(app, `/campaigns/${CAMPAIGN_ID}`);
  assert.equal(res.status, 200);
  assert.match(res.text, /<title>Community Garden \| CrowdPay<\/title>/);
  assert.equal((await request(app).get('/api/head')).status, 404, 'not at /api/head');
});

test('responses are HTML, and only a found campaign is publicly cacheable', async () => {
  const found = await head(buildApp(async () => ({ rows: [campaign] })), `/campaigns/${CAMPAIGN_ID}`);
  assert.match(found.headers['content-type'], /^text\/html/);
  assert.equal(found.headers['cache-control'], 'public, max-age=60');

  const missing = await head(buildApp(async () => ({ rows: [] })), `/campaigns/${CAMPAIGN_ID}`);
  assert.match(missing.headers['content-type'], /^text\/html/);
  assert.equal(missing.text, '');
  assert.notEqual(missing.headers['cache-control'], 'public, max-age=60');
});

test('a database error answers 500 with an empty fragment and is not cached', async () => {
  let calls = 0;
  const app = buildApp(async () => {
    calls += 1;
    if (calls === 1) throw new Error('db down');
    return { rows: [campaign] };
  });
  const failed = await head(app, `/campaigns/${CAMPAIGN_ID}`);
  assert.equal(failed.status, 500);
  assert.equal(failed.text, '');
  assert.doesNotMatch(failed.text, /db down/);

  const retried = await head(app, `/campaigns/${CAMPAIGN_ID}`);
  assert.equal(retried.status, 200, 'the next request retries the database');
  assert.match(retried.text, /Community Garden/);
  assert.equal(calls, 2);
});

test('a missing campaign is cached briefly so crawlers cannot hammer the database', async () => {
  let calls = 0;
  const app = buildApp(async () => {
    calls += 1;
    return { rows: [] };
  });
  await head(app, `/campaigns/${CAMPAIGN_ID}`);
  await head(app, `/campaigns/${CAMPAIGN_ID}`);
  assert.equal(calls, 1);
});

test('the cache is per origin: another host gets its own absolute URLs', async () => {
  await withEnv(noOrigin, async () => {
    let calls = 0;
    const app = buildApp(async () => {
      calls += 1;
      return { rows: [campaign] };
    });
    const a = await head(app, `/campaigns/${CAMPAIGN_ID}`, { Host: 'a.example' });
    const b = await head(app, `/campaigns/${CAMPAIGN_ID}`, { Host: 'b.example' });
    assert.match(a.text, /content="http:\/\/a\.example\/uploads\/garden\.jpg"/);
    assert.match(b.text, /content="http:\/\/b\.example\/uploads\/garden\.jpg"/);
    assert.equal(calls, 2);
  });
});

test('CANONICAL_FRONTEND_URL wins over the Host header, trailing slashes trimmed', async () => {
  await withEnv({ CANONICAL_FRONTEND_URL: 'https://crowdpay.example///', FRONTEND_URL: 'https://other.example' }, async () => {
    const res = await head(buildApp(async () => ({ rows: [campaign] })), `/campaigns/${CAMPAIGN_ID}`, { Host: 'evil.example' });
    assert.match(res.text, /og:url" content="https:\/\/crowdpay\.example\/campaigns\//);
    assert.match(res.text, /og:image" content="https:\/\/crowdpay\.example\/uploads\/garden\.jpg"/);
    assert.doesNotMatch(res.text, /evil\.example/, 'a spoofed Host cannot rewrite canonical URLs');
  });
});

test('FRONTEND_URL is used when CANONICAL_FRONTEND_URL is unset', async () => {
  await withEnv({ CANONICAL_FRONTEND_URL: undefined, FRONTEND_URL: 'https://app.example/' }, async () => {
    const res = await head(buildApp(async () => ({ rows: [campaign] })), `/campaigns/${CAMPAIGN_ID}`);
    assert.match(res.text, /og:url" content="https:\/\/app\.example\/campaigns\//);
  });
});

test('without a configured origin, X-Forwarded-Proto sets the scheme', async () => {
  await withEnv(noOrigin, async () => {
    const res = await head(buildApp(async () => ({ rows: [campaign] })), `/campaigns/${CAMPAIGN_ID}`, {
      'X-Forwarded-Proto': 'https',
    });
    assert.match(res.text, /og:url" content="https:\/\/crowdpay\.test\/campaigns\//);
  });
});

test('an absolute cover image URL is kept as is', async () => {
  const row = { ...campaign, cover_image_url: 'https://cdn.example/c.png' };
  const res = await head(buildApp(async () => ({ rows: [row] })), `/campaigns/${CAMPAIGN_ID}`);
  assert.match(res.text, /og:image" content="https:\/\/cdn\.example\/c\.png"/);
});

test('whitespace in the title and description is collapsed', async () => {
  const row = { ...campaign, title: '  Clean\n\n  Water\t', description: 'Line one\r\nline   two ' };
  const res = await head(buildApp(async () => ({ rows: [row] })), `/campaigns/${CAMPAIGN_ID}`);
  assert.match(res.text, /<title>Clean Water \| CrowdPay<\/title>/);
  assert.match(res.text, /name="description" content="Line one line two"/);
});

test('a campaign without a title or description still renders safe defaults', async () => {
  const row = { id: CAMPAIGN_ID, title: null, description: null, cover_image_url: null };
  const res = await head(buildApp(async () => ({ rows: [row] })), `/campaigns/${CAMPAIGN_ID}`);
  assert.match(res.text, /<title>Campaign \| CrowdPay<\/title>/);
  assert.match(res.text, /name="description" content=""/);
  assert.match(res.text, /twitter:card" content="summary"/);
});

test('quotes and angle brackets in a cover URL cannot break out of the attribute', async () => {
  const row = { ...campaign, cover_image_url: 'https://cdn.example/x.png"><script>alert(1)</script>' };
  const res = await head(buildApp(async () => ({ rows: [row] })), `/campaigns/${CAMPAIGN_ID}`);
  assert.doesNotMatch(res.text, /<script>/);
  assert.match(res.text, /&quot;&gt;&lt;script&gt;/);
});

test('campaign sub-pages, query strings and fragments resolve to the campaign', async () => {
  for (const path of [
    `/campaigns/${CAMPAIGN_ID}/updates`,
    `/campaigns/${CAMPAIGN_ID}?ref=twitter`,
    `/campaigns/${CAMPAIGN_ID}#rewards`,
    `/campaigns/${CAMPAIGN_ID.toUpperCase()}`,
  ]) {
    let seen;
    const app = buildApp(async (_text, params) => {
      seen = params;
      return { rows: [campaign] };
    });
    const res = await head(app, path);
    assert.equal(res.status, 200, path);
    assert.match(res.text, /Community Garden/, path);
    assert.ok(seen[0].toLowerCase() === CAMPAIGN_ID, path);
  }
});

test('odd path values are ignored without a database lookup', async () => {
  let calls = 0;
  const app = buildApp(async () => {
    calls += 1;
    return { rows: [campaign] };
  });
  const odd = [
    `/x/campaigns/${CAMPAIGN_ID}`, // not anchored at the start
    `campaigns/${CAMPAIGN_ID}`, // no leading slash
    `/campaigns/${CAMPAIGN_ID}extra`, // UUID with trailing junk
    `/campaigns/../admin`,
    '',
  ];
  for (const path of odd) {
    const res = await head(app, path);
    assert.equal(res.status, 200, path);
    assert.equal(res.text, '', path);
  }
  // ?path=a&path=b arrives as an array.
  const res = await request(app)
    .get(`/api/seo/head?path=/campaigns/${CAMPAIGN_ID}&path=/campaigns/${CAMPAIGN_ID}`)
    .set('Host', HOST);
  assert.equal(res.text, '');
  assert.equal(calls, 0);
});
