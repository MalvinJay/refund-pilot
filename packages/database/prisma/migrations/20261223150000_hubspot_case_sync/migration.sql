CREATE TABLE "HubSpotCaseSync" (
    "supportCaseId" TEXT NOT NULL,
    "ticketId" TEXT,
    "lastSyncedAt" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    CONSTRAINT "HubSpotCaseSync_pkey" PRIMARY KEY ("supportCaseId")
);
CREATE UNIQUE INDEX "HubSpotCaseSync_ticketId_key" ON "HubSpotCaseSync"("ticketId");
ALTER TABLE "HubSpotCaseSync" ADD CONSTRAINT "HubSpotCaseSync_supportCaseId_fkey"
FOREIGN KEY ("supportCaseId") REFERENCES "SupportCase"("id") ON DELETE CASCADE ON UPDATE CASCADE;
