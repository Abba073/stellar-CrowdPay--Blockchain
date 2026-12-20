const { sendErrorResponse } = require('./errorHandler');
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Normalize an origin to a canonical `scheme://host[:port]` string.
 *
 * Lowercases scheme and host, omits default ports (80 for http, 443 for
 * https), and drops any path/query/fragment. Returns null when the value
 * cannot be parsed as an absolute URL.
 */
function normalizeOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!url.protocol || !url.hostname) return null;
  return url.origin;
}

/**
 * Return the set of allowed origins, normalized to `scheme://host[:port]`.
 *
 * FRONTEND_URLS is a comma-separated list of allowed origins (preferred).
 * For backward-compatibility, FRONTEND_URL (single value) is used when
 * FRONTEND_URLS is not set. Falls back to http://localhost:5173.
 *
 * Entries that cannot be parsed are ignored.
 */
function getAllowedOrigins() {
  const raw = process.env.FRONTEND_URLS || process.env.FRONTEND_URL || 'http://localhost:5173';
  const origins = new Set();
  for (const entry of raw.split(',')) {
    const normalized = normalizeOrigin(entry.trim());
    if (normalized) origins.add(normalized);
  }
  return origins;
}

// Rejects cross-site state-changing requests. Non-browser clients (API keys,
// HMAC-signed webhooks) send neither Sec-Fetch-Site nor Origin and pass through.
//
// Sec-Fetch-Site is only used to reject explicit cross-site requests; it never
// authorizes a request on its own. Whenever an Origin header is present it is
// validated against the configured allowlist (full scheme://host[:port]).
function originCheck(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();

  const fetchSite = req.get('sec-fetch-site');
  if (fetchSite && fetchSite.toLowerCase() === 'cross-site') {
    return sendErrorResponse(res, 403, 'Cross-site request blocked');
  }

  const origin = req.get('origin');
  if (!origin) return next();

  const normalizedOrigin = normalizeOrigin(origin);
  if (!normalizedOrigin) {
    return sendErrorResponse(res, 403, 'Cross-site request blocked');
  }

  const allowedOrigins = getAllowedOrigins();
  if (allowedOrigins.has(normalizedOrigin)) return next();

  return sendErrorResponse(res, 403, 'Cross-site request blocked');
}

// Cookies that authenticate a browser session (routes/auth.js). The refresh
// cookie is __Host- prefixed in production.
const SESSION_COOKIES = ['cp_token', 'cp_refresh_token', '__Host-cp_refresh'];

/**
 * Whether the request relies on a session cookie for authentication: it
 * carries one of the session cookies and no Authorization header (a bearer
 * token or API key takes precedence over cookies in middleware/auth.js).
 */
function usesSessionCookie(req) {
  if (req.get('authorization')) return false;
  const cookies = req.cookies || {};
  return SESSION_COOKIES.some((name) => Boolean(cookies[name]));
}

/** Origin of the Referer header, used only when Origin is absent. */
function refererOrigin(req) {
  const referer = req.get('referer');
  return referer ? normalizeOrigin(referer) : null;
}

/**
 * Strict origin check for cookie-authenticated, state-changing requests (#552,
 * #553). `originCheck` lets requests with no Origin through so that
 * non-browser clients keep working, but a request that authenticates with a
 * session cookie is by definition a browser session, and every current
 * browser sends Origin (or at least Referer) on non-GET requests. Such a
 * request must therefore prove it comes from an allowlisted frontend origin;
 * a missing or foreign origin is rejected with 403.
 *
 * Bearer-token and API-key requests are not affected.
 */
function cookieOriginCheck(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  if (!usesSessionCookie(req)) return next();

  const origin = req.get('origin');
  const candidate = origin ? normalizeOrigin(origin) : refererOrigin(req);
  if (!candidate) {
    return sendErrorResponse(res, 403, 'Origin header required for cookie-authenticated requests');
  }
  if (getAllowedOrigins().has(candidate)) return next();
  return sendErrorResponse(res, 403, 'Cross-site request blocked');
}

module.exports = { originCheck, cookieOriginCheck, usesSessionCookie, getAllowedOrigins, SESSION_COOKIES };
