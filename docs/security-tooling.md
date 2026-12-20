# Secrets, dependency audits and updates

## Keeping secrets out of git (#557)

`.gitignore` ignores every `.env` file and variant (`.env.local`, `backend/.env.production` and so on), plus `*.pem`, `*.key`, `*.p12` and `*secret*.json`. Only `*.env.example` files are committed, and they contain only the published development values, which `validateEnv()` refuses in production and on mainnet.

Ignore rules don't catch a secret pasted into source code, so scan before you commit.

### Option 1: pre-commit (recommended)

```bash
pipx install pre-commit      # or: brew install pre-commit
pre-commit install           # once per clone
```

[`.pre-commit-config.yaml`](../.pre-commit-config.yaml) runs [gitleaks](https://github.com/gitleaks/gitleaks), `detect-private-key` and a large-file check on every commit.

### Option 2: gitleaks only, no Python

```bash
brew install gitleaks        # or download a release binary
cat > .git/hooks/pre-commit <<'HOOK'
#!/bin/sh
exec gitleaks protect --staged --redact -c .gitleaks.toml
HOOK
chmod +x .git/hooks/pre-commit
```

[`.gitleaks.toml`](../.gitleaks.toml) adds a rule for Stellar secret seeds (`S…`, 56 characters) on top of the gitleaks defaults. It also allows the published development values used in `.env.example` and the tests.

### If a secret was committed

Treat it as leaked even if you remove it in the next commit, because it stays in the git history and in forks.

1. Rotate it first:
   - API keys: `POST /api/api-keys/:id/rotate`, or revoke the key.
   - Stellar seeds: move the funds and replace the account.
   - `JWT_SECRET` and `API_KEY_PEPPER`: rotate them, which signs everyone out or invalidates every API key.
2. Then remove it from the branch. Ask a maintainer before rewriting shared history.

## Dependency audit in CI (#558)

The `dependency-audit` job runs [`.github/scripts/npm-audit.mjs`](../.github/scripts/npm-audit.mjs) for `backend` and `frontend`. It fails on any **high** or **critical** advisory in production dependencies (`npm audit --omit=dev`). Moderate and low advisories are reported but don't fail the build.

To run it locally:

```bash
node .github/scripts/npm-audit.mjs backend
```

### Allowlisting an advisory

When a fix isn't available yet, or the vulnerable code path isn't reachable, add the advisory to [`.github/audit-allowlist.json`](../.github/audit-allowlist.json):

```json
{
  "id": "GHSA-xxxx-xxxx-xxxx",
  "dependency": "some-package",
  "packages": ["backend"],
  "reason": "Only reachable through X, which we don't use; upstream fix tracked in #123.",
  "expires": "2027-03-31"
}
```

- `id`, `reason` and `expires` are required.
- `packages` limits the entry to one workspace.
- After `expires`, the entry stops applying and CI fails again, so every exception gets reviewed.
- The first entries are the advisories that were already on `main` when the job was added. Remove them as Dependabot upgrades land.

## Automated updates (#559)

[`.github/dependabot.yml`](../.github/dependabot.yml) opens update PRs for:

| Ecosystem | Directory | Schedule | Grouping |
|---|---|---|---|
| npm | `/backend` | weekly | minor and patch together; `@stellar/*` together |
| npm | `/frontend` | weekly | minor and patch together; React together; `@stellar/*` together |
| npm | `/`, `/contracts` | monthly | |
| cargo | `/contracts/soroban` | weekly | `soroban-*` together |
| GitHub Actions | `/` | monthly | all together |
| Docker | `/backend`, `/frontend` | monthly | |

- Major versions come as separate PRs, so breaking upgrades get reviewed on their own.
- Security updates don't wait for the schedule. Enable "Dependabot security updates" in the repository settings.
- Review a Stellar SDK bump against the network protocol in use before merging.
