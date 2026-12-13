/** My Work, activity and notification navigation against a disposable migrated PostgreSQL database. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
const require = createRequire(import.meta.url);
require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/database/prisma.service');
if (!process.env.DATABASE_URL || !['127.0.0.1', 'localhost'].includes(new URL(process.env.DATABASE_URL).hostname)) throw new Error('Use a disposable local PostgreSQL database.');
process.env.JWT_SECRET = randomBytes(48).toString('hex');
const app = await NestFactory.create(AppModule, { logger: false }); app.setGlobalPrefix('api'); await app.listen(0, '127.0.0.1');
const base = `${await app.getUrl()}/api`, prisma = app.get(PrismaService), suffix = randomUUID();
const users = [], organisations = []; let org, token, checks = 0;
function check(value, message) { assert.ok(value, message); checks++; }
async function request(path, { method = 'GET', body, auth = token, organisation = org } = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(organisation ? { 'X-Organisation-Id': organisation } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  return { status: response.status, data: await response.json() };
}
async function ok(path, options) { const r = await request(path, options); assert.ok(r.status >= 200 && r.status < 300, `${path}: ${r.status} ${JSON.stringify(r.data)}`); return r.data; }
const post = (path, body, extra = {}) => ok(path, { method: 'POST', body, ...extra });
try {
  const accounts = [];
  for (const name of ['Owner', 'Colleague', 'Viewer', 'Foreign']) {
    const account = await post('/auth/register', { email: `my-work-${name.toLowerCase()}-${suffix}@example.test`, name, password: randomBytes(18).toString('hex') }, { auth: null, organisation: null });
    users.push(account.user); accounts.push(account);
  }
  const [owner, colleague, viewer, foreign] = accounts; token = owner.accessToken;
  const workspace = await post('/organisations', { name: `My Work ${suffix}` }, { organisation: null }); org = workspace.organisation.id; organisations.push(org);
  await prisma.membership.createMany({ data: [{ organisationId: org, userId: colleague.user.id, role: 'CONTRIBUTOR' }, { organisationId: org, userId: viewer.user.id, role: 'VIEWER' }] });
  const foreignWorkspace = await post('/organisations', { name: `Other ${suffix}` }, { auth: foreign.accessToken, organisation: null }); const otherOrg = foreignWorkspace.organisation.id; organisations.push(otherOrg);
  const product = await post('/products', { name: 'Current work' }), otherProduct = await post('/products', { name: 'Other work' }), archived = await post('/products', { name: 'Archived work' });
  const foreignProduct = await post('/products', { name: 'Foreign work' }, { auth: foreign.accessToken, organisation: otherOrg });
  const productId = product.id;
  const release = await post(`/products/${productId}/releases`, { version: 'My Work release' });
  const requirement = await post(`/products/${productId}/requirements`, { title: 'My Work requirement', releaseId: release.id });
  const actionData = { organisationId: org, productId, createdById: owner.user.id, assigneeId: owner.user.id, visibility: 'SHARED', status: 'TODO' };
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const yesterday = new Date(today.getTime() - 86400000);
  const tasks = [];
  for (let i = 0; i < 105; i++) tasks.push({ ...actionData, id: `mw-task-${suffix}-${i}`, title: `Assigned action ${i}`, dueAt: i === 0 ? today : i === 1 ? yesterday : null, ...(i === 0 ? { requirementId: requirement.id, releaseId: release.id, startAt: yesterday } : {}) });
  await prisma.actionItem.createMany({ data: tasks });
  const ownPrivate = await prisma.actionItem.create({ data: { ...actionData, visibility: 'PRIVATE', title: 'Own private task' } });
  const hiddenPrivate = await prisma.actionItem.create({ data: { ...actionData, createdById: colleague.user.id, visibility: 'PRIVATE', title: 'PRIVATE TASK MARKER' } });
  await prisma.actionItem.create({ data: { ...actionData, assigneeId: colleague.user.id, title: 'Assigned elsewhere' } });
  await prisma.actionItem.create({ data: { ...actionData, status: 'DONE', title: 'Already complete' } });
  const otherTask = await prisma.actionItem.create({ data: { ...actionData, productId: otherProduct.id, title: 'Task in another product' } });
  const archivedTask = await prisma.actionItem.create({ data: { ...actionData, productId: archived.id, title: 'Archived task' } });
  const foreignTask = await prisma.actionItem.create({ data: { ...actionData, organisationId: otherOrg, productId: foreignProduct.id, createdById: foreign.user.id, assigneeId: foreign.user.id, title: 'Foreign task' } });
  await prisma.product.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });

  const approvalRows = Array.from({ length: 305 }, (_, i) => ({ id: `mw-approval-${suffix}-${i}`, organisationId: org, productId, title: `Approval ${i}`, targetType: 'REQUIREMENT', targetId: requirement.id, rationale: 'Review the linked requirement', requesterUserId: colleague.user.id, approverUserId: owner.user.id, status: 'PENDING', dueAt: i === 0 ? today : i === 1 ? yesterday : null }));
  await prisma.approvalRequest.createMany({ data: approvalRows });
  const otherApproval = await prisma.approvalRequest.create({ data: { ...approvalRows[0], id: `mw-other-approval-${suffix}`, productId: otherProduct.id } });
  await prisma.approvalRequest.create({ data: { ...approvalRows[0], id: `mw-viewer-approval-${suffix}`, approverUserId: viewer.user.id } });
  await prisma.approvalRequest.create({ data: { ...approvalRows[0], id: `mw-approved-${suffix}`, status: 'APPROVED' } });

  const ownTracker = await post(`/products/${productId}/personal-trackers`, { title: 'My personal work' });
  const hiddenTracker = await post(`/products/${productId}/personal-trackers`, { title: 'PRIVATE TRACKER TITLE' }, { auth: colleague.accessToken });
  const sharedTracker = await post(`/products/${productId}/personal-trackers`, { title: 'Shared tracker' }, { auth: colleague.accessToken });
  const followups = Array.from({ length: 31 }, (_, i) => ({ id: `mw-followup-${suffix}-${i}`, organisationId: org, trackerId: ownTracker.id, createdById: owner.user.id, title: `Follow-up ${i}`, followUpAt: new Date(i === 0 ? '2020-01-01' : '2040-01-01') }));
  await prisma.personalActionItem.createMany({ data: followups });
  const sharedPersonal = await post(`/personal-trackers/${hiddenTracker.id}/actions`, { title: 'Individually shared work', followUpAt: '2020-01-01T00:00:00.000Z' }, { auth: colleague.accessToken });
  const hiddenPersonal = await post(`/personal-trackers/${hiddenTracker.id}/actions`, { title: 'PRIVATE PERSONAL ACTION', followUpAt: '2020-01-01T00:00:00.000Z' }, { auth: colleague.accessToken });
  await post(`/personal-actions/${sharedPersonal.id}/share`, { userId: owner.user.id, access: 'VIEW' }, { auth: colleague.accessToken });
  await post(`/personal-trackers/${sharedTracker.id}/share`, { userId: owner.user.id, access: 'EDIT' }, { auth: colleague.accessToken });
  await post(`/personal-trackers/${sharedTracker.id}/actions`, { title: 'Tracker shared work', followUpAt: '2040-01-01T00:00:00.000Z' }, { auth: colleague.accessToken });
  await prisma.personalActionItem.createMany({ data: [
    { organisationId: org, trackerId: ownTracker.id, createdById: owner.user.id, title: 'Done reminder', followUpAt: yesterday, status: 'DONE' },
    { organisationId: org, trackerId: ownTracker.id, createdById: owner.user.id, title: 'Cancelled reminder', followUpAt: yesterday, status: 'CANCELLED' },
  ] });
  const addNotice = (title, entityType, entityId, fields = {}) => prisma.notification.create({ data: { organisationId: org, userId: owner.user.id, type: 'TEST', title, body: title, entityType, entityId, ...fields } });
  const general = [];
  for (let i = 0; i < 40; i++) general.push(await addNotice(`General update ${i}`, null, null));
  const visibleNotices = [];
  for (const [title, type, id] of [['Shared task', 'ActionItem', tasks[0].id], ['Own private', 'ActionItem', ownPrivate.id], ['Other product task', 'ActionItem', otherTask.id], ['Other product approval', 'ApprovalRequest', otherApproval.id], ['Shared personal work', 'PersonalActionItem', sharedPersonal.id], ['Shared tracker work', 'PersonalTracker', sharedTracker.id]]) visibleNotices.push(await addNotice(title, type, id));
  const hiddenNotices = [];
  for (const [title, type, id] of [['PRIVATE TASK MARKER', 'ActionItem', hiddenPrivate.id], ['PRIVATE PERSONAL ACTION', 'PersonalActionItem', hiddenPersonal.id], ['PRIVATE TRACKER TITLE', 'PersonalTracker', hiddenTracker.id], ['Foreign task', 'ActionItem', foreignTask.id], ['Deleted task', 'ActionItem', `missing-${suffix}`], ['Archived task', 'ActionItem', archivedTask.id]]) hiddenNotices.push(await addNotice(title, type, id));
  const viewerNotice = await addNotice('Viewer update', null, null, { userId: viewer.user.id });

  let work = await ok(`/products/${productId}/my-work`);
  check(work.summary.actionCount === 106 && work.actions.length === 25, 'Action total covers all pages, excluding completed/unassigned/private-elsewhere work');
  check(work.summary.approvalCount === 305 && work.approvals.length === 25, 'Approval total covers records beyond the old list cap');
  check(work.summary.followUpCount === 33 && work.followUps.length === 25 && work.summary.dueFollowUpCount === 2, 'Personal followup totals and due counts are exact');
  check(work.summary.unreadNotificationCount === 46 && work.notifications.length === 25, 'Unread total includes accessible organisation-wide notifications beyond first page');
  check(work.summary.overdueActionCount === 1 && work.summary.overdueApprovalCount === 1, 'Calendar work due today is not overdue at midnight');
  const returnedOther = await prisma.approvalRequest.create({ data: {
    organisationId: org, productId: otherProduct.id, targetType: 'TASK_COMPLETION', targetId: otherTask.id,
    title: otherTask.title, rationale: 'Review completed work', requesterUserId: owner.user.id, approverUserId: colleague.user.id,
    status: 'REJECTED', decisionNote: 'Add the approved receipt.', decidedAt: new Date(),
  } });
  const otherWork = await ok(`/products/${otherProduct.id}/my-work?actionPage=2`);
  check(otherWork.returnedTask?.id === otherTask.id && otherWork.returnedTask.reason === 'Add the approved receipt.', 'Returned-task cue names the exact task and reviewer’s reason independently of action pagination or notifications');
  check(work.returnedTask === null && (await ok(`/products/${otherProduct.id}/my-work`, { auth: colleague.accessToken })).returnedTask === null, 'Other projects and users do not show another person’s returned task');
  await prisma.actionItem.update({ where: { id: otherTask.id }, data: { assigneeId: colleague.user.id } });
  check((await ok(`/products/${otherProduct.id}/my-work`, { auth: colleague.accessToken })).returnedTask === null, 'Reassigning a task does not expose the former assignee’s returned-task cue');
  await prisma.actionItem.update({ where: { id: otherTask.id }, data: { assigneeId: owner.user.id } });
  await prisma.approvalRequest.create({ data: {
    organisationId: org, productId: otherProduct.id, targetType: 'TASK_COMPLETION', targetId: otherTask.id,
    title: otherTask.title, rationale: 'Revised for review', requesterUserId: owner.user.id, approverUserId: colleague.user.id,
    status: 'PENDING', createdAt: new Date(returnedOther.createdAt.valueOf() + 1000),
  } });
  check((await ok(`/products/${otherProduct.id}/my-work`)).returnedTask === null, 'New review submissions clear historical returned-task cues');
  const linkedAction = work.actions.find(row => row.id === tasks[0].id);
  check(linkedAction && !linkedAction.overdue && linkedAction.startAt && linkedAction.requirement.id === requirement.id && linkedAction.requirement.release.id === release.id && linkedAction.release.id === release.id, 'Assigned work includes scheduling and scoped requirement/release links');
  check(!JSON.stringify(work).includes('PRIVATE TASK MARKER') && !JSON.stringify(work).includes('PRIVATE TRACKER TITLE') && !JSON.stringify(work).includes('PRIVATE PERSONAL ACTION'), 'My Work does not expose inaccessible work or private parent labels');
  check(work.pagination.actions.pageSize === 25 && work.pagination.notifications.total === 46, 'Response carries independent bounded pagination');
  const last = await ok(`/products/${productId}/my-work?actionPage=5&approvalPage=13&followUpPage=2&notificationPage=2`);
  check(last.actions.length === 6 && last.approvals.length === 5 && last.followUps.length === 8 && last.notifications.length === 21, 'Independent final pages contain only their remaining records');
  check(last.summary.actionCount === 106 && last.summary.approvalCount === 305, 'Totals do not change with selected page');
  for (const query of ['actionPage=0', 'notificationPage=-1', 'approvalPage=01', 'followUpPage=1.5', 'actionPage=100001', 'actionPage=1&actionPage=2', 'limit=1000']) check((await request(`/products/${productId}/my-work?${query}`)).status === 400, `Invalid paging is rejected: ${query}`);
  check((await request(`/products/${productId}/my-work`, { auth: null })).status === 401, 'My Work requires authentication');
  check((await request(`/products/${productId}/my-work`, { auth: foreign.accessToken })).status === 403, 'Foreign organisation membership cannot select this workspace');
  check((await request(`/products/${foreignProduct.id}/my-work`)).status === 404, 'Cross-organisation product selector is rejected');
  check((await request(`/products/${archived.id}/my-work`)).status === 404, 'Archived products are unavailable to My Work');
  const viewerWork = await ok(`/products/${productId}/my-work`, { auth: viewer.accessToken });
  check(viewerWork.actions.length === 0 && viewerWork.approvals.length === 1 && viewerWork.summary.unreadNotificationCount === 1 && viewerWork.followUps.length === 0, 'Viewer receives only their own personal queues');
  const oldApproval = await ok(`/products/${productId}/approvals/${approvalRows[304].id}`);
  check(oldApproval.id === approvalRows[304].id, 'An approval outside the first 300 remains reachable by exact ID');
  check((await request(`/products/${otherProduct.id}/approvals/${approvalRows[304].id}`)).status === 404, 'Approval deep links cannot cross product boundaries');

  const inbox = await ok('/notifications/inbox');
  check(inbox.pagination.total === 46 && inbox.unreadCount === 46 && inbox.notifications.length === 25, 'Inbox shares exact scoped totals and pagination');
  check((await ok('/notifications')).length === 46, 'Legacy array notifications endpoint remains compatible');
  const actionTarget = await ok(`/notifications/${visibleNotices[2].id}/target`);
  check(actionTarget.target.productId === otherProduct.id && actionTarget.target.entityId === otherTask.id && actionTarget.target.entityType === 'ActionItem', 'Notification resolves its actual product instead of the selected product');
  check((await ok(`/notifications/${visibleNotices[3].id}/target`)).target.entityId === otherApproval.id, 'Assigned approval notification resolves to its exact request');
  check((await ok(`/notifications/${visibleNotices[4].id}/target`)).target.trackerId === hiddenTracker.id, 'Individually shared work resolves its authorised personal-action destination');
  check(!(await ok(`/notifications/${general[0].id}/target`)).available, 'General notifications do not invent a destination');
  for (const notice of hiddenNotices) {
    check((await request(`/notifications/${notice.id}/target`)).status === 404, 'Inaccessible, deleted and archived targets do not resolve');
    check((await request(`/notifications/${notice.id}/read`, { method: 'PATCH' })).status === 404, 'Hidden notifications cannot be marked read');
  }
  check((await request(`/notifications/${viewerNotice.id}/target`)).status === 404, 'A recipient cannot open another recipient notification');
  const firstRead = await ok(`/notifications/${general[0].id}/read`, { method: 'PATCH' });
  const secondRead = await ok(`/notifications/${general[0].id}/read`, { method: 'PATCH' });
  check(firstRead.readAt === secondRead.readAt, 'Repeated mark-read preserves the first read timestamp');
  check((await ok('/notifications/inbox')).unreadCount === 45, 'Mark-read refreshes exact unread count');
  check((await ok('/notifications/read-all', { method: 'POST' })).updated === 45, 'Mark-all affects exactly the remaining visible unread items');
  check((await prisma.notification.findMany({ where: { id: { in: hiddenNotices.map(row => row.id) } } })).every(row => row.readAt === null), 'Mark-all does not mutate hidden notification history');
  check((await ok(`/products/${productId}/my-work`)).summary.unreadNotificationCount === 0, 'My Work unread total reflects inbox writes');
  check((await ok(`/notifications/${viewerNotice.id}/read`, { method: 'PATCH', auth: viewer.accessToken })).readAt, 'Viewers may mark their own updates read');
  check((await request('/notifications', { method: 'POST', auth: viewer.accessToken, body: { userId: owner.user.id, title: 'Denied', body: 'Denied' } })).status === 403, 'Viewers cannot create notifications');
  check((await request('/notifications', { method: 'POST', body: { userId: owner.user.id, title: 'Bad entity', body: 'Invalid metadata', entityType: 4, entityId: 'x' } })).status === 400, 'Malformed notification target fields validate instead of causing a server error');
  check((await request('/notifications', { method: 'POST', body: { userId: owner.user.id, title: 'Private link', body: 'Rejected', entityType: 'ActionItem', entityId: hiddenPrivate.id } })).status === 400, 'Sender cannot attach an inaccessible record');
  check((await request('/notifications', { method: 'POST', body: { userId: colleague.user.id, title: 'Private link', body: 'Rejected', entityType: 'ActionItem', entityId: ownPrivate.id } })).status === 400, 'Private links cannot be sent to an unauthorised recipient');

  const personal = await ok(`/products/${productId}/personal-trackers`);
  const sharedRow = personal.sharedActions.find(row => row.id === sharedPersonal.id);
  check(sharedRow.myAccess === 'VIEW' && sharedRow.isOwner === false && !JSON.stringify(personal).includes('PRIVATE TRACKER TITLE'), 'Individual grants carry correct read-only access without leaking parent title');
  check((await request(`/personal-actions/${sharedPersonal.id}`, { method: 'PATCH', body: { status: 'DONE' } })).status === 403, 'VIEW share cannot update a personal action');
  check(!(await ok(`/products/${productId}/personal-follow-ups`)).some(row => row.title === 'PRIVATE PERSONAL ACTION'), 'Personal reminder endpoint shares the same access boundary');
  const oldAction = await prisma.personalActionItem.create({ data: { organisationId: org, trackerId: ownTracker.id, createdById: owner.user.id, title: 'Old action with new activity', createdAt: new Date('2010-01-01'), updatedAt: new Date('2010-01-01') } });
  await prisma.personalActionItem.createMany({ data: Array.from({ length: 105 }, (_, i) => ({ organisationId: org, trackerId: ownTracker.id, createdById: owner.user.id, title: `Recent action ${i}` })) });
  const note = await prisma.personalActionUpdate.create({ data: { organisationId: org, actionItemId: oldAction.id, authorId: colleague.user.id, note: 'Latest update on an old action', createdAt: new Date(Date.now() + 1000) } });
  const timeline = await ok(`/products/${productId}/personal-timeline`);
  check(timeline.length <= 100 && timeline[0].id === note.id && timeline[0].actionId === oldAction.id, 'Timeline remains bounded and includes newest updates on old actions');
  check(timeline[0].author.id === colleague.user.id, 'Timeline preserves actual author identity');
  check(!JSON.stringify(timeline).includes('PRIVATE TRACKER TITLE') && !JSON.stringify(timeline).includes('PRIVATE PERSONAL ACTION'), 'Timeline keeps private parent and action content hidden');
  await post(`/personal-actions/${oldAction.id}/updates`, { note: 'A note without changing status' });
  check((await prisma.personalActionItem.findUnique({ where: { id: oldAction.id } })).updatedAt > new Date('2010-01-01'), 'Note-only updates refresh the parent activity timestamp');
  await ok(`/personal-actions/${sharedPersonal.id}/share/${owner.user.id}`, { method: 'DELETE', auth: colleague.accessToken });
  check((await request(`/notifications/${visibleNotices[4].id}/target`)).status === 404, 'Revoked personal share invalidates an old notification destination');
  check((await request(`/notifications/${visibleNotices[4].id}/read`, { method: 'PATCH' })).status === 404, 'Revoked personal notifications cannot be marked read');
  check(!(await ok(`/products/${productId}/personal-follow-ups`)).some(row => row.id === sharedPersonal.id), 'Revoked share leaves the personal reminder queue');
  check((await ok(`/products/${productId}/my-work`)).summary.followUpCount === 32, 'My Work followup total refreshes after revocation');
  await ok(`/action-items/${tasks[0].id}`, { method: 'PATCH', body: { status: 'DONE' } });
  work = await ok(`/products/${productId}/my-work`);
  check(work.summary.actionCount === 105 && !work.actions.some(row => row.id === tasks[0].id), 'Completing a task removes it from the open queue and count');
  console.log(`PASS: ${checks} My Work/activity/notification API/PostgreSQL checks.`);
} finally {
  for (const id of organisations.reverse()) await prisma.organisation.delete({ where: { id } });
  for (const user of users) await prisma.user.delete({ where: { id: user.id } });
  await app.close();
}
