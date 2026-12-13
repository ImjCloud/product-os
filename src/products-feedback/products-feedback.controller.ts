import { Body, Controller, Get, Param, Patch, Post, Req, UseGuards, BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { OrganisationGuard, AuthenticatedRequest } from '../auth/organisation.guard';
import { visibleProjectScope } from '../auth/project-scope';
import { assertCanStartProject, assertCanWrite } from '../auth/roles';
import { createFeedbackSchema, createProductSchema, feedbackRequirementSchema, updateFeedbackSchema, updateProductSchema } from './products-feedback.schemas';
import { lockProductForMutation } from '../releases/release-completion';
import { calculateRice } from '../shared/prioritisation';
import { z } from 'zod';

const feedbackLink = { requirement: { select: {
  id: true, title: true, status: true, organisationId: true, productId: true,
  release: { select: { id: true, version: true, status: true, organisationId: true, productId: true } },
} } } as const;
type LinkedFeedback = Prisma.FeedbackGetPayload<{ include: typeof feedbackLink }>;
function withFeedbackLink(row: LinkedFeedback) {
  const requirement = row.requirement?.organisationId === row.organisationId && row.requirement.productId === row.productId ? row.requirement : null;
  const release = requirement?.release?.organisationId === row.organisationId && requirement.release.productId === row.productId ? requirement.release : null;
  return { ...row, requirementId: requirement?.id ?? null, requirement: requirement ? {
    id: requirement.id, title: requirement.title, status: requirement.status,
    release: release ? { id: release.id, version: release.version, status: release.status } : null,
  } : null };
}
function parse<T>(schema: { safeParse: (value: unknown) => any }, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException({
    message: 'Validation failed.',
    issues: result.error.issues.map((issue: any) => ({ path: issue.path.join('.'), message: issue.message })),
  });
  return result.data as T;
}
@Controller()
@UseGuards(OrganisationGuard)
export class ProductsFeedbackController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('products')
  listProducts(@Req() req: AuthenticatedRequest) {
    if (req.organisationMembership!.businessRole === 'STAFF') return this.prisma.product.findMany({
      where: { organisationId: req.organisationMembership!.organisationId, ...visibleProjectScope(req.organisationMembership!), archivedAt: null },
      select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return this.prisma.product.findMany({
      where: { organisationId: req.organisationMembership!.organisationId, ...visibleProjectScope(req.organisationMembership!), archivedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, description: true, projectManagerId: true, leadAnalystId: true, assistantAnalystId: true, createdAt: true, updatedAt: true },
    });
  }

  @Get('products/archived')
  listArchivedProducts(@Req() req: AuthenticatedRequest) {
    return this.prisma.product.findMany({
      where: { organisationId: req.organisationMembership!.organisationId, ...visibleProjectScope(req.organisationMembership!), archivedAt: { not: null } },
      orderBy: { archivedAt: 'desc' },
      select: { id: true, name: true, description: true, createdAt: true, updatedAt: true, archivedAt: true },
    });
  }

  @Post('products')
  async createProduct(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    assertCanStartProject(req);
    const organisationId = req.organisationMembership!.organisationId;
    const data = parse<{ name: string; description?: string }>(createProductSchema, body);
    return this.prisma.$transaction(async tx => {
      const product = await tx.product.create({ data: { organisationId, ...data } });
      await tx.auditLog.create({ data: {
        organisationId, actorUserId: req.organisationMembership!.userId,
        entityType: 'Product', entityId: product.id, action: 'CREATED',
        after: product as unknown as Prisma.InputJsonValue,
      }});
      return product;
    });
  }

  @Patch('products/:productId')
  async updateProduct(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Body() body: unknown) {
    assertCanWrite(req); const organisationId = req.organisationMembership!.organisationId;
    const data = parse<any>(updateProductSchema, body);
    const existing = await this.prisma.product.findFirst({ where: { id: productId, organisationId } });
    if (!existing) throw new NotFoundException('Product not found.');
    return this.prisma.$transaction(async tx => { const updated = await tx.product.update({ where: { id: productId }, data }); await tx.auditLog.create({ data: { organisationId, actorUserId: req.organisationMembership!.userId, entityType: 'Product', entityId: productId, action: 'UPDATED', before: existing as unknown as Prisma.InputJsonValue, after: updated as unknown as Prisma.InputJsonValue } }); return updated; });
  }

  @Post('products/:productId/archive')
  async archiveProduct(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    assertCanWrite(req); const organisationId = req.organisationMembership!.organisationId;
    return this.prisma.$transaction(async tx => {
      const existing = await tx.product.findFirst({ where: { id: productId, organisationId } });
      if (!existing) throw new NotFoundException('Product not found.');
      if (existing.archivedAt) return existing;
      const updated = await tx.product.update({ where: { id: productId }, data: { archivedAt: new Date() } });
      await tx.auditLog.create({ data: { organisationId, actorUserId: req.organisationMembership!.userId, entityType: 'Product', entityId: productId, action: 'ARCHIVED', before: existing as unknown as Prisma.InputJsonValue, after: updated as unknown as Prisma.InputJsonValue } });
      return updated;
    });
  }

  @Post('products/:productId/restore')
  async restoreProduct(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    assertCanWrite(req); const organisationId = req.organisationMembership!.organisationId;
    return this.prisma.$transaction(async tx => {
      const existing = await tx.product.findFirst({ where: { id: productId, organisationId } });
      if (!existing) throw new NotFoundException('Product not found.');
      if (!existing.archivedAt) return existing;
      const updated = await tx.product.update({ where: { id: productId }, data: { archivedAt: null } });
      await tx.auditLog.create({ data: { organisationId, actorUserId: req.organisationMembership!.userId, entityType: 'Product', entityId: productId, action: 'RESTORED', before: existing as unknown as Prisma.InputJsonValue, after: updated as unknown as Prisma.InputJsonValue } });
      return updated;
    });
  }

  @Get('products/:productId/feedback')
  async listFeedback(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    const organisationId = req.organisationMembership!.organisationId;
    const product = await this.prisma.product.findFirst({ where: { id: productId, organisationId }, select: { id: true } });
    if (!product) throw new NotFoundException('Product not found.');
    const rows = await this.prisma.feedback.findMany({ where: { organisationId, productId }, include: feedbackLink, orderBy: [{ occurredAt: 'desc' }, { id: 'asc' }] });
    return rows.map(withFeedbackLink);
  }

  @Get('feedback/:feedbackId/detail')
  async feedbackDetail(@Req() req: AuthenticatedRequest, @Param('feedbackId') id: string) {
    const row = await this.prisma.feedback.findFirst({ where: { id, organisationId: req.organisationMembership!.organisationId }, include: feedbackLink });
    if (!row) throw new NotFoundException('Feedback item not found.');
    return withFeedbackLink(row);
  }

  @Post('feedback/:feedbackId/requirement')
  async createRequirementFromFeedback(@Req() req: AuthenticatedRequest, @Param('feedbackId') id: string, @Body() body: unknown) {
    assertCanWrite(req);
    const { organisationId, userId } = req.organisationMembership!;
    const data = parse<z.infer<typeof feedbackRequirementSchema>>(feedbackRequirementSchema, body);
    const located = await this.prisma.feedback.findFirst({ where: { id, organisationId }, select: { productId: true } });
    if (!located) throw new NotFoundException('Feedback item not found.');
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, organisationId, located.productId);
      const feedback = await tx.feedback.findFirst({ where: { id, organisationId, productId: located.productId } });
      if (!feedback) throw new NotFoundException('Feedback item not found.');
      // Rereading after the shared product guard makes double clicks and concurrent conversions a no-op.
      if (feedback.requirementId) {
        const requirement = await tx.requirement.findFirst({ where: { id: feedback.requirementId, organisationId, productId: feedback.productId }, include: { release: { select: { id: true, version: true, status: true, organisationId: true, productId: true } } } });
        if (!requirement) throw new BadRequestException('The linked requirement is unavailable. Clear the feedback link before creating a requirement.');
        const release = requirement.release?.organisationId === organisationId && requirement.release.productId === feedback.productId ? requirement.release : null;
        return { created: false, requirement: { ...requirement, release: release ? { id: release.id, version: release.version, status: release.status } : null, riceScore: calculateRice(requirement) } };
      }
      const priority = feedback.severity === 'CRITICAL' ? 'URGENT' : feedback.severity === 'HIGH' ? 'HIGH' : feedback.severity === 'LOW' ? 'LOW' : 'MEDIUM';
      const requirement = await tx.requirement.create({ data: {
        organisationId, productId: feedback.productId, title: data.title,
        problem: data.problem ?? feedback.text, acceptance: data.acceptance ?? '',
        owner: data.owner === undefined ? feedback.owner : data.owner, priority: data.priority ?? priority,
        dueAt: data.dueAt === undefined ? feedback.dueAt : data.dueAt ? new Date(data.dueAt) : null,
      } });
      const updated = await tx.feedback.update({ where: { id }, data: { requirementId: requirement.id } });
      await tx.auditLog.create({ data: {
        organisationId, actorUserId: userId, entityType: 'Requirement', entityId: requirement.id,
        action: 'CREATED_FROM_FEEDBACK', after: { ...requirement, sourceFeedbackId: id } as unknown as Prisma.InputJsonValue,
      } });
      await tx.auditLog.create({ data: {
        organisationId, actorUserId: userId, entityType: 'Feedback', entityId: id,
        action: 'REQUIREMENT_LINKED', before: feedback as unknown as Prisma.InputJsonValue, after: updated as unknown as Prisma.InputJsonValue,
      } });
      return { created: true, requirement: { ...requirement, release: null, riceScore: calculateRice(requirement) } };
    });
  }

  @Post('products/:productId/feedback')
  async createFeedback(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const organisationId = req.organisationMembership!.organisationId;
    const data = parse<any>(createFeedbackSchema, body);
    const product = await this.prisma.product.findFirst({ where: { id: productId, organisationId }, select: { id: true } });
    if (!product) throw new NotFoundException('Product not found in this organisation.');
    return this.prisma.$transaction(async tx => {
      const feedback = await tx.feedback.create({ data: {
        organisationId, productId, text: data.text, source: data.source ?? 'Internal',
        segment: data.segment, theme: data.theme, sentiment: data.sentiment, severity: data.severity,
        owner: data.owner, dueAt: data.dueAt ? new Date(data.dueAt) : undefined,
        externalRef: data.externalRef, sourceUrl: data.sourceUrl,
      }});
      await tx.auditLog.create({ data: {
        organisationId, actorUserId: req.organisationMembership!.userId,
        entityType: 'Feedback', entityId: feedback.id, action: 'CREATED',
        after: feedback as unknown as Prisma.InputJsonValue,
      }});
      return feedback;
    });
  }

  @Post('products/:productId/feedback/bulk-update')
  async bulkUpdateFeedback(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Body() body: any) {
    assertCanWrite(req); const organisationId = req.organisationMembership!.organisationId;
    const ids = body?.ids; const status = body?.status;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || ids.some((id: unknown) => typeof id !== 'string')) throw new BadRequestException('Provide between 1 and 100 feedback IDs.');
    if (!['OPEN','IN_PROGRESS','DONE'].includes(status)) throw new BadRequestException('Invalid feedback status.');
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, organisationId, productId);
      const rows = await tx.feedback.findMany({ where: { id: { in: ids }, organisationId, productId }, select: { id: true, status: true } });
      if (rows.length !== new Set(ids).size) throw new BadRequestException('Every feedback item must belong to this product and organisation.');
      await tx.feedback.updateMany({ where: { id: { in: ids }, organisationId, productId }, data: { status } });
      await tx.auditLog.create({ data: { organisationId, actorUserId: req.organisationMembership!.userId, entityType: 'Feedback', entityId: productId, action: 'BULK_STATUS_UPDATED', before: { feedback: rows } as Prisma.InputJsonValue, after: { ids, status } as unknown as Prisma.InputJsonValue } });
      return { updated: rows.length, status };
    });
  }

  @Patch('feedback/:feedbackId')
  async updateFeedback(@Req() req: AuthenticatedRequest, @Param('feedbackId') feedbackId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const organisationId = req.organisationMembership!.organisationId;
    const data = parse<any>(updateFeedbackSchema, body);
    const located = await this.prisma.feedback.findFirst({ where: { id: feedbackId, organisationId }, select: { productId: true } });
    if (!located) throw new NotFoundException('Feedback item not found.');
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, organisationId, located.productId);
      const existing = await tx.feedback.findFirst({ where: { id: feedbackId, organisationId, productId: located.productId } });
      if (!existing) throw new NotFoundException('Feedback item not found.');
      if (data.requirementId) {
        const requirement = await tx.requirement.findFirst({ where: { id: data.requirementId, organisationId, productId: existing.productId }, select: { id: true } });
        if (!requirement) throw new BadRequestException('Requirement must belong to the same product and organisation.');
      }
      if (Object.keys(data).length === 1 && data.requirementId !== undefined && data.requirementId === existing.requirementId) {
        const unchanged = await tx.feedback.findFirstOrThrow({ where: { id: feedbackId, organisationId }, include: feedbackLink });
        return withFeedbackLink(unchanged);
      }
      const updated = await tx.feedback.update({ where: { id: feedbackId }, data, include: feedbackLink });
      const { requirement: _, ...after } = updated;
      await tx.auditLog.create({ data: {
        organisationId, actorUserId: req.organisationMembership!.userId,
        entityType: 'Feedback', entityId: feedbackId, action: data.requirementId !== undefined && data.requirementId !== existing.requirementId ? data.requirementId ? 'REQUIREMENT_LINKED' : 'REQUIREMENT_UNLINKED' : 'UPDATED',
        before: existing as unknown as Prisma.InputJsonValue,
        after: after as unknown as Prisma.InputJsonValue,
      }});
      return withFeedbackLink(updated);
    });
  }
}
