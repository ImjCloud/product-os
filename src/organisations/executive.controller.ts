import { Controller, ForbiddenException, Get, NotFoundException, Param, Req, UseGuards } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { OrganisationGuard, AuthenticatedRequest } from '../auth/organisation.guard';
import { visibleActionItemFilter } from '../action-items/action-item-access';

// Job functions must be assigned by an organisation administrator; they cannot be self-declared at signup.
const EXECUTIVE_FUNCTIONS = new Set(['CEO', 'CIO', 'EXECUTIVE']);

@Controller('organisations/:organisationId/executive')
@UseGuards(OrganisationGuard)
export class ExecutiveController {
  constructor(private readonly prisma: PrismaService) {}

  private async requireExecutive(req: AuthenticatedRequest, organisationId: string) {
    const selected = req.organisationMembership!;
    if (organisationId !== selected.organisationId) throw new ForbiddenException('Organisation access denied.');
    const membership = await this.prisma.membership.findUnique({
      where: { organisationId_userId: { organisationId, userId: selected.userId } },
      select: { businessRole: true },
    });
    if (!membership || !membership.businessRole || !EXECUTIVE_FUNCTIONS.has(membership.businessRole)) {
      throw new ForbiddenException('Executive access is required.');
    }
    return selected.userId;
  }

  @Get('projects/:productId/team')
  async projectTeam(@Req() req: AuthenticatedRequest, @Param('organisationId') organisationId: string, @Param('productId') productId: string) {
    await this.requireExecutive(req, organisationId);
    const project = await this.prisma.product.findFirst({
      where: { id: productId, organisationId }, select: { projectManagerId: true },
    });
    if (!project) throw new NotFoundException('Project not found.');
    const tasks = await this.prisma.actionItem.findMany({
      where: { organisationId, productId, visibility: 'SHARED', assigneeId: { not: null } },
      select: { id: true, assigneeId: true, status: true, title: true },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    });
    const counts = new Map<string, { assigned: number; blocked: number; openTasks: { id: string; title: string; blocked: boolean }[] }>();
    for (const { id, assigneeId, status, title } of tasks) {
      if (!assigneeId) continue;
      const row = counts.get(assigneeId) ?? { assigned: 0, blocked: 0, openTasks: [] };
      row.assigned++;
      if (status !== 'DONE') row.openTasks.push({ id, title, blocked: status === 'BLOCKED' });
      if (status === 'BLOCKED') row.blocked++;
      counts.set(assigneeId, row);
    }
    const members = await this.prisma.membership.findMany({
      where: { organisationId, role: { not: 'ROLE_ADMIN' }, userId: { in: [...counts.keys(), ...(project.projectManagerId ? [project.projectManagerId] : [])] } },
      select: { userId: true, user: { select: { name: true, email: true } } },
    });
    return members.map(({ userId, user }) => ({
      id: userId, name: user.name || user.email, leadsProject: userId === project.projectManagerId,
      ...(counts.get(userId) ?? { assigned: 0, blocked: 0, openTasks: [] }),
    })).sort((a, b) => Number(b.leadsProject) - Number(a.leadsProject) || a.name.localeCompare(b.name));
  }

  @Get('summary')
  async summary(@Req() req: AuthenticatedRequest, @Param('organisationId') organisationId: string) {
    const userId = await this.requireExecutive(req, organisationId);
    const products = await this.prisma.product.findMany({
      where: { organisationId },
      select: {
        id: true, name: true, archivedAt: true, updatedAt: true, projectManagerId: true,
        _count: { select: { releases: { where: { organisationId, status: 'RELEASED' } } } },
      },
      orderBy: { updatedAt: 'desc' },
    });
    const ids = products.map(project => project.id);
    const managerIds = [...new Set(products.flatMap(project => project.projectManagerId ? [project.projectManagerId] : []))];
    const [tasks, blockers, managerRows, team] = await Promise.all([
      ids.length ? this.prisma.actionItem.groupBy({
        by: ['productId', 'status'],
        where: { organisationId, productId: { in: ids }, ...visibleActionItemFilter(userId) },
        _count: { _all: true },
      }) : [],
      ids.length ? this.prisma.actionItem.findMany({
        where: { organisationId, productId: { in: ids }, status: 'BLOCKED', visibility: 'SHARED', product: { archivedAt: null } },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: 5,
        select: {
          id: true, title: true, productId: true,
          product: { select: { name: true } },
          requirement: { select: { title: true, organisationId: true, productId: true } },
          assignee: { select: { name: true, email: true } },
        },
      }) : [],
      managerIds.length ? this.prisma.membership.findMany({
        where: { organisationId, userId: { in: managerIds }, businessRole: 'PROJECT_MANAGER', role: { not: 'ROLE_ADMIN' } },
        select: { userId: true, user: { select: { name: true, email: true } } },
      }) : [],
      this.prisma.membership.groupBy({
        by: ['businessRole'], where: { organisationId, role: { not: 'ROLE_ADMIN' } }, _count: { _all: true },
      }),
    ]);
    const managers = new Map(managerRows.map(row => [row.userId, row.user.name || row.user.email]));
    const counts = new Map<string, { open: number; done: number; blocked: number }>();
    for (const task of tasks) {
      const item = counts.get(task.productId) || { open: 0, done: 0, blocked: 0 };
      if (task.status === 'DONE') item.done += task._count._all;
      else item.open += task._count._all;
      if (task.status === 'BLOCKED') item.blocked += task._count._all;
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
      team: {
        members: team.reduce((sum, row) => sum + row._count._all, 0),
        staff: team.find(row => row.businessRole === 'STAFF')?._count._all ?? 0,
        projectManagers: team.find(row => row.businessRole === 'PROJECT_MANAGER')?._count._all ?? 0,
        businessAnalysts: team.find(row => row.businessRole === 'BUSINESS_ANALYST')?._count._all ?? 0,
      },
      blockers: blockers.map(({ requirement, productId, ...task }) => ({
        ...task,
        requirementTitle: requirement?.organisationId === organisationId && requirement.productId === productId
          ? requirement.title : null,
      })),
      projects: products.map(({ _count, projectManagerId, ...project }) => ({
        ...project, projectManager: managers.get(projectManagerId ?? '') ?? null,
        releasedVersions: _count.releases,
        taskCounts: counts.get(project.id) ?? { open: 0, done: 0, blocked: 0 },
      })),
    };
  }
}
