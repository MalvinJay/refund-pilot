import { PrismaClient } from '@refund-pilot/database';
import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fallbackExtraction } from '../src/modules/email-analysis/service.js';
import { CaseInvestigationService } from '../src/modules/refund-domain/investigation.js';

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env') });
const caseId = process.argv[2];
const databaseUrl = process.env.DATABASE_URL;
if (!caseId || !databaseUrl) throw new Error('Usage: recover:case <case-id>');
if (process.env.NODE_ENV !== 'development' || process.env.ALLOW_CASE_RECOVERY !== 'true')
  throw new Error('Case recovery blocked: set NODE_ENV=development and ALLOW_CASE_RECOVERY=true.');
const target = new URL(databaseUrl);
if (
  !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
  target.pathname !== '/refundpilot'
)
  throw new Error('Case recovery blocked: target must be the local refundpilot database.');

const prisma = new PrismaClient();
try {
  const supportCase = await prisma.supportCase.findUnique({
    where: { id: caseId },
    include: {
      emailMessages: {
        orderBy: { receivedAt: 'desc' },
        take: 1,
        include: { analyses: { take: 1, orderBy: { createdAt: 'desc' } } },
      },
      audits: { where: { action: 'case.investigation.completed' }, take: 1 },
    },
  });
  if (!supportCase) throw new Error('Case not found.');
  if (supportCase.status !== 'MANUAL_REVIEW')
    throw new Error('Only MANUAL_REVIEW cases can be recovered.');
  if (supportCase.audits.length) throw new Error('Case already has an investigation record.');
  const message = supportCase.emailMessages[0];
  const analysis = message?.analyses[0];
  if (!message || !analysis) throw new Error('Case has no stored message analysis to recover.');

  const extraction = fallbackExtraction(message);
  if (extraction.intent !== 'refund_request')
    throw new Error('Stored subject/body does not identify a refund request; no changes made.');
  await prisma.$transaction([
    prisma.emailAnalysis.update({
      where: { id: analysis.id },
      data: { extraction, status: 'manual_review' },
    }),
    prisma.auditEvent.create({
      data: {
        supportCaseId: caseId,
        action: 'email.analysis.fallback_recovered',
        targetType: 'email_message',
        targetId: message.id,
        correlationId: `fallback-recovery:${message.id}`,
        metadata: {
          intentSource: 'refund_keyword',
          confidence: extraction.confidence,
          manualReview: true,
        },
      },
    }),
  ]);
  await new CaseInvestigationService(prisma as never).investigate({
    caseId,
    sender: message.sender,
    extraction,
  });
  const recovered = await prisma.supportCase.findUnique({
    where: { id: caseId },
    select: { status: true, customerId: true, evaluations: { select: { id: true }, take: 1 } },
  });
  console.log(
    `Recovered manual-review case: customerMatched=${Boolean(recovered?.customerId)}; policyEvaluationRecorded=${Boolean(recovered?.evaluations.length)}; status=${recovered?.status}.`,
  );
} finally {
  await prisma.$disconnect();
}
