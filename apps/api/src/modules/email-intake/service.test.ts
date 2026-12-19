import { describe, expect, it, vi } from 'vitest';
import { EmailIntakeService, type EmailIntakeDatabase } from './service.js';

const event = {
  messageId: 'gmail-message-1',
  threadId: 'gmail-thread-1',
  sender: 'customer@example.test',
  recipients: ['support@example.test'],
  subject: 'Refund request',
  bodyText: 'Please refund my order.',
  receivedAt: new Date('2026-12-16T19:30:00.000Z'),
  attachments: [],
};

function createDatabase(
  existing: { id: string; supportCaseId: string } | null = null,
  threadCase: { id: string; status: string; version: number } | null = null,
) {
  const transaction = {
    emailMessage: {
      findUnique: vi.fn().mockResolvedValue(existing),
      create: vi.fn().mockResolvedValue({ id: 'email-1', supportCaseId: 'case-1' }),
    },
    supportCase: {
      findUnique: vi.fn().mockResolvedValue(threadCase),
      create: vi.fn().mockResolvedValue({ id: 'case-1', status: 'ANALYZING', version: 1 }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auditEvent: { create: vi.fn().mockResolvedValue({}) },
    outboxEvent: { create: vi.fn().mockResolvedValue({}) },
  };
  const database: EmailIntakeDatabase = {
    emailMessage: { findUnique: vi.fn().mockResolvedValue(existing) },
    $transaction: async (callback) => callback(transaction),
  };
  return { database, transaction };
}

describe('EmailIntakeService', () => {
  it('creates a case, message, audit event, and durable analysis request together', async () => {
    const { database, transaction } = createDatabase();

    await expect(new EmailIntakeService(database).ingest(event)).resolves.toEqual({
      supportCaseId: 'case-1',
      emailMessageId: 'email-1',
      duplicate: false,
    });
    expect(transaction.supportCase.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subject: 'Refund request',
        status: 'ANALYZING',
        gmailThreadId: event.threadId,
      }),
    });
    expect(transaction.outboxEvent.create).toHaveBeenCalledWith({
      data: {
        topic: 'email.analysis.requested',
        aggregateType: 'support_case',
        aggregateId: 'case-1',
        payload: { emailMessageId: 'email-1', supportCaseId: 'case-1' },
      },
    });
  });

  it('does not create a case or enqueue analysis for a repeated Gmail message', async () => {
    const { database, transaction } = createDatabase({
      id: 'email-existing',
      supportCaseId: 'case-existing',
    });

    await expect(new EmailIntakeService(database).ingest(event)).resolves.toEqual({
      supportCaseId: 'case-existing',
      emailMessageId: 'email-existing',
      duplicate: true,
    });
    expect(transaction.supportCase.create).not.toHaveBeenCalled();
    expect(transaction.outboxEvent.create).not.toHaveBeenCalled();
  });

  it('returns the persisted message if a concurrent insert wins the unique-ID race', async () => {
    const { database } = createDatabase({ id: 'email-winning', supportCaseId: 'case-winning' });
    database.$transaction = vi.fn().mockRejectedValue({ code: 'P2002' });

    await expect(new EmailIntakeService(database).ingest(event)).resolves.toEqual({
      supportCaseId: 'case-winning',
      emailMessageId: 'email-winning',
      duplicate: true,
    });
  });
});
