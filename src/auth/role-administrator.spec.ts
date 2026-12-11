import { ForbiddenException } from '@nestjs/common';
import { OrganisationGuard, AuthenticatedRequest } from '../auth/organisation.guard';
import { MembersController } from '../organisations/members.controller';
import { PrismaService } from '../database/prisma.service';

describe('Role administrator access isolation', () => {
  const organisationId = 'org-a';
  const roleAdmin = { organisationMembership: { organisationId, userId: 'role-admin', role: 'ROLE_ADMIN' } } as unknown as AuthenticatedRequest;
  let prisma: any, controller: MembersController;
  beforeEach(() => {
    prisma = {
      membership: {
        findUnique: jest.fn().mockResolvedValue({ id: 'member-a', userId: 'staff-a', role: 'CONTRIBUTOR', businessRole: 'STAFF' }),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({ id: 'member-a', userId: 'staff-a', role: 'CONTRIBUTOR', businessRole: 'PROJECT_MANAGER' }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-a' }) },
      $transaction: jest.fn((fn: any) => fn(prisma)),
    };
    controller = new MembersController(prisma as PrismaService);
  });

  it('allows a designated role administrator to change another member job function with audit history', async () => {
    const result = await controller.updateBusinessRole(roleAdmin, organisationId, 'staff-a', { businessRole: 'PROJECT_MANAGER' });
    expect(result.businessRole).toBe('PROJECT_MANAGER');
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: 'BUSINESS_ROLE_CHANGED', actorUserId: 'role-admin',
    }) });
  });

  it('cannot assign themselves executive status or alter administrator job functions', async () => {
    await expect(controller.updateBusinessRole(roleAdmin, organisationId, 'role-admin', { businessRole: 'CEO' })).rejects.toThrow(ForbiddenException);
    prisma.membership.findUnique.mockResolvedValueOnce({ id: 'owner-a', userId: 'owner-a', role: 'OWNER', businessRole: 'CEO' });
    await expect(controller.updateBusinessRole(roleAdmin, organisationId, 'owner-a', { businessRole: 'EXECUTIVE' })).rejects.toThrow(ForbiddenException);
    expect(prisma.membership.update).not.toHaveBeenCalled();
  });

  it('cannot add members, change security access, or delete people', async () => {
    await expect(controller.add(roleAdmin, organisationId, { email: 'someone@example.test' })).rejects.toThrow(ForbiddenException);
    await expect(controller.updateRole(roleAdmin, organisationId, 'staff-a', { role: 'ADMIN' })).rejects.toThrow(ForbiddenException);
    await expect(controller.remove(roleAdmin, organisationId, 'staff-a')).rejects.toThrow(ForbiddenException);
  });

  it('permits only annotated job-directory routes through the organisation guard', async () => {
    const bearer: any = { canActivate: jest.fn().mockResolvedValue(true) };
    const guardPrisma: any = { membership: { findUnique: jest.fn().mockResolvedValue({
      organisationId, userId: 'role-admin', role: 'ROLE_ADMIN',
    }) } };
    const guard = new OrganisationGuard(guardPrisma, bearer);
    const req: any = { user: { sub: 'role-admin' }, headers: { 'x-organisation-id': organisationId } };
    const ctx = (handler: Function) => ({
      getHandler: () => handler,
      switchToHttp: () => ({ getRequest: () => req }),
    }) as any;
    await expect(guard.canActivate(ctx(controller.list))).resolves.toBe(true);
    await expect(guard.canActivate(ctx(controller.updateBusinessRole))).resolves.toBe(true);
    await expect(guard.canActivate(ctx(controller.add))).rejects.toThrow(ForbiddenException);
    await expect(guard.canActivate(ctx(async function readProjects() {}))).rejects.toThrow(ForbiddenException);
  });
});
