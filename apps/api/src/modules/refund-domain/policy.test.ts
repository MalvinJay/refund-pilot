import { describe, expect, it } from 'vitest';
import { evaluateRefundPolicy, policyReasonCodes } from './policy.js';
import type { RefundPolicy, TransactionFacts } from './types.js';

const policy: RefundPolicy = {
  version: '2026-01',
  refundWindowDays: 30,
  eligibleProductCodes: ['standard-plan'],
};
const purchasedAt = new Date('2026-12-01T00:00:00.000Z');
const evaluatedAt = new Date('2026-12-16T00:00:00.000Z');
const transaction: TransactionFacts = {
  exists: true,
  status: 'succeeded',
  amountMinor: 12_500,
  refundedMinor: 2_500,
  currency: 'GHS',
  purchasedAt,
  productCode: 'standard-plan',
};

describe('deterministic refund policy', () => {
  it('returns the verified remaining balance for an eligible request', () => {
    expect(
      evaluateRefundPolicy(policy, transaction, {
        requestedAmountMinor: 10_000,
        currency: 'GHS',
        evaluatedAt,
      }),
    ).toEqual({
      outcome: 'eligible',
      reasonCodes: [],
      maximumRefundableMinor: 10_000,
      policyVersion: '2026-01',
    });
  });

  it('does not turn missing evidence into approval', () => {
    expect(
      evaluateRefundPolicy(
        policy,
        { exists: false },
        { requestedAmountMinor: 1_000, currency: 'GHS', evaluatedAt },
      ),
    ).toMatchObject({
      outcome: 'needs_review',
      reasonCodes: [policyReasonCodes.transactionNotFound],
    });
    expect(
      evaluateRefundPolicy(
        policy,
        { ...transaction, productCode: undefined },
        { requestedAmountMinor: 1_000, currency: 'GHS', evaluatedAt },
      ),
    ).toMatchObject({
      outcome: 'needs_review',
      reasonCodes: [policyReasonCodes.missingTransactionEvidence],
    });
  });

  it('rejects expired, unsuccessful, or over-balance requests', () => {
    expect(
      evaluateRefundPolicy(
        policy,
        { ...transaction, status: 'failed' },
        { requestedAmountMinor: 1_000, currency: 'GHS', evaluatedAt },
      ),
    ).toMatchObject({
      outcome: 'ineligible',
      reasonCodes: [policyReasonCodes.transactionNotSucceeded],
    });
    expect(
      evaluateRefundPolicy(policy, transaction, {
        requestedAmountMinor: 1_000,
        currency: 'GHS',
        evaluatedAt: new Date('2027-02-01T00:00:00.000Z'),
      }),
    ).toMatchObject({
      outcome: 'ineligible',
      reasonCodes: [policyReasonCodes.refundWindowExpired],
    });
    expect(
      evaluateRefundPolicy(policy, transaction, {
        requestedAmountMinor: 10_001,
        currency: 'GHS',
        evaluatedAt,
      }),
    ).toMatchObject({
      outcome: 'needs_review',
      reasonCodes: [policyReasonCodes.requestedAmountExceedsBalance],
      maximumRefundableMinor: 10_000,
    });
  });
});
