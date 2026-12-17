import { describe, expect, it, vi } from 'vitest';
import { EmailAnalysisService } from './service.js';

const message = {
  id: 'email-1',
  supportCaseId: 'case-1',
  sender: 'customer@example.test',
  subject: 'Refund',
  bodyText: 'Please refund order 123.',
};
function database() {
  const transaction = {
    emailAnalysis: { create: vi.fn().mockResolvedValue({}) },
    supportCase: { update: vi.fn().mockResolvedValue({}) },
    auditEvent: { create: vi.fn().mockResolvedValue({}) },
  };
  return {
    emailMessage: { findUnique: vi.fn().mockResolvedValue(message) },
    emailAnalysis: { findUnique: vi.fn().mockResolvedValue(null) },
    $transaction: async (callback: (tx: typeof transaction) => Promise<unknown>) =>
      callback(transaction),
    transaction,
  };
}

describe('EmailAnalysisService', () => {
  it('routes an unavailable analysis safely to manual review', async () => {
    const db = database();
    await new EmailAnalysisService(db as never).process({
      emailMessageId: 'email-1',
      supportCaseId: 'case-1',
    });
    expect(db.transaction.supportCase.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'MANUAL_REVIEW' } }),
    );
    expect(db.transaction.emailAnalysis.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'manual_review' }) }),
    );
  });

  it('does not repeat a completed analysis', async () => {
    const db = database();
    db.emailAnalysis.findUnique.mockResolvedValue({ id: 'analysis-1' });
    await new EmailAnalysisService(db as never).process({
      emailMessageId: 'email-1',
      supportCaseId: 'case-1',
    });
    expect(db.emailMessage.findUnique).not.toHaveBeenCalled();
  });
});
