# Ledger monitoring and reconciliation runbook

The backend streams Horizon payments for active and funded campaigns, persists a
cursor only after a payment is indexed, and replays from that cursor after a
restart or stream reconnect. Do not edit `ledger_stream_cursors` manually.

## Check ledger health

`GET /health/ledger` is unauthenticated and reports `streams_open`,
`wallets_polled`, and a `streams` entry per active/funded campaign. Inspect
`stream_state`, `last_stream_message_at`, `last_stream_error`,
`reconnect_attempt`, `last_cursor`, and `cursor_updated_at`:

```sh
curl --fail-with-body --silent --show-error "$API_URL/health/ledger" | jq .
curl --fail-with-body --silent --show-error "$API_URL/health/ledger" |
  jq '.streams[] | select(.campaign_id == env.CAMPAIGN_ID)'
docker compose -f docker-compose.prod.yml logs --since=30m backend
```

### Symptoms and thresholds

- `stream_state` is `not_connected` or `reconnecting`, or
  `last_stream_error` is set: check backend and Horizon connectivity, then
  review backend logs. Streams reconnect with backoff capped at 60 seconds.
- `stale_stream_no_messages_15m` is `true`: a **connected** stream has had no
  message for over 15 minutes. This is a warning, not proof of a fault; an
  idle campaign wallet may simply have no payments. Compare the campaign's
  activity in Horizon before treating silence as an outage. The health checker
  logs this warning every five minutes.
- A payment cannot be indexed after the configured retry attempts: the cursor
  is held at the last successful payment, an alert is sent, and a REST replay
  is scheduled. Resolve the underlying database or Horizon error before
  expecting the cursor to advance.
- Reconciliation runs every 15 minutes by default, checks at most 50 campaigns
  per run, and fully sweeps active/funded campaigns at least every 24 hours.
  Failed campaign checks are retried after 15 minutes. A full batch is logged
  as a warning; review `RECONCILE_BATCH_SIZE` and `RECONCILE_INTERVAL_MS` if
  the backlog persists.

The cursor only moves when a payment is indexed, so an unchanged cursor on a
quiet wallet is not by itself an error.

## Recover stream processing

1. Check `/health/ledger` and backend logs, and confirm Horizon is reachable.
2. If the backend is unhealthy, restore service. With the production Compose
   deployment:

   ```sh
   docker compose -f docker-compose.prod.yml restart backend
   ```

3. On startup/reconnect the monitor REST-replays payments after each stored
   cursor before resuming the stream. Recheck health and application logs; do
   not manually advance or clear a cursor.
4. If a transaction is already present in `stellar_transactions` but its
   contribution row is missing, preview the contribution backfill:

   ```sh
   docker compose -f docker-compose.prod.yml exec backend \
     npm run backfill-contributions -- --dry-run
   ```

   Review the counts, then apply in bounded chunks. Use `--resume` to continue
   an interrupted applied run from its last committed chunk:

   ```sh
   docker compose -f docker-compose.prod.yml exec backend \
     npm run backfill-contributions -- --apply --batch-size=500
   # For an interrupted run, add: --resume
   ```

Backfill restores rows from the existing `stellar_transactions` table; it does
not fetch missing ledger transactions from Horizon.

## Reconcile a campaign

For an admin-confirmed balance discrepancy, use the audited admin endpoint
rather than writing campaign values directly:

```sh
curl --fail-with-body --silent --show-error \
  -X POST "$API_URL/api/admin/campaigns/$CAMPAIGN_ID/reconcile" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

The endpoint requires an authenticated admin. A pending withdrawal causes the
reconciliation to be skipped. If the on-chain balance exceeds the stored
`raised_amount`, the value advances; if it is lower (commonly after a legitimate
withdrawal), the stored value is preserved because `raised_amount` is
cumulative. Check the returned result and audit log before taking further
action.
