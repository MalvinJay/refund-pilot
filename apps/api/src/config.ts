import { config as loadEnvironment } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const sourceDirectory = dirname(fileURLToPath(import.meta.url));
loadEnvironment({ path: resolve(sourceDirectory, '../../../.env') });

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  INTEGRATION_API_KEY: z.string().min(32).optional(),
});

export const env = environmentSchema.parse(process.env);
