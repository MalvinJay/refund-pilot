import { createHmac } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(scriptDirectory, '../../../.env') });

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value.`);
  return value.trim();
}

const allowedEvents = new Set([
  'refund.pending',
  'refund.processing',
  'refund.processed',
  'refund.failed',
  'refund.needs-attention',
]);

const event = argument('--event');
const reference = argument('--reference');
const amount = argument('--amount');
const currency = (argument('--currency') ?? 'GHS').toUpperCase();
const refundId = argument('--refund-id') ?? '900001';
const transactionReference = argument('--transaction-reference');
const baseUrl = (argument('--base-url') ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const secretKey = process.env.PAYSTACK_SECRET_KEY;

if (
  process.env.NODE_ENV !== 'development' ||
  process.env.ALLOW_PAYSTACK_SANDBOX_REFUND !== 'true' ||
  !secretKey?.startsWith('sk_test_')
) {
  throw new Error(
    'Webhook injection blocked: require development mode, ALLOW_PAYSTACK_SANDBOX_REFUND=true, and a Paystack test key.',
  );
}
if (!event || !allowedEvents.has(event)) {
  throw new Error(`--event must be one of: ${[...allowedEvents].join(', ')}`);
}
if (!reference) throw new Error('--reference is required (providerRefundReference).');
if (!amount || !/^\d+$/.test(amount))
  throw new Error('--amount must be a positive integer in minor units.');

const status = event.replace(/^refund\./, '');
const payload = {
  event,
  data: {
    id: Number(refundId),
    refund_reference: reference,
    reference,
    transaction_reference: transactionReference ?? undefined,
    amount: Number(amount),
    currency,
    status,
  },
};
const body = Buffer.from(JSON.stringify(payload), 'utf8');
const signature = createHmac('sha512', secretKey).update(body).digest('hex');

const response = await fetch(`${baseUrl}/api/v1/webhooks/payments/paystack`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'x-paystack-signature': signature,
  },
  body,
});
const text = await response.text();
let parsed: unknown = text;
try {
  parsed = JSON.parse(text);
} catch {
  // keep raw text
}
console.log(JSON.stringify({ status: response.status, body: parsed }, null, 2));
if (!response.ok) process.exitCode = 1;
