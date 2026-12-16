-- Persist normalized Gmail messages. The Gmail message ID is the durable idempotency key.
CREATE TABLE "EmailMessage" (
    "id" TEXT NOT NULL,
    "supportCaseId" TEXT NOT NULL,
    "gmailMessageId" TEXT NOT NULL,
    "gmailThreadId" TEXT NOT NULL,
    "sender" TEXT NOT NULL,
    "recipients" TEXT[],
    "subject" TEXT NOT NULL,
    "bodyText" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "attachments" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailMessage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EmailMessage_gmailMessageId_key" ON "EmailMessage"("gmailMessageId");
CREATE INDEX "EmailMessage_gmailThreadId_receivedAt_idx" ON "EmailMessage"("gmailThreadId", "receivedAt");
CREATE INDEX "EmailMessage_supportCaseId_idx" ON "EmailMessage"("supportCaseId");
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_supportCaseId_fkey" FOREIGN KEY ("supportCaseId") REFERENCES "SupportCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
