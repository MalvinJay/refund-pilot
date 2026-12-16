# RefundPilot

AI-powered customer support and refund automation.

RefundPilot receives customer refund requests, extracts intent, retrieves verified customer and transaction data, evaluates deterministic refund policies, obtains human approval, executes authorized refunds through a payment provider, and records the complete outcome.

## Product principle

**Automate investigation and coordination. Keep financial authorization controlled, auditable, and safe.**

## Repository documentation

- [`docs/PRD.md`](docs/PRD.md) — product scope, actors, workflows, requirements, acceptance criteria, and release plan.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — system architecture, boundaries, data model, API contracts, security, reliability, and deployment.
- [`docs/ADRs.md`](docs/ADRs.md) — initial architecture decision records.
- [`CODEX.md`](CODEX.md) — instructions and working agreements for Codex.

## Initial technology direction

- Frontend: React + TypeScript + Material UI
- Backend: Node.js + TypeScript + Express, modular monolith
- Workflow orchestration: n8n
- AI: OpenAI API with schema-constrained outputs
- Persistence: PostgreSQL + Prisma
- Jobs: Redis + BullMQ
- Email: Gmail API
- Payments: provider adapter; Paystack is the initial candidate, subject to a capability and sandbox validation spike
- Runtime: Docker; AWS deployment target
- Tests: unit, integration, contract, end-to-end

## Getting started

The platform and refund-domain foundations are implemented. Phase 2 email intake has started with a service-authenticated, normalized Gmail-event endpoint. Payment execution remains intentionally disabled until the provider capability spike and sandbox validation are complete.

Next implementation milestone:

1. Connect a dedicated Gmail test mailbox or n8n workflow to `POST /api/v1/integrations/gmail/events` using `INTEGRATION_API_KEY` (32+ characters; do not commit it).
2. Dispatch the durable `email.analysis.requested` outbox event to the analysis worker.
3. Add schema-validated AI extraction with a manual-review fallback.
4. Keep all payment execution disabled pending Paystack sandbox validation.

## Status

**Stage:** Email intake in progress  
**Release target:** MVP  
**Status:** Milestones 1 and 2 complete; normalized Gmail intake and idempotent persistence implemented
