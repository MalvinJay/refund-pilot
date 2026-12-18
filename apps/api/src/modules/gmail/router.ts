import { Router } from 'express';
import { DirectGmailService, verifyPubSubPush } from './service.js';

export function createDirectGmailRouter(options: {
  service: DirectGmailService;
  audience: string;
  serviceAccountEmail: string;
  mailboxAddress: string;
}): Router {
  const router = Router();
  router.post('/api/v1/integrations/gmail/push', async (request, response, next) => {
    try {
      await verifyPubSubPush({
        authorization: request.header('authorization'),
        audience: options.audience,
        serviceAccountEmail: options.serviceAccountEmail,
      });
      const data = request.body?.message?.data;
      if (typeof data !== 'string') throw new Error('Missing Pub/Sub notification data');
      const notification = JSON.parse(
        Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'),
      ) as { emailAddress?: string; historyId?: string | number };
      if (
        notification.emailAddress?.toLowerCase() !== options.mailboxAddress.toLowerCase() ||
        notification.historyId === undefined ||
        notification.historyId === null ||
        String(notification.historyId).length === 0
      )
        throw new Error('Unexpected Gmail mailbox notification');
      await options.service.synchronize(String(notification.historyId));
      response.status(204).end();
    } catch (error) {
      next(error);
    }
  });
  return router;
}
