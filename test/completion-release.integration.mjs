/** HTTP/PostgreSQL checks: run only against a disposable, migrated local database after build. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
const require = createRequire(import.meta.url);
require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/database/prisma.service');
const { writeWorkbook } = require('../dist/workbook/workbook-file');
const ExcelJS = require('exceljs');
if (!process.env.DATABASE_URL || !['127.0.0.1', 'localhost'].includes(new URL(process.env.DATABASE_URL).hostname)) {
  throw new Error('Use a disposable local PostgreSQL database for completion release integration checks.');
}
process.env.JWT_SECRET = randomBytes(48).toString('hex');
const app = await NestFactory.create(AppModule, { logger: false });
app.setGlobalPrefix('api');
await app.listen(0, '127.0.0.1');
const base = `${await app.getUrl()}/api`;
const prisma = app.get(PrismaService);
const suffix = randomUUID();
const users = [], organisations = [];
let checks = 0, organisationId, ownerToken;
const tokens = {};
function check(condition, message) { assert.ok(condition, message); checks++; }
async function request(path, { method = 'GET', body, token = ownerToken, org = organisationId } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (org) headers['X-Organisation-Id'] = org;
  if (body !== undefined && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${base}${path}`, {
    method, headers, signal: AbortSignal.timeout(20000),
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const data = response.headers.get('content-type')?.includes('spreadsheetml')
    ? Buffer.from(await response.arrayBuffer()) : await response.json();
  return { status: response.status, data };
}
async function ok(path, options) {
  const response = await request(path, options);
  assert.ok(response.status >= 200 && response.status < 300, `${options?.method || 'GET'} ${path}: ${response.status} ${JSON.stringify(response.data)}`);
  return response.data;
}
const patchTask = (id, body, options = {}) => ok(`/action-items/${id}`, { method: 'PATCH', body, ...options });
const releases = productId => prisma.release.findMany({ where: { productId }, include: { checks: true }, orderBy: { version: 'asc' } });
const storedRequirement = id => prisma.requirement.findUniqueOrThrow({ where: { id } });
const audits = () => prisma.auditLog.count({ where: { organisationId } });
async function fixture(name) {
  const product = await ok('/products', { method: 'POST', body: { name: `Completion ${name}` } });
  const requirement = await ok(`/products/${product.id}/requirements`, { method: 'POST', body: { title: `${name} requirement`, acceptance: 'The acceptance conditions are independently verified.' } });
  return { product, requirement };
}
async function task(fixture, title, fields = {}, options = {}) {
  return ok(`/products/${fixture.product.id}/action-items`, {
    method: 'POST', body: { title, requirementId: fixture.requirement.id, visibility: 'SHARED', ...fields }, ...options,
  });
}
function upload(buffer, previewHash) {
  const form = new FormData(); form.append('file', new Blob([buffer]), 'completion.xlsx');
  if (previewHash) form.append('previewHash', previewHash);
  return form;
}
async function previewAndCommit(productId, buffer) {
  const path = `/products/${productId}/workbook`;
  const preview = await ok(`${path}/preview`, { method: 'POST', body: upload(buffer) });
  assert.deepEqual(preview.issues, [], `Workbook preview: ${JSON.stringify(preview.issues)}`);
  const committed = await ok(`${path}/commit`, { method: 'POST', body: upload(buffer, preview.previewHash) });
  return { committed, preview };
}
async function setExportedStatus(buffer, reference, status) {
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(buffer);
  const sheet = workbook.getWorksheet('Action Points');
  const headers = sheet.getRow(1).values;
  let found = false;
  sheet.eachRow((row, number) => {
    if (number > 1 && row.getCell(headers.indexOf('Reference')).text === reference) {
      row.getCell(headers.indexOf('Status')).value = status; found = true;
    }
  });
  assert.ok(found, `Export contains ${reference}`);
  return Buffer.from(await workbook.xlsx.writeBuffer());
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
  throw new Error(`Expected ${count} blocked Product mutations before releasing the test barrier.`);
}

try {
  for (const name of ['Owner', 'Contributor', 'Viewer', 'Outsider']) {
    const registered = await ok('/auth/register', {
      method: 'POST', token: '', org: '',
      body: { email: `completion-${name.toLowerCase()}-${suffix}@example.test`, name, password: randomBytes(24).toString('hex') },
    });
    users.push(registered.user); tokens[name] = registered.accessToken;
  }
  ownerToken = tokens.Owner;
  const [owner, contributor, viewer, outsider] = users;
  const organisation = await prisma.organisation.create({ data: { name: 'Completion verification', slug: `completion-${suffix}` } });
  organisations.push(organisation); organisationId = organisation.id;
  await prisma.membership.createMany({ data: [
    { organisationId, userId: owner.id, role: 'OWNER' },
    { organisationId, userId: contributor.id, role: 'CONTRIBUTOR' },
    { organisationId, userId: viewer.id, role: 'VIEWER' },
  ] });
  const other = await prisma.organisation.create({ data: { name: 'Separate completion workspace', slug: `completion-other-${suffix}` } });
  organisations.push(other);
  await prisma.membership.create({ data: { organisationId: other.id, userId: outsider.id, role: 'OWNER' } });

  const standard = await fixture('Last shared task');
  check((await releases(standard.product.id)).length === 0, 'A requirement with no tasks does not create a draft');
  const first = await task(standard, 'First shared task');
  const last = await task(standard, 'Final shared task');
  const privateTask = await task(standard, 'PRIVATE-COMPLETION-MARKER', { visibility: 'PRIVATE' });
  const firstResult = await patchTask(first.id, { status: 'DONE' });
  check((await releases(standard.product.id)).length === 0 && firstResult.releaseDrafts.length === 0, 'Completing one of several shared tasks creates no draft');
  const lastResult = await patchTask(last.id, { status: 'DONE' }, { token: tokens.Contributor });
  const [draft] = await releases(standard.product.id);
  check(!!draft && (await releases(standard.product.id)).length === 1 && lastResult.releaseDrafts.length === 1 && lastResult.releaseDrafts[0].id === draft.id, 'The final shared completion creates and returns exactly one draft');
  check(draft.status === 'PLANNING' && draft.checks.length === 8 && draft.checks.every(item => !item.completed), 'Automatic draft retains all eight unfinished readiness checks');
  check(draft.sourceRequirementId === standard.requirement.id && (await storedRequirement(standard.requirement.id)).releaseId === draft.id, 'Draft is linked to its source requirement');
  check((await storedRequirement(standard.requirement.id)).status === 'DISCOVERY' && (await prisma.actionItem.findUniqueOrThrow({ where: { id: privateTask.id } })).status === 'TODO', 'Completion neither marks the requirement shipped nor changes private work');
  const publicAudits = await prisma.auditLog.findMany({ where: { organisationId, entityType: 'Release', entityId: draft.id } });
  check(publicAudits.length > 0 && !JSON.stringify(publicAudits).includes('PRIVATE-COMPLETION-MARKER'), 'Automatic release audit exists and contains no private task details');
  check((await patchTask(last.id, { status: 'DONE' })).releaseDrafts.length === 0 && (await releases(standard.product.id)).length === 1, 'Repeated Done saves do not create another draft');
  await patchTask(last.id, { status: 'TODO' }); await patchTask(last.id, { status: 'DONE' });
  check((await releases(standard.product.id)).length === 1 && (await storedRequirement(standard.requirement.id)).releaseId === draft.id, 'Reopening and completing work retains the existing draft');
  await ok(`/releases/${draft.id}`, { method: 'PATCH', body: { version: 'Reviewed delivery version' } });
  await ok(`/requirements/${standard.requirement.id}`, { method: 'PATCH', body: { releaseId: null } });
  await patchTask(last.id, { status: 'IN_PROGRESS' }); await patchTask(last.id, { status: 'DONE' });
  check((await releases(standard.product.id)).length === 1 && (await storedRequirement(standard.requirement.id)).releaseId === draft.id && (await releases(standard.product.id))[0].version === 'Reviewed delivery version', 'Unlinking and renaming cannot bypass draft idempotence');
  check((await request(`/releases/${draft.id}`, { method: 'PATCH', body: { status: 'READY' } })).status === 400, 'Incomplete automatic draft cannot become Ready');
  check((await request(`/releases/${draft.id}`, { method: 'PATCH', body: { status: 'RELEASED' } })).status === 400, 'Automatic draft cannot skip Ready and become Released');

  const privateOnly = await fixture('Private completion');
  const hidden = await task(privateOnly, 'Private task only', { visibility: 'PRIVATE' });
  await patchTask(hidden.id, { status: 'DONE' });
  check((await releases(privateOnly.product.id)).length === 0 && !(await storedRequirement(privateOnly.requirement.id)).releaseId, 'A private completion does not trigger a shared release');
  const privateBefore = await audits();
  check((await request(`/action-items/${hidden.id}`, { method: 'PATCH', token: tokens.Contributor, body: { status: 'TODO' } })).status === 404 && await audits() === privateBefore, 'Other members cannot mutate a private task or produce its audit');
  await task(privateOnly, 'Standalone completed task', { requirementId: null, status: 'DONE' });
  check((await releases(privateOnly.product.id)).length === 0, 'A completed standalone task creates no release');
  const completedAtCreation = await task(privateOnly, 'New shared task already complete', { status: 'DONE' });
  check(completedAtCreation.releaseDrafts.length === 1 && (await releases(privateOnly.product.id)).length === 1, 'Creating the only shared task as Done prepares a draft');

  const manual = await fixture('Existing release');
  const planned = await ok(`/products/${manual.product.id}/releases`, { method: 'POST', body: { version: 'v2.3.0' } });
  await ok(`/requirements/${manual.requirement.id}`, { method: 'PATCH', body: { releaseId: planned.id } });
  const manualTask = await task(manual, 'Task for planned release');
  check((await patchTask(manualTask.id, { status: 'DONE' })).releaseDrafts.length === 0 && (await releases(manual.product.id)).length === 1 && (await storedRequirement(manual.requirement.id)).releaseId === planned.id, 'A manually selected release is retained without an extra draft');

  const bulk = await fixture('Bulk completion');
  const bulkFirst = await task(bulk, 'Bulk task one'); const bulkLast = await task(bulk, 'Bulk task two');
  const secondRequirement = await ok(`/products/${bulk.product.id}/requirements`, { method: 'POST', body: { title: 'Second bulk requirement' } });
  const bulkOther = await task({ ...bulk, requirement: secondRequirement }, 'Second requirement task');
  const bulkResult = await ok(`/products/${bulk.product.id}/action-items/bulk-update`, { method: 'POST', body: { ids: [bulkFirst.id, bulkLast.id, bulkOther.id], status: 'DONE' } });
  const bulkDrafts = await releases(bulk.product.id);
  check(bulkResult.updated === 3 && bulkResult.releaseDrafts.length === 2 && bulkDrafts.length === 2, 'Bulk completion creates one draft per completed requirement');
  check(new Set(bulkDrafts.map(item => item.version)).size === 2 && bulkDrafts.every(item => /^Draft \d+$/.test(item.version)), 'Automatic draft labels are distinct editable sequences');

  const concurrent = await fixture('Concurrent completion');
  const racingFirst = await task(concurrent, 'Concurrent first task'); const racingLast = await task(concurrent, 'Concurrent final task');
  const results = await Promise.all([patchTask(racingFirst.id, { status: 'DONE' }), patchTask(racingLast.id, { status: 'DONE' }, { token: tokens.Contributor })]);
  const concurrentDrafts = await releases(concurrent.product.id);
  check(results.reduce((sum, result) => sum + result.releaseDrafts.length, 0) === 1 && concurrentDrafts.length === 1 && (await storedRequirement(concurrent.requirement.id)).releaseId === concurrentDrafts[0].id, 'Concurrent final completions neither miss nor duplicate the draft');

  // A SERIALIZABLE workbook snapshot begins while a READ COMMITTED task request is
  // queued ahead of it. SELECT FOR UPDATE alone cannot make that snapshot fresh.
  const mixed = await fixture('Mixed transaction completion');
  const mixedFirst = await task(mixed, 'Mixed first task'); const mixedLast = await task(mixed, 'Mixed final task');
  const productBeforeMixed = await prisma.product.findUniqueOrThrow({ where: { id: mixed.product.id } });
  const mixedWorkbook = await writeWorkbook({ 'Action Points': [{
    Reference: `TASK-${mixedLast.id}`, 'Requirement reference': `REQ-${mixed.requirement.id}`,
    Title: mixedLast.title, Status: 'DONE', Visibility: 'SHARED',
    'Record ID': mixedLast.id, 'Updated at': mixedLast.updatedAt,
  }] });
  const mixedPath = `/products/${mixed.product.id}/workbook`;
  const mixedPreview = await ok(`${mixedPath}/preview`, { method: 'POST', body: upload(mixedWorkbook) });
  assert.deepEqual(mixedPreview.issues, []);
  let releaseBarrier, markLocked;
  const barrier = new Promise(resolve => { releaseBarrier = resolve; });
  const locked = new Promise(resolve => { markLocked = resolve; });
  const holder = prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Product" WHERE "id" = ${mixed.product.id} FOR UPDATE`;
    markLocked(); await barrier;
  }, { timeout: 15000 });
  let firstRequest, workbookRequest;
  try {
    await Promise.race([locked, holder.then(() => { throw new Error('The barrier ended before acquiring its lock.'); })]);
    firstRequest = request(`/action-items/${mixedFirst.id}`, { method: 'PATCH', body: { status: 'DONE' } });
    await waitForProductLockWaiters(1);
    workbookRequest = request(`${mixedPath}/commit`, { method: 'POST', body: upload(mixedWorkbook, mixedPreview.previewHash) });
    await waitForProductLockWaiters(2);
  } finally {
    releaseBarrier();
    await holder;
    // Also drain any request already queued if observing the barrier failed.
    await Promise.allSettled([firstRequest, workbookRequest].filter(Boolean));
  }
  const [mixedFirstResult, mixedWorkbookResult] = await Promise.all([firstRequest, workbookRequest]);
  check(mixedFirstResult.status === 200 && [201, 409].includes(mixedWorkbookResult.status), `Mixed task/workbook completion returns success or a retryable conflict: ${mixedFirstResult.status}, ${mixedWorkbookResult.status}`);
  if (mixedWorkbookResult.status === 409) {
    check((await prisma.actionItem.findUniqueOrThrow({ where: { id: mixedLast.id } })).status === 'TODO' && (await releases(mixed.product.id)).length === 0, 'A stale workbook transaction rolls back its completion before asking for a fresh preview');
    await previewAndCommit(mixed.product.id, mixedWorkbook);
  }
  const mixedTasks = await prisma.actionItem.findMany({ where: { id: { in: [mixedFirst.id, mixedLast.id] } }, select: { status: true } });
  check(mixedTasks.length === 2 && mixedTasks.every(item => item.status === 'DONE'), 'Both mixed-transaction completions persist after any required retry');
  const mixedDrafts = await releases(mixed.product.id);
  check(mixedDrafts.length === 1 && (await storedRequirement(mixed.requirement.id)).releaseId === mixedDrafts[0].id,
    `A workbook queued behind a task completion cannot miss the release draft (workbook status ${mixedWorkbookResult.status}; drafts ${mixedDrafts.length})`);
  check((await prisma.product.findUniqueOrThrow({ where: { id: mixed.product.id } })).updatedAt.getTime() === productBeforeMixed.updatedAt.getTime(), 'Mutation locking does not change the product modification timestamp');

  const deletion = await fixture('Deletion is not completion');
  const doneBefore = await task(deletion, 'Previously completed task');
  const unfinished = await task(deletion, 'Unfinished task to remove');
  await patchTask(doneBefore.id, { status: 'DONE' });
  await ok(`/action-items/${unfinished.id}`, { method: 'DELETE' });
  check((await releases(deletion.product.id)).length === 0, 'Deleting an unfinished task does not count as completing it');

  const guarded = await fixture('Access boundaries');
  const guardedTask = await task(guarded, 'Protected completion');
  const beforeDenied = await audits();
  for (const [token, org, status] of [[tokens.Viewer, organisationId, 403], [tokens.Outsider, organisationId, 403], [tokens.Outsider, other.id, 404], ['', organisationId, 401]]) {
    check((await request(`/action-items/${guardedTask.id}`, { method: 'PATCH', token, org, body: { status: 'DONE' } })).status === status, `Completion denies invalid access with ${status}`);
  }
  check((await prisma.actionItem.findUniqueOrThrow({ where: { id: guardedTask.id } })).status === 'TODO' && (await releases(guarded.product.id)).length === 0 && await audits() === beforeDenied, 'Denied completion leaves task, release and audits unchanged');
  const wrongBulk = await request(`/products/${guarded.product.id}/action-items/bulk-update`, { method: 'POST', body: { ids: [guardedTask.id, bulkFirst.id], status: 'DONE' } });
  check(wrongBulk.status === 400 && (await prisma.actionItem.findUniqueOrThrow({ where: { id: guardedTask.id } })).status === 'TODO', 'Cross-product bulk completion cannot partially apply');

  const workbookProduct = await ok('/products', { method: 'POST', body: { name: 'Workbook final-state completion' } });
  const workbookPath = `/products/${workbookProduct.id}/workbook`;
  const initial = await writeWorkbook({
    Requirements: [{ Reference: 'REQ-BATCH', Title: 'Workbook delivery requirement' }],
    'Action Points': [
      { Reference: 'TASK-DONE', 'Requirement reference': 'REQ-BATCH', Title: 'Completed row comes first', Visibility: 'SHARED', Status: 'DONE' },
      { Reference: 'TASK-TODO', 'Requirement reference': 'REQ-BATCH', Title: 'Unfinished row comes later', Visibility: 'SHARED', Status: 'TODO' },
    ],
  });
  const { committed: initialResult } = await previewAndCommit(workbookProduct.id, initial);
  check(initialResult.releaseDrafts.length === 0 && (await releases(workbookProduct.id)).length === 0, 'Workbook checks the final batch state, not an intermediate completed row');
  const exported = await ok(`${workbookPath}/export`);
  const completedWorkbook = await setExportedStatus(exported, 'TASK-TODO', 'DONE');
  const { committed: workbookResult, preview } = await previewAndCommit(workbookProduct.id, completedWorkbook);
  const workbookRequirement = await prisma.requirement.findFirstOrThrow({ where: { productId: workbookProduct.id, externalRef: 'REQ-BATCH' } });
  check(workbookResult.releaseDrafts.length === 1 && (await releases(workbookProduct.id)).length === 1 && workbookRequirement.releaseId === workbookResult.releaseDrafts[0].id, 'Completing the last shared task in an imported update creates the linked draft');
  const beforeReplay = await audits();
  const replay = await ok(`${workbookPath}/commit`, { method: 'POST', body: upload(completedWorkbook, preview.previewHash) });
  check(replay.alreadyImported && (await releases(workbookProduct.id)).length === 1 && await audits() === beforeReplay, 'Workbook replay does not duplicate release, task or audit writes');

  // Inject failures at two points inside the real transaction, including after a draft insert.
  for (const target of ['Release', 'AuditLog']) {
    const rollback = await fixture(`${target} rollback`);
    const rollbackTask = await task(rollback, 'Task must roll back');
    const beforeFailure = await audits();
    await prisma.$executeRawUnsafe(`CREATE FUNCTION test_completion_release_rejection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Deliberate completion transaction rejection'; RETURN NEW; END; $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER test_completion_release_rejection BEFORE INSERT ON "${target}" FOR EACH ROW ${target === 'AuditLog' ? `WHEN (NEW."entityType" = 'Release')` : ''} EXECUTE FUNCTION test_completion_release_rejection()`);
    try {
      const failed = await request(`/action-items/${rollbackTask.id}`, { method: 'PATCH', body: { status: 'DONE' } });
      check(failed.status === 500 && (await prisma.actionItem.findUniqueOrThrow({ where: { id: rollbackTask.id } })).status === 'TODO' && (await releases(rollback.product.id)).length === 0 && !(await storedRequirement(rollback.requirement.id)).releaseId && await audits() === beforeFailure, `${target} failure rolls back the task, release, link and all audit entries`);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER test_completion_release_rejection ON "${target}"`);
      await prisma.$executeRawUnsafe('DROP FUNCTION test_completion_release_rejection()');
    }
    check((await patchTask(rollbackTask.id, { status: 'DONE' })).releaseDrafts.length === 1, `${target} rollback can be retried successfully`);
  }

  console.log(`PASS: ${checks} completion release API/PostgreSQL integration checks.`);
} finally {
  try {
    for (const organisation of organisations) await prisma.organisation.delete({ where: { id: organisation.id } });
    for (const user of users) await prisma.user.delete({ where: { id: user.id } });
  } finally { await app.close(); }
}
