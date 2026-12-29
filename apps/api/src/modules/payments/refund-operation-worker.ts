import { CaseStatus, Prisma, PrismaClient, RefundOperationStatus } from '@refund-pilot/database';
import { processMetrics } from '../../observability/metrics.js';

type ProviderRefund = {
  id?: number | string;
  reference?: string;
  amount?: number;
  currency?: string;
  status?: string;
};
type ProviderEnvelope = { status?: boolean; data?: ProviderRefund | ProviderRefund[] };

class RetryableProviderError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function unwrap(payload: ProviderEnvelope): ProviderRefund | undefined {
  return Array.isArray(payload.data) ? payload.data[0] : payload.data;
}

function mapStatus(status?: string): RefundOperationStatus {
  switch (status?.toLowerCase()) {
    case 'pending':
    case 'processing':
      return RefundOperationStatus.PROCESSING;
    case 'processed':
      return RefundOperationStatus.COMPLETED;
    case 'failed':
      return RefundOperationStatus.FAILED;
    case 'needs-attention':
      return RefundOperationStatus.NEEDS_ATTENTION;
    default:
      return RefundOperationStatus.PENDING_RECONCILIATION;
  }
}

function mapCaseStatus(status: RefundOperationStatus): CaseStatus {
  switch (status) {
    case RefundOperationStatus.PROCESSING:
      return CaseStatus.PROCESSING;
    case RefundOperationStatus.COMPLETED:
      return CaseStatus.COMPLETED;
    case RefundOperationStatus.FAILED:
      return CaseStatus.FAILED;
    case RefundOperationStatus.NEEDS_ATTENTION:
    case RefundOperationStatus.PENDING_RECONCILIATION:
      return CaseStatus.PENDING_RECONCILIATION;
    case RefundOperationStatus.CREATED:
      return CaseStatus.APPROVED;
  }
}

function statusDelay(status: RefundOperationStatus, attemptCount: number): number {
  if (status === RefundOperationStatus.PROCESSING) return 5 * 60_000;
  return Math.min(30 * 60_000, 5_000 * 2 ** Math.min(attemptCount, 9));
}

/** Durable DB-backed dispatch/reconciliation; leases expire so another process can recover work. */
export class RefundOperationWorker {
  private timer: ReturnType<typeof setInterval> | undefined;
  private polling = false;
  private lastSuccessfulPollAt = 0;
  private lastPollFailedAt = 0;

  constructor(
    private readonly database: PrismaClient,
    private readonly secretKey: string,
    private readonly onError: (message: string, error: unknown) => void = console.error,
  ) {}

  start(intervalMs = 5_000): void {
    if (this.timer) return;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), intervalMs);
  }

  /** Single poll cycle for tests and manual recovery without starting the interval. */
  async runOnce(): Promise<void> {
    await this.poll();
  }

  isHealthy(): boolean {
    return Boolean(
      this.timer &&
        Date.now() - this.lastSuccessfulPollAt < 30_000 &&
        this.lastPollFailedAt <= this.lastSuccessfulPollAt,
    );
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    while (this.polling) await new Promise((resolve) => setTimeout(resolve, 50));
  }

  private async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const ids = await this.database.$transaction(async (tx) =>
        tx.$queryRaw<{ id: string }[]>(Prisma.sql`
          WITH ready AS (
            SELECT "id"
            FROM "RefundOperation"
            WHERE "status" IN ('CREATED', 'PROCESSING', 'PENDING_RECONCILIATION')
              AND "nextAttemptAt" <= NOW()
              AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= NOW())
            ORDER BY "nextAttemptAt" ASC
            FOR UPDATE SKIP LOCKED
            LIMIT 10
          )
          UPDATE "RefundOperation" AS op
          SET "leaseExpiresAt" = NOW() + INTERVAL '2 minutes',
              "attemptCount" = op."attemptCount" + 1,
              "updatedAt" = NOW()
          FROM ready
          WHERE op."id" = ready."id"
          RETURNING op."id"
        `),
      );
      this.lastSuccessfulPollAt = Date.now();
      await Promise.all(
        ids.map(async ({ id }) => {
          try {
            await this.processOne(id);
          } catch (error) {
            this.onError(`Refund operation ${id} needs retry or review`, error);
            await this.scheduleRetry(
              id,
              error instanceof RetryableProviderError ? error.code : 'worker_error',
            );
          }
        }),
      );
    } catch (error) {
      this.lastPollFailedAt = Date.now();
      this.onError('Refund operation worker poll failed', error);
    } finally {
      this.polling = false;
    }
  }

  private async lookup(reference: string): Promise<ProviderRefund | null> {
    const response = await fetch(
      `https://api.paystack.co/refund?reference=${encodeURIComponent(reference)}`,
      {
        headers: { Authorization: `Bearer ${this.secretKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!response.ok) throw new RetryableProviderError(`lookup_http_${response.status}`);
    const payload = (await response.json().catch(() => ({}))) as ProviderEnvelope;
    if (payload.status !== true) throw new RetryableProviderError('lookup_not_confirmed');
    return unwrap(payload) ?? null;
  }

  private async processOne(id: string): Promise<void> {
    const operation = await this.database.refundOperation.findUnique({
      where: { id },
      include: { transaction: true, approval: true },
    });
    if (
      !operation ||
      !operation.approval ||
      operation.approval.decision !== 'APPROVED' ||
      !operation.providerRefundReference
    ) {
      await this.markNeedsAttention(id, 'operation_missing_approval_or_reference');
      return;
    }
    if (operation.status === RefundOperationStatus.PROCESSING) {
      const refund = await this.lookup(operation.providerRefundReference);
      if (!refund) {
        await this.scheduleRetry(
          id,
          'provider_refund_not_visible_yet',
          RefundOperationStatus.PROCESSING,
        );
        return;
      }
      await this.applyProviderStatus(operation, refund);
      return;
    }

    // Always reconcile by our unique reference before sending. This recovers a crash or timeout
    // after Paystack accepted a request but before the local status transaction committed.
    const existing = await this.lookup(operation.providerRefundReference);
    if (existing) {
      await this.applyProviderStatus(operation, existing);
      return;
    }
    const response = await fetch('https://api.paystack.co/refund', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        transaction: operation.transaction.providerReference,
        amount: operation.amountMinor,
        currency: operation.currency.trim().toUpperCase(),
        reference: operation.providerRefundReference,
        merchant_note: `RefundPilot approval ${operation.approvalId}`,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const payload = (await response.json().catch(() => ({}))) as ProviderEnvelope;
    if (response.status === 409) {
      const duplicate = await this.lookup(operation.providerRefundReference);
      if (duplicate) await this.applyProviderStatus(operation, duplicate);
      else throw new RetryableProviderError('duplicate_reference_not_yet_visible');
      return;
    }
    if (!response.ok) {
      if (response.status >= 400 && response.status < 500) {
        await this.setStatus(
          operation,
          RefundOperationStatus.FAILED,
          `provider_rejected_${response.status}`,
        );
        return;
      }
      throw new RetryableProviderError(`create_http_${response.status}`);
    }
    if (payload.status !== true) throw new RetryableProviderError('create_not_confirmed');
    const refund = unwrap(payload);
    if (!refund) throw new RetryableProviderError('create_response_missing_refund');
    await this.applyProviderStatus(operation, refund);
  }

  private async applyProviderStatus(
    operation: {
      id: string;
      approvalId: string | null;
      status: RefundOperationStatus;
      amountMinor: number;
      currency: string;
      providerRefundReference: string | null;
    },
    refund: ProviderRefund,
  ): Promise<void> {
    if (
      refund.reference !== operation.providerRefundReference ||
      refund.amount !== operation.amountMinor ||
      refund.currency?.trim().toUpperCase() !== operation.currency.trim().toUpperCase()
    ) {
      await this.markNeedsAttention(operation.id, 'provider_refund_details_mismatch');
      return;
    }
    await this.setStatus(
      operation,
      mapStatus(refund.status),
      refund.status ?? 'unknown',
      refund.id,
    );
  }

  private async setStatus(
    operation: { id: string; approvalId: string | null; status: RefundOperationStatus },
    incoming: RefundOperationStatus,
    providerStatus: string,
    providerRefundId?: string | number,
  ): Promise<void> {
    await this.database.$transaction(async (tx) => {
      const current = await tx.refundOperation.findUnique({
        where: { id: operation.id },
        select: {
          status: true,
          lastProviderStatus: true,
          approval: { select: { supportCaseId: true } },
        },
      });
      if (!current) return;
      const terminal: RefundOperationStatus[] = [
        RefundOperationStatus.COMPLETED,
        RefundOperationStatus.FAILED,
      ];
      const currentIsFinal = terminal.includes(current.status);
      const currentNeedsAttention = current.status === RefundOperationStatus.NEEDS_ATTENTION;
      if (
        (currentIsFinal && current.status !== incoming) ||
        (currentNeedsAttention && !terminal.includes(incoming))
      ) {
        await tx.refundOperation.update({
          where: { id: operation.id },
          data: { leaseExpiresAt: null },
        });
        return;
      }
      const status = current.status === incoming ? current.status : incoming;
      await tx.refundOperation.update({
        where: { id: operation.id },
        data: {
          status,
          providerRefundId: providerRefundId === undefined ? undefined : String(providerRefundId),
          lastProviderStatus: providerStatus,
          lastErrorCode: null,
          nextAttemptAt: new Date(Date.now() + statusDelay(status, 0)),
          leaseExpiresAt: null,
        },
      });
      if (!current.approval?.supportCaseId) return;
      await tx.supportCase.update({
        where: { id: current.approval.supportCaseId },
        data: { status: mapCaseStatus(status), version: { increment: 1 } },
      });
      if (status !== current.status || providerStatus !== current.lastProviderStatus) {
        await tx.auditEvent.create({
          data: {
            supportCaseId: current.approval.supportCaseId,
            action: `refund.provider_${status.toLowerCase()}`,
            targetType: 'refund_operation',
            targetId: operation.id,
            correlationId: `refund:${operation.id}:${status}`,
            metadata: { providerStatus, providerRefundId: providerRefundId ?? null },
          },
        });
      }
      if (status !== current.status) {
        if (status === RefundOperationStatus.COMPLETED)
          processMetrics.increment('refund.completed');
        else if (status === RefundOperationStatus.FAILED) processMetrics.increment('refund.failed');
        else if (status === RefundOperationStatus.NEEDS_ATTENTION)
          processMetrics.increment('refund.needs_attention');
      }
    });
  }

  private async scheduleRetry(
    id: string,
    errorCode: string,
    status: RefundOperationStatus = RefundOperationStatus.PENDING_RECONCILIATION,
  ): Promise<void> {
    await this.database.$transaction(async (tx) => {
      const operation = await tx.refundOperation.findUnique({
        where: { id },
        include: { approval: { select: { supportCaseId: true, approverId: true } } },
      });
      if (
        !operation ||
        !['CREATED', 'PROCESSING', 'PENDING_RECONCILIATION'].includes(operation.status)
      )
        return;
      const nextAttemptAt = new Date(Date.now() + statusDelay(status, operation.attemptCount));
      await tx.refundOperation.update({
        where: { id },
        data: { status, lastErrorCode: errorCode, nextAttemptAt, leaseExpiresAt: null },
      });
      if (status !== RefundOperationStatus.PROCESSING && operation.approval?.supportCaseId) {
        await tx.supportCase.update({
          where: { id: operation.approval.supportCaseId },
          data: { status: CaseStatus.PENDING_RECONCILIATION, version: { increment: 1 } },
        });
        await tx.auditEvent.create({
          data: {
            supportCaseId: operation.approval.supportCaseId,
            actorId: operation.approval.approverId,
            action: 'refund.retry_scheduled',
            targetType: 'refund_operation',
            targetId: id,
            correlationId: `refund:${id}:retry:${operation.attemptCount}`,
            metadata: { errorCode, attemptCount: operation.attemptCount, nextAttemptAt },
          },
        });
      }
      processMetrics.increment('refund.retry_scheduled');
    });
  }

  private async markNeedsAttention(id: string, errorCode: string): Promise<void> {
    await this.database.$transaction(async (tx) => {
      const operation = await tx.refundOperation.findUnique({
        where: { id },
        select: { approval: { select: { supportCaseId: true, approverId: true } } },
      });
      await tx.refundOperation.update({
        where: { id },
        data: {
          status: RefundOperationStatus.NEEDS_ATTENTION,
          lastErrorCode: errorCode,
          leaseExpiresAt: null,
          nextAttemptAt: new Date('9999-12-31T00:00:00.000Z'),
        },
      });
      if (operation?.approval?.supportCaseId)
        await tx.supportCase.update({
          where: { id: operation.approval.supportCaseId },
          data: { status: CaseStatus.PENDING_RECONCILIATION, version: { increment: 1 } },
        });
      if (operation?.approval?.supportCaseId)
        await tx.auditEvent.create({
          data: {
            supportCaseId: operation.approval.supportCaseId,
            actorId: operation.approval.approverId,
            action: 'refund.needs_attention',
            targetType: 'refund_operation',
            targetId: id,
            correlationId: `refund:${id}:needs-attention`,
            metadata: { errorCode },
          },
        });
      processMetrics.increment('refund.needs_attention');
    });
  }
}
