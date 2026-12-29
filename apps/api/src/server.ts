import { PrismaClient } from '@refund-pilot/database';
import { Redis } from 'ioredis';
import { createApp } from './app.js';
import { env } from './config.js';
import { parseDashboardOrigins } from './http/cors.js';
import { EmailIntakeService } from './modules/email-intake/service.js';
import { EmailAnalysisService } from './modules/email-analysis/service.js';
import { OpenAiEmailAnalyzer } from './modules/email-analysis/analyzer.js';
import { createEmailAnalysisQueue, createEmailAnalysisWorker, OutboxDispatcher } from './queue.js';
import { DirectGmailService } from './modules/gmail/service.js';
import { CaseInvestigationService } from './modules/refund-domain/investigation.js';
import { RefundOperationWorker } from './modules/payments/refund-operation-worker.js';
import { HubSpotCaseSync } from './modules/hubspot/service.js';

const database = new PrismaClient();
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
const queueConnection = redis as unknown as import('bullmq').ConnectionOptions;
const emailAnalysisQueue = createEmailAnalysisQueue(queueConnection);
const analyzer = env.OPENAI_API_KEY
  ? new OpenAiEmailAnalyzer(env.OPENAI_API_KEY, env.OPENAI_EMAIL_ANALYSIS_MODEL)
  : undefined;
const emailAnalysisWorker = createEmailAnalysisWorker(
  queueConnection,
  new EmailAnalysisService(database, analyzer, new CaseInvestigationService(database as never)),
);
const outboxDispatcher = new OutboxDispatcher(database, emailAnalysisQueue);
const refundOperationWorker =
  env.PAYSTACK_REFUND_EXECUTION_ENABLED === 'true' && env.PAYSTACK_SECRET_KEY
    ? new RefundOperationWorker(database, env.PAYSTACK_SECRET_KEY)
    : undefined;
refundOperationWorker?.start();
if (!refundOperationWorker)
  console.error('Paystack refund execution is disabled; approval decisions are blocked.');
const outboxTimer = setInterval(
  () =>
    void outboxDispatcher
      .dispatchPending()
      .catch((error: unknown) => console.error('Outbox dispatch failed', error)),
  5_000,
);
void outboxDispatcher.dispatchPending();
const gmailConfigured = Boolean(
  env.GMAIL_MAILBOX_ADDRESS &&
    env.GOOGLE_OAUTH_CLIENT_ID &&
    env.GOOGLE_OAUTH_CLIENT_SECRET &&
    env.GMAIL_REFRESH_TOKEN &&
    env.GOOGLE_CLOUD_PROJECT_ID &&
    env.GMAIL_PUBSUB_AUDIENCE &&
    env.GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL,
);
const directGmail = gmailConfigured
  ? new DirectGmailService(database, new EmailIntakeService(database as never), {
      mailboxAddress: env.GMAIL_MAILBOX_ADDRESS!,
      clientId: env.GOOGLE_OAUTH_CLIENT_ID!,
      clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET!,
      refreshToken: env.GMAIL_REFRESH_TOKEN!,
      cloudProjectId: env.GOOGLE_CLOUD_PROJECT_ID!,
    })
  : undefined;
const app = createApp({
  database,
  redis,
  refundExecutionEnabled: env.PAYSTACK_REFUND_EXECUTION_ENABLED === 'true',
  refundQueueHasWork: async () =>
    (await database.refundOperation.count({
      where: { status: { in: ['CREATED', 'PROCESSING', 'PENDING_RECONCILIATION'] } },
    })) > 0,
  refundWorkerHealthy: () => refundOperationWorker?.isHealthy() ?? false,
  staffGoogleClientId: env.STAFF_GOOGLE_CLIENT_ID,
  paystackSecretKey: env.PAYSTACK_SECRET_KEY,
  dashboardOrigins: parseDashboardOrigins(env.DASHBOARD_ORIGINS),
  isProduction: env.NODE_ENV === 'production',
  ...(env.INTEGRATION_API_KEY
    ? {
        gmailIntake: {
          serviceKey: env.INTEGRATION_API_KEY,
          service: new EmailIntakeService(database as never),
        },
      }
    : {}),
  ...(directGmail
    ? {
        directGmail: {
          service: directGmail,
          audience: env.GMAIL_PUBSUB_AUDIENCE!,
          serviceAccountEmail: env.GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL!,
          mailboxAddress: env.GMAIL_MAILBOX_ADDRESS!,
        },
      }
    : {}),
  ...(directGmail ? { customerEmailSender: directGmail.sendCustomerEmail.bind(directGmail) } : {}),
});
const gmailWatchTimer = directGmail
  ? setInterval(
      () =>
        void directGmail
          .renewWatch()
          .catch((error: unknown) => console.error('Gmail watch renewal failed', error)),
      24 * 60 * 60 * 1_000,
    )
  : undefined;
if (directGmail) void directGmail.renewWatch();

const hubSpotSync = env.HUBSPOT_SERVICE_KEY
  ? new HubSpotCaseSync(database, env.HUBSPOT_SERVICE_KEY, {
      pipelineId: env.HUBSPOT_TICKET_PIPELINE_ID,
      stages: {
        new: env.HUBSPOT_TICKET_STAGE_NEW,
        waitingOnContact: env.HUBSPOT_TICKET_STAGE_WAITING_ON_CONTACT,
        waitingOnUs: env.HUBSPOT_TICKET_STAGE_WAITING_ON_US,
        closed: env.HUBSPOT_TICKET_STAGE_CLOSED,
      },
    })
  : undefined;
const hubSpotSyncTimer = hubSpotSync
  ? setInterval(
      () =>
        void hubSpotSync
          .syncChangedCases()
          .catch(() => console.error('HubSpot case sync cycle failed')),
      15_000,
    )
  : undefined;
if (hubSpotSync)
  void hubSpotSync.syncChangedCases().catch(() => console.error('HubSpot case sync cycle failed'));

const server = app.listen(env.API_PORT, () => {
  console.log(`RefundPilot API listening on port ${env.API_PORT}`);
});

async function close(): Promise<void> {
  server.close();
  clearInterval(outboxTimer);
  if (hubSpotSyncTimer) clearInterval(hubSpotSyncTimer);
  if (gmailWatchTimer) clearInterval(gmailWatchTimer);
  await refundOperationWorker?.stop();
  await Promise.all([
    emailAnalysisWorker.close(),
    emailAnalysisQueue.close(),
    database.$disconnect(),
    redis.quit(),
  ]);
}

process.on('SIGTERM', () => void close());
process.on('SIGINT', () => void close());
