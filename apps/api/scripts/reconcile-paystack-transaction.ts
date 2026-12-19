import { PrismaClient, TransactionStatus } from '@refund-pilot/database';
import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(scriptDirectory, '../../../.env') });

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value.`);
  return value.trim();
}

const reference = argument('--reference');
const productCodeArgument = argument('--product-code');
const secretKey = process.env.PAYSTACK_SECRET_KEY;
const databaseUrl = process.env.DATABASE_URL;

if (!reference)
  throw new Error('Usage: reconcile:paystack -- --reference <reference> [--product-code <code>]');
if (!secretKey?.startsWith('sk_test_'))
  throw new Error(
    'Reconciliation requires PAYSTACK_SECRET_KEY to be a Paystack test key (sk_test_…).',
  );
if (
  process.env.NODE_ENV !== 'development' ||
  process.env.ALLOW_PAYSTACK_RECONCILIATION !== 'true' ||
  !databaseUrl
)
  throw new Error(
    'Reconciliation blocked: use development mode, ALLOW_PAYSTACK_RECONCILIATION=true, and DATABASE_URL.',
  );

const databaseTarget = new URL(databaseUrl);
if (
  !['localhost', '127.0.0.1', '[::1]'].includes(databaseTarget.hostname) ||
  databaseTarget.pathname !== '/refundpilot'
)
  throw new Error(
    'Reconciliation blocked: DATABASE_URL must target the local refundpilot database.',
  );

type PaystackVerification = {
  status: boolean;
  message?: string;
  data?: {
    status?: string;
    currency?: string;
    reference?: string;
    amount?: number;
    paid_at?: string | null;
    transaction_date?: string;
    metadata?: unknown;
    customer?: {
      email?: string;
      customer_code?: string;
      first_name?: string | null;
      last_name?: string | null;
    };
  };
};

const response = await fetch(
  `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
  {
    method: 'GET',
    headers: { Authorization: `Bearer ${secretKey}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  },
);
if (!response.ok)
  throw new Error(`Paystack verification request failed with HTTP ${response.status}.`);
const verification = (await response.json()) as PaystackVerification;
if (!verification.status || !verification.data)
  throw new Error('Paystack did not return a successful transaction verification response.');

// Keep all provider assertions above the first database connection or write.
const verified = verification.data;
if (verified.status !== 'success') throw new Error('Verified transaction status must be success.');
if (verified.currency !== 'GHS') throw new Error('Verified transaction currency must be GHS.');
if (verified.reference !== reference)
  throw new Error('Paystack returned a different transaction reference.');
if (
  !Number.isSafeInteger(verified.amount) ||
  (verified.amount ?? 0) <= 0 ||
  (verified.amount ?? 0) > 2_147_483_647
)
  throw new Error('Paystack returned an invalid amount in minor units.');
const email = verified.customer?.email?.trim().toLowerCase();
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
  throw new Error('Paystack transaction is missing a valid customer email.');
if (!verified.customer?.customer_code?.trim())
  throw new Error('Paystack transaction is missing the customer code.');
const metadata =
  typeof verified.metadata === 'object' && verified.metadata !== null
    ? (verified.metadata as Record<string, unknown>)
    : {};
const metadataProductCode = metadata.product_code;
const productCode =
  productCodeArgument ??
  (typeof metadataProductCode === 'string' ? metadataProductCode.trim() : undefined);
if (!productCode)
  throw new Error('Provide --product-code or set data.metadata.product_code in Paystack.');
if (productCode.length > 100) throw new Error('Product code must be 100 characters or fewer.');
const purchasedAtValue = verified.paid_at ?? verified.transaction_date;
const purchasedAt = purchasedAtValue ? new Date(purchasedAtValue) : new Date(Number.NaN);
if (!Number.isFinite(purchasedAt.getTime()))
  throw new Error('Paystack returned an invalid transaction date.');

const displayName = [verified.customer?.first_name?.trim(), verified.customer?.last_name?.trim()]
  .filter(Boolean)
  .join(' ');
const prisma = new PrismaClient();
try {
  await prisma.$transaction(async (tx) => {
    const customer = await tx.customer.upsert({
      where: { email },
      create: { email, displayName: displayName || null },
      update: displayName ? { displayName } : {},
      select: { id: true },
    });
    await tx.transaction.upsert({
      where: {
        provider_providerReference: {
          provider: 'paystack',
          providerReference: verified.reference!,
        },
      },
      create: {
        customerId: customer.id,
        provider: 'paystack',
        providerReference: verified.reference!,
        status: TransactionStatus.SUCCEEDED,
        amountMinor: verified.amount!,
        currency: 'GHS',
        productCode,
        purchasedAt,
      },
      update: {
        customerId: customer.id,
        status: TransactionStatus.SUCCEEDED,
        amountMinor: verified.amount!,
        currency: 'GHS',
        productCode,
        purchasedAt,
      },
    });
  });
  console.log(
    `Reconciled verified Paystack transaction ${reference} for ${email} (${verified.amount} pesewas, GHS).`,
  );
} finally {
  await prisma.$disconnect();
}
