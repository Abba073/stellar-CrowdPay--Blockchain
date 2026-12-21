const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

const lockConnect = async () => ({
  query: async () => ({ rows: [{ locked: true }] }),
  release: () => {},
});

test('refreshActiveCampaignStatuses marks funded and failed campaigns and triggers actions', async () => {
  const queries = [];
  const triggered = [];
  const { refreshActiveCampaignStatuses } = proxyquire('./campaignStatusService', {
    '../config/database': {
      connect: lockConnect,
      query: async (text) => {
        queries.push(text);
        if (text.includes("SET status = 'funded'")) {
          return { rows: [{ id: 'funded-1', status: 'funded' }] };
        }
        if (text.includes("SET status = 'failed'")) {
          return { rows: [{ id: 'failed-1', status: 'failed' }] };
        }
        return { rows: [] };
      },
    },
    '../config/logger': { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
    './campaignStatusActions': {
      triggerCampaignStatusActions: async (campaign) => {
        triggered.push(campaign);
      },
    },
  });

  const result = await refreshActiveCampaignStatuses();
  assert.equal(result.funded.length, 1);
  assert.equal(result.failed.length, 1);
  assert.equal(triggered.length, 2);
  assert.ok(queries.some((q) => q.includes("SET status = 'funded'")));
  assert.ok(queries.some((q) => q.includes("SET status = 'failed'")));
});

test('refreshActiveCampaignStatuses skips a concurrent run while one is in flight', async () => {
  let releaseFirstRun;
  const firstRunGate = new Promise((resolve) => {
    releaseFirstRun = resolve;
  });
  let fundedQueryCount = 0;
  const triggered = [];

  const { refreshActiveCampaignStatuses } = proxyquire('./campaignStatusService', {
    '../config/database': {
      connect: lockConnect,
      query: async (text) => {
        if (text.includes("SET status = 'funded'")) {
          fundedQueryCount += 1;
          await firstRunGate;
          return { rows: [{ id: 'funded-1', status: 'funded' }] };
        }
        return { rows: [] };
      },
    },
    '../config/logger': { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
    './campaignStatusActions': {
      triggerCampaignStatusActions: async (campaign) => {
        triggered.push(campaign);
      },
    },
  });

  const firstRun = refreshActiveCampaignStatuses();
  const secondRun = await refreshActiveCampaignStatuses();

  assert.equal(secondRun.skipped, true);
  assert.deepEqual(secondRun.funded, []);
  assert.deepEqual(secondRun.failed, []);
  assert.equal(fundedQueryCount, 1);
  assert.equal(triggered.length, 0);

  releaseFirstRun();
  const firstResult = await firstRun;

  assert.equal(firstResult.funded.length, 1);
  assert.equal(triggered.length, 1);
});

test('refreshActiveCampaignStatuses releases the guard after completion', async () => {
  let fundedQueryCount = 0;
  const { refreshActiveCampaignStatuses } = proxyquire('./campaignStatusService', {
    '../config/database': {
      connect: lockConnect,
      query: async (text) => {
        if (text.includes("SET status = 'funded'")) {
          fundedQueryCount += 1;
          return { rows: [{ id: `funded-${fundedQueryCount}`, status: 'funded' }] };
        }
        return { rows: [] };
      },
    },
    '../config/logger': { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
    './campaignStatusActions': {
      triggerCampaignStatusActions: async () => {},
    },
  });

  const firstResult = await refreshActiveCampaignStatuses();
  assert.equal(firstResult.skipped, undefined);
  assert.equal(firstResult.funded.length, 1);

  const secondResult = await refreshActiveCampaignStatuses();
  assert.equal(secondResult.skipped, undefined);
  assert.equal(secondResult.funded.length, 1);
  assert.equal(fundedQueryCount, 2);
});

test('refreshActiveCampaignStatuses releases the guard after an error', async () => {
  let shouldThrow = true;
  let fundedQueryCount = 0;
  const { refreshActiveCampaignStatuses } = proxyquire('./campaignStatusService', {
    '../config/database': {
      connect: lockConnect,
      query: async (text) => {
        if (text.includes("SET status = 'funded'")) {
          fundedQueryCount += 1;
          if (shouldThrow) throw new Error('db down');
          return { rows: [{ id: 'funded-1', status: 'funded' }] };
        }
        return { rows: [] };
      },
    },
    '../config/logger': { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
    './campaignStatusActions': {
      triggerCampaignStatusActions: async () => {},
    },
  });

  await assert.rejects(() => refreshActiveCampaignStatuses(), /db down/);

  shouldThrow = false;
  const result = await refreshActiveCampaignStatuses();
  assert.equal(result.skipped, undefined);
  assert.equal(result.funded.length, 1);
  assert.equal(fundedQueryCount, 2);
});

test('refreshCampaignStatus updates a single campaign and triggers actions', async () => {
  const triggered = [];
  const { refreshCampaignStatus } = proxyquire('./campaignStatusService', {
    '../config/database': {
      connect: lockConnect,
      query: async (text, params) => {
        assert.equal(params[0], 'camp-uuid');
        if (text.includes("SET status = 'failed'")) return { rows: [] };
        if (text.includes("SET status = 'funded'")) {
          return { rows: [{ id: 'camp-uuid', status: 'funded' }] };
        }
        return { rows: [] };
      },
    },
    '../config/logger': { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
    './campaignStatusActions': {
      triggerCampaignStatusActions: async (campaign) => {
        triggered.push(campaign);
      },
    },
  });

  const result = await refreshCampaignStatus('camp-uuid');
  assert.equal(result.funded?.status, 'funded');
  assert.equal(result.failed, null);
  assert.equal(triggered.length, 1);
});

/**
 * Stateful harness: the real campaignStatusActions module runs behind the cron
 * batch refresh, against an in-memory campaigns/events/withdrawals store that
 * enforces the same uniqueness and status filters as the SQL it stands in for.
 */
function buildCronHarness({ campaigns, contributions = [] }) {
  const state = {
    campaigns: campaigns.map((c) => ({ ...c })),
    contributions,
    statusEvents: new Set(),
    withdrawalRequests: [],
    pendingSignatures: [],
    calls: {
      emails: [],
      userWebhooks: [],
      campaignWebhooks: [],
      notifications: [],
      alerts: [],
    },
  };
  const byId = (id) => state.campaigns.find((c) => c.id === id);
  let nextRequestId = 1;

  const txClient = {
    query: async (text, params) => {
      if (text.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
      if (text.includes('pg_advisory_unlock')) return { rows: [] };
      if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [] };
      if (text.includes('INSERT INTO withdrawal_requests')) {
        const id = `wr-${nextRequestId++}`;
        state.withdrawalRequests.push({ id, campaign_id: params[0], contribution_id: params[5] });
        return { rows: [{ id }] };
      }
      return { rows: [] };
    },
    release: () => {},
  };

  const db = {
    connect: async () => txClient,
    query: async (text, params) => {
      if (text.includes("SET status = 'funded'")) {
        const updated = state.campaigns.filter(
          (c) => c.status === 'active' && Number(c.raised_amount) >= Number(c.target_amount)
        );
        updated.forEach((c) => { c.status = 'funded'; });
        return { rows: updated.map((c) => ({ ...c })) };
      }
      if (text.includes("SET status = 'failed'")) {
        const updated = state.campaigns.filter(
          (c) => c.status === 'active' && c.deadlinePassed && Number(c.raised_amount) < Number(c.target_amount)
        );
        updated.forEach((c) => { c.status = 'failed'; });
        return { rows: updated.map((c) => ({ ...c })) };
      }
      if (text.includes('INSERT INTO campaign_status_events')) {
        const key = `${params[0]}:${params[2]}`;
        if (state.statusEvents.has(key)) return { rows: [] };
        state.statusEvents.add(key);
        return { rows: [{ id: key }] };
      }
      if (text.includes('DELETE FROM campaign_status_events')) {
        state.statusEvents.delete(params[0]);
        return { rows: [] };
      }
      if (text.includes('FROM campaigns c') && text.includes('creator_email')) {
        const c = byId(params[0]);
        return { rows: c ? [{ ...c }] : [] };
      }
      if (text.includes('DISTINCT ON (u.id)')) {
        const c = byId(params[0]);
        return { rows: c ? c.backers.map((b) => ({ ...b })) : [] };
      }
      if (text.includes('SELECT id, wallet_public_key, status, creator_id FROM campaigns')) {
        const c = byId(params[0]);
        return { rows: c ? [{ id: c.id, wallet_public_key: c.wallet_public_key, status: c.status, creator_id: c.creator_id }] : [] };
      }
      if (text.includes('NOT EXISTS')) {
        const pending = state.contributions.filter(
          (ct) => ct.campaign_id === params[0]
            && !state.withdrawalRequests.some((wr) => wr.contribution_id === ct.id)
        );
        return { rows: pending.map((ct) => ({ ...ct, refund_destination_key: ct.sender_public_key })) };
      }
      return { rows: [] };
    },
  };

  const actions = proxyquire('./campaignStatusActions', {
    '../config/database': db,
    '../config/logger': { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
    './emailService': {
      sendEmail: async (payload) => { state.calls.emails.push(payload); },
      sendEmailSafe: async (payload) => { state.calls.emails.push(payload); },
    },
    './notifications': {
      createNotification: async (userId, payload) => {
        state.calls.notifications.push({ userId, ...payload });
      },
    },
    './webhookDispatcher': {
      WEBHOOK_EVENTS: { CAMPAIGN_FUNDED: 'campaign.funded', CAMPAIGN_FAILED: 'campaign.failed' },
      emitWebhookEventForUser: async (userId, event, payload) => {
        state.calls.userWebhooks.push({ userId, event, payload });
      },
      emitWebhookEventForCampaign: async (campaignId, event, payload) => {
        state.calls.campaignWebhooks.push({ campaignId, event, payload });
      },
    },
    './stellarService': {
      buildWithdrawalTransaction: async () => 'unsigned-xdr',
    },
    './stellarTransactionService': {
      insertWithdrawalPendingSignatures: async (client, args) => {
        state.pendingSignatures.push(args);
        return 'tx-row';
      },
    },
    './sorobanService': {
      invokeContract: async () => 0,
    },
    './alerting': {
      sendAlert: async (msg, ctx) => { state.calls.alerts.push({ msg, ctx }); },
    },
  });

  const { refreshActiveCampaignStatuses } = proxyquire('./campaignStatusService', {
    '../config/database': db,
    '../config/logger': { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
    './campaignStatusActions': actions,
  });

  return { state, refreshActiveCampaignStatuses };
}

test('cron funded transition sends emails, webhooks, and notifications exactly once across runs', async () => {
  const { state, refreshActiveCampaignStatuses } = buildCronHarness({
    campaigns: [{
      id: 'camp-funded',
      title: 'Funded Campaign',
      status: 'active',
      target_amount: '100',
      raised_amount: '100',
      deadline: '2026-06-01',
      deadlinePassed: false,
      wallet_public_key: 'GPK',
      escrow_contract_id: null,
      creator_id: 'creator-1',
      creator_email: 'creator@test.com',
      creator_name: 'Creator',
      backers: [{ id: 'user-1', email: 'backer@test.com', name: 'Backer' }],
    }],
  });

  const first = await refreshActiveCampaignStatuses();
  const second = await refreshActiveCampaignStatuses();

  assert.equal(first.funded.length, 1);
  assert.equal(second.funded.length, 0);
  assert.equal(second.failed.length, 0);

  assert.equal(state.statusEvents.size, 1);
  assert.equal(state.calls.emails.filter((e) => e.to === 'creator@test.com').length, 1);
  assert.equal(state.calls.emails.filter((e) => e.to === 'backer@test.com').length, 1);
  assert.equal(state.calls.userWebhooks.length, 1);
  assert.equal(state.calls.userWebhooks[0].event, 'campaign.funded');
  assert.equal(state.calls.campaignWebhooks.length, 1);
  assert.equal(state.calls.campaignWebhooks[0].event, 'campaign.funded');
  assert.equal(state.calls.notifications.length, 2);
  assert.equal(state.withdrawalRequests.length, 0);
  assert.equal(state.calls.alerts.length, 0);
});

test('cron failed transition sends emails, webhooks, notifications, and refunds exactly once across runs', async () => {
  const { state, refreshActiveCampaignStatuses } = buildCronHarness({
    campaigns: [{
      id: 'camp-failed',
      title: 'Missed Goal',
      status: 'active',
      target_amount: '100',
      raised_amount: '40',
      deadline: '2026-06-01',
      deadlinePassed: true,
      wallet_public_key: 'GPK',
      escrow_contract_id: null,
      creator_id: 'creator-1',
      creator_email: 'creator@test.com',
      creator_name: 'Creator',
      backers: [
        { id: 'user-1', email: 'backer1@test.com', name: 'Backer 1' },
        { id: 'user-2', email: 'backer2@test.com', name: 'Backer 2' },
      ],
    }],
    contributions: [
      { id: 'contrib-1', campaign_id: 'camp-failed', sender_public_key: 'GSENDER1', amount: '10', asset: 'USDC' },
      { id: 'contrib-2', campaign_id: 'camp-failed', sender_public_key: 'GSENDER2', amount: '30', asset: 'USDC' },
    ],
  });

  const first = await refreshActiveCampaignStatuses();
  const second = await refreshActiveCampaignStatuses();

  assert.equal(first.failed.length, 1);
  assert.equal(second.failed.length, 0);
  assert.equal(second.funded.length, 0);

  assert.equal(state.statusEvents.size, 1);
  assert.equal(state.calls.emails.filter((e) => e.to === 'creator@test.com').length, 1);
  for (const to of ['backer1@test.com', 'backer2@test.com']) {
    const backerEmails = state.calls.emails.filter((e) => e.to === to);
    assert.equal(backerEmails.length, 1);
    assert.match(backerEmails[0].text, /refund=1/);
  }
  assert.equal(state.calls.userWebhooks.length, 1);
  assert.equal(state.calls.userWebhooks[0].event, 'campaign.failed');
  assert.equal(state.calls.campaignWebhooks.length, 1);
  assert.equal(state.calls.campaignWebhooks[0].event, 'campaign.failed');
  assert.equal(state.calls.notifications.length, 3);

  assert.equal(state.withdrawalRequests.length, 2);
  assert.deepEqual(
    state.withdrawalRequests.map((wr) => wr.contribution_id).sort(),
    ['contrib-1', 'contrib-2']
  );
  assert.equal(state.pendingSignatures.length, 2);
  assert.equal(state.calls.alerts.length, 0);
});
