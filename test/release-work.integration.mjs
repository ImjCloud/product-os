/** Connected release work: HTTP checks against a disposable, migrated local PostgreSQL database. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
const require = createRequire(import.meta.url);
require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/database/prisma.service');
const { writeWorkbook } = require('../dist/workbook/workbook-file');
if (!process.env.DATABASE_URL || !['127.0.0.1', 'localhost'].includes(new URL(process.env.DATABASE_URL).hostname)) {
  throw new Error('Use a disposable local PostgreSQL database for connected release work checks.');
}
process.env.JWT_SECRET = randomBytes(48).toString('hex');
const app = await NestFactory.create(AppModule, { logger: false });
app.setGlobalPrefix('api');
await app.listen(0, '127.0.0.1');
const base = `${await app.getUrl()}/api`;
const prisma = app.get(PrismaService);
const suffix = randomUUID();
const users = [], organisations = [], tokens = {};
let checks = 0, organisationId, ownerToken;
function check(value, message) { assert.ok(value, message); checks++; }
async function request(path, { method = 'GET', body, token = ownerToken, org = organisationId } = {}) {
  const headers = {};
  if (body !== undefined && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (org) headers['X-Organisation-Id'] = org;
  const response = await fetch(`${base}${path}`, {
    method, headers, signal: AbortSignal.timeout(20000), body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}
async function ok(path, options) {
  const result = await request(path, options);
  assert.ok(result.status >= 200 && result.status < 300, `${options?.method || 'GET'} ${path}: ${result.status} ${JSON.stringify(result.data)}`);
  return result.data;
}
const createProduct = name => ok('/products', { method: 'POST', body: { name } });
const createRelease = (productId, version) => ok(`/products/${productId}/releases`, { method: 'POST', body: { version } });
const createRequirement = (productId, title, fields = {}) => ok(`/products/${productId}/requirements`, { method: 'POST', body: { title, ...fields } });
const createTask = (productId, title, fields = {}, options = {}) => ok(`/products/${productId}/action-items`, { method: 'POST', body: { title, visibility: 'SHARED', ...fields }, ...options });
const patchTask = (id, body) => ok(`/action-items/${id}`, { method: 'PATCH', body });
const auditCount = () => prisma.auditLog.count({ where: { organisationId } });
const requirementRow = id => prisma.requirement.findUniqueOrThrow({ where: { id } });
async function completeChecks(release) {
  for (const item of release.checks) await ok(`/releases/${release.id}/checks/${item.id}`, { method: 'PATCH', body: { completed: true } });
}
function upload(buffer, previewHash) {
  const form = new FormData(); form.append('file', new Blob([buffer]), 'linked-release-work.xlsx');
  if (previewHash) form.append('previewHash', previewHash);
  return form;
}
function workbookRow(record, fields = {}) {
  const day = value => value ? value.toISOString().slice(0, 10) : '';
  return {
    Reference: record.externalRef || `TASK-${record.id}`, 'Requirement reference': record.requirementId ? `REQ-${record.requirementId}` : '',
    Title: record.title, Description: record.description, 'Owner email': users.find(user => user.id === record.assigneeId)?.email || '',
    Priority: record.priority, Status: record.status, Visibility: record.visibility,
    'Start date': day(record.startAt), 'Due date': day(record.dueAt), 'Follow-up date': day(record.followUpAt),
    'Initiative ID': record.initiativeId || '', 'Record ID': record.id, 'Updated at': record.updatedAt.toISOString(), ...fields,
  };
}
async function previewWorkbook(productId, buffer) {
  return ok(`/products/${productId}/workbook/preview`, { method: 'POST', body: upload(buffer) });
}
async function commitWorkbook(productId, buffer, preview) {
  return request(`/products/${productId}/workbook/commit`, { method: 'POST', body: upload(buffer, preview.previewHash) });
}
async function waitForProductLockWaiters(count) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const [row] = await prisma.$queryRaw`
      SELECT count(*)::integer AS count FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid()
        AND state = 'active' AND wait_event_type = 'Lock' AND query LIKE '%"Product"%'
    `;
    if (row.count >= count) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Expected ${count} blocked product mutations before releasing the barrier.`);
}

async function orderedProductMutations(productId, first, second) {
  let releaseBarrier, markLocked;
  const barrier = new Promise(resolve => { releaseBarrier = resolve; });
  const locked = new Promise(resolve => { markLocked = resolve; });
  const holder = prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Product" WHERE "id" = ${productId} FOR UPDATE`;
    markLocked(); await barrier;
  }, { timeout: 15000 });
  let firstRequest, secondRequest;
  try {
    await Promise.race([locked, holder.then(() => { throw new Error('The barrier ended before acquiring its lock.'); })]);
    firstRequest = first(); await waitForProductLockWaiters(1);
    secondRequest = second(); await waitForProductLockWaiters(2);
  } finally {
    releaseBarrier(); await holder;
    await Promise.allSettled([firstRequest, secondRequest].filter(Boolean));
  }
  return Promise.all([firstRequest, secondRequest]);
}

try {
  for (const name of ['Owner', 'Contributor', 'Viewer', 'Outsider']) {
    const registered = await ok('/auth/register', {
      method: 'POST', token: '', org: '',
      body: { email: `release-work-${name.toLowerCase()}-${suffix}@example.test`, name, password: randomBytes(24).toString('hex') },
    });
    users.push(registered.user); tokens[name] = registered.accessToken;
  }
  ownerToken = tokens.Owner;
  const [owner, contributor, viewer, outsider] = users;
  const organisation = await prisma.organisation.create({ data: { name: 'Release work verification', slug: `release-work-${suffix}` } });
  organisations.push(organisation); organisationId = organisation.id;
  await prisma.membership.createMany({ data: [
    { organisationId, userId: owner.id, role: 'OWNER' },
    { organisationId, userId: contributor.id, role: 'CONTRIBUTOR' },
    { organisationId, userId: viewer.id, role: 'VIEWER' },
  ] });
  const other = await prisma.organisation.create({ data: { name: 'Separate release workspace', slug: `release-work-other-${suffix}` } });
  organisations.push(other);
  await prisma.membership.create({ data: { organisationId: other.id, userId: outsider.id, role: 'OWNER' } });
  const otherProduct = await prisma.product.create({ data: { organisationId: other.id, name: 'Other organisation product' } });
  const foreignRelease = await prisma.release.create({ data: { organisationId: other.id, productId: otherProduct.id, version: 'Foreign release' } });

  const product = await createProduct('Connected release work');
  const release = await createRelease(product.id, 'Connected draft');
  const alternative = await createRelease(product.id, 'Alternative draft');
  const requirement = await createRequirement(product.id, 'Requirement connected to delivery', { releaseId: release.id, owner: 'Delivery owner', dueAt: '2030-02-10T00:00:00.000Z' });
  const elsewhere = await createRequirement(product.id, 'Requirement in another release', { releaseId: alternative.id });
  const indirect = await createTask(product.id, 'Indirect unfinished action', { requirementId: requirement.id, assigneeId: contributor.id, startAt: '2030-02-01T00:00:00.000Z', dueAt: '2030-02-08T00:00:00.000Z' });
  const both = await createTask(product.id, 'Direct and indirect complete action', { requirementId: requirement.id, releaseId: release.id, status: 'DONE' });
  const direct = await createTask(product.id, 'Direct blocked action', { releaseId: release.id, status: 'BLOCKED' });
  await createTask(product.id, 'Different release shared action', { requirementId: elsewhere.id });
  const privateOwner = await createTask(product.id, 'PRIVATE-OWNER-RELEASE-WORK', { requirementId: requirement.id, releaseId: release.id, visibility: 'PRIVATE' });
  const privateContributor = await createTask(product.id, 'PRIVATE-CONTRIBUTOR-RELEASE-WORK', { requirementId: requirement.id, visibility: 'PRIVATE' }, { token: tokens.Contributor });
  const beforeReads = await auditCount();
  const work = await ok(`/releases/${release.id}/work`);
  check(work.release.id === release.id && work.release.version === release.version && work.release.status === 'PLANNING', 'Release work identifies the requested release');
  check(Object.entries({ requirements: 1, total: 3, completed: 1, outstanding: 2, blocked: 1 }).every(([key, value]) => work.delivery[key] === value), `Shared direct/indirect union is counted once: ${JSON.stringify(work.delivery)}`);
  check(work.requirements.length === 1 && work.requirements[0].id === requirement.id && work.requirements[0].owner === 'Delivery owner' && work.requirements[0].actionPoints.total === 2 && work.requirements[0].actionPoints.completed === 1, 'Linked requirements include visible task progress and accountable owner');
  check(work.actionPoints.length === 3 && new Set(work.actionPoints.map(item => item.id)).size === 3 && [indirect.id, both.id, direct.id].every(id => work.actionPoints.some(item => item.id === id)), 'Direct and inherited task lists are deduplicated and scoped');
  const dated = work.actionPoints.find(item => item.id === indirect.id);
  check(dated.startAt === '2030-02-01T00:00:00.000Z' && dated.dueAt === '2030-02-08T00:00:00.000Z' && dated.assignee.id === contributor.id && dated.assignee.email === contributor.email, 'Linked work retains start/due dates and assigned member for navigation');
  for (const [name, token] of [['Owner', ownerToken], ['Contributor', tokens.Contributor], ['Viewer', tokens.Viewer]]) {
    const visible = await ok(`/releases/${release.id}/work`, { token });
    check(visible.delivery.total === 3 && !JSON.stringify(visible).includes('PRIVATE-') && !JSON.stringify(visible).includes(privateOwner.id) && !JSON.stringify(visible).includes(privateContributor.id), `${name} sees the same team delivery scope without private work or counts`);
  }
  check(await auditCount() === beforeReads, 'Reading release work does not write audit or data records');
  const readiness = await ok(`/releases/${release.id}/readiness`);
  check(readiness.requirements.total === 1 && readiness.delivery.outstanding === 2 && readiness.delivery.total === 3 && readiness.canMarkReady === false, 'Readiness extends its existing contract with current delivery work');
  for (const [token, org, expected] of [['', organisationId, 401], [tokens.Outsider, organisationId, 403], [tokens.Outsider, other.id, 404]]) {
    check((await request(`/releases/${release.id}/work`, { token, org })).status === expected, `Release work rejects unavailable access with ${expected}`);
  }
  const invalidQueries = ['requirementPage=0', 'actionPage=-1', 'actionPage=1.5', 'requirementPage=01', 'actionPage=100001', 'actionPage=1&actionPage=2', 'limit=1000'];
  const invalidResults = [];
  for (const query of invalidQueries) invalidResults.push((await request(`/releases/${release.id}/work?${query}`)).status);
  check(invalidResults.every(status => status === 400), `Paging rejects invalid, duplicate and unknown fields: ${invalidResults.join(',')}`);

  // Exercise real pagination with enough requirements and tasks to cross a page boundary.
  const pagingProduct = await createProduct('Release work pagination');
  const pagingRelease = await createRelease(pagingProduct.id, 'Paged draft');
  const requirementIds = Array.from({ length: 27 }, (_, index) => `paged-req-${suffix}-${String(index).padStart(2, '0')}`);
  await prisma.requirement.createMany({ data: requirementIds.map((id, index) => ({ id, organisationId, productId: pagingProduct.id, releaseId: pagingRelease.id, title: `Paged requirement ${index}` })) });
  await prisma.actionItem.createMany({ data: Array.from({ length: 27 }, (_, index) => ({
    id: `paged-task-${suffix}-${String(index).padStart(2, '0')}`, organisationId, productId: pagingProduct.id,
    releaseId: pagingRelease.id, requirementId: requirementIds[0], createdById: owner.id,
    title: `Paged action ${index}`, visibility: 'SHARED', status: index % 2 === 0 ? 'DONE' : index === 1 ? 'BLOCKED' : 'TODO',
  })) });
  const pageOne = await ok(`/releases/${pagingRelease.id}/work`);
  const pageTwo = await ok(`/releases/${pagingRelease.id}/work?requirementPage=2&actionPage=2`);
  check(pageOne.requirements.length === 25 && pageOne.actionPoints.length === 25 && pageOne.pagination.requirements.pageSize === 25 && pageOne.pagination.actionPoints.pageSize === 25, 'Both delivery lists have a bounded first page');
  check(pageTwo.requirements.length === 2 && pageTwo.actionPoints.length === 2 && pageTwo.pagination.requirements.page === 2 && pageTwo.pagination.actionPoints.page === 2, 'Second pages return the remaining work');
  check(pageTwo.delivery.requirements === 27 && pageTwo.delivery.total === 27 && pageTwo.delivery.completed === 14 && pageTwo.delivery.outstanding === 13 && pageTwo.pagination.requirements.total === 27 && pageTwo.pagination.actionPoints.total === 27, 'Pagination retains complete delivery totals');
  check(new Set([...pageOne.requirements, ...pageTwo.requirements].map(item => item.id)).size === 27 && new Set([...pageOne.actionPoints, ...pageTwo.actionPoints].map(item => item.id)).size === 27, 'Stable page ordering neither repeats nor loses unchanged records');
  const mixedPage = await ok(`/releases/${pagingRelease.id}/work?requirementPage=2&actionPage=1`);
  check(mixedPage.requirements.length === 2 && mixedPage.actionPoints.length === 25, 'Requirement and action pages can be navigated independently');
  const beyond = await ok(`/releases/${pagingRelease.id}/work?requirementPage=3&actionPage=3`);
  check(beyond.requirements.length === 0 && beyond.actionPoints.length === 0 && beyond.delivery.total === 27, 'A page past the end is explicitly empty without changing totals');

  const unlinked = await createRequirement(product.id, 'Requirement available for release planning');
  const siblingProduct = await createProduct('Other product in same organisation');
  const siblingRelease = await createRelease(siblingProduct.id, 'Sibling release');
  const beforeInvalidLinks = await auditCount();
  for (const target of [siblingRelease.id, foreignRelease.id]) {
    check((await request(`/requirements/${unlinked.id}`, { method: 'PATCH', body: { releaseId: target } })).status === 400, 'A requirement cannot be linked to a release in another product or organisation');
  }
  check((await request(`/requirements/${unlinked.id}`, { method: 'PATCH', token: tokens.Viewer, body: { releaseId: alternative.id } })).status === 403, 'A viewer cannot change release scope');
  check(!(await requirementRow(unlinked.id)).releaseId && await auditCount() === beforeInvalidLinks, 'Rejected release links leave requirement data and audit history unchanged');
  await ok(`/requirements/${unlinked.id}`, { method: 'PATCH', body: { releaseId: alternative.id } });
  check((await requirementRow(unlinked.id)).releaseId === alternative.id && (await ok(`/releases/${alternative.id}/work`)).delivery.requirements === 2, 'A planned release accepts a requirement and updates its linked-work view');

  const evidencedCheck = release.checks[0];
  const checkPath = `/releases/${release.id}/checks/${evidencedCheck.id}`;
  const changeCheck = (body, token = ownerToken) => ({ method: 'PATCH', body, token });
  check(release.checks.length === 8 && release.checks.every(item => !item.completed && !item.verifiedAt), 'A fresh release still has eight unverified checks');
  const noted = await ok(checkPath, changeCheck({ evidence: '  UAT report QA-42  ' }));
  check(noted.evidence === 'UAT report QA-42' && !noted.completed && noted.verifiedAt === null, 'Saving optional evidence does not mark an open check complete');
  const verified = await ok(checkPath, changeCheck({ completed: true }));
  check(verified.completed && verified.evidence === noted.evidence && verified.verifiedById === owner.id && verified.verifiedByName === 'Owner' && !!Date.parse(verified.verifiedAt), 'Completion records the authenticated verifier and timestamp without replacing evidence');
  check((await request(checkPath, changeCheck({ verifiedById: contributor.id }))).status === 400, 'Verification metadata cannot be provided by the client');
  check((await request(checkPath, changeCheck({ evidence: 'Changed without review' }))).status === 400, 'Signed evidence cannot change without explicit reverification');
  const reverified = await ok(checkPath, changeCheck({ evidence: 'UAT report QA-43', completed: true }, tokens.Contributor));
  check(reverified.evidence === 'UAT report QA-43' && reverified.verifiedById === contributor.id, 'Changing evidence with confirmation records the new authenticated verifier');
  const reopenedCheck = await ok(checkPath, changeCheck({ completed: false }));
  check(!reopenedCheck.completed && reopenedCheck.verifiedAt === null && reopenedCheck.verifiedById === null && reopenedCheck.evidence === reverified.evidence, 'Unchecking clears current attribution but preserves the evidence');
  await prisma.releaseCheck.update({ where: { id: evidencedCheck.id }, data: { completed: true } });
  const legacy = (await ok(`/products/${product.id}/releases`)).find(item => item.id === release.id).checks.find(item => item.id === evidencedCheck.id);
  check(legacy.completed && legacy.verifiedAt === null, 'Legacy completion is displayed without claiming a historical verifier');
  check((await ok(checkPath, changeCheck({ completed: true }))).verifiedById === owner.id, 'A legacy completed check can be verified without reopening it first');
  check((await request(checkPath, changeCheck({ evidence: 'Viewer edit' }, tokens.Viewer))).status === 403, 'Viewer cannot edit or verify check evidence');

  await completeChecks(release);
  const blockedReadyAudits = await auditCount();
  check((await request(`/releases/${release.id}`, { method: 'PATCH', body: { status: 'READY' } })).status === 400 && (await prisma.release.findUniqueOrThrow({ where: { id: release.id } })).status === 'PLANNING' && await auditCount() === blockedReadyAudits, 'Completed checklists cannot bypass unfinished shared work');
  await patchTask(indirect.id, { status: 'DONE' }); await patchTask(direct.id, { status: 'DONE' });
  check((await ok(`/releases/${release.id}/readiness`)).canMarkReady === true, 'Only completed shared delivery and all checklist checks permit Ready');
  await ok(`/releases/${release.id}`, { method: 'PATCH', body: { status: 'READY' } });
  check((await request(checkPath, changeCheck({ evidence: 'Changed after readiness', completed: true }))).status === 400, 'Ready status also locks evidence edits');
  check((await prisma.actionItem.findUniqueOrThrow({ where: { id: privateOwner.id } })).status === 'TODO', 'Unfinished private work does not block or change when a release becomes Ready');
  const beforeLockedLinks = await auditCount();
  for (const releaseId of [alternative.id, null]) {
    check((await request(`/requirements/${requirement.id}`, { method: 'PATCH', body: { releaseId } })).status === 400, 'Ready release scope cannot be moved or unlinked without returning to Planning');
  }
  check((await request(`/requirements/${unlinked.id}`, { method: 'PATCH', body: { releaseId: release.id } })).status === 400, 'A new requirement link cannot enter a Ready release');
  check((await request(`/products/${product.id}/requirements`, { method: 'POST', body: { title: 'Must not join Ready release', releaseId: release.id } })).status === 400, 'Creating a requirement cannot bypass a Ready release scope guard');
  check((await requirementRow(requirement.id)).releaseId === release.id && (await requirementRow(unlinked.id)).releaseId === alternative.id && await auditCount() === beforeLockedLinks, 'Closed-scope failures have no partial links or audit records');
  await ok(`/requirements/${requirement.id}`, { method: 'PATCH', body: { releaseId: release.id, title: 'Updated title in the same release' } });
  check((await requirementRow(requirement.id)).title === 'Updated title in the same release', 'An unchanged release link permits ordinary requirement edits');

  await patchTask(indirect.id, { status: 'IN_PROGRESS' });
  const reopenReadiness = await ok(`/releases/${release.id}/readiness`);
  check(reopenReadiness.status === 'READY' && reopenReadiness.delivery.outstanding === 1 && reopenReadiness.canMarkReady === false, 'Reopened work is reflected even after a release previously reached Ready');
  // Closed release scope includes task membership, not only the requirement's release field.
  const beforeMembershipDenials = await auditCount();
  const beforeTaskCount = await prisma.actionItem.count({ where: { productId: product.id } });
  const forbiddenScopeChanges = [
    [`/action-items/${direct.id}`, 'PATCH', { releaseId: null }],
    [`/action-items/${indirect.id}`, 'PATCH', { requirementId: null }],
    [`/action-items/${indirect.id}`, 'PATCH', { requirementId: elsewhere.id }],
    [`/action-items/${indirect.id}`, 'PATCH', { visibility: 'PRIVATE', assigneeId: null }],
    [`/action-items/${direct.id}`, 'DELETE', undefined],
    [`/products/${product.id}/action-items`, 'POST', { title: 'Must not enter Ready directly', visibility: 'SHARED', releaseId: release.id }],
    [`/products/${product.id}/action-items`, 'POST', { title: 'Must not enter Ready through requirement', visibility: 'SHARED', requirementId: requirement.id }],
    [`/action-items/${privateOwner.id}`, 'PATCH', { visibility: 'SHARED' }],
  ];
  for (const [path, method, body] of forbiddenScopeChanges) {
    const result = await request(path, { method, body });
    check(result.status === 400, `Closed task scope rejects ${method} ${path}: ${result.status}`);
  }
  const afterIndirect = await prisma.actionItem.findUniqueOrThrow({ where: { id: indirect.id } });
  check(afterIndirect.requirementId === requirement.id && afterIndirect.visibility === 'SHARED' && afterIndirect.assigneeId === contributor.id && await prisma.actionItem.count({ where: { productId: product.id } }) === beforeTaskCount && await auditCount() === beforeMembershipDenials, 'Denied membership changes cannot remove blockers, reassign data, create tasks or write audit entries');

  // Different link representations are valid if the actual closed release set stays unchanged.
  await patchTask(both.id, { releaseId: null });
  check((await prisma.actionItem.findUniqueOrThrow({ where: { id: both.id } })).requirementId === requirement.id, 'Removing a redundant direct link keeps the same inherited release membership');
  await patchTask(both.id, { releaseId: release.id, requirementId: null });
  check((await prisma.actionItem.findUniqueOrThrow({ where: { id: both.id } })).releaseId === release.id, 'Switching between inherited and direct links preserves closed membership');
  await patchTask(both.id, { requirementId: requirement.id });
  await patchTask(direct.id, { requirementId: elsewhere.id });
  await patchTask(direct.id, { requirementId: null });
  check((await ok(`/releases/${release.id}/work`)).delivery.total === 3, 'Changes involving a Planning release may retain an existing closed membership');

  const personal = await createTask(product.id, 'PRIVATE-PERSONAL-CLOSED-RELEASE', { releaseId: release.id, requirementId: requirement.id, visibility: 'PRIVATE' });
  await patchTask(personal.id, { requirementId: elsewhere.id, status: 'DONE' });
  await ok(`/action-items/${personal.id}`, { method: 'DELETE' });
  check((await ok(`/releases/${release.id}/work`)).delivery.total === 3 && !await prisma.actionItem.findUnique({ where: { id: personal.id } }), 'Private create, relink, completion and deletion stay outside shared release scope');

  // Workbook preview must explain blocked rows and commit must remain atomic.
  const currentIndirect = await prisma.actionItem.findUniqueOrThrow({ where: { id: indirect.id } });
  const invalidBatch = await writeWorkbook({
    Requirements: [{ Reference: 'REQ-CLOSED-SCOPE-ROLLBACK', Title: 'This requirement must not be imported' }],
    'Action Points': [
      workbookRow(currentIndirect, { Visibility: 'PRIVATE', 'Owner email': '' }),
      { Reference: 'TASK-CLOSED-SCOPE-NEW', Title: 'Must not join closed release from workbook', 'Requirement reference': `REQ-${requirement.id}`, Visibility: 'SHARED' },
    ],
  });
  const auditsBeforePreview = await auditCount();
  const receiptsBeforeInvalid = await prisma.workbookImport.count({ where: { productId: product.id } });
  const invalidPreview = await previewWorkbook(product.id, invalidBatch);
  check([2, 3].every(row => invalidPreview.issues.some(issue => issue.sheet === 'Action Points' && issue.row === row)), 'Workbook preview reports both closed-scope edits and newly attached shared tasks at their rows');
  check(await auditCount() === auditsBeforePreview, 'Closed-scope preview issues are read-only');
  const invalidCommit = await commitWorkbook(product.id, invalidBatch, invalidPreview);
  check(invalidCommit.status === 400 && !await prisma.requirement.findFirst({ where: { productId: product.id, externalRef: 'REQ-CLOSED-SCOPE-ROLLBACK' } }) && !await prisma.actionItem.findFirst({ where: { productId: product.id, externalRef: 'TASK-CLOSED-SCOPE-NEW' } }) && (await prisma.actionItem.findUniqueOrThrow({ where: { id: indirect.id } })).visibility === 'SHARED' && await prisma.workbookImport.count({ where: { productId: product.id } }) === receiptsBeforeInvalid && await auditCount() === auditsBeforePreview, 'An invalid linked-work batch rolls back all rows, audit and import receipts');

  const currentBoth = await prisma.actionItem.findUniqueOrThrow({ where: { id: both.id } });
  const equivalentBatch = await writeWorkbook({ 'Action Points': [workbookRow(currentBoth, { 'Requirement reference': '' })] });
  const equivalentPreview = await previewWorkbook(product.id, equivalentBatch);
  check(equivalentPreview.issues.length === 0, 'Workbook preview accepts an equivalent direct release link');
  const equivalentCommit = await commitWorkbook(product.id, equivalentBatch, equivalentPreview);
  const equivalentTask = await prisma.actionItem.findUniqueOrThrow({ where: { id: both.id } });
  check(equivalentCommit.status === 201 && equivalentTask.releaseId === release.id && equivalentTask.requirementId === null, 'Workbook updates retain an existing direct release link while changing a redundant parent link');
  await patchTask(both.id, { requirementId: requirement.id });
  const privateBatch = await writeWorkbook({ 'Action Points': [{ Reference: 'PRIVATE-WORKBOOK-CLOSED-SCOPE', Title: 'PRIVATE-WORKBOOK-CLOSED-MARKER', 'Requirement reference': `REQ-${requirement.id}`, Visibility: 'PRIVATE' }] });
  const privatePreview = await previewWorkbook(product.id, privateBatch);
  const privateCommit = await commitWorkbook(product.id, privateBatch, privatePreview);
  const teamWorkAfterPrivate = await ok(`/releases/${release.id}/work`);
  check(privatePreview.issues.length === 0 && privateCommit.status === 201 && teamWorkAfterPrivate.delivery.total === 3 && !JSON.stringify(teamWorkAfterPrivate).includes('PRIVATE-WORKBOOK-CLOSED-MARKER'), 'Private workbook rows remain usable without affecting or appearing in release delivery work');

  const beforeBlockedPublish = await auditCount();
  const deniedPublish = await request(`/releases/${release.id}`, { method: 'PATCH', body: { status: 'RELEASED' } });
  const deniedDeploy = await request(`/releases/${release.id}/deployments`, { method: 'POST', body: { environment: 'TEST' } });
  check(deniedPublish.status === 400 && deniedDeploy.status === 400 && (await prisma.deployment.count({ where: { releaseId: release.id } })) === 0 && await auditCount() === beforeBlockedPublish, 'Reopened delivery blocks publication and deployment planning without writes');
  await patchTask(indirect.id, { status: 'DONE' });
  const deployment = await ok(`/releases/${release.id}/deployments`, { method: 'POST', body: { environment: 'TEST', rollbackPlan: 'Restore the earlier build.' } });
  check(deployment.releaseId === release.id && deployment.status === 'PLANNED', 'Completed ready delivery permits deployment planning');
  await ok(`/releases/${release.id}`, { method: 'PATCH', body: { status: 'RELEASED' } });
  check((await request(`/requirements/${requirement.id}`, { method: 'PATCH', body: { releaseId: null } })).status === 400, 'Released scope remains protected from unlinking');
  const releasedAudits = await auditCount();
  check((await request(`/action-items/${direct.id}`, { method: 'PATCH', body: { releaseId: null } })).status === 400 && (await request(`/products/${product.id}/action-items`, { method: 'POST', body: { title: 'Must not add to Released', visibility: 'SHARED', requirementId: requirement.id } })).status === 400 && await auditCount() === releasedAudits, 'Released task membership is protected for removals and additions too');


  const empty = await createRelease(product.id, 'Manual empty release');
  await createTask(product.id, 'PRIVATE-EMPTY-RELEASE-WORK', { releaseId: empty.id, visibility: 'PRIVATE' });
  check((await request(`/releases/${empty.id}`, { method: 'PATCH', body: { status: 'READY' } })).status === 400, 'An empty manual release still requires its checklist');
  await completeChecks(empty);
  check((await ok(`/releases/${empty.id}/readiness`)).canMarkReady === true, 'A manual release does not require a linked requirement or shared task');
  await ok(`/releases/${empty.id}`, { method: 'PATCH', body: { status: 'READY' } });
  await ok(`/releases/${empty.id}`, { method: 'PATCH', body: { status: 'RELEASED' } });
  check((await prisma.release.findUniqueOrThrow({ where: { id: empty.id } })).status === 'RELEASED', 'The existing empty/manual release flow remains usable');

  // Historical READY records still need a real, complete checklist at publish/deploy time.
  for (const kind of ['missing', 'incomplete']) {
    const legacy = kind === 'missing'
      ? await prisma.release.create({ data: { organisationId, productId: product.id, version: 'Legacy Ready without checks', status: 'READY' } })
      : await createRelease(product.id, 'Legacy Ready with incomplete checks');
    if (kind === 'incomplete') await prisma.release.update({ where: { id: legacy.id }, data: { status: 'READY' } });
    const beforeLegacyRequests = await auditCount();
    const legacyReadiness = await ok(`/releases/${legacy.id}/readiness`);
    check(legacyReadiness.canMarkReady === false && legacyReadiness.delivery.outstanding === 0, `Legacy Ready with ${kind} checklist is not considered ready despite having no open tasks`);
    const legacyPublish = await request(`/releases/${legacy.id}`, { method: 'PATCH', body: { status: 'RELEASED' } });
    const legacyDeploy = await request(`/releases/${legacy.id}/deployments`, { method: 'POST', body: { environment: 'TEST' } });
    check(legacyPublish.status === 400 && legacyDeploy.status === 400, `Legacy Ready with ${kind} checklist cannot be published or deployed`);
    check((await prisma.release.findUniqueOrThrow({ where: { id: legacy.id } })).status === 'READY' && await prisma.deployment.count({ where: { releaseId: legacy.id } }) === 0 && await auditCount() === beforeLegacyRequests, `Rejected ${kind} checklist operations leave data and audit unchanged`);
  }

  // Reusing an automatic draft must not add scope to a release that has since closed.
  const autoProduct = await createProduct('Closed automatic draft scope');
  const autoRequirement = await createRequirement(autoProduct.id, 'Automatically completed requirement');
  const autoTask = await createTask(autoProduct.id, 'Automatically completed action', { requirementId: autoRequirement.id, status: 'DONE' });
  const autoDraft = await prisma.release.findUniqueOrThrow({ where: { id: autoTask.releaseDrafts[0].id }, include: { checks: true } });
  await ok(`/requirements/${autoRequirement.id}`, { method: 'PATCH', body: { releaseId: null } });
  await completeChecks(autoDraft);
  for (const status of ['READY', 'RELEASED']) {
    await ok(`/releases/${autoDraft.id}`, { method: 'PATCH', body: { status } });
    await patchTask(autoTask.id, { status: 'TODO' });
    const recompleted = await patchTask(autoTask.id, { status: 'DONE' });
    check(!recompleted.releaseDrafts.length && !(await requirementRow(autoRequirement.id)).releaseId && await prisma.release.count({ where: { productId: autoProduct.id } }) === 1, `Recompletion does not silently relink or duplicate a prior ${status} automatic release`);
  }

  const previewProduct = await createProduct('Release closes after workbook preview');
  const previewRelease = await createRelease(previewProduct.id, 'Initially Planning release');
  const previewRequirement = await createRequirement(previewProduct.id, 'Requirement for delayed workbook', { releaseId: previewRelease.id });
  const previewTask = await createTask(previewProduct.id, 'Completed action to retain', { requirementId: previewRequirement.id, status: 'DONE' });
  const beforeClosingTask = await prisma.actionItem.findUniqueOrThrow({ where: { id: previewTask.id } });
  const delayedBatch = await writeWorkbook({ 'Action Points': [workbookRow(beforeClosingTask, { 'Requirement reference': '' })] });
  const beforeClosingPreview = await previewWorkbook(previewProduct.id, delayedBatch);
  check(beforeClosingPreview.issues.length === 0, 'A Planning release scope change can receive a valid workbook preview');
  await completeChecks(previewRelease);
  await ok(`/releases/${previewRelease.id}`, { method: 'PATCH', body: { status: 'READY' } });
  const beforeDelayedCommit = await auditCount();
  const delayedCommit = await commitWorkbook(previewProduct.id, delayedBatch, beforeClosingPreview);
  check([400, 409].includes(delayedCommit.status) && (await prisma.actionItem.findUniqueOrThrow({ where: { id: previewTask.id } })).requirementId === previewRequirement.id && await prisma.workbookImport.count({ where: { productId: previewProduct.id } }) === 0 && await auditCount() === beforeDelayedCommit, 'Workbook commit rechecks release scope when it closes after a valid preview, without partial writes');

  // A failing audit must roll back a valid planning-scope reassignment too.
  const rollbackReq = await createRequirement(product.id, 'Planning link rollback', { releaseId: alternative.id });
  const rollbackTarget = await createRelease(product.id, 'Rollback destination');
  const beforeRollback = await auditCount();
  await prisma.$executeRawUnsafe(`CREATE FUNCTION test_release_work_rejection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Deliberate release link audit rejection'; RETURN NEW; END; $$`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER test_release_work_rejection BEFORE INSERT ON "AuditLog" FOR EACH ROW WHEN (NEW."entityType" = 'Requirement') EXECUTE FUNCTION test_release_work_rejection()`);
  try {
    const failed = await request(`/requirements/${rollbackReq.id}`, { method: 'PATCH', body: { releaseId: rollbackTarget.id } });
    check(failed.status === 500 && (await requirementRow(rollbackReq.id)).releaseId === alternative.id && await auditCount() === beforeRollback, 'An audit failure rolls back a requirement release reassignment');
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER test_release_work_rejection ON "AuditLog"');
    await prisma.$executeRawUnsafe('DROP FUNCTION test_release_work_rejection()');
  }
  await ok(`/requirements/${rollbackReq.id}`, { method: 'PATCH', body: { releaseId: rollbackTarget.id } });
  check((await requirementRow(rollbackReq.id)).releaseId === rollbackTarget.id, 'A failed planning-link transaction can be retried');

  // Hold the product, queue a reopen first, then queue Ready. The latter must recheck
  // current work after acquiring the lock instead of trusting an earlier snapshot.
  const racingProduct = await createProduct('Readiness concurrent reopen');
  const racingRelease = await createRelease(racingProduct.id, 'Race draft');
  const racingTask = await createTask(racingProduct.id, 'Task reopened before readiness', { releaseId: racingRelease.id, status: 'DONE' });
  await completeChecks(racingRelease);
  const [reopened, attemptedReady] = await orderedProductMutations(racingProduct.id,
    () => request(`/action-items/${racingTask.id}`, { method: 'PATCH', body: { status: 'TODO' } }),
    () => request(`/releases/${racingRelease.id}`, { method: 'PATCH', body: { status: 'READY' } }));
  check(reopened.status === 200 && attemptedReady.status === 400 && (await prisma.release.findUniqueOrThrow({ where: { id: racingRelease.id } })).status === 'PLANNING', 'A queued readiness change cannot race past an earlier task reopening');
  check((await ok(`/releases/${racingRelease.id}/work`)).delivery.outstanding === 1, 'Concurrent readiness rejection leaves the actual open delivery work visible');

  await patchTask(racingTask.id, { status: 'DONE' });
  const [markedReady, attemptedUnlink] = await orderedProductMutations(racingProduct.id,
    () => request(`/releases/${racingRelease.id}`, { method: 'PATCH', body: { status: 'READY' } }),
    () => request(`/action-items/${racingTask.id}`, { method: 'PATCH', body: { releaseId: null } }));
  check(markedReady.status === 200 && attemptedUnlink.status === 400 && (await prisma.actionItem.findUniqueOrThrow({ where: { id: racingTask.id } })).releaseId === racingRelease.id, 'A task unlink queued behind Ready rechecks the newly closed release scope');

  // Managed releases reuse the existing decision log as sign-off.
  const managedProduct = await createProduct('Release with accountable manager');
  await prisma.product.update({ where: { id: managedProduct.id }, data: { projectManagerId: contributor.id } });
  const managedRelease = await createRelease(managedProduct.id, 'Managed draft');
  const managedPath = `/releases/${managedRelease.id}`;
  await completeChecks(managedRelease);
  check((await request(managedPath, { method: 'PATCH', body: { status: 'READY' } })).status === 403, 'Another workspace writer cannot advance a managed release');
  check((await request(managedPath + '/decisions', { method: 'POST', body: { decision: 'GO', note: 'No delegated sign-off.' } })).status === 403, 'Another workspace writer cannot sign off a managed release');
  const manager = { token: tokens.Contributor };
  check((await request(managedPath, { ...manager, method: 'PATCH', body: { status: 'READY' } })).status === 400, 'Checklist alone does not approve a managed release');
  check((await ok(managedPath + '/readiness')).managerSignoffRequired, 'Readiness identifies a missing manager sign-off');
  await ok(managedPath + '/decisions', { ...manager, method: 'POST', body: { decision: 'GO', note: 'Accepted for release.' } });
  check((await ok(managedPath + '/readiness')).canMarkReady, 'A complete managed release becomes ready after sign-off');
  await ok(managedPath, { ...manager, method: 'PATCH', body: { status: 'READY' } });
  await ok(managedPath + '/decisions', { ...manager, method: 'POST', body: { decision: 'NO_GO', note: 'A release blocker was raised.' } });
  check((await request(managedPath + '/deployments', { ...manager, method: 'POST', body: { environment: 'TEST' } })).status === 400, 'A later No Go prevents deployment planning');
  check((await request(managedPath, { ...manager, method: 'PATCH', body: { status: 'RELEASED' } })).status === 400, 'A later No Go prevents publishing despite Ready status');
  await ok(managedPath + '/decisions', { ...manager, method: 'POST', body: { decision: 'GO', note: 'The blocker has been resolved.' } });
  check((await ok(managedPath, { ...manager, method: 'PATCH', body: { status: 'RELEASED' } })).status === 'RELEASED', 'The project manager can publish after a new Go');

  const managedTask = await createTask(managedProduct.id, 'Managed workbook activity', {}, manager);
  const managedRow = await prisma.actionItem.findUniqueOrThrow({ where: { id: managedTask.id } });
  const attemptedClosure = await writeWorkbook({ 'Action Points': [workbookRow(managedRow, { Status: 'DONE' })] });
  const managedPreview = await ok(`/products/${managedProduct.id}/workbook/preview`, { ...manager, method: 'POST', body: upload(attemptedClosure) });
  check(managedPreview.issues.some(issue => /completion for manager review/.test(issue.message)), 'Workbook preview enforces managed task review');

  console.log(`PASS: ${checks} connected release work API/PostgreSQL integration checks.`);
} finally {
  try {
    for (const organisation of organisations) await prisma.organisation.delete({ where: { id: organisation.id } });
    for (const user of users) await prisma.user.delete({ where: { id: user.id } });
  } finally { await app.close(); }
}
