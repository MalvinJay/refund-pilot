CREATE TYPE "CustomerNotificationStatus" AS ENUM ('SENDING', 'SENT', 'UNKNOWN');

CREATE TABLE "CustomerNotification" (
    "id" TEXT NOT NULL,
    "supportCaseId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "CustomerNotificationStatus" NOT NULL DEFAULT 'SENDING',
    "gmailMessageId" TEXT,
    "lastErrorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    CONSTRAINT "CustomerNotification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CustomerNotification_idempotencyKey_key" ON "CustomerNotification"("idempotencyKey");
CREATE INDEX "CustomerNotification_supportCaseId_createdAt_idx" ON "CustomerNotification"("supportCaseId", "createdAt");
ALTER TABLE "CustomerNotification" ADD CONSTRAINT "CustomerNotification_supportCaseId_fkey"
  FOREIGN KEY ("supportCaseId") REFERENCES "SupportCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
