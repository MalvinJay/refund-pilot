import { PrismaClient } from '@refund-pilot/database';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(scriptDirectory, '../../../.env') });

const database = new PrismaClient();
try {
  const rows = await database.refundOperation.findMany({
    orderBy: { updatedAt: 'desc' },
    take: 15,
    select: {
      id: true,
      status: true,
      amountMinor: true,
      currency: true,
      providerRefundReference: true,
      providerRefundId: true,
      lastProviderStatus: true,
      transaction: { select: { providerReference: true } },
      approval: { select: { supportCaseId: true } },
    },
  });
  console.log(JSON.stringify(rows, null, 2));
} finally {
  await database.$disconnect();
}
