import { ForbiddenException } from '@nestjs/common';
import { OrganisationsController } from './organisations.controller';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest } from '../auth/organisation.guard';

describe('Portfolio summary task visibility and completion', () => {
  const organisationId = 'org-a';
  const productId = 'project-a';
  const request = { user: { sub: 'member-a' } } as AuthenticatedRequest;
  let db: any;
  let controller: OrganisationsController;

  beforeEach(() => {
    db = {
      membership: { findUnique: jest.fn().mockResolvedValue({ organisationId }) },
      product: { findMany: jest.fn().mockResolvedValue([{ id: productId, name: 'Client delivery', description: null, updatedAt: new Date() }]) },
      initiative: { groupBy: jest.fn().mockResolvedValue([]) },
      actionItem: {
        findMany: jest.fn()
          .mockResolvedValueOnce([{ productId, dueAt: null }])
          .mockResolvedValueOnce([]),
        groupBy: jest.fn().mockResolvedValue([{ productId, _count: { _all: 2 } }]),
      },
      risk: { groupBy: jest.fn().mockResolvedValue([]), findMany: jest.fn().mockResolvedValue([]) },
      issue: { groupBy: jest.fn().mockResolvedValue([]), findMany: jest.fn().mockResolvedValue([]) },
      decision: { groupBy: jest.fn().mockResolvedValue([]), findMany: jest.fn().mockResolvedValue([]) },
      dependency: { groupBy: jest.fn().mockResolvedValue([]), findMany: jest.fn().mockResolvedValue([]) },
      changeRequest: { groupBy: jest.fn().mockResolvedValue([]), findMany: jest.fn().mockResolvedValue([]) },
    };
    controller = new OrganisationsController(db as PrismaService);
  });

  it('reports marked-done and open task counts separately', async () => {
    const portfolio = await controller.portfolioOverview(request, organisationId);
    expect(portfolio.totals).toMatchObject({ products: 1, actionsOpen: 1, actionsDone: 2, actionsOverdue: 0 });
    expect(portfolio.products[0].counts).toMatchObject({ actionsOpen: 1, actionsDone: 2 });
    expect(db.actionItem.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      by: ['productId'],
      where: expect.objectContaining({ organisationId, status: 'DONE', productId: { in: [productId] } }),
    }));
    const doneFilter = db.actionItem.groupBy.mock.calls[0][0].where;
    expect(doneFilter.OR).toEqual(expect.arrayContaining([
      expect.objectContaining({ visibility: 'SHARED' }),
      expect.objectContaining({ createdById: 'member-a' }),
    ]));
  });

  it('never exposes portfolio data to a role-assignment-only administrator', async () => {
    db.membership.findUnique.mockResolvedValueOnce({ organisationId, role: 'ROLE_ADMIN' });
    await expect(controller.portfolioOverview(request, organisationId)).rejects.toThrow(ForbiddenException);
    expect(db.product.findMany).not.toHaveBeenCalled();
    expect(db.actionItem.groupBy).not.toHaveBeenCalled();
  });

  it('never returns any portfolio data to a non-member', async () => {
    db.membership.findUnique.mockResolvedValueOnce(null);
    await expect(controller.portfolioOverview(request, organisationId)).rejects.toThrow(ForbiddenException);
    expect(db.actionItem.groupBy).not.toHaveBeenCalled();
  });

  it('returns zero counts without querying tasks when there are no projects', async () => {
    db.product.findMany.mockResolvedValueOnce([]);
    const portfolio = await controller.portfolioOverview(request, organisationId);
    expect(portfolio.totals).toMatchObject({ products: 0, actionsOpen: 0, actionsDone: 0 });
    expect(db.actionItem.groupBy).not.toHaveBeenCalled();
  });
});
