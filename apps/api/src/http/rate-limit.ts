import { rateLimit, type Options, type RateLimitRequestHandler } from 'express-rate-limit';

export type RateLimiters = {
  integration: RateLimitRequestHandler;
  webhook: RateLimitRequestHandler;
};

type CreateRateLimitersOptions = {
  /** When false, limiters are no-ops (useful for tightly looped unit tests). */
  enabled?: boolean;
  integration?: Partial<Options>;
  webhook?: Partial<Options>;
};

function disabledLimiter(): RateLimitRequestHandler {
  const passThrough: RateLimitRequestHandler = ((_request, _response, next) => {
    next();
  }) as RateLimitRequestHandler;
  return passThrough;
}

/** Bounded IP rate limits for unauthenticated integration and webhook surfaces. */
export function createRateLimiters(options: CreateRateLimitersOptions = {}): RateLimiters {
  if (options.enabled === false) {
    return { integration: disabledLimiter(), webhook: disabledLimiter() };
  }

  const common = {
    standardHeaders: true as const,
    legacyHeaders: false,
    message: { code: 'rate_limit_exceeded' },
  };

  return {
    integration: rateLimit({
      windowMs: 60_000,
      limit: 60,
      ...common,
      ...options.integration,
    }),
    webhook: rateLimit({
      windowMs: 60_000,
      limit: 120,
      ...common,
      ...options.webhook,
    }),
  };
}
