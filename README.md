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

The platform and refund-domain foundations are implemented. Email intake is direct Gmail API + Google Cloud Pub/Sub; n8n is not part of the runtime path. Payment execution remains intentionally disabled until the provider capability spike and sandbox validation are complete.

Next setup steps:

1. Configure the dedicated Gmail test mailbox, Google OAuth refresh token, and Google Cloud Pub/Sub values listed in `.env.example`.
2. Create the `refundpilot-gmail` Pub/Sub topic and push subscription to `POST /api/v1/integrations/gmail/push`; configure an OIDC service account identity for the subscription.
3. Grant `gmail-api-push@system.gserviceaccount.com` publisher permission on that topic, then start the API to create and renew the Gmail watch.
4. Configure `OPENAI_API_KEY` to enable schema-constrained extraction. Missing, invalid, ambiguous, or low-confidence analysis is routed to manual review.
5. Configure a separate Google Identity Services web client in `STAFF_GOOGLE_CLIENT_ID`; add the dashboard origin to its authorized JavaScript origins. Provision staff in the `User` table with explicit roles. The dashboard API fails closed until this is configured.
6. Keep all payment execution disabled pending Paystack sandbox validation.

## Status

**Stage:** Phase 6 hardening in progress — security, failure-injection, ops snapshot/runbooks, deployment checklist; live Paystack execution still off
**Release target:** MVP  
**Status:** Phases 1–5 deliver intake, investigation, human approval, durable Paystack refund/reconciliation, customer outcome emails, internal case history, and one-way HubSpot Support Pipeline ticket sync. Gmail delivery is staff-triggered; ambiguous sends are not retried automatically. HubSpot receives concise case summaries and outcomes only, and RefundPilot remains authoritative. Production policy values, staff roles, payment credentials, webhook monitoring, security review, observability, and deployment still require completion; live payment execution remains disabled.
