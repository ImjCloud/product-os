/** Run on a disposable local PostgreSQL database after db:deploy and build. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
const require = createRequire(import.meta.url);
require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/database/prisma.service');
const { HEADERS, writeWorkbook, parseWorkbook } = require('../dist/workbook/workbook-file');
const ExcelJS = require('exceljs');
if (!process.env.DATABASE_URL || !['127.0.0.1', 'localhost'].includes(new URL(process.env.DATABASE_URL).hostname)) {
  throw new Error('Run this integration check against a disposable local PostgreSQL database.');
}
process.env.JWT_SECRET = randomBytes(48).toString('hex');
const app = await NestFactory.create(AppModule, { logger: false });
app.setGlobalPrefix('api');
await app.listen(0, '127.0.0.1');
const base = `${await app.getUrl()}/api`;
const prisma = app.get(PrismaService);
const suffix = randomUUID();
const orgs = [], users = [];
let checks = 0;
function check(value, message) { assert.ok(value, message); checks++; }
let currentOrg, ownerToken;
async function request(path, { method = 'GET', body, token = ownerToken, org = currentOrg } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (org) headers['X-Organisation-Id'] = org;
  if (body && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${base}${path}`, { method, headers, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
  const data = response.headers.get('content-type')?.includes('spreadsheetml') ? Buffer.from(await response.arrayBuffer()) : await response.json();
  return { status: response.status, data };
}
function upload(file, previewHash) {
  const form = new FormData(); form.append('file', new Blob([file]), 'requirements-and-actions.xlsx');
  if (previewHash) form.append('previewHash', previewHash);
  return form;
}
async function modify(buffer, sheet, row, header, value) {
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(buffer);
  const target = workbook.getWorksheet(sheet);
  const col = target.getRow(1).values.indexOf(header);
  assert.ok(col > 0); target.getRow(row).getCell(col).value = value;
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
try {
  const tokens = {};
  for (const name of ['Owner', 'Contributor', 'Viewer', 'Outsider']) {
    const registered = await request('/auth/register', { method: 'POST', token: '', org: '', body: { email: `${name.toLowerCase()}-${suffix}@example.test`, password: 'Local-integration-password-2026', name } });
    check(registered.status === 201 && registered.data.accessToken, `Register ${name}`);
    users.push(registered.data.user); tokens[name] = registered.data.accessToken;
  }
  ownerToken = tokens.Owner;
  const [owner, contributor, viewer, outsider] = users;
  const organisation = await prisma.organisation.create({ data: { name: 'Workbook verification', slug: `workbook-${suffix}` } }); orgs.push(organisation);
  currentOrg = organisation.id;
  await prisma.membership.createMany({ data: [
    { organisationId: currentOrg, userId: owner.id, role: 'OWNER' },
    { organisationId: currentOrg, userId: contributor.id, role: 'CONTRIBUTOR' },
    { organisationId: currentOrg, userId: viewer.id, role: 'VIEWER' },
  ] });
  const otherOrg = await prisma.organisation.create({ data: { name: 'Separate organisation', slug: `separate-${suffix}` } }); orgs.push(otherOrg);
  await prisma.membership.create({ data: { organisationId: otherOrg.id, userId: outsider.id, role: 'OWNER' } });
  const product = await prisma.product.create({ data: { organisationId: currentOrg, name: 'Workbook product' } });
  const second = await prisma.product.create({ data: { organisationId: currentOrg, name: 'Other product' } });
  const path = `/products/${product.id}/workbook`;
  check((await request(`${path}/template`, { token: '' })).status === 401, 'Unauthenticated template access rejected');
  check((await request(`${path}/template`, { token: tokens.Outsider })).status === 403, 'Organisation membership enforced');
  check((await request(`${path}/template`, { org: otherOrg.id })).status === 403, 'Organisation selector cannot impersonate membership');
  const template = await request(`${path}/template`);
  check(template.status === 200 && Buffer.isBuffer(template.data), 'Template is a real .xlsx download');
  const blank = await parseWorkbook(template.data);
  check(blank.rows.length === 0 && blank.issues.length === 0, 'Template examples are never import rows');
  const expectedVisibleHeaders = {
    Requirements: ['Reference', 'Title', 'Problem', 'Acceptance criteria', 'Owner', 'Priority', 'Status', 'Due date'],
    'Action Points': ['Reference', 'Requirement reference', 'Title', 'Description', 'Owner email', 'Priority', 'Status', 'Start date', 'Due date', 'Visibility'],
    'Comments & Feedback': ['Reference', 'Record type', 'Record reference', 'Type', 'Comment'],
  };
  const downloadedTemplate = new ExcelJS.Workbook(); await downloadedTemplate.xlsx.load(template.data);
  for (const [name, expected] of Object.entries(expectedVisibleHeaders)) {
    const sheet = downloadedTemplate.getWorksheet(name);
    check(JSON.stringify(sheet.getRow(1).values.slice(1)) === JSON.stringify(expected) && sheet.columns.every(column => !column.hidden), `${name} template contains only everyday fields, without hidden technical columns`);
  }
  const unexpectedFile = new FormData(); unexpectedFile.append('wrongFileField', new Blob([template.data]), 'template.xlsx');
  check((await request(`${path}/preview`, { method: 'POST', body: unexpectedFile })).status === 400, 'Unexpected upload fields return 400 with patched Multer');
  check((await request(`${path}/preview`, { method: 'POST', body: upload(Buffer.alloc(5 * 1024 * 1024 + 1)) })).status === 413, 'Oversized multipart files are rejected before workbook parsing');
  const malformedField = upload(template.data); malformedField.append('a[999999999999999999999999999999999999]', 'value');
  check((await request(`${path}/preview`, { method: 'POST', body: malformedField })).status === 400, 'Malformed multipart field names are safely rejected');
  const data = {
    Requirements: [{ Reference: 'REQ-001', Title: 'Customers reset their password', Problem: 'Customers need secure account recovery', 'Acceptance criteria': 'Valid links allow a new password', Owner: 'Product lead', Priority: 'HIGH', Status: 'SCOPED', 'Due date': '2026-12-20', Reach: 0, Impact: 2, Confidence: 80, Effort: 3 }],
    'Action Points': [
      { Reference: 'TASK-001', 'Requirement reference': 'REQ-001', Title: 'Build reset password form', Description: 'Unicode and multiline\nFeedback ✓', 'Owner email': contributor.email, Visibility: 'SHARED', Priority: 'HIGH', 'Start date': '2026-12-10', 'Due date': '2026-12-18', 'Follow-up date': '2026-12-15' },
      { Reference: 'TASK-PRIVATE', 'Requirement reference': 'REQ-001', Title: 'Private preparation notes', Description: 'PRIVATE-WORKBOOK-MARKER', Visibility: 'PRIVATE' },
    ],
    'Comments & Feedback': [
      { Reference: 'NOTE-1', 'Record type': 'REQUIREMENT', 'Record reference': 'REQ-001', Type: 'FEEDBACK', Comment: 'Keep recovery accessible', 'Provided by': 'Customer interview', 'Comment date': '2026-12-09' },
      { Reference: 'NOTE-1', 'Record type': 'ACTION_POINT', 'Record reference': 'TASK-001', Type: 'UPDATE', Comment: 'Review keyboard navigation' },
    ],
  };
  const file = await writeWorkbook(data);
  const oldFormat = new ExcelJS.Workbook();
  for (const [name, headers] of Object.entries(HEADERS)) {
    const sheet = oldFormat.addWorksheet(name); sheet.addRow(headers);
    for (const entry of data[name] || []) sheet.addRow(headers.map(header => entry[header] ?? null));
  }
  const oldPreview = await request(`${path}/preview`, { method: 'POST', body: upload(Buffer.from(await oldFormat.xlsx.writeBuffer())) });
  check(oldPreview.status === 201 && oldPreview.data.issues.length === 0 && oldPreview.data.counts.requirements.create === 1 && oldPreview.data.counts.actionPoints.create === 2, 'Previously downloaded full-column workbooks remain compatible');
  check((await request(`${path}/preview`, { method: 'POST', token: tokens.Viewer, body: upload(file) })).status === 403, 'Viewer cannot preview writes');
  let preview = await request(`${path}/preview`, { method: 'POST', body: upload(file) });
  check(preview.status === 201 && preview.data.issues.length === 0, `Valid preview: ${JSON.stringify(preview.data.issues)}`);
  check(preview.data.counts.requirements.create === 1 && preview.data.counts.actionPoints.create === 2 && preview.data.counts.comments.create === 2, 'Preview resolves linked rows and counts');
  check(await prisma.requirement.count({ where: { productId: product.id } }) === 0, 'Preview never writes records');
  check((await request(`${path}/commit`, { method: 'POST', body: upload(file) })).status === 400, 'Commit requires reviewed preview hash');
  const viewerCommit = await request(`${path}/commit`, { method: 'POST', token: tokens.Viewer, body: upload(file, preview.data.previewHash) });
  check(viewerCommit.status === 403, `Viewer cannot commit: ${JSON.stringify(viewerCommit)}`);
  const imported = await request(`${path}/commit`, { method: 'POST', body: upload(file, preview.data.previewHash) });
  check(imported.status === 201 && !imported.data.alreadyImported, `Valid batch committed: ${JSON.stringify(imported.data)}`);
  const requirement = await prisma.requirement.findFirst({ where: { productId: product.id, externalRef: 'REQ-001' } });
  const task = await prisma.actionItem.findFirst({ where: { productId: product.id, externalRef: 'TASK-001' } });
  check(task.requirementId === requirement.id && task.assigneeId === contributor.id && task.visibility === 'SHARED', 'Task links to requirement and actual member');
  check(requirement.reach === 0 && requirement.priority === 'HIGH' && requirement.dueAt.toISOString().startsWith('2026-12-20'), 'Zero numeric values and requirement fields retained');
  check(task.followUpAt.toISOString().startsWith('2026-12-15') && task.startAt.toISOString().startsWith('2026-12-10'), 'Task dates retained');
  const comments = await prisma.requirementComment.findMany({ where: { requirementId: requirement.id } });
  check(comments[0].authorId === owner.id && comments[0].sourceAuthor === 'Customer interview' && comments[0].kind === 'FEEDBACK', 'Actual importer and source attribution remain separate');
  const notifications = await prisma.notification.findMany({ where: { organisationId: currentOrg } });
  check(notifications.length === 1 && notifications[0].userId === contributor.id, 'Only accessible shared assignment notifies the assignee');
  const beforeReplay = await prisma.auditLog.count({ where: { organisationId: currentOrg } });
  const replay = await request(`${path}/commit`, { method: 'POST', body: upload(file, preview.data.previewHash) });
  check(replay.data.alreadyImported === true && await prisma.auditLog.count({ where: { organisationId: currentOrg } }) === beforeReplay, 'Retry does not duplicate records, comments, notifications or audit');
  check((await request(`${path}/preview`, { method: 'POST', body: upload(file) })).data.alreadyImported, 'Previously imported workbook identified in preview');
  const detail = await request(`/requirements/${requirement.id}/detail`, { token: tokens.Contributor });
  check(detail.status === 200 && detail.data.actionItems.length === 1 && detail.data.comments.length === 1 && !JSON.stringify(detail.data).includes('PRIVATE-WORKBOOK-MARKER'), 'Requirement detail filters private tasks');
  const commentAdded = await request(`/requirements/${requirement.id}/comments`, { method: 'POST', body: { body: 'Added in the application' } });
  check(commentAdded.status === 201 && commentAdded.data.author.id === owner.id, 'Requirement discussion endpoint records real author');
  const visibleExport = await request(`${path}/export`, { token: tokens.Contributor });
  const visibleRows = await parseWorkbook(visibleExport.data);
  check(visibleRows.rows.filter(r => r.sheet === 'Action Points').length === 1 && !JSON.stringify(visibleRows).includes('PRIVATE-WORKBOOK-MARKER'), 'Exports respect private task boundaries');
  const freshExport = await request(`${path}/export`);
  const exportedModel = new ExcelJS.Workbook(); await exportedModel.xlsx.load(freshExport.data);
  for (const [name, expected] of Object.entries(expectedVisibleHeaders)) {
    const sheet = exportedModel.getWorksheet(name);
    const visible = sheet.getRow(1).values.slice(1).filter((header, index) => !sheet.getColumn(index + 1).hidden);
    check(JSON.stringify(visible) === JSON.stringify(expected), `${name} export shows the same simple fields as the template`);
    check(sheet.getColumn(sheet.getRow(1).values.indexOf('Record ID')).hidden, `${name} export keeps record matching metadata hidden`);
  }
  const exportedRequirements = exportedModel.getWorksheet('Requirements');
  check(['User story', 'Initiative ID', 'Reach', 'Impact', 'Confidence', 'Effort', 'Updated at'].every(header => exportedRequirements.getColumn(exportedRequirements.getRow(1).values.indexOf(header)).hidden), 'Detailed requirement fields and stale-update metadata are preserved out of the main export view');
  preview = await request(`${path}/preview`, { method: 'POST', body: upload(freshExport.data) });
  check(preview.data.issues.length === 0 && preview.data.counts.requirements.unchanged === 1 && preview.data.counts.actionPoints.unchanged === 2 && preview.data.counts.comments.unchanged === 3, `Export/reimport is unchanged: ${JSON.stringify(preview.data.issues)}`);
  const exportedRows = await parseWorkbook(freshExport.data);
  const reqRow = exportedRows.rows.find(r => r.sheet === 'Requirements' && r.values['Record ID'] === requirement.id).row;
  const modified = await modify(freshExport.data, 'Requirements', reqRow, 'Title', 'Improved account recovery');
  preview = await request(`${path}/preview`, { method: 'POST', body: upload(modified) });
  check(preview.data.counts.requirements.update === 1 && preview.data.issues.length === 0, 'Export carries IDs and versions for controlled updates');
  await request(`/requirements/${requirement.id}`, { method: 'PATCH', body: { problem: 'Changed after the export' } });
  const stale = await request(`${path}/commit`, { method: 'POST', body: upload(modified, preview.data.previewHash) });
  check([400, 409].includes(stale.status) && (await prisma.requirement.findUnique({ where: { id: requirement.id } })).title === requirement.title, 'Stale preview cannot overwrite a concurrent edit');
  const currentExport = await request(`${path}/export`);
  const currentRows = await parseWorkbook(currentExport.data);
  const currentRow = currentRows.rows.find(r => r.sheet === 'Requirements' && r.values['Record ID'] === requirement.id).row;
  const safeUpdate = await modify(currentExport.data, 'Requirements', currentRow, 'Title', 'Improved account recovery');
  preview = await request(`${path}/preview`, { method: 'POST', body: upload(safeUpdate) });
  const updated = await request(`${path}/commit`, { method: 'POST', body: upload(safeUpdate, preview.data.previewHash) });
  check(updated.status === 201 && updated.data.counts.requirements.update === 1 && (await prisma.requirement.findUnique({ where: { id: requirement.id } })).title === 'Improved account recovery', 'Current export updates the existing requirement');
  const retainedRequirement = await prisma.requirement.findUnique({ where: { id: requirement.id } });
  const retainedTask = await prisma.actionItem.findUnique({ where: { id: task.id } });
  check(retainedRequirement.problem === 'Changed after the export' && retainedRequirement.reach === 0 && retainedTask.startAt.toISOString().startsWith('2026-12-10') && retainedTask.followUpAt.toISOString().startsWith('2026-12-15'), 'Editing a visible export field preserves saved context, RICE scores and task dates');
  check(await prisma.actionItem.count({ where: { productId: product.id } }) === 2 && await prisma.requirementComment.count({ where: { requirementId: requirement.id } }) === 2, 'Safe update preserves linked tasks and discussion history');
  check((await request(`/action-items/${task.id}`, { method: 'PATCH', token: tokens.Contributor, body: { visibility: 'PRIVATE', assigneeId: null } })).status === 400, 'Another member cannot make the creator’s shared task private');
  const invalid = await writeWorkbook({ Requirements: [{ Reference: 'REQ-BAD', Title: 'A valid requirement' }], 'Action Points': [{ Reference: 'TASK-BAD', Title: 'Incorrect assignment', 'Requirement reference': 'REQ-BAD', 'Owner email': outsider.email, Visibility: 'SHARED', 'Due date': '2026-02-30' }] });
  preview = await request(`${path}/preview`, { method: 'POST', body: upload(invalid) });
  check(preview.data.issues.some(i => i.column === 'Owner email') && preview.data.issues.some(i => i.column === 'Due date'), 'Bad dates and non-member owners have row errors');
  const invalidCommit = await request(`${path}/commit`, { method: 'POST', body: upload(invalid, preview.data.previewHash) });
  check(invalidCommit.status === 400 && !await prisma.requirement.findFirst({ where: { productId: product.id, externalRef: 'REQ-BAD' } }), 'Invalid linked batch writes nothing');
  const wrongProductFile = await writeWorkbook({ Requirements: [{ Reference: 'REQ-001', Title: requirement.title, 'Record ID': requirement.id, 'Updated at': requirement.updatedAt.toISOString() }] });
  const wrongProduct = await request(`/products/${second.id}/workbook/preview`, { method: 'POST', body: upload(wrongProductFile) });
  check(wrongProduct.data.issues.some(i => i.column === 'Record ID'), 'An ID from another product cannot update records');
  const privateAssignment = await writeWorkbook({ 'Action Points': [{ Reference: 'TASK-NO-SHARE', Title: 'Hidden assigned task', 'Owner email': contributor.email }] });
  check((await request(`${path}/preview`, { method: 'POST', body: upload(privateAssignment) })).data.issues.some(i => i.column === 'Visibility'), 'Assignment to another member requires explicit sharing');
  const retryFile = await writeWorkbook({ Requirements: [{ Reference: 'REQ-CONCURRENT', Title: 'Concurrent workbook request' }] });
  preview = await request(`${path}/preview`, { method: 'POST', body: upload(retryFile) });
  const simultaneous = await Promise.all([1, 2].map(() => request(`${path}/commit`, { method: 'POST', body: upload(retryFile, preview.data.previewHash) })));
  check(simultaneous.every(r => r.status === 201) && simultaneous.filter(r => r.data.alreadyImported).length === 1 && await prisma.requirement.count({ where: { productId: product.id, externalRef: 'REQ-CONCURRENT' } }) === 1, 'Concurrent retries commit exactly once');

  // Deliberate database rejection after the requirement insert proves real rollback, including audit.
  await prisma.$executeRawUnsafe(`CREATE FUNCTION test_workbook_rejection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.title = 'FORCED WORKBOOK ROLLBACK' THEN RAISE EXCEPTION 'Deliberate integration rejection'; END IF; RETURN NEW; END; $$`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER test_workbook_rejection BEFORE INSERT ON "ActionItem" FOR EACH ROW EXECUTE FUNCTION test_workbook_rejection()`);
  try {
    const failFile = await writeWorkbook({ Requirements: [{ Reference: 'REQ-ROLLBACK', Title: 'Requirement must roll back' }], 'Action Points': [{ Reference: 'TASK-ROLLBACK', 'Requirement reference': 'REQ-ROLLBACK', Title: 'FORCED WORKBOOK ROLLBACK' }] });
    preview = await request(`${path}/preview`, { method: 'POST', body: upload(failFile) });
    const audits = await prisma.auditLog.count({ where: { organisationId: currentOrg } });
    const batches = await prisma.workbookImport.count({ where: { productId: product.id } });
    const failed = await request(`${path}/commit`, { method: 'POST', body: upload(failFile, preview.data.previewHash) });
    check(failed.status === 500 && !await prisma.requirement.findFirst({ where: { externalRef: 'REQ-ROLLBACK', productId: product.id } }) && await prisma.auditLog.count({ where: { organisationId: currentOrg } }) === audits && await prisma.workbookImport.count({ where: { productId: product.id } }) === batches, 'Database failure rolls back requirements, tasks, audit and import receipt together');
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER test_workbook_rejection ON "ActionItem"');
    await prisma.$executeRawUnsafe('DROP FUNCTION test_workbook_rejection()');
  }
  const archivedFile = await writeWorkbook({ Requirements: [{ Reference: 'REQ-ARCHIVED', Title: 'No import into archived product' }] });
  preview = await request(`${path}/preview`, { method: 'POST', body: upload(archivedFile) });
  await prisma.product.update({ where: { id: product.id }, data: { archivedAt: new Date() } });
  check((await request(`${path}/commit`, { method: 'POST', body: upload(archivedFile, preview.data.previewHash) })).status === 404, 'Archive change is rechecked at commit');
  console.log(`PASS: ${checks} workbook API/PostgreSQL integration checks.`);
} finally {
  for (const org of orgs) await prisma.organisation.delete({ where: { id: org.id } });
  for (const user of users) await prisma.user.delete({ where: { id: user.id } });
  await app.close();
}
