import { applicableChecks, assertReleaseUatReady, releaseUatReady, validateReleaseUat } from './release-uat';
import { notifyProjectParticipants } from '../notifications/project-alerts';
import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { assertCanWrite } from '../auth/roles';
import { createReleaseSchema, updateReleaseSchema, checkSchema } from './releases.schemas';
import { z } from 'zod';
import { createPlanningRelease, lockProductForMutation } from './release-completion';
import { assertReleaseChecklistComplete, assertReleaseWorkComplete, getReleaseDelivery, getReleaseWork, countRequirementsWithoutTasks, hasCompleteReleaseChecklist, releaseWorkQuerySchema } from './release-work';
const deploymentCreateSchema = z.object({ environment: z.enum(['DEVELOPMENT','TEST','STAGING','PRODUCTION']), plannedAt: z.string().datetime().optional(), deployedBy: z.string().trim().max(160).optional(), rollbackPlan: z.string().max(10000).optional() }).strict();
const deploymentUpdateSchema = z.object({ status: z.enum(['IN_PROGRESS','SUCCEEDED','FAILED','ROLLED_BACK']).optional(), deployedBy: z.string().trim().max(160).optional(), rollbackPlan: z.string().max(10000).optional(), verificationNotes: z.string().max(10000).optional(), failureReason: z.string().max(10000).optional() }).strict();
const decisionSchema = z.object({ decision: z.enum(['GO','NO_GO','CONDITIONAL_GO']), note: z.string().trim().min(3).max(2000), owner: z.string().trim().max(160).optional() }).strict();
function parse(schema: any, body: unknown) { const p = schema.safeParse(body); if (!p.success) throw new BadRequestException(p.error.flatten()); return p.data; }
export function hasManagerSignoff(log: Prisma.JsonValue, managerId: string | null) {
  if (!managerId) return true;
  const decision = Array.isArray(log) ? log.slice().reverse().find(item =>
    item !== null && typeof item === 'object' && !Array.isArray(item) && item.byUserId === managerId,
  ) : undefined;
  return !!decision && typeof decision === 'object' && !Array.isArray(decision)
    && (decision.decision === 'GO' || decision.decision === 'CONDITIONAL_GO');
}
@Controller()
@UseGuards(OrganisationGuard)
export class ReleasesController {
  constructor(private readonly prisma: PrismaService) {}
  @Get('products/:productId/releases') async list(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    const org = req.organisationMembership!.organisationId;
    await this.assertProduct(productId, org);
    const releases = await this.prisma.release.findMany({ where: { productId, organisationId: org }, include: { checks: true, _count: { select: { requirements: true, metrics: true } } }, orderBy: [{ targetDate: 'asc' }, { createdAt: 'desc' }] });
    return Promise.all(releases.map(async release => ({ ...release, checks: applicableChecks(release, release.checks), uatReady: await releaseUatReady(this.prisma, release) })));
  }
  @Post('products/:productId/releases') async create(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const { organisationId: org, userId } = req.organisationMembership!;
    const data = parse(createReleaseSchema, body);
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, org, productId);
      if (await tx.release.findFirst({ where: { productId, organisationId: org, version: data.version }, select: { id: true } })) throw new BadRequestException('A release with this version already exists in this product.');
      if (data.requirementId) {
        const requirement = await tx.requirement.findFirst({ where: { id: data.requirementId, organisationId: org, productId }, select: { retiredAt: true, releaseId: true, actionItems: { where: { visibility: 'SHARED' }, select: { status: true } } } });
        if (!requirement) throw new NotFoundException('Requirement not found in this project.');
        if (requirement.retiredAt) throw new BadRequestException('Retired requirements cannot start a new release plan.');
        if (requirement.releaseId) return tx.release.findFirst({ where: { id: requirement.releaseId, organisationId: org, productId }, include: { checks: true } });
        if (!requirement.actionItems.length || requirement.actionItems.some(task => task.status !== 'DONE')) throw new BadRequestException('Finish the linked shared tasks before planning this release.');
      }
      const plan = { uatRequired: data.uatRequired ?? false, uatCycleId: data.uatCycleId ?? null };
      await validateReleaseUat(tx, { organisationId: org, productId }, plan);
      const release = await createPlanningRelease(tx, { organisationId: org, productId, userId }, { ...plan, version: data.version, targetDate: data.targetDate ? new Date(data.targetDate) : null });
      if (data.requirementId) {
        await tx.requirement.update({ where: { id: data.requirementId }, data: { releaseId: release.id } });
        await tx.auditLog.create({ data: { organisationId: org, actorUserId: userId, entityType: 'Requirement', entityId: data.requirementId, action: 'RELEASE_LINKED_FROM_PLAN', before: { releaseId: null }, after: { releaseId: release.id } } });
      }
      return tx.release.findUnique({ where: { id: release.id }, include: { checks: true } });
    });
  }
  @Get('releases/:releaseId/work')
  async work(@Req() req: AuthenticatedRequest, @Param('releaseId') id: string, @Query() query: unknown) {
    const organisationId = req.organisationMembership!.organisationId;
    const pages = parse(releaseWorkQuerySchema, query || {});
    return this.prisma.$transaction(async tx => {
      const release = await tx.release.findFirst({ where: { id, organisationId }, select: { id: true, organisationId: true, productId: true, version: true, status: true } });
      if (!release) throw new NotFoundException('Release not found.');
      return getReleaseWork(tx, release, pages);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15000 });
  }

  @Get('releases/:releaseId/readiness')
  async readiness(@Req() req: AuthenticatedRequest, @Param('releaseId') id: string) {
    const organisationId = req.organisationMembership!.organisationId;
    return this.prisma.$transaction(async tx => {
      const release = await tx.release.findFirst({ where: { id, organisationId }, include: { checks: true } });
      if (!release) throw new NotFoundException('Release not found.');
      const checks = applicableChecks(release, release.checks);
      const uatReady = await releaseUatReady(tx, release);
      const total = checks.length, completed = checks.filter(check => check.completed).length;
      const [delivery, inBuildOrShipped, managerId, requirementsWithoutTasks] = await Promise.all([
        getReleaseDelivery(tx, release),
        tx.requirement.count({ where: { releaseId: id, organisationId, productId: release.productId, status: { in: ['IN_BUILD', 'SHIPPED'] } } }),
        this.managerForRelease(tx, organisationId, release.productId),
        countRequirementsWithoutTasks(tx, release),
      ]);
      return {
        releaseId: id, version: release.version, status: release.status,
        checks: { total, completed, outstanding: checks.filter(check => !check.completed) },
        completionPercent: total ? Math.round(completed / total * 100) : 0,
        requirements: { total: delivery.requirements, inBuildOrShipped }, delivery,
        managerSignoffRequired: !!managerId,
        managerSignoffRecorded: !!managerId && hasManagerSignoff(release.decisionLog, managerId),
        canMarkReady: requirementsWithoutTasks === 0 && uatReady && hasCompleteReleaseChecklist(checks) && delivery.outstanding === 0 && hasManagerSignoff(release.decisionLog, managerId),
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15000 });
  }
  @Patch('releases/:releaseId') async update(@Req() req: AuthenticatedRequest, @Param('releaseId') id: string, @Body() body: unknown) {
    assertCanWrite(req);
    const { organisationId: org, userId } = req.organisationMembership!;
    const data = parse(updateReleaseSchema, body);
    const located = await this.prisma.release.findFirst({ where: { id, organisationId: org }, select: { productId: true } });
    if (!located) throw new NotFoundException('Release not found.');
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, org, located.productId);
      const before = await tx.release.findFirst({ where: { id, organisationId: org }, include: { checks: true } });
      if (!before) throw new NotFoundException('Release not found.');
      const managerId = data.status ? await this.managerForRelease(tx, org, before.productId) : null;
      if (managerId && managerId !== userId) throw new ForbiddenException('Only the assigned project manager can change release status.');
      const planChanged = data.uatRequired !== undefined || data.uatCycleId !== undefined;
      const plan = { uatRequired: data.uatRequired ?? before.uatRequired, uatCycleId: data.uatCycleId === undefined ? before.uatCycleId : data.uatCycleId };
      if (planChanged) {
        if (before.status !== 'PLANNING' || (data.status && data.status !== 'PLANNING')) throw new BadRequestException('Change UAT while the release is in Planning.');
        if (!plan.uatRequired) plan.uatCycleId = null;
        await validateReleaseUat(tx, { organisationId: org, productId: before.productId }, plan);
      }
      if (data.status === 'RELEASED' && before.status !== 'READY') throw new BadRequestException('A release must be READY before it can be marked RELEASED.');
      if (data.status === 'READY' || data.status === 'RELEASED') {
        const action = data.status === 'READY' ? 'marking it ready' : 'releasing it';
        assertReleaseChecklistComplete(applicableChecks(before, before.checks), action);
        await assertReleaseUatReady(tx, before);
        await assertReleaseWorkComplete(tx, before, action);
        if (!hasManagerSignoff(before.decisionLog, managerId)) throw new BadRequestException('Record a project manager Go or Conditional Go decision before continuing.');
      }
      if (data.version && await tx.release.findFirst({ where: { productId: before.productId, organisationId: org, version: data.version, id: { not: id } }, select: { id: true } })) throw new BadRequestException('A release with this version already exists in this product.');
      const result = await tx.release.update({ where: { id }, data: { ...data, ...(planChanged ? plan : {}), targetDate: data.targetDate === undefined ? undefined : data.targetDate ? new Date(data.targetDate) : null }, include: { checks: true } });
      await tx.auditLog.create({ data: { organisationId: org, actorUserId: userId, entityType: 'Release', entityId: id, action: 'UPDATED', before: before as unknown as Prisma.InputJsonValue, after: result as unknown as Prisma.InputJsonValue } });
      if (data.status === 'RELEASED' && before.status !== 'RELEASED') {
        await notifyProjectParticipants(tx, org, before.productId, managerId, [userId], {
          type: 'RELEASED', title: `Release ${result.version} has shipped`, body: 'The release was marked as released.', entityType: 'Release', entityId: id,
        });
      }
      return result;
    });
  }
  @Post('releases/:releaseId/decisions') async addDecision(@Req() req: AuthenticatedRequest, @Param('releaseId') id: string, @Body() body: unknown) {
    assertCanWrite(req); const org = req.organisationMembership!.organisationId; const parsed = decisionSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const located = await this.prisma.release.findFirst({ where: { id, organisationId: org }, select: { productId: true } });
    if (!located) throw new NotFoundException('Release not found.');
    const userId = req.organisationMembership!.userId;
    const entry = { ...parsed.data, byUserId: userId, at: new Date().toISOString() };
    const updated = await this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, org, located.productId);
      const before = await tx.release.findFirst({ where: { id, organisationId: org } });
      if (!before) throw new NotFoundException('Release not found.');
      const managerId = await this.managerForRelease(tx, org, before.productId);
      if (managerId && managerId !== userId) throw new ForbiddenException('Only the assigned project manager can record release sign-off.');
      if (parsed.data.decision !== 'NO_GO') {
        await assertReleaseWorkComplete(tx, before, 'recording sign-off');
        await assertReleaseUatReady(tx, before);
      }
      const prior = Array.isArray(before.decisionLog) ? before.decisionLog : [];
      const result = await tx.release.update({ where: { id }, data: { decisionLog: [...prior, entry] as Prisma.InputJsonValue } });
      await tx.auditLog.create({ data: { organisationId: org, actorUserId: req.organisationMembership!.userId, entityType: 'Release', entityId: id, action: 'DECISION_RECORDED', before: before as unknown as Prisma.InputJsonValue, after: result as unknown as Prisma.InputJsonValue } });
      await notifyProjectParticipants(tx, org, before.productId, managerId, [userId], {
        type: 'RELEASE_DECISION', title: `Release decision: ${parsed.data.decision.replaceAll('_',' ')}`, body: before.version, entityType: 'Release', entityId: id,
      });
      return result;
    });
    return { releaseId: id, decision: entry, decisionLog: updated.decisionLog };
  }
  @Patch('releases/:releaseId/checks/:checkId') async updateCheck(@Req() req: AuthenticatedRequest, @Param('releaseId') releaseId: string, @Param('checkId') checkId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const { organisationId: org, userId } = req.organisationMembership!;
    const parsed = checkSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const data = parsed.data;
    const located = await this.prisma.release.findFirst({ where: { id: releaseId, organisationId: org }, select: { productId: true } });
    if (!located) throw new NotFoundException('Release not found.');
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, org, located.productId);
      const release = await tx.release.findFirst({ where: { id: releaseId, organisationId: org }, select: { status: true } });
      if (!release) throw new NotFoundException('Release not found.');
      if (release.status !== 'PLANNING') throw new BadRequestException('Checklist is locked once a release reaches READY. Return the release to PLANNING before changing checks.');
      const check = await tx.releaseCheck.findFirst({ where: { id: checkId, releaseId } });
      if (!check) throw new NotFoundException('Release check not found.');
      const evidence = data.evidence === undefined ? check.evidence : data.evidence || null;
      const evidenceChanged = evidence !== check.evidence;
      if (check.completed && evidenceChanged && data.completed === undefined) {
        throw new BadRequestException('Verify the check again when changing its evidence.');
      }
      const completed = data.completed ?? check.completed;
      const shouldVerify = completed && data.completed === true && (!check.completed || !check.verifiedAt || evidenceChanged);
      if (!shouldVerify && !evidenceChanged && completed === check.completed) return check;
      let verification: Prisma.ReleaseCheckUpdateInput = {};
      if (!completed) {
        verification = { verifiedById: null, verifiedByName: null, verifiedAt: null };
      } else if (shouldVerify) {
        const verifier = await tx.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
        verification = { verifiedById: userId, verifiedByName: verifier?.name || verifier?.email || null, verifiedAt: new Date() };
      }
      const updated = await tx.releaseCheck.update({
        where: { id: checkId }, data: { completed, evidence, ...verification },
      });
      await tx.auditLog.create({ data: { organisationId: org, actorUserId: userId, entityType: 'ReleaseCheck', entityId: checkId, action: 'UPDATED', before: check as unknown as Prisma.InputJsonValue, after: updated as unknown as Prisma.InputJsonValue } });
      return updated;
    });
  }
  @Get('products/:productId/deployments') async listDeployments(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    const org = req.organisationMembership!.organisationId; await this.assertProduct(productId, org);
    return this.prisma.deployment.findMany({ where: { productId, organisationId: org, release: { productId, organisationId: org } }, include: { release: { select: { id: true, version: true, status: true } } }, orderBy: [{ createdAt: 'desc' }] });
  }
  @Post('releases/:releaseId/deployments')
  async createDeployment(@Req() req: AuthenticatedRequest, @Param('releaseId') releaseId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const { organisationId: org, userId } = req.organisationMembership!;
    const data = parse(deploymentCreateSchema, body);
    const located = await this.prisma.release.findFirst({ where: { id: releaseId, organisationId: org }, select: { productId: true } });
    if (!located) throw new NotFoundException('Release not found.');
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, org, located.productId);
      const release = await tx.release.findFirst({ where: { id: releaseId, organisationId: org }, select: { id: true, organisationId: true, productId: true, version: true, status: true, decisionLog: true, uatRequired: true, uatCycleId: true, checks: { select: { key: true, completed: true } } } });
      if (!release) throw new NotFoundException('Release not found.');
      if (release.status !== 'READY') throw new BadRequestException('A release must pass its readiness checks before a deployment can be planned.');
      assertReleaseChecklistComplete(applicableChecks(release, release.checks), 'planning a deployment');
      await assertReleaseUatReady(tx, release);
      await assertReleaseWorkComplete(tx, release, 'planning a deployment');
      const managerId = await this.managerForRelease(tx, org, release.productId);
      if (!hasManagerSignoff(release.decisionLog, managerId)) {
        throw new BadRequestException('Record a project manager Go or Conditional Go decision before planning a deployment.');
      }
      const deployment = await tx.deployment.create({ data: { organisationId: org, productId: release.productId, releaseId, environment: data.environment, plannedAt: data.plannedAt ? new Date(data.plannedAt) : null, deployedBy: data.deployedBy || '', rollbackPlan: data.rollbackPlan || '', versionLabel: release.version } });
      await tx.auditLog.create({ data: { organisationId: org, actorUserId: userId, entityType: 'Deployment', entityId: deployment.id, action: 'CREATED', after: deployment as unknown as Prisma.InputJsonValue } });
      return tx.deployment.findUnique({ where: { id: deployment.id }, include: { release: { select: { id: true, version: true, status: true } } } });
    });
  }
  @Patch('deployments/:deploymentId') async updateDeployment(@Req() req: AuthenticatedRequest, @Param('deploymentId') id: string, @Body() body: unknown) {
    assertCanWrite(req); const org = req.organisationMembership!.organisationId; const data = parse(deploymentUpdateSchema, body);
    const before = await this.prisma.deployment.findFirst({ where: { id, organisationId: org } }); if (!before) throw new NotFoundException('Deployment not found.');
    const next = data.status; if (next) {
      const allowed: Record<string, string[]> = { PLANNED: ['IN_PROGRESS'], IN_PROGRESS: ['SUCCEEDED','FAILED'], FAILED: [], SUCCEEDED: ['ROLLED_BACK'], ROLLED_BACK: [] };
      if (!allowed[before.status]?.includes(next)) throw new BadRequestException(`Cannot change deployment from ${before.status} to ${next}.`);
      if (next === 'SUCCEEDED' && !String(data.verificationNotes ?? before.verificationNotes).trim()) throw new BadRequestException('Add post-deployment verification notes before marking a deployment successful.');
      if (next === 'FAILED' && !String(data.failureReason ?? '').trim()) throw new BadRequestException('A failure reason is required.');
      if (next === 'ROLLED_BACK' && !String(before.rollbackPlan).trim()) throw new BadRequestException('A rollback plan must be recorded before marking a deployment rolled back.');
    }
    const updated = await this.prisma.$transaction(async tx => {
      const result = await tx.deployment.update({ where: { id }, data: { ...data, startedAt: next === 'IN_PROGRESS' ? new Date() : undefined, completedAt: next === 'IN_PROGRESS' ? null : ['SUCCEEDED','FAILED','ROLLED_BACK'].includes(next || '') ? new Date() : undefined } });
      await tx.auditLog.create({ data: { organisationId: org, actorUserId: req.organisationMembership!.userId, entityType: 'Deployment', entityId: id, action: next ? `STATUS_${next}` : 'UPDATED', before: before as unknown as Prisma.InputJsonValue, after: result as unknown as Prisma.InputJsonValue } });
      return tx.deployment.findUnique({ where: { id }, include: { release: { select: { id: true, version: true, status: true } } } });
    }); return updated;
  }
  private async managerForRelease(tx: Prisma.TransactionClient, organisationId: string, productId: string) {
    const product = await tx.product.findFirst({ where: { id: productId, organisationId }, select: { projectManagerId: true } });
    return product?.projectManagerId ?? null;
  }

  private async assertProduct(id: string, org: string) { const p = await this.prisma.product.findFirst({ where: { id, organisationId: org }, select: { id: true } }); if (!p) throw new NotFoundException('Product not found.'); }
}
