import type { PrismaClient } from '@refund-pilot/database';
import type { Redis } from 'ioredis';

export interface ReadinessDependencies {
  database: Pick<PrismaClient, '$queryRaw'>;
  redis: Pick<Redis, 'ping'>;
}

export async function checkReadiness(dependencies: ReadinessDependencies): Promise<void> {
  await Promise.all([dependencies.database.$queryRaw`SELECT 1`, dependencies.redis.ping()]);
}
