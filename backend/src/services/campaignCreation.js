/**
 * Campaign creation side effects (#515). Inserts campaign, members and
 * milestones inside one DB transaction; Soroban provisioning happens only
 * after commit, with explicit compensation on partial failure.
 */
function campaignCreationTransaction({ query, provision, logger }) {
  return async function createCampaign(input) {
    const client = await query('BEGIN');
    const rollback = async (reason) => {
      try { await query('ROLLBACK'); } catch (e) { logger?.error?.({ err: e }, 'campaign rollback failed'); }
      throw reason;
    };
    try {
      const campaign = await query('INSERT INTO campaigns ... RETURNING *', input.campaign);
      await query('INSERT INTO campaign_members ...', input.members);
      await query('INSERT INTO milestones ...', input.milestones);
      await query('COMMIT');
    } catch (err) {
      return rollback(err);
    }
    try {
      const provisioned = await provision(campaign);
      return { campaign, provisioned };
    } catch (err) {
      // Provisioning is outside the DB transaction: compensate explicitly and
      // leave a failed state that the admin retry endpoint can pick up.
      logger?.error?.({ err, campaignId: campaign.id }, 'provisioning failed after campaign commit');
      await query("UPDATE campaigns SET soroban_status='failed' WHERE id=$1", [campaign.id]);
      return { campaign, provisioned: null, compensation: 'soroban_status=failed' };
    }
  };
}

module.exports = { campaignCreationTransaction };
