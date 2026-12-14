import { attachSupportingMaterials } from '../project-documents/supporting-materials';
import { canReadProjectDocuments } from '../project-documents/project-document-access';
import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Header, NotFoundException, Param, Patch, Post, Query, Req, StreamableFile, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { assertCanWrite, canWriteWorkspace } from '../auth/roles';
import { createActionItemSchema, updateActionItemSchema } from './action-items.schemas';
import { needsStaffResume, STAFF_WORK_STARTED } from './staff-review-progress';
import { numberTaskReviews } from './task-versions';
import { buildActionItemActivity } from './action-item-activity';
import { createReleasesForCompletedRequirements, isCompletionTransition, lockProductForMutation } from '../releases/release-completion';
import { assertActionReleaseScopeChange } from '../releases/release-work';
import { assertTaskDependency, TASK_DEPENDENCY_PRIVACY_MESSAGE } from './task-dependency';
import { BLOCKER_TRANSITION_MESSAGE, latestBlockerEvent, needsBlockerResolution, taskBlockerState } from './task-blocker';
function parse(schema: any, value: unknown) { const p = schema.safeParse(value); if (!p.success) throw new BadRequestException(p.error.flatten()); return p.data; }
@Controller()
@UseGuards(OrganisationGuard)
export class ActionItemsController {
  constructor(private readonly prisma: PrismaService) {}
  @Get('products/:productId/action-items') async list(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Query('status') status?: string, @Query('priority') priority?: string) {
    const org = req.organisationMembership!.organisationId; await this.assertProduct(productId, org);
    if (status && !['TODO','IN_PROGRESS','BLOCKED','DONE'].includes(status)) throw new BadRequestException('Invalid action item status.');
    if (priority && !['LOW','MEDIUM','HIGH','URGENT'].includes(priority)) throw new BadRequestException('Invalid action item priority.');
    const rows = await this.prisma.actionItem.findMany({ where: { organisationId: org, productId, OR: [{ visibility: 'SHARED' }, { createdById: req.organisationMembership!.userId }], ...(status ? { status: status as any } : {}), ...(priority ? { priority: priority as any } : {}) }, include: { assignee: { select: { id: true, name: true, email: true } }, feedback: { select: { id: true, text: true } }, requirement: { select: { id: true, title: true } }, release: { select: { id: true, version: true } }, initiative: { select: { id: true, name: true } } }, orderBy: [{ createdAt: 'desc' }] }); const rank: Record<string, number> = { URGENT: 4, HIGH: 3, MEDIUM: 2, LOW: 1 }; return rows.sort((a, b) => rank[b.priority] - rank[a.priority] || (a.dueAt?.getTime() ?? Number.MAX_SAFE_INTEGER) - (b.dueAt?.getTime() ?? Number.MAX_SAFE_INTEGER));
  }
  @Get('products/:productId/analyst-tasks')
  @Header('Cache-Control', 'private, no-store')
  async analystTasks(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    const { organisationId, userId, businessRole } = req.organisationMembership!;
    if (businessRole !== 'BUSINESS_ANALYST') throw new ForbiddenException('This summary is for the project’s business analysts.');
    return this.prisma.$transaction(async tx => {
      const project = await tx.product.findFirst({
        where: { id: productId, organisationId, archivedAt: null },
        select: { projectManagerId: true, leadAnalystId: true, assistantAnalystId: true },
      });
      if (!project || !canReadProjectDocuments(businessRole, userId, project)) throw new NotFoundException('Project not available for analyst oversight.');
      const scope = { organisationId, productId };
      const [tasks, pending, assignments] = await Promise.all([
        tx.actionItem.findMany({ where: { ...scope, visibility: 'SHARED' }, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
          select: { id: true, title: true, status: true, assigneeId: true, assigneeLabel: true, dueAt: true,
            assignee: { select: { name: true, email: true } },
            requirement: { select: { id: true, title: true, organisationId: true, productId: true } },
            dependsOnTask: { select: { id: true, title: true, organisationId: true, productId: true, visibility: true } } },
        }),
        tx.approvalRequest.findMany({ where: { ...scope, targetType: 'TASK_COMPLETION', status: 'PENDING' }, select: { targetId: true, requesterUserId: true } }),
        tx.$queryRaw<{id:string;assignedAt:Date}[]>`
          SELECT task.id, assignment."createdAt" AS "assignedAt" FROM "ActionItem" AS task
          JOIN LATERAL (
            SELECT audit."createdAt" FROM "AuditLog" AS audit
            WHERE audit."organisationId" = task."organisationId" AND audit."entityType" = 'ActionItem' AND audit."entityId" = task.id
              AND audit.action IN ('CREATED','UPDATED','WORKBOOK_CREATED','WORKBOOK_UPDATED')
              AND audit."after"->>'assigneeId' = task."assigneeId"
              AND audit."before"->>'assigneeId' IS DISTINCT FROM task."assigneeId"
            ORDER BY audit."createdAt" DESC, audit.id DESC LIMIT 1
          ) AS assignment ON TRUE
          WHERE task."organisationId" = ${organisationId} AND task."productId" = ${productId} AND task.visibility = 'SHARED' AND task."assigneeId" IS NOT NULL
        `,
      ]);
      const awaiting = new Map(pending.map(review => [review.targetId, review.requesterUserId]));
      const assignedAt = new Map(assignments.map(row => [row.id, row.assignedAt]));
      return tasks.map(({ requirement, dependsOnTask, assignee, assigneeLabel, assigneeId, ...task }) => ({
        ...task, status: task.status !== 'DONE' && assigneeId && awaiting.get(task.id) === assigneeId ? 'IN_REVIEW' : task.status,
        assignedAt: assignedAt.get(task.id) ?? null, assignee: assignee?.name || assignee?.email || assigneeLabel || null,
        requirement: requirement?.organisationId === organisationId && requirement.productId === productId ? { id: requirement.id, title: requirement.title } : null,
        dependency: dependsOnTask?.organisationId === organisationId && dependsOnTask.productId === productId && dependsOnTask.visibility === 'SHARED' ? { id: dependsOnTask.id, title: dependsOnTask.title } : null,
      }));
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  @Post('products/:productId/action-items/bulk-update')
  async bulkUpdate(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const { organisationId: org, userId, businessRole } = req.organisationMembership!;
    const ids = (body as any)?.ids; const status = (body as any)?.status;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || ids.some((id: unknown) => typeof id !== 'string') || new Set(ids).size !== ids.length) throw new BadRequestException('Provide 1–100 unique action item IDs.');
    if (!['TODO','IN_PROGRESS','BLOCKED','DONE'].includes(status)) throw new BadRequestException('Invalid action item status.');
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, org, productId);
      const where = { id: { in: ids }, organisationId: org, productId, OR: [{ visibility: 'SHARED' as const }, { createdById: userId }] };
      const rows = await tx.actionItem.findMany({ where, select: { id: true, status: true, visibility: true, requirementId: true, assigneeId: true } });
      if (rows.length !== ids.length) throw new BadRequestException('Every action item must belong to this product and organisation.');
      if (rows.some(row => needsBlockerResolution(row, status))) throw new BadRequestException(BLOCKER_TRANSITION_MESSAGE);
      if (status !== 'DONE' && rows.some(row => row.visibility === 'SHARED' && row.status === 'DONE')) throw new BadRequestException('Completed project tasks cannot be reopened.');
      if (rows.some(row => row.visibility === 'SHARED')) {
        if (businessRole === 'BUSINESS_ANALYST') throw new ForbiddenException('The project manager controls shared task changes.');
        const project = await tx.product.findFirst({ where: { id: productId, organisationId: org }, select: { projectManagerId: true } });
        if (project?.projectManagerId) {
          if (project.projectManagerId !== userId) throw new ForbiddenException('Only the assigned project manager can bulk-update shared project tasks.');
          if (status === 'DONE' && rows.some(row => row.visibility === 'SHARED' && row.status !== 'DONE')) throw new BadRequestException('Submit shared task completion for manager review.');
          const pending = await tx.approvalRequest.findFirst({ where: { organisationId: org, productId, targetType: 'TASK_COMPLETION', targetId: { in: ids }, status: 'PENDING' }, select: { id: true } });
          if (pending) throw new BadRequestException('Complete the pending task review before changing its status.');
        }
      }
      await tx.actionItem.updateMany({ where, data: { status } });
      await tx.auditLog.create({ data: { organisationId: org, actorUserId: userId, entityType: 'ActionItem', entityId: productId, action: 'BULK_STATUS_UPDATED', after: { ids, status } as Prisma.InputJsonValue } });
      const completed = rows.filter(row => isCompletionTransition(row, { ...row, status })).map(row => row.requirementId!);
      const releaseDrafts = await createReleasesForCompletedRequirements(tx, { organisationId: org, productId, userId }, completed);
      return { updated: rows.length, status, releaseDrafts };
    });
  }

  @Post('products/:productId/action-items')
  async create(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const { organisationId: org, userId, businessRole } = req.organisationMembership!;
    const d = parse(createActionItemSchema, body);
    if (businessRole==='BUSINESS_ANALYST' && d.visibility==='SHARED' && (d.assigneeId || d.assigneeLabel || (d.status && d.status!=='TODO'))) throw new ForbiddenException('Business analysts can propose an unassigned task; the project lead assigns and manages it.');
    this.assertTaskDates(d); this.assertVisibility(d, userId);
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, org, productId);
      const project = await tx.product.findFirst({ where: { id: productId, organisationId: org }, select: { projectManagerId: true } });
      if (project?.projectManagerId && d.visibility === 'SHARED') {
        if (d.status === 'DONE') throw new BadRequestException('Submit shared task completion for manager review.');
        if (d.assigneeId && project.projectManagerId !== userId) throw new ForbiddenException('Only this project manager may assign shared staff tasks.');
      }
      await this.assertLinks(d, productId, org, tx);
      if (d.dependsOnTaskId) await assertTaskDependency(tx, { organisationId: org, productId }, d);
      await assertActionReleaseScopeChange(tx, { organisationId: org, productId }, null, d);
      const created = await tx.actionItem.create({ data: {
        organisationId: org, productId, title: d.title, description: d.description ?? '', status: d.status,
        priority: d.priority, visibility: d.visibility, startAt: d.startAt ? new Date(d.startAt) : null,
        followUpAt: d.followUpAt ? new Date(d.followUpAt) : null, assigneeId: d.assigneeId, assigneeLabel: d.assigneeLabel,
        dueAt: d.dueAt ? new Date(d.dueAt) : null, feedbackId: d.feedbackId, requirementId: d.requirementId,
        releaseId: d.releaseId, initiativeId: d.initiativeId, dependsOnTaskId: d.dependsOnTaskId, createdById: userId,
      }, include: { assignee: { select: { id: true, name: true, email: true } } } });
      await attachSupportingMaterials(tx, { organisationId:org, productId, userId, businessRole }, { actionItemId:created.id }, d.supportingMaterials);
      await tx.auditLog.create({ data: { organisationId: org, actorUserId: userId, entityType: 'ActionItem', entityId: created.id, action: 'CREATED', after: created as unknown as Prisma.InputJsonValue } });
      if (created.visibility === 'SHARED' && created.assigneeId && created.assigneeId !== userId) {
        await tx.notification.create({ data: { organisationId: org, userId: created.assigneeId, type: 'ACTION_ASSIGNED', title: 'You have a new action item', body: created.title, entityType: 'ActionItem', entityId: created.id } });
      }
      const releaseDrafts = await createReleasesForCompletedRequirements(tx, { organisationId: org, productId, userId }, isCompletionTransition(null, created) ? [created.requirementId!] : []);
      return { ...created, releaseDrafts };
    });
  }

  @Get('staff/work-done')
  @Header('Cache-Control', 'private, no-store')
  async staffHistory(@Req() req:AuthenticatedRequest,@Query('page') rawPage?:string){
    const { organisationId,userId,businessRole }=req.organisationMembership!;
    if(businessRole!=='STAFF')throw new ForbiddenException('This is the assigned staff task history.');
    const page=Math.max(1,Math.min(10000,Number.parseInt(rawPage||'1',10)||1)),size=20;
    const where={organisationId,assigneeId:userId,visibility:'SHARED' as const,status:'DONE' as const,product:{organisationId}};
    const [total,rows]=await this.prisma.$transaction([
      this.prisma.actionItem.count({where}),
      this.prisma.actionItem.findMany({where,skip:(page-1)*size,take:size,orderBy:[{updatedAt:'desc'},{id:'desc'}],
        select:{id:true,title:true,productId:true,product:{select:{name:true}}}}),
    ],{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
    return {total,rows:rows.map(({product,...task})=>({...task,projectName:product.name})),hasMore:page*size<total};
  }

  @Get('action-items/:actionItemId/submission-file/:reviewId')
  @Header('Cache-Control', 'private, no-store')
  async staffSubmissionFile(@Req() req:AuthenticatedRequest,@Param('actionItemId') id:string,@Param('reviewId') reviewId:string){
    const {organisationId,userId}=req.organisationMembership!;
    const file=await this.prisma.$transaction(async tx=>{
      const task=await tx.actionItem.findFirst({where:{id,organisationId,assigneeId:userId,visibility:'SHARED',product:{organisationId},OR:[{status:'DONE'},{product:{archivedAt:null}}]},select:{productId:true}});
      if(!task)return null;
      const review=await tx.approvalRequest.findFirst({where:{id:reviewId,organisationId,productId:task.productId,targetType:'TASK_COMPLETION',targetId:id,requesterUserId:userId,
        submittedDocument:{organisationId,productId:task.productId}},select:{submittedDocument:{select:{fileName:true,fileContent:true}}}});
      return review?.submittedDocument??null;
    },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
    if(!file)throw new NotFoundException('Submission file not found.');
    const name=encodeURIComponent(file.fileName.replace(/[\r\n"'\\]/g,'_'));
    return new StreamableFile(Buffer.from(file.fileContent),{type:'application/octet-stream',disposition:`attachment; filename*=UTF-8''${name}`});
  }

  @Get('action-items/:actionItemId/assigned-detail')
  @Header('Cache-Control', 'private, no-store')
  async assignedDetail(@Req() req: AuthenticatedRequest, @Param('actionItemId') id: string) {
    const { organisationId, userId, businessRole } = req.organisationMembership!;
    return this.prisma.$transaction(async tx => {
      const task = await tx.actionItem.findFirst({
        where: { id, organisationId, assigneeId: userId, visibility: 'SHARED', product: { organisationId }, OR: [{status:'DONE'},{product:{archivedAt:null}}] },
        select: { id: true, title: true, status: true, priority: true, description: true, dueAt: true, productId: true,
          product: { select: { name: true, projectManagerId: true } },
          requirement: { select: { title: true, problem: true, userStory: true, acceptance: true, organisationId: true, productId: true } } },
      });
      if (!task) throw new NotFoundException('Assigned task not found.');
      const scope = { organisationId, productId: task.productId, targetType: 'TASK_COMPLETION' as const, targetId: id };
      const attempts = await tx.approvalRequest.findMany({
        where: scope, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, status: true },
      });
      const ownReviews = await tx.approvalRequest.findMany({
        where: { ...scope, requesterUserId: userId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, status: true, rationale: true, decisionNote: true, approverUserId: true, createdAt: true, decidedAt: true, submittedDocument:{select:{id:true,fileName:true}} },
      });
      const review = ownReviews[0] ?? null;
      const versions = numberTaskReviews(attempts);
      const versionHistory = ownReviews.map(row => ({ ...row, version: versions.byReviewId.get(row.id)! }));
      const events = await tx.auditLog.findMany({where:{organisationId,entityType:'ActionItem',entityId:id,action:{in:['CREATED','UPDATED','WORKBOOK_CREATED','WORKBOOK_UPDATED']}},
        select:{before:true,after:true,createdAt:true},orderBy:[{createdAt:'desc'},{id:'desc'}]});
      const assigneeAt=(value:Prisma.JsonValue|null)=>value&&typeof value==='object'&&!Array.isArray(value)?value.assigneeId:undefined;
      const assignedAt=events.find(event=>assigneeAt(event.after)===userId&&assigneeAt(event.before)!==userId)?.createdAt??null;
      const { product, requirement, ...details } = task;
      const allowedRequirement = requirement?.organisationId === organisationId && requirement.productId === task.productId
        ? { title: requirement.title, problem: requirement.problem, userStory: requirement.userStory, acceptance: requirement.acceptance } : null;
      return { ...details, assignedAt, projectName: product.name, hasReviewer: !!product.projectManagerId && product.projectManagerId !== userId,
        managerOwnWork: businessRole === 'PROJECT_MANAGER' && product.projectManagerId === userId,
        requirement: allowedRequirement, blocker: taskBlockerState(task.status, await latestBlockerEvent(tx, organisationId, id, task.status)), review, taskVersion: versions.current, versionHistory, needsResume: await needsStaffResume(tx, { organisationId, productId: task.productId, userId }, id, review) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  @Get('action-items/:actionItemId/manager-detail')
  @Header('Cache-Control', 'private, no-store')
  async managerDetail(@Req() req: AuthenticatedRequest, @Param('actionItemId') id: string) {
    const { organisationId, userId, businessRole } = req.organisationMembership!;
    if (!['PROJECT_MANAGER','BUSINESS_ANALYST'].includes(businessRole || '')) throw new ForbiddenException('Task review details are restricted to the project manager and business analysts.');
    return this.prisma.$transaction(async tx => {
      const task = await tx.actionItem.findFirst({
        where: { id, organisationId, visibility: 'SHARED', product: { organisationId, archivedAt: null, ...(businessRole === 'PROJECT_MANAGER' ? { projectManagerId: userId } : { OR: [{ leadAnalystId: null }, { leadAnalystId: userId }, { assistantAnalystId: userId }] }) } },
        select: { title: true, status: true, description: true, productId: true, assigneeId: true, assigneeLabel: true,
          assignee: { select: { name: true, email: true } },
          feedback: { select: { id:true, text:true, organisationId:true, productId:true } },
          requirement: { select: { title: true, problem: true, userStory: true, acceptance: true, organisationId: true, productId: true } } },
      });
      if (!task) throw new NotFoundException('Project task not found.');
      const scope = { organisationId, productId: task.productId };
      const [audits, reviews, comments] = await Promise.all([
        tx.auditLog.findMany({ where: { organisationId, entityType: 'ActionItem', entityId: id, action: { in: ['CREATED','UPDATED','WORKBOOK_CREATED','WORKBOOK_UPDATED'] } },
          select: { before: true, after: true, createdAt: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
        tx.approvalRequest.findMany({ where: { ...scope, targetType: 'TASK_COMPLETION', targetId: id }, orderBy: [{createdAt:'asc'},{id:'asc'}],
          select: { id:true, status:true, rationale:true, createdAt:true, decidedAt:true, decisionNote:true, approverUserId:true, submittedDocument:{select:{id:true,fileName:true}} } }),
        tx.actionItemComment.findMany({ where: { organisationId, actionItemId: id }, orderBy: [{ createdAt:'desc' },{id:'desc'}],
          select: { id:true, body:true, createdAt:true, occurredAt:true, sourceAuthor:true, author:{select:{name:true,email:true}} } }),
      ]);
      const assigneeAt = (value: Prisma.JsonValue | null) => value && typeof value === 'object' && !Array.isArray(value) ? value.assigneeId : undefined;
      const assignment = task.assigneeId ? audits.find(event => assigneeAt(event.after) === task.assigneeId && assigneeAt(event.before) !== task.assigneeId) : undefined;
      const versions = numberTaskReviews(reviews);
      const reqt = task.requirement;
      return { title:task.title, productId:task.productId, status:task.status, description:task.description,
        blocker: taskBlockerState(task.status, await latestBlockerEvent(tx, organisationId, id, task.status)),
        canClearBlocker: businessRole === 'PROJECT_MANAGER' && canWriteWorkspace(req.organisationMembership!.role),
        source: task.feedback?.organisationId===organisationId && task.feedback.productId===task.productId ? {id:task.feedback.id,text:task.feedback.text} : null,
        assignee:task.assignee?.name || task.assignee?.email || task.assigneeLabel || null, assignedAt:assignment?.createdAt ?? null,
        taskVersion:versions.current, reviews:reviews.map(review => ({ ...review, version:versions.byReviewId.get(review.id)! })).reverse(), comments,
        requirement:reqt?.organisationId===organisationId && reqt.productId===task.productId
          ? {title:reqt.title, problem:reqt.problem, userStory:reqt.userStory, acceptance:reqt.acceptance} : null };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  @Patch('action-items/:actionItemId')
  async update(@Req() req: AuthenticatedRequest, @Param('actionItemId') id: string, @Body() body: unknown) {
    assertCanWrite(req);
    const { organisationId: org, userId, businessRole } = req.organisationMembership!;
    const d = parse(updateActionItemSchema, body);
    const staff = businessRole === 'STAFF';
    if (staff && (Object.keys(d).length !== 1 || !['TODO', 'IN_PROGRESS'].includes(d.status))) {
      throw new ForbiddenException('Staff can update assigned progress, report blockers, or submit the task for review.');
    }
    const where: Prisma.ActionItemWhereInput = { id, organisationId: org, ...(staff
      ? { assigneeId: userId, visibility: 'SHARED', product: { organisationId: org, archivedAt: null } }
      : { OR: [{ visibility: 'SHARED' }, { createdById: userId }] }) };
    const located = await this.prisma.actionItem.findFirst({ where, select: { productId: true } });
    if (!located) throw new NotFoundException('Action item not found.');
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, org, located.productId);
      // Reread after taking the lock: another member may have changed status, links or visibility.
      const before = await tx.actionItem.findFirst({ where });
      if (!before) throw new NotFoundException('Action item not found.');
      if (needsBlockerResolution(before, d.status, d.visibility, d.assigneeId)) throw new BadRequestException(BLOCKER_TRANSITION_MESSAGE);
      if (before.visibility === 'SHARED' && before.status === 'DONE' && d.status && d.status !== 'DONE') throw new ForbiddenException('Completed project tasks cannot be reopened.');
      if (before.visibility === 'SHARED' && before.status === 'DONE' && d.assigneeId !== undefined && d.assigneeId !== before.assigneeId) throw new ForbiddenException('Completed project tasks cannot be reassigned.');
      if (businessRole==='BUSINESS_ANALYST' && (before.visibility==='SHARED' || d.visibility==='SHARED')
        && !(before.visibility==='SHARED' && before.assigneeId===userId && Object.keys(d).length===1 && d.status==='IN_PROGRESS')) {
        throw new ForbiddenException('The project manager controls shared task changes. Open work assigned to you from My Work.');
      }
      const project = await tx.product.findFirst({ where: { id: before.productId, organisationId: org }, select: { projectManagerId: true } });
      if (project?.projectManagerId && (before.visibility === 'SHARED' || d.visibility === 'SHARED')) {
        const pending = await tx.approvalRequest.findFirst({ where: { organisationId: org, productId: before.productId, targetType: 'TASK_COMPLETION', targetId: id, status: 'PENDING' }, select: { id: true } });
        if (pending) throw new BadRequestException('This task is awaiting manager review. Return it before editing.');
        if (d.status === 'DONE' && before.status !== 'DONE') throw new BadRequestException('Submit shared task completion for manager review.');
        if (project.projectManagerId !== userId) {
          if (before.assigneeId !== userId) throw new ForbiddenException('Only assigned staff can update progress on a managed task.');
          if (Object.keys(d).some(field => !['status','followUpAt'].includes(field))) throw new ForbiddenException('Only the project manager can change task details, assignment or links.');
        }
      }
      const next = { ...before, ...d };
      const scope = { organisationId: org, productId: before.productId };
      if (d.dependsOnTaskId) await assertTaskDependency(tx, scope, next, id);
      if (before.visibility === 'SHARED' && next.visibility === 'PRIVATE') {
        const dependent = next.dependsOnTaskId || await tx.actionItem.findFirst({
          where: { ...scope, dependsOnTaskId: id }, select: { id: true },
        });
        if (dependent) throw new BadRequestException(TASK_DEPENDENCY_PRIVACY_MESSAGE);
      }
      await this.assertLinks(next, before.productId, org, tx, before.requirementId);
      this.assertTaskDates({ ...before, ...d }); this.assertVisibility({ ...before, ...d }, userId, before);
      await assertActionReleaseScopeChange(tx, { organisationId: org, productId: before.productId }, before, { ...before, ...d });
      const result = await tx.actionItem.update({ where: { id }, data: {
        ...d, startAt: d.startAt === undefined ? undefined : d.startAt ? new Date(d.startAt) : null,
        followUpAt: d.followUpAt === undefined ? undefined : d.followUpAt ? new Date(d.followUpAt) : null,
        dueAt: d.dueAt === undefined ? undefined : d.dueAt ? new Date(d.dueAt) : null,
      }, include: { assignee: { select: { id: true, name: true, email: true } } } });
      await tx.auditLog.create({ data: { organisationId: org, actorUserId: userId, entityType: 'ActionItem', entityId: id, action: before.visibility === 'SHARED' && before.assigneeId === userId && d.status === 'IN_PROGRESS' ? STAFF_WORK_STARTED : 'UPDATED', before: before as unknown as Prisma.InputJsonValue, after: result as unknown as Prisma.InputJsonValue } });
      if (result.visibility === 'SHARED' && d.assigneeId && d.assigneeId !== before.assigneeId && d.assigneeId !== userId) {
        await tx.notification.create({ data: { organisationId: org, userId: d.assigneeId, type: 'ACTION_ASSIGNED', title: 'An action item was assigned to you', body: result.title, entityType: 'ActionItem', entityId: id } });
      }
      const releaseDrafts = await createReleasesForCompletedRequirements(tx, { organisationId: org, productId: before.productId, userId }, isCompletionTransition(before, result) ? [result.requirementId!] : []);
      return staff ? { id: result.id, status: result.status } : { ...result, releaseDrafts };
    });
  }
  @Get('action-items/:actionItemId/comments') async listComments(@Req() req: AuthenticatedRequest, @Param('actionItemId') id: string) { const org = req.organisationMembership!.organisationId; const item = await this.prisma.actionItem.findFirst({ where: { id, organisationId: org, OR: [{ visibility: 'SHARED' }, { createdById: req.organisationMembership!.userId }] }, select: { id: true } }); if (!item) throw new NotFoundException('Action item not found.'); return this.prisma.actionItemComment.findMany({ where: { organisationId: org, actionItemId: id }, include: { author: { select: { id: true, name: true, email: true } } }, orderBy: { createdAt: 'asc' } }); }
  @Post('action-items/:actionItemId/comments')
  async addComment(@Req() req: AuthenticatedRequest, @Param('actionItemId') id: string, @Body() body: unknown) {
    assertCanWrite(req);
    const org = req.organisationMembership!.organisationId;
    const text = (body as any)?.body;
    if (typeof text !== 'string' || !text.trim() || text.trim().length > 5000) {
      throw new BadRequestException('Comment must contain 1-5000 characters.');
    }

    return this.prisma.$transaction(async tx => {
      const item = await tx.actionItem.findFirst({
        where: {
          id,
          organisationId: org,
          OR: [{ visibility: 'SHARED' }, { createdById: req.organisationMembership!.userId }],
        },
        select: { id: true },
      });
      if (!item) throw new NotFoundException('Action item not found.');

      const comment = await tx.actionItemComment.create({
        data: {
          organisationId: org,
          actionItemId: id,
          authorId: req.organisationMembership!.userId,
          body: text.trim(),
        },
        include: { author: { select: { id: true, name: true, email: true } } },
      });

      await tx.auditLog.create({
        data: {
          organisationId: org,
          actorUserId: req.organisationMembership!.userId,
          entityType: 'ActionItem',
          entityId: id,
          action: 'COMMENT_ADDED',
          after: { commentId: comment.id, body: comment.body },
        },
      });
      return comment;
    });
  }
  @Delete('action-items/:actionItemId')
  async remove(@Req() req: AuthenticatedRequest, @Param('actionItemId') id: string) {
    assertCanWrite(req);
    const { organisationId: org, userId, businessRole } = req.organisationMembership!;
    const where = { id, organisationId: org, OR: [{ visibility: 'SHARED' as const }, { createdById: userId }] };
    const located = await this.prisma.actionItem.findFirst({ where, select: { productId: true } });
    if (!located) throw new NotFoundException('Action item not found.');
    await this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, org, located.productId);
      const before = await tx.actionItem.findFirst({ where });
      if (!before) throw new NotFoundException('Action item not found.');
      if (before.visibility === 'SHARED') {
        if (businessRole==='BUSINESS_ANALYST') throw new ForbiddenException('Only the project manager may delete shared project tasks.');
        const project = await tx.product.findFirst({ where: { id: before.productId, organisationId: org }, select: { projectManagerId: true } });
        if (project?.projectManagerId) {
          if (project.projectManagerId !== userId) throw new ForbiddenException('Only the project manager may delete shared project tasks.');
          const pending = await tx.approvalRequest.findFirst({ where: { organisationId: org, productId: before.productId, targetType: 'TASK_COMPLETION', targetId: id, status: 'PENDING' }, select: { id: true } });
          if (pending) throw new BadRequestException('Return the pending task review before deleting this task.');
        }
      }
      await assertActionReleaseScopeChange(tx, { organisationId: org, productId: before.productId }, before, null);
      await tx.auditLog.create({ data: { organisationId: org, actorUserId: userId, entityType: 'ActionItem', entityId: id, action: 'DELETED', before: before as unknown as Prisma.InputJsonValue } });
      await tx.actionItem.delete({ where: { id } });
      // Deleting unfinished work is not a completion event.
    });
    return { deleted: true };
  }
  @Get('action-items/:actionItemId/activity')
  async activity(@Req() req: AuthenticatedRequest, @Param('actionItemId') id: string) {
    const org = req.organisationMembership!.organisationId;
    const visible = await this.prisma.actionItem.findFirst({
      where: {
        id,
        organisationId: org,
        OR: [{ visibility: 'SHARED' }, { createdById: req.organisationMembership!.userId }],
      },
      select: { id: true },
    });
    if (!visible) throw new NotFoundException('Action item not found.');

    const [audits, comments] = await Promise.all([
      this.prisma.auditLog.findMany({
        where: { organisationId: org, entityType: 'ActionItem', entityId: id },
        include: { actor: { select: { id: true, name: true, email: true } } },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      this.prisma.actionItemComment.findMany({
        where: { organisationId: org, actionItemId: id },
        include: { author: { select: { id: true, name: true, email: true } } },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    return buildActionItemActivity(audits, comments);
  }
  private assertTaskDates(data: { startAt?: string | Date | null; dueAt?: string | Date | null }) {
    if (data.startAt && data.dueAt && new Date(data.startAt) > new Date(data.dueAt)) {
      throw new BadRequestException('Start date must be on or before the due date.');
    }
  }
  private assertVisibility(data: { visibility?: string; assigneeId?: string | null }, userId: string, before?: { createdById: string; visibility: string; assigneeId: string | null }) {
    const visibility = data.visibility ?? 'PRIVATE';
    if (visibility === 'PRIVATE' && data.assigneeId && data.assigneeId !== (before?.createdById ?? userId)) {
      // Legacy private assignments can still be edited; new assignments require explicit sharing.
      if (!before || data.assigneeId !== before.assigneeId || before.visibility !== 'PRIVATE') {
        throw new BadRequestException('Choose Shared to assign a task to another member.');
      }
    }
    if (visibility === 'PRIVATE' && before?.visibility === 'SHARED' && before.createdById !== userId) {
      throw new BadRequestException('Only the task creator can make a shared task private.');
    }
  }
  private async assertProduct(id: string, org: string) { const p = await this.prisma.product.findFirst({ where: { id, organisationId: org }, select: { id: true } }); if (!p) throw new NotFoundException('Product not found.'); }
  private async assertLinks(d: any, productId: string, org: string, db: Prisma.TransactionClient = this.prisma, currentRequirementId?: string | null) {
    if (d.assigneeId) { const m = await db.membership.findUnique({ where: { organisationId_userId: { organisationId: org, userId: d.assigneeId } }, select: { id: true } }); if (!m) throw new BadRequestException('Assignee must be a member of this organisation.'); }
    for (const [field, model] of [['feedbackId','feedback'],['requirementId','requirement'],['releaseId','release'],['initiativeId','initiative']] as const) { const id = d[field]; if (!id) continue; const newRequirementLink=field==='requirementId'&&id!==currentRequirementId; const row = await (db as any)[model].findFirst({ where: { id, productId, organisationId: org, ...(newRequirementLink?{retiredAt:null}:{}) }, select: { id: true } }); if (!row) throw new BadRequestException(`${field} must belong to the same product and organisation.`); }
  }
}
