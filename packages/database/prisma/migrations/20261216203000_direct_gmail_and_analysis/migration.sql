ALTER TYPE "CaseStatus" ADD VALUE 'MANUAL_REVIEW';

CREATE TABLE "EmailAnalysis" (
    "id" TEXT NOT NULL,
    "supportCaseId" TEXT NOT NULL,
    "emailMessageId" TEXT NOT NULL,
    "extraction" JSONB NOT NULL,
    "model" TEXT,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmailAnalysis_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EmailAnalysis_emailMessageId_key" ON "EmailAnalysis"("emailMessageId");
CREATE INDEX "EmailAnalysis_supportCaseId_createdAt_idx" ON "EmailAnalysis"("supportCaseId", "createdAt");
ALTER TABLE "EmailAnalysis" ADD CONSTRAINT "EmailAnalysis_supportCaseId_fkey" FOREIGN KEY ("supportCaseId") REFERENCES "SupportCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EmailAnalysis" ADD CONSTRAINT "EmailAnalysis_emailMessageId_fkey" FOREIGN KEY ("emailMessageId") REFERENCES "EmailMessage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "GmailMailbox" (
    "id" TEXT NOT NULL,
    "emailAddress" TEXT NOT NULL,
    "lastHistoryId" TEXT,
    "watchExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GmailMailbox_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "GmailMailbox_emailAddress_key" ON "GmailMailbox"("emailAddress");
