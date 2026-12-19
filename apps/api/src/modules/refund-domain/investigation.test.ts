import { describe, expect, it, vi } from 'vitest';
import { CaseInvestigationService } from './investigation.js';

function setup(overrides: Record<string, unknown> = {}) {
  const tx = {
    supportCase: { update: vi.fn() },
    policyEvaluation: { create: vi.fn() },
    auditEvent: { create: vi.fn() },
  };
  const customer = { id: 'customer-1', email: 'buyer@example.test' };
  const transaction = {
    id: 'transaction-1',
    customerId: customer.id,
    providerReference: 'pay-123',
    status: 'SUCCEEDED',
    amountMinor: 1200,
    currency: 'GHS',
    purchasedAt: new Date(),
    productCode: 'basic',
    refundOperations: [],
  };
  const db = {
    customer: { findFirst: vi.fn().mockResolvedValue(customer) },
    transaction: { findFirst: vi.fn().mockResolvedValue(transaction) },
    refundPolicyVersion: {
      findMany: vi
        .fn()
        .mockResolvedValue([
          {
            id: 'policy-v1',
            version: 1,
            rules: {
              refundWindowDays: 30,
              eligibleProductCodes: ['basic'],
              currencyMinorUnitExponent: { GHS: 2 },
            },
            policy: { name: 'Configured policy' },
          },
        ]),
    },
    $transaction: vi.fn(async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)),
    ...overrides,
  };
  return { db, tx, customer, transaction };
}
const extraction = {
  customerEmailCandidate: 'buyer@example.test',
  transactionReferenceCandidate: 'pay-123',
  requestedAmountText: '12.00',
  currencyCandidate: 'GHS',
};

describe('case investigation', () => {
  it('verifies sender and transaction ownership before persisting policy evidence', async () => {
    const { db, tx } = setup();
    await new CaseInvestigationService(db as never).investigate({
      caseId: 'case-1',
      sender: 'buyer@example.test',
      extraction,
    });
    expect(db.transaction.findFirst).toHaveBeenCalledWith({
      where: { customerId: 'customer-1', providerReference: 'pay-123' },
    });
    expect(tx.policyEvaluation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ outcome: 'ELIGIBLE', evaluatedAmountMinor: 1200 }),
      }),
    );
    expect(tx.supportCase.update).toHaveBeenLastCalledWith({
      where: { id: 'case-1' },
      data: { status: 'PENDING_APPROVAL' },
    });
  });

  it('routes a sender and extracted identity mismatch to review without customer lookup', async () => {
    const { db, tx } = setup();
    await new CaseInvestigationService(db as never).investigate({
      caseId: 'case-1',
      sender: 'buyer@example.test',
      extraction: { ...extraction, customerEmailCandidate: 'other@example.test' },
    });
    expect(db.customer.findFirst).not.toHaveBeenCalled();
    expect(db.transaction.findFirst).not.toHaveBeenCalled();
    expect(tx.supportCase.update).toHaveBeenLastCalledWith({
      where: { id: 'case-1' },
      data: { status: 'MANUAL_REVIEW' },
    });
  });
});
