import { describe, expect, it } from 'vitest';
import { RefundApprovalForbiddenError, requireRefundApprovalPermission } from './authorization.js';

describe('refund approval authorization', () => {
  it('permits an explicitly assigned refund approver', () => {
    expect(() => requireRefundApprovalPermission(['refund_approver'])).not.toThrow();
  });

  it('does not treat support, administrator, or operator access as financial approval authority', () => {
    for (const role of ['support_agent', 'administrator', 'system_operator'] as const) {
      expect(() => requireRefundApprovalPermission([role])).toThrow(RefundApprovalForbiddenError);
    }
  });
});
