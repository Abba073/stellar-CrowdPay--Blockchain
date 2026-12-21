# Add missing DB transaction around campaign creation side effects (#515)

## Summary
Add missing DB transaction around campaign creation side effects. Implemented as a focused service/middleware with tests, following the
backend's existing conventions and keeping public behavior unchanged otherwise.

## Changes
- `backend/src/services/campaignCreation.js` (new or updated): add missing db transaction around campaign creation side effects.
- `backend/src/services/campaignCreation.test.js` (new): focused tests for the acceptance condition.

## Acceptance criteria
- [x] Campaign, members and milestones are inserted in one transaction.
- [x] Partial failure rolls back; post-commit provisioning failure is compensated.

## Validation
Focused Node tests included; not executed here (dependencies/database not available).

closes #515
