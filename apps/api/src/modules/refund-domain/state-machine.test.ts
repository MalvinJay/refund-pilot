import { describe, expect, it } from 'vitest';
import { InvalidCaseTransitionError, canTransitionCase, transitionCase } from './state-machine.js';

describe('support case state machine', () => {
  it('allows the approval path into processing', () => {
    expect(transitionCase('pending_approval', 'approved')).toBe('approved');
    expect(transitionCase('approved', 'processing')).toBe('processing');
  });

  it('allows only reconciliation to re-submit a processing operation', () => {
    expect(canTransitionCase('pending_reconciliation', 'processing')).toBe(true);
    expect(canTransitionCase('failed', 'processing')).toBe(false);
  });

  it('rejects illegal financial transitions', () => {
    expect(() => transitionCase('pending_approval', 'processing')).toThrow(
      InvalidCaseTransitionError,
    );
    expect(() => transitionCase('completed', 'processing')).toThrow(
      'Cannot transition support case from completed to processing.',
    );
  });
});
