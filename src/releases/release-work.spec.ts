import { BadRequestException } from '@nestjs/common';
import { assertActionReleaseScopeChange, assertReleaseChecklistComplete, assertReleaseWorkComplete, changedActionReleaseMembership, CLOSED_RELEASE_WORK_MESSAGE, findClosedWorkReleases, hasCompleteReleaseChecklist, releaseWorkQuerySchema } from './release-work';

describe('closed release work membership', () => {
  const scope = { organisationId: 'organisation', productId: 'product' };
  const requirements = new Map<string, string | null>([['requirement-a', 'release-a'], ['same-release', 'release-a'], ['requirement-b', 'release-b'], ['unlinked', null]]);
  const shared = { visibility: 'SHARED', requirementId: 'requirement-a', releaseId: null };

  it('compares the union of direct and parent links without counting redundant links twice', () => {
    expect(changedActionReleaseMembership(null, { ...shared, releaseId: 'release-a' }, requirements)).toEqual(['release-a']);
    expect(changedActionReleaseMembership({ ...shared, releaseId: 'release-a' }, shared, requirements)).toEqual([]);
    expect(changedActionReleaseMembership({ ...shared, releaseId: 'release-a' }, { ...shared, requirementId: null, releaseId: 'release-a' }, requirements)).toEqual([]);
    expect(changedActionReleaseMembership(shared, { ...shared, requirementId: 'same-release' }, requirements)).toEqual([]);
    expect(changedActionReleaseMembership(shared, { ...shared, requirementId: 'requirement-b' }, requirements)).toEqual(['release-a', 'release-b']);
  });

  it('treats shared task creation, deletion, and visibility changes as membership changes', () => {
    expect(changedActionReleaseMembership(null, shared, requirements)).toEqual(['release-a']);
    expect(changedActionReleaseMembership(shared, null, requirements)).toEqual(['release-a']);
    expect(changedActionReleaseMembership(shared, { ...shared, visibility: 'PRIVATE' }, requirements)).toEqual(['release-a']);
    expect(changedActionReleaseMembership({ ...shared, visibility: 'PRIVATE' }, shared, requirements)).toEqual(['release-a']);
    expect(changedActionReleaseMembership({ ...shared, visibility: 'PRIVATE' }, { visibility: 'PRIVATE', releaseId: 'release-b' }, requirements)).toEqual([]);
    expect(changedActionReleaseMembership(null, { ...shared, requirementId: '@new-requirement' }, requirements)).toEqual([]);
  });

  it('ignores private task changes and ordinary edits without querying release scope', async () => {
    const db: any = { requirement: { findMany: jest.fn() }, release: { findMany: jest.fn() } };
    await assertActionReleaseScopeChange(db, scope, { ...shared, visibility: 'PRIVATE' }, null);
    await assertActionReleaseScopeChange(db, scope, null, { ...shared, visibility: 'PRIVATE' });
    await assertActionReleaseScopeChange(db, scope, shared, { ...shared });
    expect(db.requirement.findMany).not.toHaveBeenCalled();
    expect(db.release.findMany).not.toHaveBeenCalled();
  });

  it('allows a requirement move that preserves actual release membership', async () => {
    const db: any = { requirement: { findMany: jest.fn().mockResolvedValue([
      { id: 'requirement-a', releaseId: 'release-a' }, { id: 'same-release', releaseId: 'release-a' },
    ]) }, release: { findMany: jest.fn() } };
    await expect(assertActionReleaseScopeChange(db, scope, shared, { ...shared, requirementId: 'same-release' })).resolves.toBeUndefined();
    expect(db.requirement.findMany).toHaveBeenCalledWith({ where: { ...scope, id: { in: ['requirement-a', 'same-release'] } }, select: { id: true, releaseId: true } });
    expect(db.release.findMany).not.toHaveBeenCalled();
  });

  it.each([
    [null, shared], [shared, null], [shared, { ...shared, requirementId: null }],
    [shared, { ...shared, visibility: 'PRIVATE' }], [{ ...shared, visibility: 'PRIVATE' }, shared],
    [null, { visibility: 'SHARED', releaseId: 'release-a' }],
  ])('blocks additions or removals from a closed release without disclosing record details (%p → %p)', async (before, after) => {
    const db: any = { requirement: { findMany: jest.fn().mockResolvedValue([{ id: 'requirement-a', releaseId: 'release-a' }]) }, release: { findMany: jest.fn().mockResolvedValue([{ id: 'release-a' }]) } };
    await expect(assertActionReleaseScopeChange(db, scope, before, after)).rejects.toEqual(new BadRequestException(CLOSED_RELEASE_WORK_MESSAGE));
    expect(db.release.findMany).toHaveBeenCalledWith({ where: { ...scope, id: { in: ['release-a'] }, status: { in: ['READY', 'RELEASED'] } }, select: { id: true } });
  });

  it('allows planned-release scope changes and queries closed release IDs once per batch', async () => {
    const db: any = { requirement: { findMany: jest.fn().mockResolvedValue([{ id: 'requirement-a', releaseId: 'release-a' }]) }, release: { findMany: jest.fn().mockResolvedValue([]) } };
    await expect(assertActionReleaseScopeChange(db, scope, shared, null)).resolves.toBeUndefined();
    db.release.findMany.mockClear().mockResolvedValue([{ id: 'release-b' }]);
    expect(await findClosedWorkReleases(db, scope, ['release-a', 'release-b', 'release-a'])).toEqual(new Set(['release-b']));
    expect(db.release.findMany).toHaveBeenCalledTimes(1);
    expect(db.release.findMany.mock.calls[0][0].where.id.in).toEqual(['release-a', 'release-b']);
  });
});

describe('release checklist readiness', () => {
  it('requires a nonempty completed checklist without assuming a fixed historical checklist length', () => {
    expect(hasCompleteReleaseChecklist([])).toBe(false);
    expect(hasCompleteReleaseChecklist([{ completed: true }, { completed: false }])).toBe(false);
    expect(hasCompleteReleaseChecklist([{ completed: true }])).toBe(true);
    expect(() => assertReleaseChecklistComplete([], 'releasing it')).toThrow('Complete all release checks before releasing it.');
    expect(() => assertReleaseChecklistComplete([{ completed: false }], 'planning a deployment')).toThrow('Complete all release checks before planning a deployment.');
    expect(() => assertReleaseChecklistComplete([{ completed: true }], 'planning a deployment')).not.toThrow();
  });
});

describe('release work pagination input', () => {
  it('defaults both independent lists to page one and parses explicit pages', () => {
    expect(releaseWorkQuerySchema.parse({})).toEqual({ requirementPage: 1, actionPage: 1 });
    expect(releaseWorkQuerySchema.parse({ requirementPage: '2', actionPage: '100000' })).toEqual({ requirementPage: 2, actionPage: 100000 });
  });

  it.each(['0', '-1', '1.5', '1e2', '01', ' 2 ', '100001', 'Infinity', ['1', '2']])('rejects invalid or ambiguous page input %p', actionPage => {
    expect(releaseWorkQuerySchema.safeParse({ actionPage }).success).toBe(false);
  });

  it('rejects unknown parameters instead of accepting a caller-supplied organisation or page size', () => {
    expect(releaseWorkQuerySchema.safeParse({ organisationId: 'other-organisation' }).success).toBe(false);
    expect(releaseWorkQuerySchema.safeParse({ pageSize: '10000' }).success).toBe(false);
  });
});

describe('release work status gate', () => {
  const release = { id: 'release', organisationId: 'organisation', productId: 'product' };

  it('allows releases with no unfinished shared work, including empty manual releases', async () => {
    const db: any = { actionItem: { count: jest.fn().mockResolvedValue(0) }, requirement: { count: jest.fn().mockResolvedValue(0) } };
    await expect(assertReleaseWorkComplete(db, release, 'releasing it')).resolves.toBeUndefined();
  });

  it('blocks a linked requirement that has no shared tasks yet', async () => {
    const db: any = { actionItem: { count: jest.fn().mockResolvedValue(0) }, requirement: { count: jest.fn().mockResolvedValue(1) } };
    await expect(assertReleaseWorkComplete(db, release, 'recording sign-off')).rejects.toThrow('1 linked requirement without shared tasks');
  });

  it('blocks a release or deployment with a useful outstanding-work message', async () => {
    const db: any = { actionItem: { count: jest.fn().mockResolvedValue(2) } };
    await expect(assertReleaseWorkComplete(db, release, 'planning a deployment')).rejects.toEqual(new BadRequestException('Complete the 2 outstanding shared action points linked to this release before planning a deployment.'));
  });
});
