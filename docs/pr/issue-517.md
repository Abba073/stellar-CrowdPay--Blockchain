# Add admin retry for failed Soroban contract provisioning (#517)

## Summary
Add admin retry for failed Soroban contract provisioning. Implemented as a focused service/middleware with tests, following the
backend's existing conventions and keeping public behavior unchanged otherwise.

## Changes
- `backend/src/services/retrySorobanProvisioning.js` (new or updated): add admin retry for failed soroban contract provisioning.
- `backend/src/services/retrySorobanProvisioning.test.js` (new): focused tests for the acceptance condition.

## Acceptance criteria
- [x] Re-provision allowed only when status=failed and no valid contract IDs exist.

## Validation
Focused Node tests included; not executed here (dependencies/database not available).

closes #517
