import { beforeEach, describe, expect, it, vi } from 'vitest';
import { processMetrics } from './metrics.js';
import { buildOpsSnapshot } from './ops-snapshot.js';

describe('ops snapshot', () => {
  beforeEach(() => {
    processMetrics.reset();
  });

  it('aggregates queue counts and raises alert codes without PII', async () => {
    processMetrics.increment('webhook.signature_rejected');
    processMetrics.increment('refund.needs_attention');
    const database = {
      refundOperation: {
        count: vi
          .fn()
          .mockResolvedValueOnce(1)
          .mockResolvedValueOnce(0)
          .mockResolvedValueOnce(2)
          .mockResolvedValueOnce(3),
      },
      customerNotification: { count: vi.fn().mockResolvedValue(1) },
      supportCase: {
        count: vi.fn().mockResolvedValueOnce(4).mockResolvedValueOnce(5),
      },
    };

    const snapshot = await buildOpsSnapshot(database as never, {
      refundExecutionEnabled: true,
      refundWorkerHealthy: false,
    });

    expect(snapshot.process['webhook.signature_rejected']).toBe(1);
    expect(snapshot.process['refund.needs_attention']).toBe(1);
    expect(snapshot.queues).toEqual({
      refundCreated: 1,
      refundProcessing: 0,
      refundPendingReconciliation: 2,
      refundNeedsAttention: 3,
      notificationsUnknown: 1,
      casesPendingApproval: 4,
      casesManualReview: 5,
    });
    expect(snapshot.alerts).toEqual(
      expect.arrayContaining([
        'refund_needs_attention',
        'refund_pending_reconciliation',
        'notification_outcome_unknown',
        'refund_worker_unhealthy',
      ]),
    );
    expect(JSON.stringify(snapshot)).not.toMatch(/@/);
  });
});
