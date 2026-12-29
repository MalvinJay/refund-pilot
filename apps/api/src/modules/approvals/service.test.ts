import { describe, expect, it, vi } from 'vitest';
import { RefundApprovalForbiddenError } from '../refund-domain/authorization.js';
import { ApprovalConflictError, decideOnRefund } from './service.js';

function setup() {
  const tx = {
    supportCase: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'case-1',
        status: 'PENDING_APPROVAL',
        version: 3,
        customerId: 'customer-1',
      }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    policyEvaluation: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: 'eval-1',
          outcome: 'ELIGIBLE',
          evaluatedAmountMinor: 5000,
          currency: 'GHS',
          evidence: { transactionId: 'tx-1' },
        },
      ]),
    },
    transaction: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'tx-1',
        customerId: 'customer-1',
        status: 'SUCCEEDED',
        amountMinor: 10000,
        currency: 'GHS',
        refundOperations: [],
      }),
    },
    approval: {
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: 'approval-1' }),
    },
    auditEvent: { create: vi.fn().mockResolvedValue({}) },
  };
  const database = {
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
  };
  return { tx, database };
}
const input = {
  caseId: 'case-1',
  decision: 'APPROVED' as const,
  policyEvaluationId: 'eval-1',
  transactionId: 'tx-1',
  amountMinor: 5000,
  currency: 'GHS',
  expectedVersion: 3,
  confirmed: true,
  customerIdentityVerified: true,
};

describe('refund approval decisions', () => {
  it('records a confirmed approval against the current eligible evaluation and verified transaction', async () => {
    const { database, tx } = setup();
    const result = await decideOnRefund(database as never, input, {
      id: 'approver-1',
      roles: ['refund_approver'],
    });
    expect(result).toEqual({ approvalId: 'approval-1', caseStatus: 'APPROVED' });
    expect(tx.approval.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          supportCaseId: 'case-1',
          policyEvaluationId: 'eval-1',
          transactionId: 'tx-1',
          approverId: 'approver-1',
          amountMinor: 5000,
          currency: 'GHS',
          decision: 'APPROVED',
        }),
      }),
    );
    expect(tx.auditEvent.create).toHaveBeenCalled();
    expect(tx).not.toHaveProperty('refundOperation');
    expect(database.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'Serializable',
    });
  });

  it('requires an explicit confirmation and the refund approver role', async () => {
    const { database } = setup();
    await expect(
      decideOnRefund(
        database as never,
        { ...input, confirmed: false },
        { id: 'a', roles: ['refund_approver'] },
      ),
    ).rejects.toBeInstanceOf(ApprovalConflictError);
    await expect(
      decideOnRefund(database as never, input, { id: 'agent', roles: ['support_agent'] }),
    ).rejects.toBeInstanceOf(RefundApprovalForbiddenError);
  });

  it('requires an explicit human identity attestation before approval', async () => {
    const { database } = setup();
    await expect(
      decideOnRefund(
        database as never,
        { ...input, customerIdentityVerified: false },
        { id: 'approver-1', roles: ['refund_approver'] },
      ),
    ).rejects.toMatchObject({ code: 'customer_identity_attestation_required' });
  });

  it('allows a support agent to request information with a recorded reason', async () => {
    const { database, tx } = setup();
    await decideOnRefund(
      database as never,
      { ...input, decision: 'REQUESTED_INFORMATION', reason: 'Please confirm your order email.' },
      { id: 'agent-1', roles: ['support_agent'] },
    );
    expect(tx.approval.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          decision: 'REQUESTED_INFORMATION',
          reason: 'Please confirm your order email.',
          customerIdentityVerified: false,
        }),
      }),
    );
    expect(tx.supportCase.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'NEEDS_INFORMATION' }),
      }),
    );
  });

  it('rejects stale evaluations and mismatched amounts before writing a decision', async () => {
    const { database, tx } = setup();
    tx.policyEvaluation.findMany.mockResolvedValueOnce([
      {
        id: 'older-eval',
        outcome: 'ELIGIBLE',
        evaluatedAmountMinor: 5000,
        currency: 'GHS',
        evidence: { transactionId: 'tx-1' },
      },
    ]);
    await expect(
      decideOnRefund(database as never, input, { id: 'approver-1', roles: ['refund_approver'] }),
    ).rejects.toMatchObject({ code: 'policy_evaluation_is_stale' });
    tx.policyEvaluation.findMany.mockResolvedValueOnce([
      {
        id: 'eval-1',
        outcome: 'ELIGIBLE',
        evaluatedAmountMinor: 6000,
        currency: 'GHS',
        evidence: { transactionId: 'tx-1' },
      },
    ]);
    await expect(
      decideOnRefund(database as never, input, { id: 'approver-1', roles: ['refund_approver'] }),
    ).rejects.toMatchObject({ code: 'decision_amount_mismatch' });
    expect(tx.approval.create).not.toHaveBeenCalled();
  });

  it('blocks a second approval while a nonterminal refund operation is active', async () => {
    const { database, tx } = setup();
    tx.approval.findMany.mockResolvedValueOnce([
      { refundOperation: { status: 'PROCESSING' } },
    ]);
    await expect(
      decideOnRefund(database as never, input, { id: 'approver-1', roles: ['refund_approver'] }),
    ).rejects.toMatchObject({ code: 'transaction_has_active_approval' });
    expect(tx.approval.create).not.toHaveBeenCalled();
  });

  it('treats duplicate approval clicks with a stale case version as a conflict', async () => {
    const { database, tx } = setup();
    tx.supportCase.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      decideOnRefund(database as never, input, { id: 'approver-1', roles: ['refund_approver'] }),
    ).rejects.toMatchObject({ code: 'stale_case_version' });
    expect(tx.approval.create).not.toHaveBeenCalled();
  });
});
