import { hasManagerSignoff } from './releases.controller';

describe('Managed project release sign-off', () => {
  const go = { byUserId: 'current', decision: 'GO' };
  it('preserves unmanaged release workflows and requires the current manager when assigned', () => {
    expect(hasManagerSignoff([], null)).toBe(true);
    expect(hasManagerSignoff([], 'current')).toBe(false);
    expect(hasManagerSignoff([{ ...go, byUserId: 'previous' }], 'current')).toBe(false);
    expect(hasManagerSignoff([go], 'current')).toBe(true);
  });
  it('honours the latest decision by the current manager', () => {
    const no = { byUserId: 'current', decision: 'NO_GO' };
    expect(hasManagerSignoff([go, no, { ...go, byUserId: 'former' }], 'current')).toBe(false);
    expect(hasManagerSignoff([no, { ...go, decision: 'CONDITIONAL_GO' }], 'current')).toBe(true);
  });
});
