import { createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { PrismaClient } from '@refund-pilot/database';
import { createApp } from '../src/app.js';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(scriptDirectory, '../../../.env') });

const secretKey = process.env.PAYSTACK_SECRET_KEY;
const databaseUrl = process.env.DATABASE_URL;
if (
  process.env.NODE_ENV !== 'development' ||
  process.env.ALLOW_PAYSTACK_SANDBOX_REFUND !== 'true' ||
  !secretKey?.startsWith('sk_test_') ||
  !databaseUrl
) {
  throw new Error(
    'Webhook lifecycle verification blocked: require development mode, ALLOW_PAYSTACK_SANDBOX_REFUND=true, a Paystack test key, and DATABASE_URL.',
  );
}

const databaseTarget = new URL(databaseUrl);
if (
  !['localhost', '127.0.0.1', '[::1]'].includes(databaseTarget.hostname) ||
  databaseTarget.pathname !== '/refundpilot'
) {
  throw new Error(
    'Webhook lifecycle verification blocked: DATABASE_URL must target the local refundpilot database.',
  );
}

const database = new PrismaClient();
const marker = randomUUID().replaceAll('-', '').slice(0, 12);
const refundReference = `refundpilot_whverify_${marker}`;
const transactionReference = `RPDEV_WHVERIFY_${marker}`;
const amountMinor = 1500;
const currency = 'GHS';
const providerRefundId = String(9_000_000 + Math.floor(Math.random() * 90_000));

function sign(raw: string): string {
  return createHmac('sha512', secretKey!).update(Buffer.from(raw, 'utf8')).digest('hex');
}

async function postEvent(
  baseUrl: string,
  event: string,
): Promise<{ status: number; body: { duplicate?: boolean; processed?: boolean } }> {
  const raw = JSON.stringify({
    event,
    data: {
      id: Number(providerRefundId),
      refund_reference: refundReference,
      reference: refundReference,
      transaction_reference: transactionReference,
      amount: amountMinor,
      currency,
      status: event.replace(/^refund\./, ''),
    },
  });
  const response = await fetch(`${baseUrl}/api/v1/webhooks/payments/paystack`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-paystack-signature': sign(raw),
    },
    body: raw,
  });
  return {
    status: response.status,
    body: (await response.json()) as { duplicate?: boolean; processed?: boolean },
  };
}

const results: Array<Record<string, unknown>> = [];
let caseId: string | undefined;
let operationId: string | undefined;

try {
  const [customer, policyVersion, approver] = await Promise.all([
    database.customer.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } }),
    database.refundPolicyVersion.findFirst({
      orderBy: { effectiveFrom: 'desc' },
      select: { id: true },
    }),
    database.user.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } }),
  ]);
  if (!customer || !policyVersion || !approver) {
    throw new Error(
      'Need at least one customer, policy version, and staff user. Run seed:dev and provision:staff first.',
    );
  }

  const transaction = await database.transaction.create({
    data: {
      customerId: customer.id,
      provider: 'paystack-sandbox-fixture',
      providerReference: transactionReference,
      status: 'SUCCEEDED',
      amountMinor: 10_000,
      currency,
      productCode: 'dev-basic',
      purchasedAt: new Date(),
    },
  });

  const supportCase = await database.supportCase.create({
    data: {
      status: 'APPROVED',
      subject: `[webhook-verify] ${marker}`,
      correlationId: `webhook-verify:${marker}`,
      customerId: customer.id,
    },
  });
  caseId = supportCase.id;

  const evaluation = await database.policyEvaluation.create({
    data: {
      supportCaseId: supportCase.id,
      policyVersionId: policyVersion.id,
      outcome: 'ELIGIBLE',
      reasonCodes: ['webhook_lifecycle_verification'],
      evaluatedAmountMinor: amountMinor,
      currency,
      evidence: { purpose: 'webhook_lifecycle_verification' },
    },
  });

  const approval = await database.approval.create({
    data: {
      supportCaseId: supportCase.id,
      policyEvaluationId: evaluation.id,
      transactionId: transaction.id,
      approverId: approver.id,
      decision: 'APPROVED',
      amountMinor,
      currency,
      customerIdentityVerified: true,
      expiresAt: new Date(Date.now() + 24 * 60 * 60_000),
    },
  });

  const operation = await database.refundOperation.create({
    data: {
      id: `rop_whverify_${marker}`,
      transactionId: transaction.id,
      approvalId: approval.id,
      idempotencyKey: `webhook-verify:${marker}`,
      amountMinor,
      currency,
      status: 'CREATED',
      providerRefundReference: refundReference,
      providerRefundId,
      nextAttemptAt: new Date(),
    },
  });
  operationId = operation.id;

  const app = createApp({
    database,
    redis: { ping: async () => 'PONG' } as never,
    paystackSecretKey: secretKey,
  });
  const server = createServer(app);
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Could not bind verification server.');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    for (const [event, expectedStatus, expectedCase] of [
      ['refund.processing', 'PROCESSING', 'PROCESSING'],
      ['refund.needs-attention', 'NEEDS_ATTENTION', 'PENDING_RECONCILIATION'],
      ['refund.failed', 'FAILED', 'FAILED'],
    ] as const) {
      const response = await postEvent(baseUrl, event);
      const current = await database.refundOperation.findUnique({
        where: { id: operation.id },
        select: {
          status: true,
          lastProviderStatus: true,
          approval: { select: { supportCase: { select: { status: true } } } },
        },
      });
      const ok =
        response.status === 200 &&
        response.body.processed === true &&
        current?.status === expectedStatus &&
        current.approval?.supportCase.status === expectedCase;
      results.push({
        event,
        httpStatus: response.status,
        processed: response.body.processed ?? false,
        operationStatus: current?.status ?? null,
        caseStatus: current?.approval?.supportCase.status ?? null,
        ok,
      });
      if (!ok) throw new Error(`Verification failed for ${event}`);
    }

    const replay = await postEvent(baseUrl, 'refund.failed');
    results.push({
      event: 'refund.failed.replay',
      httpStatus: replay.status,
      processed: replay.body.processed ?? false,
      duplicate: replay.body.duplicate ?? false,
      ok: replay.status === 200 && replay.body.processed === false,
    });
    if (replay.status !== 200 || replay.body.processed !== false) {
      throw new Error('Terminal replay should be accepted but ignored.');
    }
  } finally {
    await new Promise<void>((resolveClose, rejectClose) =>
      server.close((error) => (error ? rejectClose(error) : resolveClose())),
    );
  }

  console.log(JSON.stringify({ verified: true, refundReference, results }, null, 2));
} catch (error) {
  console.error(
    JSON.stringify(
      {
        verified: false,
        refundReference,
        results,
        error: error instanceof Error ? error.message : 'unknown_error',
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
} finally {
  if (operationId) {
    await database.providerEvent.deleteMany({
      where: { providerRefundReference: refundReference },
    });
    await database.auditEvent.deleteMany({
      where: { targetType: 'refund_operation', targetId: operationId },
    });
    await database.refundOperation.delete({ where: { id: operationId } }).catch(() => undefined);
  }
  if (caseId) {
    await database.approval.deleteMany({ where: { supportCaseId: caseId } });
    await database.policyEvaluation.deleteMany({ where: { supportCaseId: caseId } });
    await database.auditEvent.deleteMany({ where: { supportCaseId: caseId } });
    await database.supportCase.delete({ where: { id: caseId } }).catch(() => undefined);
  }
  await database.transaction
    .deleteMany({ where: { providerReference: transactionReference } })
    .catch(() => undefined);
  await database.$disconnect();
}
