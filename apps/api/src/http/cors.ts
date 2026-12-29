import cors from 'cors';
import type { RequestHandler } from 'express';

/** Restricts browser origins when configured; open CORS remains for local development. */
export function createCorsMiddleware(origins: readonly string[]): RequestHandler {
  if (origins.length === 0) return cors();
  return cors({
    origin: (origin, callback) => {
      if (!origin || origins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: false,
  });
}

export function parseDashboardOrigins(value: string | undefined): string[] {
  if (!value?.trim()) return [];
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}
