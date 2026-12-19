ALTER TYPE "RefundOperationStatus" ADD VALUE 'NEEDS_ATTENTION';

ALTER TABLE "RefundOperation"
ADD COLUMN "approvalId" TEXT,
ADD COLUMN "providerRefundId" TEXT,
ADD COLUMN "providerRefundReference" TEXT,
ADD COLUMN "lastProviderStatus" TEXT;

CREATE UNIQUE INDEX "RefundOperation_approvalId_key" ON "RefundOperation"("approvalId");
CREATE UNIQUE INDEX "RefundOperation_providerRefundReference_key" ON "RefundOperation"("providerRefundReference");

ALTER TABLE "RefundOperation"
ADD CONSTRAINT "RefundOperation_approvalId_fkey"
FOREIGN KEY ("approvalId") REFERENCES "Approval"("id") ON DELETE SET NULL ON UPDATE CASCADE;
