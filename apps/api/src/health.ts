import type { PrismaClient } from '@refund-pilot/database';
import type { Redis } from 'ioredis';

export interface ReadinessDependencies {
  database: Pick<PrismaClient, '$queryRaw'>;
  redis: Pick<Redis, 'ping'>;
  refundExecutionEnabled?: boolean;
  refundQueueHasWork?: () => Promise<boolean>;
  refundWorkerHealthy?: () => boolean;
}

export async function checkReadiness(dependencies: ReadinessDependencies): Promise<void> {
  await Promise.all([dependencies.database.$queryRaw`SELECT 1`, dependencies.redis.ping()]);
  if (dependencies.refundExecutionEnabled) {
    if (dependencies.refundWorkerHealthy && !dependencies.refundWorkerHealthy())
      throw new Error('Refund operation worker is not healthy.');
  } else if (dependencies.refundExecutionEnabled === false) {
    if (dependencies.refundQueueHasWork && (await dependencies.refundQueueHasWork()))
      throw new Error('Refund operations are waiting while execution is disabled.');
    throw new Error('Paystack refund execution is disabled.');
  }
}
