import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { RequirementsController } from './requirements.controller';

const req: any = { organisationMembership: { organisationId: 'org', userId: 'analyst', role: 'CONTRIBUTOR', businessRole: 'BUSINESS_ANALYST' } };
const now = new Date();
const record = { id: 'requirement', organisationId: 'org', productId: 'product', status: 'IN_BUILD', retiredAt: null, retirementReason: null, releaseId: 'planning' };
const body = { reason: 'Customer no longer needs it', openTaskIds: ['task-1'] };

describe('Retire requirement safely', () => {
  let prisma: any;
  let tx: any;
  let subject: RequirementsController;
  beforeEach(() => {
    tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'product' }]),
      product: { findFirst: jest.fn().mockResolvedValue({ leadAnalystId: 'analyst', assistantAnalystId: null, projectManagerId: 'manager', organisation: { isPersonal: false } }) },
      requirement: { findFirst: jest.fn().mockResolvedValue(record), findMany: jest.fn().mockResolvedValue([record]),
        update: jest.fn().mockResolvedValue({ retiredAt: now, retirementReason: body.reason }), updateMany: jest.fn() },
      release: { findFirst: jest.fn().mockResolvedValue({ id: 'planning', status: 'PLANNING' }) },
      actionItem: { findMany: jest.fn().mockResolvedValue([{ id: 'task-1' }]), update: jest.fn(), updateMany: jest.fn() },
      auditLog: { create: jest.fn() },
    };
    prisma = {
      product: { findFirst: jest.fn().mockResolvedValue({ id: 'product' }) },
      requirement: { findFirst: jest.fn().mockResolvedValue({ productId: 'product' }), findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((callback: (transaction: any) => unknown) => callback(tx)),
    };
    subject = new RequirementsController(prisma);
  });

  it('requires a non-blank reason and prevents a cross-tenant lookup', async () => {
    await expect(subject.retire(req, 'requirement', { ...body, reason: ' ' })).rejects.toBeInstanceOf(BadRequestException);
    prisma.requirement.findFirst.mockResolvedValue(null);
    await expect(subject.retire(req, 'requirement', body)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.requirement.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'requirement', organisationId: 'org' } }));
    expect(tx.requirement.update).not.toHaveBeenCalled();
  });

  it('keeps active and retired lists clearly separate', async () => {
    await subject.listRequirements(req, 'product');
    expect(prisma.requirement.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { organisationId: 'org', productId: 'product', retiredAt: null } }));
    await subject.listRequirements(req, 'product', undefined, 'true');
    expect(prisma.requirement.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { organisationId: 'org', productId: 'product', retiredAt: { not: null } } }));
  });

  it('requires assignment/role and a fresh confirmation under the project lock', async () => {
    const unassigned = { headers: {}, organisationMembership: { ...req.organisationMembership, userId: 'someone-else' } };
    await expect(subject.retire(unassigned, 'requirement', body)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(subject.retire(req, 'requirement', { ...body, openTaskIds: [] })).rejects.toBeInstanceOf(ConflictException);
    expect(tx.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(tx.actionItem.findMany.mock.invocationCallOrder[0]);
    expect(tx.requirement.update).not.toHaveBeenCalled();
  });

  it.each(['READY', 'RELEASED'])('does not retire a requirement in a %s release', async status => {
    tx.release.findFirst.mockResolvedValue({ id: 'planning', status });
    await expect(subject.retire(req, 'requirement', body)).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.requirement.update).not.toHaveBeenCalled();
  });

  it('retirement is idempotent and cannot be reclassified as shipped', async () => {
    tx.requirement.findFirst.mockResolvedValue({ ...record, retiredAt: now, retirementReason: 'Original reason' });
    await expect(subject.retire(req, 'requirement', body)).resolves.toEqual({ retiredAt: now, retirementReason: 'Original reason' });
    await expect(subject.updateRequirement(req, 'requirement', { status: 'SHIPPED' })).rejects.toBeInstanceOf(ConflictException);
    tx.requirement.findMany.mockResolvedValue([{ ...record, retiredAt: now }]);
    await expect(subject.bulkUpdate(req, 'product', { ids: ['requirement'], status: 'SHIPPED' })).rejects.toBeInstanceOf(ConflictException);
    expect(tx.requirement.update).not.toHaveBeenCalled();
    expect(tx.requirement.updateMany).not.toHaveBeenCalled();
  });

  it('records the reason and open tasks without mutating tasks, release membership or lifecycle status', async () => {
    await expect(subject.retire(req, 'requirement', body)).resolves.toEqual({ retiredAt: now, retirementReason: body.reason });
    expect(tx.requirement.update).toHaveBeenCalledWith({
      where: { id: 'requirement', organisationId: 'org', productId: 'product' },
      data: { retiredAt: expect.any(Date), retirementReason: body.reason },
      select: { retiredAt: true, retirementReason: true },
    });
    expect(tx.actionItem.update).not.toHaveBeenCalled();
    expect(tx.actionItem.updateMany).not.toHaveBeenCalled();
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ organisationId: 'org',
      actorUserId: 'analyst', action: 'RETIRED', entityId: 'requirement',
      after: { retiredAt: now.toISOString(), reason: body.reason, openTaskIds: ['task-1'] },
    }) });
  });
});
