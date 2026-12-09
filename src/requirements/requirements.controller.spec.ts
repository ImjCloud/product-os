import { BadRequestException, NotFoundException } from '@nestjs/common';
import { RequirementsController } from './requirements.controller';

const req: any = { organisationMembership: { organisationId: 'org', userId: 'actor', role: 'CONTRIBUTOR' } };
const current = { id: 'requirement', organisationId: 'org', productId: 'product', title: 'Current requirement', status: 'IN_BUILD', releaseId: 'automatic-draft', reach: 100, impact: 1, confidence: 50, effort: 2 };

describe('RequirementsController mutation boundaries', () => {
  let prisma: any;
  let tx: any;
  let controller: RequirementsController;

  beforeEach(() => {
    tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'product' }]),
      requirement: {
        findFirst: jest.fn().mockResolvedValue(current),
        findMany: jest.fn().mockResolvedValue([{ id: current.id, status: current.status }]),
        create: jest.fn().mockResolvedValue(current),
        update: jest.fn().mockResolvedValue({ ...current, releaseId: 'manual-release' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      release: { findFirst: jest.fn().mockResolvedValue({ id: 'manual-release', status: 'PLANNING' }) },
      initiative: { findFirst: jest.fn().mockResolvedValue({ id: 'initiative' }) },
      auditLog: { create: jest.fn() },
    };
    prisma = {
      requirement: { findFirst: jest.fn().mockResolvedValue({ productId: 'product' }) },
      $transaction: jest.fn().mockImplementation((callback: (transaction: any) => unknown) => callback(tx)),
    };
    controller = new RequirementsController(prisma);
  });

  it('takes the product lock before validating links and creating a requirement', async () => {
    await controller.createRequirement(req, 'product', { title: 'A new requirement', releaseId: 'manual-release', initiativeId: 'initiative' });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.release.findFirst.mock.invocationCallOrder[0]);
    expect(tx.release.findFirst).toHaveBeenCalledWith({ where: { id: 'manual-release', productId: 'product', organisationId: 'org' }, select: { id: true, status: true } });
    expect(tx.initiative.findFirst).toHaveBeenCalledWith({ where: { id: 'initiative', productId: 'product', organisationId: 'org' }, select: { id: true } });
    expect(tx.initiative.findFirst.mock.invocationCallOrder[0]).toBeLessThan(tx.requirement.create.mock.invocationCallOrder[0]);
    expect(tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ organisationId: 'org', actorUserId: 'actor', action: 'CREATED' }) }));
  });

  it('rejects a foreign release inside the transaction without writing a requirement or audit', async () => {
    tx.release.findFirst.mockResolvedValue(null);
    await expect(controller.createRequirement(req, 'product', { title: 'A new requirement', releaseId: 'foreign-release' })).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.requirement.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('rereads current state after taking the lock before changing a manual release link', async () => {
    await controller.updateRequirement(req, current.id, { releaseId: 'manual-release' });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.requirement.findFirst.mock.invocationCallOrder[0]);
    expect(tx.requirement.findFirst).toHaveBeenCalledWith({ where: { id: current.id, organisationId: 'org', productId: 'product' } });
    expect(tx.release.findFirst.mock.invocationCallOrder[0]).toBeLessThan(tx.requirement.update.mock.invocationCallOrder[0]);
    expect(tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ before: current, after: expect.objectContaining({ releaseId: 'manual-release' }) }) }));
  });

  it('does not update a requirement that disappeared before the product lock was acquired', async () => {
    tx.requirement.findFirst.mockResolvedValue(null);
    await expect(controller.updateRequirement(req, current.id, { title: 'A changed requirement' })).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.requirement.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it.each(['READY', 'RELEASED'])('does not add a new requirement to a %s release', async status => {
    tx.release.findFirst.mockResolvedValue({ id: 'manual-release', status });
    await expect(controller.createRequirement(req, 'product', { title: 'A new requirement', releaseId: 'manual-release' })).rejects.toThrow('Choose a release in Planning');
    expect(tx.requirement.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('does not unlink work from a ready release until its scope is opened for planning', async () => {
    tx.release.findFirst.mockResolvedValue({ id: current.releaseId, status: 'READY' });
    await expect(controller.updateRequirement(req, current.id, { releaseId: null })).rejects.toThrow('Return the current release to Planning');
    expect(tx.requirement.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('permits ordinary edits that retain an existing released-version link', async () => {
    tx.release.findFirst.mockResolvedValue({ id: current.releaseId, status: 'RELEASED' });
    await expect(controller.updateRequirement(req, current.id, { title: 'Clarified requirement', releaseId: current.releaseId })).resolves.toBeDefined();
    expect(tx.requirement.update).toHaveBeenCalledWith(expect.objectContaining({ data: { title: 'Clarified requirement', releaseId: current.releaseId } }));
  });

  it('validates the destination as well as the current release before moving work', async () => {
    tx.release.findFirst.mockResolvedValueOnce({ id: current.releaseId, status: 'PLANNING' }).mockResolvedValueOnce({ id: 'manual-release', status: 'READY' });
    await expect(controller.updateRequirement(req, current.id, { releaseId: 'manual-release' })).rejects.toThrow('Choose a release in Planning');
    expect(tx.requirement.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('revalidates all bulk IDs inside the product lock and records their current status', async () => {
    expect(await controller.bulkUpdate(req, 'product', { ids: [current.id], status: 'SHIPPED' })).toEqual({ updated: 1, status: 'SHIPPED' });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.requirement.findMany.mock.invocationCallOrder[0]);
    expect(tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ before: { requirements: [{ id: current.id, status: 'IN_BUILD' }] }, after: { ids: [current.id], status: 'SHIPPED' } }) }));
    tx.requirement.updateMany.mockClear();
    tx.auditLog.create.mockClear();
    await expect(controller.bulkUpdate(req, 'product', { ids: [current.id, 'foreign-requirement'], status: 'SHIPPED' })).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.requirement.updateMany).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
});
