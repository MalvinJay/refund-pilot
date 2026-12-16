# Codex Project Instructions — RefundPilot

You are working in the RefundPilot repository. Treat the repository documentation as the project source of truth.

## Read first

Before making implementation changes, read:

1. `README.md`
2. `docs/PRD.md`
3. `docs/ARCHITECTURE.md`
4. `docs/ADRs.md`

## Engineering principles

- Build a production-oriented system; do not optimize for a quick demo at the expense of safety.
- Use TypeScript throughout the application unless a documented decision says otherwise.
- Start with a modular monolith. Do not introduce microservices without an ADR explaining the need.
- Keep domain logic, policy evaluation, authorization, state transitions, and payment execution in the backend.
- Use n8n for orchestration and integration workflows, not as the source of truth for financial state.
- Treat LLM output as untrusted input. Validate it against schemas and verify all extracted identifiers against trusted systems.
- The LLM may classify, extract, summarize, and recommend. It must never approve or execute a refund.
- Never trust a customer-provided transaction ID, amount, email address, or claimed purchase date without verifying it against stored/provider data.
- Require an authenticated, authorized human approval before any refund execution in the MVP.
- Make payment execution idempotent. Persist an idempotency key and operation record before making an external call.
- Never blindly retry a payment refund after an ambiguous timeout. Reconcile provider status first.
- Verify webhook signatures and make webhook processing replay-safe.
- Record security-relevant and financial events in an append-only audit trail. Do not log secrets or unnecessary payment/customer data.
- Use UTC for persisted timestamps and explicit currency/amount representations. Never use floating-point arithmetic for money.
- Apply least privilege, input validation, rate limiting, secret management, and safe error handling.

## Working agreement

For each meaningful task:

1. Inspect the existing repository and relevant documentation before editing.
2. State a short implementation plan.
3. Implement the smallest coherent vertical slice.
4. Add or update tests.
5. Run relevant tests, linting, formatting, and type checks.
6. Update documentation when behavior, contracts, configuration, or architecture changes.
7. Update the project status / next steps in `README.md` or a dedicated progress document when a milestone is completed.
8. Record material architectural changes in `docs/ADRs.md`.

Do not claim a test, integration, deployment, or payment succeeded unless it was actually executed and verified.

## Scope discipline

- Do not add real-money payment execution until sandbox behavior, idempotency, webhook verification, reconciliation, and human approval are tested.
- Do not connect a production Gmail inbox during initial development. Use a dedicated test mailbox or controlled fixtures.
- Do not add autonomous refund approval to the MVP.
- Do not invent company refund policies. Seed clearly labeled sample policies for development only.
- Do not store Gmail refresh tokens, API keys, payment secrets, or OAuth credentials in source control.
