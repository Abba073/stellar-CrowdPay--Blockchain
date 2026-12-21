const assert = require('node:assert/strict');
const { test } = require('node:test');
const { campaignCreationTransaction } = require('./campaignCreation');

test('rolls back the DB transaction on a partial insert failure', async () => {
  const calls = [];
  const query = async (sql) => {
    calls.push(sql);
    if (sql.includes('milestones')) throw new Error('insert failed');
    return { id: 'c1' };
  };
  let provisioned = false;
  const create = campaignCreationTransaction({ query, provision: async () => { provisioned = true; }, logger: {} });
  await assert.rejects(() => create({ campaign: {}, members: [], milestones: [] }), /insert failed/);
  assert.ok(calls.includes('ROLLBACK'));
  assert.equal(provisioned, false);
});

test('marks provisioning failed rather than reporting success', async () => {
  const query = async (sql) => (sql.includes('UPDATE') ? Promise.resolve() : { id: 'c1' });
  const create = campaignCreationTransaction({
    query, provision: async () => { throw new Error('rpc down'); },
    logger: { error: () => {} },
  });
  const result = await create({ campaign: {}, members: [], milestones: [] });
  assert.equal(result.provisioned, null);
  assert.equal(result.compensation, 'soroban_status=failed');
});
