import { isExecutive, visibleProjectScope } from '../auth/project-scope';
import { visibleActionItemFilter } from '../action-items/action-item-access';
import { BadRequestException, Controller, Get, NotFoundException, Param, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';

const querySchema = z.object({
  entityType: z.string().trim().max(80).optional(),
  entityId: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const projectAuditRecords = new Set([
  'Feedback', 'Requirement', 'Release', 'Deployment', 'Metric', 'ActionItem', 'PersonalTracker', 'MetricSnapshot',
  'WorkbookImport', 'DigestSnapshot', 'Initiative', 'WorkflowStage', 'ProjectDocument', 'DocumentImport', 'DocumentCandidate',
  'Decision', 'Risk', 'Dependency', 'Stakeholder', 'StakeholderEngagementLog', 'Issue', 'ChangeRequest', 'ProcessAnalysis',
  'TestCase', 'TestExecution', 'BenefitMeasure', 'BenefitMeasurement', 'UatCycle', 'ApprovalRequest', 'EvidenceItem', 'Conversation',
]);
type ProjectAuditRow = { entityType: string; entityId: string; before: Prisma.JsonValue; after: Prisma.JsonValue };
function snapshotProject(value: Prisma.JsonValue) {
  return value && typeof value === 'object' && !Array.isArray(value) && typeof value.productId === 'string'
    ? value.productId : undefined;
}
@Controller('audit')
@UseGuards(OrganisationGuard)
export class AuditController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    const p = querySchema.safeParse(query);
    if (!p.success) throw new BadRequestException(p.error.flatten());

    const org = req.organisationMembership!.organisationId;
    const userId = req.organisationMembership!.userId;

    const visibleItems = await this.prisma.actionItem.findMany({
      where: {
        organisationId: org,
        ...visibleActionItemFilter(userId),
      },
      select: { id: true },
    });

    const rows = await this.prisma.auditLog.findMany({
      where: {
        organisationId: org,
        AND: [{
          OR: [
            { entityType: { not: 'ActionItem' } },
            { entityType: 'ActionItem', entityId: { in: visibleItems.map(item => item.id) } },
          ],
        }],
        ...(p.data.entityType ? { entityType: p.data.entityType } : {}),
        ...(p.data.entityId ? { entityId: p.data.entityId } : {}),
      },
      include: { actor: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: 'desc' },
      take: p.data.limit,
    });
    return (await this.visibleProjectRows(req, rows)).map(row => this.safeEntry(row));
  }

  @Get(':entityType/:entityId')
  async history(
    @Req() req: AuthenticatedRequest,
    @Param('entityType') entityType: string,
    @Param('entityId') entityId: string,
  ) {
    const org = req.organisationMembership!.organisationId;

    if (entityType === 'ActionItem') {
      const item = await this.prisma.actionItem.findFirst({
        where: {
          id: entityId,
          organisationId: org,
          ...visibleActionItemFilter(req.organisationMembership!.userId),
        },
        select: { id: true },
      });
      if (!item) throw new NotFoundException('Audit history not found.');
    }

    const rows = await this.prisma.auditLog.findMany({
      where: { organisationId: org, entityType, entityId },
      include: { actor: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return (await this.visibleProjectRows(req, rows)).map(row => this.safeEntry(row));
  }

  private async visibleProjectRows<T extends ProjectAuditRow>(req: AuthenticatedRequest, rows: T[]): Promise<T[]> {
    const member = req.organisationMembership!;
    if (isExecutive(member.businessRole) || !rows.length) return rows;
    const organisationId = member.organisationId;
    const groups = new Map<string, Set<string>>();
    for (const row of rows) {
      if (!projectAuditRecords.has(row.entityType)) continue;
      const ids = groups.get(row.entityType) ?? new Set<string>();
      ids.add(row.entityId); groups.set(row.entityType, ids);
    }
    const lookups = [...groups].map(([type, ids]) => Prisma.sql`
      SELECT ${type}::text AS type, id, "productId" FROM ${Prisma.raw('"' + type + '"')}
      WHERE "organisationId" = ${organisationId} AND id IN (${Prisma.join([...ids])})
    `);
    const related = lookups.length
      ? await this.prisma.$queryRaw<{ type: string; id: string; productId: string }[]>(Prisma.join(lookups, ' UNION ALL ')) : [];
    const linked = new Map(related.map(row => [row.type + ':' + row.id, row.productId]));
    const projectKeys = rows.map(row => row.entityType === 'Product' ? row.entityId :
      linked.get(row.entityType + ':' + row.entityId) ?? snapshotProject(row.after) ?? snapshotProject(row.before));
    const ids = [...new Set(projectKeys.filter((id): id is string => Boolean(id)))];
    const allowed = new Set(ids.length ? (await this.prisma.product.findMany({
      where: { id: { in: ids }, organisationId, ...visibleProjectScope(member) }, select: { id: true },
    })).map(row => row.id) : []);
    return rows.filter((row, index) => !['ClientDirectoryEntry', 'ClientOpportunity'].includes(row.entityType)
      && (!projectKeys[index] || allowed.has(projectKeys[index]!)));
  }

  private safeEntry<T extends { entityType: string; before: Prisma.JsonValue; after: Prisma.JsonValue }>(row: T): T {
    if (row.entityType !== 'Initiative') return row;
    // Older initiative updates stored unfiltered relation counts in organisation-visible audit rows.
    const removeCounts = (value: Prisma.JsonValue) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
      const { _count, ...safe } = value;
      return safe;
    };
    return { ...row, before: removeCounts(row.before), after: removeCounts(row.after) };
  }
}
