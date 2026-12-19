import { ApprovalDecision, CaseStatus, Prisma, type PrismaClient } from '@refund-pilot/database';
import { RefundApprovalForbiddenError, type StaffRole } from '../refund-domain/authorization.js';

export type MakeDecisionInput = {
  caseId: string;
  decision: 'APPROVED' | 'REJECTED' | 'REQUESTED_INFORMATION';
  policyEvaluationId: string;
  transactionId: string;
  amountMinor: number;
  currency: string;
  expectedVersion: number;
  reason?: string;
  confirmed: boolean;
  customerIdentityVerified: boolean;
};

export class ApprovalConflictError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'ApprovalConflictError';
  }
}

/** Records a case-level request for information without requiring a matched transaction. */
export async function requestCaseInformation(
  database: PrismaClient,
  input: { caseId: string; expectedVersion: number; request: string },
  actor: { id: string; roles: readonly StaffRole[] },
): Promise<{ caseStatus: CaseStatus }> {
  if (!actor.roles.includes('support_agent') && !actor.roles.includes('refund_approver'))
    throw new RefundApprovalForbiddenError();
  const request = input.request.trim();
  if (!request) throw new ApprovalConflictError('information_request_required');
  try {
    return await database.$transaction(
      async (tx) => {
        const supportCase = await tx.supportCase.findUnique({
          where: { id: input.caseId },
          select: { id: true, status: true, version: true },
        });
        if (!supportCase) throw new ApprovalConflictError('case_not_found');
        if (
          !['MANUAL_REVIEW', 'NEEDS_INFORMATION', 'PENDING_APPROVAL'].includes(supportCase.status)
        )
          throw new ApprovalConflictError('case_not_requestable');
        if (supportCase.version !== input.expectedVersion)
          throw new ApprovalConflictError('stale_case_version');
        const changed = await tx.supportCase.updateMany({
          where: { id: input.caseId, version: input.expectedVersion, status: supportCase.status },
          data: { status: CaseStatus.NEEDS_INFORMATION, version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new ApprovalConflictError('stale_case_version');
        await tx.auditEvent.create({
          data: {
            supportCaseId: input.caseId,
            actorId: actor.id,
            action: 'case.information_requested',
            targetType: 'support_case',
            targetId: input.caseId,
            correlationId: `information-request:${input.caseId}:${input.expectedVersion}`,
            metadata: { request, delivered: false },
          },
        });
        return { caseStatus: CaseStatus.NEEDS_INFORMATION };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (error instanceof RefundApprovalForbiddenError || error instanceof ApprovalConflictError)
      throw error;
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2034')
      throw new ApprovalConflictError('concurrent_case_update');
    throw error;
  }
}

/** Records an authorized human decision. This service never creates a refund operation or calls a provider. */
export async function decideOnRefund(
  database: PrismaClient,
  input: MakeDecisionInput,
  actor: { id: string; roles: readonly StaffRole[] },
  now = new Date(),
): Promise<{ approvalId: string; caseStatus: CaseStatus }> {
  if (input.decision === 'APPROVED' || input.decision === 'REJECTED') {
    if (!input.confirmed) throw new ApprovalConflictError('explicit_confirmation_required');
    if (!actor.roles.includes('refund_approver')) throw new RefundApprovalForbiddenError();
  } else if (!actor.roles.includes('refund_approver') && !actor.roles.includes('support_agent')) {
    throw new RefundApprovalForbiddenError();
  }
  if (input.decision === 'APPROVED' && !input.customerIdentityVerified)
    throw new ApprovalConflictError('customer_identity_attestation_required');
  if (input.decision !== 'APPROVED' && !input.reason?.trim())
    throw new ApprovalConflictError('decision_reason_required');

  try {
    return await database.$transaction(
      async (tx) => {
        const supportCase = await tx.supportCase.findUnique({
          where: { id: input.caseId },
          select: { id: true, status: true, version: true, customerId: true },
        });
        if (!supportCase) throw new ApprovalConflictError('case_not_found');
        if (supportCase.status !== CaseStatus.PENDING_APPROVAL)
          throw new ApprovalConflictError('case_not_pending_approval');
        if (supportCase.version !== input.expectedVersion)
          throw new ApprovalConflictError('stale_case_version');

        const evaluations = await tx.policyEvaluation.findMany({
          where: { supportCaseId: input.caseId },
          orderBy: { createdAt: 'desc' },
          take: 1,
        });
        const evaluation = evaluations[0];
        if (!evaluation || evaluation.id !== input.policyEvaluationId)
          throw new ApprovalConflictError('policy_evaluation_is_stale');
        if (evaluation.outcome !== 'ELIGIBLE')
          throw new ApprovalConflictError('policy_evaluation_not_eligible');
        if (evaluation.evaluatedAmountMinor !== input.amountMinor)
          throw new ApprovalConflictError('decision_amount_mismatch');
        const evaluatedCurrency = evaluation.currency?.trim().toUpperCase();
        if (!evaluatedCurrency || evaluatedCurrency !== input.currency)
          throw new ApprovalConflictError('decision_currency_mismatch');

        const evidence = evaluation.evidence as Record<string, unknown>;
        if (evidence.transactionId !== input.transactionId)
          throw new ApprovalConflictError('transaction_not_bound_to_evaluation');
        const transaction = await tx.transaction.findUnique({
          where: { id: input.transactionId },
          include: {
            refundOperations: {
              where: { status: { not: 'FAILED' } },
              select: { amountMinor: true, status: true },
            },
          },
        });
        if (
          !transaction ||
          !supportCase.customerId ||
          transaction.customerId !== supportCase.customerId
        )
          throw new ApprovalConflictError('transaction_not_owned_by_case_customer');
        if (transaction.status !== 'SUCCEEDED' || transaction.currency.trim() !== input.currency)
          throw new ApprovalConflictError('transaction_facts_changed');
        const reservedMinor = transaction.refundOperations.reduce(
          (sum, operation) => sum + operation.amountMinor,
          0,
        );
        if (
          input.decision === 'APPROVED' &&
          (!Number.isSafeInteger(input.amountMinor) ||
            input.amountMinor <= 0 ||
            input.amountMinor > transaction.amountMinor - reservedMinor)
        )
          throw new ApprovalConflictError('refundable_balance_changed');

        if (input.decision === 'APPROVED') {
          const activeApprovals = await tx.approval.findMany({
            where: {
              transactionId: transaction.id,
              decision: ApprovalDecision.APPROVED,
              invalidatedAt: null,
              expiresAt: { gt: now },
            },
            select: { refundOperation: { select: { status: true } } },
          });
          const blocksNewRefund = activeApprovals.some(
            ({ refundOperation }) =>
              !refundOperation || !['COMPLETED', 'FAILED'].includes(refundOperation.status),
          );
          if (blocksNewRefund) throw new ApprovalConflictError('transaction_has_active_approval');
        }

        const toStatus =
          input.decision === 'APPROVED'
            ? CaseStatus.APPROVED
            : input.decision === 'REJECTED'
              ? CaseStatus.REJECTED
              : CaseStatus.NEEDS_INFORMATION;
        const changed = await tx.supportCase.updateMany({
          where: {
            id: input.caseId,
            version: input.expectedVersion,
            status: CaseStatus.PENDING_APPROVAL,
          },
          data: { status: toStatus, version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new ApprovalConflictError('stale_case_version');

        const approval = await tx.approval.create({
          data: {
            supportCaseId: input.caseId,
            policyEvaluationId: evaluation.id,
            transactionId: transaction.id,
            approverId: actor.id,
            decision: input.decision,
            amountMinor: input.amountMinor,
            currency: input.currency,
            customerIdentityVerified:
              input.decision === 'APPROVED' && input.customerIdentityVerified,
            reason: input.reason?.trim() || null,
            expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1_000),
          },
          select: { id: true },
        });
        if (input.decision === 'APPROVED' && transaction.provider?.toLowerCase() === 'paystack') {
          const providerReference = `refundpilot_${approval.id}`;
          const operation = await tx.refundOperation.create({
            data: {
              transactionId: transaction.id,
              approvalId: approval.id,
              idempotencyKey: providerReference,
              providerRefundReference: providerReference,
              amountMinor: input.amountMinor,
              currency: input.currency,
              status: 'CREATED',
              nextAttemptAt: now,
            },
            select: { id: true },
          });
          await tx.auditEvent.create({
            data: {
              supportCaseId: input.caseId,
              actorId: actor.id,
              action: 'refund.operation_created',
              targetType: 'refund_operation',
              targetId: operation.id,
              correlationId: `refund:${operation.id}`,
              metadata: {
                approvalId: approval.id,
                transactionId: transaction.id,
                amountMinor: input.amountMinor,
                currency: input.currency,
                providerRefundReference: providerReference,
              },
            },
          });
        }
        const correlationId = `approval:${input.caseId}:${supportCase.version}`;
        await tx.auditEvent.create({
          data: {
            supportCaseId: input.caseId,
            actorId: actor.id,
            action: `refund.${input.decision.toLowerCase()}`,
            targetType: 'approval',
            targetId: approval.id,
            correlationId,
            metadata: {
              policyEvaluationId: evaluation.id,
              transactionId: transaction.id,
              amountMinor: input.amountMinor,
              currency: input.currency,
              customerIdentityVerified:
                input.decision === 'APPROVED' && input.customerIdentityVerified,
              reason: input.reason?.trim() || null,
            },
          },
        });
        return { approvalId: approval.id, caseStatus: toStatus };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (error instanceof RefundApprovalForbiddenError || error instanceof ApprovalConflictError)
      throw error;
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2034')
      throw new ApprovalConflictError('concurrent_approval_conflict');
    throw error;
  }
}
