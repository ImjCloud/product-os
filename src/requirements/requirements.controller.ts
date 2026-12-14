import { attachSupportingMaterials } from '../project-documents/supporting-materials';
import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param,
  Patch, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { assertCanWrite } from '../auth/roles';
import { calculateRice } from '../shared/prioritisation';
import { createRequirementSchema, updateRequirementSchema } from './requirements.schemas';
import { visibleActionItemFilter } from '../action-items/action-item-access';
import { lockProductForMutation } from '../releases/release-completion';
import { assessRequirementQuality } from './requirement-quality';

function parse<T>(schema: { safeParse: (value: unknown) => any }, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException({
    message: 'Validation failed.',
    issues: result.error.issues.map((issue: any) => ({ path: issue.path.join('.'), message: issue.message })),
  });
  return result.data as T;
}

function withRiceScore<T extends { reach: number; impact: number; confidence: number; effort: number }>(item: T) {
  return { ...item, riceScore: calculateRice(item) };
}

const retireSchema = z.object({
  reason: z.string().trim().min(1).max(240),
  openTaskIds: z.array(z.string().min(1).max(200)).max(5000),
}).strict();

type RetirementProject = {
  leadAnalystId: string | null; assistantAnalystId: string | null; projectManagerId: string | null;
  organisation: { isPersonal: boolean };
};
function canRetire(project: RetirementProject, member: NonNullable<AuthenticatedRequest['organisationMembership']>) {
  if (member.companySetupOnly) return false;
  if (member.businessRole === 'BUSINESS_ANALYST') return !project.leadAnalystId || [project.leadAnalystId, project.assistantAnalystId].includes(member.userId);
  if (member.businessRole === 'PROJECT_MANAGER') return project.projectManagerId === member.userId;
  return !member.businessRole && project.organisation.isPersonal && (member.role === 'OWNER' || member.role === 'ADMIN');
}
const retirementProjectSelect = {
  leadAnalystId: true, assistantAnalystId: true, projectManagerId: true, organisation: { select: { isPersonal: true } },
} as const;

@Controller()
@UseGuards(OrganisationGuard)
export class RequirementsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('products/:productId/requirements')
  async listRequirements(
    @Req() req: AuthenticatedRequest,
    @Param('productId') productId: string,
    @Query('status') status?: string,
    @Query('retired') retired?: string,
  ) {
    const organisationId = req.organisationMembership!.organisationId;
    await this.assertProductExists(productId, organisationId);
    if (status && !['DISCOVERY', 'SCOPED', 'IN_BUILD', 'SHIPPED'].includes(status)) {
      throw new BadRequestException('Invalid requirement status.');
    }
    if (retired !== undefined && retired !== 'true' && retired !== 'false') throw new BadRequestException('Invalid retirement filter.');
    const items = await this.prisma.requirement.findMany({
      where: { organisationId, productId, retiredAt: retired === 'true' ? { not: null } : null, ...(status ? { status: status as any } : {}) },
      include: { initiative: { select: { id: true, name: true } }, release: { select: { id: true, version: true, status: true } } },
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
    });
    return items.map(withRiceScore);
  }

  @Get('products/:productId/requirements/quality')
  async getRequirementQuality(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    const organisationId = req.organisationMembership!.organisationId;
    await this.assertProductExists(productId, organisationId);
    const rows = await this.prisma.requirement.findMany({
      where: { organisationId, productId, retiredAt: null, status: { not: 'SHIPPED' } },
      select: { id: true, title: true, problem: true, userStory: true, acceptance: true, status: true, owner: true, initiativeId: true, updatedAt: true },
      orderBy: { updatedAt: 'desc' }, take: 500,
    });
    const normalise = (value: string) => value.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((word: string) => word.length > 2 && !['the','and','for','with','that','this','from','into'].includes(word));
    const quality = rows.map(row => ({ ...row, ...assessRequirementQuality(row) }));
    const tokenSets = rows.map(row => new Set(normalise(row.title)));
    const possibleDuplicates: any[] = [];
    for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
      const a = tokenSets[i], b = tokenSets[j]; if (!a.size || !b.size) continue;
      const intersection = [...a].filter(token => b.has(token)).length;
      const similarity = intersection / new Set([...a, ...b]).size;
      if (similarity >= 0.72) possibleDuplicates.push({ first: { id: rows[i].id, title: rows[i].title }, second: { id: rows[j].id, title: rows[j].title }, similarity: Math.round(similarity * 100) });
    }
    return { productId, generatedAt: new Date().toISOString(), summary: { requirementsReviewed: quality.length, averageQualityScore: quality.length ? Math.round(quality.reduce((sum, item) => sum + item.qualityScore, 0) / quality.length) : 0, needsAttention: quality.filter(item => item.checks.some(check => check.severity === 'HIGH')).length, possibleDuplicates: possibleDuplicates.length }, requirements: quality, possibleDuplicates };
  }

  @Get('products/:productId/backlog')
  async getPrioritisedBacklog(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    const organisationId = req.organisationMembership!.organisationId;
    await this.assertProductExists(productId, organisationId);
    const items = await this.prisma.requirement.findMany({
      where: { organisationId, productId, retiredAt: null, status: { not: 'SHIPPED' } },
      include: { release: { select: { id: true, version: true, status: true, targetDate: true } } },
    });
    return items.map(withRiceScore).sort((a, b) => b.riceScore - a.riceScore || b.updatedAt.getTime() - a.updatedAt.getTime());
  }

  @Post('products/:productId/requirements')
  async createRequirement(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const organisationId = req.organisationMembership!.organisationId;
    const data = parse<any>(createRequirementSchema, body);
    const requirement = await this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, organisationId, productId);
      await this.assertRelease(data.releaseId, productId, organisationId, tx);
      await this.assertInitiative(data.initiativeId, productId, organisationId, tx);
      const created = await tx.requirement.create({ data: {
        organisationId, productId, title: data.title, problem: data.problem ?? '',
        userStory: data.userStory ?? '', acceptance: data.acceptance ?? '',
        status: data.status, owner: data.owner, priority: data.priority,
        dueAt: data.dueAt ? new Date(data.dueAt) : null, reach: data.reach ?? 100,
        impact: data.impact ?? 1, confidence: data.confidence ?? 50,
        effort: data.effort ?? 2, releaseId: data.releaseId, initiativeId: data.initiativeId,
      }});
      await attachSupportingMaterials(tx, { ...req.organisationMembership!, productId }, { requirementId:created.id }, data.supportingMaterials);
      await tx.auditLog.create({ data: {
        organisationId, actorUserId: req.organisationMembership!.userId,
        entityType: 'Requirement', entityId: created.id, action: 'CREATED',
        after: created as unknown as Prisma.InputJsonValue,
      }});
      return created;
    });
    return withRiceScore(requirement);
  }

  @Post('products/:productId/requirements/bulk-update')
  async bulkUpdate(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Body() body: any) {
    assertCanWrite(req); const organisationId = req.organisationMembership!.organisationId;
    const ids = body?.ids; const status = body?.status;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || ids.some((id: unknown) => typeof id !== 'string')) throw new BadRequestException('Provide between 1 and 100 requirement IDs.');
    if (!['DISCOVERY','SCOPED','IN_BUILD','SHIPPED'].includes(status)) throw new BadRequestException('Invalid requirement status.');
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, organisationId, productId);
      const rows = await tx.requirement.findMany({ where: { id: { in: ids }, organisationId, productId }, select: { id: true, status: true, retiredAt: true } });
      if (rows.some(row => row.retiredAt)) throw new ConflictException('Retired requirements are read-only.');
      if (rows.length !== new Set(ids).size) throw new BadRequestException('Every requirement must belong to this product and organisation.');
      await tx.requirement.updateMany({ where: { id: { in: ids }, organisationId, productId }, data: { status } });
      await tx.auditLog.create({ data: {
        organisationId, actorUserId: req.organisationMembership!.userId,
        entityType: 'Requirement', entityId: productId, action: 'BULK_STATUS_UPDATED',
        before: { requirements: rows } as unknown as Prisma.InputJsonValue,
        after: { ids, status } as unknown as Prisma.InputJsonValue,
      } });
      return { updated: rows.length, status };
    });
  }

  @Patch('requirements/:requirementId')
  async updateRequirement(@Req() req: AuthenticatedRequest, @Param('requirementId') requirementId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const organisationId = req.organisationMembership!.organisationId;
    const data = parse<any>(updateRequirementSchema, body);
    const reference = await this.prisma.requirement.findFirst({ where: { id: requirementId, organisationId }, select: { productId: true } });
    if (!reference) throw new NotFoundException('Requirement not found.');
    const updated = await this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, organisationId, reference.productId);
      const existing = await tx.requirement.findFirst({ where: { id: requirementId, organisationId, productId: reference.productId } });
      if (!existing) throw new NotFoundException('Requirement not found.');
      if (existing.retiredAt) throw new ConflictException('Retired requirements are read-only.');
      if (Object.prototype.hasOwnProperty.call(data, 'releaseId')) {
        const changingRelease = data.releaseId !== existing.releaseId;
        if (changingRelease) await this.assertRelease(existing.releaseId, existing.productId, organisationId, tx, true, true);
        await this.assertRelease(data.releaseId, existing.productId, organisationId, tx, changingRelease);
      }
      if (Object.prototype.hasOwnProperty.call(data, 'initiativeId')) { await this.assertInitiative(data.initiativeId, existing.productId, organisationId, tx); }
      const result = await tx.requirement.update({ where: { id: requirementId }, data });
      await tx.auditLog.create({ data: {
        organisationId, actorUserId: req.organisationMembership!.userId,
        entityType: 'Requirement', entityId: requirementId, action: 'UPDATED',
        before: existing as unknown as Prisma.InputJsonValue,
        after: result as unknown as Prisma.InputJsonValue,
      }});
      return result;
    });
    return withRiceScore(updated);
  }

  @Post('requirements/:requirementId/retire')
  async retire(@Req() req: AuthenticatedRequest, @Param('requirementId') requirementId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const member = req.organisationMembership!;
    const { organisationId, userId } = member;
    const data = parse<z.infer<typeof retireSchema>>(retireSchema, body);
    const reference = await this.prisma.requirement.findFirst({
      where: { id: requirementId, organisationId }, select: { productId: true },
    });
    if (!reference) throw new NotFoundException('Requirement not found.');
    return this.prisma.$transaction(async tx => {
      const { productId } = reference;
      await lockProductForMutation(tx, organisationId, productId);
      const project = await tx.product.findFirst({ where: { id: productId, organisationId, archivedAt: null }, select: retirementProjectSelect });
      if (!project) throw new NotFoundException('Active project not found.');
      if (!canRetire(project, member)) throw new ForbiddenException('Only an assigned business analyst or project manager can retire this requirement.');
      const where = { id: requirementId, organisationId, productId };
      const requirement = await tx.requirement.findFirst({ where, select: { retiredAt: true, retirementReason: true, releaseId: true, status: true } });
      if (!requirement) throw new NotFoundException('Requirement not found.');
      if (requirement.retiredAt) return { retiredAt: requirement.retiredAt, retirementReason: requirement.retirementReason };
      if (requirement.status === 'SHIPPED') throw new ConflictException('A shipped requirement cannot be retired.');
      await this.assertRelease(requirement.releaseId, productId, organisationId, tx, true, true);
      const open = await tx.actionItem.findMany({ where: {
        organisationId, productId, requirementId, visibility: 'SHARED', status: { not: 'DONE' },
      }, select: { id: true } });
      const expected = new Set(data.openTaskIds);
      if (open.length !== expected.size || open.some(task => !expected.has(task.id))) {
        throw new ConflictException('Open linked tasks have changed. Reopen the requirement and review them before retiring it.');
      }
      const result = await tx.requirement.update({ where, data: { retiredAt: new Date(), retirementReason: data.reason },
        select: { retiredAt: true, retirementReason: true } });
      await tx.auditLog.create({ data: {
        organisationId, actorUserId: userId, entityType: 'Requirement', entityId: requirementId, action: 'RETIRED',
        before: { retiredAt: null },
        after: { retiredAt: result.retiredAt!.toISOString(), reason: data.reason, openTaskIds: open.map(task => task.id) },
      } });
      return result;
    });
  }

  @Get('requirements/:requirementId/detail')
  async detail(@Req() req: AuthenticatedRequest, @Param('requirementId') requirementId: string) {
    const member = req.organisationMembership!;
    const { organisationId, userId } = member;
    const requirement = await this.prisma.requirement.findFirst({
      where: { id: requirementId, organisationId }, include: { release: { select: { id: true, version: true, status: true } } },
    });
    if (!requirement) throw new NotFoundException('Requirement not found.');
    const [actionItems, comments, sourceFeedback, sourceFeedbackTotal, linkedTests, project] = await Promise.all([
      this.prisma.actionItem.findMany({
        where: { organisationId, requirementId, ...visibleActionItemFilter(userId) },
        include: { assignee: { select: { id: true, name: true, email: true } } },
        orderBy: [{ dueAt: 'asc' }, { createdAt: 'asc' }],
      }),
      this.prisma.requirementComment.findMany({
        where: { organisationId, requirementId },
        include: { author: { select: { id: true, name: true, email: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.feedback.findMany({
        where: { organisationId, productId: requirement.productId, requirementId },
        select: { id: true, text: true, source: true, status: true, severity: true, occurredAt: true },
        orderBy: [{ occurredAt: 'desc' }, { id: 'asc' }], take: 50,
      }),
      this.prisma.feedback.count({ where: { organisationId, productId: requirement.productId, requirementId } }),
      this.prisma.testCase.findMany({
        where: { organisationId, productId: requirement.productId, requirementId },
        select: { id: true, title: true, key: true, executions: {
          where: { organisationId, productId: requirement.productId },
          orderBy: [{ executedAt: 'desc' }, { id: 'desc' }], take: 1,
          select: { status: true },
        } },
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], take: 15,
      }),
      this.prisma.product.findFirst({ where: { id: requirement.productId, organisationId, archivedAt: null }, select: retirementProjectSelect }),
    ]);
    return { requirement: withRiceScore(requirement), actionItems, comments, sourceFeedback, sourceFeedbackTotal,
      canRetire: !!project && canRetire(project, member) && !requirement.retiredAt && requirement.status !== 'SHIPPED' && (!requirement.release || requirement.release.status === 'PLANNING'),
      linkedTests: linkedTests.map(({ executions, ...test }) => ({ ...test, latestResult: executions[0]?.status ?? 'NOT_RUN' })) };

  }

  @Post('requirements/:requirementId/comments')
  async addComment(@Req() req: AuthenticatedRequest, @Param('requirementId') requirementId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const { organisationId, userId } = req.organisationMembership!;
    const text = (body as { body?: unknown })?.body;
    if (typeof text !== 'string' || !text.trim() || text.trim().length > 5000) {
      throw new BadRequestException('Comment must contain 1–5000 characters.');
    }
    return this.prisma.$transaction(async tx => {
      const requirement = await tx.requirement.findFirst({
        where: { id: requirementId, organisationId, product: { archivedAt: null } }, select: { id: true },
      });
      if (!requirement) throw new NotFoundException('Active requirement not found.');
      const comment = await tx.requirementComment.create({
        data: { organisationId, requirementId, authorId: userId, body: text.trim() },
        include: { author: { select: { id: true, name: true, email: true } } },
      });
      await tx.auditLog.create({ data: {
        organisationId, actorUserId: userId, entityType: 'Requirement', entityId: requirementId,
        action: 'COMMENT_ADDED', after: { commentId: comment.id, body: comment.body },
      } });
      return comment;
    });
  }

  private async assertProductExists(productId: string, organisationId: string) {
    const product = await this.prisma.product.findFirst({ where: { id: productId, organisationId }, select: { id: true } });
    if (!product) throw new NotFoundException('Product not found in this organisation.');
  }

  private async assertInitiative(initiativeId: string | null | undefined, productId: string, organisationId: string, db: Prisma.TransactionClient) { if (!initiativeId) return; const initiative = await db.initiative.findFirst({ where: { id: initiativeId, productId, organisationId }, select: { id: true } }); if (!initiative) throw new BadRequestException('Initiative must belong to the same product and organisation.'); }

  private async assertRelease(releaseId: string | null | undefined, productId: string, organisationId: string, db: Prisma.TransactionClient, requirePlanning = true, current = false) {
    if (!releaseId) return;
    const release = await db.release.findFirst({
      where: { id: releaseId, productId, organisationId }, select: { id: true, status: true },
    });
    if (!release) throw new BadRequestException('Release must belong to the same product and organisation.');
    if (requirePlanning && release.status !== 'PLANNING') throw new BadRequestException(current ? 'Return the current release to Planning before changing its requirements.' : 'Choose a release in Planning before linking this requirement.');
  }
}
