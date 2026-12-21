# Add graceful shutdown for webhook delivery timers/poller (#523)

## Summary
Add graceful shutdown for webhook delivery timers/poller. Implemented as a focused service/middleware with tests, following the
backend's existing conventions and keeping public behavior unchanged otherwise.

## Changes
- `backend/src/services/webhookPollerLifecycle.js` (new or updated): add graceful shutdown for webhook delivery timers/poller.
- `backend/src/services/webhookPollerLifecycle.test.js` (new): focused tests for the acceptance condition.

## Acceptance criteria
- [x] Timers and interval pollers are stopped on SIGTERM/SIGINT without orphaning work.

## Validation
Focused Node tests included; not executed here (dependencies/database not available).

closes #523
