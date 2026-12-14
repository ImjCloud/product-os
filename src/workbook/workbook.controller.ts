import { BLOCKER_TRANSITION_MESSAGE, needsBlockerResolution } from '../action-items/task-blocker';
import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException,
  Param, Post, Req, StreamableFile, UploadedFile, UseFilters, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { assertCanWrite } from '../auth/roles';
import { PrismaService } from '../database/prisma.service';
import { TASK_DEPENDENCY_PRIVACY_MESSAGE } from '../action-items/task-dependency';
import { visibleActionItemFilter } from '../action-items/action-item-access';
import { createReleasesForCompletedRequirements, isCompletionTransition, lockProductForMutation } from '../releases/release-completion';
import { changedActionReleaseMembership, CLOSED_RELEASE_WORK_MESSAGE, findClosedWorkReleases } from '../releases/release-work';
import { UploadExceptionFilter } from '../shared/upload-exception.filter';
import { MAX_FILE_BYTES, MAX_WORKBOOK_ROWS, ParsedWorkbook, parseWorkbook, writeWorkbook } from './workbook-file';
import { buildWorkbookPlan, dateOnly, recordReference, summarisePlan, WorkbookPlan, WorkbookScope, WorkbookSnapshot } from './workbook-plan';

type Db = Prisma.TransactionClient;
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const asJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const upload = FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 1, parts: 3, fieldSize: 128 } });

@Controller('products/:productId/workbook')
@UseGuards(OrganisationGuard)
@UseFilters(UploadExceptionFilter)
export class WorkbookController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('template')
  async template(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    const scope = this.scope(req, productId);
    await this.product(this.prisma, scope);
    return this.download(await writeWorkbook(), 'Product-OS-Requirements-and-Actions.xlsx');
  }

  @Get('export')
  async exportWorkbook(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    const scope = this.scope(req, productId);
    const where = { organisationId: scope.organisationId, productId };
    const take = MAX_WORKBOOK_ROWS + 1;
    const { requirements, actions, requirementComments, actionComments } = await this.prisma.$transaction(async tx => {
      await this.product(tx, scope);
      const [requirements, actions] = await Promise.all([
        tx.requirement.findMany({ where, orderBy: { id: 'asc' }, take }),
        tx.actionItem.findMany({ where: { ...where, ...visibleActionItemFilter(scope.userId) }, include: { assignee: { select: { email: true } } }, orderBy: { id: 'asc' }, take }),
      ]);
      const [requirementComments, actionComments] = await Promise.all([
        tx.requirementComment.findMany({ where: { organisationId: scope.organisationId, requirementId: { in: requirements.map(r => r.id) } }, orderBy: { id: 'asc' }, take }),
        tx.actionItemComment.findMany({ where: { organisationId: scope.organisationId, actionItemId: { in: actions.map(a => a.id) } }, orderBy: { id: 'asc' }, take }),
      ]);
      return { requirements, actions, requirementComments, actionComments };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15000 });
    if (requirements.length + actions.length + requirementComments.length + actionComments.length > MAX_WORKBOOK_ROWS) {
      throw new BadRequestException(`This product exceeds the ${MAX_WORKBOOK_ROWS}-row workbook limit. No partial export was produced.`);
    }
    const requirementRefs = new Map(requirements.map(r => [r.id, recordReference(r, 'REQ')]));
    const actionRefs = new Map(actions.map(a => [a.id, recordReference(a, 'TASK')]));
    if (actions.some(a => a.requirementId && !requirementRefs.has(a.requirementId))) {
      throw new ConflictException('A task has an unavailable requirement link. Resolve the link before exporting.');
    }
    const comment = (c: (typeof requirementComments)[number], type: string, reference: string) => ({
      Reference: recordReference(c, 'COMMENT'), 'Record type': type, 'Record reference': reference,
      Type: c.kind, Comment: c.body, 'Provided by': c.sourceAuthor, 'Comment date': dateOnly(c.occurredAt), 'Record ID': c.id,
    });
    const data = {
      Requirements: requirements.map(r => ({
        Reference: recordReference(r, 'REQ'), Title: r.title, Problem: r.problem, 'User story': r.userStory,
        'Acceptance criteria': r.acceptance, Owner: r.owner, Priority: r.priority, Status: r.status,
        'Due date': dateOnly(r.dueAt), 'Initiative ID': r.initiativeId, Reach: r.reach, Impact: r.impact,
        Confidence: r.confidence, Effort: r.effort, 'Record ID': r.id, 'Updated at': r.updatedAt.toISOString(),
      })),
      'Action Points': actions.map(a => ({
        Reference: recordReference(a, 'TASK'), 'Requirement reference': a.requirementId ? requirementRefs.get(a.requirementId) || '' : '',
        Title: a.title, Description: a.description, 'Owner email': a.assignee?.email || '', Priority: a.priority,
        Status: a.status, Visibility: a.visibility, 'Start date': dateOnly(a.startAt), 'Due date': dateOnly(a.dueAt),
        'Follow-up date': dateOnly(a.followUpAt), 'Initiative ID': a.initiativeId, 'Record ID': a.id, 'Updated at': a.updatedAt.toISOString(),
      })),
      'Comments & Feedback': [
        ...requirementComments.map(c => comment(c, 'REQUIREMENT', requirementRefs.get(c.requirementId)!)),
        ...actionComments.map(c => comment({ ...c, requirementId: '' }, 'ACTION_POINT', actionRefs.get(c.actionItemId)!)),
      ],
    };
    return this.download(await writeWorkbook(data), 'Product-OS-Requirements-and-Actions-Export.xlsx');
  }

  @Post('preview')
  @UseInterceptors(upload)
  async preview(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @UploadedFile() file: { buffer: Buffer; originalname: string }, @Body() fields: Record<string, unknown> = {}) {
    assertCanWrite(req);
    if (Object.keys(fields || {}).length) throw new BadRequestException('Preview accepts only the workbook file.');
    const scope = this.scope(req, productId);
    await this.product(this.prisma, scope);
    const { parsed, fingerprint } = await this.read(file);
    const imported = await this.previous(this.prisma, scope, fingerprint);
    if (imported) return { alreadyImported: true, fingerprint, previewHash: '', counts: imported.counts, rows: [], issues: [] };
    const snapshot = await this.snapshot(this.prisma, scope, parsed);
    const plan = buildWorkbookPlan(parsed, snapshot, scope);
    await this.validateTaskLinks(this.prisma, scope, plan, snapshot);
    return { alreadyImported: false, fingerprint, previewHash: this.planHash(scope, fingerprint, plan), ...summarisePlan(plan) };
  }

  @Post('commit')
  @UseInterceptors(upload)
  async commit(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @UploadedFile() file: { buffer: Buffer; originalname: string }, @Body() fields: Record<string, unknown> = {}) {
    assertCanWrite(req);
    const previewHash = fields?.previewHash;
    if (Object.keys(fields || {}).some(key => key !== 'previewHash') || typeof previewHash !== 'string' || !/^[a-f0-9]{64}$/.test(previewHash)) throw new BadRequestException('Preview this workbook before importing; keep its preview reference unchanged.');
    const scope = this.scope(req, productId);
    const { parsed, fingerprint } = await this.read(file);
    try {
      return await this.prisma.$transaction(async tx => {
        await lockProductForMutation(tx, scope.organisationId, productId);
        // Membership and archive state can change after the upload was previewed.
        const membership = await tx.membership.findUnique({ where: { organisationId_userId: { organisationId: scope.organisationId, userId: scope.userId } } });
        if (!membership) throw new ForbiddenException('You are no longer a member of this organisation.');
        assertCanWrite({ headers: {}, organisationMembership: membership });
        await this.product(tx, scope);
        const imported = await this.previous(tx, scope, fingerprint);
        if (imported) return { alreadyImported: true, counts: imported.counts, releaseDrafts: [] };
        const snapshot = await this.snapshot(tx, scope, parsed);
        const plan = buildWorkbookPlan(parsed, snapshot, scope);
        await this.validateTaskLinks(tx, scope, plan, snapshot);
        if (plan.issues.length) throw new BadRequestException({ message: 'The workbook has validation errors. Preview it again.', issues: plan.issues });
        if (this.planHash(scope, fingerprint, plan) !== previewHash) throw new ConflictException('The workbook or its linked records changed. Preview it again before importing.');
        const releaseDrafts = await this.apply(tx, scope, plan, snapshot);
        const { counts } = summarisePlan(plan);
        const batch = await tx.workbookImport.create({ data: {
          organisationId: scope.organisationId, productId, createdById: scope.userId, fingerprint, counts: asJson(counts),
        } });
        // Batch history never includes private task text, references, or IDs.
        await tx.auditLog.create({ data: {
          organisationId: scope.organisationId, actorUserId: scope.userId, entityType: 'WorkbookImport',
          entityId: batch.id, action: 'IMPORTED', after: { productId },
        } });
        return { alreadyImported: false, counts, releaseDrafts };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 10000, timeout: 60000 });
    } catch (error) {
      const conflict = error instanceof Prisma.PrismaClientKnownRequestError && (
        ['P2002', 'P2034'].includes(error.code)
        // Raw SQL guards can surface PostgreSQL transaction conflicts as P2010 instead.
        || (error.code === 'P2010' && ['40001', '40P01'].includes(String(error.meta?.code)))
      );
      if (conflict) {
        const imported = await this.previous(this.prisma, scope, fingerprint);
        if (imported) return { alreadyImported: true, counts: imported.counts, releaseDrafts: [] };
        throw new ConflictException('Another change conflicts with this import. Export or preview the current data and try again.');
      }
      throw error;
    }
  }

  private scope(req: AuthenticatedRequest, productId: string): WorkbookScope {
    return { organisationId: req.organisationMembership!.organisationId, userId: req.organisationMembership!.userId, businessRole: req.organisationMembership!.businessRole, productId };
  }
  private async product(db: Db, scope: WorkbookScope) {
    const product = await db.product.findFirst({ where: { id: scope.productId, organisationId: scope.organisationId, archivedAt: null }, select: { id: true } });
    if (!product) throw new NotFoundException('Active product not found in this organisation.');
  }
  private previous(db: Db, scope: WorkbookScope, fingerprint: string) {
    return db.workbookImport.findUnique({ where: { organisationId_productId_createdById_fingerprint: {
      organisationId: scope.organisationId, productId: scope.productId, createdById: scope.userId, fingerprint,
    } } });
  }
  private async read(file: { buffer: Buffer; originalname: string }) {
    if (!file?.buffer || !file.originalname?.toLowerCase().endsWith('.xlsx')) throw new BadRequestException('Choose an .xlsx workbook made from the template.');
    if (file.buffer.length > MAX_FILE_BYTES) throw new BadRequestException('Workbook exceeds the 5 MB upload limit.');
    try { return { parsed: await parseWorkbook(file.buffer), fingerprint: hash(file.buffer) }; }
    catch { throw new BadRequestException('The workbook could not be read safely. Save a new .xlsx copy using the template and try again.'); }
  }
  private planHash(scope: WorkbookScope, fingerprint: string, plan: WorkbookPlan) {
    return hash(JSON.stringify({ version: 1, scope, fingerprint, plan }));
  }
  private download(buffer: Buffer, filename: string) {
    return new StreamableFile(buffer, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', disposition: `attachment; filename="${filename}"` });
  }

  private async snapshot(db: Db, scope: WorkbookScope, parsed: ParsedWorkbook): Promise<WorkbookSnapshot> {
    // Query just the records referenced by this bounded workbook, not the whole organisation.
    const references = [...new Set(parsed.rows.flatMap(r => ['Reference', 'Requirement reference', 'Record reference'].map(k => String(r.values[k] || ''))).filter(Boolean))];
    const ids = [...new Set([
      ...parsed.rows.map(r => String(r.values['Record ID'] || '')).filter(Boolean),
      ...references.filter(r => /^(REQ|TASK|COMMENT)-/.test(r)).map(r => r.slice(r.indexOf('-') + 1)),
    ])];
    const scopeWhere = { organisationId: scope.organisationId, productId: scope.productId };
    const matching = { OR: [{ id: { in: ids } }, { externalRef: { in: references } }] };
    const [requirements, actionItems, members, initiatives, reserved] = await Promise.all([
      db.requirement.findMany({ where: { ...scopeWhere, ...matching }, orderBy: { id: 'asc' } }),
      db.actionItem.findMany({ where: { ...scopeWhere, AND: [matching, visibleActionItemFilter(scope.userId)] }, orderBy: { id: 'asc' } }),
      db.membership.findMany({ where: { organisationId: scope.organisationId }, select: { userId: true, user: { select: { email: true } } } }),
      db.initiative.findMany({ where: scopeWhere, select: { id: true } }),
      db.actionItem.findMany({ where: { ...scopeWhere, externalRef: { in: references } }, select: { externalRef: true } }),
    ]);
    const parentIds = [...new Set(actionItems.map(a => a.requirementId).filter((id): id is string => !!id && !requirements.some(r => r.id === id)))];
    if (parentIds.length) requirements.push(...await db.requirement.findMany({ where: { ...scopeWhere, id: { in: parentIds } }, orderBy: { id: 'asc' } }));
    const [requirementComments, actionComments] = await Promise.all([
      db.requirementComment.findMany({ where: { organisationId: scope.organisationId, requirementId: { in: requirements.map(r => r.id) }, ...matching }, orderBy: { id: 'asc' } }),
      db.actionItemComment.findMany({ where: { organisationId: scope.organisationId, actionItemId: { in: actionItems.map(a => a.id) }, ...matching }, orderBy: { id: 'asc' } }),
    ]);
    return { requirements, actionItems, members, initiatives, requirementComments, actionComments, reservedTaskRefs: reserved.map(r => r.externalRef!) };
  }

  private async validateTaskLinks(db: Db, scope: WorkbookScope, plan: WorkbookPlan, snapshot: WorkbookSnapshot) {
    for (const entry of plan.actionPoints) {
      const task = entry.before;
      if (task && needsBlockerResolution(task, entry.data.status, entry.data.visibility, entry.data.assigneeId)) {
        plan.issues.push({ sheet: entry.row.sheet, row: entry.row.row, column: 'Status', message: BLOCKER_TRANSITION_MESSAGE });
      }
    }
    const changedShared = plan.actionPoints.filter(entry => entry.operation !== 'unchanged'
      && (entry.data.visibility === 'SHARED' || entry.before?.visibility === 'SHARED'));
    if (scope.businessRole==='BUSINESS_ANALYST') for (const entry of changedShared) {
      if (entry.before?.visibility==='SHARED' || entry.data.assigneeId || entry.data.assigneeLabel || entry.data.status!=='TODO') {
        plan.issues.push({ sheet: entry.row.sheet, row: entry.row.row, column: 'Status', message: 'Business analysts can propose unassigned tasks. The project manager controls assignment and delivery status.' });
      }
    }
    if (changedShared.length) {
      const project = await db.product.findFirst({
        where: { id: scope.productId, organisationId: scope.organisationId }, select: { projectManagerId: true },
      });
      if (project?.projectManagerId) {
        const pending = await db.approvalRequest.findMany({
          where: {
            organisationId: scope.organisationId, productId: scope.productId, targetType: 'TASK_COMPLETION', status: 'PENDING',
            targetId: { in: changedShared.flatMap(entry => entry.before ? [entry.before.id] : []) },
          }, select: { targetId: true },
        });
        const awaiting = new Set(pending.map(review => review.targetId));
        for (const entry of changedShared) {
          const message =
            entry.before && awaiting.has(entry.before.id) ? 'Return the pending task review before editing.'
            : entry.data.status === 'DONE' && entry.before?.status !== 'DONE' ? 'Submit shared task completion for manager review.'
            : scope.userId !== project.projectManagerId && (entry.before || entry.data.assigneeId) ? 'Only the project manager can edit or assign shared project tasks.'
            : null;
          if (message) plan.issues.push({ sheet: entry.row.sheet, row: entry.row.row, column: 'Status', message });
        }
      }
    }
    const goingPrivate = plan.actionPoints.filter(entry => entry.before?.visibility === 'SHARED' && entry.data.visibility === 'PRIVATE');
    if (goingPrivate.length) {
      const links = await db.actionItem.findMany({
        where: { organisationId: scope.organisationId, productId: scope.productId, dependsOnTaskId: { in: goingPrivate.map(entry => entry.before!.id) } },
        select: { dependsOnTaskId: true },
      });
      const dependencies = new Set(links.map(link => link.dependsOnTaskId));
      for (const entry of goingPrivate) {
        if (!entry.before!.dependsOnTaskId && !dependencies.has(entry.before!.id)) continue;
        plan.issues.push({ sheet: entry.row.sheet, row: entry.row.row, column: 'Visibility', message: TASK_DEPENDENCY_PRIVACY_MESSAGE });
      }
    }
    const requirementReleases = new Map(snapshot.requirements.map(requirement => [requirement.id, requirement.releaseId]));
    const candidates = plan.actionPoints.filter(entry => entry.operation !== 'unchanged').map(entry => ({
      entry,
      // Workbook updates preserve direct release links. New @reference parents have no release yet.
      changed: changedActionReleaseMembership(entry.before, { ...entry.before, ...entry.data }, requirementReleases),
    }));
    const closed = await findClosedWorkReleases(db, { organisationId: scope.organisationId, productId: scope.productId }, candidates.flatMap(candidate => candidate.changed));
    for (const { entry, changed } of candidates) {
      if (!changed.some(id => closed.has(id))) continue;
      plan.issues.push({
        sheet: entry.row.sheet, row: entry.row.row,
        column: entry.before && entry.before.visibility !== entry.data.visibility ? 'Visibility' : 'Requirement reference',
        message: CLOSED_RELEASE_WORK_MESSAGE,
      });
    }
  }

  private async apply(db: Db, scope: WorkbookScope, plan: WorkbookPlan, snapshot: WorkbookSnapshot) {
    const { organisationId, productId, userId } = scope;
    const requirementIds = new Map(snapshot.requirements.map(r => [recordReference(r, 'REQ'), r.id]));
    const actionIds = new Map(snapshot.actionItems.map(r => [recordReference(r, 'TASK'), r.id]));
    const completedRequirements = new Set<string>();
    const audit = async (entityType: string, entityId: string, action: string, before: unknown, after: unknown) => db.auditLog.create({ data: {
      organisationId, actorUserId: userId, entityType, entityId, action,
      ...(before ? { before: asJson(before) } : {}), after: asJson(after),
    } });
    for (const entry of plan.requirements) {
      if (entry.operation === 'unchanged') { requirementIds.set(entry.reference, entry.before!.id); continue; }
      const result = entry.before
        ? await db.requirement.update({ where: { id: entry.before.id }, data: entry.data })
        : await db.requirement.create({ data: { ...entry.data, organisationId, productId } });
      requirementIds.set(entry.reference, result.id);
      await audit('Requirement', result.id, entry.before ? 'WORKBOOK_UPDATED' : 'WORKBOOK_CREATED', entry.before, result);
    }
    for (const entry of plan.actionPoints) {
      if (entry.operation === 'unchanged') { actionIds.set(entry.reference, entry.before!.id); continue; }
      const data = { ...entry.data, requirementId: entry.requirementReference ? requirementIds.get(entry.requirementReference)! : null };
      if (entry.before?.visibility === 'SHARED' && entry.before.status === 'DONE' && data.status !== 'DONE') throw new BadRequestException('Completed project tasks cannot be reopened by importing a workbook.');
      const result = entry.before
        ? await db.actionItem.update({ where: { id: entry.before.id }, data })
        : await db.actionItem.create({ data: { ...data, organisationId, productId, createdById: userId } });
      actionIds.set(entry.reference, result.id);
      if (isCompletionTransition(entry.before, result)) completedRequirements.add(result.requirementId!);
      await audit('ActionItem', result.id, entry.before ? 'WORKBOOK_UPDATED' : 'WORKBOOK_CREATED', entry.before, result);
      if (result.visibility === 'SHARED' && result.assigneeId && result.assigneeId !== userId && (entry.before?.assigneeId !== result.assigneeId || entry.before.visibility !== 'SHARED')) {
        await db.notification.create({ data: { organisationId, userId: result.assigneeId, type: 'ACTION_ASSIGNED', title: 'An action item was assigned to you', body: result.title, entityType: 'ActionItem', entityId: result.id } });
      }
    }
    for (const entry of plan.comments) {
      if (entry.operation === 'unchanged') continue;
      const data = { ...entry.data, organisationId, authorId: userId };
      const isRequirement = entry.recordType === 'REQUIREMENT';
      const targetId = (isRequirement ? requirementIds : actionIds).get(entry.recordReference)!;
      const result = isRequirement
        ? await db.requirementComment.create({ data: { ...data, requirementId: targetId } })
        : await db.actionItemComment.create({ data: { ...data, actionItemId: targetId } });
      await audit(isRequirement ? 'Requirement' : 'ActionItem', targetId, 'COMMENT_IMPORTED', null, { commentId: result.id, body: result.body, kind: result.kind, sourceAuthor: result.sourceAuthor, occurredAt: result.occurredAt });
    }
    // All rows are applied before evaluating completion; no draft from an intermediate batch state.
    return createReleasesForCompletedRequirements(db, scope, completedRequirements);
  }
}
