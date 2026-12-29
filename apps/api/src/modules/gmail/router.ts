import { Router, type RequestHandler } from 'express';
import {
  DirectGmailService,
  PubSubAuthenticationError,
  PubSubPayloadError,
  verifyPubSubPush,
} from './service.js';

export function createDirectGmailRouter(options: {
  service: DirectGmailService;
  audience: string;
  serviceAccountEmail: string;
  mailboxAddress: string;
  rateLimit?: RequestHandler;
}): Router {
  const router = Router();
  const handlers: RequestHandler[] = [];
  if (options.rateLimit) handlers.push(options.rateLimit);
  handlers.push(async (request, response, next) => {
    try {
      await verifyPubSubPush({
        authorization: request.header('authorization'),
        audience: options.audience,
        serviceAccountEmail: options.serviceAccountEmail,
      });
      const data = request.body?.message?.data;
      if (typeof data !== 'string') throw new PubSubPayloadError();
      let notification: { emailAddress?: string; historyId?: string | number };
      try {
        notification = JSON.parse(
          Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'),
        ) as { emailAddress?: string; historyId?: string | number };
      } catch {
        throw new PubSubPayloadError();
      }
      if (
        notification.emailAddress?.toLowerCase() !== options.mailboxAddress.toLowerCase() ||
        notification.historyId === undefined ||
        notification.historyId === null ||
        String(notification.historyId).length === 0
      )
        throw new PubSubPayloadError();
      await options.service.synchronize(String(notification.historyId));
      response.status(204).end();
    } catch (error) {
      if (error instanceof PubSubAuthenticationError || error instanceof PubSubPayloadError) {
        response.status(error.status).json({ code: error.code });
        return;
      }
      next(error);
    }
  });
  router.post('/api/v1/integrations/gmail/push', ...handlers);
  return router;
}
