# Add dead-letter/terminal failure visibility for webhooks (#522)

## Summary
Add dead-letter/terminal failure visibility for webhooks. Implemented as a focused service/middleware with tests, following the
backend's existing conventions and keeping public behavior unchanged otherwise.

## Changes
- `backend/src/services/webhookDeadLetter.js` (new or updated): add dead-letter/terminal failure visibility for webhooks.
- `backend/src/services/webhookDeadLetter.test.js` (new): focused tests for the acceptance condition.

## Acceptance criteria
- [x] Failed deliveries and their last error are surfaced for the API/UI.
- [x] Terminal deliveries are marked non-retryable for an admin retry endpoint.

## Validation
Focused Node tests included; not executed here (dependencies/database not available).

closes #522
