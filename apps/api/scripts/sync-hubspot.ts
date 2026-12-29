import { PrismaClient } from '@refund-pilot/database';
import { env } from '../src/config.js';
import { HubSpotCaseSync } from '../src/modules/hubspot/service.js';

if (!env.HUBSPOT_SERVICE_KEY) throw new Error('HUBSPOT_SERVICE_KEY is not configured.');

const database = new PrismaClient();
const sync = new HubSpotCaseSync(database, env.HUBSPOT_SERVICE_KEY, {
  pipelineId: env.HUBSPOT_TICKET_PIPELINE_ID,
  stages: {
    new: env.HUBSPOT_TICKET_STAGE_NEW,
    waitingOnContact: env.HUBSPOT_TICKET_STAGE_WAITING_ON_CONTACT,
    waitingOnUs: env.HUBSPOT_TICKET_STAGE_WAITING_ON_US,
    closed: env.HUBSPOT_TICKET_STAGE_CLOSED,
  },
});

let synced = 0;
let failed = 0;
try {
  while (true) {
    const result = await sync.syncChangedCases();
    synced += result.synced;
    failed += result.failed;
    if (result.candidates === 0) break;
  }
  console.log(JSON.stringify({ synced, failed }));
  if (failed > 0) process.exitCode = 1;
} finally {
  await database.$disconnect();
}
