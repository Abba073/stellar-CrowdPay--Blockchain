const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

test('reconcileSingleCampaign alerts when chain balance advances beyond DB balance', async () => {
  const alerts = [];
  const updates = [];
  const db = {
    query: async (text, params) => {
      if (text.includes('SELECT id, wallet_public_key')) {
        return {
          rows: [{
            id: 'camp-1',
            wallet_public_key: 'GWALLET',
            asset_type: 'XLM',
            raised_amount: '10',
          }],
        };
      }
      if (text.includes('UPDATE campaigns')) {
        updates.push(params);
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
  const reconciliation = proxyquire('./reconciliation', {
    '../config/database': db,
    './stellarService': {
      getCampaignBalance: async () => ({ XLM: '12' }),
    },
    './alerting': {
      sendAlert: async (message, context) => alerts.push({ message, context }),
    },
    '../config/logger': {
      info: () => {},
      warn: () => {},
      error: () => {},
    },
  });

  await reconciliation.reconcileSingleCampaign('camp-1');

  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].context.drift_direction, 'chain_ahead');
  assert.equal(alerts[0].context.chain_balance, 12);
  assert.deepEqual(updates, [[12, 'camp-1']]);
});
