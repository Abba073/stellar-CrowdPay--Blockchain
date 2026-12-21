# Dependency Vulnerability Scanning Policy

This document defines what the **Security** workflow (`.github/workflows/security.yml`) checks, what blocks a merge, and how to triage findings.

## What is scanned

| Scope | Tool | Blocking? |
|---|---|---|
| Root, `backend/`, `frontend/` (`package-lock.json`) | `npm audit` | Production deps: **yes**, high and critical. Full tree (incl. dev deps): report only, moderate and above. |
| `contracts/soroban/` (`Cargo.lock`) | `cargo audit` | **Yes** for any vulnerability advisory. Unmaintained / unsound / yanked warnings: report only. |

Scans run on pull requests and pushes to `main`, and weekly (Monday 06:00 UTC) so that new advisories against unchanged lockfiles are still surfaced.

## Severity rules

- **Critical / high, production dependency:** must be fixed or triaged before merge. The PR gate fails until resolved.
- **Moderate / low, production dependency:** fix in the normal flow; not a merge blocker.
- **Dev-only dependency:** not a merge blocker. Fix when convenient, as long as it does not affect the build output or CI runner.
- **Cargo unmaintained / unsound / yanked warnings:** track; replace the crate when a maintained alternative is available.

## Triage process

When the scan fails or reports a new advisory:

1. **Identify the advisory.** Note the package, installed version, advisory ID (GHSA-… / RUSTSEC-…), and the dependency path (`npm ls <pkg>` or `cargo tree -i <pkg>`).
2. **Check for a fix.** Run `npm audit fix` (or bump the direct dependency that pulls it in) for npm, or `cargo update -p <pkg>` for Cargo. Re-run the scan.
3. **Assess reachability.** Decide whether the vulnerable code path is used by CrowdPay at runtime. A vulnerable function in a dev tool or an unused code path is a lower priority, but still needs a documented decision.
4. **Choose one outcome:**
   - **Fixed:** the dependency was upgraded. No exception needed.
   - **Not fixable yet:** no patched version exists or the upgrade breaks something. Record an exception (below) with an expiry date.
   - **Not applicable:** the code path is not reachable. Record an exception with the reasoning.
5. **Link the work.** Reference the GitHub issue for the fix or the exception in the PR description.

## Recording an exception

Exceptions must include: advisory ID, package, reason, owner, and an expiry date. Exceptions expire at most 90 days after they are recorded; renew them only with a fresh assessment.

- **Cargo:** add the advisory to `contracts/soroban/.cargo/audit.toml` under `[advisories] ignore = [...]`, with a comment giving the reason, owner, and expiry. `cargo audit` reads this file automatically.
- **npm:** `npm audit` has no ignore list. Record the exception in the table below, and a maintainer must adjust the blocking step in `security.yml` (for example, by excluding the package with an override or by pinning the step to a narrower scope) in the same PR. Do not disable the gate globally.

### Active exceptions

| Advisory | Package | Scope | Reason | Owner | Expires |
|---|---|---|---|---|---|
| _None_ | | | | | |

## Running the scans locally

```bash
# npm (repeat for backend/ and frontend/)
cd backend && npm audit --omit=dev --audit-level=high

# Cargo
cargo install cargo-audit --locked
cd contracts/soroban && cargo audit
```

## Related

- Workflow: `.github/workflows/security.yml`
