# Deployment and demo readiness

## Environment matrix

| Concern                             | Local / demo                 | Production                                     |
| ----------------------------------- | ---------------------------- | ---------------------------------------------- |
| `NODE_ENV`                          | `development`                | `production`                                   |
| Database                            | Docker Compose `refundpilot` | Managed PostgreSQL                             |
| Redis                               | Docker Compose               | Managed Redis                                  |
| `DASHBOARD_ORIGINS`                 | `http://localhost:5173`      | Exact dashboard origin(s); required            |
| Paystack key                        | `sk_test_…`                  | `sk_live_…` only after gates                   |
| `PAYSTACK_REFUND_EXECUTION_ENABLED` | `true` for sandbox demos     | `false` until signed off                       |
| Secrets                             | Local ignored `.env`         | Secret manager / host env                      |
| CORS / TLS                          | Dev defaults                 | Terminate TLS at load balancer; locked origins |

Copy from `.env.example`. Do not commit real secrets.

## Pre-live checklist

1. Merchant production Paystack account, currency, and channels confirmed.
2. `DASHBOARD_ORIGINS` set to real dashboard origin(s).
3. Staff Google OIDC client restricted; only provisioned users can sign in.
4. Refund-approver role limited to named operators; temporary `ALLOW_*` flags removed after setup.
5. Gmail Pub/Sub audience and service account match the push endpoint.
6. HubSpot pipeline/stage IDs match the Support Pipeline (or sync disabled).
7. `PAYSTACK_REFUND_EXECUTION_ENABLED=false` until sandbox acceptance is signed.
8. Webhook URL registered; signature verified with a test event.
9. `/api/v1/health/live` and `/api/v1/health/ready` probed by the orchestrator.
10. Ops snapshot alerts reviewed (`GET /api/v1/ops/snapshot` as staff).
11. Runbooks for `NEEDS_ATTENTION`, unknown notifications, and webhook rejects are socialized.
12. Retention/deletion policy for email bodies still open in the PRD — document interim handling.

## Local demo path

1. Start Postgres/Redis: `docker compose up -d`
2. Install and migrate: `pnpm install && pnpm db:generate && pnpm db:migrate`
3. Configure `.env` from `.env.example` (test Paystack key, staff client, Gmail if demonstrating intake).
4. Optional sample data: `$env:ALLOW_DEV_SEED='true'; pnpm --filter @refund-pilot/api seed:dev`
5. Provision an approver: `$env:ALLOW_STAFF_PROVISIONING='true'; pnpm --filter @refund-pilot/api provision:staff`
6. Run API and dashboard; sign in with the provisioned Google account.
7. For sandbox refunds, set `PAYSTACK_REFUND_EXECUTION_ENABLED=true` with an `sk_test_` key only.
8. Walk: inbound email or seeded case → investigation → identity attestation → approve → worker/webhook → customer notification.
9. Show ops snapshot and case audit timeline; keep live execution disabled when switching to production credentials.

## Verification commands

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

## Residual non-code gates

- AWS (or other) hosting topology, secret manager, and centralized log/metrics backends.
- Email retention / deletion policy (PRD open question).
- Currency and channel confirmation on the merchant’s production Paystack account.
