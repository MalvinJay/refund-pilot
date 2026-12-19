import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient, type RefundOperationStatus } from '@refund-pilot/database';
import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(scriptDirectory, '../../../.env') });

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value.`);
  return value.trim();
}

let caseId = argument('--case-id');
const secretKey = process.env.PAYSTACK_SECRET_KEY;
const databaseUrl = process.env.DATABASE_URL;
if (
  process.env.NODE_ENV !== 'development' ||
  process.env.ALLOW_PAYSTACK_SANDBOX_REFUND !== 'true' ||
  !secretKey?.startsWith('sk_test_') ||
  !databaseUrl
)
  throw new Error(
    'Sandbox refund blocked: require development mode, explicit opt-in, a Paystack test key, and DATABASE_URL.',
  );

const databaseTarget = new URL(databaseUrl);
if (
  !['localhost', '127.0.0.1', '[::1]'].includes(databaseTarget.hostname) ||
  databaseTarget.pathname !== '/refundpilot'
)
  throw new Error(
    'Sandbox refund blocked: DATABASE_URL must target the local refundpilot database.',
  );

type PaystackRefund = {
  id?: number | string;
  reference?: string;
  status?: string;
  amount?: number;
  currency?: string;
};
type PaystackEnvelope = { status?: boolean; data?: PaystackRefund[] | PaystackRefund };

function mapStatus(status: string | undefined): RefundOperationStatus {
  switch (status?.toLowerCase()) {
    case 'processed':
      return 'COMPLETED';
    case 'failed':
      return 'FAILED';
    case 'needs-attention':
      return 'NEEDS_ATTENTION';
    case 'pending':
    case 'processing':
      return 'PROCESSING';
    default:
      return 'PENDING_RECONCILIATION';
  }
}

function caseStatus(status: RefundOperationStatus) {
  switch (status) {
    case 'COMPLETED':
      return 'COMPLETED' as const;
    case 'FAILED':
      return 'FAILED' as const;
    case 'PROCESSING':
      return 'PROCESSING' as const;
    case 'CREATED':
      return 'APPROVED' as const;
    case 'NEEDS_ATTENTION':
    case 'PENDING_RECONCILIATION':
      return 'PENDING_RECONCILIATION' as const;
  }
}

const database = new PrismaClient();
try {
  if (!caseId) {
    const approvedCases = await database.supportCase.findMany({
      where: {
        status: 'APPROVED',
        approvals: {
          some: {
            decision: 'APPROVED',
            invalidatedAt: null,
            customerIdentityVerified: true,
            expiresAt: { gt: new Date() },
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
      take: 2,
      select: { id: true },
    });
    if (approvedCases.length !== 1)
      throw new Error('Pass --case-id when there is not exactly one eligible approved case.');
    caseId = approvedCases[0]!.id;
  }
  const supportCase = await database.supportCase.findUnique({
    where: { id: caseId },
    include: {
      approvals: {
        where: { decision: 'APPROVED', invalidatedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
        take: 1,
      },
      evaluations: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
  });
  const approval = supportCase?.approvals[0];
  const evaluation = supportCase?.evaluations[0];
  if (!supportCase || supportCase.status !== 'APPROVED' || !approval || !evaluation)
    throw new Error('Case must have a current, unexpired human approval before sandbox execution.');
  if (
    !approval.customerIdentityVerified ||
    approval.policyEvaluationId !== evaluation.id ||
    evaluation.outcome !== 'ELIGIBLE' ||
    evaluation.evaluatedAmountMinor !== approval.amountMinor ||
    evaluation.currency?.trim() !== approval.currency.trim()
  )
    throw new Error('The latest eligible evaluation must match the identity-attested approval.');

  const reference = `refundpilot_${randomUUID()}`;
  const operation = await database.$transaction(
    async (tx) => {
      const transaction = await tx.transaction.findUnique({
        where: { id: approval.transactionId },
        include: { refundOperations: true },
      });
      if (
        !transaction ||
        transaction.provider.toLowerCase() !== 'paystack' ||
        transaction.status !== 'SUCCEEDED' ||
        !supportCase.customerId ||
        transaction.customerId !== supportCase.customerId ||
        transaction.currency.trim() !== approval.currency.trim()
      )
        throw new Error(
          'Approved transaction is not a verified Paystack transaction owned by this case.',
        );
      const existingOperation = await tx.$queryRawUnsafe<{ id: string }[]>(
        'SELECT "id" FROM "RefundOperation" WHERE "approvalId" = $1 LIMIT 1',
        approval.id,
      );
      if (existingOperation.length > 0)
        throw new Error(
          'This approval already has a refund operation; reconcile it before another call.',
        );
      const reserved = transaction.refundOperations
        .filter((item) => item.status !== 'FAILED')
        .reduce((sum, item) => sum + item.amountMinor, 0);
      if (
        !Number.isSafeInteger(approval.amountMinor) ||
        approval.amountMinor <= 0 ||
        approval.amountMinor > transaction.amountMinor - reserved
      )
        throw new Error('The approved amount exceeds the remaining refundable balance.');

      const operationId = `rop_${randomUUID()}`;
      await tx.$executeRawUnsafe(
        'INSERT INTO "RefundOperation" ("id", "transactionId", "approvalId", "idempotencyKey", "amountMinor", "currency", "status", "providerRefundReference", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, \'CREATED\', $4, NOW(), NOW())',
        operationId,
        transaction.id,
        approval.id,
        reference,
        approval.amountMinor,
        approval.currency,
      );
      await tx.$executeRawUnsafe(
        'UPDATE "SupportCase" SET "status" = \'PROCESSING\', "version" = "version" + 1, "updatedAt" = NOW() WHERE "id" = $1',
        supportCase.id,
      );
      const metadata = JSON.stringify({
        approvalId: approval.id,
        transactionId: transaction.id,
        amountMinor: approval.amountMinor,
        currency: approval.currency,
        providerRefundReference: reference,
      });
      await tx.$executeRawUnsafe(
        'INSERT INTO "AuditEvent" ("id", "supportCaseId", "actorId", "action", "targetType", "targetId", "correlationId", "metadata", "createdAt") VALUES ($1, $2, $3, \'refund.operation_created\', \'refund_operation\', $4, $5, $6::jsonb, NOW())',
        `audit_${randomUUID()}`,
        supportCase.id,
        approval.approverId,
        operationId,
        `refund:${operationId}`,
        metadata,
      );
      return { id: operationId, amountMinor: approval.amountMinor, currency: approval.currency };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

  let outcome: RefundOperationStatus = 'PENDING_RECONCILIATION';
  let providerRefundId: string | undefined;
  let providerStatus: string | undefined;
  try {
    const response = await fetch('https://api.paystack.co/refund', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        transaction: (
          await database.transaction.findUniqueOrThrow({
            where: { id: approval.transactionId },
            select: { providerReference: true },
          })
        ).providerReference,
        amount: operation.amountMinor,
        currency: operation.currency,
        reference,
        merchant_note: 'RefundPilot sandbox validation',
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const payload = (await response.json().catch(() => ({}))) as PaystackEnvelope;
    let refund = Array.isArray(payload.data) ? payload.data[0] : payload.data;
    let providerConfirmed = payload.status !== false;
    if (response.status === 409) {
      const existing = await fetch(
        `https://api.paystack.co/refund?reference=${encodeURIComponent(reference)}`,
        {
          headers: { Authorization: `Bearer ${secretKey}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(15_000),
        },
      );
      const existingPayload = (await existing.json().catch(() => ({}))) as PaystackEnvelope;
      refund = Array.isArray(existingPayload.data) ? existingPayload.data[0] : undefined;
      providerConfirmed = existingPayload.status === true;
    } else if (!response.ok) {
      if (response.status >= 400 && response.status < 500) outcome = 'FAILED';
    }
    if (response.ok || response.status === 409) {
      if (
        providerConfirmed &&
        refund?.reference === reference &&
        refund.amount === operation.amountMinor &&
        refund.currency?.trim().toUpperCase() === operation.currency.trim().toUpperCase()
      ) {
        providerStatus = refund.status;
        outcome = mapStatus(refund.status);
        if (refund.id !== undefined) providerRefundId = String(refund.id);
      }
    }
  } catch {
    // A timeout or dropped connection is ambiguous; reconcile by reference before retrying.
  }

  await database.$transaction(async (tx) => {
    const providerMetadata = JSON.stringify({
      providerRefundReference: reference,
      providerRefundId: providerRefundId ?? null,
      providerStatus: providerStatus ?? 'unknown',
    });
    await tx.$executeRawUnsafe(
      'UPDATE "RefundOperation" SET "status" = $1::"RefundOperationStatus", "providerRefundId" = $2, "lastProviderStatus" = $3, "updatedAt" = NOW() WHERE "id" = $4',
      outcome,
      providerRefundId ?? null,
      providerStatus ?? 'unknown',
      operation.id,
    );
    await tx.$executeRawUnsafe(
      'UPDATE "SupportCase" SET "status" = $1::"CaseStatus", "version" = "version" + 1, "updatedAt" = NOW() WHERE "id" = $2',
      caseStatus(outcome),
      supportCase.id,
    );
    await tx.$executeRawUnsafe(
      'INSERT INTO "AuditEvent" ("id", "supportCaseId", "actorId", "action", "targetType", "targetId", "correlationId", "metadata", "createdAt") VALUES ($1, $2, $3, $4, \'refund_operation\', $5, $6, $7::jsonb, NOW())',
      `audit_${randomUUID()}`,
      supportCase.id,
      approval.approverId,
      `refund.sandbox_${outcome.toLowerCase()}`,
      operation.id,
      `refund:${operation.id}`,
      providerMetadata,
    );
  });

  console.log(
    JSON.stringify({
      operationId: operation.id,
      status: outcome,
      amountMinor: operation.amountMinor,
      currency: operation.currency,
      providerStatus: providerStatus ?? 'unknown',
    }),
  );
} finally {
  await database.$disconnect();
}
