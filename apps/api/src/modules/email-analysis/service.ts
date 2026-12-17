import type { EmailExtraction } from '@refund-pilot/contracts';
import { CaseStatus } from '@refund-pilot/database';
import type { EmailAnalyzer } from './analyzer.js';

type Message = {
  id: string;
  supportCaseId: string;
  sender: string;
  subject: string;
  bodyText: string;
};
export interface EmailAnalysisDatabase {
  emailMessage: {
    findUnique(args: {
      where: { id: string };
      select: { id: true; supportCaseId: true; sender: true; subject: true; bodyText: true };
    }): Promise<Message | null>;
  };
  emailAnalysis: {
    findUnique(args: {
      where: { emailMessageId: string };
      select: { id: true };
    }): Promise<{ id: string } | null>;
  };
  $transaction<T>(
    callback: (db: {
      emailAnalysis: {
        create(args: {
          data: {
            supportCaseId: string;
            emailMessageId: string;
            extraction: EmailExtraction;
            model: string | null;
            status: string;
          };
        }): Promise<unknown>;
      };
      supportCase: {
        update(args: { where: { id: string }; data: { status: CaseStatus } }): Promise<unknown>;
      };
      auditEvent: {
        create(args: {
          data: {
            supportCaseId: string;
            action: string;
            targetType: string;
            targetId: string;
            correlationId: string;
            metadata: object;
          };
        }): Promise<unknown>;
      };
    }) => Promise<T>,
  ): Promise<T>;
}

export class EmailAnalysisService {
  constructor(
    private readonly database: EmailAnalysisDatabase,
    private readonly analyzer?: EmailAnalyzer,
  ) {}

  async process(input: { emailMessageId: string; supportCaseId: string }): Promise<void> {
    if (
      await this.database.emailAnalysis.findUnique({
        where: { emailMessageId: input.emailMessageId },
        select: { id: true },
      })
    )
      return;
    const message = await this.database.emailMessage.findUnique({
      where: { id: input.emailMessageId },
      select: { id: true, supportCaseId: true, sender: true, subject: true, bodyText: true },
    });
    if (!message || message.supportCaseId !== input.supportCaseId)
      throw new Error('Email analysis target was not found');

    let extraction: EmailExtraction | null = null;
    try {
      extraction = this.analyzer ? await this.analyzer.analyze(message) : null;
    } catch {
      extraction = null;
    }
    const manualReview =
      !extraction ||
      extraction.confidence < 0.8 ||
      extraction.uncertaintyFlags.length > 0 ||
      extraction.intent === 'unknown';
    const status = manualReview ? 'manual_review' : 'extracted';
    await this.database.$transaction(async (db) => {
      await db.emailAnalysis.create({
        data: {
          supportCaseId: message.supportCaseId,
          emailMessageId: message.id,
          extraction: extraction ?? fallbackExtraction(),
          model:
            this.analyzer instanceof Object && 'model' in this.analyzer
              ? String(this.analyzer.model)
              : null,
          status,
        },
      });
      await db.supportCase.update({
        where: { id: message.supportCaseId },
        data: { status: manualReview ? CaseStatus.MANUAL_REVIEW : CaseStatus.RECEIVED },
      });
      await db.auditEvent.create({
        data: {
          supportCaseId: message.supportCaseId,
          action: manualReview ? 'email.analysis.manual_review' : 'email.analysis.completed',
          targetType: 'email_message',
          targetId: message.id,
          correlationId: `email-analysis:${message.id}`,
          metadata: { status },
        },
      });
    });
  }
}

function fallbackExtraction(): EmailExtraction {
  return {
    intent: 'unknown',
    customerEmailCandidate: null,
    transactionReferenceCandidate: null,
    productCandidate: null,
    reason: null,
    requestedAmountText: null,
    currencyCandidate: null,
    relevantDateText: null,
    confidence: 0,
    uncertaintyFlags: ['analysis_unavailable_or_invalid'],
    evidence: [],
  };
}
