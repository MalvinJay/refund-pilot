import { config as loadEnvironment } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const sourceDirectory = dirname(fileURLToPath(import.meta.url));
loadEnvironment({ path: resolve(sourceDirectory, '../../../.env') });

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  /** Comma-separated browser origins allowed to call the dashboard API (required in production). */
  DASHBOARD_ORIGINS: z.string().optional(),
  PAYSTACK_SECRET_KEY: z.string().min(1).optional(),
  HUBSPOT_SERVICE_KEY: z.string().min(1).optional(),
  HUBSPOT_TICKET_PIPELINE_ID: z.string().min(1).default('0'),
  HUBSPOT_TICKET_STAGE_NEW: z.string().min(1).default('1'),
  HUBSPOT_TICKET_STAGE_WAITING_ON_CONTACT: z.string().min(1).default('2'),
  HUBSPOT_TICKET_STAGE_WAITING_ON_US: z.string().min(1).default('3'),
  HUBSPOT_TICKET_STAGE_CLOSED: z.string().min(1).default('4'),
  ALLOW_PAYSTACK_SANDBOX_REFUND: z.enum(['true', 'false']).default('false'),
  PAYSTACK_REFUND_EXECUTION_ENABLED: z.enum(['true', 'false']).default('false'),
  INTEGRATION_API_KEY: z.string().min(32).optional(),
  STAFF_GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  OPENAI_API_KEY: z.string().min(20).optional(),
  OPENAI_EMAIL_ANALYSIS_MODEL: z.string().min(1).default('gpt-4o-mini'),
  GMAIL_MAILBOX_ADDRESS: z.string().email().optional(),
  GOOGLE_OAUTH_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_OAUTH_CLIENT_SECRET: z.string().min(1).optional(),
  GMAIL_REFRESH_TOKEN: z.string().min(1).optional(),
  GOOGLE_CLOUD_PROJECT_ID: z.string().min(1).optional(),
  GMAIL_PUBSUB_AUDIENCE: z.string().url().optional(),
  GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL: z.string().email().optional(),
});

export const env = environmentSchema.parse(process.env);

if (env.NODE_ENV === 'production') {
  const origins = (env.DASHBOARD_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (origins.length === 0) {
    throw new Error('Production requires DASHBOARD_ORIGINS with at least one allowed origin.');
  }
}

if (env.PAYSTACK_REFUND_EXECUTION_ENABLED === 'true') {
  if (!env.PAYSTACK_SECRET_KEY) throw new Error('Refund execution requires PAYSTACK_SECRET_KEY.');
  if (env.NODE_ENV === 'development') {
    const target = new URL(env.DATABASE_URL);
    if (
      !env.PAYSTACK_SECRET_KEY.startsWith('sk_test_') ||
      !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
      target.pathname !== '/refundpilot'
    )
      throw new Error(
        'Development refund execution requires a test key and local refundpilot database.',
      );
  } else if (env.NODE_ENV === 'production' && !env.PAYSTACK_SECRET_KEY.startsWith('sk_live_')) {
    throw new Error('Production refund execution requires a live Paystack key.');
  }
}
