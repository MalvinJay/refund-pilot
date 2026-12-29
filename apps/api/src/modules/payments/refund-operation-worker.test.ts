import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RefundOperationWorker } from './refund-operation-worker.js';

const secretKey = 'sk_test_failure_injection_worker_key';

type Operation = {
  id: string;
  status: string;
  amountMinor: number;
  currency: string;
  providerRefundReference: string;
  approvalId: string;
  attemptCount: number;
  lastProviderStatus: string | null;
  approval: { decision: string; supportCaseId: string; approverId: string };
  transaction: { providerReference: string };
};

function createDatabase(operation: Operation) {
  const refundOperation = {
    findUnique: vi.fn().mockResolvedValue(operation),
    update: vi.fn().mockResolvedValue({}),
  };
  const supportCase = { update: vi.fn().mockResolvedValue({}) };
  const auditEvent = { create: vi.fn().mockResolvedValue({}) };
  const tx = {
    refundOperation,
    supportCase,
    auditEvent,
    $queryRaw: vi.fn().mockResolvedValue([{ id: operation.id }]),
  };
  const database = {
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    ),
    refundOperation,
    supportCase,
    auditEvent,
  };
  return { database, tx, refundOperation, supportCase, auditEvent };
}

describe('refund worker failure injection', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('reconciles by lookup after an ambiguous create timeout instead of blind resubmit', async () => {
    const operation: Operation = {
      id: 'op-1',
      status: 'CREATED',
      amountMinor: 2000,
      currency: 'GHS',
      providerRefundReference: 'refundpilot_approval-1',
      approvalId: 'approval-1',
      attemptCount: 1,
      lastProviderStatus: null,
      approval: {
        decision: 'APPROVED',
        supportCaseId: 'case-1',
        approverId: 'staff-1',
      },
      transaction: { providerReference: 'txn_abc' },
    };
    const { database, refundOperation, supportCase, auditEvent } = createDatabase(operation);
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: true, data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockRejectedValueOnce(new DOMException('The operation was aborted', 'TimeoutError'));

    const worker = new RefundOperationWorker(database as never, secretKey, vi.fn());
    await worker.runOnce();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      '/refund?reference=refundpilot_approval-1',
    );
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: 'POST' });
    expect(refundOperation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'PENDING_RECONCILIATION',
          lastErrorCode: 'worker_error',
          leaseExpiresAt: null,
        }),
      }),
    );
    expect(supportCase.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PENDING_RECONCILIATION' }),
      }),
    );
    expect(auditEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'refund.retry_scheduled' }),
      }),
    );
  });

  it('recovers a crash by applying an already-accepted provider refund without creating another', async () => {
    const operation: Operation = {
      id: 'op-2',
      status: 'CREATED',
      amountMinor: 8000,
      currency: 'GHS',
      providerRefundReference: 'refundpilot_approval-2',
      approvalId: 'approval-2',
      attemptCount: 2,
      lastProviderStatus: null,
      approval: {
        decision: 'APPROVED',
        supportCaseId: 'case-2',
        approverId: 'staff-1',
      },
      transaction: { providerReference: 'txn_def' },
    };
    const { database, refundOperation, supportCase } = createDatabase(operation);
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: true,
          data: [
            {
              id: 77,
              reference: 'refundpilot_approval-2',
              amount: 8000,
              currency: 'GHS',
              status: 'processed',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const worker = new RefundOperationWorker(database as never, secretKey, vi.fn());
    await worker.runOnce();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]).not.toMatchObject({ method: 'POST' });
    expect(refundOperation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'COMPLETED',
          providerRefundId: '77',
          leaseExpiresAt: null,
        }),
      }),
    );
    expect(supportCase.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'COMPLETED' }),
      }),
    );
  });

  it('fails permanently on provider 4xx without scheduling another submission', async () => {
    const operation: Operation = {
      id: 'op-3',
      status: 'CREATED',
      amountMinor: 500,
      currency: 'GHS',
      providerRefundReference: 'refundpilot_approval-3',
      approvalId: 'approval-3',
      attemptCount: 1,
      lastProviderStatus: null,
      approval: {
        decision: 'APPROVED',
        supportCaseId: 'case-3',
        approverId: 'staff-1',
      },
      transaction: { providerReference: 'txn_ghi' },
    };
    const { database, refundOperation, supportCase } = createDatabase(operation);
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: true, data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: false, message: 'Transaction not found' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    const worker = new RefundOperationWorker(database as never, secretKey, vi.fn());
    await worker.runOnce();

    expect(refundOperation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'FAILED',
          lastProviderStatus: 'provider_rejected_400',
        }),
      }),
    );
    expect(supportCase.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED' }),
      }),
    );
  });

  it('reports unhealthy when the polling loop is stopped (crash / restart gate)', async () => {
    const { database } = createDatabase({
      id: 'op-4',
      status: 'CREATED',
      amountMinor: 100,
      currency: 'GHS',
      providerRefundReference: 'refundpilot_approval-4',
      approvalId: 'approval-4',
      attemptCount: 0,
      lastProviderStatus: null,
      approval: {
        decision: 'APPROVED',
        supportCaseId: 'case-4',
        approverId: 'staff-1',
      },
      transaction: { providerReference: 'txn_jkl' },
    });
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ status: true, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const worker = new RefundOperationWorker(database as never, secretKey, vi.fn());
    expect(worker.isHealthy()).toBe(false);
    worker.start(60_000);
    await vi.waitFor(() => {
      expect(worker.isHealthy()).toBe(true);
    });
    await worker.stop();
    expect(worker.isHealthy()).toBe(false);
  });
});
