import type { PrismaClient } from '@refund-pilot/database';
import { processMetrics, type MetricName } from './metrics.js';

export type OpsSnapshot = {
  generatedAt: string;
  process: Record<MetricName, number>;
  queues: {
    refundCreated: number;
    refundProcessing: number;
    refundPendingReconciliation: number;
    refundNeedsAttention: number;
    notificationsUnknown: number;
    casesPendingApproval: number;
    casesManualReview: number;
  };
  alerts: string[];
};

export async function buildOpsSnapshot(
  database: Pick<
    PrismaClient,
    'refundOperation' | 'customerNotification' | 'supportCase'
  >,
  options: {
    refundExecutionEnabled: boolean;
    refundWorkerHealthy: boolean;
  },
): Promise<OpsSnapshot> {
  const [
    refundCreated,
    refundProcessing,
    refundPendingReconciliation,
    refundNeedsAttention,
    notificationsUnknown,
    casesPendingApproval,
    casesManualReview,
  ] = await Promise.all([
    database.refundOperation.count({ where: { status: 'CREATED' } }),
    database.refundOperation.count({ where: { status: 'PROCESSING' } }),
    database.refundOperation.count({ where: { status: 'PENDING_RECONCILIATION' } }),
    database.refundOperation.count({ where: { status: 'NEEDS_ATTENTION' } }),
    database.customerNotification.count({ where: { status: 'UNKNOWN' } }),
    database.supportCase.count({ where: { status: 'PENDING_APPROVAL' } }),
    database.supportCase.count({ where: { status: 'MANUAL_REVIEW' } }),
  ]);

  const alerts: string[] = [];
  if (refundNeedsAttention > 0) alerts.push('refund_needs_attention');
  if (refundPendingReconciliation > 0) alerts.push('refund_pending_reconciliation');
  if (notificationsUnknown > 0) alerts.push('notification_outcome_unknown');
  if (options.refundExecutionEnabled && !options.refundWorkerHealthy)
    alerts.push('refund_worker_unhealthy');
  if (
    !options.refundExecutionEnabled &&
    refundCreated + refundProcessing + refundPendingReconciliation > 0
  )
    alerts.push('refund_work_queued_while_execution_disabled');

  return {
    generatedAt: new Date().toISOString(),
    process: processMetrics.snapshot(),
    queues: {
      refundCreated,
      refundProcessing,
      refundPendingReconciliation,
      refundNeedsAttention,
      notificationsUnknown,
      casesPendingApproval,
      casesManualReview,
    },
    alerts,
  };
}
