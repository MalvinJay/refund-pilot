# Product Requirements Document (PRD)

## 1. Document control

| Field                             | Value                                                    |
| --------------------------------- | -------------------------------------------------------- |
| Product                           | RefundPilot                                              |
| Document                          | Product Requirements Document                            |
| Version                           | 0.1.0                                                    |
| Status                            | Initial baseline for review                              |
| Product type                      | AI-powered customer support and refund workflow platform |
| Initial release                   | MVP                                                      |
| Primary channel                   | Gmail                                                    |
| Initial payment adapter candidate | Paystack, pending capability validation                  |

## 2. Product vision

RefundPilot reduces the manual effort involved in handling customer refund requests. It receives support emails, identifies refund intent, retrieves verified customer and transaction information, evaluates eligibility against configured company policy, prepares a recommendation, obtains human approval, processes an authorized refund, notifies the customer, and updates the support record.

The product must be useful even when AI is unavailable: deterministic policy evaluation, approval, payment execution, and auditability must not depend on an LLM being correct or available.

## 3. Problem statement

Customer support teams often investigate refund requests manually across email, payment dashboards, customer records, policy documents, and CRM tickets. This creates slow responses, inconsistent decisions, duplicated work, and weak visibility into the history of a refund.

RefundPilot centralizes this process and automates repetitive investigation and coordination while preserving human control over financial decisions.

## 4. Goals

1. Ingest refund requests from a controlled Gmail mailbox.
2. Classify incoming messages and extract relevant request details.
3. Match the sender to a customer using trusted records.
4. retrieve transaction history from the internal data model and configured payment integration.
5. Evaluate eligibility using versioned, deterministic refund policies.
6. Present a traceable recommendation and evidence to an authorized reviewer.
7. Require explicit human approval before initiating a refund.
8. Execute refunds through a provider adapter with idempotency and reconciliation safeguards.
9. Notify customers only when the corresponding outcome is verified.
10. Maintain an auditable record of each stage and action.

## 5. Non-goals for the MVP

- Autonomous approval or execution of refunds by an LLM.
- Supporting every email provider or payment processor.
- Replacing a full enterprise CRM.
- Voice, chat, WhatsApp, or social-media support channels.
- Complex multi-tenant billing and enterprise SSO.
- AI training or fine-tuning on customer messages.
- Guaranteeing that a payment provider will settle or complete a refund within a fixed time.
- Automatically interpreting arbitrary policy documents at runtime as the authoritative policy engine.

## 6. Users and roles

### Support agent

- Reviews incoming support cases.
- Sees customer, transaction, policy, and AI-extracted information.
- Requests more information or escalates a case.
- Cannot execute or approve a refund unless separately granted that permission.

### Refund approver

- Reviews refund evidence and policy evaluation.
- Approves or rejects a refund request.
- Must provide a reason when rejecting or overriding a recommendation.
- Cannot change the underlying payment result by editing an AI response.

### Administrator

- Manages staff access and role assignments.
- Configures approved policy versions and integration settings.
- Reviews audit history.
- Cannot bypass the recorded authorization and payment controls.

### System operator

- Monitors integration health, queues, failed jobs, and reconciliation.
- Can retry safe operations under defined controls.
- Cannot silently alter approval records.

## 7. Primary user journey

1. A customer sends an email requesting a refund.
2. Gmail receives the email and a configured ingestion workflow detects it.
3. The message is normalized, deduplicated, and stored as a support case.
4. The AI service classifies the message and extracts structured fields.
5. The backend verifies the sender/customer match and retrieves relevant transactions.
6. The policy engine evaluates each candidate transaction using the active policy version.
7. The system prepares a recommendation with evidence and uncertainty flags.
8. A support case requiring a refund is placed in the human approval queue.
9. An authorized approver reviews the request and explicitly approves or rejects it.
10. On approval, the backend creates a durable refund operation and calls the payment provider adapter.
11. The backend records the provider response and reconciles pending or ambiguous outcomes.
12. A customer notification is sent only when the refund outcome supports that message.
13. The support case, CRM record, and audit trail are updated.

## 8. Functional requirements

### FR-01: Email ingestion

- Connect to a dedicated Gmail mailbox using least-privilege OAuth scopes where feasible.
- Receive messages through a supported Gmail watch/push or polling strategy.
- Normalize sender, recipients, subject, body, received time, message ID, thread ID, and attachments metadata.
- Store provider identifiers for deduplication.
- Associate incoming messages with the existing support case by Gmail thread ID, while deduplicating each Gmail message ID independently.
- Reanalyze customer replies in the context of the earlier messages in that thread.
- Preserve the original message reference; avoid unnecessary duplication of sensitive content.
- Reject or quarantine malformed and unsupported messages.
- Treat email body content as untrusted input, including prompt-injection attempts.

### FR-02: Request classification and extraction

- Classify at minimum: refund request, refund status enquiry, general support, complaint, and unknown.
- Extract candidate customer identifiers, order/transaction references, product, reason, requested amount, and relevant dates when present.
- Return schema-validated structured output with confidence/uncertainty indicators.
- Preserve source evidence (message ID and relevant text span or concise evidence reference).
- Do not infer missing values as facts.
- Low-confidence or ambiguous cases must enter manual review.

### FR-03: Customer and transaction lookup

- Resolve a customer using verified sender identity and trusted internal identifiers.
- Do not assume that a sender email uniquely identifies a payer without checking account and transaction records.
- Retrieve transaction status, currency, amount, provider reference, purchase date, product/order reference, and prior refund totals.
- Enforce tenant/account boundaries if multi-tenancy is introduced.
- Never accept the requested refund amount as authoritative; calculate the maximum refundable amount from verified records.

### FR-04: Refund policy engine

- Evaluate policies deterministically in backend code.
- Support policy versioning and effective dates.
- Return `eligible`, `ineligible`, or `needs_review`.
- Return machine-readable reason codes and human-readable explanations.
- Check at minimum: transaction exists, payment succeeded, refund window, product eligibility, previous refunds, remaining refundable balance, currency, and policy-specific exceptions.
- Missing or contradictory evidence must produce `needs_review`, not an optimistic approval.
- Policy changes must not silently rewrite the policy version used for an existing decision.

### FR-05: AI recommendation

- Summarize the customer request and verified evidence.
- Explain the policy engine result in plain language.
- Suggest a response draft.
- Highlight uncertainty, conflicting information, and possible escalation.
- Never modify the policy engine result.
- Never approve, reject, or execute a payment operation.

### FR-06: Human approval

- Require authenticated users and role-based authorization.
- Display request, customer, verified transaction, policy version, evaluation result, recommended amount, prior refund information, and AI summary.
- Support approve, reject, and request-more-information actions.
- Require explicit confirmation for approval.
- Record approver identity, timestamp, decision, reason, and the exact refund operation being authorized.
- Approval must be bound to a specific transaction, currency, amount, and policy evaluation. Material changes invalidate the approval and require re-review.
- Approval must expire or be invalidated according to a documented rule if underlying transaction facts change.

### FR-07: Refund execution

- Use a provider adapter interface; do not couple domain logic to Paystack-specific payloads.
- Validate approval and current transaction/refundable balance immediately before execution.
- Persist a refund operation and idempotency key before making the provider call.
- Enforce a unique operation constraint to prevent duplicate refunds.
- Verify webhook signatures and provider status.
- Treat timeout/unknown provider outcomes as `pending_reconciliation`; do not blindly submit another refund.
- Store provider references and sanitized responses.
- Do not claim a refund is complete until provider status confirms the outcome.

### FR-08: Customer notification

- Generate a draft using verified facts and approved templates.
- Send only after the relevant outcome is known.
- Distinguish approved, processing, completed, rejected, and needs-information messages.
- Never tell a customer that money has been refunded when the provider only accepted or queued the request.
- Store message/thread references and delivery result.
- Avoid exposing internal risk signals, staff notes, or sensitive account details.

### FR-09: CRM and case management

- Maintain an internal support case as the MVP source of truth.
- Record status, assigned user, customer, messages, transaction references, refund operation, and timestamps.
- Provide an adapter boundary for an external CRM later.
- Update case status from verified workflow events, not from an LLM-generated narrative.

### FR-10: Audit and observability

- Record case creation, AI extraction, customer matching, policy evaluation, approval, rejection, payment submission, provider events, reconciliation, email notification, and administrative changes.
- Audit records must be append-only at the application level.
- Include actor, action, target, timestamp, correlation ID, and sanitized before/after metadata where appropriate.
- Provide operational logs, metrics, tracing/correlation IDs, and failed-job visibility.
- Never log secrets, access tokens, full payment credentials, or unnecessary personal data.

## 9. Core business rules

1. An LLM output is never an authorization.
2. A refund cannot be processed without a valid human approval in the MVP.
3. Only verified successful transactions can be considered for refund.
4. The refundable amount cannot exceed the verified remaining refundable balance.
5. A refund cannot be duplicated by repeated emails, webhook deliveries, queue retries, or user double-clicks.
6. A payment timeout is an unknown outcome until reconciled.
7. Policy evaluation must identify the policy version used.
8. If identity, transaction, policy, or provider state is ambiguous, stop automated execution and request review.
9. Customer messages must reflect verified state, not intended state.
10. All financial amounts use integer minor units and an explicit ISO currency code; no floating-point money arithmetic.

## 10. Key screens

### Support inbox

- List and filter cases by status, priority, age, and assigned agent.
- Show email subject, sender, intent classification, and current workflow state.

### Case detail

- Conversation history.
- AI-extracted fields and confidence.
- Customer profile and verified transactions.
- Policy evaluation and reason codes.
- AI recommendation and response draft.
- Refund timeline and audit events.

### Approval queue

- Pending approvals.
- Verified refund amount and currency.
- Eligibility outcome and policy evidence.
- Approve, reject, and request-information actions.
- Confirmation step and reason capture.

### Refund operations

- Processing, completed, failed, and pending-reconciliation operations.
- Provider references and last status.
- Controlled reconciliation/retry actions.

### Settings

- Staff roles.
- Policy versions.
- Gmail and payment integration status.
- Operational configuration.

## 11. MVP acceptance criteria

The MVP is acceptable when all of the following are demonstrably true in a sandbox/test environment:

- A test Gmail message can create exactly one support case.
- Re-delivery of the same Gmail event does not create a duplicate case.
- The LLM produces schema-valid classification/extraction or safely falls back to manual review.
- Customer and transaction information is retrieved from trusted seeded/test records.
- The policy engine returns deterministic results for eligible, ineligible, and ambiguous cases.
- An AI response cannot change the policy result or trigger payment execution.
- A user without approval permission cannot approve a refund.
- A valid approver can approve a specific amount for a specific transaction.
- A rejected or unapproved request cannot reach the payment adapter's execute method.
- Duplicate execution attempts do not create duplicate provider refund requests.
- An ambiguous provider timeout enters reconciliation rather than blind retry.
- Customer confirmation is not sent before the provider outcome justifies it.
- The case timeline and audit trail explain the full lifecycle.
- Automated tests cover critical authorization, policy, idempotency, and failure paths.

## 12. Non-functional requirements

### Security

- OAuth credentials and API secrets stored outside source control.
- Role-based access control and least privilege.
- Input validation at every external boundary.
- CSRF protection where cookie-based sessions are used.
- Rate limiting and abuse controls.
- Secure headers and TLS in deployed environments.
- PII minimization and defined retention/deletion behavior.
- Prompt-injection-resistant handling of email content and attachments.

### Reliability

- Durable background jobs.
- Retry only transient, safe operations.
- Dead-letter handling and operator visibility.
- Idempotent ingestion and webhook processing.
- Provider reconciliation for uncertain financial outcomes.
- Database transactions around local state changes.

### Performance and scale

Initial targets to validate during implementation:

- Support inbox and case-detail API p95 under 500 ms for ordinary database-backed requests.
- AI and external-provider latency are asynchronous and do not block the web request lifecycle.
- Queue workers can scale independently.
- No fixed throughput claim until load testing establishes a baseline.

### Maintainability

- Clear module boundaries.
- Strict TypeScript settings.
- Shared schemas/contracts where appropriate.
- Automated lint, type-check, test, and build pipelines.
- Architecture decisions documented as ADRs.

## 13. Risks and mitigations

| Risk                                    | Mitigation                                                                       |
| --------------------------------------- | -------------------------------------------------------------------------------- |
| LLM hallucinates transaction facts      | Use AI only for extraction/summarization; fetch facts from trusted systems       |
| Prompt injection in customer email      | Treat message content as untrusted data; tool access is not exposed to the model |
| Duplicate refunds                       | Idempotency keys, database constraints, operation ledger, reconciliation         |
| Provider timeout after accepting refund | Mark outcome unknown and reconcile before retry                                  |
| Wrong customer match                    | Require verified identity and manual review on ambiguity                         |
| Incorrect policy configuration          | Versioned policies, tests, admin permissions, audit trail                        |
| Gmail webhook/push delivery gaps        | Durable cursor/history sync and periodic reconciliation                          |
| Sensitive data leakage                  | Minimize storage, redact logs, protect secrets, access controls                  |

## 14. Delivery plan

### Phase 0 — Validation and foundation

- Confirm Paystack refund API support, eligibility constraints, required identifiers, webhook events, and sandbox behavior.
- Confirm Gmail OAuth scopes and ingestion approach.
- Create repository, CI, Docker development environment, and architecture baseline.

### Phase 1 — Domain foundation

- Database schema and migrations.
- Customer, transaction, support case, policy, refund, approval, and audit models.
- Refund state machine.
- Deterministic policy engine and tests.

### Phase 2 — Email and AI intake

- Gmail test mailbox integration.
- Idempotent ingestion.
- AI classification and structured extraction.
- Manual-review fallback.

### Phase 3 — Investigation and approval

- Customer/transaction lookup.
- Policy evidence view.
- React support inbox and case detail.
- Role-based approval workflow.

### Phase 4 — Payment and reconciliation

- Payment provider adapter.
- Sandbox refund execution.
- Idempotency and webhook verification.
- Pending/unknown outcome reconciliation.

### Phase 5 — Notifications and CRM

- Customer notification uses fixed templates and is available only after a persisted verified outcome (`COMPLETED`, `FAILED`, or human `REJECTED`). An authenticated support agent or refund approver starts delivery from case detail; drafts or provider-pending states cannot be sent.
- A unique case/outcome key prevents repeated sends. A Gmail send response records its message ID; a send error is marked `UNKNOWN` and requires reconciliation rather than blind retry.
- The internal case detail is the CRM timeline: inbound messages, refund operations, decisions, and append-only audit events are visible together. Notification delivery is also recorded and audited.
- External CRM synchronization uses a one-way HubSpot Support Pipeline adapter: create/match contact by exact email, one ticket per case with summary/outcome content only, and stage updates as the case progresses. RefundPilot remains authoritative for refund decisions.

### Phase 6 — Hardening and release

- Security review.
- End-to-end and failure-injection tests.
- Observability and operational runbooks.
- Deployment and demo environment.

## 15. Open questions

These are deliberately unresolved and must be decided before the corresponding implementation:

1. Which Paystack account/country and transaction types will be used for the first sandbox integration?
2. Does the target business use a fixed refund policy or configurable per-product policies?
3. Is customer identity established solely by verified email, or is an order/account verification step required?
4. Which external CRM, if any, should be supported after the internal case module?
5. What are the retention and deletion requirements for email bodies, attachments, and audit metadata?
6. Which AWS deployment model and environment separation are preferred?

## 16. Success metrics

- Time from email receipt to completed investigation.
- Percentage of cases classified correctly (measured against human-reviewed labels).
- Percentage of cases requiring manual correction.
- Duplicate case/refund operation rate (target: zero duplicate financial execution).
- Refund processing success and reconciliation rates.
- Time spent by staff per refund request.
- Customer response time.
- Percentage of cases with complete audit history.
