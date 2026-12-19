import { PrismaClient } from '@refund-pilot/database';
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
  throw new Error('Usage: sandbox:verify-idempotency -- --operation-id <refund-operation-id>');
if (
  process.env.NODE_ENV !== 'development' ||
  process.env.ALLOW_PAYSTACK_SANDBOX_REFUND !== 'true' ||
  !secretKey?.startsWith('sk_test_') ||
  !databaseUrl
)
  throw new Error(
    'Sandbox idempotency check blocked: require development mode, explicit opt-in, a Paystack test key, and DATABASE_URL.',
  );

const target = new URL(databaseUrl);
if (
  !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
  target.pathname !== '/refundpilot'
)
  throw new Error('Sandbox idempotency check blocked: DATABASE_URL must target local refundpilot.');

type OperationRow = {
  id: string;
  refundReference: string;
  amountMinor: number;
  currency: string;
  transactionReference: string;
};
type Refund = {
  reference?: string;
  amount?: number;
  currency?: string;
  status?: string;
};
type Envelope = { status?: boolean; data?: Refund[] | Refund };

const database = new PrismaClient();
try {
  const rows = await database.$queryRawUnsafe<OperationRow[]>(
    'SELECT ro."id", ro."providerRefundReference" AS "refundReference", ro."amountMinor", ro."currency", t."providerReference" AS "transactionReference" FROM "RefundOperation" ro JOIN "Transaction" t ON t."id" = ro."transactionId" WHERE ro."id" = $1 AND t."provider" = \'paystack\' LIMIT 1',
    operationId,
  );
  const operation = rows[0];
  if (!operation?.refundReference) throw new Error('Saved Paystack refund operation not found.');

  const original = await fetch(
    `https://api.paystack.co/refund?reference=${encodeURIComponent(operation.refundReference)}`,
    {
      headers: { Authorization: `Bearer ${secretKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!original.ok) throw new Error(`Initial lookup failed with HTTP ${original.status}.`);
  const originalPayload = (await original.json()) as Envelope;
  const originalRefund = Array.isArray(originalPayload.data) ? originalPayload.data[0] : undefined;
  if (
    originalPayload.status !== true ||
    !originalRefund ||
    originalRefund.reference !== operation.refundReference ||
    originalRefund.amount !== operation.amountMinor ||
    originalRefund.currency?.trim().toUpperCase() !== operation.currency.trim().toUpperCase()
  )
    throw new Error(
      'Saved reference does not resolve to the expected sandbox refund; no retry sent.',
    );

  const duplicate = await fetch('https://api.paystack.co/refund', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      transaction: operation.transactionReference,
      amount: operation.amountMinor,
      currency: operation.currency,
      reference: operation.refundReference,
      merchant_note: 'RefundPilot sandbox duplicate-reference validation',
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const duplicatePayload = (await duplicate.json().catch(() => ({}))) as Envelope;
  if (duplicate.status !== 409 || duplicatePayload.status !== false)
    throw new Error(
      `Expected duplicate reference to return HTTP 409; received HTTP ${duplicate.status}. Inspect the sandbox refund list before further requests.`,
    );

  const after = await fetch(
    `https://api.paystack.co/refund?reference=${encodeURIComponent(operation.refundReference)}`,
    {
      headers: { Authorization: `Bearer ${secretKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!after.ok) throw new Error(`Post-conflict lookup failed with HTTP ${after.status}.`);
  const afterPayload = (await after.json()) as Envelope;
  const refunds = Array.isArray(afterPayload.data) ? afterPayload.data : [];
  if (
    afterPayload.status !== true ||
    refunds.length !== 1 ||
    refunds[0]?.reference !== operation.refundReference
  )
    throw new Error(
      'Post-conflict lookup did not return exactly one refund for the saved reference.',
    );

  console.log(
    JSON.stringify({
      operationId,
      duplicateResponse: duplicate.status,
      refundsForReference: refunds.length,
      providerStatus: refunds[0]?.status ?? 'unknown',
    }),
  );
} finally {
  await database.$disconnect();
}
