ALTER TABLE "SupportCase" ADD COLUMN "gmailThreadId" TEXT;

-- Existing intake made one case per message. Pick the newest active case for each
-- thread, falling back to the latest case when the thread has no active case.
WITH thread_cases AS (
  SELECT
    email."gmailThreadId",
    email."supportCaseId",
    ROW_NUMBER() OVER (
      PARTITION BY email."gmailThreadId"
      ORDER BY
        CASE
          WHEN support_case."status" IN ('RECEIVED', 'ANALYZING', 'MANUAL_REVIEW', 'NEEDS_INFORMATION', 'PENDING_APPROVAL') THEN 0
          ELSE 1
        END,
        MAX(email."receivedAt") DESC,
        email."supportCaseId"
    ) AS rank
  FROM "EmailMessage" email
  JOIN "SupportCase" support_case ON support_case."id" = email."supportCaseId"
  GROUP BY email."gmailThreadId", email."supportCaseId", support_case."status"
)
UPDATE "SupportCase" support_case
SET "gmailThreadId" = thread_cases."gmailThreadId"
FROM thread_cases
WHERE thread_cases.rank = 1
  AND support_case."id" = thread_cases."supportCaseId";

CREATE UNIQUE INDEX "SupportCase_gmailThreadId_key" ON "SupportCase"("gmailThreadId");
