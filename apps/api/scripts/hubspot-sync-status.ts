import { PrismaClient } from '@refund-pilot/database';
import '../src/config.js';

const database = new PrismaClient();
try {
  const [cases, synced, failed, waiting] = await Promise.all([
    database.supportCase.count(),
    database.hubSpotCaseSync.count({ where: { lastSyncedAt: { not: null }, lastErrorCode: null } }),
    database.hubSpotCaseSync.count({ where: { lastErrorCode: { not: null } } }),
    database.hubSpotCaseSync.count({ where: { lastSyncedAt: null } }),
  ]);
  console.log(JSON.stringify({ cases, synced, failed, waiting }));
} finally {
  await database.$disconnect();
}
