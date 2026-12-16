import { randomUUID } from 'node:crypto';
import type { GmailEvent } from '@refund-pilot/contracts';

type CreatedEmail = { id: string; supportCaseId: string };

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
    create(args: {
      data: { subject: string; correlationId: string; status: 'ANALYZING' };
    }): Promise<{ id: string }>;
  };
  auditEvent: {
    create(args: {
      data: {
        supportCaseId: string;
        action: string;
        targetType: string;
        targetId: string;
        correlationId: string;
        metadata: { gmailMessageId: string; gmailThreadId: string };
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

/**
 * Converts a normalized event from the controlled Gmail integration into durable
 * local state. The outbox record, rather than the HTTP request, requests analysis.
 */
export class EmailIntakeService {
  constructor(private readonly database: EmailIntakeDatabase) {}

  async ingest(event: GmailEvent): Promise<IntakeResult> {
    try {
      return await this.database.$transaction(async (transaction) => {
        const duplicate = await transaction.emailMessage.findUnique({
          where: { gmailMessageId: event.messageId },
          select: { id: true, supportCaseId: true },
        });

        if (duplicate) {
          return {
            supportCaseId: duplicate.supportCaseId,
            emailMessageId: duplicate.id,
            duplicate: true,
          };
        }

        const correlationId = randomUUID();
        const supportCase = await transaction.supportCase.create({
          data: { subject: event.subject, correlationId, status: 'ANALYZING' },
        });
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

        await Promise.all([
          transaction.auditEvent.create({
            data: {
              supportCaseId: supportCase.id,
              action: 'email.intake.accepted',
              targetType: 'email_message',
              targetId: emailMessage.id,
              correlationId,
              metadata: { gmailMessageId: event.messageId, gmailThreadId: event.threadId },
            },
          }),
          transaction.outboxEvent.create({
            data: {
              topic: 'email.analysis.requested',
              aggregateType: 'support_case',
              aggregateId: supportCase.id,
              payload: { emailMessageId: emailMessage.id, supportCaseId: supportCase.id },
            },
          }),
        ]);

        return { supportCaseId: supportCase.id, emailMessageId: emailMessage.id, duplicate: false };
      });
    } catch (error) {
      // Two simultaneous deliveries can both read before either inserts. The
      // unique constraint remains authoritative; return the winner's record.
      if (!isUniqueConstraintError(error)) throw error;

      const existing = await this.database.emailMessage.findUnique({
        where: { gmailMessageId: event.messageId },
        select: { id: true, supportCaseId: true },
      });
      if (!existing) throw error;

      return {
        supportCaseId: existing.supportCaseId,
        emailMessageId: existing.id,
        duplicate: true,
      };
    }
  }
}

function isUniqueConstraintError(error: unknown): error is { code: string } {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}
