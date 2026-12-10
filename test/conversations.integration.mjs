/** Native team conversations against a disposable migrated local PostgreSQL database. */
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
const patch = (path, body, extra = {}) => ok(path, { method: 'PATCH', body, ...extra });
const payload = (body, extra = {}) => ({ body, clientId: randomUUID(), ...extra });
const threadPayload = (title, extra = {}) => ({ title, ...payload(`First message for ${title}`, extra) });
try {
  const accounts = [];
  for (const name of ['Owner', 'Admin', 'Contributor', 'Viewer', 'Foreign']) {
    const account = await post('/auth/register', { email: `chat-${name.toLowerCase()}-${suffix}@example.test`, name, password: randomBytes(18).toString('hex') }, { auth: null, organisation: null }); users.push(account.user); accounts.push(account);
  }
  const [owner, admin, contributor, viewer, foreign] = accounts; token = owner.accessToken;
  const workspace = await post('/organisations', { name: `Conversations ${suffix}` }, { organisation: null }); org = workspace.organisation.id; organisations.push(org);
  await prisma.membership.createMany({ data: [[admin, 'ADMIN'], [contributor, 'CONTRIBUTOR'], [viewer, 'VIEWER']].map(([account, role]) => ({ organisationId: org, userId: account.user.id, role })) });
  const otherWorkspace = await post('/organisations', { name: `Other conversation workspace ${suffix}` }, { auth: foreign.accessToken, organisation: null }); const otherOrg = otherWorkspace.organisation.id; organisations.push(otherOrg);
  const product = await post('/products', { name: 'Team delivery' }), otherProduct = await post('/products', { name: 'Different team product' });
  const foreignProduct = await post('/products', { name: 'Foreign product' }, { auth: foreign.accessToken, organisation: otherOrg });
  const requirement = await post(`/products/${product.id}/requirements`, { title: 'Shared onboarding requirement' });
  const otherRequirement = await post(`/products/${otherProduct.id}/requirements`, { title: 'Other product requirement' });
  const foreignRequirement = await post(`/products/${foreignProduct.id}/requirements`, { title: 'FOREIGN REQUIREMENT MARKER' }, { auth: foreign.accessToken, organisation: otherOrg });
  const privateTask = await post(`/products/${product.id}/action-items`, { title: 'PRIVATE TASK MARKER', visibility: 'PRIVATE' });
  const sharedTask = await post(`/products/${product.id}/action-items`, { title: 'Shared delivery task', visibility: 'SHARED' });
  const privateEvidence = await prisma.evidenceItem.create({ data: { organisationId: org, productId: product.id, title: 'PRIVATE EVIDENCE MARKER', targetType: 'ACTION_ITEM', targetId: privateTask.id } });
  const sharedEvidence = await prisma.evidenceItem.create({ data: { organisationId: org, productId: product.id, title: 'Shared task evidence', targetType: 'ACTION_ITEM', targetId: sharedTask.id } });
  const path = `/products/${product.id}/conversations`;
  check((await request(path, { auth: null })).status === 401, 'Conversation APIs require authentication');
  check((await request(path, { auth: foreign.accessToken })).status === 403, 'Foreign user cannot select another organisation');
  check((await request(`/products/${foreignProduct.id}/conversations`)).status === 404, 'Product selection is scoped to current organisation');
  check((await request(path, { method: 'POST', body: threadPayload('Viewer cannot create'), auth: viewer.accessToken })).status === 403, 'Viewer cannot create team conversations');
  for (const query of ['page=0', 'page=01', 'page=-1', 'page=100001', 'status=unknown', 'limit=1000', 'page=1&page=2']) check((await request(`${path}?${query}`)).status === 400, `Strict conversation query rejects ${query}`);
  const beforeInvalid = await prisma.conversation.count({ where: { organisationId: org } });
  for (const fields of [
    { title: '' }, { title: 'x'.repeat(181) }, { body: ' ' }, { body: 'x'.repeat(5001) }, { clientId: 'not-a-uuid' },
    { organisationId: otherOrg }, { contextType: 'Requirement' }, { contextId: requirement.id },
    { mentionedUserIds: [foreign.user.id] }, { mentionedUserIds: ['missing-member'] }, { mentionedUserIds: Array(21).fill(owner.user.id) },
  ]) check((await request(path, { method: 'POST', body: { ...threadPayload('Invalid conversation'), ...fields } })).status === 400, 'Invalid input and mentions are rejected before writes');
  for (const [contextType, contextId] of [['Requirement', otherRequirement.id], ['Requirement', foreignRequirement.id], ['ActionItem', privateTask.id], ['EvidenceItem', privateEvidence.id], ['PersonalTracker', 'any'], ['Conversation', 'any'], ['UntrustedTable', requirement.id]]) {
    check((await request(path, { method: 'POST', body: threadPayload('Cannot expose private context', { contextType, contextId }) })).status === 400, 'Team context must be a same-product shared record');
  }
  check(await prisma.conversation.count({ where: { organisationId: org } }) === beforeInvalid, 'Rejected requests leave no conversations behind');

  const createBody = threadPayload('Agree the onboarding build', { body: '<script>alert("literal text")</script> Keep the build simple.', contextType: 'Requirement', contextId: requirement.id, mentionedUserIds: [contributor.user.id, viewer.user.id, owner.user.id, contributor.user.id] });
  const created = await post(path, createBody), id = created.conversation.id;
  check(created.created && created.conversation.following && !created.conversation.unread && created.conversation.canManage && created.conversation.messageCount === 1, 'Starter follows the topic and reads their own initial message');
  check(created.conversation.context.entityType === 'Requirement' && created.conversation.context.entityId === requirement.id && created.conversation.context.productId === product.id, 'Conversation preserves a safe link to the same-product record');
  check(created.message.body === createBody.body && created.message.mentionedUsers.length === 3, 'Message text is preserved literally and named mention IDs are deduplicated');
  check(!JSON.stringify(created).includes(owner.user.email) && !JSON.stringify(created).includes(contributor.user.email), 'Conversation payload excludes account email addresses');
  let notices = await prisma.notification.findMany({ where: { organisationId: org, entityType: 'Conversation', entityId: id } });
  check(notices.length === 2 && notices.every(row => row.type === 'CONVERSATION_MENTION') && !notices.some(row => row.userId === owner.user.id), 'Only mentioned teammates receive initial notifications; sender is excluded');
  const viewerNotice = notices.find(row => row.userId === viewer.user.id);
  check((await ok(`/notifications/${viewerNotice.id}/target`, { auth: viewer.accessToken })).target.entityId === id, 'Conversation notification resolves to the exact active-product topic');
  check((await ok(`/products/${product.id}/my-work`, { auth: viewer.accessToken })).notifications.some(row => row.id === viewerNotice.id), 'My Work contains the conversation notification');
  let viewed = await ok(`/conversations/${id}`, { auth: viewer.accessToken });
  check(viewed.conversation.unread && !viewed.conversation.following && !viewed.conversation.canManage && viewed.messages[0].id === created.message.id, 'Viewer can read the workspace topic without being auto-subscribed');
  await patch(`/conversations/${id}/read`, { throughMessageId: created.message.id }, { auth: viewer.accessToken });
  check(!(await ok(`/conversations/${id}`, { auth: viewer.accessToken })).conversation.unread, 'Read-through clears visible topic unread state');
  check(Boolean((await prisma.notification.findUniqueOrThrow({ where: { id: viewerNotice.id } })).readAt) && !(await ok(`/products/${product.id}/my-work`, { auth: viewer.accessToken })).notifications.some(row => row.id === viewerNotice.id), 'Reading a conversation also clears its viewed notifications from My Work');
  check((await request(`/conversations/${id}/messages`, { method: 'POST', body: payload('Viewer cannot post'), auth: viewer.accessToken })).status === 403, 'Viewer cannot send conversation messages');
  check((await request(`/conversations/${id}`, { method: 'PATCH', body: { resolved: true }, auth: viewer.accessToken })).status === 403, 'Viewer cannot resolve a conversation');
  check((await request(`/conversations/${id}`, { auth: foreign.accessToken, organisation: otherOrg })).status === 404, 'Conversation identity does not bypass tenant scope');
  check((await request(`/conversations/${id}/follow`, { method: 'PATCH', body: { following: true, userId: owner.user.id }, auth: viewer.accessToken })).status === 400, 'Follow settings cannot target another user');

  await patch(`/conversations/${id}/read`, { throughMessageId: created.message.id }, { auth: contributor.accessToken });
  check(!(await ok(`/conversations/${id}`, { auth: contributor.accessToken })).conversation.following, 'Reading a topic alone does not subscribe the visitor');
  await post(`/conversations/${id}/messages`, payload('An update arrives while a teammate is composing.'));
  const replyBody = payload('The acceptance criteria are ready.'), reply = await post(`/conversations/${id}/messages`, replyBody, { auth: contributor.accessToken });
  check(reply.created && reply.conversation.following && reply.conversation.unread && reply.conversation.messageCount === 3, 'First reply follows after an implicit read-state row without silently marking unseen messages read');
  notices = await prisma.notification.findMany({ where: { organisationId: org, entityType: 'Conversation', entityId: id } });
  check(notices.filter(row => row.userId === owner.user.id && row.type === 'CONVERSATION_REPLY').length === 1 && notices.filter(row => row.userId === viewer.user.id).length === 1, 'Replies notify followers without broadcasting to every workspace member');
  await patch(`/conversations/${id}/follow`, { following: true }, { auth: viewer.accessToken });
  await patch(`/conversations/${id}/follow`, { following: false }, { auth: contributor.accessToken });
  const beforeContributor = notices.filter(row => row.userId === contributor.user.id).length;
  await post(`/conversations/${id}/messages`, payload('A general update for followers.'));
  check(await prisma.notification.count({ where: { organisationId: org, entityId: id, userId: contributor.user.id } }) === beforeContributor, 'Unfollowing stops ordinary reply notifications');
  check(await prisma.notification.count({ where: { organisationId: org, entityId: id, userId: viewer.user.id, type: 'CONVERSATION_REPLY' } }) === 1, 'Viewer may opt into reply notifications without gaining write access');
  await post(`/conversations/${id}/messages`, payload('Please review this detail.', { mentionedUserIds: [contributor.user.id] }));
  check(await prisma.notification.count({ where: { organisationId: org, entityId: id, userId: contributor.user.id, type: 'CONVERSATION_MENTION' } }) === 2, 'Explicit mentions still reach an unfollowed teammate');
  await post(`/conversations/${id}/messages`, payload('Reply while remaining unsubscribed.'), { auth: contributor.accessToken });
  check(!(await ok(`/conversations/${id}`, { auth: contributor.accessToken })).conversation.following, 'Replying preserves an explicit unfollow preference');

  const beforeRaceMessages = await prisma.conversationMessage.count({ where: { conversationId: id } });
  const beforeRaceNotices = await prisma.notification.count({ where: { organisationId: org, entityId: id } });
  const racingBody = payload('A retry must send this only once.');
  const raced = await Promise.all(Array.from({ length: 5 }, () => request(`/conversations/${id}/messages`, { method: 'POST', body: racingBody })));
  check(raced.every(row => row.status === 201) && raced.filter(row => row.data.created).length === 1 && new Set(raced.map(row => row.data.message.id)).size === 1, 'Five concurrent sends with one client ID return one saved message');
  check(await prisma.conversationMessage.count({ where: { conversationId: id } }) === beforeRaceMessages + 1 && await prisma.notification.count({ where: { organisationId: org, entityId: id } }) === beforeRaceNotices + 1, 'Concurrent replay does not duplicate messages or follower notifications');
  check((await request(`/conversations/${id}/messages`, { method: 'POST', body: { ...racingBody, body: 'Changed after saving' } })).status === 409, 'A client ID cannot be reused to silently change saved message content');
  const retryBody = threadPayload('Concurrent conversation creation', { mentionedUserIds: [viewer.user.id] });
  const racedCreates = await Promise.all(Array.from({ length: 5 }, () => request(path, { method: 'POST', body: retryBody })));
  check(racedCreates.every(row => row.status === 201) && racedCreates.filter(row => row.data.created).length === 1 && new Set(racedCreates.map(row => row.data.conversation.id)).size === 1, 'Concurrent topic creation reuses one topic and first message');
  check((await request(path, { method: 'POST', body: { ...retryBody, title: 'Changed title on replay' } })).status === 409, 'Creation idempotency keys are bound to the original payload');
  const retried = await post(path, createBody);
  check(!retried.created && retried.conversation.id === id && retried.message.id === created.message.id, 'A later create retry returns the existing initial message');

  check((await request(`/conversations/${id}`, { method: 'PATCH', body: { resolved: true }, auth: contributor.accessToken })).status === 403, 'A teammate cannot resolve someone else’s topic');
  const resolved = await patch(`/conversations/${id}`, { resolved: true });
  check(Boolean(resolved.conversation.resolvedAt), 'The starter can resolve a conversation');
  const resolveAuditCount = await prisma.auditLog.count({ where: { organisationId: org, entityType: 'Conversation', entityId: id, action: 'RESOLVED' } });
  await patch(`/conversations/${id}`, { resolved: true });
  check(await prisma.auditLog.count({ where: { organisationId: org, entityType: 'Conversation', entityId: id, action: 'RESOLVED' } }) === resolveAuditCount, 'Repeated resolution is an audited no-op');
  check((await request(`/conversations/${id}/messages`, { method: 'POST', body: payload('Not while resolved') })).status === 409, 'Resolved topics reject new messages with a clear conflict');
  check(!(await post(`/conversations/${id}/messages`, racingBody)).created, 'Retrying an already saved message still succeeds after resolution');
  check((await ok(`${path}?status=resolved`)).conversations.some(row => row.id === id) && !(await ok(path)).conversations.some(row => row.id === id), 'Resolved topics move out of the default open filter');
  check(!(await patch(`/conversations/${id}`, { resolved: false }, { auth: admin.accessToken })).conversation.resolvedAt, 'Workspace administrator can reopen another starter’s topic');
  const ownTopic = await post(path, threadPayload('Contributor topic'), { auth: contributor.accessToken });
  check(Boolean((await patch(`/conversations/${ownTopic.conversation.id}`, { resolved: true }, { auth: contributor.accessToken })).conversation.resolvedAt), 'Contributor can resolve their own topic');

  const linkedShared = await post(path, threadPayload('Shared task discussion', { contextType: 'ActionItem', contextId: sharedTask.id }));
  const linkedEvidence = await post(path, threadPayload('Shared evidence discussion', { contextType: 'EvidenceItem', contextId: sharedEvidence.id }));
  check(linkedShared.conversation.context.entityId === sharedTask.id && linkedEvidence.conversation.context.entityId === sharedEvidence.id, 'Shared tasks and their shared evidence can be linked');
  await prisma.actionItem.update({ where: { id: sharedTask.id }, data: { visibility: 'PRIVATE' } });
  for (const linked of [linkedShared, linkedEvidence]) {
    const current = await ok(`/conversations/${linked.conversation.id}`, { auth: viewer.accessToken });
    check(current.conversation.context === null && current.conversation.contextUnavailable && !JSON.stringify(current).includes(sharedTask.id) && !JSON.stringify(current).includes(sharedEvidence.id), 'Later-private linked work is masked without hiding the public conversation itself');
  }
  const deletedRequirement = await post(`/products/${product.id}/requirements`, { title: 'Temporary linked record' });
  const deletedContext = await post(path, threadPayload('A deleted context stays safe', { contextType: 'Requirement', contextId: deletedRequirement.id }));
  await prisma.requirement.delete({ where: { id: deletedRequirement.id } });
  check((await ok(`/conversations/${deletedContext.conversation.id}`)).conversation.contextUnavailable, 'Deleted contexts remain safely unavailable');

  const tieThread = await post(path, threadPayload('Stable read markers'));
  const tieId = tieThread.conversation.id, tiedAt = new Date('2031-01-01T12:00:00.000Z');
  const tie = letter => `chat-tie-${suffix}-${letter}`;
  const seedMessage = (id, body, authorId = owner.user.id, createdAt = tiedAt) => ({ id, organisationId: org, conversationId: tieId, authorId, clientId: randomUUID(), requestHash: 'fixture', body, createdAt });
  await prisma.conversationMessage.createMany({ data: ['a','b','c'].map(letter => seedMessage(tie(letter), `Equal timestamp ${letter}`)) });
  await prisma.notification.createMany({ data: ['a','b','c'].map(letter => ({ id: `notice-${tie(letter)}`, organisationId: org, userId: viewer.user.id, type: 'CONVERSATION_MENTION', title: 'Equal-time mention', body: 'Read only through the viewed source message', entityType: 'Conversation', entityId: tieId, conversationMessageId: tie(letter) })) });
  await patch(`/conversations/${tieId}/read`, { throughMessageId: tie('a') }, { auth: viewer.accessToken });
  check((await ok(`/conversations/${tieId}`, { auth: viewer.accessToken })).conversation.unread, 'Reading one same-timestamp message does not swallow later IDs');
  check(Boolean((await prisma.notification.findUniqueOrThrow({ where: { id: `notice-${tie('a')}` } })).readAt) && !(await prisma.notification.findUniqueOrThrow({ where: { id: `notice-${tie('b')}` } })).readAt, 'Notification read-through uses exact message ordering, preserving unseen equal-timestamp alerts');
  await patch(`/conversations/${tieId}/read`, { throughMessageId: tie('c') }, { auth: viewer.accessToken });
  await patch(`/conversations/${tieId}/read`, { throughMessageId: tie('a') }, { auth: viewer.accessToken });
  const marker = await prisma.conversationParticipant.findUniqueOrThrow({ where: { conversationId_userId: { conversationId: tieId, userId: viewer.user.id } } });
  check(marker.lastReadMessageId === tie('c') && !(await ok(`/conversations/${tieId}`, { auth: viewer.accessToken })).conversation.unread, 'Out-of-order read updates cannot move the marker backwards');
  await prisma.conversationMessage.create({ data: seedMessage(tie('d'), 'New arrival with the same timestamp') });
  check((await ok(`/conversations/${tieId}`, { auth: viewer.accessToken })).conversation.unread, 'A later equal-timestamp arrival remains unread');
  await patch(`/conversations/${tieId}/read`, { throughMessageId: tie('d') }, { auth: viewer.accessToken });
  await prisma.conversationMessage.create({ data: seedMessage(tie('e'), 'Only my own message is new', viewer.user.id) });
  check(!(await ok(`/conversations/${tieId}`, { auth: viewer.accessToken })).conversation.unread, 'A user’s own new message does not create unread work for that user');
  check((await request(`/conversations/${tieId}/read`, { method: 'PATCH', body: { throughMessageId: created.message.id } })).status === 400, 'Read-through rejects a cursor from another conversation');
  const clockSafeReply = await post(`/conversations/${tieId}/messages`, payload('A delayed writer must not land behind the read marker.'));
  check(new Date(clockSafeReply.message.createdAt).getTime() > tiedAt.getTime() && (await ok(`/conversations/${tieId}`, { auth: viewer.accessToken })).conversation.unread, 'New sends remain after the prior cursor even when an earlier timestamp is ahead of the current clock');

  const paged = await post(path, threadPayload('Bounded message history'));
  const pageThread = paged.conversation.id;
  const historyRows = Array.from({ length: 120 }, (_, i) => ({ id: `chat-history-${suffix}-${String(i).padStart(3, '0')}`, organisationId: org, conversationId: pageThread, authorId: owner.user.id, clientId: randomUUID(), requestHash: 'fixture', body: `History ${i}`, createdAt: new Date('2032-01-01T00:00:00.000Z') }));
  await prisma.conversationMessage.createMany({ data: historyRows });
  const latest = await ok(`/conversations/${pageThread}/messages`);
  check(latest.messages.length === 50 && latest.messages[0].id === historyRows[70].id && latest.pagination.hasMore && latest.conversation.messageCount === 121, 'Latest message page is bounded, chronological and reports exact message count');
  const previous = await ok(`/conversations/${pageThread}/messages?before=${latest.pagination.olderCursor}`);
  const firstPage = await ok(`/conversations/${pageThread}/messages?before=${previous.pagination.olderCursor}`);
  const allIds = [...firstPage.messages, ...previous.messages, ...latest.messages].map(row => row.id);
  check(firstPage.messages.length === 21 && firstPage.pagination.olderCursor === null && new Set(allIds).size === 121, 'Older history pagination neither duplicates nor loses equal-timestamp messages');
  const incremental = await ok(`/conversations/${pageThread}/messages?after=${paged.message.id}`);
  const incremental2 = await ok(`/conversations/${pageThread}/messages?after=${incremental.pagination.newerCursor}`);
  const incremental3 = await ok(`/conversations/${pageThread}/messages?after=${incremental2.pagination.newerCursor}`);
  check(incremental.messages.length === 50 && incremental.pagination.hasMore && incremental2.messages.length === 50 && incremental3.messages.length === 20 && !incremental3.pagination.hasMore, 'Incremental polling catches up in bounded forward pages');
  const emptyPoll = await ok(`/conversations/${pageThread}/messages?after=${incremental3.pagination.newerCursor}`);
  check(emptyPoll.messages.length === 0 && emptyPoll.pagination.newerCursor === incremental3.pagination.newerCursor && emptyPoll.conversation.id === pageThread, 'Empty polls preserve the cursor and still return current topic metadata');
  for (const query of [`before=${created.message.id}`, `after=${created.message.id}`, `before=${paged.message.id}&after=${paged.message.id}`, 'before=', 'limit=1000']) check((await request(`/conversations/${pageThread}/messages?${query}`)).status === 400, 'Message cursors and unknown pagination parameters are validated');
  await prisma.conversationMessage.create({ data: { ...historyRows[0], id: `chat-wrong-org-${suffix}`, organisationId: otherOrg, authorId: foreign.user.id, clientId: randomUUID(), body: 'FOREIGN MESSAGE MARKER' } });
  const safeHistory = await ok(`/conversations/${pageThread}`);
  check(safeHistory.conversation.messageCount === 121 && !JSON.stringify(safeHistory).includes('FOREIGN MESSAGE MARKER'), 'Historical messages with a mismatched organisation stay outside counts and content');

  const listProduct = await post('/products', { name: 'Conversation pagination' });
  const listRows = Array.from({ length: 31 }, (_, i) => ({ id: `chat-list-${suffix}-${String(i).padStart(3,'0')}`, organisationId: org, productId: listProduct.id, createdById: owner.user.id, clientId: randomUUID(), requestHash: 'fixture', title: `Topic ${i}`, resolvedAt: i < 5 ? new Date() : null }));
  await prisma.conversation.createMany({ data: listRows });
  await prisma.conversationMessage.createMany({ data: listRows.map(row => ({ organisationId: org, conversationId: row.id, authorId: owner.user.id, clientId: randomUUID(), requestHash: 'fixture', body: 'A new topic message' })) });
  const list1 = await ok(`/products/${listProduct.id}/conversations?status=all`, { auth: viewer.accessToken });
  const list2 = await ok(`/products/${listProduct.id}/conversations?status=all&page=2`, { auth: viewer.accessToken });
  check(list1.conversations.length === 25 && list2.conversations.length === 6 && list1.pagination.total === 31 && list1.unreadCount === 31, 'Conversation pages retain full totals and unread conversation counts');
  check(new Set([...list1.conversations, ...list2.conversations].map(row => row.id)).size === 31, 'Conversation list has deterministic page ordering');
  check((await ok(`/products/${listProduct.id}/conversations`, { auth: viewer.accessToken })).pagination.total === 26 && (await ok(`/products/${listProduct.id}/conversations?status=resolved`, { auth: viewer.accessToken })).unreadCount === 5, 'Open and resolved filters apply to counts as well as rows');
  const oneRead = await ok(`/conversations/${listRows[0].id}`, { auth: viewer.accessToken });
  await patch(`/conversations/${listRows[0].id}/read`, { throughMessageId: oneRead.messages[0].id }, { auth: viewer.accessToken });
  check((await ok(`/products/${listProduct.id}/conversations?status=all`, { auth: viewer.accessToken })).unreadCount === 30, 'Reading a topic updates the exact count beyond the first list page');

  const noticesBeforeRemoval = await prisma.notification.count({ where: { organisationId: org, userId: viewer.user.id, entityId: id } });
  await prisma.membership.delete({ where: { organisationId_userId: { organisationId: org, userId: viewer.user.id } } });
  await post(`/conversations/${id}/messages`, payload('Removed members must not be notified.'));
  check(await prisma.notification.count({ where: { organisationId: org, userId: viewer.user.id, entityId: id } }) === noticesBeforeRemoval, 'Removed followers receive no new notification');
  check((await request(`/conversations/${id}`, { auth: viewer.accessToken })).status === 403 && (await request(`/notifications/${viewerNotice.id}/target`, { auth: viewer.accessToken })).status === 403, 'Membership removal immediately blocks topic and notification access');
  check((await request(`/conversations/${id}/messages`, { method: 'POST', body: payload('Cannot mention former member', { mentionedUserIds: [viewer.user.id] }) })).status === 400, 'A former member cannot be explicitly notified');

  const rollbackBody = threadPayload('Rollback topic on audit failure', { mentionedUserIds: [admin.user.id] });
  const counts = async () => ({ conversations: await prisma.conversation.count({ where: { organisationId: org } }), messages: await prisma.conversationMessage.count({ where: { organisationId: org } }), participants: await prisma.conversationParticipant.count({ where: { organisationId: org } }), notices: await prisma.notification.count({ where: { organisationId: org } }), audits: await prisma.auditLog.count({ where: { organisationId: org } }) });
  const beforeRollback = await counts();
  await prisma.$executeRawUnsafe(`CREATE FUNCTION test_conversation_audit_rejection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Deliberate conversation audit rejection'; RETURN NEW; END; $$`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER test_conversation_audit_rejection BEFORE INSERT ON "AuditLog" FOR EACH ROW WHEN (NEW."entityType" = 'Conversation') EXECUTE FUNCTION test_conversation_audit_rejection()`);
  try {
    check((await request(path, { method: 'POST', body: rollbackBody })).status === 500, 'A failed audit rejects topic creation');
    check(JSON.stringify(await counts()) === JSON.stringify(beforeRollback), 'Topic, first message, participants and notifications roll back with audit failure');
    check((await request(`/conversations/${id}/messages`, { method: 'POST', body: payload('Rollback reply', { mentionedUserIds: [admin.user.id] }) })).status === 500, 'Audit failure rejects a new reply');
    check(JSON.stringify(await counts()) === JSON.stringify(beforeRollback), 'Reply and notification writes roll back together');
    check((await request(`/conversations/${id}`, { method: 'PATCH', body: { resolved: true } })).status === 500 && !(await prisma.conversation.findUniqueOrThrow({ where: { id } })).resolvedAt, 'Audit failure rolls back resolution');
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER test_conversation_audit_rejection ON "AuditLog"');
    await prisma.$executeRawUnsafe('DROP FUNCTION test_conversation_audit_rejection()');
  }
  check((await post(path, rollbackBody)).created, 'A rolled-back create can safely retry the same client ID');

  await prisma.product.update({ where: { id: product.id }, data: { archivedAt: new Date() } });
  for (const [route, method, body] of [[path,'GET'], [path,'POST',threadPayload('Archived topic')], [`/conversations/${id}`,'GET'], [`/conversations/${id}/messages`,'GET'], [`/conversations/${id}/messages`,'POST',payload('Archived reply')], [`/conversations/${id}/follow`,'PATCH',{following:false}], [`/conversations/${id}/read`,'PATCH',{}], [`/conversations/${id}`,'PATCH',{resolved:true}]]) {
    check((await request(route, { method, body })).status === 404, 'Archived product blocks conversation reads and writes');
  }
  const ownerConversationNotice = await prisma.notification.findFirst({ where: { organisationId: org, entityType: 'Conversation', entityId: id, userId: owner.user.id } });
  check((await request(`/notifications/${ownerConversationNotice.id}/target`)).status === 404 && !(await ok('/notifications/inbox')).notifications.some(row => row.entityId === id), 'Archived conversation notifications are no longer exposed');
  check(await prisma.notificationPreference.count({ where: { organisationId: org, emailEnabled: true } }) === 0, 'Conversation activity does not opt anyone into external email');
  console.log(`PASS: ${checks} conversation API/PostgreSQL integration checks.`);
} finally {
  try {
    // Remove deliberately mismatched fixture rows before normal cascade cleanup.
    await prisma.conversationMessage.deleteMany({ where: { id: `chat-wrong-org-${suffix}` } });
    for (const organisation of organisations) await prisma.organisation.delete({ where: { id: organisation } });
    for (const user of users) await prisma.user.delete({ where: { id: user.id } });
  } finally { await app.close(); }
}
