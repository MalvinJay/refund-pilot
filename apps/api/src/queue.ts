import { Queue, Worker, type ConnectionOptions } from 'bullmq';

export const OUTBOX_QUEUE_NAME = 'outbox-dispatch';

export function createOutboxQueue(connection: ConnectionOptions): Queue {
  return new Queue(OUTBOX_QUEUE_NAME, { connection });
}

export function createOutboxWorker(connection: ConnectionOptions): Worker {
  return new Worker(
    OUTBOX_QUEUE_NAME,
    async () => {
      // Milestone 2: dispatch durable outbox events after the domain model exists.
    },
    { connection },
  );
}
