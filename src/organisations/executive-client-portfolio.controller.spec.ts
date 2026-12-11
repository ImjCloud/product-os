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
      membership: { findMany: jest.fn().mockResolvedValue([{ organisationId: 'org-a' }]) },
      organisation: { findMany: jest.fn().mockResolvedValue([{
        id: 'org-a', name: 'Client Alpha', createdAt: new Date('2020-01-01'),
        clientProfile: { contactName: 'A', email: 'contact@example.test', phone: '', website: '', relationshipStartedAt: new Date('2020-01-01'), notes: '' },
        products: [{ id: 'project-a', archivedAt: null, createdAt: new Date('2025-01-01') }, { id: 'project-b', archivedAt: new Date('2026-01-01'), createdAt: new Date('2024-01-01') }],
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
    expect(result.totals).toMatchObject({ clients: 1, projects: 2, activeProjects: 1, archivedProjects: 1, openTasks: 4, markedDone: 6 });
    expect(result.clients[0].relationshipIndex).toBeGreaterThanOrEqual(6);
    expect(db.membership.findMany).toHaveBeenCalledWith({ where: { userId: 'executive-a', role: { not: 'ROLE_ADMIN' }, businessRole: { in: ['CEO','CIO','EXECUTIVE'] } }, select: { organisationId: true } });
    expect(db.organisation.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['org-a'] } } }));
    expect(db.actionItem.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      organisationId: { in: ['org-a'] },
      OR: expect.arrayContaining([{ visibility: 'SHARED' }, { createdById: 'executive-a' }]),
    }) }));
  });

  it('never exposes the client directory to non-executives', async () => {
    db.membership.findMany.mockResolvedValueOnce([]);
    await expect(controller.clients(request)).rejects.toThrow(ForbiddenException);
    expect(db.organisation.findMany).not.toHaveBeenCalled();
    expect(db.actionItem.groupBy).not.toHaveBeenCalled();
  });
});
