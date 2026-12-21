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
    './alerting': { sendAlert: options.sendAlert || (async () => {}) },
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

test('watchCampaignWallet alerts when missed-event replay batches repeatedly fill', async () => {
  const alerts = [];
  let callCount = 0;
  const records = Array.from({ length: 100 }, (_, index) => ({
    to: 'OTHER',
    paging_token: `token-${index}`,
  }));
  const server = {
    payments: () => ({
      forAccount: () => ({
        cursor: () => ({
          order: () => ({
            limit: () => ({
              call: async () => {
                callCount += 1;
                return {
                  records: callCount <= 2 ? records : [],
                  paging_token: `page-${callCount}`,
                };
              },
            }),
          }),
          stream: () => () => {},
        }),
      }),
    }),
  };
  const mockQuery = async (text) => {
    if (text.includes('SELECT last_cursor')) {
      return { rows: [{ last_cursor: 'cursor-1' }] };
    }
    if (text.includes('INSERT INTO ledger_stream_cursors')) {
      return { rows: [] };
    }
    return { rows: [] };
  };
  const { ledgerMonitor } = buildLedgerMonitor(mockQuery, {
    server,
    sendAlert: async (message, context) => alerts.push({ message, context }),
  });

  await ledgerMonitor.watchCampaignWallet('camp-1', 'GWALLET');

  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].message, 'Ledger missed-event replay batches repeatedly full');
  assert.equal(alerts[0].context.consecutive_full_batches, 2);
});
