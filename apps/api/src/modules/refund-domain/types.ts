export const caseStatuses = [
  'received',
  'analyzing',
  'needs_information',
  'ineligible',
  'pending_approval',
  'approved',
  'rejected',
  'processing',
  'completed',
  'failed',
  'pending_reconciliation',
] as const;

export type CaseStatus = (typeof caseStatuses)[number];
export type PolicyOutcome = 'eligible' | 'ineligible' | 'needs_review';

export type RefundPolicy = {
  version: string;
  refundWindowDays: number;
  eligibleProductCodes: readonly string[];
};

export type TransactionFacts = {
  exists: boolean;
  status?: 'succeeded' | 'failed' | 'pending';
  amountMinor?: number;
  refundedMinor?: number;
  reservedRefundMinor?: number;
  refundOperationInProgress?: boolean;
  currency?: string;
  purchasedAt?: Date;
  productCode?: string;
};

export type RefundRequestFacts = {
  requestedAmountMinor?: number;
  currency?: string;
  evaluatedAt: Date;
};

export type PolicyEvaluationResult = {
  outcome: PolicyOutcome;
  reasonCodes: string[];
  maximumRefundableMinor?: number;
  policyVersion: string;
};
