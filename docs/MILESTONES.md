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

Implemented the intake boundary for a dedicated Gmail test mailbox or n8n workflow: a service-authenticated normalized-event endpoint, strict input contract, database-level Gmail message-ID deduplication, and transactional creation of the support case, message, audit event, and durable `email.analysis.requested` outbox event.

The remaining work is outbox dispatch/analysis-worker processing, schema-validated AI extraction, and manual-review routing. No Gmail OAuth credential has been configured, no LLM is invoked, and payment execution remains disabled.
