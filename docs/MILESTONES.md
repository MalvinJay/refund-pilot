# Implementation milestones

## Milestone 1 — Platform foundation

**Status:** Complete (2026-12-16)

Delivered the pnpm TypeScript monorepo, Docker Compose PostgreSQL and Redis services, Prisma boundary, BullMQ foundation, Express health endpoints, MUI dashboard shell, and GitHub Actions CI.

Verification commands:

```sh
pnpm install
pnpm db:generate
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

## Milestone 2 — Refund domain foundation

**Status:** Complete (2026-12-16)

Delivered the PostgreSQL domain model and migration for staff, customers, transactions, cases, versioned policies, evaluations, approvals, refund operations, audit events, and durable outbox events. Added deterministic policy evaluation, enforced case-state transitions, optimistic-concurrency persistence guards, explicit refund-approver authorization, and unit tests for critical safety paths.

The `20261216184322_milestone_2_domain_foundation` migration has been applied to the local `refundpilot` database. A payment adapter remains out of scope until Paystack sandbox validation is complete.

## Milestone 3 — Email and AI intake

**Status:** In progress (2026-12-16)

Implemented direct Gmail intake with Google OAuth refresh credentials, Gmail watch/push notifications through Google Cloud Pub/Sub, verified Pub/Sub OIDC identity, history-based message synchronization, database-level Gmail message-ID deduplication, and transactional case/message/audit/outbox creation. n8n is not used.

Implemented outbox dispatch and an idempotent analysis worker, OpenAI structured extraction, and safe manual-review routing. The final environment step is to configure the dedicated test mailbox credentials, Pub/Sub topic/subscription, and OpenAI API key. Payment execution remains disabled.
