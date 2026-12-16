export type StaffRole = 'support_agent' | 'refund_approver' | 'administrator' | 'system_operator';

export class RefundApprovalForbiddenError extends Error {
  constructor() {
    super('The current user is not authorized to approve or reject a refund.');
    this.name = 'RefundApprovalForbiddenError';
  }
}

/** Administrators manage roles; approval still requires an explicit refund-approver role. */
export function requireRefundApprovalPermission(roles: readonly StaffRole[]): void {
  if (!roles.includes('refund_approver')) throw new RefundApprovalForbiddenError();
}
