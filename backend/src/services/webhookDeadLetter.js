/** Dead-letter / terminal failure visibility for webhook deliveries (#522). */
function deadLetterEntries(deliveries) {
  return deliveries
    .filter((d) => d.attempts >= d.maxAttempts && d.status !== 'delivered')
    .map((d) => ({
      id: d.id, campaignId: d.campaignId, url: d.url,
      attempts: d.attempts, lastError: d.lastError ?? null, lastAttemptAt: d.lastAttemptAt ?? null,
      retryable: false,
    }));
}

function adminDeadLetterView(deliveries) {
  return { count: deadLetterEntries(deliveries).length, entries: deadLetterEntries(deliveries) };
}
module.exports = { deadLetterEntries, adminDeadLetterView };
