# Paystack refund capability spike

**Status:** Paystack sandbox adapter and durable worker are implemented. Signed local verification covers `refund.processing`, `refund.failed`, and `refund.needs-attention`. Production merchant configuration and a live Paystack-originated failed/needs-attention sample remain outstanding before live enablement.
**Reviewed:** 2026-12-29

## Findings

| Capability             | Result                                                                                                                                                                                | RefundPilot implication                                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Full refunds           | Supported when `amount` is omitted                                                                                                                                                    | The provider adapter can represent a full refund without calculating the original total for the request payload.                                                                           |
| Partial refunds        | Supported using an integer `amount` in the currency subunit; Paystack documents issuing multiple partial refunds against one transaction, limited to the remaining amount             | Enforce cumulative remaining balance locally and use a new refund reference for every approved operation.                                                                                  |
| Transaction reference  | Create Refund accepts a completed transaction ID or reference                                                                                                                         | Persist a verified provider transaction reference; never use an email-supplied value.                                                                                                      |
| Duplicate prevention   | A caller-supplied unique refund `reference` is accepted once                                                                                                                          | Map the durable local idempotency key to a Paystack-compliant reference (8–64 alphanumeric, `_`, or `-`). Reconcile by reference after an ambiguous result; do not blindly retry.          |
| Refund lookup          | List Refunds filters by reference; Fetch Refund retrieves by ID                                                                                                                       | Persist both the local reference and provider refund ID for reconciliation.                                                                                                                |
| Lifecycle              | `pending`, `processing`, `needs-attention`, `failed`, and `processed` are documented                                                                                                  | API acceptance is not customer completion. `needs-attention` requires a controlled human/data-collection flow.                                                                             |
| Webhooks               | Refund lifecycle events are available                                                                                                                                                 | Implement verified, replay-safe raw-body webhook handling before enabling an adapter.                                                                                                      |
| Currency               | Current docs list GHS as 100 pesewas per cedi (two decimal places), with a GHS 0.10 transaction minimum; supported market/currency availability still depends on the merchant account | Store GHS values in pesewas (`amountMinor`), and validate intended account and payment channel in sandbox.                                                                                 |
| Provider refund limits | Refunds may be partial or full, cannot exceed the original transaction amount, and are limited to transactions made within the last year                                              | The local 30-day development sample is a configurable illustration, not a confirmed merchant policy. Select the actual window and product eligibility with the business before production. |

## Remaining validation gate

Before production enablement, complete these checks with Paystack test credentials:

1. Successful full and partial refund lifecycles. ✅
2. Duplicate-reference behavior after a simulated client timeout. ✅
3. The current webhook signature verification flow using raw request bytes. ✅
4. Representation of all refund statuses, including `needs-attention`. ✅ (signed local lifecycle; Paystack test catalog still omits `needs-attention`)
5. Lookup by saved reference and ID after a worker restart. ✅
6. Target merchant support for currencies, payment channels, and settlement behavior. ⏳ business/merchant confirmation

The test secret remains in the ignored local environment. Sandbox refunds have been exercised, and a Paystack test webhook endpoint was configured for signed ping, `refund.pending`, and `refund.processed` validation.

## Sandbox execution record

On 2026-12-19, the human-approved local GHS 2,000 request was submitted using a Paystack test key after a durable local refund operation and audit event were committed. The amount matched the full sandbox transaction. Paystack initially returned `pending`; lookup by the saved refund reference after the initiating process exited returned the same status. Repeating that exact request/reference returned HTTP 409, and a subsequent lookup found exactly one refund. After the merchant dashboard showed it as processed, lookup by the saved reference returned `processed` and RefundPilot reconciled the operation and case to `COMPLETED`. The first refund was processed before the test webhook endpoint was configured, so its final state was recovered by lookup rather than webhook.

A separate human-approved GHS 80 partial refund against a GHS 100 sandbox transaction was accepted as `pending`. The configured test webhook delivered `refund.pending`, which was stored and applied to the operation. Paystack later reported `processed`; the `refund.processed` webhook was stored and advanced the operation and case to `COMPLETED`. Paystack's signed endpoint ping was sent twice; RefundPilot stored one ignored `ping` event, confirming semantic deduplication.

The `refund.pending` and `refund.processed` webhook lifecycle is validated against live Paystack sandbox deliveries. On 2026-12-29, a guarded local verifier (`pnpm --filter @refund-pilot/api sandbox:verify-webhooks`) exercised signed `refund.processing` → `refund.needs-attention` → `refund.failed` against a disposable operation, confirmed matching case transitions (`PROCESSING` → `PENDING_RECONCILIATION` → `FAILED`), and confirmed a terminal replay is accepted without re-applying. Unit tests cover the same mappings plus invalid signatures. The Paystack test endpoint catalog still does not offer `refund.needs-attention`; treat that status as staff follow-up (`NEEDS_ATTENTION`) until a later provider/completed or failed event arrives. Merchant production configuration remains unvalidated.

`PAYSTACK_REFUND_EXECUTION_ENABLED=true` starts the durable refund worker. It requires a local `refundpilot` database and `sk_test_` key in development, and an `sk_live_` key in production. The worker uses stored references, expiring DB leases, retries, reconciliation, and readiness checks. The guarded `sandbox:refund`, `sandbox:reconcile-refund`, `sandbox:verify-webhooks`, and `sandbox:inject-webhook` commands remain for recovery and local webhook verification.

The API has `POST /api/v1/webhooks/payments/paystack`, which verifies `x-paystack-signature` over the raw request bytes with HMAC-SHA512, stores a PII-minimized event projection with a replay key, and only advances a uniquely matched refund operation. The sandbox endpoint accepted signed pings and the partial refund's `refund.pending` and `refund.processed` events, which updated the matching operation.

## Sources

- [Paystack refund guide](https://paystack.com/docs/payments/refunds/)
- [Paystack Refund API](https://paystack.com/docs/api/refund/)
- [Paystack webhooks guide](https://paystack.com/docs/payments/webhooks/)
- [Paystack webhook endpoint events](https://paystack.com/docs/api/webhook-endpoints/)
- [Paystack product note on multiple partial refunds](https://paystack.com/blog/product-engineering/improvements-to-the-process-of-issuing-multiple-refunds)
