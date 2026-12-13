import { ForbiddenException } from '@nestjs/common';
import { ExecutiveClientPortfolioController } from './executive-client-portfolio.controller';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest } from '../auth/organisation.guard';

describe('Cross-organisation executive clients', () => {
  const request = { user: { sub: 'executive-a' } } as AuthenticatedRequest;
  let db: any;
  let controller: ExecutiveClientPortfolioController;
  beforeEach(() => {
    db = {
      membership: { findMany: jest.fn().mockResolvedValue([{ organisationId: 'org-a' }]), groupBy: jest.fn().mockResolvedValue([{ organisationId: 'org-a', _count: { _all: 4 } }]) },
      organisation: { findMany: jest.fn().mockResolvedValue([{
        id: 'org-a', name: 'Client Alpha', createdAt: new Date('2020-01-01'),
        clientProfile: { contactName: 'A', email: 'contact@example.test', phone: '', website: '', relationshipStartedAt: new Date('2020-01-01'), notes: '' },
        products: [{ id: 'project-a', archivedAt: null, createdAt: new Date('2025-01-01'), _count: { releases: 2 } }, { id: 'project-b', archivedAt: new Date('2026-01-01'), createdAt: new Date('2024-01-01'), _count: { releases: 1 } }],
      }]) },
      actionItem: { groupBy: jest.fn().mockResolvedValue([
        { organisationId: 'org-a', status: 'TODO', _count: { _all: 4 } },
        { organisationId: 'org-a', status: 'DONE', _count: { _all: 6 } },
      ]) },
    };
    controller = new ExecutiveClientPortfolioController(db as PrismaService);
  });

  it('returns client activity and transparent scoring only for authorised executive organisations', async () => {
    const result = await controller.clients(request);
    expect(result.totals).toMatchObject({ clients: 1, projects: 2, activeProjects: 1, archivedProjects: 1, openTasks: 4, markedDone: 6, releasedVersions: 3 });
    expect(result.clients[0].staffCount).toBe(4);
    expect(db.membership.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: { organisationId: { in: ['org-a'] }, role: { not: 'ROLE_ADMIN' }, businessRole: 'STAFF' },
    }));
    expect(result.clients[0].relationshipIndex).toBeGreaterThanOrEqual(6);
    expect(db.membership.findMany).toHaveBeenCalledWith({ where: { userId: 'executive-a', companySetupOnly: false, role: { not: 'ROLE_ADMIN' }, businessRole: { in: ['CEO','CIO','EXECUTIVE'] } }, select: { organisationId: true } });
    expect(db.organisation.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['org-a'] } } }));
    expect(db.actionItem.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      organisationId: { in: ['org-a'] },
      OR: expect.arrayContaining([{ visibility: 'SHARED' }, { createdById: 'executive-a' }]),
    }) }));
  });

  it('ranks both client examples above 100 and counts tenure on the UTC anniversary', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-11T00:00:00Z'));
    try {
      db.membership.findMany.mockResolvedValue([{ organisationId: 'a' }, { organisationId: 'b' }]);
      db.organisation.findMany.mockResolvedValue([{
        id: 'a', name: 'Client A', clientProfile: { relationshipStartedAt: new Date('2016-12-11') },
        products: Array.from({ length: 20 }, () => ({ archivedAt: null, _count: { releases: 0 } })),
      }, {
        id: 'b', name: 'Client B', clientProfile: { relationshipStartedAt: new Date('2021-12-11') },
        products: Array.from({ length: 30 }, () => ({ archivedAt: null, _count: { releases: 0 } })),
      }]);
      const { clients } = await controller.clients(request);
      expect(clients).toMatchObject([
        { id: 'b', tenureYears: 5, relationshipIndex: 115 },
        { id: 'a', tenureYears: 10, relationshipIndex: 110 },
      ]);

      clock.mockReturnValue(Date.parse('2026-12-10T23:59:59Z'));
      const before = await controller.clients(request);
      expect(before.clients.map(client => client.tenureYears)).toEqual([4, 9]);
    } finally {
      clock.mockRestore();
    }
  });

  it('never exposes the client directory to non-executives', async () => {
    db.membership.findMany.mockResolvedValueOnce([]);
    await expect(controller.clients(request)).rejects.toThrow(ForbiddenException);
    expect(db.organisation.findMany).not.toHaveBeenCalled();
    expect(db.actionItem.groupBy).not.toHaveBeenCalled();
  });
  it('resolves project managers only from an eligible membership in that project workspace', async () => {
    db.product = { findMany: jest.fn().mockResolvedValue([
      { id: 'one', name: 'First', organisation: { id: 'org-a', name: 'A' }, projectManagerId: 'manager-a' },
      { id: 'two', name: 'Second', organisation: { id: 'org-b', name: 'B' }, projectManagerId: 'manager-a' },
    ]) };
    db.release = { findMany: jest.fn().mockResolvedValue([]) };
    db.membership.findMany
      .mockResolvedValueOnce([{ organisationId: 'org-a' }, { organisationId: 'org-b' }])
      .mockResolvedValueOnce([{ organisationId: 'org-a', userId: 'manager-a', user: { name: 'Lead A', email: 'a@example.test' } }]);
    const result = await controller.deliveryOverview(request);
    expect(result.projects.map(project => project.projectManager)).toEqual(['Lead A', null]);
    expect(result.projects[0]).not.toHaveProperty('projectManagerId');
    expect(db.product.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { organisationId: { in: ['org-a', 'org-b'] }, archivedAt: null },
    }));
  });

});
