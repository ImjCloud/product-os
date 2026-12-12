import { ForbiddenException } from '@nestjs/common';
import { ExecutiveController } from './executive.controller';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest } from '../auth/organisation.guard';

describe('Executive overview permissions', () => {
  const organisationId = 'org-a';
  const request = { organisationMembership: { organisationId, userId: 'exec-a', role: 'VIEWER' } } as unknown as AuthenticatedRequest;
  let db: any;
  let controller: ExecutiveController;
  beforeEach(() => {
    db = {
      membership: { findUnique: jest.fn().mockResolvedValue({ businessRole: 'CEO' }), findMany: jest.fn().mockResolvedValue([{ userId: 'pm-a', user: { name: 'Project Manager', email: 'pm@example.test' } }]), groupBy: jest.fn().mockResolvedValue([{ businessRole: 'STAFF', _count: { _all: 2 } }, { businessRole: 'PROJECT_MANAGER', _count: { _all: 1 } }, { businessRole: 'EXECUTIVE', _count: { _all: 1 } }]) },
      product: { findMany: jest.fn().mockResolvedValue([
        { id: 'project-1', name: 'Client build', archivedAt: null, updatedAt: new Date(), projectManagerId: 'pm-a', _count: { releases: 2 } },
        { id: 'project-2', name: 'Old delivery', archivedAt: new Date(), updatedAt: new Date(), projectManagerId: null, _count: { releases: 0 } },
      ]) },
      actionItem: { findMany: jest.fn().mockResolvedValue([{
        id: 'blocked-a', title: 'Waiting for client sign-off', productId: 'project-1',
        product: { name: 'Client build' }, assignee: { name: 'Staff Member', email: 'staff@example.test' },
        requirement: { title: 'Approve new workflow', organisationId, productId: 'project-1' },
      }]), groupBy: jest.fn().mockResolvedValue([
        { productId: 'project-1', status: 'TODO', _count: { _all: 2 } },
        { productId: 'project-1', status: 'BLOCKED', _count: { _all: 1 } },
        { productId: 'project-1', status: 'DONE', _count: { _all: 5 } },
      ]) },
    };
    controller = new ExecutiveController(db as PrismaService);
  });
  it('allows a designated executive even without edit access', async () => {
    const result = await controller.summary(request, organisationId);
    expect(result.totals).toEqual({ projects: 2, activeProjects: 1, archivedProjects: 1, openTasks: 3, markedDone: 5 });
    expect(result.projects[0]).toMatchObject({ projectManager: 'Project Manager', releasedVersions: 2, taskCounts: { open: 3, done: 5, blocked: 1 } });
    expect(result.projects[1]).toMatchObject({ projectManager: null, releasedVersions: 0, taskCounts: { open: 0, done: 0, blocked: 0 } });
    expect(db.membership.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organisationId, userId: { in: ['pm-a'] }, businessRole: 'PROJECT_MANAGER' }),
    }));
    expect(result.team).toEqual({ members: 4, staff: 2, projectManagers: 1, businessAnalysts: 0 });
    expect(db.membership.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: { organisationId, role: { not: 'ROLE_ADMIN' } },
    }));
    expect(result.blockers[0]).toMatchObject({ title: 'Waiting for client sign-off', requirementTitle: 'Approve new workflow' });
    expect(db.actionItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organisationId, visibility: 'SHARED', status: 'BLOCKED' }),
      take: 5,
    }));
    expect(db.actionItem.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organisationId, OR: expect.arrayContaining([{ visibility: 'SHARED' }, { createdById: 'exec-a' }]) }),
    }));
  });
  it('does not leak executive data to BA, project manager, admin without executive appointment, or staff', async () => {
    for (const businessRole of ['BUSINESS_ANALYST','PROJECT_MANAGER','STAFF',null]) {
      db.membership.findUnique.mockResolvedValueOnce({ businessRole });
      await expect(controller.summary(request, organisationId)).rejects.toThrow(ForbiddenException);
    }
    expect(db.product.findMany).not.toHaveBeenCalled();
  });
  it('rejects organisation header and path mismatches before querying data', async () => {
    await expect(controller.summary(request, 'another-organisation')).rejects.toThrow(ForbiddenException);
    expect(db.membership.findUnique).not.toHaveBeenCalled();
  });
  it('lists only current project participants and their shared open assignments', async () => {
    db.product.findFirst = jest.fn().mockResolvedValue({ projectManagerId: 'pm-a' });
    db.actionItem.findMany.mockResolvedValueOnce([
      { id: 'task-a', assigneeId: 'staff-a', status: 'BLOCKED', title: 'Waiting for approval' },
      { id: 'task-b', assigneeId: 'staff-a', status: 'DONE', title: 'Completed work' },
      { id: 'task-c', assigneeId: 'former-member', status: 'TODO', title: 'Old assignment' },
    ]);
    db.membership.findMany.mockResolvedValueOnce([
      { userId: 'staff-a', user: { name: 'Staff Member', email: 'staff@example.test' } },
      { userId: 'pm-a', user: { name: 'Project Manager', email: 'pm@example.test' } },
    ]);
    expect(await controller.projectTeam(request, organisationId, 'project-1')).toEqual([
      { id: 'pm-a', name: 'Project Manager', leadsProject: true, assigned: 0, blocked: 0, openTasks: [] },
      { id: 'staff-a', name: 'Staff Member', leadsProject: false, assigned: 2, blocked: 1, openTasks: [{ id: 'task-a', title: 'Waiting for approval', blocked: true }] },
    ]);
    expect(db.actionItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { organisationId, productId: 'project-1', visibility: 'SHARED', assigneeId: { not: null } },
    }));
    db.membership.findUnique.mockResolvedValueOnce({ businessRole: 'STAFF' });
    await expect(controller.projectTeam(request, organisationId, 'project-1')).rejects.toThrow(ForbiddenException);
    expect(db.product.findFirst).toHaveBeenCalledTimes(1);
  });
  it('returns empty totals without querying action items when no projects exist', async () => {
    db.product.findMany.mockResolvedValueOnce([]);
    const data = await controller.summary(request, organisationId);
    expect(data.totals.projects).toBe(0);
    expect(data.totals.openTasks).toBe(0);
    expect(db.actionItem.groupBy).not.toHaveBeenCalled();
  });
});
