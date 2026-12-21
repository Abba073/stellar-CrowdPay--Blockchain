/**
 * Unauthenticated platform endpoints: `GET /api/config` and `GET /api/stats`.
 *
 * Both are read by the landing page before anyone signs in, so they return a
 * fixed allow-list of fields and nothing that identifies a user or campaign.
 * Moved out of index.js so they can be tested without booting the whole app.
 */
const router = require('express').Router();
const db = require('../config/database');
const logger = require('../config/logger');
const cache = require('../utils/cache');
const { getPlatformFeeBps } = require('../utils/amounts');
const { fetchPublicStats } = require('../services/publicStats');
const { sendErrorResponse } = require('../middleware/errorHandler');

/** Cache key for the stats payload; ledgerMonitor busts the `stats:` prefix. */
const STATS_CACHE_KEY = 'stats:public';
const STATS_TTL_MS = 60_000;

router.get('/config', (_req, res) => {
  res.json({ platform_fee_bps: getPlatformFeeBps() });
});

// Public platform stats, used on the hero / landing section.
// Cached for 60 s; invalidated by ledgerMonitor after each indexed contribution.
router.get('/stats', async (_req, res) => {
  const cached = cache.get(STATS_CACHE_KEY);
  if (cached) return res.json(cached);

  try {
    // #394: one documented predicate for all three counters.
    const payload = await fetchPublicStats(db);
    cache.set(STATS_CACHE_KEY, payload, STATS_TTL_MS);
    res.json(payload);
  } catch (err) {
    logger.error('Failed to fetch public stats', { error: err.message });
    sendErrorResponse(res, 500, 'Failed to fetch stats');
  }
});

module.exports = router;
module.exports.STATS_CACHE_KEY = STATS_CACHE_KEY;
module.exports.STATS_TTL_MS = STATS_TTL_MS;
