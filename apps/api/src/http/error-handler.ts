import type { ErrorRequestHandler, Request } from 'express';

type RequestWithLog = Request & {
  log?: { error: (payload: Record<string, unknown>, message: string) => void };
};

/** Returns a stable error body and never leaks stack traces to clients. */
export function createErrorHandler(isProduction: boolean): ErrorRequestHandler {
  return (error, request, response, _next) => {
    const status =
      typeof error === 'object' &&
      error !== null &&
      'status' in error &&
      typeof error.status === 'number'
        ? error.status
        : 500;
    const code =
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      typeof error.code === 'string'
        ? error.code
        : status === 500
          ? 'internal_error'
          : 'request_failed';

    const logged = request as RequestWithLog;
    if (!isProduction) {
      logged.log?.error({ err: error, correlationId: request.correlationId }, 'Unhandled error');
    } else {
      logged.log?.error({ correlationId: request.correlationId, code, status }, 'Unhandled error');
    }

    if (response.headersSent) return;
    response.status(status >= 400 && status < 600 ? status : 500).json({
      code,
      correlationId: request.correlationId,
    });
  };
}
