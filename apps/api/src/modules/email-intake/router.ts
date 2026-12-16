import { timingSafeEqual } from 'node:crypto';
import { gmailEventSchema } from '@refund-pilot/contracts';
import { Router } from 'express';
import { ZodError } from 'zod';
import { EmailIntakeService } from './service.js';

function hasValidServiceKey(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  return (
    providedBuffer.length === expectedBuffer.length &&
    timingSafeEqual(providedBuffer, expectedBuffer)
  );
}

export function createGmailIntakeRouter(options: {
  serviceKey: string;
  service: EmailIntakeService;
}): Router {
  const router = Router();

  router.post('/api/v1/integrations/gmail/events', async (request, response, next) => {
    if (!hasValidServiceKey(request.header('x-integration-key'), options.serviceKey)) {
      response.status(401).json({ code: 'service_authentication_required' });
      return;
    }

    try {
      const event = gmailEventSchema.parse(request.body);
      const result = await options.service.ingest(event);
      response.status(result.duplicate ? 200 : 202).json(result);
    } catch (error) {
      if (error instanceof ZodError) {
        response.status(400).json({ code: 'invalid_gmail_event' });
        return;
      }
      next(error);
    }
  });

  return router;
}
