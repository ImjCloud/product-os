import { Controller, ForbiddenException, Get, Param, Req, UseGuards } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { OrganisationGuard, AuthenticatedRequest } from '../auth/organisation.guard';
import { visibleActionItemFilter } from '../action-items/action-item-access';

// Job functions must be assigned by an organisation administrator; they cannot be self-declared at signup.
const EXECUTIVE_FUNCTIONS = new Set(['CEO', 'CIO', 'EXECUTIVE']);

@Controller('organisations/:organisationId/executive')
@UseGuards(OrganisationGuard)
export class ExecutiveController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('summary')
  async summary(@Req() req: AuthenticatedRequest, @Param('organisationId') organisationId: string) {
    const selected = req.organisationMembership!;
    if (organisationId !== selected.organisationId) throw new ForbiddenException('Organisation access denied.');
    const membership = await this.prisma.membership.findUnique({
      where: { organisationId_userId: { organisationId, userId: selected.userId } },
      select: { businessRole: true },
    });
    if (!membership || !membership.businessRole || !EXECUTIVE_FUNCTIONS.has(membership.businessRole)) {
      throw new ForbiddenException('Executive access is required.');
    }
    const products = await this.prisma.product.findMany({
      where: { organisationId },
      select: { id: true, name: true, archivedAt: true, updatedAt: true },
      orderBy: { updatedAt: 'desc' },
    });
    const ids = products.map(project => project.id);
    const tasks = ids.length ? await this.prisma.actionItem.groupBy({
      by: ['productId', 'status'],
      where: { organisationId, productId: { in: ids }, ...visibleActionItemFilter(selected.userId) },
      _count: { _all: true },
    }) : [];
    const counts = new Map<string, { open: number; done: number }>();
    for (const task of tasks) {
      const item = counts.get(task.productId) || { open: 0, done: 0 };
      if (task.status === 'DONE') item.done += task._count._all;
      else item.open += task._count._all;
      counts.set(task.productId, item);
    }
    return {
      generatedAt: new Date().toISOString(),
      totals: {
        projects: products.length,
        activeProjects: products.filter(project => !project.archivedAt).length,
        archivedProjects: products.filter(project => !!project.archivedAt).length,
        openTasks: [...counts.values()].reduce((sum, value) => sum + value.open, 0),
        markedDone: [...counts.values()].reduce((sum, value) => sum + value.done, 0),
      },
      projects: products.map(project => ({ ...project, taskCounts: counts.get(project.id) || { open: 0, done: 0 } })),
    };
  }
}
