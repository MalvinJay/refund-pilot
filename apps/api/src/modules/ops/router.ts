import type { PrismaClient } from '@refund-pilot/database';
import { Router, type RequestHandler } from 'express';
import { buildOpsSnapshot } from '../../observability/ops-snapshot.js';

export function createOpsRouter(
  database: PrismaClient,
  authenticate: RequestHandler,
  options: {
    refundExecutionEnabled: boolean;
    refundWorkerHealthy: () => boolean;
  },
): Router {
  const router = Router();

  router.get('/api/v1/ops/snapshot', authenticate, async (_request, response, next) => {
    try {
      const snapshot = await buildOpsSnapshot(database, {
        refundExecutionEnabled: options.refundExecutionEnabled,
        refundWorkerHealthy: options.refundWorkerHealthy(),
      });
      response.status(200).json(snapshot);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
