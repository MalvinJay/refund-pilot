import { PrismaClient } from '@refund-pilot/database';
import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(scriptDirectory, '../../../.env') });

const databaseUrl = process.env.DATABASE_URL;
const environment = process.env.NODE_ENV;
if (environment !== 'development' || process.env.ALLOW_DEV_SEED !== 'true' || !databaseUrl) {
  throw new Error('Development seed blocked: set NODE_ENV=development and ALLOW_DEV_SEED=true.');
}
const database = new URL(databaseUrl);
if (
  !['localhost', '127.0.0.1', '::1'].includes(database.hostname) ||
  database.pathname !== '/refundpilot'
) {
  throw new Error('Development seed blocked: target must be the local refundpilot database.');
}

const prisma = new PrismaClient();
const policyName = 'DEV ONLY - Paystack GHS sample policy';
const policyRules = {
  refundWindowDays: 30,
  eligibleProductCodes: ['dev-basic', 'dev-premium'],
  currencyMinorUnitExponent: { GHS: 2 },
};
const customerEmail = 'refundpilot-demo@example.test';
const provider = 'paystack-sandbox-fixture';

try {
  const customerId = 'cus_dev_refundpilot_demo';
  const policyId = 'pol_dev_paystack_ghs_sample';
  const policyVersionId = 'polver_dev_paystack_ghs_sample_1';
  await prisma.$executeRaw`
    INSERT INTO "Customer" ("id", "email", "displayName", "updatedAt")
    VALUES (${customerId}, ${customerEmail}, 'RefundPilot Demo Customer', NOW())
    ON CONFLICT ("email") DO UPDATE SET "displayName" = EXCLUDED."displayName", "updatedAt" = NOW()
  `;
  const customerRows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Customer" WHERE "email" = ${customerEmail}
  `;
  const actualCustomerId = customerRows[0]?.id;
  if (!actualCustomerId)
    throw new Error('Could not resolve the development sample customer record.');
  await prisma.$executeRaw`
    INSERT INTO "RefundPolicy" ("id", "name") VALUES (${policyId}, ${policyName})
    ON CONFLICT ("name") DO NOTHING
  `;
  const policyRows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "RefundPolicy" WHERE "name" = ${policyName}
  `;
  const actualPolicyId = policyRows[0]?.id;
  if (!actualPolicyId) throw new Error('Could not resolve the development sample policy record.');
  const encodedRules = JSON.stringify(policyRules);
  await prisma.$executeRaw`
    INSERT INTO "RefundPolicyVersion" ("id", "policyId", "version", "effectiveFrom", "rules")
    VALUES (${policyVersionId}, ${actualPolicyId}, 1, ${new Date('2026-01-01T00:00:00.000Z')}, ${encodedRules}::jsonb)
    ON CONFLICT ("policyId", "version") DO UPDATE
    SET "effectiveFrom" = EXCLUDED."effectiveFrom", "rules" = EXCLUDED."rules"
  `;

  const now = Date.now();
  const fixtures = [
    {
      providerReference: 'RPDEV_GHS_BASIC_0001',
      status: 'SUCCEEDED' as const,
      amountMinor: 12500,
      productCode: 'dev-basic',
      purchasedAt: new Date(now - 2 * 86_400_000),
    },
    {
      providerReference: 'RPDEV_GHS_PREMIUM_0002',
      status: 'FAILED' as const,
      amountMinor: 25000,
      productCode: 'dev-premium',
      purchasedAt: new Date(now - 3 * 86_400_000),
    },
  ];
  for (const fixture of fixtures) {
    const transactionId = `txn_${fixture.providerReference.toLowerCase()}`;
    await prisma.$executeRaw`
      INSERT INTO "Transaction" ("id", "customerId", "provider", "providerReference", "status", "amountMinor", "currency", "purchasedAt", "productCode")
      VALUES (${transactionId}, ${actualCustomerId}, ${provider}, ${fixture.providerReference}, ${fixture.status}::"TransactionStatus", ${fixture.amountMinor}, 'GHS', ${fixture.purchasedAt}, ${fixture.productCode})
      ON CONFLICT ("provider", "providerReference") DO UPDATE SET
        "customerId" = EXCLUDED."customerId", "status" = EXCLUDED."status", "amountMinor" = EXCLUDED."amountMinor",
        "currency" = EXCLUDED."currency", "purchasedAt" = EXCLUDED."purchasedAt", "productCode" = EXCLUDED."productCode"
    `;
  }
  console.log(
    `Seeded local development fixtures: policy=${policyName}; customer=${customerEmail}; transactions=${fixtures.length}. No provider calls were made.`,
  );
} finally {
  await prisma.$disconnect();
}
