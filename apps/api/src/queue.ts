import { emailAnalysisRequestedSchema } from '@refund-pilot/contracts';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import type { EmailAnalysisService } from './modules/email-analysis/service.js';

export const OUTBOX_QUEUE_NAME = 'outbox-dispatch';
export const EMAIL_ANALYSIS_QUEUE_NAME = 'email-analysis';

type OutboxEvent = { id: string; topic: string; payload: unknown };
export interface OutboxDatabase {
  outboxEvent: {
    findMany(args: {
      where: { status: 'PENDING' };
      orderBy: { createdAt: 'asc' };
      take: number;
    }): Promise<OutboxEvent[]>;
    updateMany(args: {
      where: { id: string; status: 'PENDING' };
      data: { status: 'DELIVERED'; deliveredAt: Date };
    }): Promise<unknown>;
  };
}

export function createOutboxQueue(connection: ConnectionOptions): Queue {
  return new Queue(OUTBOX_QUEUE_NAME, { connection });
}
export function createEmailAnalysisQueue(connection: ConnectionOptions): Queue {
  return new Queue(EMAIL_ANALYSIS_QUEUE_NAME, { connection });
}

/** Publishes committed domain events. Reusing the outbox id as the queue id makes dispatcher replays safe. */
export class OutboxDispatcher {
  constructor(
    private readonly database: OutboxDatabase,
    private readonly emailAnalysisQueue: Queue,
  ) {}
  async dispatchPending(): Promise<number> {
    const events = await this.database.outboxEvent.findMany({
      where: { status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
    for (const event of events) {
      if (event.topic !== 'email.analysis.requested') continue;
      emailAnalysisRequestedSchema.parse(event.payload);
      await this.emailAnalysisQueue.add(event.topic, event.payload, {
        jobId: event.id,
        attempts: 5,
        backoff: { type: 'exponential', delay: 1_000 },
        removeOnComplete: 1_000,
        removeOnFail: false,
      });
      await this.database.outboxEvent.updateMany({
        where: { id: event.id, status: 'PENDING' },
        data: { status: 'DELIVERED', deliveredAt: new Date() },
      });
    }
    return events.length;
  }
}

export function createEmailAnalysisWorker(
  connection: ConnectionOptions,
  service: EmailAnalysisService,
): Worker {
  return new Worker(
    EMAIL_ANALYSIS_QUEUE_NAME,
    async (job) => service.process(emailAnalysisRequestedSchema.parse(job.data)),
    { connection },
  );
}
