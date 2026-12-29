# Architecture Decision Records (ADRs)

This document records material architectural decisions. Add new decisions rather than silently changing established ones.

## ADR-001: Use a modular monolith for the MVP

- **Status:** Accepted
- **Decision:** Build one TypeScript backend organized into business modules, with separately deployable API and worker processes from the same codebase.
- **Context:** The product has meaningful domain complexity but does not initially require independently scaled microservices.
- **Consequences:** Simpler local development, transactions, testing, and deployment. Module boundaries must be enforced to avoid a monolith becoming tightly coupled.

## ADR-002: Backend is the authority for financial operations

- **Status:** Accepted
- **Decision:** Refund eligibility, approval validation, refund state, idempotency, and provider execution belong to backend domain services.
- **Context:** n8n and LLMs are useful orchestration and reasoning tools but are not suitable authorities for financial state.
- **Consequences:** n8n calls authenticated backend endpoints. Payment credentials and payment execution are never exposed to the model or browser.

## ADR-003: Human approval required for MVP refunds

- **Status:** Accepted
- **Decision:** Every refund requires an authenticated, authorized human approval bound to a transaction, amount, currency, and policy evaluation.
- **Context:** Automated financial decisions require safeguards and a reliable audit trail.
- **Consequences:** No autonomous refund approval in the MVP. Material changes invalidate approval.

## ADR-004: Deterministic refund policy engine

- **Status:** Accepted
- **Decision:** Refund eligibility is computed by versioned backend rules, not by an LLM.
- **Context:** Policy decisions must be reproducible, testable, and explainable.
- **Consequences:** AI may summarize or recommend but cannot override the policy result.

## ADR-005: Provider adapter with Paystack as initial candidate

- **Status:** Accepted with validation gate
- **Decision:** Define a provider-neutral payment interface and investigate Paystack first for the initial adapter.
- **Context:** The system should not couple its refund domain to one payment API. Paystack is a practical initial candidate, but capabilities must be confirmed against current documentation and sandbox behavior.
- **Consequences:** Complete a capability spike before implementing live refund calls. Document provider-specific limitations and reconciliation semantics.

## ADR-006: PostgreSQL is the system of record; Redis is not

- **Status:** Accepted
- **Decision:** Persist cases, approvals, policy evaluations, refund operations, provider events, and audit events in PostgreSQL. Use Redis only for queue/cache coordination.
- **Context:** Queue data can expire or be redelivered and must not be the only record of a financial operation.
- **Consequences:** Use durable operation records, unique constraints, and an outbox pattern.

## ADR-007: n8n orchestrates integrations, not domain truth

- **Status:** Accepted
- **Decision:** Use n8n for Gmail event intake and selected cross-system workflows. Keep domain state transitions and payment logic in the backend.
- **Context:** This combines visual automation with testable application logic.
- **Consequences:** Workflow exports are version-controlled. n8n credentials are managed securely and workflows call authenticated backend endpoints.

## ADR-008: AI output is untrusted structured input

- **Status:** Accepted
- **Decision:** Use schema-constrained AI outputs for classification, extraction, summaries, and drafts. Validate and verify all extracted candidates against trusted records.
- **Context:** Customer email may be ambiguous or malicious; models can hallucinate.
- **Consequences:** Manual-review fallback is mandatory. The model has no payment or administrative tools.

## ADR-010: Google OIDC for staff dashboard identity

- **Status:** Accepted for the MVP dashboard
- **Decision:** Use Google Identity Services to obtain staff ID tokens and verify them in the API with Google's maintained authentication library. Require a verified email and a pre-provisioned `User` record; roles remain database-controlled. Use a dedicated staff OAuth client ID, separate from the Gmail mailbox OAuth client.
- **Context:** The dashboard needs a mature sign-in flow, while approval authority must come from trusted staff records rather than browser-provided roles or identity headers.
- **Consequences:** Dashboard API routes fail closed until `STAFF_GOOGLE_CLIENT_ID` is configured. Tokens are kept in browser memory and sent as bearer credentials over HTTPS. User provisioning and role assignment remain an operator-controlled setup step. This auth decision does not authenticate a customer email sender; approvers must independently attest to requester identity.

## ADR-011: Verified customer notifications and internal CRM timeline

- **Status:** Accepted
- **Decision:** Keep case history and notification delivery in PostgreSQL; send fixed customer email templates only after a persisted completed/failed provider outcome or a human rejection. Staff explicitly trigger delivery. Use a unique case/outcome key and preserve ambiguous Gmail send results as `UNKNOWN` without automatic retry.
- **Context:** A provider's pending/accepted response is not proof that a refund completed, and Gmail send has no safe idempotency key for ambiguous network failures.
- **Consequences:** The internal CRM timeline remains the case, message, refund, and audit data exposed by the staff case-detail API. External CRM synchronization is covered separately in ADR-012. Gmail OAuth credentials must include permission to send mail before this endpoint can be used.

## ADR-012: One-way HubSpot case synchronization

- **Status:** Accepted
- **Decision:** Synchronize RefundPilot cases to HubSpot Support Pipeline tickets using configured pipeline and stage identifiers. RefundPilot remains authoritative for policy, approval, and refund outcomes. HubSpot receives concise case summaries and outcomes, never full email bodies. Contacts are matched by exact normalized email and associated with tickets.
- **Context:** The operator selected HubSpot and mapped new cases to New, cases awaiting customer information to Waiting on contact, active work to Waiting on us, and terminal outcomes to Closed.
- **Consequences:** Ticket creation uses a stable RefundPilot case marker and a local ticket mapping for idempotent recovery. The integration uses contacts and tickets read/write scopes. HubSpot changes do not write back into RefundPilot.
