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

Implemented outbox dispatch and an idempotent analysis worker, OpenAI structured extraction, and safe manual-review routing. The final environment step is to configure the dedicated test mailbox credentials, Pub/Sub topic/subscription, and OpenAI API key. Paystack execution was later enabled for the local sandbox under Phase 4; live execution remains disabled.

## Phase 3 � Investigation and approval

**Status:** Core investigation, policy evaluation, and human decision flows are implemented. Staff sign-in is configured and an account has been provisioned. A sandbox customer and two transactions are reconciled. The latest thread is matched to the customer and exact referenced transaction, and the explicit GHS 2,000 request evaluated eligible under the development policy. A human approver exercised the approval flow and identity-attestation gate on the sandbox case on 2026-12-19.

The analysis worker resolves the extracted customer email only when it matches the message sender and a stored customer record, looks up the exact extracted transaction reference within that customer's records, and evaluates the request using the latest effective configured policy version. Completed refunds reduce the remaining transaction balance; refunds in progress or with an unknown outcome reserve their amount until resolved. Failed refunds release the reservation. A new partial refund can be approved after the prior operation reaches a terminal state, subject to the remaining balance and a fresh human approval.

Policy version `rules` must be JSON with `refundWindowDays`, `eligibleProductCodes`, and `currencyMinorUnitExponent`. The local-only seed command creates a clearly labeled, development sample policy (30-day example window, `dev-basic` / `dev-premium` product codes, GHS exponent 2) and two synthetic transactions; it is not company policy. The GHS exponent follows Paystack's documented amount representation of 100 pesewas per cedi. The sample window and products must be replaced with approved merchant rules before production. `Transaction.productCode` must be populated from a trusted catalog/import before that product can pass policy evaluation. The additive product-code migration is applied to the configured local database. The guarded command is `ALLOW_DEV_SEED=true pnpm --filter @refund-pilot/api seed:dev` (set the variable in PowerShell as `$env:ALLOW_DEV_SEED = 'true'` first); it refuses non-development mode and non-local/non-`refundpilot` database targets.

Dashboard sign-in uses Google Identity Services with a separate `STAFF_GOOGLE_CLIENT_ID`; the client has been configured and the operator account provisioned. A case-level request-information action is available to support agents and approvers even when the customer or transaction is unmatched. It records the requested information, advances the case to `NEEDS_INFORMATION`, and adds an audit event; it does not send email. If AI extraction fails, deterministic fallback can use explicit refund wording, an exact Paystack reference, and a specifically stated GHS refund amount. It only produces a high-confidence extraction when the refund intent, exact reference, and requested amount are all present; otherwise the case remains in manual review. Approve/reject actions require the current case version and latest eligible evaluation, recheck transaction ownership/status/refundable balance inside a serializable transaction, and write an audit record. Approval also requires an explicit confirmation and human attestation that requester identity was independently verified. Approval expires after 24 hours. In the local sandbox, an approved Paystack case creates durable refund work for the background worker.

New Gmail intake maps a thread ID to one canonical support case. New messages in an open thread are appended to that case, audited, and queued for analysis with recent conversation context; closed-case follow-ups are retained on the thread without silently reopening its financial decision. The thread-correlation migration backfills each existing thread to its latest active case for future messages. Historical duplicate case rows are retained; this migration does not merge or delete case records.

For local development only, provision a new account with `ALLOW_STAFF_PROVISIONING=true pnpm --filter @refund-pilot/api provision:staff` after setting `STAFF_EMAIL`, `STAFF_DISPLAY_NAME`, and comma-separated `STAFF_ROLES` (`SUPPORT_AGENT`, `REFUND_APPROVER`, `ADMINISTRATOR`, `SYSTEM_OPERATOR`). The command requires the configured Google client and a local `refundpilot` database; it refuses to overwrite an existing account.

The sample policy is development-only and must not be used for production decisions. Customer identity attestation is a human control; define the evidence and support procedure before operational use. The sandbox approval and identity-attestation gate has been exercised. Phase 4 is now in progress.

## Phase 4 — Payment and reconciliation

**Status:** Sandbox verification substantially complete (2026-12-29). Added additive refund-operation and webhook-event migrations, durable provider references, recovery leases, retry scheduling, and `NEEDS_ATTENTION` handling. The API creates refund work atomically with approval; the database-backed worker submits and reconciles it. A human-approved GHS 2,000 full sandbox refund was accepted as `pending`; repeating the same reference returned HTTP 409 and lookup found one refund, later reconciled to `COMPLETED`. A separate human-approved GHS 80 partial refund against a GHS 100 transaction completed through `refund.pending` and `refund.processed` webhooks. The later approved GHS 20 balance refund was initially accepted as `pending`, then the worker's lookup reconciled it to `processed` and the case to `COMPLETED`. Two signed endpoint pings produced one ignored event row, confirming replay deduplication. Signed local verification now covers `refund.processing`, `refund.failed`, and `refund.needs-attention` (including terminal replay). Remaining before live enablement: merchant production configuration, currency/channel confirmation for the target account, and production deployment. Live execution is not enabled.

For sequential partial refunds, completed operations count against the transaction total, nonterminal operations reserve their amount, and failed operations release it. A second approval on the same transaction is blocked while an earlier approved refund is unsubmitted or nonterminal. Once it completes or fails, a new case can be evaluated and approved against the updated remaining balance. Closed-case email replies do not reopen the old case; the next request should enter as a new case/thread.

`PAYSTACK_REFUND_EXECUTION_ENABLED=true` starts a database-backed worker that continuously claims durable operations, looks up the unique refund reference before submission, retries transient or ambiguous work with backoff, and reconciles processing refunds. Each operation has a lease so another process can recover it after a crash. Approval is blocked when the worker is disabled; readiness also fails if work is queued without an enabled worker or if the worker stops polling. Development requires a local `refundpilot` database and an `sk_test_` key; production requires an `sk_live_` key. The `sandbox:refund` CLI remains available only to recover specifically approved cases that predate the automatic path.

For local sandbox reconciliation, set `PAYSTACK_SECRET_KEY` to a test key in the ignored `.env`, set `ALLOW_PAYSTACK_RECONCILIATION=true` for the command, and run `pnpm --filter @refund-pilot/api reconcile:paystack -- --reference <verified-reference> [--product-code <catalog-code>]`. The CLI calls Paystack's `api.paystack.co/transaction/verify/{reference}` endpoint and requires a verified `success` GHS transaction, matching reference, integer minor-unit amount, customer email/code, date, and product code before connecting to Prisma. Product code is read from `data.metadata.product_code` unless overridden by the CLI argument. It is restricted to the local `refundpilot` database and a `sk_test_` key; customer and Paystack transaction upserts run atomically. This imports transaction data only; it does not issue refunds.

For a pre-existing failed-analysis case in local development, `ALLOW_CASE_RECOVERY=true pnpm --filter @refund-pilot/api recover:case <case-id>` reprocesses only a `MANUAL_REVIEW` case whose conversation contains explicit refund wording, an exact transaction reference, and a stated GHS amount. It makes no OpenAI or Paystack call and cannot approve a refund.

## Phase 5 — Notifications and CRM

**Status:** Complete (2026-12-28). Added fixed customer outcome templates and a staff-triggered Gmail send endpoint that checks the persisted refund operation or rejection decision before sending. Notification rows retain their message content, recipient, Gmail message ID, and `SENT` / `UNKNOWN` delivery state; a unique case/outcome key prevents a second attempt after an ambiguous send. Case detail includes these delivery records alongside the existing message, decision, refund, and audit timeline. Added one-way HubSpot ticket sync for the selected Support Pipeline, with exact-email contact association, summary/outcome-only content, and stable case markers for idempotent recovery. Pipeline ID `0`; stage IDs New `1`, Waiting on contact `2`, Waiting on us `3`, Closed `4`. Local sync verified at 140/140 cases with zero failures.

## Phase 6 — Hardening and release

**Status:** In progress (2026-12-29). Security review documented in `docs/SECURITY_REVIEW.md` with rate limits on webhook/integration routes, production CORS origin requirements, correlation IDs, sanitized errors, and integration-key log redaction. Failure-injection coverage now includes provider create timeout → reconciliation (no blind resubmit), crash recovery via lookup, permanent provider 4xx, worker health gate, duplicate approval version conflicts, webhook replay, and notification `UNKNOWN` without blind retry. Observability adds low-cardinality process counters, staff `GET /api/v1/ops/snapshot`, and `docs/RUNBOOKS.md`. Deployment/demo checklist lives in `docs/DEPLOYMENT.md`. Live Paystack execution remains disabled pending merchant production config and operator sign-off.
