/** Generic notifications cannot impersonate important source-workflow events. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
const require = createRequire(import.meta.url);
require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/database/prisma.service');
const { IMPORTANT_NOTIFICATION_TYPES } = require('../dist/notification-delivery/notification-email');
if (!process.env.DATABASE_URL || !['127.0.0.1', 'localhost'].includes(new URL(process.env.DATABASE_URL).hostname)) throw new Error('Use a disposable local PostgreSQL database.');
process.env.JWT_SECRET = randomBytes(48).toString('hex');
process.env.RESEND_API_KEY = ''; // This test never contacts an email provider.
const app = await NestFactory.create(AppModule, { logger: false }); app.setGlobalPrefix('api'); await app.listen(0, '127.0.0.1');
const base = `${await app.getUrl()}/api`, prisma = app.get(PrismaService), suffix = randomUUID();
const users = []; let organisationId, token, checks = 0;
function check(value, message) { assert.ok(value, message); checks++; }
async function request(path, { method = 'GET', body, auth = token, organisation = organisationId } = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(organisation ? { 'X-Organisation-Id': organisation } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  return { status: response.status, data: await response.json() };
}
async function ok(path, options) { const result = await request(path, options); assert.ok(result.status >= 200 && result.status < 300, `${path}: ${result.status} ${JSON.stringify(result.data)}`); return result.data; }
const post = (path, body, extra = {}) => ok(path, { method: 'POST', body, ...extra });
try {
  const accounts = [];
  for (const name of ['Owner', 'Contributor', 'Recipient']) {
    const account = await post('/auth/register', { email: `notification-integrity-${name.toLowerCase()}-${suffix}@example.test`, name, password: randomBytes(18).toString('hex') }, { auth: null, organisation: null });
    users.push(account.user); accounts.push(account);
  }
  const [owner, contributor, recipient] = accounts; token = owner.accessToken;
  organisationId = (await post('/organisations', { name: `Notification integrity ${suffix}` }, { organisation: null })).organisation.id;
  await prisma.membership.createMany({ data: [contributor, recipient].map(account => ({ organisationId, userId: account.user.id, role: 'CONTRIBUTOR' })) });
  const product = await post('/products', { name: 'Important event integrity' });
  const requirement = await post(`/products/${product.id}/requirements`, { title: 'A requirement shared by the team' });
  token = contributor.accessToken;
  const generic = { userId: recipient.user.id, title: 'Shared update', body: 'Please review this requirement.', entityType: 'Requirement', entityId: requirement.id };
  const before = await prisma.notification.count({ where: { organisationId } });
  for (const type of IMPORTANT_NOTIFICATION_TYPES) {
    for (const variant of [type, ` ${type} `, type.toLowerCase(), `\t${type[0]}${type.slice(1).toLowerCase()}\n`]) {
      check((await request('/notifications', { method: 'POST', body: { ...generic, type: variant } })).status === 400, `Contributor cannot forge reserved event ${JSON.stringify(variant)}`);
    }
  }
  check((await request('/notifications', { method: 'POST', auth: owner.accessToken, body: { ...generic, type: 'APPROVAL_ASSIGNED' } })).status === 400, 'Owner cannot bypass the generic endpoint event boundary');
  check(await prisma.notification.count({ where: { organisationId } }) === before, 'Rejected event forgeries persist no notifications');
  for (const [type, expected] of [[undefined, 'GENERAL'], [' TEAM_UPDATE ', 'TEAM_UPDATE'], ['custom.MixedCase', 'custom.MixedCase']]) {
    const notice = await post('/notifications', { ...generic, ...(type === undefined ? {} : { type }) });
    check(notice.type === expected && notice.userId === recipient.user.id && notice.entityId === requirement.id, 'Normal custom notifications retain their type and scoped recipient/target');
  }

  const assigned = await post(`/products/${product.id}/action-items`, { title: 'Implement the shared requirement', visibility: 'SHARED', assigneeId: recipient.user.id, requirementId: requirement.id });
  check(await prisma.notification.count({ where: { organisationId, userId: recipient.user.id, type: 'ACTION_ASSIGNED', entityType: 'ActionItem', entityId: assigned.id } }) === 1, 'Actual task assignment still creates its server event');
  for (const decision of ['APPROVED', 'REJECTED']) {
    const approval = await post(`/products/${product.id}/approvals`, { targetType: 'REQUIREMENT', targetId: requirement.id, title: `Review requirement for ${decision}`, rationale: 'Review the acceptance criteria before implementation.', approverUserId: recipient.user.id });
    check(await prisma.notification.count({ where: { organisationId, userId: recipient.user.id, type: 'APPROVAL_ASSIGNED', entityType: 'ApprovalRequest', entityId: approval.id } }) === 1, 'Actual approval request still creates its server event');
    await ok(`/products/${product.id}/approvals/${approval.id}/decision`, { method: 'PATCH', auth: recipient.accessToken, body: { decision, decisionNote: `Requirement ${decision.toLowerCase()} after review.` } });
    check(await prisma.notification.count({ where: { organisationId, userId: contributor.user.id, type: `APPROVAL_${decision}`, entityType: 'ApprovalRequest', entityId: approval.id } }) === 1, `Actual ${decision.toLowerCase()} decision still creates its server event`);
  }
  const conversation = await post(`/products/${product.id}/conversations`, { title: 'Coordinate requirement delivery', body: 'Please review this requirement.', clientId: randomUUID(), mentionedUserIds: [recipient.user.id], contextType: 'Requirement', contextId: requirement.id });
  check(await prisma.notification.count({ where: { organisationId, userId: recipient.user.id, type: 'CONVERSATION_MENTION', entityType: 'Conversation', entityId: conversation.conversation.id, conversationMessageId: conversation.message.id } }) === 1, 'Actual conversation mention retains its source message event');
  const reply = await post(`/conversations/${conversation.conversation.id}/messages`, { body: 'The requirement is ready for implementation.', clientId: randomUUID() }, { auth: recipient.accessToken });
  check(await prisma.notification.count({ where: { organisationId, userId: contributor.user.id, type: 'CONVERSATION_REPLY', entityType: 'Conversation', entityId: conversation.conversation.id, conversationMessageId: reply.message.id } }) === 1, 'Actual conversation reply still notifies its follower with source-message provenance');
  check(await prisma.notificationDelivery.count({ where: { notification: { organisationId } } }) === 0, 'No email delivery is attempted with provider configuration disabled');
  console.log(`PASS: ${checks} notification event-integrity API/PostgreSQL checks; email provider disabled.`);
} finally {
  try { if (organisationId) await prisma.organisation.delete({ where: { id: organisationId } }); for (const user of users) await prisma.user.delete({ where: { id: user.id } }); }
  finally { await app.close(); }
}
