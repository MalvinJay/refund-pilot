import cors from 'cors';
import express, { type Express, type RequestHandler } from 'express';
import helmet from 'helmet';
import pinoHttpModule from 'pino-http';
import { checkReadiness, type ReadinessDependencies } from './health.js';
import { createGmailIntakeRouter } from './modules/email-intake/router.js';
import { EmailIntakeService } from './modules/email-intake/service.js';
import { createDirectGmailRouter } from './modules/gmail/router.js';
import { DirectGmailService } from './modules/gmail/service.js';
import { createApprovalRouter } from './modules/approvals/router.js';
import { createPaystackWebhookRouter } from './modules/payments/paystack-webhook.js';
import { createStaffAuthentication } from './modules/staff-auth/middleware.js';
import { createCustomerNotificationRouter } from './modules/notifications/router.js';
import type { PrismaClient } from '@refund-pilot/database';

const pinoHttp = pinoHttpModule as unknown as (options: { redact: string[] }) => RequestHandler;

type AppDependencies = ReadinessDependencies & {
  gmailIntake?: { serviceKey: string; service: EmailIntakeService };
  directGmail?: {
    service: DirectGmailService;
    audience: string;
    serviceAccountEmail: string;
    mailboxAddress: string;
  };
  staffGoogleClientId?: string;
  paystackSecretKey?: string;
  refundExecutionEnabled?: boolean;
  customerEmailSender?: (input: { to: string; subject: string; body: string }) => Promise<string>;
};

export function createApp(dependencies: AppDependencies): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors());
  app.use(pinoHttp({ redact: ['req.headers.authorization', 'req.headers.cookie'] }));
  app.use(
    createPaystackWebhookRouter(
      dependencies.database as PrismaClient,
      dependencies.paystackSecretKey,
    ),
  );
  app.use(express.json({ limit: '1mb' }));

  if (dependencies.gmailIntake) {
    app.use(createGmailIntakeRouter(dependencies.gmailIntake));
  }
  if (dependencies.directGmail) app.use(createDirectGmailRouter(dependencies.directGmail));

  const staffDatabase = dependencies.database as typeof dependencies.database &
    Pick<PrismaClient, 'user'>;
  const staffAuthentication: RequestHandler = dependencies.staffGoogleClientId
    ? createStaffAuthentication(staffDatabase, dependencies.staffGoogleClientId)
    : (_request, response) =>
        response.status(503).json({ code: 'staff_authentication_not_configured' });

  app.get('/api/v1/auth/config', (_request, response) => {
    response.json({ googleClientId: dependencies.staffGoogleClientId ?? null });
  });
  app.get('/api/v1/auth/me', staffAuthentication, (request, response) => {
    response.json({ staff: request.staffPrincipal });
  });

  app.get('/api/v1/cases', staffAuthentication, async (_request, response, next) => {
    try {
      const database = dependencies.database as typeof dependencies.database & { supportCase: any };
      const cases = await database.supportCase.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          id: true,
          subject: true,
          status: true,
          createdAt: true,
          emailMessages: {
            orderBy: { receivedAt: 'desc' },
            take: 1,
            select: { sender: true, receivedAt: true },
          },
          emailAnalyses: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { status: true, extraction: true },
          },
          evaluations: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { outcome: true, reasonCodes: true },
          },
        },
      });
      response.json({ cases });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/v1/cases/:caseId', staffAuthentication, async (request, response, next) => {
    try {
      const database = dependencies.database as typeof dependencies.database & { supportCase: any };
      const item = await database.supportCase.findUnique({
        where: { id: request.params.caseId },
        include: {
          customer: {
            select: {
              id: true,
              email: true,
              displayName: true,
              transactions: { orderBy: { purchasedAt: 'desc' } },
            },
          },
          emailMessages: {
            orderBy: { receivedAt: 'asc' },
            include: { analyses: { orderBy: { createdAt: 'desc' }, take: 1 } },
          },
          evaluations: {
            orderBy: { createdAt: 'desc' },
            include: { policyVersion: { include: { policy: true } } },
          },
          approvals: {
            orderBy: { createdAt: 'desc' },
            include: {
              approver: { select: { email: true, displayName: true } },
              refundOperation: true,
            },
          },
          audits: {
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              action: true,
              actorId: true,
              metadata: true,
              createdAt: true,
            },
          },
          notifications: { orderBy: { createdAt: 'asc' } },
        },
      });
      if (!item) return response.status(404).json({ code: 'case_not_found' });
      response.json({ case: item });
    } catch (error) {
      next(error);
    }
  });

  app.use(
    createApprovalRouter(
      dependencies.database as PrismaClient,
      staffAuthentication,
      dependencies.refundExecutionEnabled ?? false,
    ),
  );
  if (dependencies.customerEmailSender)
    app.use(
      createCustomerNotificationRouter(
        dependencies.database as PrismaClient,
        staffAuthentication,
        dependencies.customerEmailSender,
      ),
    );

  app.get('/api/v1/health/live', (_request, response) => {
    response.status(200).json({ status: 'ok' });
  });

  app.get('/api/v1/health/ready', async (_request, response) => {
    try {
      await checkReadiness(dependencies);
      response.status(200).json({ status: 'ok', checks: { database: 'ok', redis: 'ok' } });
    } catch {
      response.status(503).json({ status: 'unavailable' });
    }
  });

  return app;
}
