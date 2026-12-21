# Production environment and secrets checklist

Set `NODE_ENV=production` and deliberately select the matching Stellar network.
The backend validates required values at startup and rejects published
development secrets in production or on mainnet. Store secret values in the
deployment secret manager; do not commit `backend/.env`.

## Required configuration

Set these backend variables to production values:

- `DATABASE_URL`
- `JWT_SECRET` and `API_KEY_PEPPER` — generate strong, distinct values.
- `PLATFORM_SECRET_KEY` — the production platform signer secret; never use the
  example/testnet key.
- `PLATFORM_APPROVER_USER_ID` — the designated account allowed to co-sign
  withdrawals. Leaving it unset permits any authenticated user to approve.
- `STELLAR_NETWORK`, `STELLAR_HORIZON_URL`, and `USDC_ISSUER` — all for the
  same intended network.
- `WALLET_SECRET_PROVIDER=aws-kms`, `AWS_REGION`,
  `WALLET_SECRET_KMS_KEY_ID`, `AWS_ACCESS_KEY_ID`, and
  `AWS_SECRET_ACCESS_KEY`. Set `AWS_SESSION_TOKEN` when using temporary
  credentials.

Production wallet-secret encryption requires AWS KMS. Do not configure
`WALLET_SECRET_PROVIDER=local` or `WALLET_SECRET_LOCAL_KEK` in production.
The application fails startup if the KMS provider, region, key ID, or AWS
credentials are missing. Grant the credential identity only the KMS permissions
needed for the configured key.

If object storage is enabled, configure both `STORAGE_BUCKET` and
`STORAGE_ENDPOINT` (and the corresponding storage credentials). Configure email
delivery if production email is required. Set `SENTRY_DSN` to enable Sentry;
without it, error tracking is disabled. Choose a production-appropriate
`SENTRY_TRACES_SAMPLE_RATE`.

## Network and browser security

- Serve the public application and API over HTTPS using a TLS-terminating
  ingress or reverse proxy. Keep the backend service private; the production
  Compose file exposes the frontend, not the backend port.
- Set `FRONTEND_URLS` to the exact comma-separated HTTPS origins allowed to
  make credentialed browser requests. Do not use a wildcard origin. Set
  `FRONTEND_URL` to the canonical frontend origin for generated links.
- Configure `TRUST_PROXY` to the actual number or address of trusted proxy
  hops. The default assumes one proxy; do not trust untrusted client-supplied
  forwarding headers.
- Verify the selected `STELLAR_HORIZON_URL`, issuer, and platform signer belong
  to the intended network before accepting traffic.

## Rotate legacy wallet secrets

`rotate-wallet-secrets` encrypts legacy plaintext wallet secrets with the
configured provider, verifies each ciphertext before writing, and records
previous values in `wallet_secret_backups`. Backups may contain plaintext.
Preview first, then apply and retain the reported run ID until the deployment
has been verified:

```sh
docker compose -f docker-compose.prod.yml exec backend \
  npm run rotate-wallet-secrets -- --dry-run
docker compose -f docker-compose.prod.yml exec backend \
  npm run rotate-wallet-secrets -- --batch-size=100
```

After confirming wallet operations still work, purge that run's backup rows:

```sh
docker compose -f docker-compose.prod.yml exec backend \
  npm run rotate-wallet-secrets -- --purge-backup=RUN_ID
```

To restore the pre-rotation values before purging, use
`npm run rotate-wallet-secrets -- --restore=RUN_ID`. Treat run IDs and backup
access as sensitive, and do not purge backups until verification is complete.
