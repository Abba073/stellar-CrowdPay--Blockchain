/**
 * #552 / #553: cookie-authenticated state-changing requests must come from an
 * allowlisted origin, even when the browser omits Sec-Fetch-Site. Bearer and
 * API-key clients are unaffected.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');
const { originCheck, cookieOriginCheck, usesSessionCookie, SESSION_COOKIES } = require('./originCheck');

const FRONTEND = 'https://app.crowdpay.example';

function withFrontend(t) {
  const saved = { urls: process.env.FRONTEND_URLS, url: process.env.FRONTEND_URL };
  process.env.FRONTEND_URLS = FRONTEND;
  t.after(() => {
    for (const [k, v] of [['FRONTEND_URLS', saved.urls], ['FRONTEND_URL', saved.url]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

function buildApp() {
  const app = express();
  app.use(cookieParser());
  app.use(originCheck);
  app.use(cookieOriginCheck);
  app.all('/api/thing', (req, res) => res.json({ ok: true }));
  return app;
}

test('cookie-authenticated POST without Origin or Referer is rejected', async (t) => {
  withFrontend(t);
  const res = await request(buildApp()).post('/api/thing').set('Cookie', 'cp_token=abc');
  assert.equal(res.status, 403);
  assert.match(JSON.stringify(res.body), /Origin header required/);
});

test('cookie-authenticated POST from the allowlisted Origin passes', async (t) => {
  withFrontend(t);
  const res = await request(buildApp()).post('/api/thing').set('Cookie', 'cp_token=abc').set('Origin', FRONTEND);
  assert.equal(res.status, 200);
});

test('Referer is accepted when Origin is absent, and must be allowlisted', async (t) => {
  withFrontend(t);
  const ok = await request(buildApp())
    .delete('/api/thing')
    .set('Cookie', 'cp_token=abc')
    .set('Referer', `${FRONTEND}/dashboard?tab=keys`);
  assert.equal(ok.status, 200);
  const bad = await request(buildApp())
    .delete('/api/thing')
    .set('Cookie', 'cp_token=abc')
    .set('Referer', 'https://evil.example/page');
  assert.equal(bad.status, 403);
});

test('the refresh cookie alone (refresh/logout) is covered too, in dev and production names', async (t) => {
  withFrontend(t);
  for (const name of ['cp_refresh_token', '__Host-cp_refresh']) {
    const res = await request(buildApp()).post('/api/thing').set('Cookie', `${name}=r`);
    assert.equal(res.status, 403, name);
  }
  assert.deepEqual(SESSION_COOKIES, ['cp_token', 'cp_refresh_token', '__Host-cp_refresh']);
});

test('bearer-token and API-key requests without Origin are not affected, even with a stale cookie', async (t) => {
  withFrontend(t);
  for (const auth of ['Bearer eyJhbGciOi.jwt.sig', 'Bearer cp_live_0123']) {
    const res = await request(buildApp()).post('/api/thing').set('Authorization', auth).set('Cookie', 'cp_token=stale');
    assert.equal(res.status, 200, auth);
  }
});

test('requests with no session cookie (login, register, webhooks) are not affected', async (t) => {
  withFrontend(t);
  const res = await request(buildApp()).post('/api/thing').send({ email: 'a@b.c' });
  assert.equal(res.status, 200);
});

test('safe methods are never blocked', async (t) => {
  withFrontend(t);
  const res = await request(buildApp()).get('/api/thing').set('Cookie', 'cp_token=abc');
  assert.equal(res.status, 200);
});

test('usesSessionCookie ignores empty cookie values', () => {
  const req = (cookies, auth) => ({ cookies, get: (h) => (h === 'authorization' ? auth : undefined) });
  assert.equal(usesSessionCookie(req({ cp_token: '' })), false);
  assert.equal(usesSessionCookie(req({ cp_token: 'x' })), true);
  assert.equal(usesSessionCookie(req({ cp_token: 'x' }, 'Bearer y')), false);
});

test('index.js mounts cookieOriginCheck on /api right after originCheck', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const a = src.indexOf("app.use('/api', originCheck);");
  const b = src.indexOf("app.use('/api', cookieOriginCheck);");
  const firstRoute = src.indexOf("app.use('/api/auth'");
  assert.ok(a > 0 && b > a && b < firstRoute, 'cookieOriginCheck must run before every /api router');
});
