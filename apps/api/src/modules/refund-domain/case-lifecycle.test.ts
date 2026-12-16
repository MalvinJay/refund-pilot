import { describe, expect, it } from 'vitest';
import { StaleCaseVersionError } from './case-lifecycle.js';

describe('case lifecycle persistence guards', () => {
  it('reports an optimistic-concurrency conflict distinctly', () => {
    expect(new StaleCaseVersionError('case_123')).toMatchObject({
      name: 'StaleCaseVersionError',
      message: 'Support case case_123 changed before the requested transition could be saved.',
    });
  });
});
