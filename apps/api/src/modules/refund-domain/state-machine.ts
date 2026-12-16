import type { CaseStatus } from './types.js';

const transitions: Readonly<Record<CaseStatus, readonly CaseStatus[]>> = {
  received: ['analyzing'],
  analyzing: ['needs_information', 'ineligible', 'pending_approval'],
  needs_information: ['analyzing'],
  ineligible: [],
  pending_approval: ['approved', 'rejected', 'needs_information'],
  approved: ['processing'],
  rejected: [],
  processing: ['completed', 'failed', 'pending_reconciliation'],
  completed: [],
  failed: [],
  pending_reconciliation: ['completed', 'failed', 'processing'],
};

export class InvalidCaseTransitionError extends Error {
  constructor(from: CaseStatus, to: CaseStatus) {
    super(`Cannot transition support case from ${from} to ${to}.`);
    this.name = 'InvalidCaseTransitionError';
  }
}

export function canTransitionCase(from: CaseStatus, to: CaseStatus): boolean {
  return transitions[from].includes(to);
}

export function transitionCase(from: CaseStatus, to: CaseStatus): CaseStatus {
  if (!canTransitionCase(from, to)) throw new InvalidCaseTransitionError(from, to);
  return to;
}
