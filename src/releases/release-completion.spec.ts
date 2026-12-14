import { createReleasesForCompletedRequirements, isCompletionTransition, nextDraftVersion } from './release-completion';

describe('requirement completion events', () => {
  const done = { status: 'DONE', visibility: 'SHARED', requirementId: 'requirement-one' };

  it.each(['TODO', 'IN_PROGRESS', 'BLOCKED'])('recognises a shared task moving from %s to Done', status => {
    expect(isCompletionTransition({ ...done, status }, done)).toBe(true);
  });

  it('recognises a new completed shared task but ignores ordinary edits to one already complete', () => {
    expect(isCompletionTransition(null, done)).toBe(true);
    expect(isCompletionTransition(done, { ...done })).toBe(false);
  });

  it('does not trigger from private activity or unlinked tasks', () => {
    expect(isCompletionTransition({ ...done, status: 'TODO', visibility: 'PRIVATE' }, { ...done, visibility: 'PRIVATE' })).toBe(false);
    expect(isCompletionTransition(null, { ...done, visibility: 'PRIVATE' })).toBe(false);
    expect(isCompletionTransition(null, { ...done, requirementId: null })).toBe(false);
  });

  it('recognises completed work deliberately shared or newly linked to another requirement', () => {
    expect(isCompletionTransition({ ...done, visibility: 'PRIVATE' }, done)).toBe(true);
    expect(isCompletionTransition({ ...done, requirementId: 'requirement-two' }, done)).toBe(true);
  });

  it('never treats reopening, unlinking or making work private as completion', () => {
    expect(isCompletionTransition(done, { ...done, status: 'TODO' })).toBe(false);
    expect(isCompletionTransition(done, { ...done, requirementId: null })).toBe(false);
    expect(isCompletionTransition(done, { ...done, visibility: 'PRIVATE' })).toBe(false);
  });
});

describe('editable draft version labels', () => {
  it('allocates unused labels without interpreting existing release versions', () => {
    expect(nextDraftVersion([])).toBe('Draft 1');
    expect(nextDraftVersion(['1.0.0', '2026 December', 'Draft 1', 'Draft 2', 'Draft 4'])).toBe('Draft 3');
  });

  it('does not parse untrusted version strings as numbers or executable content', () => {
    expect(nextDraftVersion(['Draft 1', 'Draft 01', 'Draft Infinity', 'Draft 9999999999999999999999999999', '=1+1'])).toBe('Draft 2');
  });
});

describe('historical automatic release links', () => {
  it('does not start a release draft when the last task under a retired requirement finishes', async () => {
    const db: any = {
      requirement: { findFirst: jest.fn().mockResolvedValue({ id: 'requirement', releaseId: null, retiredAt: new Date() }), update: jest.fn() },
      actionItem: { findMany: jest.fn() },
      release: { create: jest.fn() },
    };
    await expect(createReleasesForCompletedRequirements(db, { organisationId: 'org', productId: 'product', userId: 'actor' }, ['requirement'])).resolves.toEqual([]);
    expect(db.actionItem.findMany).not.toHaveBeenCalled();
    expect(db.requirement.update).not.toHaveBeenCalled();
    expect(db.release.create).not.toHaveBeenCalled();
  });

  it.each(['READY', 'RELEASED'])('does not silently relink an old %s automatic release after completion', async status => {
    const db: any = {
      requirement: { findFirst: jest.fn().mockResolvedValue({ id: 'requirement', releaseId: null }), update: jest.fn() },
      actionItem: { findMany: jest.fn().mockResolvedValue([{ status: 'DONE' }]) },
      release: { findFirst: jest.fn().mockResolvedValue({ id: 'historical-release', status }), create: jest.fn() },
      auditLog: { create: jest.fn() },
    };
    await expect(createReleasesForCompletedRequirements(db, { organisationId: 'org', productId: 'product', userId: 'actor' }, ['requirement'])).resolves.toEqual([]);
    expect(db.requirement.update).not.toHaveBeenCalled();
    expect(db.release.create).not.toHaveBeenCalled();
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });
});
