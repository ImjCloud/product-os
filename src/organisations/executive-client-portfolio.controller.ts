import { Controller, ForbiddenException, Get, Req, UseGuards } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { BearerAuthGuard } from '../auth/bearer-auth.guard';
import { AuthenticatedRequest } from '../auth/organisation.guard';
import { visibleActionItemFilter } from '../action-items/action-item-access';

const EXECUTIVE_FUNCTIONS = ['CEO', 'CIO', 'EXECUTIVE'] as const;

/**
 * Across-client portfolio is limited to organisations where the current user
 * was explicitly assigned an executive job function. It never enumerates
 * organisations merely because the user can sign in.
 */
@Controller('executive')
@UseGuards(BearerAuthGuard)
export class ExecutiveClientPortfolioController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('delivery-overview')
  async deliveryOverview(@Req() req: AuthenticatedRequest) {
    const roles = await this.prisma.membership.findMany({
      where: { userId: req.user!.sub!, companySetupOnly: false, role: { not: 'ROLE_ADMIN' }, businessRole: { in: [...EXECUTIVE_FUNCTIONS] } },
      select: { organisationId: true },
    });
    const ids = roles.map(role => role.organisationId);
    if (!ids.length) throw new ForbiddenException('Executive access is required.');
    const [projects, releases] = await Promise.all([
      this.prisma.product.findMany({
        where: { organisationId: { in: ids }, archivedAt: null },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        select: { id: true, name: true, projectManagerId: true, organisation: { select: { id: true, name: true } } },
      }),
      this.prisma.release.findMany({
        where: { organisationId: { in: ids }, status: 'RELEASED', product: { organisationId: { in: ids } } },
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        select: { id: true, version: true, organisationId: true, product: { select: { organisationId: true, name: true, organisation: { select: { id: true, name: true } } } } },
      }),
    ]);
    const managerIds = [...new Set(projects.flatMap(project => project.projectManagerId ? [project.projectManagerId] : []))];
    const managers = managerIds.length ? await this.prisma.membership.findMany({
      where: { organisationId: { in: ids }, userId: { in: managerIds }, companySetupOnly: false, role: { not: 'ROLE_ADMIN' }, businessRole: 'PROJECT_MANAGER' },
      select: { organisationId: true, userId: true, user: { select: { name: true, email: true } } },
    }) : [];
    const names = new Map(managers.map(({ organisationId, userId, user }) =>
      [organisationId + ':' + userId, user.name || user.email]));
    return {
      projects: projects.map(({ projectManagerId, ...project }) => ({
        ...project, projectManager: names.get(project.organisation.id + ':' + projectManagerId) ?? null,
      })),
      releases: releases.filter(row => row.organisationId === row.product.organisationId).map(({ id, version, product }) => ({
        id, version, project: product.name, organisation: product.organisation,
      })),
    };
  }

  @Get('clients')
  async clients(@Req() req: AuthenticatedRequest) {
    const userId = req.user!.sub!;
    const roles = await this.prisma.membership.findMany({
      where: { userId, companySetupOnly: false, role: { not: 'ROLE_ADMIN' }, businessRole: { in: [...EXECUTIVE_FUNCTIONS] } },
      select: { organisationId: true },
    });
    const ids = roles.map(role => role.organisationId);
    if (!ids.length) throw new ForbiddenException('Executive access is required.');
    const [organisations, tasks, staff] = await Promise.all([
      this.prisma.organisation.findMany({
        where: { id: { in: ids } },
        select: {
          id: true, name: true, createdAt: true,
          clientProfile: { select: { contactName: true, email: true, phone: true, website: true, relationshipStartedAt: true, notes: true } },
          products: { select: { archivedAt: true, _count: { select: { releases: { where: { status: 'RELEASED', organisationId: { in: ids } } } } } } },
        },
        orderBy: { name: 'asc' },
      }),
      this.prisma.actionItem.groupBy({
        by: ['organisationId', 'status'],
        where: { organisationId: { in: ids }, ...visibleActionItemFilter(userId) },
        _count: { _all: true },
      }),
      this.prisma.membership.groupBy({
        by: ['organisationId'],
        where: { organisationId: { in: ids }, role: { not: 'ROLE_ADMIN' }, businessRole: 'STAFF' },
        _count: { _all: true },
      }),
    ]);
    const staffByClient = new Map(staff.map(row => [row.organisationId, row._count._all]));
    const grouped = new Map<string, { open: number; done: number }>();
    for (const task of tasks) {
      const counts = grouped.get(task.organisationId) || { open: 0, done: 0 };
      if (task.status === 'DONE') counts.done += task._count._all;
      else counts.open += task._count._all;
      grouped.set(task.organisationId, counts);
    }
    const now = new Date(Date.now());
    const currentYear = now.getUTCFullYear();
    const clients = organisations.map(org => {
      const started = org.clientProfile?.relationshipStartedAt;
      const years = started
        ? Math.max(0, currentYear - started.getUTCFullYear()
          - Number(new Date(started).setUTCFullYear(currentYear) > now.getTime()))
        : null;
      const projectCount = org.products.length;
      // An indicative, transparent relationship index, not a profitability rating.
      // No tenure points are assumed when the start date has not been recorded.
      const relationshipIndex = (years ?? 0) * 5 + projectCount * 3;
      const activeProjects = org.products.filter(project => !project.archivedAt).length;
      return {
        id: org.id, name: org.name, profile: org.clientProfile,
        tenureYears: years, relationshipIndex,
        projects: projectCount, activeProjects, archivedProjects: projectCount - activeProjects,
        staffCount: staffByClient.get(org.id) ?? 0,
        releasedVersions: org.products.reduce((total, project) => total + project._count.releases, 0),
        tasks: grouped.get(org.id) || { open: 0, done: 0 },
      };
    });
    return {
      generatedAt: now.toISOString(),
      clients: clients.sort((a, b) => b.relationshipIndex - a.relationshipIndex || a.name.localeCompare(b.name)),
      totals: {
        clients: clients.length,
        projects: clients.reduce((sum, client) => sum + client.projects, 0),
        activeProjects: clients.reduce((sum, client) => sum + client.activeProjects, 0),
        archivedProjects: clients.reduce((sum, client) => sum + client.archivedProjects, 0),
        releasedVersions: clients.reduce((sum, client) => sum + client.releasedVersions, 0),
        openTasks: clients.reduce((sum, client) => sum + client.tasks.open, 0),
        markedDone: clients.reduce((sum, client) => sum + client.tasks.done, 0),
      },
    };
  }
}
