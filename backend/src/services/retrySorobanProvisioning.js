/** Safe admin retry for failed Soroban provisioning (#517). */
class RetryNotAllowed extends Error {}

function canRetryProvisioning(row) {
  if (!row) throw new RetryNotAllowed('campaign not found');
  if (row.soroban_status !== 'failed') throw new RetryNotAllowed('provisioning is not failed');
  const ids = [row.contract_id, row.router_contract_id].filter(Boolean);
  if (ids.length) throw new RetryNotAllowed('valid contract ids already exist');
  return true;
}

async function retryProvisioning(row, provision) {
  canRetryProvisioning(row);
  return provision(row);
}

module.exports = { RetryNotAllowed, canRetryProvisioning, retryProvisioning };
