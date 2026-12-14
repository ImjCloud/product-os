import { visibleActionItemFilter } from '../action-items/action-item-access';
import { notificationPage } from '../notifications/notification-access';
import { visiblePersonalActionFilter, personalTrackerTitle } from '../personal-tracking/personal-tracking-access';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { BadRequestException, Controller, Get, NotFoundException, Param, Query, Req, UseGuards } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';

const page = z.string().regex(/^[1-9]\d{0,5}$/).transform(Number).refine(value => value <= 100000).default('1');
export const myWorkQuerySchema = z.object({ actionPage: page, approvalPage: page, followUpPage: page, notificationPage: page }).strict();
const PAGE_SIZE = 25;
type ReturnedTask = { id: string; productId: string; title: string; reason: string };

@Controller()
@UseGuards(OrganisationGuard)
export class WorkspaceIntelligenceController {
  constructor(private readonly prisma: PrismaService) {}

  private async assertProduct(productId: string, organisationId: string, db: Prisma.TransactionClient = this.prisma) {
    const product = await db.product.findFirst({ where: { id: productId, organisationId, archivedAt: null }, select: { id: true, name: true } });
    if (!product) throw new NotFoundException('Product not found.');
    return product;
  }

  @Get('products/:productId/my-work')
  async myWork(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Query() query: unknown = {}) {
    const { organisationId, userId, businessRole } = req.organisationMembership!;
    const staff = businessRole === 'STAFF';
    const parsed = myWorkQuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const pages = parsed.data;
    const now = new Date();
    // Due dates are calendar days; work due today is not overdue at midnight.
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const overdue = (dueAt: Date | null) => !!dueAt && dueAt < today;
    return this.prisma.$transaction(async tx => {
      await this.assertProduct(productId, organisationId, tx);
      const actionWhere: Prisma.ActionItemWhereInput = { organisationId, productId, ...(staff ? { visibility: 'SHARED' as const } : visibleActionItemFilter(userId)), assigneeId: userId, status: { not: 'DONE' } };
      const approvalWhere: Prisma.ApprovalRequestWhereInput = { organisationId, productId, approverUserId: userId, status: 'PENDING' };
      const followUpWhere: Prisma.PersonalActionItemWhereInput = {
        ...visiblePersonalActionFilter(organisationId, userId), tracker: { organisationId, productId },
        followUpAt: { not: null }, status: { notIn: ['DONE', 'CANCELLED'] },
      };
      const releaseSelect = { id: true, version: true, status: true, organisationId: true, productId: true } as const;
      const [actions, actionCount, overdueActionCount, approvals, approvalCount, overdueApprovalCount, followUps, followUpCount, dueFollowUpCount, inbox, returnedTasks] = await Promise.all([
        tx.actionItem.findMany({
          where: actionWhere,
          select: { id: true, productId: true, title: true, description: true, status: true, priority: true, visibility: true, startAt: true, dueAt: true, followUpAt: true, updatedAt: true,
            initiative: { select: { id: true, name: true, organisationId: true, productId: true } },
            requirement: { select: { id: true, title: true, organisationId: true, productId: true, release: { select: releaseSelect } } },
            release: { select: releaseSelect },
          },
          orderBy: [{ dueAt: 'asc' }, { updatedAt: 'desc' }, { id: 'asc' }], skip: (pages.actionPage - 1) * PAGE_SIZE, take: PAGE_SIZE,
        }),
        tx.actionItem.count({ where: actionWhere }), tx.actionItem.count({ where: { ...actionWhere, dueAt: { lt: today } } }),
        staff ? Promise.resolve([]) : tx.approvalRequest.findMany({
          where: approvalWhere,
          select: { id: true, productId: true, title: true, targetType: true, targetId: true, rationale: true, dueAt: true, createdAt: true, requester: { select: { name: true, email: true } } },
          orderBy: [{ dueAt: 'asc' }, { createdAt: 'desc' }, { id: 'asc' }], skip: (pages.approvalPage - 1) * PAGE_SIZE, take: PAGE_SIZE,
        }),
        staff ? 0 : tx.approvalRequest.count({ where: approvalWhere }), staff ? 0 : tx.approvalRequest.count({ where: { ...approvalWhere, dueAt: { lt: today } } }),
        staff ? Promise.resolve([]) : tx.personalActionItem.findMany({
          where: followUpWhere,
          select: { id: true, title: true, status: true, priority: true, dueAt: true, followUpAt: true,
            tracker: { select: { id: true, title: true, ownerId: true, shares: { where: { organisationId, userId }, select: { access: true } } } },
          },
          orderBy: [{ followUpAt: 'asc' }, { id: 'asc' }], skip: (pages.followUpPage - 1) * PAGE_SIZE, take: PAGE_SIZE,
        }),
        staff ? 0 : tx.personalActionItem.count({ where: followUpWhere }), staff ? 0 : tx.personalActionItem.count({ where: { ...followUpWhere, followUpAt: { lte: now } } }),
        notificationPage(tx, organisationId, userId, pages.notificationPage, PAGE_SIZE, true),
        // The latest review, not an unread notification, determines whether work still needs a response.
        // Scope the task and polymorphic review separately, and never surface feedback from a former assignee.
        tx.$queryRaw<ReturnedTask[]>`
          SELECT task.id, task."productId", task.title, review."decisionNote" AS reason
          FROM "ActionItem" AS task
          JOIN LATERAL (
            SELECT approval.id, approval."requesterUserId", approval.status, approval."decisionNote", approval."decidedAt"
            FROM "ApprovalRequest" AS approval
            WHERE approval."organisationId" = task."organisationId"
              AND approval."productId" = task."productId"
              AND approval."targetType" = 'TASK_COMPLETION'
              AND approval."targetId" = task.id
            ORDER BY approval."createdAt" DESC, approval.id DESC
            LIMIT 1
          ) AS review ON true
          WHERE task."organisationId" = ${organisationId}
            AND task."productId" = ${productId}
            AND task."assigneeId" = ${userId}
            AND task.visibility = 'SHARED'
            AND task.status <> 'DONE'
            AND review."requesterUserId" = ${userId}
            AND review.status = 'REJECTED'
          ORDER BY review."decidedAt" DESC NULLS LAST, review.id DESC
          LIMIT 1
        `,
      ]);
      const scopedRelease = (release: typeof actions[number]['release']) => release?.organisationId === organisationId && release.productId === productId ? { id: release.id, version: release.version, status: release.status } : null;
      const sharedTaskIds = actions.filter(action => action.visibility==='SHARED').map(action => action.id);
      const pendingTasks = sharedTaskIds.length ? await tx.approvalRequest.findMany({
        where: { organisationId, productId, targetType:'TASK_COMPLETION', requesterUserId:userId, status:'PENDING', targetId:{in:sharedTaskIds} },
        select: { targetId:true },
      }) : [];
      const awaitingReview = new Set(pendingTasks.map(row => row.targetId));
      return {
        generatedAt: now.toISOString(),
        returnedTask: returnedTasks[0] ?? null,
        summary: { actionCount, overdueActionCount, approvalCount, overdueApprovalCount, unreadNotificationCount: inbox.unreadCount, followUpCount, dueFollowUpCount },
        actions: actions.map(action => ({ ...action, kind: 'ACTION', displayStatus: awaitingReview.has(action.id) ? 'IN_REVIEW' : returnedTasks.some(task=>task.id===action.id) ? 'RETURNED' : action.status, overdue: overdue(action.dueAt),
          initiative: !staff && action.initiative?.organisationId === organisationId && action.initiative.productId === productId ? { id: action.initiative.id, name: action.initiative.name } : null,
          requirement: !staff && action.requirement?.organisationId === organisationId && action.requirement.productId === productId ? { id: action.requirement.id, title: action.requirement.title, release: staff ? null : scopedRelease(action.requirement.release) } : null,
          release: staff ? null : scopedRelease(action.release),
        })),
        approvals: approvals.map(approval => ({ ...approval, kind: 'APPROVAL', overdue: overdue(approval.dueAt) })),
        followUps: followUps.map(action => ({ ...action, productId, due: !!action.followUpAt && action.followUpAt <= now, tracker: { id: action.tracker.id, title: personalTrackerTitle(action.tracker, userId) } })),
        notifications: inbox.notifications,
        pagination: {
          actions: { page: pages.actionPage, pageSize: PAGE_SIZE, total: actionCount },
          approvals: { page: pages.approvalPage, pageSize: PAGE_SIZE, total: approvalCount },
          followUps: { page: pages.followUpPage, pageSize: PAGE_SIZE, total: followUpCount },
          notifications: inbox.pagination,
        },
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15000 });
  }

  @Get('products/:productId/reports/:reportType')
  async report(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Param('reportType') reportType: string, @Query('initiativeId') initiativeId?: string) {
    const organisationId = req.organisationMembership!.organisationId;
    const product = await this.assertProduct(productId, organisationId);
    const allowed = ['DELIVERY', 'REQUIREMENTS', 'RAID', 'UAT'];
    if (!allowed.includes(reportType)) throw new BadRequestException(`Choose one of these report types: ${allowed.join(', ')}.`);
    if (initiativeId) {
      const initiative = await this.prisma.initiative.findFirst({ where: { id: initiativeId, productId, organisationId }, select: { id: true } });
      if (!initiative) throw new BadRequestException('The selected initiative does not belong to this product.');
    }
    const base: any = { organisationId, productId, ...(initiativeId ? { initiativeId } : {}) };
    const generatedAt = new Date();
    if (reportType === 'REQUIREMENTS') {
      const rows = await this.prisma.requirement.findMany({ where: base, select: { id: true, title: true, status: true, owner: true, acceptance: true, createdAt: true, updatedAt: true }, orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }] });
      return { reportType, title: 'Requirements status report', product: product.name, generatedAt, filters: { initiativeId: initiativeId || null }, summary: { total: rows.length, discovery: rows.filter(x => x.status === 'DISCOVERY').length, scoped: rows.filter(x => x.status === 'SCOPED').length, inBuild: rows.filter(x => x.status === 'IN_BUILD').length, shipped: rows.filter(x => x.status === 'SHIPPED').length }, rows };
    }
    if (reportType === 'RAID') {
      const [risks, issues, dependencies, decisions] = await Promise.all([
        this.prisma.risk.findMany({ where: base, orderBy: { updatedAt: 'desc' } }),
        this.prisma.issue.findMany({ where: base, orderBy: { updatedAt: 'desc' } }),
        this.prisma.dependency.findMany({ where: base, orderBy: { updatedAt: 'desc' } }),
        this.prisma.decision.findMany({ where: base, orderBy: { updatedAt: 'desc' } }),
      ]);
      return { reportType, title: 'RAID and decisions report', product: product.name, generatedAt, filters: { initiativeId: initiativeId || null }, summary: { risks: risks.length, issues: issues.length, dependencies: dependencies.length, decisions: decisions.length }, sections: { risks, issues, dependencies, decisions } };
    }
    if (reportType === 'UAT') {
      const tests = await this.prisma.testCase.findMany({ where: base, orderBy: { updatedAt: 'desc' } });
      const executions = await this.prisma.testExecution.findMany({ where: { organisationId, productId, testCaseId: { in: tests.map(x => x.id) } }, orderBy: { executedAt: 'desc' } });
      const cycleIds = [...new Set(executions.map(x => x.uatCycleId).filter((x): x is string => !!x))];
      const cycles = await this.prisma.uatCycle.findMany({ where: { organisationId, productId, ...(initiativeId ? { id: { in: cycleIds } } : {}) }, orderBy: { createdAt: 'desc' } });
      return { reportType, title: 'UAT and test readiness report', product: product.name, generatedAt, filters: { initiativeId: initiativeId || null }, scopeNote: initiativeId ? 'Test cases and executions are initiative-filtered. UAT cycles are included when they contain executions for those test cases; cycles without linked executions cannot be attributed to an initiative.' : null, summary: { cycles: cycles.length, testCases: tests.length, executions: executions.length, passed: executions.filter(x => x.status === 'PASSED').length, failed: executions.filter(x => x.status === 'FAILED').length, blocked: executions.filter(x => x.status === 'BLOCKED').length }, sections: { cycles, testCases: tests, executions } };
    }
    const [initiatives, actions, requirements, releases, deployments, metrics] = await Promise.all([
      this.prisma.initiative.findMany({ where: { organisationId, productId, ...(initiativeId ? { id: initiativeId } : {}) }, orderBy: { updatedAt: 'desc' } }),
      this.prisma.actionItem.findMany({ where: { ...base, ...visibleActionItemFilter(req.organisationMembership!.userId) }, orderBy: [{ dueAt: 'asc' }, { updatedAt: 'desc' }] }),
      this.prisma.requirement.findMany({ where: base, orderBy: { updatedAt: 'desc' } }),
      this.prisma.release.findMany({ where: { organisationId, productId }, orderBy: { createdAt: 'desc' } }),
      this.prisma.deployment.findMany({ where: { organisationId, productId }, orderBy: { createdAt: 'desc' } }),
      this.prisma.metric.findMany({ where: { organisationId, productId }, orderBy: { updatedAt: 'desc' } }),
    ]);
    return { reportType, title: 'Delivery status report', product: product.name, generatedAt, filters: { initiativeId: initiativeId || null }, scopeNote: initiativeId ? 'Initiatives, actions and requirements are initiative-filtered. Releases, deployments and performance measures are shown at product level because those records are not directly linked to an initiative.' : null, summary: { initiatives: initiatives.length, openActions: actions.filter(x => x.status !== 'DONE').length, blockedActions: actions.filter(x => x.status === 'BLOCKED').length, requirements: requirements.length, releases: releases.length, deployments: deployments.length, performanceMeasures: metrics.length }, sections: { initiatives, actions, requirements, releases, deployments, metrics } };
  }
}
