# Operational runbooks

Use these procedures with the staff-authenticated ops snapshot at `GET /api/v1/ops/snapshot` and structured API logs (`correlationId` / `x-correlation-id`). Live Paystack execution remains off until the deployment checklist is signed off.

## Alert signals

| Alert / symptom                               | Meaning                                     | First response                                                          |
| --------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------- |
| `refund_needs_attention`                      | Durable refund stopped for human review     | Open case/refund operation; reconcile with Paystack before any resubmit |
| `refund_pending_reconciliation`               | Timeout or ambiguous provider outcome       | Wait for worker lookup/webhook; do not create a second refund           |
| `notification_outcome_unknown`                | Gmail send did not confirm delivery         | Check mailbox / Gmail API; never blind-retry the same outcome key       |
| `refund_worker_unhealthy`                     | Poll loop stalled or process crashed        | Restart API/worker process; confirm readiness recovers                  |
| `refund_work_queued_while_execution_disabled` | Approved refunds waiting with execution off | Expected in locked environments; enable only after gates                |
| Rising `webhook.signature_rejected`           | Bad secret, replay tooling, or attacker     | Rotate/verify `PAYSTACK_SECRET_KEY`; confirm webhook URL                |

## Refund `NEEDS_ATTENTION`

1. From case detail, note `providerRefundReference`, amount, currency, and `lastErrorCode`.
2. Look up the reference in Paystack (dashboard or `ALLOW_PAYSTACK_RECONCILIATION` CLI for sandbox).
3. If Paystack already shows a refund, wait for webhook/worker reconciliation — do not approve a duplicate.
4. If Paystack has no refund and the operation is safely failed, document the reason in audit notes and open a new case only when policy allows a fresh human approval.
5. Confirm the ops snapshot `refundNeedsAttention` count drops after resolution.

## Provider timeout / `PENDING_RECONCILIATION`

1. Treat the create call as ambiguous: the worker must look up by unique reference before any new POST.
2. Confirm worker health via `/api/v1/health/ready` and `refund_worker_unhealthy` alert.
3. Prefer waiting for `refund.processed` / `refund.failed` webhooks or worker lookup.
4. Escalate only if the operation remains stuck past the retry schedule and Paystack still shows no refund.

## Notification `UNKNOWN`

1. Case detail shows the notification row with `UNKNOWN` and the unique case/outcome key.
2. Search the support mailbox for the outbound message before any further send.
3. If the message exists, mark operationally delivered in notes; the API will refuse a second send for that key.
4. If no message exists, resolve Gmail credentials / quota, then use a controlled recovery path — never spam the customer from a raw retry loop.

## Webhook signature failures

1. Compare the configured secret with the Paystack dashboard webhook secret (test vs live isolation).
2. Confirm the endpoint receives raw JSON body (no proxy re-encoding) and `x-paystack-signature`.
3. Check rate-limit 429s separately from 401 signature rejects.
4. After rotation, send Paystack’s test ping and confirm `webhook.processed` or intentional `webhook.ignored` increments.

## Worker crash / restart

1. Process restart clears in-memory leases only after expiry; another instance can claim expired work.
2. Readiness fails while execution is enabled and the poll loop is unhealthy.
3. After restart, confirm `runOnce`/poll resumes and queued `CREATED` / `PENDING_RECONCILIATION` operations drain.
4. Duplicate browser approvals remain blocked by case version concurrency and active-operation checks.

## Secrets and key isolation

1. Never commit `.env` or live keys. Prefer host secret manager in deployed environments.
2. Development: `sk_test_` + local `refundpilot` database. Production: `sk_live_` only when live execution is intentionally enabled.
3. Keep `PAYSTACK_REFUND_EXECUTION_ENABLED=false` until sandbox acceptance and merchant production config are confirmed.
4. Rotate integration API keys, HubSpot keys, and OAuth refresh tokens on staff offboarding or suspected leak.
