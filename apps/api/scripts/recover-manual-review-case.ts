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
    },
  });
  if (!supportCase) throw new Error('Case not found.');
  if (supportCase.status !== 'MANUAL_REVIEW')
    throw new Error('Only MANUAL_REVIEW cases can be recovered.');
  const message = supportCase.emailMessages[0];
  const analysis = message?.analyses[0];
  if (!message || !analysis) throw new Error('Case has no stored message analysis to recover.');

  const extraction = fallbackExtraction(message);
  if (extraction.intent !== 'refund_request')
    throw new Error('Stored subject/body does not identify a refund request; no changes made.');
  if (extraction.confidence < 0.8 || extraction.uncertaintyFlags.length)
    throw new Error(
      'Required refund amount and exact transaction reference were not both found; no changes made.',
    );
  await prisma.$transaction(async (tx) => {
    const changed = await tx.supportCase.updateMany({
      where: { id: caseId, status: 'MANUAL_REVIEW', version: supportCase.version },
      data: { status: 'ANALYZING', version: { increment: 1 } },
    });
    if (changed.count !== 1)
      throw new Error('Case changed before reprocessing; no analysis was updated.');
    await tx.emailAnalysis.update({
      where: { id: analysis.id },
      data: { extraction, model: null, status: 'extracted' },
    });
    await tx.auditEvent.create({
      data: {
        supportCaseId: caseId,
        action: 'email.analysis.fallback_reprocessed',
        targetType: 'email_message',
        targetId: message.id,
        correlationId: `fallback-reprocess:${message.id}:${supportCase.version + 1}`,
        metadata: { intentSource: 'explicit_thread_evidence', confidence: extraction.confidence },
      },
    });
  });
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
    `Reprocessed case: customerMatched=${Boolean(recovered?.customerId)}; policyEvaluationRecorded=${Boolean(recovered?.evaluations.length)}; status=${recovered?.status}.`,
  );
} finally {
  await prisma.$disconnect();
}
