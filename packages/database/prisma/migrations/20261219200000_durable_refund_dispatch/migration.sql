ALTER TABLE "RefundOperation"
ADD COLUMN "attemptCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN "leaseExpiresAt" TIMESTAMP(3),
ADD COLUMN "lastErrorCode" TEXT;

CREATE INDEX "RefundOperation_status_nextAttemptAt_leaseExpiresAt_idx"
ON "RefundOperation"("status", "nextAttemptAt", "leaseExpiresAt");
