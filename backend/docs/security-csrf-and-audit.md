# CSRF defenses and security audit trails

This page records the CSRF review for cookie-based auth (#552), the origin
rules for cookie-authenticated routes (#553), and the two audit trails admins
use in investigations: login lockouts (#551) and API key usage (#554).

## CSRF review (#552)

### What a CSRF attack would need

The browser session is two cookies set by `routes/auth.js`:

| Cookie | Purpose | Attributes |
|---|---|---|
| `cp_token` | Access JWT | `HttpOnly`, `SameSite=Strict`, `Secure` in production |
| `cp_refresh_token` (dev) / `__Host-cp_refresh` (production) | Refresh token | `HttpOnly`, `SameSite=Strict`, `Secure` in production, `Path=/`, host-only |

`middleware/auth.js` accepts the access JWT from the cookie when there is no
`Authorization` header, so a forged cross-site request could only act as the
user if the browser attached `cp_token` to it.

### Layers in place

1. **`SameSite=Strict` on both cookies.** Browsers do not attach them to any
   request started from another site, including top-level navigations and
   form posts. This is the primary defense.
2. **`__Host-` refresh cookie in production.** It cannot be set or
   overwritten by a sibling subdomain (cookie tossing), so a compromised
   `*.example` host cannot plant a session.
3. **CORS allowlist with credentials** (`index.js`). Only `FRONTEND_URLS`
   origins can read responses to credentialed requests.
4. **`originCheck`** on all of `/api`. Rejects unsafe methods with
   `Sec-Fetch-Site: cross-site` and any request whose `Origin` is not in
   `FRONTEND_URLS`. Requests with no `Origin` pass, so server-to-server
   clients keep working.
5. **`cookieOriginCheck`** on all of `/api` (new, #553, below). Closes the
   gap in (4) for browser sessions: a cookie-authenticated unsafe request
   must carry an allowlisted `Origin`, or `Referer` when `Origin` is absent.
6. **No state changes on safe methods.** No `GET` route writes to the
   database, so `SameSite` and the origin checks (which skip GET, HEAD and
   OPTIONS) do not leave a write path open.

### Why there is no synchronizer CSRF token

With `SameSite=Strict` cookies plus a required, allowlisted `Origin` on every
cookie-authenticated write, a token would add frontend and API changes
without closing a remaining path. OWASP lists `SameSite` cookies together
with standard-header (`Origin`/`Referer`) verification as an accepted
defense. Revisit this decision if any of the following changes:

- either session cookie moves to `SameSite=Lax` or `None` (for example, to
  support an embedded or cross-site frontend);
- a `GET` route starts changing state;
- `FRONTEND_URLS` grows to include origins not under the project's control.

## Origin checks on cookie-authenticated routes (#553)

`middleware/originCheck.js#cookieOriginCheck` is mounted in `index.js`
directly after `originCheck`, before every `/api` router, so it applies the
same way to every route instead of per router. It acts only when **all** of
the following hold:

- the method is not `GET`, `HEAD` or `OPTIONS`;
- there is no `Authorization` header (bearer JWTs and API keys take
  precedence over cookies and are not ambient credentials);
- the request carries a non-empty `cp_token`, `cp_refresh_token` or
  `__Host-cp_refresh` cookie.

Such a request must send an `Origin` in `FRONTEND_URLS` (or, without `Origin`,
a `Referer` whose origin is in `FRONTEND_URLS`). Otherwise it gets
`403 Origin header required for cookie-authenticated requests` or
`403 Cross-site request blocked`. That covers `/api/auth/refresh` and
`/api/auth/logout`, which authenticate with the refresh cookie alone.

Unaffected: login and registration (no session cookie yet), API-key and
bearer clients, HMAC-signed webhooks, and all safe methods. Scripts that
replay browser cookies must send a matching `Origin` header.

## Login lockout observability (#551)

`services/loginLockout.js` already writes every attempt, lockout and blocked
attempt to `auth_events`. Admins can now see and act on it:

| Endpoint | What it does |
|---|---|
| `GET /api/admin/security/lockouts` | Emails locked right now, with `locked_until`, `lock_level`, `retry_after_seconds` and the account's `user_id` when one exists. |
| `GET /api/admin/security/auth-events?event_type=&email=&limit=&before_id=` | The login audit trail, newest first, keyset-paginated (`pagination.next_before_id`). |
| `POST /api/admin/security/lockouts/unlock` `{ "email", "note"? }` | Clears an active lock (failure count and lock level reset). `404` if the email is not locked. |

An unlock writes a `login_unlocked` row to `auth_events` with
`details.unlockedBy` (the admin's id) and the optional note, logs a
`security_alert: account login unlocked by admin` warning, and, when the email
belongs to an account, writes an `unlock_login` row to `admin_actions`, so it
appears in `GET /api/admin/audit-log` with the admin's IP, user agent and
request id.

**Safe metadata:** event IPs are returned as a network prefix (IPv4 `/24`,
IPv6 `/48`), and `details` is limited to known keys (`reason`,
`retryAfterSeconds`, `attempts`, `failedCount`, `lockMinutes`, `lockLevel`,
`unlockedBy`, `note`). Passwords and tokens are never written to
`auth_events`.

## API key usage audit (#554)

Every request authenticated with an API key writes one row to
`api_key_usage_events` (migration `20261220120000_api_key_usage_events.sql`):

| Column | Value |
|---|---|
| `api_key_id`, `user_id` | The key and its owner (`NULL` for unknown keys) |
| `key_prefix` | First 16 characters of the presented key, only for `invalid_key` rows. Never the full key or its hash |
| `endpoint_class` | `read`, `write`, `withdrawals` or `developer`, matching the scope rules in `assertApiKeyScopes`. Paths and ids are not stored |
| `method` | HTTP method |
| `outcome` | `allowed`, `scope_denied` (403 for a missing scope) or `invalid_key` (unknown or revoked key, 401) |
| `ip_prefix` | Client IP as `/24` (IPv4) or `/48` (IPv6) |
| `user_agent` | Control characters removed, cut to 200 characters |
| `request_id` | Correlates with application logs |

Recording is best effort and not awaited: a failed insert is logged and never
fails or slows the request. `scope_denied` and `invalid_key` also log a
`security_alert: api key request rejected` warning.

Read it with:

- `GET /api/api-keys/:id/usage?outcome=&limit=&before_id=`: the key's owner
  (`404` for keys they do not own);
- `GET /api/admin/security/api-keys/:id/usage?outcome=&limit=&before_id=`:
  admins, for any key.

Rows are deleted with their key or user (`ON DELETE CASCADE`).
