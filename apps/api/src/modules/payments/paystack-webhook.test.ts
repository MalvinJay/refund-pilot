import { createHmac } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app.js';

const secretKey = 'sk_test_webhook_verification_key_for_unit_tests';

type OperationRow = {
  id: string;
  status: string;
  providerRefundId: string | null;
  approval: { supportCaseId: string };
};

function sign(body: Buffer): string {
  return createHmac('sha512', secretKey).update(body).digest('hex');
}

function createDatabaseMock(operation: OperationRow | undefined) {
  const refundOperation = {
    findMany: vi.fn().mockResolvedValue(operation ? [operation] : []),
    update: vi.fn().mockResolvedValue({}),
  };
  const supportCase = { update: vi.fn().mockResolvedValue({}) };
  const auditEvent = { create: vi.fn().mockResolvedValue({}) };
  const executeRawUnsafe = vi.fn().mockResolvedValue(1);
  const tx = { refundOperation, supportCase, auditEvent, $executeRawUnsafe: executeRawUnsafe };
  const database = {
    $queryRaw: vi.fn(),
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    ),
    refundOperation,
    supportCase,
    auditEvent,
  };
  return { database, tx };
}

async function postWebhook(
  database: unknown,
  event: string,
  data: Record<string, unknown>,
  options?: { signature?: string | null },
) {
  const app = createApp({
    database: database as never,
    redis: { ping: vi.fn() } as never,
    paystackSecretKey: secretKey,
  });
  const raw = JSON.stringify({ event, data });
  const body = Buffer.from(raw, 'utf8');
  const requestBuilder = request(app)
    .post('/api/v1/webhooks/payments/paystack')
    .set('Content-Type', 'application/json');
  if (options?.signature !== null) {
    requestBuilder.set('x-paystack-signature', options?.signature ?? sign(body));
  }
  // Send the exact UTF-8 string we signed so SuperTest does not re-encode a Buffer.
  return requestBuilder.send(raw);
}

describe('Paystack refund webhook lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects invalid signatures', async () => {
    const { database } = createDatabaseMock(undefined);
    const response = await postWebhook(
      database,
      'refund.processing',
      {
        id: 11,
        refund_reference: 'rf_test_processing',
        amount: 1000,
        currency: 'GHS',
        status: 'processing',
      },
      { signature: 'ab'.repeat(64) },
    );
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ code: 'invalid_webhook_signature' });
  });

  it('applies refund.processing to a matched open operation', async () => {
    const { database, tx } = createDatabaseMock({
      id: 'rop_1',
      status: 'CREATED',
      providerRefundId: null,
      approval: { supportCaseId: 'case_1' },
    });

    const response = await postWebhook(database, 'refund.processing', {
      id: 42,
      refund_reference: 'rf_test_processing',
      amount: 8000,
      currency: 'GHS',
      status: 'processing',
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ duplicate: false, processed: true });
    expect(tx.refundOperation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'rop_1' },
        data: expect.objectContaining({
          status: 'PROCESSING',
          providerRefundId: '42',
          lastProviderStatus: 'processing',
        }),
      }),
    );
    expect(tx.supportCase.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'case_1' },
        data: expect.objectContaining({ status: 'PROCESSING' }),
      }),
    );
    expect(tx.auditEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'refund.webhook_processing',
          targetId: 'rop_1',
        }),
      }),
    );
  });

  it('applies refund.failed and marks the case failed', async () => {
    const { database, tx } = createDatabaseMock({
      id: 'rop_2',
      status: 'PROCESSING',
      providerRefundId: '77',
      approval: { supportCaseId: 'case_2' },
    });

    const response = await postWebhook(database, 'refund.failed', {
      id: 77,
      refund_reference: 'rf_test_failed',
      amount: 2000,
      currency: 'GHS',
      status: 'failed',
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ duplicate: false, processed: true });
    expect(tx.refundOperation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED', lastProviderStatus: 'failed' }),
      }),
    );
    expect(tx.supportCase.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED' }),
      }),
    );
    expect(tx.auditEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'refund.webhook_failed' }),
      }),
    );
  });

  it('applies refund.needs-attention and parks the case for staff follow-up', async () => {
    const { database, tx } = createDatabaseMock({
      id: 'rop_3',
      status: 'PROCESSING',
      providerRefundId: '88',
      approval: { supportCaseId: 'case_3' },
    });

    const response = await postWebhook(database, 'refund.needs-attention', {
      id: 88,
      refund_reference: 'rf_test_needs_attention',
      amount: 1500,
      currency: 'GHS',
      status: 'needs-attention',
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ duplicate: false, processed: true });
    expect(tx.refundOperation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'NEEDS_ATTENTION',
          lastProviderStatus: 'needs-attention',
        }),
      }),
    );
    expect(tx.supportCase.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PENDING_RECONCILIATION' }),
      }),
    );
  });

  it('ignores terminal operations so completed refunds stay completed', async () => {
    const { database, tx } = createDatabaseMock({
      id: 'rop_4',
      status: 'COMPLETED',
      providerRefundId: '99',
      approval: { supportCaseId: 'case_4' },
    });

    const response = await postWebhook(database, 'refund.failed', {
      id: 99,
      refund_reference: 'rf_test_terminal',
      amount: 1000,
      currency: 'GHS',
      status: 'failed',
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ duplicate: false, processed: false });
    expect(tx.refundOperation.update).not.toHaveBeenCalled();
    expect(tx.supportCase.update).not.toHaveBeenCalled();
  });

  it('treats unique-constraint collisions as replayed duplicates', async () => {
    const database = {
      $queryRaw: vi.fn(),
      $transaction: vi.fn().mockRejectedValue({ code: 'P2002' }),
    };

    const response = await postWebhook(database, 'refund.processing', {
      id: 1,
      refund_reference: 'rf_dup',
      amount: 1000,
      currency: 'GHS',
      status: 'processing',
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ duplicate: true, processed: false });
  });
});
