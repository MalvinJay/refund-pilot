import { z } from 'zod';

export const healthStatusSchema = z.object({
  status: z.enum(['ok', 'unavailable']),
});

export type HealthStatus = z.infer<typeof healthStatusSchema>;

const emailAddressSchema = z.string().trim().email().max(320);

export const gmailEventSchema = z
  .object({
    messageId: z.string().trim().min(1).max(255),
    threadId: z.string().trim().min(1).max(255),
    sender: emailAddressSchema,
    recipients: z.array(emailAddressSchema).min(1).max(50),
    subject: z.string().trim().min(1).max(500),
    bodyText: z.string().max(100_000),
    receivedAt: z.coerce.date(),
    attachments: z
      .array(
        z.object({
          filename: z.string().trim().min(1).max(255),
          mimeType: z.string().trim().min(1).max(255),
          sizeBytes: z.number().int().nonnegative().max(25_000_000),
        }),
      )
      .max(20)
      .default([]),
  })
  .strict();

export type GmailEvent = z.infer<typeof gmailEventSchema>;

export const emailAnalysisRequestedSchema = z
  .object({
    emailMessageId: z.string().min(1),
    supportCaseId: z.string().min(1),
  })
  .strict();

export type EmailAnalysisRequested = z.infer<typeof emailAnalysisRequestedSchema>;

export const emailExtractionSchema = z
  .object({
    intent: z.enum([
      'refund_request',
      'refund_status_enquiry',
      'general_support',
      'complaint',
      'unknown',
    ]),
    customerEmailCandidate: emailAddressSchema.nullable(),
    transactionReferenceCandidate: z.string().trim().min(1).max(255).nullable(),
    productCandidate: z.string().trim().min(1).max(500).nullable(),
    reason: z.string().trim().min(1).max(2_000).nullable(),
    requestedAmountText: z.string().trim().min(1).max(64).nullable(),
    currencyCandidate: z.string().trim().length(3).toUpperCase().nullable(),
    relevantDateText: z.string().trim().min(1).max(100).nullable(),
    confidence: z.number().min(0).max(1),
    uncertaintyFlags: z.array(z.string().trim().min(1).max(200)).max(20),
    evidence: z
      .array(
        z.object({
          field: z.string().trim().min(1).max(100),
          quote: z.string().trim().min(1).max(500),
        }),
      )
      .max(20),
  })
  .strict();

export type EmailExtraction = z.infer<typeof emailExtractionSchema>;
