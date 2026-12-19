import type {
  PolicyEvaluationResult,
  RefundPolicy,
  RefundRequestFacts,
  TransactionFacts,
} from './types.js';

const reasons = {
  transactionNotFound: 'transaction_not_found',
  transactionNotSucceeded: 'transaction_not_succeeded',
  missingTransactionEvidence: 'missing_transaction_evidence',
  missingRequestAmount: 'missing_requested_amount',
  invalidRequestedAmount: 'invalid_requested_amount',
  currencyMismatch: 'currency_mismatch',
  refundWindowExpired: 'refund_window_expired',
  productIneligible: 'product_ineligible',
  noRefundableBalance: 'no_refundable_balance',
  refundOperationInProgress: 'refund_operation_in_progress',
  requestedAmountExceedsBalance: 'requested_amount_exceeds_balance',
} as const;

function result(
  outcome: PolicyEvaluationResult['outcome'],
  policy: RefundPolicy,
  reasonCodes: string[],
  maximumRefundableMinor?: number,
): PolicyEvaluationResult {
  return { outcome, reasonCodes, maximumRefundableMinor, policyVersion: policy.version };
}

export function evaluateRefundPolicy(
  policy: RefundPolicy,
  transaction: TransactionFacts,
  request: RefundRequestFacts,
): PolicyEvaluationResult {
  if (!transaction.exists) return result('needs_review', policy, [reasons.transactionNotFound]);
  if (
    !transaction.status ||
    transaction.amountMinor === undefined ||
    transaction.refundedMinor === undefined ||
    !Number.isSafeInteger(transaction.reservedRefundMinor ?? 0) ||
    (transaction.reservedRefundMinor ?? 0) < 0 ||
    !transaction.currency ||
    !transaction.purchasedAt ||
    !transaction.productCode
  ) {
    return result('needs_review', policy, [reasons.missingTransactionEvidence]);
  }
  if (transaction.status !== 'succeeded')
    return result('ineligible', policy, [reasons.transactionNotSucceeded]);
  if (request.requestedAmountMinor === undefined)
    return result('needs_review', policy, [reasons.missingRequestAmount]);
  if (!Number.isSafeInteger(request.requestedAmountMinor) || request.requestedAmountMinor <= 0)
    return result('ineligible', policy, [reasons.invalidRequestedAmount]);
  if (request.currency !== transaction.currency)
    return result('needs_review', policy, [reasons.currencyMismatch]);

  const ageMs = request.evaluatedAt.getTime() - transaction.purchasedAt.getTime();
  if (ageMs < 0) return result('needs_review', policy, [reasons.missingTransactionEvidence]);
  if (ageMs > policy.refundWindowDays * 86_400_000)
    return result('ineligible', policy, [reasons.refundWindowExpired]);
  if (!policy.eligibleProductCodes.includes(transaction.productCode))
    return result('ineligible', policy, [reasons.productIneligible]);

  const remaining =
    transaction.amountMinor - transaction.refundedMinor - (transaction.reservedRefundMinor ?? 0);
  if (remaining <= 0) return result('ineligible', policy, [reasons.noRefundableBalance], 0);
  if (request.requestedAmountMinor > remaining)
    return result('needs_review', policy, [reasons.requestedAmountExceedsBalance], remaining);
  if (transaction.refundOperationInProgress)
    return result('needs_review', policy, [reasons.refundOperationInProgress], remaining);
  return result('eligible', policy, [], remaining);
}

export { reasons as policyReasonCodes };
