import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { MembersController } from './members.controller';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest } from '../auth/organisation.guard';

describe('Organisation job function administration', () => {
  const organisationId = 'org-a';
  const owner = { organisationMembership: { organisationId, userId: 'owner-1', role: 'OWNER' } } as unknown as AuthenticatedRequest;
  const admin = { organisationMembership: { organisationId, userId: 'admin-1', role: 'ADMIN' } } as unknown as AuthenticatedRequest;
  const member = { organisationMembership: { organisationId, userId: 'ba-1', role: 'CONTRIBUTOR' } } as unknown as AuthenticatedRequest;
  let db: any;
  let tx: any;
  let controller: MembersController;

  beforeEach(() => {
    tx = {
      membership: {
        findUnique: jest.fn().mockResolvedValue({ id: 'membership-a', userId: 'employee-a', role: 'CONTRIBUTOR', businessRole: null }),
        update: jest.fn().mockResolvedValue({ id: 'membership-a', businessRole: 'PROJECT_MANAGER' }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    db = {
      $transaction: jest.fn(async (callback: (trx: any) => Promise<unknown>) => callback(tx)),
      membership: { findMany: jest.fn().mockResolvedValue([{ userId: 'employee-a', user: { id: 'employee-a', name: 'Manager', email: 'manager@example.test' } }]) },
    };
    controller = new MembersController(db as PrismaService);
  });

  it('lets an owner assign a project-manager job function with audit history', async () => {
    const result = await controller.updateBusinessRole(owner, organisationId, 'employee-a', { businessRole: 'PROJECT_MANAGER' });
    expect(result.businessRole).toBe('PROJECT_MANAGER');
    expect(tx.membership.update).toHaveBeenCalledWith({ where: { id: 'membership-a' }, data: { businessRole: 'PROJECT_MANAGER' } });
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      organisationId, action: 'BUSINESS_ROLE_CHANGED', before: { businessRole: null },
      after: { businessRole: 'PROJECT_MANAGER', userId: 'employee-a' },
    }) });
  });

  it('rejects contributors, cross-organisation requests, and self-declared roles', async () => {
    await expect(controller.updateBusinessRole(member, organisationId, 'employee-a', { businessRole: 'CEO' })).rejects.toThrow(ForbiddenException);
    await expect(controller.updateBusinessRole(owner, 'other-org', 'employee-a', { businessRole: 'CEO' })).rejects.toThrow(ForbiddenException);
    await expect(controller.updateBusinessRole(owner, organisationId, 'employee-a', { businessRole: 'CEO', role: 'OWNER' })).rejects.toThrow(BadRequestException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("does not let admins change the owner's job function", async () => {
    tx.membership.findUnique.mockResolvedValueOnce({ id: 'owner-membership', userId: 'owner-1', role: 'OWNER', businessRole: null });
    await expect(controller.updateBusinessRole(admin, organisationId, 'owner-1', { businessRole: 'CEO' })).rejects.toThrow(ForbiddenException);
    expect(tx.membership.update).not.toHaveBeenCalled();
  });

  it('does not write duplicate audits when the job function stays unchanged', async () => {
    tx.membership.findUnique.mockResolvedValueOnce({ id: 'membership-a', role: 'CONTRIBUTOR', businessRole: 'STAFF' });
    await controller.updateBusinessRole(owner, organisationId, 'employee-a', { businessRole: 'STAFF' });
    expect(tx.membership.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('rejects unknown members', async () => {
    tx.membership.findUnique.mockResolvedValueOnce(null);
    await expect(controller.updateBusinessRole(owner, organisationId, 'missing', { businessRole: 'STAFF' })).rejects.toThrow(NotFoundException);
  });

  it('returns only assigned project managers within the selected organisation', async () => {
    const result = await controller.projectManagers(member, organisationId);
    expect(result).toHaveLength(1);
    expect(db.membership.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { organisationId, businessRole: 'PROJECT_MANAGER', companySetupOnly: false, role: { in: ['OWNER', 'ADMIN', 'PRODUCT_MANAGER', 'CONTRIBUTOR'] } },
      select: { userId: true, user: { select: { id: true, name: true, email: true } } },
    }));
    await expect(controller.projectManagers(member, 'another-org')).rejects.toThrow(ForbiddenException);
  });
});
