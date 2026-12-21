# Add caching strategy for campaign list/detail public responses (#526)

## Summary
Add caching strategy for campaign list/detail public responses. Implemented as a focused service/middleware with tests, following the
backend's existing conventions and keeping public behavior unchanged otherwise.

## Changes
- `backend/src/services/campaignCache.js` (new or updated): add caching strategy for campaign list/detail public responses.
- `backend/src/services/campaignCache.test.js` (new): focused tests for the acceptance condition.

## Acceptance criteria
- [x] Safe public caching with ETag and invalidation tags for list/detail updates.

## Validation
Focused Node tests included; not executed here (dependencies/database not available).

closes #526
