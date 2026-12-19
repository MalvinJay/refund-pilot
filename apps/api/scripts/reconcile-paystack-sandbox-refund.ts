import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient, type RefundOperationStatus } from '@refund-pilot/database';
import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(scriptDirectory, '../../../.env') });

const index = process.argv.indexOf('--operation-id');
const operationId = index >= 0 ? process.argv[index + 1]?.trim() : undefined;
const secretKey = process.env.PAYSTACK_SECRET_KEY;
const databaseUrl = process.env.DATABASE_URL;
if (!operationId || operationId.startsWith('--'))
  throw new Error('Usage: sandbox:reconcile-refund -- --operation-id <refund-operation-id>');
if (
  process.env.NODE_ENV !== 'development' ||
  process.env.ALLOW_PAYSTACK_SANDBOX_REFUND !== 'true' ||
  !secretKey?.startsWith('sk_test_') ||
  !databaseUrl
)
  throw new Error(
    'Sandbox reconciliation blocked: require development mode, explicit opt-in, a Paystack test key, and DATABASE_URL.',
  );

const target = new URL(databaseUrl);
if (
  !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
  target.pathname !== '/refundpilot'
)
  throw new Error('Sandbox reconciliation blocked: DATABASE_URL must target local refundpilot.');

type Refund = {
  id?: number | string;
  reference?: string;
  amount?: number;
  currency?: string;
  status?: string;
};
type Envelope = { status?: boolean; data?: Refund[] | Refund };
type OperationRow = {
  id: string;
  refundReference: string;
  amountMinor: number;
  currency: string;
  operationStatus: string;
  caseId: string;
  approverId: string;
  transactionAmountMinor: number;
};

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
  const rows = await database.$queryRawUnsafe<OperationRow[]>(
    'SELECT ro."id", ro."providerRefundReference" AS "refundReference", ro."amountMinor", ro."currency", ro."status" AS "operationStatus", sc."id" AS "caseId", a."approverId", t."amountMinor" AS "transactionAmountMinor" FROM "RefundOperation" ro JOIN "Approval" a ON a."id" = ro."approvalId" JOIN "SupportCase" sc ON sc."id" = a."supportCaseId" JOIN "Transaction" t ON t."id" = ro."transactionId" WHERE ro."id" = $1 AND t."provider" = \'paystack\' LIMIT 1',
    operationId,
  );
  const operation = rows[0];
  if (!operation) throw new Error('Paystack refund operation was not found.');
  if (!operation.refundReference)
    throw new Error('Operation has no saved Paystack refund reference.');
  if (['COMPLETED', 'FAILED'].includes(operation.operationStatus))
    throw new Error('Operation already has a final status; no provider request was made.');

  const response = await fetch(
    `https://api.paystack.co/refund?reference=${encodeURIComponent(operation.refundReference)}`,
    {
      headers: { Authorization: `Bearer ${secretKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) throw new Error(`Paystack lookup failed with HTTP ${response.status}.`);
  const payload = (await response.json()) as Envelope;
  const refund = Array.isArray(payload.data) ? payload.data[0] : undefined;
  if (
    payload.status !== true ||
    !refund ||
    refund.reference !== operation.refundReference ||
    refund.amount !== operation.amountMinor ||
    refund.currency?.trim().toUpperCase() !== operation.currency.trim().toUpperCase()
  ) {
    console.log(
      JSON.stringify({
        operationId,
        status: 'PENDING_RECONCILIATION',
        providerStatus: 'not_found_or_mismatch',
      }),
    );
    process.exitCode = 2;
  } else {
    const outcome = mapStatus(refund.status);
    await database.$transaction(async (tx) => {
      const metadata = JSON.stringify({
        providerRefundReference: operation.refundReference,
        providerRefundId: refund.id === undefined ? null : String(refund.id),
        providerStatus: refund.status ?? 'unknown',
      });
      await tx.$executeRawUnsafe(
        'UPDATE "RefundOperation" SET "status" = $1::"RefundOperationStatus", "providerRefundId" = $2, "lastProviderStatus" = $3, "updatedAt" = NOW() WHERE "id" = $4',
        outcome,
        refund.id === undefined ? null : String(refund.id),
        refund.status ?? 'unknown',
        operation.id,
      );
      await tx.$executeRawUnsafe(
        'UPDATE "SupportCase" SET "status" = $1::"CaseStatus", "version" = "version" + 1, "updatedAt" = NOW() WHERE "id" = $2',
        caseStatus(outcome),
        operation.caseId,
      );
      await tx.$executeRawUnsafe(
        'INSERT INTO "AuditEvent" ("id", "supportCaseId", "actorId", "action", "targetType", "targetId", "correlationId", "metadata", "createdAt") VALUES ($1, $2, $3, \'refund.reconciled\', \'refund_operation\', $4, $5, $6::jsonb, NOW())',
        `audit_${randomUUID()}`,
        operation.caseId,
        operation.approverId,
        operation.id,
        `refund:${operation.id}`,
        metadata,
      );
    });
    console.log(
      JSON.stringify({
        operationId,
        status: outcome,
        amountMinor: operation.amountMinor,
        transactionAmountMinor: operation.transactionAmountMinor,
        providerStatus: refund.status ?? 'unknown',
      }),
    );
  }
} finally {
  await database.$disconnect();
}
