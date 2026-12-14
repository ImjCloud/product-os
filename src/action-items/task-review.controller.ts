import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, Patch, Post, Query, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_FILE_SIZE, fileData, type DocumentFile } from '../project-documents/project-documents.controller';
import { z } from 'zod';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { needsStaffResume, STAFF_WORK_STARTED } from './staff-review-progress';
import { latestBlockerEvent, taskBlockerState } from './task-blocker';
import { assertCanWrite } from '../auth/roles';
import { lockProductForMutation, isCompletionTransition, createReleasesForCompletedRequirements } from '../releases/release-completion';

const TASK_REVIEW = 'TASK_COMPLETION';
const safeEvidenceUrl = z.string().trim().max(1000).refine(value => {
  if (/[\r\n\t]/.test(value)) return false;
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password; }
  catch { return false; }
}, 'Enter a complete web link without a username or password.');
const submitSchema = z.object({ note: z.string().trim().max(2000).default(''), evidenceUrl: safeEvidenceUrl.optional() }).strict();
const blockerNote = z.string().trim().min(3).max(2000);
const blockerSchema = z.object({ note: blockerNote, resolution: z.enum(['MANAGER','ASSIGNEE']).default('MANAGER') }).strict();
const resolutionSchema = z.object({ action: z.enum(['CLEAR','RESUME']), note: blockerNote.optional() }).strict();
const decisionSchema = z.object({ decision: z.enum(['APPROVED', 'RETURNED']), note: z.string().trim().min(3).max(3000) }).strict();

@Controller()
@UseGuards(OrganisationGuard)
export class TaskReviewController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('products/:productId/task-reviews')
  async list(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Query('overview') overview?: string) {
    const { organisationId, userId } = req.organisationMembership!;
    const project = await this.prisma.product.findFirst({ where: { id: productId, organisationId, archivedAt: null }, select: { id: true, projectManagerId: true } });
    if (!project) throw new NotFoundException('Project not found.');
    if (!project.projectManagerId) return { enabled: false, assigned: [], pending: [] };
    const manager = project.projectManagerId === userId;
    const [assigned, pending, risks] = await Promise.all([
      this.prisma.actionItem.findMany({
        where: { organisationId, productId, assigneeId: userId, visibility: 'SHARED', status: { not: 'DONE' } },
        select: { id: true, title: true, status: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      this.prisma.approvalRequest.findMany({
        where: { organisationId, productId, targetType: TASK_REVIEW, status: 'PENDING', ...(manager ? {} : { requesterUserId: userId }) },
        select: { id: true, targetId: true, title: true, requesterUserId: true, createdAt: true, rationale: true, submittedDocument: { select: { id:true, fileName:true } } },
        orderBy: { createdAt: 'asc' },
        take: 100,
      }),
      manager && req.organisationMembership?.businessRole === 'PROJECT_MANAGER' && overview === '1'
        ? this.prisma.risk.findMany({
          where: { organisationId, productId, status: { in: ['IDENTIFIED', 'MITIGATING'] },
            OR: [{ impact: { gte: 4 } }, { reviewDate: { lte: new Date() } }] },
          select: { id: true, title: true, ownerLabel: true, mitigation: true },
          orderBy: [{ impact: 'desc' }, { probability: 'desc' }, { id: 'asc' }],
          take: 2,
        })
        : Promise.resolve(undefined),
    ]);
    return { enabled: true, manager, assigned: assigned.map(task => ({
      ...task, pendingReview: pending.some(item => item.targetId === task.id),
    })), pending, ...(risks ? { risks } : {}) };
  }

  @Post('action-items/:taskId/escalate-blocker')
  async escalate(@Req() req: AuthenticatedRequest, @Param('taskId') taskId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const parsed = blockerSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Describe the blocker in 3–2000 characters.');
    const { organisationId, userId } = req.organisationMembership!;
    const located = await this.prisma.actionItem.findFirst({
      where: { id: taskId, organisationId, assigneeId: userId, visibility: 'SHARED' },
      select: { productId: true },
    });
    if (!located) throw new NotFoundException('Assigned shared task not found.');
    const { productId } = located;
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, organisationId, productId);
      const task = await tx.actionItem.findFirst({
        where: { id: taskId, organisationId, productId, assigneeId: userId, visibility: 'SHARED' },
        select: { status: true, title: true },
      });
      if (!task) throw new NotFoundException('Assigned shared task not found.');
      if (task.status === 'DONE') throw new BadRequestException('This task is already complete.');
      const project = await tx.product.findFirst({
        where: { id: productId, organisationId, archivedAt: null }, select: { projectManagerId: true },
      });
      if (!project) throw new NotFoundException('Project not found.');
      const needsManager = parsed.data.resolution === 'MANAGER';
      const managerId = project.projectManagerId;
      if (needsManager) {
        if (!managerId || managerId === userId) throw new BadRequestException('There is no separate project manager to ask.');
        const recipient = await tx.membership.findUnique({
          where: { organisationId_userId: { organisationId, userId: managerId } }, select: { businessRole: true },
        });
        if (recipient?.businessRole !== 'PROJECT_MANAGER') throw new BadRequestException('The project manager needs to be reassigned.');
      }
      const pending = await tx.approvalRequest.findFirst({
        where: { organisationId, productId, targetType: TASK_REVIEW, targetId: taskId, status: 'PENDING' },
        select: { id: true },
      });
      if (pending) throw new BadRequestException('Ask the manager to return the pending review before reporting a blocker.');
      const last = await latestBlockerEvent(tx, organisationId, taskId, task.status);
      const kind = needsManager ? 'BLOCKER_MANAGER_REQUESTED' : 'BLOCKER_ASSIGNEE_REPORTED';
      if (last?.kind === kind && last.body === parsed.data.note) return { escalated: false };
      if (last?.kind === 'BLOCKER_MANAGER_REQUESTED') throw new BadRequestException('Wait for the project manager to respond before changing this blocker.');
      await tx.actionItem.update({ where: { id: taskId }, data: { status: 'BLOCKED' } });
      const comment = await tx.actionItemComment.create({
        data: { organisationId, actionItemId: taskId, authorId: userId, kind, body: parsed.data.note },
      });
      await tx.auditLog.create({ data: {
        organisationId, actorUserId: userId, entityType: 'ActionItem', entityId: taskId,
        action: needsManager ? 'BLOCKER_ESCALATED' : 'BLOCKER_REPORTED', after: { commentId: comment.id, status: 'BLOCKED' },
      } });
      if (needsManager && managerId) await tx.notification.create({ data: {
        organisationId, userId: managerId, type: 'TASK_BLOCKER_ESCALATED',
        title: 'A task blocker needs attention', body: task.title, entityType: 'ActionItem', entityId: taskId,
      } });
      return { escalated: needsManager };
    });
  }

  @Post('action-items/:taskId/resolve-blocker')
  async resolveBlocker(@Req() req: AuthenticatedRequest, @Param('taskId') taskId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const parsed = resolutionSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Provide a valid blocker action and resolution note.');
    const { organisationId, userId, businessRole } = req.organisationMembership!;
    const clearing = parsed.data.action === 'CLEAR';
    if (clearing && businessRole !== 'PROJECT_MANAGER') throw new ForbiddenException('Only this project manager may clear a manager blocker.');
    const located = await this.prisma.actionItem.findFirst({
      where: { id: taskId, organisationId, visibility: 'SHARED', ...(clearing ? {} : { assigneeId: userId }) },
      select: { productId: true },
    });
    if (!located) throw new NotFoundException('Project task not found.');
    const { productId } = located;
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, organisationId, productId);
      const task = await tx.actionItem.findFirst({
        where: { id: taskId, organisationId, productId, visibility: 'SHARED', product: { organisationId, archivedAt: null,
          ...(clearing ? { projectManagerId: userId } : {}) }, ...(clearing ? {} : { assigneeId: userId }) },
        select: { status: true, title: true, assigneeId: true },
      });
      if (!task) throw new NotFoundException('Project task not found.');
      const event = await latestBlockerEvent(tx, organisationId, taskId, task.status);
      const blocker = taskBlockerState(task.status, event);
      if (!blocker) throw new BadRequestException('This task is not blocked.');
      if (clearing && blocker.state !== 'WAITING_FOR_MANAGER') throw new BadRequestException('There is no pending manager blocker to clear.');
      if (!clearing && blocker.state === 'WAITING_FOR_MANAGER') throw new BadRequestException('Wait for the project manager to clear the blocker first.');
      const note = parsed.data.note;
      if ((clearing || blocker.state === 'ASSIGNEE_BLOCKED') && !note) throw new BadRequestException('Record what resolved the blocker.');
      const kind = clearing ? 'BLOCKER_MANAGER_CLEARED' : 'BLOCKER_RESOLVED';
      const comment = await tx.actionItemComment.create({
        data: { organisationId, actionItemId: taskId, authorId: userId, kind, body: note ?? 'Work resumed after manager clarification.' },
      });
      const status = clearing ? 'BLOCKED' : 'IN_PROGRESS';
      if (!clearing) await tx.actionItem.update({ where: { id: taskId }, data: { status } });
      await tx.auditLog.create({ data: {
        organisationId, actorUserId: userId, entityType: 'ActionItem', entityId: taskId,
        action: clearing ? kind : STAFF_WORK_STARTED, after: { commentId: comment.id, status, kind },
      } });
      if (clearing && task.assigneeId && task.assigneeId !== userId) await tx.notification.create({ data: {
        organisationId, userId: task.assigneeId, type: 'TASK_BLOCKER_CLEARED', title: 'Your task can resume',
        body: task.title, entityType: 'ActionItem', entityId: taskId,
      } });
      return { status, blocker: taskBlockerState(status, {kind, body: comment.body}) };
    });
  }

  @Post('action-items/:taskId/submit-review')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize:MAX_FILE_SIZE, files:1, fields:2 } }))
  async submit(@Req() req: AuthenticatedRequest, @Param('taskId') taskId: string, @Body() body: unknown, @UploadedFile() upload?: DocumentFile) {
    assertCanWrite(req);
    const parsed = submitSchema.safeParse(body || {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const { organisationId, userId } = req.organisationMembership!;
    const located = await this.prisma.actionItem.findFirst({ where: { id: taskId, organisationId, visibility: 'SHARED', assigneeId: userId }, select: { productId: true } });
    if (!located) throw new NotFoundException('Assigned shared task not found.');
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, organisationId, located.productId);
      const project = await tx.product.findFirst({ where: { id: located.productId, organisationId, archivedAt: null }, select: { id: true, projectManagerId: true } });
      const task = await tx.actionItem.findFirst({ where: { id: taskId, organisationId, productId: located.productId, visibility: 'SHARED', assigneeId: userId } });
      if (!project || !task) throw new NotFoundException('Task or project not available.');
      if (!project.projectManagerId) throw new BadRequestException('Assign a project manager before submitting work for review.');
      const reviewer = await tx.membership.findUnique({ where: { organisationId_userId: { organisationId, userId: project.projectManagerId } }, select: { businessRole: true } });
      if (reviewer?.businessRole !== 'PROJECT_MANAGER') throw new BadRequestException('The project manager is no longer designated. Ask the BA to reassign project ownership.');
      if (project.projectManagerId === userId) throw new BadRequestException('Use Mark my work complete for work you own.');
      if (task.status === 'DONE') throw new BadRequestException('Task has already been completed.');
      const pending = await tx.approvalRequest.findFirst({ where: { organisationId, productId: located.productId, targetType: TASK_REVIEW, targetId: taskId, status: 'PENDING' } });
      if (pending) return { submitted: false, reviewId: pending.id, status: pending.status };
      if (task.status === 'BLOCKED') throw new BadRequestException('Resolve the blocker and move the task back to In progress before submitting.');
      if (task.status !== 'IN_PROGRESS') throw new BadRequestException('Start work before submitting for review.');
      const latest = await tx.approvalRequest.findFirst({
        where: { organisationId, productId: located.productId, targetType: TASK_REVIEW, targetId: taskId, requesterUserId: userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { status: true, decidedAt: true },
      });
      if (await needsStaffResume(tx, { organisationId, productId: located.productId, userId }, taskId, latest)) {
        throw new BadRequestException('Continue work on the returned task before submitting it again.');
      }
      if (parsed.data.note.length < 3) throw new BadRequestException('Tell your reviewer what you completed or changed.');
      const summary = parsed.data.note;
      const rationale = parsed.data.evidenceUrl ? summary + '\n\nEvidence link: ' + parsed.data.evidenceUrl : summary;
      const submittedDocumentId = await this.saveEvidenceFile(tx, { organisationId, productId: located.productId }, userId, taskId, task.title, upload);
      const row = await tx.approvalRequest.create({ data: {
        organisationId, productId: located.productId, targetType: TASK_REVIEW, targetId: taskId,
        title: task.title, rationale,
        requesterUserId: userId, approverUserId: project.projectManagerId, submittedDocumentId,
      } });
      await tx.auditLog.create({ data: { organisationId, actorUserId: userId, entityType: 'ApprovalRequest', entityId: row.id, action: 'TASK_SUBMITTED', after: { taskId, projectId: located.productId, ...(submittedDocumentId?{submittedDocumentId}:{}) } } });
      await tx.notification.create({ data: {
        organisationId, userId: project.projectManagerId, type: 'TASK_REVIEW_REQUESTED',
        title: 'Task completion awaiting your review', body: task.title, entityType: 'ActionItem', entityId: taskId,
      } });
      return { submitted: true, reviewId: row.id, status: row.status };
    });
  }

  @Post('action-items/:taskId/complete-my-work')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE_SIZE, files: 1, fields: 2 } }))
  async completeMyWork(@Req() req: AuthenticatedRequest, @Param('taskId') taskId: string, @Body() body: unknown, @UploadedFile() upload?: DocumentFile) {
    assertCanWrite(req);
    const { organisationId, userId, businessRole } = req.organisationMembership!;
    if (businessRole !== 'PROJECT_MANAGER') throw new ForbiddenException('Only the assigned project manager can mark their own project work complete.');
    const parsed = submitSchema.safeParse(body || {});
    if (!parsed.success || parsed.data.note.length < 3) throw new BadRequestException('Describe what you completed and provide a valid evidence link if needed.');
    const where = { id: taskId, organisationId, assigneeId: userId, visibility: 'SHARED' as const,
      product: { organisationId, projectManagerId: userId, archivedAt: null } };
    const located = await this.prisma.actionItem.findFirst({ where, select: { productId: true } });
    if (!located) throw new NotFoundException('Your assigned project task was not found.');
    return this.prisma.$transaction(async tx => {
      const { productId } = located;
      const scope = { organisationId, productId };
      await lockProductForMutation(tx, organisationId, productId);
      const task = await tx.actionItem.findFirst({ where: { ...where, productId } });
      if (!task) throw new NotFoundException('Your assigned project task was not found.');
      if (task.status !== 'IN_PROGRESS') throw new BadRequestException('Start the task or resolve its blocker before completing it.');
      if (await tx.approvalRequest.findFirst({ where: { ...scope, targetType: TASK_REVIEW, targetId: taskId, status: 'PENDING' }, select: { id: true } })) {
        throw new BadRequestException('This task already has a pending review.');
      }
      const rationale = parsed.data.evidenceUrl ? parsed.data.note + '\n\nEvidence link: ' + parsed.data.evidenceUrl : parsed.data.note;
      const submittedDocumentId = await this.saveEvidenceFile(tx, scope, userId, taskId, task.title, upload);
      const completed = await tx.actionItem.update({ where: { id: taskId }, data: { status: 'DONE' } });
      const review = await tx.approvalRequest.create({ data: {
        ...scope, targetType: TASK_REVIEW, targetId: taskId, title: task.title, rationale,
        requesterUserId: userId, status: 'APPROVED', approverUserId: null, decisionNote: 'Completed by the project manager', decidedAt: new Date(), submittedDocumentId,
      }, select: { id: true } });
      await tx.auditLog.create({ data: { organisationId, actorUserId: userId, entityType: 'ActionItem', entityId: taskId,
        action: 'MANAGER_WORK_COMPLETED', after: { taskId, productId, status: 'DONE', reviewId: review.id } } });
      const releaseDrafts = await createReleasesForCompletedRequirements(tx, { ...scope, userId },
        isCompletionTransition(task, completed) ? [completed.requirementId!] : []);
      return { completed: true, taskId, releaseDrafts };
    });
  }

  @Patch('action-items/:taskId/review')
  async decide(@Req() req: AuthenticatedRequest, @Param('taskId') taskId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const parsed = decisionSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const { organisationId, userId } = req.organisationMembership!;
    const located = await this.prisma.actionItem.findFirst({ where: { id: taskId, organisationId, visibility: 'SHARED' }, select: { productId: true } });
    if (!located) throw new NotFoundException('Shared task not found.');
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, organisationId, located.productId);
      const project = await tx.product.findFirst({ where: { id: located.productId, organisationId, archivedAt: null }, select: { projectManagerId: true } });
      if (project?.projectManagerId !== userId) throw new ForbiddenException('Only this project manager can review task completion.');
      const membership = await tx.membership.findUnique({ where: { organisationId_userId: { organisationId, userId } }, select: { businessRole: true } });
      if (membership?.businessRole !== 'PROJECT_MANAGER') throw new ForbiddenException('Project manager designation is required.');
      const task = await tx.actionItem.findFirst({ where: { id: taskId, productId: located.productId, organisationId, visibility: 'SHARED' } });
      if (!task) throw new NotFoundException('Task not found.');
      const pending = await tx.approvalRequest.findFirst({ where: { organisationId, productId: located.productId, targetType: TASK_REVIEW, targetId: taskId, approverUserId: userId, status: 'PENDING' } });
      if (!pending) throw new BadRequestException('No task completion is awaiting your review.');
      if (task.assigneeId !== pending.requesterUserId) throw new BadRequestException('The task was reassigned after submission. Ask its current assignee to submit fresh evidence.');
      if (pending.requesterUserId === userId) throw new ForbiddenException('You cannot approve your own submitted task.');
      const approved = parsed.data.decision === 'APPROVED';
      if (approved && task.status === 'DONE') throw new BadRequestException('Task is already marked done.');
      const review = await tx.approvalRequest.update({ where: { id: pending.id }, data: {
        status: approved ? 'APPROVED' : 'REJECTED', decisionNote: parsed.data.note, decidedAt: new Date(),
      } });
      let releaseDrafts: { id: string; version: string }[] = [];
      if (approved) {
        const completed = await tx.actionItem.update({ where: { id: taskId }, data: { status: 'DONE' } });
        releaseDrafts = await createReleasesForCompletedRequirements(tx, { organisationId, productId: located.productId, userId }, isCompletionTransition(task, completed) ? [completed.requirementId!] : []);
      } else if (task.status === 'BLOCKED') {
        // Keep a blocked task blocked; the manager's return comment is still recorded below.
      } else if (task.status !== 'IN_PROGRESS') {
        await tx.actionItem.update({ where: { id: taskId }, data: { status: 'IN_PROGRESS' } });
      }
      await tx.auditLog.create({ data: { organisationId, actorUserId: userId, entityType: 'ApprovalRequest', entityId: pending.id, action: approved ? 'TASK_APPROVED' : 'TASK_RETURNED', before: pending as unknown as Prisma.InputJsonValue, after: review as unknown as Prisma.InputJsonValue } });
      if (!approved) await tx.actionItemComment.create({ data: {
        organisationId, actionItemId: taskId, authorId: userId, kind: 'REVIEW_FEEDBACK', body: parsed.data.note,
      } });
      if (pending.requesterUserId) await tx.notification.create({ data: {
        organisationId, userId: pending.requesterUserId,
        type: approved ? 'TASK_REVIEW_APPROVED' : 'TASK_REVIEW_RETURNED',
        title: approved ? 'Task completion approved' : 'Task returned for changes',
        body: parsed.data.note, entityType: 'ActionItem', entityId: taskId,
      } });
      return { decision: parsed.data.decision, taskId, reviewId: review.id, releaseDrafts };
    });
  }

  private async saveEvidenceFile(tx: Prisma.TransactionClient, scope: { organisationId: string; productId: string }, userId: string, taskId: string, title: string, upload?: DocumentFile) {
    if (!upload) return undefined;
    const file = fileData(upload);
    const existing = await tx.projectDocument.findFirst({where:{...scope,fileHash:file.fileHash},select:{id:true}});
    if (existing) return existing.id;
    const document = await tx.projectDocument.create({data:{...scope,...file,uploadedById:userId,
      title:('Task evidence: '+title).slice(0,180),documentType:'OTHER'},select:{id:true}});
    await tx.auditLog.create({data:{organisationId:scope.organisationId,actorUserId:userId,entityType:'ProjectDocument',entityId:document.id,
      action:'UPLOADED',after:{projectId:scope.productId,taskId,fileName:file.fileName,version:1}}});
    return document.id;
  }

}
