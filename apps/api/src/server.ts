import { PrismaClient } from '@refund-pilot/database';
import { Redis } from 'ioredis';
import { createApp } from './app.js';
import { env } from './config.js';
import { EmailIntakeService } from './modules/email-intake/service.js';

const database = new PrismaClient();
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
const app = createApp({
  database,
  redis,
  ...(env.INTEGRATION_API_KEY
    ? {
        gmailIntake: {
          serviceKey: env.INTEGRATION_API_KEY,
          service: new EmailIntakeService(database),
        },
      }
    : {}),
});

const server = app.listen(env.API_PORT, () => {
  console.log(`RefundPilot API listening on port ${env.API_PORT}`);
});

async function close(): Promise<void> {
  server.close();
  await Promise.all([database.$disconnect(), redis.quit()]);
}

process.on('SIGTERM', () => void close());
process.on('SIGINT', () => void close());
