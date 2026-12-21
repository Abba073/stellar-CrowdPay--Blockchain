const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

function buildLedgerMonitor(mockQuery, options = {}) {
  const updates = [];
  const wrappedQuery = async (text, params) => {
    if (text.includes('UPDATE campaigns') && text.includes('raised_amount = raised_amount +')) {
      updates.push({ text, params });
      return {
        rows: [{
          id: 'camp-1',
          creator_id: 'user-creator',
          title: 'Test Campaign',
          raised_amount: '100',
          target_amount: '100',
          asset_type: 'XLM',
          newly_funded: true,
        }],
      };
    }
    return mockQuery(text, params);
  };

  const mockDb = {
    query: wrappedQuery,
    connect: async () => ({
      query: wrappedQuery,
      release: () => {},
    }),
  };

  const ledgerMonitor = proxyquire('./ledgerMonitor', {
    '../config/database': mockDb,
    '../config/stellar': { server: options.server || {} },
    './stellarService': { getCampaignBalance: async () => ({}) },
    './emailService': { sendContributionReceipt: async () => {} },
    '../utils/cache': { invalidate: () => {}, invalidatePrefix: () => {} },
    './alerting': { sendAlert: async () => {} },
    '@sentry/node': {
      withScope: (callback) => callback({ setTag: () => {}, setExtra: () => {} }),
      captureException: () => {},
    },
    './webhookDispatcher': {
      emitWebhookEventForUser: async () => {},
      emitWebhookEventForCampaign: async () => {},
      WEBHOOK_EVENTS: { CAMPAIGN_FUNDED: 'campaign.funded', CONTRIBUTION_RECEIVED: 'contribution.received' },
    },
    './campaignStatusActions': {
      triggerCampaignStatusActions: async () => {},
    },
  });

  return { ledgerMonitor, updates };
}

test('handlePayment updates stellar_transactions when a contribution row is created', async () => {
  const stellarUpdates = [];
  const mockQuery = async (text, params) => {
    if (text.includes('SELECT status FROM campaigns')) return { rows: [{ status: 'active' }] };
    if (text.includes('SELECT id FROM contributions')) return { rows: [] };
    if (text.includes('SELECT creator_id FROM campaigns')) {
      return { rows: [{ creator_id: 'user-creator' }] };
    }
    if (text.includes('SELECT metadata FROM stellar_transactions')) {
      return { rows: [{ metadata: { platform_fee_amount: 0.15 } }] };
    }
    if (text === 'BEGIN') return { rows: [] };
    if (text.includes('INSERT INTO contributions')) return { rows: [{ id: 'contrib-id' }] };
    if (text.includes('UPDATE stellar_transactions') && text.includes("kind = 'contribution'")) {
      stellarUpdates.push({ text, params });
      return { rows: [] };
    }
    if (text.includes('SELECT raised_amount FROM campaigns')) {
      return { rows: [{ raised_amount: '100' }] };
    }
    if (text === 'COMMIT') return { rows: [] };
    if (text === 'ROLLBACK') return { rows: [] };
    return { rows: [] };
  };

  const { ledgerMonitor, updates } = buildLedgerMonitor(mockQuery);

  const payment = {
    to: 'GWALLET',
    from: 'GFROM',
    type: 'payment',
    asset_type: 'native',
    amount: '1',
    transaction_hash: 'txhash-abc',
  };

  await ledgerMonitor.handlePayment('camp-1', 'GWALLET', payment);

  assert.equal(stellarUpdates.length, 1);
  assert.deepEqual(stellarUpdates[0].params, ['contrib-id', 'txhash-abc']);
  assert.equal(updates.length, 1);
  assert.match(updates[0].text, /raised_amount = raised_amount \+ \$1/);
  assert.match(updates[0].text, /WHEN raised_amount \+ \$1 >= target_amount THEN 'funded'/);
  assert.deepEqual(updates[0].params, [1, 'camp-1']);
});

test('handlePayment accepts contributions on funded campaigns', async () => {
  let insertCalled = false;
  const mockQuery = async (text) => {
    if (text.includes('SELECT status FROM campaigns')) return { rows: [{ status: 'funded' }] };
    if (text.includes('SELECT id FROM contributions')) return { rows: [] };
    if (text.includes('SELECT creator_id FROM campaigns')) {
      return { rows: [{ creator_id: 'user-creator' }] };
    }
    if (text.includes('SELECT metadata FROM stellar_transactions')) {
      return { rows: [{ metadata: {} }] };
    }
    if (text === 'BEGIN') return { rows: [] };
    if (text.includes('INSERT INTO contributions')) {
      insertCalled = true;
      return { rows: [{ id: 'contrib-id' }] };
    }
    if (text.includes('SELECT raised_amount FROM campaigns')) {
      return { rows: [{ raised_amount: '110' }] };
    }
    if (text === 'COMMIT') return { rows: [] };
    return { rows: [] };
  };

  const { ledgerMonitor } = buildLedgerMonitor(mockQuery);

  await ledgerMonitor.handlePayment('camp-1', 'GWALLET', {
    to: 'GWALLET',
    from: 'GFROM',
    type: 'payment',
    asset_type: 'native',
    amount: '10',
    transaction_hash: 'txhash-overfund',
  });

  assert.equal(insertCalled, true);
});

test('handlePayment binds exactly as many params as INSERT placeholders and persists fee + display name', async () => {
  let insert;
  const mockQuery = async (text, params) => {
    if (text.includes('SELECT status FROM campaigns')) return { rows: [{ status: 'active' }] };
    if (text.includes('SELECT creator_id FROM campaigns')) return { rows: [{ creator_id: 'user-creator' }] };
    if (text.includes('SELECT id FROM contributions WHERE tx_hash')) return { rows: [] };
    if (text.includes("FROM stellar_transactions") && text.includes("kind = 'contribution'")) {
      return { rows: [{ metadata: { platform_fee_amount: 0.15, display_name: 'Ada' } }] };
    }
    if (text.includes('INSERT INTO contributions')) {
      insert = { text, params };
      return { rows: [{ id: 'contrib-id' }] };
    }
    if (text.includes('SELECT raised_amount FROM campaigns')) return { rows: [{ raised_amount: '1' }] };
    return { rows: [] };
  };

  const { ledgerMonitor } = buildLedgerMonitor(mockQuery);
  await ledgerMonitor.handlePayment('camp-1', 'GWALLET', {
    to: 'GWALLET',
    from: 'GFROM',
    type: 'payment',
    asset_type: 'native',
    amount: '1',
    transaction_hash: 'txhash-params',
  });

  const placeholders = new Set(insert.text.match(/\$\d+/g)).size;
  const columns = insert.text.match(/\(([^)]*)\)\s*VALUES/)[1].split(',').length;
  assert.equal(insert.params.length, placeholders);
  assert.equal(columns, placeholders);
  assert.equal(insert.params[14], 0.15);
  assert.equal(insert.params[15], 'Ada');
});

test('handlePayment records path payment source and conversion details', async () => {
  let insert;
  const mockQuery = async (text, params) => {
    if (text.includes('SELECT status FROM campaigns')) return { rows: [{ status: 'active' }] };
    if (text.includes('SELECT id FROM contributions WHERE tx_hash')) return { rows: [] };
    if (text.includes('SELECT metadata FROM stellar_transactions')) return { rows: [{ metadata: {} }] };
    if (text.includes('SELECT creator_id FROM campaigns')) return { rows: [{ creator_id: 'user-creator' }] };
    if (text.includes('INSERT INTO contributions')) {
      insert = { text, params };
      return { rows: [{ id: 'contrib-path' }] };
    }
    if (text.includes('SELECT raised_amount FROM campaigns')) return { rows: [{ raised_amount: '10' }] };
    return { rows: [] };
  };

  const { ledgerMonitor } = buildLedgerMonitor(mockQuery);
  await ledgerMonitor.handlePayment('camp-1', 'GWALLET', {
    to: 'GWALLET',
    from: 'GFROM',
    type: 'path_payment_strict_receive',
    asset_type: 'credit_alphanum4',
    asset_code: 'USDC',
    amount: '10',
    source_asset_type: 'native',
    source_amount: '20',
    transaction_hash: 'txhash-path',
    path: [
      { asset_type: 'native' },
      { asset_type: 'credit_alphanum4', asset_code: 'EURC' },
    ],
  });

  assert.equal(insert.params[3], 'USDC');
  assert.equal(insert.params[8], 'path_payment_strict_receive');
  assert.equal(insert.params[9], 20);
  assert.equal(insert.params[10], 'XLM');
  assert.equal(insert.params[11], 0.5);
  assert.equal(insert.params[12], JSON.stringify(['XLM', 'EURC']));
  assert.equal(insert.params[13], 'txhash-path');
});

test('handlePayment ignores a transaction hash that is already indexed', async () => {
  const queries = [];
  const mockQuery = async (text) => {
    queries.push(text);
    if (text.includes('SELECT status FROM campaigns')) return { rows: [{ status: 'active' }] };
    if (text.includes('SELECT id FROM contributions WHERE tx_hash')) {
      return { rows: [{ id: 'existing-contribution' }] };
    }
    return { rows: [] };
  };

  const { ledgerMonitor, updates } = buildLedgerMonitor(mockQuery);
  await ledgerMonitor.handlePayment('camp-1', 'GWALLET', {
    to: 'GWALLET',
    from: 'GFROM',
    type: 'payment',
    asset_type: 'native',
    amount: '1',
    transaction_hash: 'txhash-existing',
  });

  assert.equal(queries.some((text) => text.includes('INSERT INTO contributions')), false);
  assert.equal(queries.includes('BEGIN'), false);
  assert.equal(updates.length, 0);
});

test('onPaymentRecord keeps the cursor put when indexing fails, and advances on success', async () => {
  const cursorSaves = [];
  let failInsert = true;
  const mockQuery = async (text, params) => {
    if (text.includes('SELECT status FROM campaigns')) return { rows: [{ status: 'active' }] };
    if (text.includes('SELECT id FROM contributions')) return { rows: [] };
    if (text.includes('SELECT creator_id FROM campaigns')) return { rows: [{ creator_id: 'u' }] };
    if (text.includes('SELECT metadata FROM stellar_transactions')) return { rows: [{ metadata: {} }] };
    if (text.includes('INSERT INTO contributions')) {
      if (failInsert) throw new Error('boom');
      return { rows: [{ id: 'contrib-id' }] };
    }
    if (text.includes('INSERT INTO ledger_stream_cursors')) {
      cursorSaves.push(params[2]);
      return { rows: [] };
    }
    if (text.includes('SELECT raised_amount FROM campaigns')) return { rows: [{ raised_amount: '1' }] };
    return { rows: [] };
  };
  const { ledgerMonitor } = buildLedgerMonitor(mockQuery);
  const record = {
    to: 'GWALLET', from: 'GFROM', type: 'payment', asset_type: 'native', amount: '10',
    transaction_hash: 'tx-fail', paging_token: 'cursor-1',
  };
  const opts = { retryDelaysMs: [1, 1], replayDelayMs: 3600_000 };

  assert.equal(await ledgerMonitor.onPaymentRecord('camp-1', 'GWALLET', record, opts), false);
  assert.deepEqual(cursorSaves, []);

  // Wallet is stalled: a later successful stream record must not advance the cursor either.
  failInsert = false;
  const later = { ...record, transaction_hash: 'tx-ok', paging_token: 'cursor-2' };
  assert.equal(await ledgerMonitor.onPaymentRecord('camp-1', 'GWALLET', later, opts), true);
  assert.deepEqual(cursorSaves, []);

  // Replay path advances the cursor once the payment is indexed.
  assert.equal(await ledgerMonitor.onPaymentRecord('camp-1', 'GWALLET', record, { ...opts, replay: true }), true);
  assert.deepEqual(cursorSaves, ['cursor-1']);
});

test('onPaymentRecord advances the cursor after indexing succeeds', async () => {
  const cursorSaves = [];
  const mockQuery = async (text, params) => {
    if (text.includes('SELECT status FROM campaigns')) return { rows: [{ status: 'active' }] };
    if (text.includes('SELECT id FROM contributions WHERE tx_hash')) return { rows: [] };
    if (text.includes('SELECT metadata FROM stellar_transactions')) return { rows: [{ metadata: {} }] };
    if (text.includes('SELECT creator_id FROM campaigns')) return { rows: [{ creator_id: 'user-creator' }] };
    if (text.includes('INSERT INTO contributions')) return { rows: [{ id: 'contrib-cursor' }] };
    if (text.includes('INSERT INTO ledger_stream_cursors')) {
      cursorSaves.push(params[2]);
      return { rows: [] };
    }
    if (text.includes('SELECT raised_amount FROM campaigns')) return { rows: [{ raised_amount: '1' }] };
    return { rows: [] };
  };

  const { ledgerMonitor } = buildLedgerMonitor(mockQuery);
  const indexed = await ledgerMonitor.onPaymentRecord(
    'camp-1',
    'GWALLET-CURSOR',
    {
      to: 'GWALLET-CURSOR',
      from: 'GFROM',
      type: 'payment',
      asset_type: 'native',
      amount: '1',
      transaction_hash: 'txhash-cursor',
      paging_token: 'cursor-success',
    },
    { retryDelaysMs: [], replayDelayMs: 3600_000 }
  );

  assert.equal(indexed, true);
  assert.deepEqual(cursorSaves, ['cursor-success']);
});
