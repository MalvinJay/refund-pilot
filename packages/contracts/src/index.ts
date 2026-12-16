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
