import { notifyProjectParticipants } from '../notifications/project-alerts';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, Patch, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../database/prisma.service';
import { OrganisationGuard, AuthenticatedRequest } from '../auth/organisation.guard';
import { canWriteWorkspace } from '../auth/roles';
import { lockProductForMutation } from '../releases/release-completion';

const HANDOFF_ROLES = ['BUSINESS_ANALYST', 'CEO', 'CIO', 'EXECUTIVE'];
const assignSchema = z.object({ projectManagerId: z.string().min(1).max(100), expectedProjectManagerId: z.string().min(1).max(100).nullable().optional() }).strict();

@Controller('products/:productId/project-manager')
@UseGuards(OrganisationGuard)
export class ProjectManagerController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async detail(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    const organisationId = req.organisationMembership!.organisationId;
    const project = await this.prisma.product.findFirst({
      where: { id: productId, organisationId, archivedAt: null },
      select: { id: true, projectManagerId: true },
    });
    if (!project) throw new NotFoundException('Project not found.');
    const manager = project.projectManagerId
      ? await this.prisma.membership.findUnique({
        where: { organisationId_userId: { organisationId, userId: project.projectManagerId } },
        select: { businessRole: true, user: { select: { id: true, name: true, email: true } } },
      }) : null;
    return {
      projectId: project.id,
      projectManagerId: project.projectManagerId,
      manager: manager?.businessRole === 'PROJECT_MANAGER' ? manager.user : null,
    };
  }

  @Patch()
  async assign(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Body() body: unknown) {
    const { organisationId, userId } = req.organisationMembership!;
    const parsed = assignSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.prisma.$transaction(async tx => {
      const actor = await tx.membership.findUnique({
        where: { organisationId_userId: { organisationId, userId } },
        select: { businessRole: true },
      });
      if (!actor?.businessRole || !HANDOFF_ROLES.includes(actor.businessRole)) {
        throw new ForbiddenException('Only a Business Analyst or executive can assign a project manager.');
      }
      await lockProductForMutation(tx, organisationId, productId);
      const project = await tx.product.findFirst({ where: { id: productId, organisationId, archivedAt: null } });
      if (!project) throw new NotFoundException('Project not found.');
      if (project.leadAnalystId && actor.businessRole === 'BUSINESS_ANALYST' && project.leadAnalystId !== userId) {
        throw new ForbiddenException('Only the lead Business Analyst or an executive can assign the project manager.');
      }
      if (parsed.data.expectedProjectManagerId !== undefined && parsed.data.expectedProjectManagerId !== project.projectManagerId) {
        throw new ConflictException('The project manager changed since you opened this page. Return to the delivery summary, then reopen the project team.');
      }
      const assignee = await tx.membership.findUnique({
        where: { organisationId_userId: { organisationId, userId: parsed.data.projectManagerId } },
        select: { businessRole: true, role: true, user: { select: { id: true, name: true, email: true } } },
      });
      if (assignee?.businessRole !== 'PROJECT_MANAGER' || !canWriteWorkspace(assignee.role)) {
        throw new BadRequestException('Choose a designated project manager with write access in this organisation.');
      }
      if (project.projectManagerId === parsed.data.projectManagerId) {
        return { productId, projectManagerId: project.projectManagerId, manager: assignee.user, changed: false };
      }
      const updated = await tx.product.update({
        where: { id: productId },
        data: { projectManagerId: parsed.data.projectManagerId },
      });
      const transferred = await tx.approvalRequest.updateMany({
        where: { organisationId, productId, targetType: 'TASK_COMPLETION', status: 'PENDING' },
        data: { approverUserId: parsed.data.projectManagerId },
      });
      await tx.auditLog.create({
        data: {
          organisationId, actorUserId: userId, entityType: 'Product', entityId: productId,
          action: 'PROJECT_MANAGER_ASSIGNED',
          before: { projectManagerId: project.projectManagerId },
          after: { projectManagerId: updated.projectManagerId },
        },
      });
      if (transferred.count) await tx.auditLog.create({ data: { organisationId, actorUserId: userId, entityType: 'Product', entityId: productId, action: 'TASK_REVIEWS_REASSIGNED', after: { count: transferred.count, approverUserId: parsed.data.projectManagerId } } });
      await tx.notification.create({
        data: {
          organisationId, userId: parsed.data.projectManagerId, type: 'PROJECT_MANAGER_ASSIGNED',
          title: 'Project assigned to you', body: project.name,
          entityType: 'Product', entityId: productId,
        },
      });
      await notifyProjectParticipants(tx, organisationId, productId, parsed.data.projectManagerId, [userId, parsed.data.projectManagerId], {
        type: 'PROJECT_LEAD_CHANGED', title: 'Project lead updated', body: 'Open the project to see who now leads delivery.',
        entityType: 'Product', entityId: productId,
      });
      return { productId, projectManagerId: updated.projectManagerId, manager: assignee.user, changed: true };
    });
  }
}
