import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

declare global {
  namespace Express {
    interface Request {
      correlationId?: string;
    }
  }
}

const correlationPattern = /^[\w.:-]{8,128}$/;

/** Assigns a correlation ID to every request and echoes it on the response. */
export function correlationMiddleware(): RequestHandler {
  return (request, response, next) => {
    const incoming = request.header('x-correlation-id')?.trim();
    const correlationId =
      incoming && correlationPattern.test(incoming) ? incoming : randomUUID();
    request.correlationId = correlationId;
    response.setHeader('x-correlation-id', correlationId);
    next();
  };
}
