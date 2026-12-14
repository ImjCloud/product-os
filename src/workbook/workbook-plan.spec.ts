import { ActionItem, Requirement, RequirementComment } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import { buildWorkbookPlan, dateOnly, recordReference, summarisePlan, WorkbookSnapshot } from './workbook-plan';
import { parseWorkbook, WorkbookRow, writeWorkbook } from './workbook-file';

const now = new Date('2026-12-09T10:11:12.345Z');
const deadline = new Date('2026-12-15T17:30:00.000Z');
const scope = { organisationId: 'org', productId: 'product', userId: 'owner' };
const requirement: Requirement = {
  id: 'req-existing', organisationId: 'org', productId: 'product', externalRef: 'REQ-001',
  title: 'Customers can reset passwords', problem: 'Customers get locked out', userStory: 'As a customer I need access',
  acceptance: 'A valid link allows a new password', owner: 'Product lead', priority: 'HIGH', status: 'SCOPED',
  dueAt: deadline, initiativeId: 'initiative', releaseId: null, reach: 200, impact: 2, confidence: 75, effort: 3,
  retiredAt: null, retirementReason: null, createdAt: now, updatedAt: now,
};
const action: ActionItem = {
  id: 'task-existing', organisationId: 'org', productId: 'product', externalRef: 'TASK-001',
  title: 'Build the reset form', description: 'Keep the form accessible', status: 'IN_PROGRESS', priority: 'HIGH',
  visibility: 'PRIVATE', assigneeId: 'owner', assigneeLabel: null, createdById: 'owner',
  requirementId: requirement.id, initiativeId: 'initiative', feedbackId: null, releaseId: null, dependsOnTaskId: null,
  startAt: now, dueAt: deadline, followUpAt: deadline, createdAt: now, updatedAt: now,
};
const comment: RequirementComment = {
  id: 'comment-existing', organisationId: 'org', requirementId: requirement.id, authorId: 'owner',
  externalRef: 'NOTE-001', body: 'Make the success message clear', kind: 'FEEDBACK', sourceAuthor: 'Review panel',
  occurredAt: now, createdAt: now, updatedAt: now,
};
const snapshot = (override: Partial<WorkbookSnapshot> = {}): WorkbookSnapshot => ({
  requirements: [requirement], actionItems: [action], requirementComments: [comment], actionComments: [],
  members: [{ userId: 'owner', user: { email: 'owner@example.com' } }, { userId: 'colleague', user: { email: 'colleague@example.com' } }],
  initiatives: [{ id: 'initiative' }], reservedTaskRefs: ['TASK-001'], ...override,
});
const row = (sheet: WorkbookRow['sheet'], values: WorkbookRow['values'], number = 2): WorkbookRow => ({ sheet, row: number, values });
const plan = (rows: WorkbookRow[], data = snapshot(), user = scope) => buildWorkbookPlan({ rows, issues: [] }, data, user);
const reqRow = (values: WorkbookRow['values'] = {}) => row('Requirements', {
  Reference: 'REQ-001', Title: requirement.title, 'Record ID': requirement.id, 'Updated at': now.toISOString(), ...values,
});
const actionRow = (values: WorkbookRow['values'] = {}) => row('Action Points', {
  Reference: 'TASK-001', Title: action.title, 'Record ID': action.id, 'Updated at': now.toISOString(), ...values,
});
const noteRow = (values: WorkbookRow['values'] = {}, number = 2) => row('Comments & Feedback', {
  Reference: 'NOTE-001', 'Record type': 'REQUIREMENT', 'Record reference': 'REQ-001',
  Comment: comment.body, 'Record ID': comment.id, ...values,
}, number);

describe('workbook validation plan', () => {
  it('imports connected work from the simplified template with safe defaults and no technical fields', async () => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await writeWorkbook() as unknown as Parameters<ExcelJS.Xlsx['load']>[0]);
    workbook.getWorksheet('Requirements')!.getRow(2).values = ['REQ-NEW', 'A simple requirement', 'Users need clearer onboarding', 'The workflow succeeds'];
    workbook.getWorksheet('Action Points')!.getRow(2).values = ['TASK-NEW', 'REQ-NEW', 'Build the workflow', '', '', '', '', '2026-12-10', '2026-12-15'];
    workbook.getWorksheet('Comments & Feedback')!.getRow(2).values = ['NOTE-NEW', 'ACTION_POINT', 'TASK-NEW', 'FEEDBACK', 'Keep the steps clear'];
    const result = buildWorkbookPlan(await parseWorkbook(Buffer.from(await workbook.xlsx.writeBuffer())), snapshot(), scope);
    expect(result.issues).toEqual([]);
    expect(result.requirements[0]).toMatchObject({ operation: 'create', data: { title: 'A simple requirement', problem: 'Users need clearer onboarding', userStory: '', acceptance: 'The workflow succeeds', priority: 'MEDIUM', status: 'DISCOVERY', reach: 100, impact: 1, confidence: 50, effort: 2 } });
    expect(result.actionPoints[0]).toMatchObject({ operation: 'create', requirementReference: 'REQ-NEW', data: { requirementId: '@REQ-NEW', priority: 'MEDIUM', status: 'TODO', visibility: 'PRIVATE', startAt: '2026-12-10T00:00:00.000Z', dueAt: '2026-12-15T00:00:00.000Z' } });
    expect(result.comments[0]).toMatchObject({ operation: 'create', recordReference: 'TASK-NEW', data: { kind: 'FEEDBACK', body: 'Keep the steps clear' } });
    workbook.getWorksheet('Action Points')!.getCell('H2').value = '2026-12-16';
    const reversed = buildWorkbookPlan(await parseWorkbook(Buffer.from(await workbook.xlsx.writeBuffer())), snapshot(), scope);
    expect(reversed.issues).toContainEqual(expect.objectContaining({ sheet: 'Action Points', row: 2, column: 'Due date', message: expect.stringContaining('on or after') }));
  });

  it('connects new requirements, action points and comments regardless of sheet order', () => {
    const result = plan([
      noteRow({ Reference: 'NOTE-NEW', 'Record type': 'ACTION_POINT', 'Record reference': 'TASK-NEW', 'Record ID': '', 'Provided by': 'Customer interview' }),
      row('Action Points', { Reference: 'TASK-NEW', Title: 'Build reset form', 'Requirement reference': 'REQ-NEW', 'Owner email': 'OWNER@EXAMPLE.COM' }),
      row('Requirements', { Reference: 'REQ-NEW', Title: 'Allow password resets' }),
    ], snapshot({ requirements: [], actionItems: [], requirementComments: [], reservedTaskRefs: [] }));
    expect(result.issues).toEqual([]);
    expect(result.requirements[0].data).toMatchObject({ status: 'DISCOVERY', priority: 'MEDIUM', reach: 100, impact: 1, confidence: 50, effort: 2 });
    expect(result.actionPoints[0]).toMatchObject({ requirementReference: 'REQ-NEW', data: { requirementId: '@REQ-NEW', visibility: 'PRIVATE', assigneeId: 'owner', status: 'TODO' } });
    expect(result.comments[0]).toMatchObject({ recordType: 'ACTION_POINT', recordReference: 'TASK-NEW', data: { sourceAuthor: 'Customer interview' } });
    expect(summarisePlan(result).counts).toMatchObject({ requirements: { create: 1 }, actionPoints: { create: 1 }, comments: { create: 1 } });
  });

  it('preserves existing values and linked requirements when optional columns are omitted', () => {
    const result = plan([reqRow(), actionRow(), noteRow()]);
    expect(result.issues).toEqual([]);
    expect(result.requirements[0].operation).toBe('unchanged');
    expect(result.actionPoints[0].operation).toBe('unchanged');
    expect(result.comments[0].operation).toBe('unchanged');
    expect(result.actionPoints[0].data).toMatchObject({ assigneeId: 'owner', requirementId: requirement.id, dueAt: deadline.toISOString(), initiativeId: 'initiative' });
  });

  it('clears optional fields only when their columns are present and explicitly blank', () => {
    const result = plan([
      reqRow({ Problem: '', 'User story': '', 'Acceptance criteria': '', Owner: '', 'Due date': '', 'Initiative ID': '' }),
      actionRow({ Description: '', 'Owner email': '', 'Requirement reference': '', 'Start date': '', 'Due date': '', 'Follow-up date': '', 'Initiative ID': '' }),
    ]);
    expect(result.issues).toEqual([]);
    expect(result.requirements[0]).toMatchObject({ operation: 'update', data: { problem: '', userStory: '', acceptance: '', owner: null, dueAt: null, initiativeId: null } });
    expect(result.actionPoints[0]).toMatchObject({ operation: 'update', requirementReference: '', data: { description: '', assigneeId: null, requirementId: null, startAt: null, dueAt: null, followUpAt: null, initiativeId: null } });
  });

  it('round-trips hidden export details and keeps stale-version protection when visible cells change', async () => {
    const bytes = await writeWorkbook({
      Requirements: [{ Reference: 'REQ-001', Title: requirement.title, Problem: requirement.problem, 'User story': requirement.userStory,
        'Acceptance criteria': requirement.acceptance, Owner: requirement.owner, Priority: requirement.priority, Status: requirement.status,
        'Due date': dateOnly(requirement.dueAt), 'Initiative ID': requirement.initiativeId, Reach: requirement.reach, Impact: requirement.impact,
        Confidence: requirement.confidence, Effort: requirement.effort, 'Record ID': requirement.id, 'Updated at': now.toISOString() }],
      'Action Points': [{ Reference: 'TASK-001', Title: action.title, Description: action.description, 'Requirement reference': 'REQ-001',
        'Owner email': 'owner@example.com', Priority: action.priority, Status: action.status, Visibility: action.visibility,
        'Start date': dateOnly(action.startAt), 'Due date': dateOnly(action.dueAt), 'Follow-up date': dateOnly(action.followUpAt),
        'Initiative ID': action.initiativeId, 'Record ID': action.id, 'Updated at': now.toISOString() }],
      'Comments & Feedback': [{ Reference: 'NOTE-001', 'Record type': 'REQUIREMENT', 'Record reference': 'REQ-001',
        Comment: comment.body, Type: comment.kind, 'Provided by': comment.sourceAuthor, 'Comment date': dateOnly(comment.occurredAt), 'Record ID': comment.id }],
    });
    const result = buildWorkbookPlan(await parseWorkbook(bytes), snapshot(), scope);
    expect(result.issues).toEqual([]);
    const counts = summarisePlan(result).counts;
    expect(counts.requirements).toEqual({ create: 0, update: 0, unchanged: 1 });
    expect(counts.actionPoints).toEqual({ create: 0, update: 0, unchanged: 1 });
    expect(counts.comments).toEqual({ create: 0, update: 0, unchanged: 1 });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as unknown as Parameters<ExcelJS.Xlsx['load']>[0]);
    workbook.getWorksheet('Requirements')!.getCell('B2').value = 'An updated requirement title';
    const edited = await parseWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()));
    const updated = buildWorkbookPlan(edited, snapshot(), scope);
    expect(updated.issues).toEqual([]);
    expect(updated.requirements[0]).toMatchObject({ operation: 'update', data: { title: 'An updated requirement title', problem: requirement.problem, userStory: requirement.userStory, initiativeId: requirement.initiativeId, reach: requirement.reach } });
    const stale = buildWorkbookPlan(edited, snapshot({ requirements: [{ ...requirement, updatedAt: new Date(now.getTime() + 1000) }] }), scope);
    expect(stale.issues).toContainEqual(expect.objectContaining({ column: 'Updated at', message: expect.stringContaining('record has changed') }));
  });

  it('requires a matching exported ID and version before overwriting an existing reference', () => {
    const conflict = plan([reqRow({ Title: 'A changed requirement', 'Record ID': '', 'Updated at': '' })]);
    expect(conflict.issues).toEqual(expect.arrayContaining([expect.objectContaining({ column: 'Reference', message: expect.stringContaining('Export current data') })]));
    const stale = plan([reqRow({ Title: 'A changed requirement', 'Updated at': '2026-12-08T10:11:12.345Z' })]);
    expect(stale.issues).toEqual(expect.arrayContaining([expect.objectContaining({ column: 'Updated at' })]));
    const unchanged = plan([reqRow({ 'Record ID': '', 'Updated at': '' })]);
    expect(unchanged.issues).toEqual([]);
    expect(unchanged.requirements[0].operation).toBe('unchanged');
  });

  it('rejects a forged record ID or changed exported reference', () => {
    expect(plan([reqRow({ 'Record ID': 'another-product-record' })]).issues).toEqual(expect.arrayContaining([expect.objectContaining({ column: 'Record ID' })]));
    expect(plan([reqRow({ Reference: 'RENAMED' })]).issues).toEqual(expect.arrayContaining([expect.objectContaining({ column: 'Reference' })]));
  });

  it('reports invalid owner, initiative and parent references on their exact columns', () => {
    const result = plan([row('Action Points', { Reference: 'TASK-NEW', Title: 'Investigate login', 'Requirement reference': 'UNKNOWN',
      'Owner email': 'outsider@example.com', 'Initiative ID': 'another-product-initiative', Visibility: 'SHARED' })]);
    expect(result.issues.map(issue => issue.column)).toEqual(expect.arrayContaining(['Owner email', 'Initiative ID', 'Requirement reference']));
    expect(result.issues.every(issue => issue.sheet === 'Action Points' && issue.row === 2)).toBe(true);
  });

  it('rejects invalid dates, reversed task dates and invalid prioritisation values', () => {
    const result = plan([
      reqRow({ 'Due date': '2026-02-30', Reach: -1, Effort: 0 }),
      actionRow({ 'Start date': '2026-12-20', 'Due date': '2026-12-19' }),
    ]);
    expect(result.issues.map(issue => issue.column)).toEqual(expect.arrayContaining(['Due date', 'Reach', 'Effort']));
    expect(result.issues.some(issue => issue.message.includes('on or after'))).toBe(true);
  });

  it('requires sharing when assigning a new task to another member', () => {
    const fields = { Reference: 'TASK-NEW', Title: 'Investigate login', 'Owner email': 'colleague@example.com' };
    expect(plan([row('Action Points', fields)]).issues).toEqual(expect.arrayContaining([expect.objectContaining({ column: 'Visibility' })]));
    expect(plan([row('Action Points', { ...fields, Visibility: 'SHARED' })]).issues).toEqual([]);
  });

  it('allows only the creator to make a shared task private', () => {
    const shared = snapshot({ actionItems: [{ ...action, visibility: 'SHARED' }] });
    const proposed = actionRow({ Visibility: 'PRIVATE', 'Owner email': '' });
    expect(plan([proposed], shared, { ...scope, userId: 'colleague' }).issues).toEqual(expect.arrayContaining([expect.objectContaining({ column: 'Visibility', message: expect.stringContaining('creator') })]));
    expect(plan([proposed], shared).issues).toEqual([]);
  });

  it('preserves legacy private assignments on an unchanged export without permitting new private assignments', () => {
    const legacy = snapshot({ actionItems: [{ ...action, assigneeId: 'colleague' }] });
    const result = plan([actionRow()], legacy);
    expect(result.issues).toEqual([]);
    expect(result.actionPoints[0].operation).toBe('unchanged');
    expect(plan([actionRow({ 'Owner email': 'colleague@example.com' })]).issues).toEqual(expect.arrayContaining([expect.objectContaining({ column: 'Visibility' })]));
  });

  it('does not silently remove a former member assignment when the owner column is omitted', () => {
    const former = snapshot({ actionItems: [{ ...action, assigneeId: 'former-member' }] });
    const result = plan([actionRow()], former);
    expect(result.issues).toEqual([]);
    expect(result.actionPoints[0].operation).toBe('unchanged');
    expect(result.actionPoints[0].data.assigneeId).toBe('former-member');
    const explicitClear = plan([actionRow({ 'Owner email': '' })], former);
    expect(explicitClear.issues).toEqual([]);
    expect(explicitClear.actionPoints[0].data.assigneeId).toBeNull();
    expect(explicitClear.actionPoints[0].operation).toBe('update');
  });

  it('does not reveal or overwrite private records owned by another user', () => {
    const hidden = snapshot({ actionItems: [], reservedTaskRefs: ['PRIVATE-REFERENCE'] });
    const result = plan([row('Action Points', { Reference: 'PRIVATE-REFERENCE', Title: 'Hidden record guess' })], hidden);
    expect(result.issues).toEqual([expect.objectContaining({ column: 'Reference', message: 'This reference is unavailable. Choose a different reference.' })]);
  });

  it('rejects duplicate requirement/task refs and repeated exported IDs', () => {
    const duplicate = plan([reqRow(), { ...reqRow(), row: 3 }, actionRow(), { ...actionRow(), row: 3 }]);
    expect(duplicate.issues.filter(issue => issue.column === 'Reference')).toHaveLength(2);
    expect(duplicate.issues.filter(issue => issue.column === 'Record ID')).toHaveLength(2);
  });

  it('scopes comment references to their parent so valid exports remain reimportable', () => {
    const second = { ...requirement, id: 'req-second', externalRef: 'REQ-002' };
    const secondComment = { ...comment, id: 'comment-second', requirementId: second.id };
    const records = snapshot({ requirements: [requirement, second], requirementComments: [comment, secondComment] });
    const result = plan([noteRow(), noteRow({ 'Record reference': 'REQ-002', 'Record ID': secondComment.id }, 3)], records);
    expect(result.issues).toEqual([]);
    expect(summarisePlan(result).counts.comments.unchanged).toBe(2);
    expect(plan([noteRow(), noteRow({ 'Record ID': '' }, 3)], records).issues).toEqual(expect.arrayContaining([expect.objectContaining({ column: 'Reference' })]));
  });

  it('keeps distinct comment reference tuples distinct when their references contain colons', () => {
    const records = snapshot({
      requirements: [{ ...requirement, externalRef: 'REQ:A' }, { ...requirement, id: 'req-second', externalRef: 'REQ' }],
      requirementComments: [],
    });
    const result = plan([
      noteRow({ Reference: 'NOTE', 'Record reference': 'REQ:A', 'Record ID': '' }),
      noteRow({ Reference: 'A:NOTE', 'Record reference': 'REQ', 'Record ID': '' }, 3),
    ], records);
    expect(result.issues).toEqual([]);
    expect(summarisePlan(result).counts.comments.create).toBe(2);
  });

  it('keeps imported comments append-only and bound to their original record', () => {
    expect(plan([noteRow({ Comment: 'Replace earlier feedback' })]).issues).toEqual(expect.arrayContaining([expect.objectContaining({ column: 'Comment', message: expect.stringContaining('cannot be overwritten') })]));
    expect(plan([noteRow({ 'Record type': 'ACTION_POINT', 'Record reference': 'TASK-001' })]).issues).toEqual(expect.arrayContaining([expect.objectContaining({ column: 'Record ID' })]));
    expect(plan([noteRow({ Reference: 'NOTE-CORRECTION', Comment: 'Correction to earlier feedback', 'Record ID': '' })]).issues).toEqual([]);
  });

  it('keeps generated references stable and propagates parser errors without accepting an empty workbook', () => {
    expect(recordReference({ id: requirement.id, externalRef: null }, 'REQ')).toBe(`REQ-${requirement.id}`);
    expect(plan([]).issues).toEqual([expect.objectContaining({ sheet: 'Workbook', message: expect.stringContaining('no data rows') })]);
    const issue = { sheet: 'Requirements', row: 2, column: 'Title', message: 'Formula cells are not imported.' };
    expect(buildWorkbookPlan({ rows: [], issues: [issue] }, snapshot(), scope).issues).toEqual([issue]);
  });
});
