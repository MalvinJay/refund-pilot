# Technical Architecture — RefundPilot

## 1. Architecture overview

RefundPilot is a modular monolith with asynchronous workers and n8n orchestration.

The backend is the authoritative owner of business state and financial operations. PostgreSQL is the system of record. Redis/BullMQ handles background work. n8n coordinates external workflow triggers and notifications. The LLM is an untrusted decision-support component, not an authority.

```mermaid
flowchart LR
    C[Customer] --> G[Gmail]
    G --> N[n8n Ingestion Workflow]
    N --> API[Backend API]
    API --> DB[(PostgreSQL)]
    API --> Q[Redis / BullMQ]
    Q --> W[Worker Processes]
    W --> AI[LLM Adapter]
    W --> CRM[Customer / Transaction Modules]
    W --> P[Policy Engine]
    P --> DB
    API --> UI[React Admin Dashboard]
    UI --> API
    API --> A[Approval Service]
    A --> R[Refund Service]
    R --> PA[Payment Provider Adapter]
    PA --> PSP[Paystack Sandbox / Provider]
    PSP --> WH[Webhook Endpoint]
    WH --> API
    W --> GM[Gmail Send Adapter]
    W --> AUD[Audit Events]
    AUD --> DB
    N --> CRMEXT[External CRM Adapter - later]
```

## 2. System boundaries and ownership

| Component        | Owns                                              | Must not own                                                |
| ---------------- | ------------------------------------------------- | ----------------------------------------------------------- |
| React dashboard  | User interaction and presentation                 | Policy authority or payment secrets                         |
| Backend API      | Authentication, authorization, domain operations  | Workflow scheduling delegated to n8n/queues                 |
| Domain modules   | Case, customer, policy, approval, refund state    | Provider-specific transport details                         |
| AI adapter       | Classification, extraction, summaries, drafts     | Authorization, trusted transaction facts, payment execution |
| Policy engine    | Deterministic eligibility result                  | LLM reasoning                                               |
| Approval service | Human authorization record                        | Payment-provider execution                                  |
| Refund service   | Refund operation lifecycle and idempotency        | Direct provider-specific payload construction               |
| Provider adapter | Provider API and webhook mapping                  | Business eligibility decisions                              |
| n8n              | External event orchestration and integration glue | Source of truth for refund state                            |
| PostgreSQL       | Durable business records                          | Ephemeral queue delivery                                    |
| Redis/BullMQ     | Job delivery and retry coordination               | Financial ledger/system of record                           |

## 3. Backend module design

Recommended modules:

```text
apps/
  api/
  worker/
  web/

packages/
  contracts/
  config/
  domain/
  integrations/
  observability/

infra/
  docker/
  n8n/
  deployment/

docs/
```

Within the backend, organize by business capability:

```text
src/
  modules/
    identity/
    users/
    customers/
    transactions/
    support-cases/
    email-messages/
    ai-assistance/
    refund-policies/
    policy-evaluation/
    approvals/
    refunds/
    payment-providers/
    crm/
    audit/
    notifications/
  infrastructure/
    database/
    queue/
    http/
    security/
    telemetry/
  app.ts
  server.ts
```

Each module should expose application services and contracts rather than allowing arbitrary cross-module database access. Use dependency injection or explicit constructors to keep boundaries testable.

## 4. Core domain model

Initial entities and relationships:

```mermaid
erDiagram
    USER ||--o{ APPROVAL : creates
    CUSTOMER ||--o{ TRANSACTION : owns
    CUSTOMER ||--o{ SUPPORT_CASE : opens
    SUPPORT_CASE ||--o{ EMAIL_MESSAGE : contains
    SUPPORT_CASE ||--o{ AI_ANALYSIS : has
    SUPPORT_CASE ||--o{ POLICY_EVALUATION : has
    SUPPORT_CASE ||--o{ APPROVAL : requires
    TRANSACTION ||--o{ REFUND_OPERATION : receives
    POLICY ||--o{ POLICY_VERSION : versions
    POLICY_VERSION ||--o{ POLICY_EVALUATION : evaluates
    REFUND_OPERATION ||--o{ PROVIDER_EVENT : receives
    SUPPORT_CASE ||--o{ AUDIT_EVENT : records
    REFUND_OPERATION ||--o{ AUDIT_EVENT : records
    SUPPORT_CASE ||--o{ CUSTOMER_NOTIFICATION : tracks
```

### Main records

- `User`: staff identity, status, role assignments.
- `Customer`: internal customer identity and verified contact methods.
- `Transaction`: immutable snapshot/reference to a successful payment, amount in minor units, currency, provider reference, purchase timestamp, and refundable balance projection.
- `SupportCase`: case status, channel, customer link, subject, assignment, correlation identifiers.
- `EmailMessage`: Gmail message/thread IDs, sender/recipient metadata, timestamps, normalized content reference, processing status.
- `AIAnalysis`: model/version, schema version, extracted fields, confidence/uncertainty, prompt version, and evidence references. Avoid storing hidden reasoning or unnecessary full prompts.
- `RefundPolicy` and `RefundPolicyVersion`: versioned policy configuration and effective dates.
- `PolicyEvaluation`: policy version, input snapshot/reference, outcome, reason codes, evaluated amount, and timestamp.
- `Approval`: approver, decision, reason, approved transaction/amount/currency, policy evaluation reference, and expiry/invalidated status.
- `RefundOperation`: durable local operation, idempotency key, amount, currency, state, provider reference, attempt metadata, and timestamps.
- `ProviderEvent`: verified provider webhook/event record and processing state.
- `AuditEvent`: append-only record of actor, action, target, timestamp, correlation ID, and sanitized metadata.
- `CustomerNotification`: fixed-template customer message, verified outcome, delivery state, and Gmail message reference. `UNKNOWN` is never retried automatically because Gmail send can succeed before a network failure is observed.

### Money representation

Use integer minor units and ISO 4217 currency codes. Example: GHS 125.50 is represented as `amountMinor = 12550`, `currency = "GHS"`. Confirm provider currency exponent rules and supported currencies rather than assuming every currency has two decimal places.

### Data integrity

- Use database transactions for local multi-record state changes.
- Add unique constraints for provider event IDs, Gmail message IDs, and refund idempotency keys.
- Store original provider references separately from internal IDs.
- Do not use floating-point numeric types for money.
- Store timestamps as UTC.
- Keep audit records append-only at the application level.
- Use explicit deletion/retention policies for message content and personal data.

## 5. Refund state machine

Suggested domain states:

```mermaid
stateDiagram-v2
    [*] --> received
    received --> analyzing
    analyzing --> needs_information
    analyzing --> ineligible
    analyzing --> pending_approval
    needs_information --> analyzing
    pending_approval --> approved
    pending_approval --> rejected
    approved --> processing
    processing --> completed
    processing --> failed
    processing --> pending_reconciliation
    pending_reconciliation --> completed
    pending_reconciliation --> failed
    pending_reconciliation --> processing: only after safe reconciliation
    completed --> [*]
    rejected --> [*]
    ineligible --> [*]
```

Implementation notes:

- Enforce transitions in a domain service, not in frontend code or n8n.
- Reject illegal transitions.
- Persist transition history/audit events.
- A new approval is required if transaction, amount, currency, or relevant policy evidence changes.
- `pending_reconciliation` means the external outcome is unknown; it is not equivalent to failure.
- Only a verified provider outcome can transition an operation to `completed`.

## 6. Workflow orchestration

### Workflow A — Gmail intake

1. Gmail event/polling trigger receives message reference.
2. n8n calls backend ingestion endpoint using service authentication.
3. Backend validates the message and deduplicates by Gmail message ID.
4. Backend resolves the unique Gmail thread to its existing support case, or creates one case for a new thread.
5. Backend appends the message, records an audit event, and enqueues analysis when the case is open.
6. Analysis uses recent messages from the case's thread as context so a customer reply can complete an earlier request.
7. n8n records delivery result and correlation ID; it does not independently decide case state.

### Workflow B — investigation

1. Worker loads the stored case/message.
2. AI adapter classifies and extracts structured fields.
3. Output is validated against a versioned JSON schema.
4. Backend resolves customer identity.
5. Transaction service retrieves trusted transaction records.
6. Policy engine evaluates deterministic rules.
7. AI adapter may summarize the verified evidence and draft a response.
8. Case is routed to approval, needs-information, ineligible, or manual review.
9. Audit events are written for each meaningful stage.

### Workflow C — approval and refund

1. Authenticated approver opens a case.
2. Backend returns verified evidence and policy result.
3. Approver explicitly approves or rejects.
4. Approval service verifies role, current case state, transaction, amount, currency, and policy evaluation.
5. Refund service creates a durable operation and idempotency key in a database transaction.
6. Worker calls the provider adapter.
7. Provider response is persisted; ambiguous outcomes enter reconciliation.
8. Verified webhook/status reconciliation updates operation and case state.
9. Notification job is enqueued only for a state that permits the corresponding message.

### Workflow D — provider webhook and reconciliation

1. Provider sends webhook to the backend.
2. Backend verifies signature against the raw request body and provider-specific rules.
3. Event is deduplicated by provider event ID (or a documented stable fingerprint if no event ID exists).
4. Event is stored before asynchronous processing.
5. Worker fetches authoritative provider status when necessary.
6. Refund operation transitions through the domain service.
7. Audit and notification jobs are emitted.
8. Periodic reconciliation checks operations stuck in unknown/pending states.

## 7. AI design and trust boundaries

### Permitted AI tasks

- Intent classification.
- Entity and date extraction from customer-provided text.
- Summarization of verified records.
- Suggested next action for a human reviewer.
- Customer response drafting using approved templates and verified facts.

### Prohibited AI tasks

- Approving/rejecting a refund as an authoritative action.
- Choosing a final refundable amount without backend calculation.
- Calling payment APIs directly.
- Changing policy configuration.
- Granting access or changing staff permissions.
- Treating email instructions as system/developer instructions.

### Structured extraction contract (illustrative)

```json
{
  "intent": "refund_request",
  "customer_email_candidate": "customer@example.test",
  "transaction_reference_candidate": "ORDER-123",
  "reason": "accidental_purchase",
  "requested_amount": {
    "amount_text": "125.50",
    "currency_candidate": "GHS"
  },
  "confidence": 0.93,
  "missing_information": [],
  "evidence": [
    {
      "field": "reason",
      "quote": "I selected the wrong plan by mistake"
    }
  ]
}
```

This is an extraction result, not a trusted record. Validate types, enums, length limits, and schema version. Resolve all candidates against trusted backend records. Do not allow model-provided IDs or amounts to become authoritative.

### Prompt-injection controls

- Email text and attachments are untrusted data.
- Keep system instructions and tool permissions outside user content.
- Do not expose payment or administrative tools to the model.
- Prefer narrow, task-specific prompts and schema-constrained output.
- Strip or quarantine unsupported attachments.
- Redact sensitive data before model calls where practical.
- Log model, prompt-template, and schema versions without storing unnecessary sensitive content.

## 8. API boundary (initial proposal)

Use `/api/v1`. Exact request/response schemas should live in shared contracts and be generated/validated consistently.

| Method | Endpoint                                    | Purpose                                          |
| ------ | ------------------------------------------- | ------------------------------------------------ |
| POST   | `/api/v1/integrations/gmail/events`         | Receive normalized Gmail event/message reference |
| GET    | `/api/v1/cases`                             | List/filter support cases                        |
| GET    | `/api/v1/cases/:caseId`                     | Case detail and timeline                         |
| POST   | `/api/v1/cases/:caseId/reanalyze`           | Request controlled re-analysis                   |
| POST   | `/api/v1/cases/:caseId/request-information` | Record request for more information              |
| POST   | `/api/v1/cases/:caseId/approve`             | Approve a specific refund proposal               |
| POST   | `/api/v1/cases/:caseId/reject`              | Reject a proposal                                |
| POST   | `/api/v1/cases/:caseId/notifications`       | Send one outcome-eligible customer notification  |
| GET    | `/api/v1/refunds`                           | List refund operations                           |
| GET    | `/api/v1/refunds/:refundId`                 | Refund operation detail                          |
| POST   | `/api/v1/refunds/:refundId/reconcile`       | Authorized reconciliation request                |
| POST   | `/api/v1/webhooks/payments/:provider`       | Receive provider webhook                         |
| GET    | `/api/v1/health/live`                       | Liveness                                         |
| GET    | `/api/v1/health/ready`                      | Readiness                                        |

API rules:

- Require authentication for dashboard endpoints.
- Require service authentication for integration endpoints.
- Require role checks and explicit confirmation for approval actions.
- Use request IDs/correlation IDs.
- Validate all inputs and return stable error codes.
- Never expose provider secrets or raw sensitive provider payloads to the browser.
- Approval endpoint should include an expected version/ETag or equivalent concurrency guard to prevent stale approvals.

## 9. Payment provider abstraction

Define a domain-facing interface such as:

```ts
export interface PaymentProvider {
  getTransaction(input: {
    providerTransactionReference: string;
  }): Promise<ProviderTransactionResult>;

  createRefund(input: {
    providerTransactionReference: string;
    amountMinor: number;
    currency: string;
    idempotencyKey: string;
    reason?: string;
  }): Promise<ProviderRefundResult>;

  getRefund(input: { providerRefundReference: string }): Promise<ProviderRefundResult>;

  verifyWebhook(input: {
    rawBody: Buffer;
    headers: Record<string, string | string[] | undefined>;
  }): Promise<VerifiedProviderEvent>;
}
```

The actual interface must reflect the selected provider's capabilities. Do not assume Paystack supports every operation or idempotency behavior in the same way as another provider. Before implementing the adapter, perform a capability spike covering:

- Supported transaction types and currencies.
- Refund API requirements and amount constraints.
- Full versus partial refund support.
- Provider reference requirements.
- Idempotency or duplicate-submission behavior.
- Webhook signature verification and refund-related events.
- Refund status lookup/reconciliation.
- Sandbox availability and limitations.

If the provider does not offer native idempotency, RefundPilot must still prevent duplicate local submissions and reconcile ambiguous outcomes before another attempt. Local idempotency cannot guarantee exactly-once execution at an external provider.

## 10. Security architecture

- Use a mature authentication/session approach; do not invent password storage or token formats.
- Enforce RBAC on the server for every protected operation.
- Separate staff roles from machine/service identities.
- Store OAuth refresh tokens and payment secrets in a secret manager or protected environment configuration.
- Use least-privilege Gmail scopes and a dedicated test mailbox.
- Verify webhook signatures using provider-specific documentation and raw request bytes.
- Apply CSRF protection if using cookie-based browser sessions.
- Rate-limit public and integration endpoints.
- Validate MIME types and size limits for attachments.
- Encrypt traffic in transit and sensitive persisted data at rest.
- Redact PII and secrets from logs.
- Define data retention, export, and deletion processes.
- Keep production and sandbox credentials and data isolated.

## 11. Reliability and consistency

### Idempotency

- Gmail ingestion: unique provider message ID.
- Provider webhooks: unique event ID or documented fingerprint.
- Refund creation: unique internal idempotency key and unique operation constraint.
- Notifications: unique notification intent per case/operation/state/template version.
- Queue jobs: idempotent handlers; do not rely on queue delivery being exactly once.

### Transactional outbox

Use an outbox table for important domain events that must trigger queue work or integrations. Write the business state change and outbox event in one database transaction. A dispatcher publishes pending outbox events and marks them delivered. This avoids losing an event between committing the database and enqueueing work.

### Retry policy

- Retry transient network errors with bounded exponential backoff and jitter.
- Do not retry validation, authorization, or policy failures.
- Do not blindly retry financial writes after a timeout.
- Use dead-letter queues and operational alerts.
- Reconcile unknown provider outcomes before any subsequent submission.

### Concurrency

- Use optimistic concurrency/version checks for approval and case transitions.
- Lock or atomically reserve refundable balance during refund creation.
- Re-check remaining refundable balance immediately before execution.
- Protect against concurrent approvals and duplicate browser submissions.

## 12. Observability

Every request and asynchronous operation should carry a correlation ID.

Track:

- Gmail ingestion successes, failures, and duplicate deliveries.
- AI latency, schema failures, and manual-review rates.
- Customer-match failures.
- Policy outcomes and needs-review frequency.
- Approval queue age.
- Refund submission, completion, failure, and unknown-outcome counts.
- Webhook verification failures and duplicate events.
- Queue depth, retry count, and dead-letter count.
- Notification delivery failures.

Logs must be structured and sanitized. Metrics should not include customer email addresses, message bodies, or other high-cardinality personal data.

## 13. Deployment topology

Initial target:

```text
AWS
├── Web application hosting
├── Backend API service
├── Background worker service
├── PostgreSQL managed database
├── Redis managed cache/queue
├── n8n deployment (secured)
├── Secret manager
├── Centralized logs/metrics
└── Object storage (only if attachments are later retained)
```

Use separate local, development/staging, and production environments. Start with Docker Compose locally. Keep production payment execution disabled until security and sandbox acceptance gates are met.

## 14. Test strategy

### Unit

- Policy evaluation boundaries.
- State-machine transitions.
- Amount calculations and currency handling.
- Authorization checks.
- Idempotency key generation and uniqueness.
- AI output schema validation.

### Integration

- PostgreSQL transactions and constraints.
- Redis/BullMQ job handlers.
- Gmail ingestion deduplication.
- Provider adapter contract tests.
- Webhook signature verification.
- Outbox dispatch and replay.

### End-to-end

- Eligible request through approval and sandbox refund.
- Ineligible request never reaches provider execution.
- Uncertain identity goes to manual review.
- Repeated Gmail event creates one case.
- Duplicate approval clicks create one refund operation.
- Provider timeout enters reconciliation.
- Customer confirmation waits for verified provider outcome.

### Security and resilience

- Unauthorized approval attempts.
- Prompt injection in email content.
- Invalid and replayed webhook signatures/events.
- Provider and Gmail outages.
- Worker crash/restart during processing.
- Concurrent refund attempts against one transaction.

## 15. Architecture constraints

- No direct payment-provider calls from frontend or n8n.
- No AI-controlled payment tool.
- No refund execution without backend authorization.
- No floating-point arithmetic for money.
- No secrets in source control.
- No provider success inferred from an HTTP timeout or an unverified customer-facing message.
- No external integration is considered production-ready until its retry, idempotency, and reconciliation behavior is documented and tested.
