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
      membership: { findUnique: jest.fn().mockResolvedValue({ businessRole: 'CEO' }) },
      product: { findMany: jest.fn().mockResolvedValue([
        { id: 'project-1', name: 'Client build', archivedAt: null, updatedAt: new Date() },
        { id: 'project-2', name: 'Old delivery', archivedAt: new Date(), updatedAt: new Date() },
      ]) },
      actionItem: { groupBy: jest.fn().mockResolvedValue([
        { productId: 'project-1', status: 'TODO', _count: { _all: 3 } },
        { productId: 'project-1', status: 'DONE', _count: { _all: 5 } },
      ]) },
    };
    controller = new ExecutiveController(db as PrismaService);
  });
  it('allows a designated executive even without edit access', async () => {
    const result = await controller.summary(request, organisationId);
    expect(result.totals).toEqual({ projects: 2, activeProjects: 1, archivedProjects: 1, openTasks: 3, markedDone: 5 });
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
  it('returns empty totals without querying action items when no projects exist', async () => {
    db.product.findMany.mockResolvedValueOnce([]);
    const data = await controller.summary(request, organisationId);
    expect(data.totals.projects).toBe(0);
    expect(data.totals.openTasks).toBe(0);
    expect(db.actionItem.groupBy).not.toHaveBeenCalled();
  });
});
