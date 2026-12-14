import { ActionItem, ActionItemComment, Requirement, RequirementComment } from '@prisma/client';
import { z } from 'zod';
import { createRequirementSchema } from '../requirements/requirements.schemas';
import { createActionItemSchema } from '../action-items/action-items.schemas';
import { ParsedWorkbook, WorkbookIssue, WorkbookRow } from './workbook-file';

export type WorkbookScope = { organisationId: string; productId: string; userId: string; businessRole?: string | null };
export type WorkbookSnapshot = {
  requirements: Requirement[];
  actionItems: ActionItem[];
  requirementComments: RequirementComment[];
  actionComments: ActionItemComment[];
  members: { userId: string; user: { email: string } }[];
  initiatives: { id: string }[];
  reservedTaskRefs: string[];
};
type Operation = 'create' | 'update' | 'unchanged';
const workbookRequirementSchema=createRequirementSchema.omit({supportingMaterials:true});
const workbookActionSchema=createActionItemSchema.omit({supportingMaterials:true});
type RequirementData = z.infer<typeof workbookRequirementSchema> & { externalRef: string | null };
type ActionData = z.infer<typeof workbookActionSchema> & { externalRef: string | null };
type RowPlan<T, B> = { row: WorkbookRow; reference: string; operation: Operation; data: T; before?: B };
type CommentData = { externalRef: string | null; body: string; kind: string; sourceAuthor: string | null; occurredAt: string | null };
export type WorkbookPlan = {
  requirements: RowPlan<RequirementData, Requirement>[];
  actionPoints: (RowPlan<ActionData, ActionItem> & { requirementReference: string })[];
  comments: (RowPlan<CommentData, RequirementComment | ActionItemComment> & { recordType: 'REQUIREMENT' | 'ACTION_POINT'; recordReference: string })[];
  issues: WorkbookIssue[];
};

export function recordReference(record: { id: string; externalRef: string | null }, prefix: 'REQ' | 'TASK' | 'COMMENT') {
  return record.externalRef || `${prefix}-${record.id}`;
}
export function dateOnly(value: Date | null | undefined) { return value?.toISOString().slice(0, 10) || ''; }
const refSchema = z.string().trim().min(1, 'Enter a unique reference.').max(100).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/, 'Use letters, numbers, dots, hyphens, colons or underscores.');
const fieldColumns: Record<string, string> = {
  title: 'Title', problem: 'Problem', userStory: 'User story', acceptance: 'Acceptance criteria',
  owner: 'Owner', priority: 'Priority', status: 'Status', dueAt: 'Due date', startAt: 'Start date',
  followUpAt: 'Follow-up date', visibility: 'Visibility', description: 'Description', assigneeId: 'Owner email',
  initiativeId: 'Initiative ID', reach: 'Reach', impact: 'Impact', confidence: 'Confidence', effort: 'Effort',
};
function equalData(data: object, before: object) {
  return Object.entries(data).every(([key, value]) => {
    const previous = (before as Record<string, unknown>)[key];
    return (previous instanceof Date ? previous.toISOString() : previous ?? null) === (value ?? null);
  });
}

/** A pure validation plan. The same plan is rebuilt inside the commit transaction. */
export function buildWorkbookPlan(parsed: ParsedWorkbook, snapshot: WorkbookSnapshot, scope: WorkbookScope): WorkbookPlan {
  const plan: WorkbookPlan = { requirements: [], actionPoints: [], comments: [], issues: [...parsed.issues] };
  const issue = (row: WorkbookRow, column: string, message: string) => plan.issues.push({ sheet: row.sheet, row: row.row, column, message });
  const text = (row: WorkbookRow, column: string) => String(row.values[column] ?? '').trim();
  const nullable = (row: WorkbookRow, column: string) => text(row, column) || null;
  const references = new Set<string>();
  const recordIds = new Set<string>();
  const requirementsByRef = new Map(snapshot.requirements.map(r => [recordReference(r, 'REQ'), r]));
  const actionsByRef = new Map(snapshot.actionItems.map(r => [recordReference(r, 'TASK'), r]));

  function reference(row: WorkbookRow) {
    const ref = text(row, 'Reference');
    const check = refSchema.safeParse(ref);
    if (!check.success) issue(row, 'Reference', check.error.issues[0].message);
    const key = row.sheet === 'Comments & Feedback'
      ? JSON.stringify([row.sheet, text(row, 'Record type'), text(row, 'Record reference'), ref])
      : JSON.stringify([row.sheet, ref]);
    if (references.has(key)) issue(row, 'Reference', 'This reference appears more than once in the sheet.');
    references.add(key);
    const id = text(row, 'Record ID');
    if (id) {
      const idKey = `${row.sheet}:${id}`;
      if (recordIds.has(idKey)) issue(row, 'Record ID', 'This record appears more than once in the sheet.');
      recordIds.add(idKey);
    }
    return ref;
  }

  function date(row: WorkbookRow, column: string, before?: Date | null) {
    if (!Object.hasOwn(row.values, column)) return before?.toISOString() || null;
    const value = text(row, column);
    if (!value) return null;
    const parsedDate = new Date(`${value}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsedDate.getTime()) || dateOnly(parsedDate) !== value) {
      issue(row, column, 'Use a real calendar date in YYYY-MM-DD format.');
      return null;
    }
    return before && dateOnly(before) === value ? before.toISOString() : parsedDate.toISOString();
  }

  function existing<T extends { id: string; updatedAt: Date; externalRef: string | null }>(row: WorkbookRow, ref: string, all: T[], byRef: Map<string, T>, prefix: 'REQ' | 'TASK') {
    const id = text(row, 'Record ID');
    const before = id ? all.find(r => r.id === id) : byRef.get(ref);
    if (id && !before) issue(row, 'Record ID', 'Record is unavailable in this product. Export current data and try again.');
    if (before && ref !== recordReference(before, prefix)) issue(row, 'Reference', 'Keep the exported reference unchanged.');
    if (id && before && text(row, 'Updated at') !== before.updatedAt.toISOString()) {
      issue(row, 'Updated at', 'This record has changed or its version is missing. Export current data before updating it.');
    }
    if (!id && text(row, 'Updated at')) issue(row, 'Record ID', 'An exported version needs its Record ID.');
    return before;
  }

  function operation(row: WorkbookRow, data: object, before?: { id: string }) : Operation {
    if (!before) return 'create';
    if (equalData(data, before)) return 'unchanged';
    if (!text(row, 'Record ID')) issue(row, 'Reference', 'This reference already exists. Export current data to update it safely.');
    return 'update';
  }

  function validate<T>(row: WorkbookRow, schema: z.ZodType<T>, data: unknown): T | undefined {
    const result = schema.safeParse(data);
    if (result.success) return result.data;
    for (const error of result.error.issues) issue(row, fieldColumns[String(error.path[0])] || String(error.path[0]), error.message);
    return undefined;
  }
  function initiative(row: WorkbookRow, before?: string | null) {
    const id = Object.hasOwn(row.values, 'Initiative ID') ? nullable(row, 'Initiative ID') : before || null;
    if (id && !snapshot.initiatives.some(i => i.id === id)) issue(row, 'Initiative ID', 'Choose an initiative in this product.');
    return id;
  }

  for (const row of parsed.rows.filter(r => r.sheet === 'Requirements')) {
    const ref = reference(row);
    const before = existing(row, ref, snapshot.requirements, requirementsByRef, 'REQ');
    const optionalText = (column: string, previous?: string | null) => Object.hasOwn(row.values, column) ? text(row, column) : previous || '';
    const number = (column: string, fallback: number) => text(row, column) === '' ? fallback : Number(text(row, column));
    const data = validate(row, workbookRequirementSchema, {
      title: text(row, 'Title'), problem: optionalText('Problem', before?.problem), userStory: optionalText('User story', before?.userStory),
      acceptance: optionalText('Acceptance criteria', before?.acceptance), owner: optionalText('Owner', before?.owner) || null,
      priority: text(row, 'Priority') || before?.priority || 'MEDIUM', status: text(row, 'Status') || before?.status || 'DISCOVERY',
      dueAt: date(row, 'Due date', before?.dueAt), initiativeId: initiative(row, before?.initiativeId),
      reach: number('Reach', before?.reach ?? 100), impact: number('Impact', before?.impact ?? 1),
      confidence: number('Confidence', before?.confidence ?? 50), effort: number('Effort', before?.effort ?? 2),
    });
    if (data) {
      const values = { ...data, externalRef: before?.externalRef === null ? null : ref };
      const action = operation(row, values, before);
      if (before?.retiredAt && action !== 'unchanged') { issue(row, 'Reference', 'This requirement is retired and cannot be updated.'); continue; }
      plan.requirements.push({ row, reference: ref, before, data: values, operation: action });
    }
  }

  for (const row of parsed.rows.filter(r => r.sheet === 'Action Points')) {
    const ref = reference(row);
    const before = existing(row, ref, snapshot.actionItems, actionsByRef, 'TASK');
    if (!before && snapshot.reservedTaskRefs.includes(ref)) issue(row, 'Reference', 'This reference is unavailable. Choose a different reference.');
    const email = Object.hasOwn(row.values, 'Owner email') ? text(row, 'Owner email').toLowerCase() : snapshot.members.find(m => m.userId === before?.assigneeId)?.user.email.toLowerCase() || '';
    const members = email ? snapshot.members.filter(m => m.user.email.toLowerCase() === email) : [];
    if (email && members.length !== 1) issue(row, 'Owner email', 'Enter the email of one current organisation member.');
    const existingParent = snapshot.requirements.find(r => r.id === before?.requirementId);
    const requirementReference = Object.hasOwn(row.values, 'Requirement reference') ? text(row, 'Requirement reference') : existingParent ? recordReference(existingParent, 'REQ') : '';
    const required = requirementsByRef.get(requirementReference);
    if (required?.retiredAt && before?.requirementId !== required.id) issue(row, 'Requirement reference', 'Do not link new work to a retired requirement.');
    const planned = plan.requirements.find(r => r.reference === requirementReference);
    if (requirementReference && !required && !planned) issue(row, 'Requirement reference', 'Requirement reference was not found in this workbook or product.');
    const data = validate(row, workbookActionSchema, {
      title: text(row, 'Title'), description: Object.hasOwn(row.values, 'Description') ? text(row, 'Description') : before?.description || '',
      priority: text(row, 'Priority') || before?.priority || 'MEDIUM', status: text(row, 'Status') || before?.status || 'TODO',
      visibility: text(row, 'Visibility') || before?.visibility || 'PRIVATE',
      assigneeId: Object.hasOwn(row.values, 'Owner email') ? members[0]?.userId || null : before?.assigneeId || null,
      dueAt: date(row, 'Due date', before?.dueAt), startAt: date(row, 'Start date', before?.startAt),
      followUpAt: date(row, 'Follow-up date', before?.followUpAt), initiativeId: initiative(row, before?.initiativeId),
      requirementId: required?.id || (planned ? `@${requirementReference}` : null),
    });
    if (data) {
      if (data.startAt && data.dueAt && data.startAt > data.dueAt) issue(row, 'Due date', 'Due date must be on or after the start date.');
      if (data.visibility === 'PRIVATE' && data.assigneeId && data.assigneeId !== (before?.createdById ?? scope.userId)) {
        if (!before || data.assigneeId !== before.assigneeId || before.visibility !== 'PRIVATE') issue(row, 'Visibility', 'Choose SHARED to assign a task to another member.');
      }
      if (before && before.visibility === 'SHARED' && data.visibility === 'PRIVATE' && before.createdById !== scope.userId) issue(row, 'Visibility', 'Only the task creator can make a shared task private.');
      const values = { ...data, externalRef: before?.externalRef === null ? null : ref };
      plan.actionPoints.push({ row, reference: ref, before, requirementReference, data: values, operation: operation(row, values, before) });
    }
  }

  for (const row of parsed.rows.filter(r => r.sheet === 'Comments & Feedback')) {
    const ref = reference(row);
    const recordType = text(row, 'Record type');
    const recordReferenceValue = text(row, 'Record reference');
    if (recordType !== 'REQUIREMENT' && recordType !== 'ACTION_POINT') {
      issue(row, 'Record type', 'Choose REQUIREMENT or ACTION_POINT.'); continue;
    }
    const target = recordType === 'REQUIREMENT' ? requirementsByRef.get(recordReferenceValue) : actionsByRef.get(recordReferenceValue);
    const planned = recordType === 'REQUIREMENT' ? plan.requirements.find(r => r.reference === recordReferenceValue) : plan.actionPoints.find(r => r.reference === recordReferenceValue);
    if (!target && !planned) issue(row, 'Record reference', 'The referenced record is unavailable in this workbook or product.');
    const comments = recordType === 'REQUIREMENT'
      ? snapshot.requirementComments.filter(c => c.requirementId === target?.id)
      : snapshot.actionComments.filter(c => c.actionItemId === target?.id);
    const id = text(row, 'Record ID');
    const before = comments.find(c => id ? c.id === id : recordReference(c, 'COMMENT') === ref);
    if (id && !before) issue(row, 'Record ID', 'This comment does not belong to the referenced record.');
    if (before && recordReference(before, 'COMMENT') !== ref) issue(row, 'Reference', 'Keep the exported comment reference unchanged.');
    const data: CommentData = {
      externalRef: before?.externalRef === null ? null : ref, body: text(row, 'Comment'),
      kind: text(row, 'Type') || before?.kind || 'COMMENT', sourceAuthor: Object.hasOwn(row.values, 'Provided by') ? nullable(row, 'Provided by') : before?.sourceAuthor || null,
      occurredAt: date(row, 'Comment date', before?.occurredAt),
    };
    if (!data.body || data.body.length > 5000) issue(row, 'Comment', 'Enter 1–5000 characters.');
    if (!['COMMENT', 'FEEDBACK', 'UPDATE', 'CLARIFICATION', 'CONCERN', 'DECISION'].includes(data.kind)) issue(row, 'Type', 'Choose a comment type from the dropdown.');
    if (data.sourceAuthor && data.sourceAuthor.length > 160) issue(row, 'Provided by', 'Use at most 160 characters.');
    if (before && !equalData(data, before)) issue(row, 'Comment', 'Comment history cannot be overwritten. Add a new row with a new reference for a correction.');
    plan.comments.push({ row, reference: ref, recordType, recordReference: recordReferenceValue, before, data, operation: before ? 'unchanged' : 'create' });
  }
  if (!parsed.rows.length && !plan.issues.length) plan.issues.push({ sheet: 'Workbook', row: 0, column: '', message: 'The workbook has no data rows. Fill at least one sheet before uploading.' });
  return plan;
}

export function summarisePlan(plan: WorkbookPlan) {
  const count = (rows: { operation: Operation }[]) => ({
    create: rows.filter(r => r.operation === 'create').length,
    update: rows.filter(r => r.operation === 'update').length,
    unchanged: rows.filter(r => r.operation === 'unchanged').length,
  });
  return {
    counts: { requirements: count(plan.requirements), actionPoints: count(plan.actionPoints), comments: count(plan.comments) },
    rows: [...plan.requirements, ...plan.actionPoints, ...plan.comments].map(r => ({
      sheet: r.row.sheet, row: r.row.row, reference: r.reference, operation: r.operation,
      title: ('title' in r.data ? r.data.title : r.data.body).slice(0, 180),
    })),
    issues: plan.issues,
  };
}
