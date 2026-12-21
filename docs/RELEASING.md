# Releasing CrowdPay

This document defines how CrowdPay is versioned, how changes are recorded in
[CHANGELOG.md](../CHANGELOG.md), and the checklist for shipping to testnet and mainnet.

---

## Versioning

CrowdPay follows [Semantic Versioning](https://semver.org/) `MAJOR.MINOR.PATCH`, applied to the
public surface: the HTTP API (`/api/...`), the database schema as seen by operators, the Soroban
contracts, and the environment variables in `backend/.env.example`.

| Bump | When |
|---|---|
| **MAJOR** | Breaking API change, removed/renamed env var, a migration that cannot be rolled forward on existing data, or a contract redeploy that orphans live campaigns |
| **MINOR** | Backwards-compatible feature, new endpoint, new optional env var, additive migration |
| **PATCH** | Bug fix, security fix, docs, or internal refactor with no change to behaviour or operator config |

Rules:

- `backend/package.json` and `frontend/package.json` carry the version. Bump both together.
- Pre-release tags for testnet builds use the `-rc.N` suffix (e.g. `1.2.0-rc.1`). A version tagged
  `-rc` is never deployed to mainnet.
- Mainnet releases are tagged `vX.Y.Z` on the commit that was deployed. Tags are never moved or reused.
- Versions below `1.0.0` are not used; the project starts at `1.0.0`.

---

## Changelog Entries

Every PR that changes behaviour, config, schema, or contracts adds an entry under
`## [Unreleased]` in `CHANGELOG.md`, in the matching subsection:

- **Added** / **Changed** / **Fixed**: user- or operator-visible behaviour, one line each, ending with `(#<PR>)`
- **Migrations**: each new file in `backend/db/migrations/` with a one-line note on what it does and
  whether it is safe to run on a live database (`online-safe` or `requires downtime`)
- **Network**: any change to Stellar network settings, USDC issuer, Horizon URL, contract IDs, or
  fee/limit defaults, with the testnet and mainnet values side by side

Internal-only refactors and test-only changes can be omitted.

At release time, rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD` and add a fresh empty
`## [Unreleased]` above it.

---

## Migration Notes

Database migrations run through `backend/db/migrate.js` (`npm run migrate`). Each migration file is
applied once, in filename order. Migration files are never edited or renamed after merge
(see [CONTRIBUTING.md](../CONTRIBUTING.md)).

For every release that includes a migration, the changelog entry must state:

1. The migration file name(s)
2. Whether it locks a table for a noticeable time (large `ALTER TABLE`, index build without `CONCURRENTLY`)
3. Whether it is backwards-compatible with the previous app version, so a rolling deploy works
4. The rollback path. Migrations are forward-only; rollback means shipping a fix-forward migration or
   restoring from backup

Deploy order for a release with migrations: **migrate first, then roll out the backend**, so the new
code never runs against an old schema. Migrations must therefore be backwards-compatible with the
version still serving traffic.

---

## Network Changes: Testnet vs Mainnet

`STELLAR_NETWORK` selects the network (`testnet` or `mainnet`). Any change that depends on the network
must be checked on both before tagging:

- `STELLAR_HORIZON_URL`
- USDC issuer (differs per network; see `backend/.env.example`)
- Platform account and co-signer keys. These are per-environment secrets and are never committed
- Contract IDs under `contracts/`
- `KYC_REQUIRED_FOR_CAMPAIGNS`: mainnet must not set this to `false`

Mainnet configuration is validated at startup when `NODE_ENV=production` or `STELLAR_NETWORK=mainnet`
(`backend/src/config/env.js`). A release that adds a required env var must document it in the
**Network** section of the changelog and in `backend/.env.example`.

---

## Release Checklist

### Testnet release (`-rc.N`)

- [ ] All PRs in the release are merged to `main` and CI is green
- [ ] `npm test` passes in `backend/` and `frontend/`
- [ ] `CHANGELOG.md`: `[Unreleased]` entries are complete, including the **Migrations** and **Network** sections
- [ ] Version bumped in `backend/package.json` and `frontend/package.json` to the `-rc.N` value
- [ ] New migrations reviewed against the migration notes above
- [ ] Deployed to testnet; `npm run migrate` completed without error
- [ ] Smoke test: sign up, create a campaign, contribute with a testnet wallet, and confirm the
      withdrawal path
- [ ] Tag `vX.Y.Z-rc.N` created on the deployed commit

### Mainnet release (`vX.Y.Z`)

- [ ] A testnet `-rc` build for this exact commit has passed the testnet checklist
- [ ] Changelog section renamed to `## [X.Y.Z] - YYYY-MM-DD`, with a new empty `[Unreleased]` above it
- [ ] Version in both `package.json` files is `X.Y.Z` (no `-rc` suffix)
- [ ] Mainnet env vars checked against `backend/.env.example`: `STELLAR_NETWORK=mainnet`, mainnet
      Horizon URL, mainnet USDC issuer, `NODE_ENV=production`
- [ ] Database backup taken before running migrations
- [ ] Migrations run first; their lock and compatibility notes were reviewed
- [ ] Backend rolled out, then frontend
- [ ] Post-deploy check: `GET /health` responds, one contribution flow completes end to end
- [ ] Tag `vX.Y.Z` created on the deployed commit and pushed
- [ ] GitHub release created with the changelog section as the body
- [ ] Deploy status confirmed in the Slack notification from `.github/workflows/deploy.yml`

### Rollback

- [ ] Redeploy the previous image tag (`vX.Y.Z-1`) for the backend and frontend
- [ ] Do not roll back migrations. Fix forward, or restore from the pre-release backup if data is damaged
- [ ] Record the rollback in `CHANGELOG.md` under the next version's **Fixed** section
