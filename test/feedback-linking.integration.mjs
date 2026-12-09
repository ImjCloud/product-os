/** Feedback → requirement → release checks against a disposable local PostgreSQL database. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
const require = createRequire(import.meta.url);
require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/database/prisma.service');
if (!process.env.DATABASE_URL || !['127.0.0.1', 'localhost'].includes(new URL(process.env.DATABASE_URL).hostname)) throw new Error('Use a disposable local PostgreSQL database for feedback linking checks.');
process.env.JWT_SECRET = randomBytes(48).toString('hex');
const app = await NestFactory.create(AppModule, { logger: false });
app.setGlobalPrefix('api');
await app.listen(0, '127.0.0.1');
const base = `${await app.getUrl()}/api`;
const prisma = app.get(PrismaService);
const suffix = randomUUID();
const users = [], organisations = [], tokens = {};
let organisationId, ownerToken, checks = 0;
function check(condition, message) { assert.ok(condition, message); checks++; }
async function request(path, { method = 'GET', body, token = ownerToken, org = organisationId } = {}) {
  const response = await fetch(`${base}${path}`, {
    method, signal: AbortSignal.timeout(20000),
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(org ? { 'X-Organisation-Id': org } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}
async function ok(path, options) {
  const result = await request(path, options);
  assert.ok(result.status >= 200 && result.status < 300, `${options?.method || 'GET'} ${path}: ${result.status} ${JSON.stringify(result.data)}`);
  return result.data;
}
const createProduct = name => ok('/products', { method: 'POST', body: { name } });
const createFeedback = (productId, text, fields = {}) => ok(`/products/${productId}/feedback`, { method: 'POST', body: { text, ...fields } });
const createRequirement = (productId, title, fields = {}) => ok(`/products/${productId}/requirements`, { method: 'POST', body: { title, ...fields } });
const patch = (id, body, options = {}) => request(`/feedback/${id}`, { method: 'PATCH', body, ...options });
const convert = (id, body, options = {}) => request(`/feedback/${id}/requirement`, { method: 'POST', body, ...options });
const detail = (id, options) => ok(`/feedback/${id}/detail`, options);
const row = id => prisma.feedback.findUniqueOrThrow({ where: { id } });
const auditCount = () => prisma.auditLog.count({ where: { organisationId } });

async function waitForProductWaiters(count) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const [value] = await prisma.$queryRaw`SELECT count(*)::integer AS count FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state = 'active' AND wait_event_type = 'Lock' AND query LIKE '%"Product"%'`;
    if (value.count >= count) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Expected ${count} blocked product writers.`);
}
async function orderedWrites(productId, first, second) {
  let unlock, locked;
  const barrier = new Promise(resolve => { unlock = resolve; });
  const acquired = new Promise(resolve => { locked = resolve; });
  const holder = prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Product" WHERE "id" = ${productId} FOR UPDATE`;
    locked(); await barrier;
  }, { timeout: 15000 });
  let firstRequest, secondRequest;
  try {
    await Promise.race([acquired, holder.then(() => { throw new Error('Product barrier ended early.'); })]);
    firstRequest = first(); await waitForProductWaiters(1);
    secondRequest = second(); await waitForProductWaiters(2);
    unlock(); await holder;
    return await Promise.all([firstRequest, secondRequest]);
  } finally { unlock(); await Promise.allSettled([holder, firstRequest, secondRequest].filter(Boolean)); }
}
try {
  for (const name of ['Owner', 'Contributor', 'Viewer', 'Outsider']) {
    const created = await ok('/auth/register', { method: 'POST', body: { email: `feedback-${name.toLowerCase()}-${suffix}@example.test`, name, password: randomBytes(18).toString('hex') }, token: null, org: null });
    users.push(created.user); tokens[name] = created.accessToken;
  }
  ownerToken = tokens.Owner;
  const organisation = (await ok('/organisations', { method: 'POST', body: { name: `Feedback links ${suffix}` }, org: null })).organisation;
  organisations.push(organisation); organisationId = organisation.id;
  for (const [name, role] of [['Contributor', 'CONTRIBUTOR'], ['Viewer', 'VIEWER']]) await prisma.membership.create({ data: { organisationId, userId: users.find(user => user.name === name).id, role } });
  const otherOrganisation = (await ok('/organisations', { method: 'POST', body: { name: `Other feedback ${suffix}` }, token: tokens.Outsider, org: null })).organisation;
  organisations.push(otherOrganisation);
  const product = await createProduct('Connected feedback work');
  const secondProduct = await createProduct('Separate feedback product');
  const foreignProduct = await ok('/products', { method: 'POST', body: { name: 'Foreign feedback product' }, token: tokens.Outsider, org: otherOrganisation.id });
  const foreignRequirement = await ok(`/products/${foreignProduct.id}/requirements`, { method: 'POST', body: { title: 'FOREIGN REQUIREMENT CONTENT' }, token: tokens.Outsider, org: otherOrganisation.id });
  const otherRequirement = await createRequirement(secondProduct.id, 'OTHER PRODUCT REQUIREMENT CONTENT');
  const manualRequirement = await createRequirement(product.id, 'Manual delivery requirement');
  const release = await ok(`/products/${product.id}/releases`, { method: 'POST', body: { version: 'Feedback delivery release' } });
  await ok(`/requirements/${manualRequirement.id}`, { method: 'PATCH', body: { releaseId: release.id } });
  const source = await createFeedback(product.id, 'Users cannot understand the first setup step.', { source: 'Customer interview', severity: 'CRITICAL', owner: 'Delivery owner', dueAt: '2030-05-18T00:00:00.000Z', sourceUrl: 'https://example.test/customer-feedback' });
  await ok(`/feedback/${source.id}`, { method: 'PATCH', body: { status: 'IN_PROGRESS' } });

  check((await request(`/feedback/${source.id}/detail`, { token: null })).status === 401, 'Feedback detail requires authentication');
  check((await request(`/feedback/${source.id}/detail`, { token: tokens.Outsider })).status === 403, 'Feedback detail requires current organisation membership');
  check((await request(`/feedback/${source.id}/detail`, { token: tokens.Outsider, org: otherOrganisation.id })).status === 404, 'Foreign-organisation records are not disclosed');
  const initial = await detail(source.id);
  check(initial.requirementId === null && initial.requirement === null && initial.sourceUrl.includes('customer-feedback'), 'Unlinked feedback retains its source data and explicit empty relationship');
  const initialList = await ok(`/products/${product.id}/feedback`);
  check(initialList.length === 1 && initialList[0].requirement === null, 'The existing feedback list remains an array with explicit link metadata');
  check((await request(`/products/${product.id}/feedback`, { method: 'POST', body: { text: 'Unsafe clickable source', sourceUrl: 'javascript:alert(1)' } })).status === 400 && await prisma.feedback.count({ where: { productId: product.id } }) === 1, 'New feedback rejects non-HTTP source URLs before saving');

  const beforeInvalid = await auditCount();
  for (const requirementId of [otherRequirement.id, foreignRequirement.id, 'missing-requirement', '', ' ']) {
    check((await patch(source.id, { requirementId })).status === 400, `Invalid requirement link ${requirementId || '(empty)'} is rejected`);
  }
  check((await patch(source.id, { requirementId: manualRequirement.id, organisationId: otherOrganisation.id })).status === 400, 'Link update rejects injected scope');
  check((await patch(source.id, { requirementId: manualRequirement.id }, { token: tokens.Viewer })).status === 403, 'Viewer cannot change feedback links');
  check((await convert(source.id, { title: 'Viewer cannot create' }, { token: tokens.Viewer })).status === 403, 'Viewer cannot create a requirement from feedback');
  check((await convert(source.id, { title: 'Foreign cannot create' }, { token: tokens.Outsider, org: otherOrganisation.id })).status === 404, 'Conversion cannot locate another organisation’s feedback');
  check((await row(source.id)).requirementId === null && await auditCount() === beforeInvalid, 'Rejected operations leave links and audits unchanged');

  const linked = await patch(source.id, { requirementId: manualRequirement.id });
  check(linked.status === 200 && linked.data.requirement?.id === manualRequirement.id && linked.data.requirement.release?.id === release.id, 'Feedback links to a requirement and exposes its release identity');
  check(!Object.hasOwn(linked.data.requirement, 'organisationId') && !Object.hasOwn(linked.data.requirement.release, 'productId'), 'Nested link metadata exposes only the intended display fields');
  const sourceList = await ok(`/products/${product.id}/feedback`);
  const viewerDetail = await detail(source.id, { token: tokens.Viewer });
  check(sourceList[0].requirement.id === manualRequirement.id && viewerDetail.requirement.release.version === release.version, 'List and read-only detail expose the same relationship');
  const requirementDetail = await ok(`/requirements/${manualRequirement.id}/detail`);
  check(requirementDetail.sourceFeedbackTotal === 1 && requirementDetail.sourceFeedback[0].id === source.id && Array.isArray(requirementDetail.actionItems) && Array.isArray(requirementDetail.comments), 'Requirement detail adds source feedback while preserving existing sections');
  check(requirementDetail.sourceFeedback[0].source === 'Customer interview' && requirementDetail.sourceFeedback[0].status === 'IN_PROGRESS', 'Source feedback keeps its original context and status');
  const beforeRepeat = await row(source.id), repeatAudits = await auditCount();
  await patch(source.id, { requirementId: manualRequirement.id });
  check((await row(source.id)).updatedAt.getTime() === beforeRepeat.updatedAt.getTime() && await auditCount() === repeatAudits, 'Submitting an unchanged link does not update the record or add audit noise');
  const existingCount = await prisma.requirement.count({ where: { productId: product.id } });
  const alreadyLinked = await convert(source.id, { title: 'Do not duplicate an already linked requirement' });
  check(alreadyLinked.status === 201 && alreadyLinked.data.created === false && alreadyLinked.data.requirement.id === manualRequirement.id && alreadyLinked.data.requirement.release.id === release.id && await prisma.requirement.count({ where: { productId: product.id } }) === existingCount && await auditCount() === repeatAudits, 'Conversion of already linked feedback returns its existing requirement without writes');

  for (const item of release.checks) await ok(`/releases/${release.id}/checks/${item.id}`, { method: 'PATCH', body: { completed: true } });
  await ok(`/releases/${release.id}`, { method: 'PATCH', body: { status: 'READY' } });
  const unlinked = await patch(source.id, { requirementId: null });
  check(unlinked.status === 200 && unlinked.data.requirement === null && unlinked.data.status === 'IN_PROGRESS', 'Source metadata can be unlinked from a ready requirement without changing feedback status');
  await patch(source.id, { requirementId: manualRequirement.id });
  check((await ok(`/releases/${release.id}/readiness`)).canMarkReady === true, 'Linking source evidence does not change the closed release delivery scope');
  await patch(source.id, { requirementId: null });
  check((await ok(`/requirements/${manualRequirement.id}/detail`)).sourceFeedbackTotal === 0, 'Unlinking removes the reverse relationship immediately');
  check(await prisma.auditLog.count({ where: { organisationId, entityId: source.id, action: 'REQUIREMENT_UNLINKED' } }) === 2, 'Source unlink operations are explicitly recorded in audit history');

  const badCount = await prisma.requirement.count({ where: { productId: product.id } }), badAudits = await auditCount();
  for (const body of [{ title: 'x' }, { title: 'A valid title', releaseId: release.id }, { title: 'A valid title', productId: secondProduct.id }, { title: 'A valid title', dueAt: 'tomorrow' }]) {
    check((await convert(source.id, body)).status === 400, 'Conversion validates the normal requirement fields and disallows workflow/scope injection');
  }
  check(await prisma.requirement.count({ where: { productId: product.id } }) === badCount && await auditCount() === badAudits, 'Malformed conversion leaves requirements and audit untouched');
  const converted = await convert(source.id, { title: 'Explain the first onboarding step', acceptance: 'A new user can complete setup unaided.' }, { token: tokens.Contributor });
  const created = converted.data.requirement;
  check(converted.status === 201 && converted.data.created === true && created.status === 'DISCOVERY' && created.release === null && typeof created.riceScore === 'number', 'Contributor conversion creates a normal Discovery requirement with existing defaults');
  check(created.problem === source.text && created.owner === source.owner && created.priority === 'URGENT' && created.dueAt === source.dueAt && created.acceptance.includes('unaided'), 'Conversion preserves source problem, owner and date and maps severity to priority');
  check((await row(source.id)).requirementId === created.id && (await row(source.id)).status === 'IN_PROGRESS', 'Source linkage is atomic and does not mark feedback done');
  const createdAudit = await prisma.auditLog.findFirst({ where: { organisationId, entityId: created.id, action: 'CREATED_FROM_FEEDBACK' } });
  check(createdAudit?.after?.sourceFeedbackId === source.id && await prisma.auditLog.count({ where: { organisationId, entityId: source.id, action: 'REQUIREMENT_LINKED' } }) >= 1, 'Creation and source linkage are both audited with the source ID');
  const beforeReplay = await auditCount();
  const replay = await convert(source.id, { title: 'Repeated button click must not rename' });
  check(replay.data.created === false && replay.data.requirement.id === created.id && replay.data.requirement.title === created.title && await auditCount() === beforeReplay, 'Repeated conversion neither duplicates nor overwrites the linked requirement');

  const explicitSource = await createFeedback(product.id, 'Explicit fields can clear inherited metadata.', { owner: 'Inherited owner', dueAt: '2030-05-20T00:00:00.000Z', severity: 'CRITICAL' });
  const explicit = await convert(explicitSource.id, { title: 'Explicit minimal requirement', owner: null, dueAt: null, priority: 'LOW', problem: '' });
  check(explicit.data.created && explicit.data.requirement.owner === null && explicit.data.requirement.dueAt === null && explicit.data.requirement.priority === 'LOW' && explicit.data.requirement.problem === '', 'Explicit optional values override inherited defaults, including null and empty context');

  const parallelSource = await createFeedback(product.id, 'Concurrent clicks should produce exactly one requirement.');
  const beforeParallel = await prisma.requirement.count({ where: { productId: product.id } });
  const parallel = await Promise.all(Array.from({ length: 5 }, (_, i) => convert(parallelSource.id, { title: `Concurrent requirement attempt ${i}` })));
  check(parallel.every(result => result.status === 201) && parallel.filter(result => result.data.created).length === 1 && new Set(parallel.map(result => result.data.requirement.id)).size === 1, 'Concurrent conversions return one created requirement and the same existing link to all callers');
  check(await prisma.requirement.count({ where: { productId: product.id } }) === beforeParallel + 1 && await prisma.auditLog.count({ where: { organisationId, entityId: parallelSource.id, action: 'REQUIREMENT_LINKED' } }) === 1, 'Concurrent conversion writes only one requirement and one source-link audit');

  const racingSource = await createFeedback(product.id, 'A manual link wins before a queued conversion.');
  const beforeRace = await prisma.requirement.count({ where: { productId: product.id } });
  const [manualRace, conversionRace] = await orderedWrites(product.id, () => patch(racingSource.id, { requirementId: manualRequirement.id }), () => convert(racingSource.id, { title: 'Must reuse the newer manual link' }));
  check(manualRace.status === 200 && conversionRace.data.created === false && conversionRace.data.requirement.id === manualRequirement.id && await prisma.requirement.count({ where: { productId: product.id } }) === beforeRace, 'A conversion waiting behind manual assignment rereads the current link under the shared product guard');

  const rollbackSource = await createFeedback(product.id, 'A failed audit must roll back both records.');
  const beforeRollbackCount = await prisma.requirement.count({ where: { productId: product.id } }), beforeRollbackAudit = await auditCount();
  await prisma.$executeRawUnsafe(`CREATE FUNCTION test_feedback_link_rejection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Deliberate feedback audit rejection'; RETURN NEW; END; $$`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER test_feedback_link_rejection BEFORE INSERT ON "AuditLog" FOR EACH ROW WHEN (NEW."entityType" = 'Feedback') EXECUTE FUNCTION test_feedback_link_rejection()`);
  try {
    check((await convert(rollbackSource.id, { title: 'Requirement must roll back with source audit' })).status === 500, 'Forced feedback audit failure rejects conversion');
    check((await row(rollbackSource.id)).requirementId === null && await prisma.requirement.count({ where: { productId: product.id } }) === beforeRollbackCount && await auditCount() === beforeRollbackAudit, 'Audit failure rolls back requirement creation, feedback linkage and prior audit together');
    check((await patch(rollbackSource.id, { requirementId: manualRequirement.id })).status === 500 && (await row(rollbackSource.id)).requirementId === null && await auditCount() === beforeRollbackAudit, 'Audit failure also rolls back ordinary source assignment');
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER test_feedback_link_rejection ON "AuditLog"');
    await prisma.$executeRawUnsafe('DROP FUNCTION test_feedback_link_rejection()');
  }
  check((await convert(rollbackSource.id, { title: 'Retry after a rolled back conversion' })).data.created === true, 'A rolled back conversion can safely be retried');

  const sourceTask = await ok(`/products/${product.id}/action-items`, { method: 'POST', body: { title: 'Original feedback follow-up', feedbackId: source.id, visibility: 'PRIVATE' } });
  await patch(source.id, { requirementId: created.id });
  check((await prisma.actionItem.findUniqueOrThrow({ where: { id: sourceTask.id } })).requirementId === null, 'Linking source feedback does not silently reparent its existing tasks');
  const deliveryTask = await ok(`/products/${product.id}/action-items`, { method: 'POST', body: { title: 'Build the clearer onboarding step', requirementId: created.id, visibility: 'SHARED' } });
  const completed = await ok(`/action-items/${deliveryTask.id}`, { method: 'PATCH', body: { status: 'DONE' } });
  const deliveredSource = await detail(source.id);
  check(completed.releaseDrafts.length === 1 && deliveredSource.requirement.release?.id === completed.releaseDrafts[0].id, 'Source feedback follows its requirement into the existing automatic release draft');
  check((await ok(`/releases/${completed.releaseDrafts[0].id}/work`)).requirements.some(requirement => requirement.id === created.id), 'The release’s linked-work view completes the feedback-to-delivery connection');
  await patch(source.id, { status: 'DONE' });
  const preserved = await prisma.requirement.findUniqueOrThrow({ where: { id: created.id }, include: { release: true } });
  check(preserved.status === 'DISCOVERY' && preserved.release.status === 'PLANNING', 'Resolving feedback does not automatically ship its requirement or publish the release');

  const paging = await createRequirement(product.id, 'Bounded source feedback requirement');
  await prisma.feedback.createMany({ data: Array.from({ length: 55 }, (_, i) => ({ organisationId, productId: product.id, requirementId: paging.id, text: `Related feedback ${i}`, occurredAt: new Date(Date.UTC(2031, 0, i + 1)) })) });
  const wrongProductSource = await prisma.feedback.create({ data: { organisationId, productId: secondProduct.id, requirementId: paging.id, text: 'WRONG-PRODUCT-SOURCE-MARKER' } });
  const wrongOrgSource = await prisma.feedback.create({ data: { organisationId: otherOrganisation.id, productId: foreignProduct.id, requirementId: paging.id, text: 'WRONG-ORG-SOURCE-MARKER' } });
  const bounded = await ok(`/requirements/${paging.id}/detail`);
  check(bounded.sourceFeedback.length === 50 && bounded.sourceFeedbackTotal === 55 && bounded.sourceFeedback[0].text === 'Related feedback 54', 'Reverse source links are bounded and newest-first with an exact scoped total');
  check(!JSON.stringify(bounded).includes('WRONG-PRODUCT-SOURCE-MARKER') && !JSON.stringify(bounded).includes('WRONG-ORG-SOURCE-MARKER'), 'Historical malformed reverse links cannot expose other product/organisation feedback');
  const malformed = await detail(wrongProductSource.id);
  check(malformed.requirement === null && malformed.requirementId === null, 'Historical malformed forward links are masked rather than leaking another product’s requirement');
  const foreignMalformed = await detail(wrongOrgSource.id, { token: tokens.Outsider, org: otherOrganisation.id });
  check(foreignMalformed.requirement === null && !JSON.stringify(foreignMalformed).includes(paging.title), 'Historical malformed foreign-organisation links are masked too');
  const beforeMalformed = await prisma.requirement.count({ where: { productId: secondProduct.id } });
  check((await convert(wrongProductSource.id, { title: 'Cannot replay an invalid linked requirement' })).status === 400 && await prisma.requirement.count({ where: { productId: secondProduct.id } }) === beforeMalformed, 'Invalid historical conversion links fail safely without disclosure or a duplicate');

  const beforeBulk = await row(source.id);
  const bulk = await ok(`/products/${product.id}/feedback/bulk-update`, { method: 'POST', body: { ids: [source.id, explicitSource.id], status: 'IN_PROGRESS' } });
  check(bulk.updated === 2 && (await row(source.id)).requirementId === beforeBulk.requirementId && (await row(explicitSource.id)).requirementId === explicit.data.requirement.id, 'Bulk feedback status changes preserve source links');
  const bulkAudit = await prisma.auditLog.findFirst({ where: { organisationId, entityId: product.id, action: 'BULK_STATUS_UPDATED' }, orderBy: { createdAt: 'desc' } });
  check(bulkAudit.before.feedback.some(item => item.id === source.id && item.status === 'DONE'), 'Bulk status audit captures current states under the product mutation guard');
  check((await request(`/products/${product.id}/feedback/bulk-update`, { method: 'POST', body: { ids: [source.id, wrongProductSource.id], status: 'DONE' } })).status === 400 && (await row(source.id)).status === 'IN_PROGRESS', 'Invalid bulk membership is rejected atomically');
  console.log(`PASS: ${checks} feedback linking API/PostgreSQL integration checks.`);
} finally {
  try {
    // Remove deliberately malformed cross-organisation links before cascading fixture cleanup.
    await prisma.feedback.updateMany({ where: { organisationId: { in: organisations.map(org => org.id) } }, data: { requirementId: null } });
    for (const organisation of organisations) await prisma.organisation.delete({ where: { id: organisation.id } });
    for (const user of users) await prisma.user.delete({ where: { id: user.id } });
  } finally { await app.close(); }
}
