/**
 * Campaign media and update flows (#548):
 * - cover image upload: type and size limits, content sniffing, who may
 *   upload, and storage failures;
 * - the storage key extension comes from the verified type, not the filename;
 * - campaign update create/edit/delete permissions.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const proxyquire = require('proxyquire').noCallThru();
const { sniffImageType, extensionForImageType } = require('../utils/imageType');

process.env.WALLET_ENCRYPTION_KEY =
  process.env.WALLET_ENCRYPTION_KEY || '0000000000000000000000000000000000000000000000000000000000000000';
process.env.USDC_ISSUER = process.env.USDC_ISSUER || 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const CREATOR = 'user-creator';

// Minimal valid-looking file headers.
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(52)]);
const HTML = Buffer.from('<!doctype html><script>alert(document.cookie)</script>');

// ------------------------------------------------------------ image sniffing

test('sniffImageType recognises JPEG, PNG and WEBP by their leading bytes', () => {
  assert.equal(sniffImageType(JPEG), 'image/jpeg');
  assert.equal(sniffImageType(PNG), 'image/png');
  assert.equal(sniffImageType(WEBP), 'image/webp');
});

test('sniffImageType rejects HTML, SVG, GIF, short and non-buffer input', () => {
  assert.equal(sniffImageType(HTML), null);
  assert.equal(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.equal(sniffImageType(Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(20)])), null);
  assert.equal(sniffImageType(Buffer.from([0xff, 0xd8])), null);
  assert.equal(sniffImageType('not a buffer'), null);
});

test('extensionForImageType maps only the allowed types', () => {
  assert.equal(extensionForImageType('image/jpeg'), '.jpg');
  assert.equal(extensionForImageType('image/png'), '.png');
  assert.equal(extensionForImageType('image/webp'), '.webp');
  assert.equal(extensionForImageType('text/html'), '');
});

// ------------------------------------------------------------ storage key

test('uploadCampaignCoverImage names the object after the verified type, not the client filename', async () => {
  const sent = [];
  const storage = proxyquire('../services/storage', {
    '@aws-sdk/client-s3': {
      S3Client: class {
        async send(command) {
          sent.push(command.input);
        }
      },
      PutObjectCommand: class {
        constructor(input) {
          this.input = input;
        }
      },
    },
  });
  const env = { STORAGE_ENDPOINT: 'https://s3.example', STORAGE_BUCKET: 'covers', STORAGE_PUBLIC_URL: 'https://cdn.example' };
  const saved = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  try {
    await storage.uploadCampaignCoverImage(CAMPAIGN, {
      buffer: PNG,
      mimetype: 'image/png',
      originalname: 'cover.html',
    });
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  assert.equal(sent.length, 1);
  assert.match(sent[0].Key, new RegExp(`^campaigns/${CAMPAIGN}/\\d+-[0-9a-f]{16}\\.png$`));
  assert.equal(sent[0].ContentType, 'image/png');
  assert.equal(sent[0].Bucket, 'covers');
});

// ------------------------------------------------------------ cover upload route

function buildCampaignsApp({ user, campaign = { id: CAMPAIGN, creator_id: CREATOR }, member = null, uploadImpl } = {}) {
  const uploads = [];
  const updates = [];
  const queryImpl = async (text, params) => {
    if (text.includes('FROM campaign_members')) return { rows: member ? [member] : [] };
    if (text.includes('UPDATE campaigns SET cover_image_url')) {
      updates.push(params);
      return { rows: [{ id: params[1], cover_image_url: params[0] }] };
    }
    if (text.includes('FROM campaigns')) return { rows: campaign ? [campaign] : [] };
    return { rows: [] };
  };
  const router = proxyquire('./campaigns', {
    '../services/campaignStatusService': {
      refreshCampaignStatus: async () => ({}),
      refreshActiveCampaignStatuses: async () => ({}),
    },
    '../services/campaignStatusActions': { queueFailedCampaignRefunds: async () => ({}) },
    '../config/database': { query: queryImpl, connect: async () => ({ query: queryImpl, release() {} }) },
    '../services/stellarService': {
      createCampaignWallet: async () => ({}),
      getCampaignBalance: async () => ({}),
      getSupportedAssetCodes: () => ['XLM', 'USDC'],
      buildWithdrawalTransaction: async () => '',
    },
    '../services/ledgerMonitor': { watchCampaignWallet: async () => {} },
    '../middleware/validation': proxyquire('../middleware/validation', {
      '../services/stellarService': { getSupportedAssetCodes: () => ['XLM', 'USDC'] },
    }),
    '../services/sorobanService': {
      provisionCampaignContracts: async () => ({}),
      isValidContractId: () => true,
      isSorobanEnabled: () => false,
    },
    '../services/stellarTransactionService': { insertWithdrawalPendingSignatures: async () => '' },
    '../services/storage': {
      uploadCampaignCoverImage: async (id, file) => {
        uploads.push({ id, file });
        if (uploadImpl) return uploadImpl(id, file);
        return `https://cdn.example/campaigns/${id}/cover.png`;
      },
    },
    '../middleware/auth': {
      requireAuth: (req, res, next) => {
        if (!user) return res.status(401).json({ error: 'Unauthorized' });
        req.user = user;
        next();
      },
      requireRole: () => (_req, _res, next) => next(),
      optionalAuth: (req, _res, next) => {
        req.user = user;
        next();
      },
    },
  });
  const app = express();
  app.use(express.json());
  app.use('/api/campaigns', router);
  return { app, uploads, updates };
}

function upload(app, buffer, { filename = 'cover.png', contentType = 'image/png', field = 'cover_image' } = {}) {
  return request(app)
    .post(`/api/campaigns/${CAMPAIGN}/cover-image`)
    .attach(field, buffer, { filename, contentType });
}

const creator = { userId: CREATOR, role: 'creator' };

for (const [label, buffer, contentType] of [
  ['JPEG', JPEG, 'image/jpeg'],
  ['PNG', PNG, 'image/png'],
  ['WEBP', WEBP, 'image/webp'],
]) {
  test(`cover upload accepts a ${label} from the campaign creator and stores its URL`, async () => {
    const { app, uploads, updates } = buildCampaignsApp({ user: creator });
    const res = await upload(app, buffer, { contentType, filename: `c.${label.toLowerCase()}` });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].file.mimetype, contentType);
    assert.ok(uploads[0].file.buffer.equals(buffer));
    assert.deepEqual(updates, [[`https://cdn.example/campaigns/${CAMPAIGN}/cover.png`, CAMPAIGN]]);
    assert.equal(res.body.cover_image_url, `https://cdn.example/campaigns/${CAMPAIGN}/cover.png`);
  });
}

test('cover upload rejects disallowed declared types (GIF, SVG, HTML) with 422', async () => {
  for (const contentType of ['image/gif', 'image/svg+xml', 'text/html']) {
    const { app, uploads } = buildCampaignsApp({ user: creator });
    const res = await upload(app, PNG, { contentType, filename: 'x' });
    assert.equal(res.status, 422, contentType);
    assert.match(JSON.stringify(res.body), /Only JPG, PNG and WEBP/);
    assert.equal(uploads.length, 0);
  }
});

test('cover upload rejects a file whose bytes do not match its declared image type', async () => {
  const { app, uploads, updates } = buildCampaignsApp({ user: creator });
  const res = await upload(app, HTML, { contentType: 'image/png', filename: 'cover.png' });
  assert.equal(res.status, 422);
  assert.match(JSON.stringify(res.body), /does not match its image type/);
  assert.equal(uploads.length, 0, 'nothing reaches storage');
  assert.equal(updates.length, 0);

  const mislabelled = await upload(app, JPEG, { contentType: 'image/png' });
  assert.equal(mislabelled.status, 422, 'a JPEG labelled as PNG is rejected too');
});

test('cover upload enforces the 5 MB limit', async () => {
  const { app, uploads } = buildCampaignsApp({ user: creator });
  const tooBig = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
  const res = await upload(app, tooBig);
  assert.equal(res.status, 422);
  assert.match(JSON.stringify(res.body), /too large/i);
  assert.equal(uploads.length, 0);

  const fresh = buildCampaignsApp({ user: creator });
  const justUnder = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024 - PNG.length - 1)]);
  const ok = await upload(fresh.app, justUnder);
  assert.equal(ok.status, 200, `just under 5 MB is allowed: ${JSON.stringify(ok.body)}`);
});

test('cover upload requires the cover_image field', async () => {
  const { app, uploads } = buildCampaignsApp({ user: creator });
  const none = await request(app).post(`/api/campaigns/${CAMPAIGN}/cover-image`).field('note', 'x');
  assert.equal(none.status, 422);
  assert.match(JSON.stringify(none.body), /cover_image is required/);

  const wrongField = await upload(app, PNG, { field: 'avatar' });
  assert.equal(wrongField.status, 422);
  assert.equal(uploads.length, 0);
});

test('a storage failure returns a generic 500 and leaves the campaign unchanged', async () => {
  const { app, updates } = buildCampaignsApp({
    user: creator,
    uploadImpl: async () => {
      throw new Error('AccessDenied: bucket policy for arn:aws:s3:::covers');
    },
  });
  const res = await upload(app, PNG);
  assert.equal(res.status, 500);
  assert.match(JSON.stringify(res.body), /Could not upload campaign cover image/);
  assert.ok(!res.text.includes('AccessDenied'), 'storage error details stay server-side');
  assert.equal(updates.length, 0);
});

test('cover upload permissions: owner members and admins may upload, others may not', async () => {
  const cases = [
    ['anonymous', undefined, null, 401],
    ['unrelated user', { userId: 'stranger', role: 'creator' }, null, 403],
    ['accepted manager', { userId: 'mgr', role: 'creator' }, { role: 'manager', accepted_at: new Date() }, 403],
    ['accepted viewer', { userId: 'viewer', role: 'creator' }, { role: 'viewer', accepted_at: new Date() }, 403],
    ['pending owner invite', { userId: 'invitee', role: 'creator' }, { role: 'owner', accepted_at: null }, 403],
    ['accepted owner member', { userId: 'co-owner', role: 'creator' }, { role: 'owner', accepted_at: new Date() }, 200],
    ['creator', creator, null, 200],
    ['admin', { userId: 'admin-1', role: 'admin' }, null, 200],
  ];
  for (const [label, user, member, expected] of cases) {
    const { app, uploads } = buildCampaignsApp({ user, member });
    const res = await upload(app, PNG);
    assert.equal(res.status, expected, label);
    assert.equal(uploads.length, expected === 200 ? 1 : 0, `${label}: storage calls`);
  }
});

test('cover upload to a missing campaign returns 404', async () => {
  const { app, uploads } = buildCampaignsApp({ user: creator, campaign: null });
  assert.equal((await upload(app, PNG)).status, 404);
  assert.equal(uploads.length, 0);
});

// ------------------------------------------------------------ campaign updates CRUD

const UPDATE_ID = '22222222-2222-4222-8222-222222222222';

function buildUpdatesApp({ user, campaign = { id: CAMPAIGN, creator_id: CREATOR }, editable = true, exists = true, failGuard = false } = {}) {
  const writes = [];
  const db = {
    query: async (text, params) => {
      if (text.includes('SELECT id, creator_id FROM campaigns')) {
        if (failGuard) throw new Error('connection reset');
        return { rows: campaign ? [campaign] : [] };
      }
      if (text.includes('INSERT INTO campaign_updates')) {
        writes.push({ op: 'insert', params });
        const [campaignId, authorId, title, body] = params;
        return { rows: [{ id: UPDATE_ID, campaign_id: campaignId, author_id: authorId, title, body }] };
      }
      if (text.includes('UPDATE campaign_updates')) {
        writes.push({ op: 'update', params });
        const [title, body, id, campaignId, isAdmin, userId] = params;
        const allowed = exists && editable && (isAdmin || userId === CREATOR);
        return { rows: allowed ? [{ id, campaign_id: campaignId, author_id: CREATOR, title, body }] : [] };
      }
      if (text.includes('DELETE FROM campaign_updates')) {
        writes.push({ op: 'delete', params });
        const [, , isAdmin, userId] = params;
        return { rowCount: exists && (isAdmin || userId === CREATOR) ? 1 : 0, rows: [] };
      }
      return { rows: [] };
    },
  };
  const router = proxyquire('./campaignUpdates', {
    '../config/database': db,
    '../utils/campaignVisibility': {
      NOT_DELETED: 'deleted_at IS NULL',
      findVisibleCampaign: async () => campaign,
    },
    '../middleware/auth': {
      requireAuth: (req, res, next) => {
        if (!user) return res.status(401).json({ error: 'Unauthorized' });
        req.user = user;
        next();
      },
    },
  });
  const { errorHandler } = require('../middleware/errorHandler');
  const app = express();
  app.use('/api/campaigns', router);
  app.use(errorHandler);
  return { app, writes };
}

const base = `/api/campaigns/${CAMPAIGN}/updates`;
const valid = { title: 'Milestone reached', body: 'We shipped the first batch.' };

test('only the creator or an admin may post an update', async () => {
  for (const [label, user, status] of [
    ['anonymous', undefined, 401],
    ['other user', { userId: 'someone', role: 'creator' }, 403],
    ['creator', creator, 201],
    ['admin', { userId: 'admin-1', role: 'admin' }, 201],
  ]) {
    const { app, writes } = buildUpdatesApp({ user });
    const res = await request(app).post(base).send(valid);
    assert.equal(res.status, status, label);
    assert.equal(writes.length, status === 201 ? 1 : 0, `${label}: writes`);
  }
});

test('a posted update is sanitised: scripts and event handlers are stripped', async () => {
  const { app, writes } = buildUpdatesApp({ user: creator });
  const res = await request(app)
    .post(base)
    .send({ title: 'Hi <img src=x onerror=alert(1)>', body: '<p onclick="x()">Hello</p><script>steal()</script>' });
  assert.equal(res.status, 201);
  const [, , title, body] = writes[0].params;
  assert.ok(!/onerror|<img/i.test(title), title);
  assert.ok(!/script|onclick|steal/i.test(body), body);
  assert.match(body, /Hello/);
});

test('update title and body length limits are enforced before writing', async () => {
  const { app, writes } = buildUpdatesApp({ user: creator });
  assert.equal((await request(app).post(base).send({ ...valid, title: 'x'.repeat(201) })).status, 422);
  assert.equal((await request(app).post(base).send({ ...valid, body: 'x'.repeat(20001) })).status, 422);
  assert.equal((await request(app).post(base).send({ title: '', body: 'b' })).status, 422);
  assert.equal(writes.length, 0);
});

test('editing: other users are refused; the creator can edit only inside the 24 h window', async () => {
  const other = buildUpdatesApp({ user: { userId: 'someone', role: 'creator' } });
  assert.equal((await request(other.app).patch(`${base}/${UPDATE_ID}`).send(valid)).status, 403);
  assert.equal(other.writes.length, 0);

  const ok = buildUpdatesApp({ user: creator });
  const res = await request(ok.app).patch(`${base}/${UPDATE_ID}`).send(valid);
  assert.equal(res.status, 200);
  assert.equal(res.body.title, valid.title);

  const expired = buildUpdatesApp({ user: creator, editable: false });
  const late = await request(expired.app).patch(`${base}/${UPDATE_ID}`).send(valid);
  assert.equal(late.status, 403);
  assert.match(JSON.stringify(late.body), /edit window has expired/);
});

test('an admin edit is scoped to this campaign and passes the admin flag to the query', async () => {
  const { app, writes } = buildUpdatesApp({ user: { userId: 'admin-1', role: 'admin' } });
  assert.equal((await request(app).patch(`${base}/${UPDATE_ID}`).send(valid)).status, 200);
  const [, , id, campaignId, isAdmin] = writes[0].params;
  assert.deepEqual([id, campaignId, isAdmin], [UPDATE_ID, CAMPAIGN, true]);
});

test('deleting: creator and admin get 204, others 403, and a missing update 404', async () => {
  for (const [label, user, status] of [
    ['other user', { userId: 'someone', role: 'creator' }, 403],
    ['creator', creator, 204],
    ['admin', { userId: 'admin-1', role: 'admin' }, 204],
  ]) {
    const { app } = buildUpdatesApp({ user });
    assert.equal((await request(app).delete(`${base}/${UPDATE_ID}`)).status, status, label);
  }
  const gone = buildUpdatesApp({ user: creator, exists: false });
  assert.equal((await request(gone.app).delete(`${base}/${UPDATE_ID}`)).status, 404);
});

test('update writes against a deleted or missing campaign return 404', async () => {
  const { app, writes } = buildUpdatesApp({ user: creator, campaign: null });
  assert.equal((await request(app).post(base).send(valid)).status, 404);
  assert.equal((await request(app).delete(`${base}/${UPDATE_ID}`)).status, 404);
  assert.equal(writes.length, 0);
});

test('a database error in the creator check returns 500 instead of hanging', async () => {
  const { app } = buildUpdatesApp({ user: creator, failGuard: true });
  const res = await request(app).post(base).send(valid).timeout(2000);
  assert.equal(res.status, 500);
});

test('malformed ids are rejected before any write', async () => {
  const { app, writes } = buildUpdatesApp({ user: creator });
  assert.equal((await request(app).delete(`/api/campaigns/not-a-uuid/updates/${UPDATE_ID}`)).status, 422);
  assert.equal((await request(app).patch(`${base}/nope`).send(valid)).status, 422);
  assert.equal(writes.length, 0);
});

test('anyone can read updates; listing is not gated on authentication', async () => {
  const { app } = buildUpdatesApp({ user: undefined });
  const res = await request(app).get(base);
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body.updates));
});
