import type { EmailExtraction } from '@refund-pilot/contracts';
import { CaseStatus } from '@refund-pilot/database';
import { EmailAnalyzerFailure, type EmailAnalyzer } from './analyzer.js';
import type { CaseInvestigationService } from '../refund-domain/investigation.js';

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
    findMany?(args: {
      where: { supportCaseId: string };
      orderBy: { receivedAt: 'desc' };
      take: number;
      select: { sender: true; subject: true; bodyText: true; receivedAt: true };
    }): Promise<Array<Pick<Message, 'sender' | 'subject' | 'bodyText'> & { receivedAt: Date }>>;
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
    private readonly investigation?: CaseInvestigationService,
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

    const priorMessages = await this.database.emailMessage.findMany?.({
      where: { supportCaseId: input.supportCaseId },
      orderBy: { receivedAt: 'desc' },
      take: 20,
      select: { sender: true, subject: true, bodyText: true, receivedAt: true },
    });
    const conversationText = priorMessages?.length
      ? priorMessages
          .reverse()
          .map(
            (item) =>
              `From: ${item.sender}\nDate: ${item.receivedAt.toISOString()}\nSubject: ${item.subject}\n${item.bodyText}`,
          )
          .join('\n\n--- Earlier or later customer message ---\n\n')
          .slice(-50_000)
      : message.bodyText;
    const analysisMessage = { ...message, bodyText: conversationText };

    let extraction: EmailExtraction | null = null;
    let failureCode = 'analysis_unavailable_or_invalid';
    try {
      extraction = this.analyzer ? await this.analyzer.analyze(analysisMessage) : null;
    } catch (error) {
      extraction = null;
      if (error instanceof EmailAnalyzerFailure) failureCode = error.code;
    }
    const storedExtraction = extraction ?? fallbackExtraction(analysisMessage);
    const manualReview =
      storedExtraction.confidence < 0.8 ||
      storedExtraction.uncertaintyFlags.length > 0 ||
      storedExtraction.intent === 'unknown';
    const status = manualReview ? 'manual_review' : 'extracted';
    await this.database.$transaction(async (db) => {
      await db.emailAnalysis.create({
        data: {
          supportCaseId: message.supportCaseId,
          emailMessageId: message.id,
          extraction: storedExtraction,
          model:
            extraction && this.analyzer instanceof Object && 'model' in this.analyzer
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
          action: extraction
            ? manualReview
              ? 'email.analysis.manual_review'
              : 'email.analysis.completed'
            : manualReview
              ? 'email.analysis.manual_review'
              : 'email.analysis.fallback_extracted',
          targetType: 'email_message',
          targetId: message.id,
          correlationId: `email-analysis:${message.id}`,
          metadata: { status, ...(extraction ? {} : { failureCode }) },
        },
      });
    });
    if (storedExtraction.intent === 'refund_request' && this.investigation) {
      await this.investigation.investigate({
        caseId: message.supportCaseId,
        sender: message.sender,
        extraction: storedExtraction,
      });
    }
  }
}

export function fallbackExtraction(message: Message): EmailExtraction {
  const searchable = `${message.subject}\n${message.bodyText}`;
  const statusInquiry =
    /\brefund\b.{0,30}\b(status|update|progress)\b|\b(status|update|progress)\b.{0,30}\brefund\b/i.test(
      searchable,
    );
  const intent = statusInquiry
    ? 'refund_status_enquiry'
    : /\brefund\b/i.test(searchable)
      ? 'refund_request'
      : 'unknown';
  const reference = /\bT\d{15}\b/.exec(searchable)?.[0] ?? null;
  // Prefer an amount explicitly connected to a refund. Many valid emails say
  // "refund of GHS 20" or "GHS 20 refund" without a literal "amount" label.
  const amountPattern = '([0-9][\\d,]*(?:\\.\\d{1,2})?)';
  const currencyPattern = '(?:GHS|GH₵)\\s*';
  const refundAmountMatch = new RegExp(
    `(?:\\brefund\\b[^\\r\\n]{0,80}?${currencyPattern}${amountPattern}|${currencyPattern}${amountPattern}[^\\r\\n]{0,40}?\\brefund\\b)`,
    'i',
  ).exec(searchable);
  const labeledAmountMatch = new RegExp(
    `\\bamount\\s*(?:is|of|:)?\\s*${currencyPattern}${amountPattern}`,
    'i',
  ).exec(searchable);
  const amountMatch = refundAmountMatch ?? labeledAmountMatch;
  const requestedAmountCapture = amountMatch?.[1] ?? amountMatch?.[2];
  const requestedAmountText = requestedAmountCapture?.replaceAll(',', '') ?? null;
  const completeDeterministicRequest =
    intent === 'refund_request' && Boolean(reference && requestedAmountText);
  const evidence: EmailExtraction['evidence'] = [];
  const refundQuote = /\brefund\b[^\r\n]{0,160}/i.exec(searchable)?.[0]?.trim();
  if (refundQuote) evidence.push({ field: 'intent', quote: refundQuote.slice(0, 500) });
  if (reference) evidence.push({ field: 'transactionReferenceCandidate', quote: reference });
  if (amountMatch?.[0])
    evidence.push({ field: 'requestedAmountText', quote: amountMatch[0].trim().slice(0, 500) });
  return {
    intent,
    customerEmailCandidate: message.sender.trim().toLowerCase(),
    transactionReferenceCandidate: reference,
    productCandidate: null,
    reason: null,
    requestedAmountText,
    currencyCandidate: requestedAmountText ? 'GHS' : null,
    relevantDateText: null,
    confidence: completeDeterministicRequest ? 0.9 : 0,
    uncertaintyFlags: completeDeterministicRequest ? [] : ['analysis_unavailable_or_invalid'],
    evidence,
  };
}
