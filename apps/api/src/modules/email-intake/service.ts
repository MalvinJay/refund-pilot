import { randomUUID } from 'node:crypto';
import type { GmailEvent } from '@refund-pilot/contracts';

type CreatedEmail = { id: string; supportCaseId: string };
type ExistingCase = { id: string; status: string; version: number };

type EmailIntakeTransaction = {
  emailMessage: {
    findUnique(args: {
      where: { gmailMessageId: string };
      select: { id: true; supportCaseId: true };
    }): Promise<CreatedEmail | null>;
    create(args: {
      data: {
        gmailMessageId: string;
        gmailThreadId: string;
        sender: string;
        recipients: string[];
        subject: string;
        bodyText: string;
        receivedAt: Date;
        attachments: GmailEvent['attachments'];
        supportCaseId: string;
      };
    }): Promise<CreatedEmail>;
  };
  supportCase: {
    findUnique(args: {
      where: { gmailThreadId: string };
      select: { id: true; status: true; version: true };
    }): Promise<ExistingCase | null>;
    create(args: {
      data: {
        subject: string;
        correlationId: string;
        gmailThreadId: string;
        status: 'ANALYZING';
      };
    }): Promise<{ id: string }>;
    updateMany(args: {
      where: { id: string; status: string; version: number };
      data: { status: 'ANALYZING'; version: { increment: 1 } };
    }): Promise<{ count: number }>;
  };
  auditEvent: {
    create(args: {
      data: {
        supportCaseId: string;
        action: string;
        targetType: string;
        targetId: string;
        correlationId: string;
        metadata: {
          gmailMessageId: string;
          gmailThreadId: string;
          threadContinued: boolean;
          analysisQueued: boolean;
        };
      };
    }): Promise<unknown>;
  };
  outboxEvent: {
    create(args: {
      data: {
        topic: string;
        aggregateType: string;
        aggregateId: string;
        payload: { emailMessageId: string; supportCaseId: string };
      };
    }): Promise<unknown>;
  };
};

export type EmailIntakeDatabase = {
  emailMessage: {
    findUnique(args: {
      where: { gmailMessageId: string };
      select: { id: true; supportCaseId: true };
    }): Promise<CreatedEmail | null>;
  };
  $transaction<T>(callback: (transaction: EmailIntakeTransaction) => Promise<T>): Promise<T>;
};

export type IntakeResult = {
  supportCaseId: string;
  emailMessageId: string;
  duplicate: boolean;
};

const reprocessableStatuses = new Set([
  'RECEIVED',
  'ANALYZING',
  'MANUAL_REVIEW',
  'NEEDS_INFORMATION',
  'PENDING_APPROVAL',
]);

/** Persists each message once and keeps messages from one Gmail thread on one case. */
export class EmailIntakeService {
  constructor(private readonly database: EmailIntakeDatabase) {}

  async ingest(event: GmailEvent): Promise<IntakeResult> {
    // A unique Gmail thread ID on SupportCase closes the race where different
    // messages in a new thread arrive concurrently and both try to open a case.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.database.$transaction(async (transaction) => {
          const duplicate = await transaction.emailMessage.findUnique({
            where: { gmailMessageId: event.messageId },
            select: { id: true, supportCaseId: true },
          });
          if (duplicate)
            return {
              supportCaseId: duplicate.supportCaseId,
              emailMessageId: duplicate.id,
              duplicate: true,
            };

          const threadCase = await transaction.supportCase.findUnique({
            where: { gmailThreadId: event.threadId },
            select: { id: true, status: true, version: true },
          });
          const correlationId = randomUUID();
          const supportCase = threadCase
            ? threadCase
            : await transaction.supportCase.create({
                data: {
                  subject: event.subject,
                  correlationId,
                  gmailThreadId: event.threadId,
                  status: 'ANALYZING',
                },
              });

          const analysisQueued = !threadCase || reprocessableStatuses.has(threadCase.status);
          if (threadCase && analysisQueued && threadCase.status !== 'ANALYZING') {
            const updated = await transaction.supportCase.updateMany({
              where: {
                id: threadCase.id,
                status: threadCase.status,
                version: threadCase.version,
              },
              data: { status: 'ANALYZING', version: { increment: 1 } },
            });
            if (updated.count !== 1) throw new Error('Case changed during Gmail thread intake.');
          }

          const emailMessage = await transaction.emailMessage.create({
            data: {
              gmailMessageId: event.messageId,
              gmailThreadId: event.threadId,
              sender: event.sender,
              recipients: event.recipients,
              subject: event.subject,
              bodyText: event.bodyText,
              receivedAt: event.receivedAt,
              attachments: event.attachments,
              supportCaseId: supportCase.id,
            },
          });
          await transaction.auditEvent.create({
            data: {
              supportCaseId: supportCase.id,
              action: !threadCase
                ? 'email.intake.accepted'
                : analysisQueued
                  ? 'email.thread.message_received'
                  : 'email.thread.followup_received',
              targetType: 'email_message',
              targetId: emailMessage.id,
              correlationId,
              metadata: {
                gmailMessageId: event.messageId,
                gmailThreadId: event.threadId,
                threadContinued: Boolean(threadCase),
                analysisQueued,
              },
            },
          });
          if (analysisQueued)
            await transaction.outboxEvent.create({
              data: {
                topic: 'email.analysis.requested',
                aggregateType: 'support_case',
                aggregateId: supportCase.id,
                payload: { emailMessageId: emailMessage.id, supportCaseId: supportCase.id },
              },
            });

          return {
            supportCaseId: supportCase.id,
            emailMessageId: emailMessage.id,
            duplicate: false,
          };
        });
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;
        const existing = await this.database.emailMessage.findUnique({
          where: { gmailMessageId: event.messageId },
          select: { id: true, supportCaseId: true },
        });
        if (existing)
          return {
            supportCaseId: existing.supportCaseId,
            emailMessageId: existing.id,
            duplicate: true,
          };
        if (attempt === 1) throw error;
      }
    }
    throw new Error('Could not persist the Gmail message.');
  }
}

function isUniqueConstraintError(error: unknown): error is { code: string } {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}
