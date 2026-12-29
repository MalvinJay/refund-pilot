import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { CaseStatus, Prisma, PrismaClient, RefundOperationStatus } from '@refund-pilot/database';
import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { processMetrics } from '../../observability/metrics.js';

const webhookSchema = z
  .object({ event: z.string().min(1).max(100), data: z.record(z.string(), z.unknown()) })
  .passthrough();

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function identifierValue(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  return stringValue(value);
}

function amountValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function statusForEvent(event: string): RefundOperationStatus | undefined {
  switch (event) {
    case 'refund.pending':
    case 'refund.processing':
      return RefundOperationStatus.PROCESSING;
    case 'refund.needs-attention':
      return RefundOperationStatus.NEEDS_ATTENTION;
    case 'refund.failed':
      return RefundOperationStatus.FAILED;
    case 'refund.processed':
      return RefundOperationStatus.COMPLETED;
    default:
      return undefined;
  }
}

function caseStatusForRefund(status: RefundOperationStatus): CaseStatus {
  switch (status) {
    case RefundOperationStatus.COMPLETED:
      return CaseStatus.COMPLETED;
    case RefundOperationStatus.FAILED:
      return CaseStatus.FAILED;
    case RefundOperationStatus.NEEDS_ATTENTION:
    case RefundOperationStatus.PENDING_RECONCILIATION:
      return CaseStatus.PENDING_RECONCILIATION;
    default:
      return CaseStatus.PROCESSING;
  }
}

function canApply(current: RefundOperationStatus, incoming: RefundOperationStatus): boolean {
  if (current === RefundOperationStatus.COMPLETED || current === RefundOperationStatus.FAILED)
    return false;
  if (
    current === RefundOperationStatus.NEEDS_ATTENTION ||
    current === RefundOperationStatus.PENDING_RECONCILIATION
  )
    return (
      incoming === RefundOperationStatus.COMPLETED || incoming === RefundOperationStatus.FAILED
    );
  return true;
}

export function createPaystackWebhookRouter(
  database: PrismaClient,
  secretKey: string | undefined,
  rateLimit?: RequestHandler,
): Router {
  const router = Router();
  const handlers: RequestHandler[] = [];
  if (rateLimit) handlers.push(rateLimit);
  handlers.push(
    express.raw({ type: 'application/json', limit: '1mb' }),
    async (request, response, next) => {
      if (!secretKey) return response.status(503).json({ code: 'paystack_webhook_not_configured' });
      if (!Buffer.isBuffer(request.body))
        return response.status(400).json({ code: 'invalid_webhook_body' });
      const signature = request.header('x-paystack-signature');
      if (!signature || !/^[\da-f]{128}$/i.test(signature)) {
        processMetrics.increment('webhook.signature_rejected');
        return response.status(401).json({ code: 'invalid_webhook_signature' });
      }
      const expected = createHmac('sha512', secretKey).update(request.body).digest();
      const received = Buffer.from(signature, 'hex');
      if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
        processMetrics.increment('webhook.signature_rejected');
        return response.status(401).json({ code: 'invalid_webhook_signature' });
      }

      let decoded: unknown;
      try {
        decoded = JSON.parse(request.body.toString('utf8'));
      } catch {
        return response.status(400).json({ code: 'invalid_webhook_payload' });
      }
      const parsed = webhookSchema.safeParse(decoded);
      if (!parsed.success) return response.status(400).json({ code: 'invalid_webhook_payload' });

      const { event, data } = parsed.data;
      const incomingStatus = statusForEvent(event);
      const providerRefundId = identifierValue(data.id);
      const providerRefundReference =
        stringValue(data.refund_reference) ?? stringValue(data.reference);
      const transactionReference = stringValue(data.transaction_reference);
      const amountMinor = amountValue(data.amount);
      const currency = stringValue(data.currency)?.toUpperCase();
      const eventProjection = {
        event,
        providerRefundId: providerRefundId ?? null,
        providerRefundReference: providerRefundReference ?? null,
        transactionReference: transactionReference ?? null,
        amountMinor: amountMinor ?? null,
        currency: currency ?? null,
        providerStatus: stringValue(data.status) ?? event,
      };
      const eventKey = createHash('sha256').update(JSON.stringify(eventProjection)).digest('hex');

      try {
        const result = await database.$transaction(
          async (tx) => {
            const providerEventId = `pev_${randomUUID()}`;
            await tx.$executeRawUnsafe(
              'INSERT INTO "ProviderEvent" ("id", "provider", "eventKey", "eventType", "providerRefundId", "providerRefundReference", "payload", "status") VALUES ($1, \'paystack\', $2, $3, $4, $5, $6::jsonb, \'RECEIVED\')',
              providerEventId,
              eventKey,
              event,
              providerRefundId ?? null,
              providerRefundReference ?? null,
              JSON.stringify(eventProjection),
            );
            if (!incomingStatus || !amountMinor || !currency) {
              await tx.$executeRawUnsafe(
                'UPDATE "ProviderEvent" SET "status" = \'IGNORED\', "processedAt" = NOW() WHERE "id" = $1',
                providerEventId,
              );
              return { duplicate: false, processed: false };
            }

            let operations =
              providerRefundReference || providerRefundId
                ? await tx.refundOperation.findMany({
                    where: {
                      OR: [
                        ...(providerRefundReference ? [{ providerRefundReference }] : []),
                        ...(providerRefundId ? [{ providerRefundId }] : []),
                      ],
                      currency,
                      amountMinor,
                    },
                    include: { approval: { select: { supportCaseId: true } } },
                    take: 2,
                  })
                : [];
            if (operations.length === 0 && transactionReference && amountMinor && currency) {
              operations = await tx.refundOperation.findMany({
                where: {
                  transaction: { provider: 'paystack', providerReference: transactionReference },
                  amountMinor,
                  currency,
                  status: {
                    in: [
                      RefundOperationStatus.CREATED,
                      RefundOperationStatus.PROCESSING,
                      RefundOperationStatus.NEEDS_ATTENTION,
                      RefundOperationStatus.PENDING_RECONCILIATION,
                    ],
                  },
                },
                include: { approval: { select: { supportCaseId: true } } },
                take: 2,
              });
            }

            const operation = operations.length === 1 ? operations[0] : undefined;
            if (
              !operation?.approval?.supportCaseId ||
              !canApply(operation.status, incomingStatus)
            ) {
              await tx.$executeRawUnsafe(
                'UPDATE "ProviderEvent" SET "status" = \'IGNORED\', "processedAt" = NOW() WHERE "id" = $1',
                providerEventId,
              );
              return { duplicate: false, processed: false };
            }

            await tx.refundOperation.update({
              where: { id: operation.id },
              data: {
                status: incomingStatus,
                providerRefundId: providerRefundId ?? operation.providerRefundId,
                lastProviderStatus: eventProjection.providerStatus,
                lastErrorCode: null,
                leaseExpiresAt: null,
                nextAttemptAt:
                  incomingStatus === RefundOperationStatus.PROCESSING
                    ? new Date(Date.now() + 5 * 60_000)
                    : new Date(),
              },
            });
            await tx.supportCase.update({
              where: { id: operation.approval.supportCaseId },
              data: {
                status: caseStatusForRefund(incomingStatus),
                version: { increment: 1 },
              },
            });
            await tx.auditEvent.create({
              data: {
                supportCaseId: operation.approval.supportCaseId,
                action: `refund.webhook_${incomingStatus.toLowerCase()}`,
                targetType: 'refund_operation',
                targetId: operation.id,
                correlationId: `refund:${operation.id}`,
                metadata: {
                  providerEventId,
                  event,
                  amountMinor,
                  currency,
                  providerRefundId: providerRefundId ?? null,
                  providerRefundReference: providerRefundReference ?? null,
                },
              },
            });
            await tx.$executeRawUnsafe(
              'UPDATE "ProviderEvent" SET "status" = \'PROCESSED\', "processedAt" = NOW() WHERE "id" = $1',
              providerEventId,
            );
            return { duplicate: false, processed: true };
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
        if (result) {
          if (result.duplicate) processMetrics.increment('webhook.duplicate');
          else if (result.processed) processMetrics.increment('webhook.processed');
          else processMetrics.increment('webhook.ignored');
        }
        return response.status(200).json(result);
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error) {
          const candidate = error as { code?: unknown; meta?: { code?: unknown } };
          if (candidate.code === 'P2002' || candidate.meta?.code === '23505') {
            processMetrics.increment('webhook.duplicate');
            return response.status(200).json({ duplicate: true, processed: false });
          }
        }
        next(error);
      }
    },
  );
  router.post('/api/v1/webhooks/payments/paystack', ...handlers);
  return router;
}
