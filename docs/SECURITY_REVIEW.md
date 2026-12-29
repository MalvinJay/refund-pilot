# Phase 6 — Security review

Date: 2026-12-29  
Scope: RefundPilot modular monolith after Phases 1–5 (intake → investigation → approval → Paystack sandbox refunds → notifications → HubSpot sync).  
Live payment execution remains disabled.

## Summary

Controls for staff OIDC, RBAC on financial decisions, Paystack HMAC webhooks, Pub/Sub OIDC, integration API keys, and sandbox/live key isolation are in place. Phase 6 hardening closed the highest remaining HTTP-edge gaps: rate limits on public integration/webhook routes, production CORS origin requirements, request correlation IDs, sanitized error responses, and redaction of the integration key header.

## Inventory (existing controls)

| Area                                                | Status  | Location                                                                      |
| --------------------------------------------------- | ------- | ----------------------------------------------------------------------------- |
| Staff Google OIDC + provisioned users               | Present | `apps/api/src/modules/staff-auth/middleware.ts`                               |
| Refund-approver RBAC + identity attestation         | Present | `apps/api/src/modules/approvals/service.ts`, `refund-domain/authorization.ts` |
| Helmet + `x-powered-by` disabled                    | Present | `apps/api/src/app.ts`                                                         |
| Paystack webhook HMAC (raw body, timing-safe)       | Present | `apps/api/src/modules/payments/paystack-webhook.ts`                           |
| Gmail Pub/Sub OIDC audience + service account       | Present | `apps/api/src/modules/gmail/service.ts`                                       |
| Integration API key (timing-safe)                   | Present | `apps/api/src/modules/email-intake/router.ts`                                 |
| Zod validation on decisions / intake / webhooks     | Present | approval, intake, webhook routers                                             |
| `sk_test_` / `sk_live_` + local DB guards           | Present | `apps/api/src/config.ts`                                                      |
| Guarded `ALLOW_*` operator CLIs                     | Present | `apps/api/scripts/*`                                                          |
| Prompt-injection resistant AI instructions + schema | Present | `apps/api/src/modules/email-analysis/analyzer.ts`                             |
| Pino redaction of Authorization / Cookie            | Present | `apps/api/src/app.ts`                                                         |
| Append-only audit events                            | Present | domain services                                                               |

## Findings and remediation

| Severity | Finding                                                          | Remediation                                                                                            |
| -------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| High     | No rate limits on webhook / Gmail integration endpoints          | Added IP rate limiters (`apps/api/src/http/rate-limit.ts`); wired on Paystack webhook and Gmail routes |
| High     | Open CORS in all environments                                    | `DASHBOARD_ORIGINS` config; required in production (`config.ts`, `http/cors.ts`)                       |
| Medium   | No HTTP correlation ID                                           | `x-correlation-id` middleware + pino custom prop (`http/correlation.ts`)                               |
| Medium   | Unhandled errors could leak details                              | Central sanitized error handler (`http/error-handler.ts`)                                              |
| Medium   | Gmail push auth/payload failures used generic `next(error)`      | Typed `PubSubAuthenticationError` / `PubSubPayloadError` with stable codes                             |
| Low      | Integration key not in pino redact list                          | Added `req.headers.x-integration-key`                                                                  |
| Accepted | CSRF                                                             | N/A for bearer-token GIS auth (no cookie session)                                                      |
| Accepted | Case list/detail for any provisioned staff                       | Intentional for support workflow; financial mutations remain role-gated                                |
| Open     | Production secret manager / TLS termination                      | Deployment concern — document in runbooks; not application-code                                        |
| Open     | Retention / deletion policy for email bodies                     | Still an open PRD question; no automated purge yet                                                     |
| Open     | External metrics / alerting backends (Datadog, CloudWatch, etc.) | In-process counters + `GET /api/v1/ops/snapshot` ship for demo; wire host backends at deploy time      |

## Test coverage (security-relevant)

- Staff auth required / unverified / unprovisioned — `staff-auth/middleware.test.ts`
- Unauthorized approval — `approvals/service.test.ts`, `authorization.test.ts`
- Invalid / replayed Paystack webhooks — `payments/paystack-webhook.test.ts`
- Integration key rejection — `app.test.ts`
- Correlation ID + webhook rate limit + sanitized 500 — `http/security.test.ts`
- Ops snapshot alerts without PII — `observability/ops-snapshot.test.ts`
- Worker timeout / crash recovery / permanent 4xx — `payments/refund-operation-worker.test.ts`
- Notification UNKNOWN without blind retry — `notifications/router.test.ts`

## Residual operator checklist (before live payments)

1. Confirm merchant production Paystack account, currency, and channels.
2. Set `DASHBOARD_ORIGINS` to the real dashboard origin(s).
3. Keep `PAYSTACK_REFUND_EXECUTION_ENABLED=false` until sandbox acceptance and ops runbooks are signed off.
4. Store secrets outside git (host secret manager / environment); rotate test keys used during sandbox work.
5. Restrict staff provisioning; remove temporary `ALLOW_*` usage after local setup.
6. Monitor webhook signature failures, refund `NEEDS_ATTENTION`, and notification `UNKNOWN` deliveries.
