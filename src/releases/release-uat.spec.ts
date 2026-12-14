import { acceptedPassingUat, applicableChecks, releaseUatReady, validateReleaseUat } from './release-uat';

describe('optional release UAT', () => {
  const earlier = new Date('2026-12-01T10:00:00Z');
  const accepted = new Date('2026-12-01T11:00:00Z');
  const later = new Date('2026-12-01T12:00:00Z');
  const passed = { testCaseId: 'first', status: 'PASSED', createdAt: earlier };
  const scope = { organisationId: 'pilot', productId: 'delivery' };
  it('does not require a manual UAT checklist check when no UAT is required', async () => {
    const db = {} as any;
    await expect(releaseUatReady(db, scope)).resolves.toBe(true);
    await expect(releaseUatReady(db, { ...scope, uatRequired: true })).resolves.toBe(false);
    expect(applicableChecks({}, [{ key: 'uat-signed-off' }, { key: 'qa-passed' }])).toEqual([{ key: 'qa-passed' }]);
  });
  it('does not trust acceptance without passing results, or after a new execution', () => {
    expect(acceptedPassingUat(accepted, [])).toBe(false);
    expect(acceptedPassingUat(null, [passed])).toBe(false);
    expect(acceptedPassingUat(accepted, [{ ...passed, status: 'BLOCKED' }])).toBe(false);
    expect(acceptedPassingUat(accepted, [{ ...passed, createdAt: later }])).toBe(false);
    expect(acceptedPassingUat(accepted, [passed, { ...passed, status: 'FAILED' }])).toBe(true);
    expect(acceptedPassingUat(accepted, [passed, { ...passed, testCaseId: 'second', status: 'FAILED' }])).toBe(false);
  });
  it('queries the exact accepted cycle in the release project', async () => {
    const findFirst = jest.fn().mockResolvedValue({ signOffAt: accepted, executions: [passed] });
    const db = { uatCycle: { findFirst } } as any;
    await expect(releaseUatReady(db, { ...scope, uatRequired: true, uatCycleId: 'chosen' })).resolves.toBe(true);
    expect(findFirst.mock.calls[0][0].where).toMatchObject({ ...scope, id: 'chosen', status: 'COMPLETED', signOffStatus: 'ACCEPTED' });
    findFirst.mockResolvedValue(null);
    await expect(validateReleaseUat(db, scope, { uatRequired: true, uatCycleId: 'elsewhere' })).rejects.toThrow('Choose a UAT cycle from this project');
  });
});
