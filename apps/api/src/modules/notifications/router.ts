import { PrismaClient } from '@refund-pilot/database';
import { Router, type RequestHandler } from 'express';
import { processMetrics } from '../../observability/metrics.js';

type Sender = (input: { to: string; subject: string; body: string }) => Promise<string>;

/** Sends one deterministic customer message for an already verified case outcome. */
export function createCustomerNotificationRouter(
  database: PrismaClient,
  authenticateStaff: RequestHandler,
  send: Sender,
): Router {
  const router = Router();
  router.post(
    '/api/v1/cases/:caseId/notifications',
    authenticateStaff,
    async (request, response, next) => {
      try {
        const staff = request.staffPrincipal;
        if (!staff) return response.status(401).json({ code: 'staff_authentication_required' });
        if (!staff.roles.includes('support_agent') && !staff.roles.includes('refund_approver'))
          return response.status(403).json({ code: 'customer_notification_forbidden' });
        const caseId = request.params.caseId;
        if (typeof caseId !== 'string')
          return response.status(400).json({ code: 'invalid_case_id' });
        const supportCase = await database.supportCase.findUnique({
          where: { id: caseId },
          include: {
            customer: { select: { email: true, displayName: true } },
            approvals: {
              orderBy: { createdAt: 'desc' },
              take: 1,
              include: { refundOperation: true },
            },
          },
        });
        if (!supportCase) return response.status(404).json({ code: 'case_not_found' });
        const approval = supportCase.approvals[0];
        const operation = approval?.refundOperation;
        let outcome: 'completed' | 'failed' | 'rejected' | undefined;
        if (supportCase.status === 'COMPLETED' && operation?.status === 'COMPLETED')
          outcome = 'completed';
        if (supportCase.status === 'FAILED' && operation?.status === 'FAILED') outcome = 'failed';
        if (supportCase.status === 'REJECTED' && approval?.decision === 'REJECTED')
          outcome = 'rejected';
        if (!outcome || !supportCase.customer?.email)
          return response.status(409).json({ code: 'verified_customer_outcome_required' });

        const key = `${supportCase.id}:${outcome}`;
        const existing = await database.customerNotification.findUnique({
          where: { idempotencyKey: key },
        });
        if (existing) return response.status(200).json({ notification: existing, duplicate: true });
        const name = supportCase.customer.displayName?.trim() || 'there';
        const copy = notificationCopy(outcome, name);
        const notification = await database.customerNotification.create({
          data: {
            supportCaseId: supportCase.id,
            idempotencyKey: key,
            outcome,
            recipient: supportCase.customer.email,
            ...copy,
            status: 'SENDING',
          },
        });
        await database.auditEvent.create({
          data: {
            supportCaseId: supportCase.id,
            actorId: staff.id,
            action: 'customer_notification.sending',
            targetType: 'customer_notification',
            targetId: notification.id,
            correlationId: `notification:${notification.id}`,
            metadata: { outcome },
          },
        });
        try {
          const gmailMessageId = await send({
            to: notification.recipient,
            subject: notification.subject,
            body: notification.body,
          });
          const sent = await database.customerNotification.update({
            where: { id: notification.id },
            data: { status: 'SENT', gmailMessageId, sentAt: new Date() },
          });
          await database.auditEvent.create({
            data: {
              supportCaseId: supportCase.id,
              actorId: staff.id,
              action: 'customer_notification.sent',
              targetType: 'customer_notification',
              targetId: notification.id,
              correlationId: `notification:${notification.id}`,
              metadata: { outcome, gmailMessageId },
            },
          });
          processMetrics.increment('notification.sent');
          return response.status(201).json({ notification: sent, duplicate: false });
        } catch {
          const unknown = await database.customerNotification.update({
            where: { id: notification.id },
            data: { status: 'UNKNOWN', lastErrorCode: 'gmail_send_outcome_unknown' },
          });
          await database.auditEvent.create({
            data: {
              supportCaseId: supportCase.id,
              actorId: staff.id,
              action: 'customer_notification.outcome_unknown',
              targetType: 'customer_notification',
              targetId: notification.id,
              correlationId: `notification:${notification.id}`,
              metadata: { outcome },
            },
          });
          processMetrics.increment('notification.unknown');
          return response
            .status(502)
            .json({ notification: unknown, code: 'notification_outcome_unknown' });
        }
      } catch (error) {
        next(error);
      }
    },
  );
  return router;
}

function notificationCopy(
  outcome: 'completed' | 'failed' | 'rejected',
  name: string,
): { subject: string; body: string } {
  if (outcome === 'completed') {
    return {
      subject: 'Your refund is complete',
      body: `Hello ${name},\n\nYour refund has been completed. Please allow your payment provider time to reflect it in your account.\n\nRegards,\nCustomer Support`,
    };
  }
  if (outcome === 'failed')
    return {
      subject: 'An update on your refund request',
      body: `Hello ${name},\n\nWe could not complete your refund request. Please reply to this email and our support team will help.\n\nRegards,\nCustomer Support`,
    };
  return {
    subject: 'An update on your refund request',
    body: `Hello ${name},\n\nWe reviewed your refund request and are unable to approve it. Please reply to this email if you would like more information.\n\nRegards,\nCustomer Support`,
  };
}
