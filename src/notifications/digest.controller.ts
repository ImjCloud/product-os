import { BadRequestException, Body, Controller, Get, Param, Post, Req, UseGuards, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { assertCanWrite } from '../auth/roles';
import { calculateMetricProgress } from '../shared/metric-progress';

@Controller()
@UseGuards(OrganisationGuard)
export class DigestController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('products/:productId/digest-snapshots')
  async list(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    const { organisationId, userId } = req.organisationMembership!;
    await this.assertProduct(productId, organisationId);
    // Historical browser-generated snapshots may contain their creator's private task counts.
    // A server audit event, rather than a formerly client-controlled JSON marker, proves shared scope.
    const shared = await this.prisma.auditLog.findMany({
      where: { organisationId, entityType: 'DigestSnapshot', action: 'SHARED_SNAPSHOT_CREATED' },
      select: { entityId: true },
    });
    const sharedIds = new Set(shared.map(row => row.entityId));
    const snapshots = await this.prisma.digestSnapshot.findMany({
      where: { organisationId, productId, OR: [
        { createdById: userId },
        { id: { in: [...sharedIds] } },
      ] },
      orderBy: { createdAt: 'desc' }, take: 30,
    });
    return snapshots.map(snapshot => ({ ...snapshot, actionScope: sharedIds.has(snapshot.id) ? 'SHARED' : 'LEGACY' }));
  }

  @Post('products/:productId/digest-snapshots')
  async create(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const { organisationId, userId } = req.organisationMembership!;
    // Accept the older client's summary for compatibility, but never persist client-supplied counts.
    const parsed = z.object({ title: z.string().trim().min(1).max(160).optional(), summary: z.unknown().optional() }).strict().safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    await this.assertProduct(productId, organisationId);
    return this.prisma.$transaction(async tx => {
      const where = { organisationId, productId };
      const [feedback, requirements, actions, releases, metrics] = await Promise.all([
        tx.feedback.groupBy({ by: ['status'], where, _count: { _all: true } }),
        tx.requirement.groupBy({ by: ['status'], where, _count: { _all: true } }),
        tx.actionItem.groupBy({ by: ['status'], where: { ...where, visibility: 'SHARED' }, _count: { _all: true } }),
        tx.release.groupBy({ by: ['status'], where, _count: { _all: true } }),
        tx.metric.findMany({ where }),
      ]);
      const count = (rows: { status: string; _count: { _all: number } }[], status?: string) => rows.reduce((sum, row) => sum + (!status || row.status === status ? row._count._all : 0), 0);
      const summary = {
        actionScope: 'SHARED', feedback: count(feedback), feedbackOpen: count(feedback, 'OPEN'),
        requirements: count(requirements), requirementsInBuild: count(requirements, 'IN_BUILD'), requirementsShipped: count(requirements, 'SHIPPED'),
        actions: count(actions), actionsOutstanding: count(actions) - count(actions, 'DONE'), actionsBlocked: count(actions, 'BLOCKED'),
        releases: count(releases), releasesReady: count(releases, 'READY'), releasesShipped: count(releases, 'RELEASED'),
        metrics: metrics.map(metric => {
          let progressPercent: number | null = null;
          try { progressPercent = calculateMetricProgress(metric); } catch { /* An older invalid metric is still reported without a progress score. */ }
          return { name: metric.name, actual: metric.actual, target: metric.target, progressPercent };
        }),
      };
      const snapshot = await tx.digestSnapshot.create({ data: { organisationId, productId, title: parsed.data.title || 'Weekly product digest', summary, createdById: userId } });
      await tx.auditLog.create({ data: { organisationId, actorUserId: userId, entityType: 'DigestSnapshot', entityId: snapshot.id, action: 'SHARED_SNAPSHOT_CREATED', after: { title: snapshot.title, productId } } });
      return { ...snapshot, actionScope: 'SHARED' };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  private async assertProduct(productId: string, organisationId: string) {
    if (!await this.prisma.product.findFirst({ where: { id: productId, organisationId }, select: { id: true } })) throw new NotFoundException('Product not found.');
  }
}
