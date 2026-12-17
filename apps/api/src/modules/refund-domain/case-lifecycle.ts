import { CaseStatus, type Prisma, type PrismaClient } from '@refund-pilot/database';
import { transitionCase } from './state-machine.js';
import type { CaseStatus as DomainCaseStatus } from './types.js';

const databaseStatus: Record<DomainCaseStatus, CaseStatus> = {
  received: CaseStatus.RECEIVED,
  analyzing: CaseStatus.ANALYZING,
  needs_information: CaseStatus.NEEDS_INFORMATION,
  ineligible: CaseStatus.INELIGIBLE,
  pending_approval: CaseStatus.PENDING_APPROVAL,
  approved: CaseStatus.APPROVED,
  rejected: CaseStatus.REJECTED,
  processing: CaseStatus.PROCESSING,
  completed: CaseStatus.COMPLETED,
  failed: CaseStatus.FAILED,
  pending_reconciliation: CaseStatus.PENDING_RECONCILIATION,
};

const domainStatus: Record<CaseStatus, DomainCaseStatus> = {
  RECEIVED: 'received',
  ANALYZING: 'analyzing',
  MANUAL_REVIEW: 'needs_information',
  NEEDS_INFORMATION: 'needs_information',
  INELIGIBLE: 'ineligible',
  PENDING_APPROVAL: 'pending_approval',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  PROCESSING: 'processing',
  COMPLETED: 'completed',
  FAILED: 'failed',
  PENDING_RECONCILIATION: 'pending_reconciliation',
};

export class StaleCaseVersionError extends Error {
  constructor(caseId: string) {
    super(`Support case ${caseId} changed before the requested transition could be saved.`);
    this.name = 'StaleCaseVersionError';
  }
}

export type TransitionSupportCaseInput = {
  caseId: string;
  expectedVersion: number;
  to: DomainCaseStatus;
  actorId?: string;
  correlationId: string;
};

/** Performs the state update, audit write, and outbox write in one database transaction. */
export async function transitionSupportCase(
  database: PrismaClient,
  input: TransitionSupportCaseInput,
): Promise<void> {
  await database.$transaction(async (transaction: Prisma.TransactionClient) => {
    const current = await transaction.supportCase.findUniqueOrThrow({
      where: { id: input.caseId },
      select: { status: true, version: true },
    });
    const from = domainStatus[current.status];
    transitionCase(from, input.to);

    const update = await transaction.supportCase.updateMany({
      where: { id: input.caseId, version: input.expectedVersion, status: current.status },
      data: { status: databaseStatus[input.to], version: { increment: 1 } },
    });
    if (update.count !== 1) throw new StaleCaseVersionError(input.caseId);

    await transaction.auditEvent.create({
      data: {
        supportCaseId: input.caseId,
        actorId: input.actorId,
        action: 'support_case.transitioned',
        targetType: 'support_case',
        targetId: input.caseId,
        correlationId: input.correlationId,
        metadata: { from, to: input.to, expectedVersion: input.expectedVersion },
      },
    });
    await transaction.outboxEvent.create({
      data: {
        topic: 'support-case.transitioned',
        aggregateType: 'support_case',
        aggregateId: input.caseId,
        payload: { from, to: input.to, correlationId: input.correlationId },
      },
    });
  });
}
