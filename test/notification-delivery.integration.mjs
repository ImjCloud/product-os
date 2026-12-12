/** Verified notification delivery against disposable PostgreSQL and an in-process fake mail provider. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
const require = createRequire(import.meta.url);
require('reflect-metadata');
const { Test } = require('@nestjs/testing');
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/database/prisma.service');
const { NotificationEmailService, EmailSendError } = require('../dist/notification-delivery/notification-email');
const { NotificationDeliveryService } = require('../dist/notification-delivery/notification-delivery.service');
const { NotificationDeliveryInterceptor } = require('../dist/notification-delivery/notification-delivery.module');
const { verificationHash } = require('../dist/notification-delivery/notification-settings.controller');
if (!process.env.DATABASE_URL || !['127.0.0.1', 'localhost'].includes(new URL(process.env.DATABASE_URL).hostname)) throw new Error('Use a disposable local PostgreSQL database.');
process.env.JWT_SECRET = randomBytes(48).toString('hex');
process.env.CRON_SECRET = randomBytes(40).toString('hex');
let configured = false, behaviour = 'accept', hold, enteredSend;
const config = { apiKey: 'test-only-fake-provider-key', from: 'Product OS <alerts@example.test>', appUrl: 'https://product-os.example.test/' };
const calls = [], receipts = new Map();
const mail = {
  configuration: () => configured ? config : null,
  send: async (payload, key) => {
    assert(payload.to.every(email => email.endsWith('@example.test')), 'Fake provider only accepts synthetic test addresses');
    calls.push({ payload: structuredClone(payload), key });
    enteredSend?.(payload);
    if (hold) await hold;
    if (behaviour === 'temporary') throw new EmailSendError('PROVIDER_UNAVAILABLE', true);
    if (behaviour === 'rate') throw new EmailSendError('PROVIDER_RATE_LIMIT', true, 180);
    if (behaviour === 'permanent') throw new EmailSendError('PROVIDER_REJECTED', false);
    if (!receipts.has(key)) receipts.set(key, 'fake-' + randomUUID());
    if (behaviour === 'accepted-then-timeout') throw new EmailSendError('PROVIDER_UNAVAILABLE', true);
    return receipts.get(key);
  },
};
const module = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(NotificationEmailService).useValue(mail).overrideProvider(NotificationDeliveryInterceptor).useValue({ intercept: (_context, next) => next.handle() }).compile();
const app = module.createNestApplication({ logger: false }); app.setGlobalPrefix('api'); await app.listen(0, '127.0.0.1');
const base = (await app.getUrl()) + '/api', prisma = app.get(PrismaService), delivery = app.get(NotificationDeliveryService), suffix = randomUUID();
const users = [], organisations = []; let token, org, checks = 0;
function check(value, message) { assert.ok(value, message); checks++; if (process.env.TEST_PROGRESS) console.log('CHECK ' + checks + ': ' + message); }
async function request(path, { method = 'GET', body, auth = token, organisation = org, authorization } = {}) {
  const response = await fetch(base + path, { method, signal: AbortSignal.timeout(20000), headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(auth ? { Authorization: 'Bearer ' + auth } : {}), ...(authorization ? { Authorization: authorization } : {}), ...(organisation ? { 'X-Organisation-Id': organisation } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
async function ok(path, options) { const result = await request(path, options); assert.ok(result.status >= 200 && result.status < 300, path + ': ' + JSON.stringify(result)); return result.data; }
const post = (path, body, extra = {}) => ok(path, { method: 'POST', body, ...extra });
try {
  const accounts = [];
  for (const name of ['owner', 'colleague', 'viewer', 'foreign']) {
    const user = await post('/auth/register', { email: 'delivery-' + name + '-' + suffix + '@example.test', name, password: randomBytes(18).toString('hex') }, { auth: null, organisation: null });
    users.push(user.user); accounts.push(user);
  }
  const [owner, colleague, viewer, foreign] = accounts; token = owner.accessToken;
  org = (await post('/organisations', { name: 'Mail work ' + suffix }, { organisation: null })).organisation.id; organisations.push(org);
  await prisma.membership.createMany({ data: [{ organisationId: org, userId: colleague.user.id, role: 'CONTRIBUTOR' }, { organisationId: org, userId: viewer.user.id, role: 'VIEWER' }] });
  const foreignOrg = (await post('/organisations', { name: 'Foreign mail ' + suffix }, { auth: foreign.accessToken, organisation: null })).organisation.id; organisations.push(foreignOrg);
  const product = await post('/products', { name: 'Mail product' });
  const task = await prisma.actionItem.create({ data: { organisationId: org, productId: product.id, createdById: owner.user.id, assigneeId: owner.user.id, visibility: 'SHARED', title: 'PRIVATE DETAIL NEVER SENT BY EMAIL' } });
  const notice = (fields = {}) => prisma.notification.create({ data: { organisationId: org, userId: owner.user.id, type: 'ACTION_ASSIGNED', title: 'PRIVATE DETAIL NEVER SENT BY EMAIL', body: 'PRIVATE BODY NEVER SENT BY EMAIL', entityType: 'ActionItem', entityId: task.id, ...fields } });
  const queue = n => prisma.notificationDelivery.create({ data: { notificationId: n.id } });
  let settings = await ok('/notification-settings');
  check(!settings.emailEnabled && !settings.emailVerified && !settings.emailAvailable, 'Email starts off and unavailable without sender configuration');
  check(settings.emailAddress === owner.user.email && settings.delivery.pending === 0, 'Preferences report only the current user email and delivery state');
  check((await request('/notification-settings', { auth: null })).status === 401, 'Preference reads require authentication');
  check((await request('/notification-settings', { auth: foreign.accessToken })).status === 403, 'Other organisations cannot read preferences');
  check((await request('/notification-settings', { method: 'PATCH', body: { emailEnabled: true } })).status === 503, 'Missing provider blocks opt-in with an honest unavailable response');
  check((await request('/notification-settings/verify-request', { method: 'POST', body: {} })).status === 503 && calls.length === 0, 'Missing provider never attempts an external verification send');
  check(!(await delivery.dispatch(org)).ready && calls.length === 0, 'Unconfigured background delivery performs no send');
  configured = true;
  check((await request('/notification-settings', { method: 'PATCH', body: { emailEnabled: true } })).status === 400, 'Unverified email cannot opt in');
  check((await request('/notification-settings', { method: 'PATCH', body: { emailEnabled: true, userId: colleague.user.id } })).status === 400, 'Preference recipient cannot be supplied by the client');
  check((await request('/notification-settings/verify-request', { method: 'POST', body: { email: colleague.user.email } })).status === 400, 'Verification recipient cannot be overridden');
  const sent = await post('/notification-settings/verify-request', {});
  check(sent.sent && sent.expiresInSeconds === 900 && sent.retryAfterSeconds === 60, 'Verification reports bounded expiry and resend delay');
  const code = calls.at(-1).payload.text.match(/code is (\d{6})\./)[1];
  const verification = await prisma.notificationEmailVerification.findUniqueOrThrow({ where: { userId: owner.user.id } });
  check(verification.codeHash !== code && !JSON.stringify(verification).includes('"code"'), 'Only a keyed verification hash is stored');
  check(calls.at(-1).payload.to[0] === owner.user.email && !JSON.stringify(sent).includes(code), 'Code goes only to the current account and never appears in the HTTP response');
  check((await request('/notification-settings/verify-request', { method: 'POST', body: {} })).status === 429, 'Rapid resend is rate limited in PostgreSQL');
  const wrong = code === '000000' ? '000001' : '000000';
  check((await request('/notification-settings/verify', { method: 'POST', body: { code: wrong } })).status === 400, 'Incorrect code is rejected');
  check((await prisma.notificationEmailVerification.findUniqueOrThrow({ where: { userId: owner.user.id } })).failedAttempts === 1, 'Rejected attempt is committed instead of rolled back');
  settings = await post('/notification-settings/verify', { code });
  check(settings.emailVerified && !settings.emailEnabled, 'Verification does not silently enable email');
  check(!await prisma.notificationEmailVerification.findUnique({ where: { userId: owner.user.id } }), 'Successful verification removes the challenge');
  check((await post('/notification-settings/verify', { code })).emailVerified, 'Repeated verification is safe after success');
  const old = await notice({ createdAt: new Date('2020-01-01') });
  settings = await ok('/notification-settings', { method: 'PATCH', body: { emailEnabled: true } });
  check(settings.emailEnabled && settings.emailVerified, 'Verified account explicitly opts in');
  const preference = await prisma.notificationPreference.findUniqueOrThrow({ where: { organisationId_userId: { organisationId: org, userId: owner.user.id } } });
  await ok('/notification-settings', { method: 'PATCH', body: { emailEnabled: true } });
  check((await prisma.notificationPreference.findUniqueOrThrow({ where: { organisationId_userId: { organisationId: org, userId: owner.user.id } } })).updatedAt.getTime() === preference.updatedAt.getTime(), 'Repeated opt-in preserves the original notification cutoff');
  const general = await notice({ type: 'GENERAL' });
  const read = await notice({ readAt: new Date() });
  const first = await notice();
  let result = await delivery.dispatch(org);
  check(result.accepted === 1, 'One eligible important unread update is accepted by the fake provider');
  const delivered = await prisma.notificationDelivery.findUniqueOrThrow({ where: { notificationId: first.id } });
  check(delivered.status === 'SENT' && delivered.providerId && delivered.sentAt, 'Provider acceptance is durably recorded');
  check(!await prisma.notificationDelivery.findUnique({ where: { notificationId: old.id } }) && !await prisma.notificationDelivery.findUnique({ where: { notificationId: general.id } }) && !await prisma.notificationDelivery.findUnique({ where: { notificationId: read.id } }), 'Old, general and already-read updates do not create email noise');
  const payload = calls.at(-1).payload;
  check(!JSON.stringify(payload).includes('PRIVATE DETAIL') && !JSON.stringify(payload).includes('PRIVATE BODY'), 'Mail contains no private work title or discussion body');
  const link = new URL(payload.text.match(/Open your update: (\S+)/)[1]);
  check(link.origin === 'https://product-os.example.test' && link.searchParams.get('workspace') === org && link.searchParams.get('notification') === first.id, 'Email link contains scoped IDs for application-authorised navigation');
  const beforeRepeat = calls.length; await delivery.dispatch(org);
  check(calls.length === beforeRepeat, 'Repeated dispatcher run does not resend accepted mail');

  const raced = await notice(); await prisma.notificationDelivery.create({ data: { notificationId: raced.id, nextAttemptAt: new Date(0) } });
  let releaseHold, enteredResolve;
  const entered = new Promise(resolve => { enteredResolve = resolve; });
  enteredSend = payload => { if (payload.text.includes(raced.id)) enteredResolve(); };
  hold = new Promise(resolve => { releaseHold = resolve; });
  const raceA = delivery.dispatch(org);
  await Promise.race([entered, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('The first worker did not enter the held send.')), 10000); timer.unref(); })]);
  const raceBPromise = delivery.dispatch(org); let raceB;
  try {
    raceB = await Promise.race([raceBPromise, new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('Second worker did not finish while the first lease was active.')), 10000);
      timer.unref();
    })]);
  } finally { releaseHold(); hold = undefined; enteredSend = undefined; await Promise.allSettled([raceA, raceBPromise]); }
  check(calls.filter(c => c.payload.text.includes(raced.id)).length === 1 && raceB.accepted === 0, 'Concurrent workers claim an event once while its lease is active');

  const retry = await notice(); behaviour = 'accepted-then-timeout';
  result = await delivery.dispatch(org);
  let retryJob = await prisma.notificationDelivery.findUniqueOrThrow({ where: { notificationId: retry.id } });
  check(result.retried === 1 && retryJob.status === 'PENDING' && retryJob.attempts === 1 && retryJob.nextAttemptAt > new Date(), 'Ambiguous provider response is retried with backoff');
  const firstAttempt = calls.at(-1); const receiptsBeforeRetry = receipts.size;
  const beforeEarlyRetry = calls.length;
  check((await delivery.dispatch(org)).accepted === 0 && calls.length === beforeEarlyRetry, 'A future retry is not reclaimed early, regardless of database session timezone');
  config.from = 'Product OS <changed@example.test>'; behaviour = 'accept';
  await prisma.notificationDelivery.update({ where: { id: retryJob.id }, data: { nextAttemptAt: new Date(0) } });
  await delivery.dispatch(org);
  retryJob = await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: retryJob.id } });
  check(retryJob.status === 'SENT' && retryJob.attempts === 2 && receipts.size === receiptsBeforeRetry, 'Provider idempotency prevents a duplicate after acceptance with a lost response');
  check(calls.at(-1).key === firstAttempt.key && JSON.stringify(calls.at(-1).payload) !== '' && calls.at(-1).payload.from === firstAttempt.payload.from && calls.at(-1).payload.text === firstAttempt.payload.text, 'Retry uses the frozen sender/body and original idempotency key');

  const recovering = await notice(); const recoveringJob = await queue(recovering);
  await prisma.notificationDelivery.update({ where: { id: recoveringJob.id }, data: { status: 'PROCESSING', leaseToken: 'lost-process', leaseUntil: new Date(0), attempts: 1 } });
  check((await delivery.dispatch(org)).accepted === 1, 'Expired worker lease can be recovered');
  const exhausted = await notice(); const exhaustedJob = await queue(exhausted);
  await prisma.notificationDelivery.update({ where: { id: exhaustedJob.id }, data: { attempts: 5 } });
  const expired = await notice(); const expiredJob = await queue(expired);
  await prisma.notificationDelivery.update({ where: { id: expiredJob.id }, data: { createdAt: new Date(Date.now() - 24 * 3600_000) } });
  const beforeExpiry = calls.length; result = await delivery.dispatch(org);
  check(result.failed === 2 && calls.length === beforeExpiry, 'Exhausted attempts and expired idempotency windows never issue another provider send');

  const permanent = await notice(); behaviour = 'permanent';
  check((await delivery.dispatch(org)).failed === 1 && (await prisma.notificationDelivery.findUniqueOrThrow({ where: { notificationId: permanent.id } })).lastErrorCode === 'PROVIDER_REJECTED', 'Permanent provider rejection is visible as a failed delivery without raw provider text');
  behaviour = 'rate'; const limited = await notice(); result = await delivery.dispatch(org);
  const limitedJob = await prisma.notificationDelivery.findUniqueOrThrow({ where: { notificationId: limited.id } });
  check(result.retried === 1 && limitedJob.nextAttemptAt.getTime() >= Date.now() + 170_000, 'Provider rate limits honor the retry interval');
  behaviour = 'accept';

  const revoked = await notice(); await queue(revoked); await prisma.notification.update({ where: { id: revoked.id }, data: { readAt: new Date() } });
  check((await delivery.dispatch(org)).skipped === 1 && (await prisma.notificationDelivery.findUniqueOrThrow({ where: { notificationId: revoked.id } })).status === 'SKIPPED', 'An update read after queuing is suppressed before sending');
  const privateTask = await prisma.actionItem.create({ data: { organisationId: org, productId: product.id, createdById: colleague.user.id, visibility: 'SHARED', title: 'Later becomes private' } });
  const privateNotice = await notice({ entityId: privateTask.id }); await queue(privateNotice);
  await prisma.actionItem.update({ where: { id: privateTask.id }, data: { visibility: 'PRIVATE' } });
  const beforePrivate = calls.length; result = await delivery.dispatch(org);
  check(result.skipped === 1 && calls.length === beforePrivate, 'Changed private-record access is checked immediately before external delivery');
  const pendingOff = await notice(); await queue(pendingOff);
  settings = await ok('/notification-settings', { method: 'PATCH', body: { emailEnabled: false } });
  check(!settings.emailEnabled && (await prisma.notificationDelivery.findUniqueOrThrow({ where: { notificationId: pendingOff.id } })).status === 'SKIPPED', 'Opting out cancels pending mail');
  check((await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: limitedJob.id } })).status === 'SKIPPED', 'Opt-out also cancels delayed retry work');

  const verifiedAt = new Date();
  await prisma.user.update({ where: { id: colleague.user.id }, data: { emailVerifiedAt: verifiedAt } });
  await prisma.notificationPreference.create({ data: { organisationId: org, userId: colleague.user.id, emailEnabled: true, updatedAt: new Date(0) } });
  const removedMember = await notice({ userId: colleague.user.id }); await queue(removedMember);
  await prisma.membership.delete({ where: { organisationId_userId: { organisationId: org, userId: colleague.user.id } } });
  check((await delivery.dispatch(org)).skipped === 1, 'Removed organisation membership suppresses previously queued mail');
  await prisma.user.update({ where: { id: viewer.user.id }, data: { emailVerifiedAt: verifiedAt } });
  check((await ok('/notification-settings', { method: 'PATCH', body: { emailEnabled: true }, auth: viewer.accessToken })).emailEnabled, 'Viewer may control their own notification preference');
  check((await request('/notification-settings', { method: 'PATCH', body: { emailEnabled: true }, auth: foreign.accessToken })).status === 403, 'Foreign account cannot enable another workspace delivery');

  const challengeUser = colleague.user.id;
  await prisma.membership.create({ data: { organisationId: org, userId: challengeUser, role: 'CONTRIBUTOR' } });
  await prisma.user.update({ where: { id: challengeUser }, data: { emailVerifiedAt: null } });
  const expectedCode = '123456';
  await prisma.notificationEmailVerification.create({ data: { userId: challengeUser, codeHash: verificationHash(challengeUser, colleague.user.email, expectedCode), expiresAt: new Date(Date.now() + 60000), requestedAt: new Date(0), windowStartedAt: new Date(), requestCount: 3 } });
  for (let attempt = 0; attempt < 5; attempt++) check((await request('/notification-settings/verify', { method: 'POST', body: { code: '000000' }, auth: colleague.accessToken })).status === 400, 'Bad verification attempt is rejected');
  check((await request('/notification-settings/verify', { method: 'POST', body: { code: expectedCode }, auth: colleague.accessToken })).status === 400, 'Correct code is rejected after the failed-attempt budget is exhausted');
  check((await request('/notification-settings/verify-request', { method: 'POST', body: {}, auth: colleague.accessToken })).status === 429, 'Hourly verification send limit survives multiple requests');
  await prisma.notificationEmailVerification.update({ where: { userId: challengeUser }, data: { expiresAt: new Date(0), failedAttempts: 0 } });
  check((await request('/notification-settings/verify', { method: 'POST', body: { code: expectedCode }, auth: colleague.accessToken })).status === 400, 'Expired code cannot verify an email');

  check((await request('/internal/notifications/deliver', { auth: null, organisation: null })).status === 401, 'Background job rejects anonymous calls');
  check((await request('/internal/notifications/deliver', { authorization: 'Bearer wrong', organisation: null })).status === 401, 'Background job rejects the wrong secret');
  configured = false;
  const jobResult = await ok('/internal/notifications/deliver', { auth: null, organisation: null, authorization: 'Bearer ' + process.env.CRON_SECRET });
  check(!jobResult.ready, 'Authorized job accurately reports missing optional provider configuration');
  check(await prisma.auditLog.count({ where: { organisationId: org, action: 'NOTIFICATION_EMAIL_VERIFIED', actorUserId: owner.user.id } }) === 1, 'Successful verification has one audit event');

  // Exercise an actual lead handoff and a release decision, not just seeded email rows.
  configured = true;
  await prisma.membership.update({ where: { organisationId_userId: { organisationId: org, userId: owner.user.id } }, data: { businessRole: 'PROJECT_MANAGER' } });
  await prisma.membership.update({ where: { organisationId_userId: { organisationId: org, userId: colleague.user.id } }, data: { businessRole: 'BUSINESS_ANALYST' } });
  await ok('/notification-settings', { method: 'PATCH', body: { emailEnabled: true } });
  const staffTask = await prisma.actionItem.create({ data: { organisationId: org, productId: product.id, createdById: colleague.user.id, assigneeId: viewer.user.id, visibility: 'SHARED', title: 'Pilot participant' } });
  const assign = await ok('/products/' + product.id + '/project-manager', { method: 'PATCH', auth: colleague.accessToken, body: { projectManagerId: owner.user.id } });
  check(assign.changed, 'Project manager handoff created alerts from the real assignment workflow');
  const lead = await prisma.notification.findFirstOrThrow({ where: { organisationId: org, type: 'PROJECT_MANAGER_ASSIGNED', userId: owner.user.id, entityId: product.id } });
  const team = await prisma.notification.findMany({ where: { organisationId: org, type: 'PROJECT_LEAD_CHANGED', entityId: product.id }, select: { userId: true } });
  check(team.length === 1 && team[0].userId === viewer.user.id, 'Lead-change announcement goes to the assigned teammate, not the whole company');
  check((await request('/notifications/'+lead.id+'/acknowledge', { method: 'PATCH', auth: viewer.accessToken, body: {} })).status === 404, 'Another member cannot acknowledge the manager’s handoff');
  const seen = await ok('/notifications/'+lead.id+'/read', { method: 'PATCH', body: {} });
  check(Boolean(seen.readAt) && !seen.acknowledgedAt, 'Marking a critical alert read does not acknowledge it');
  check((await ok('/notifications/'+lead.id+'/target')).acknowledgementNeeded, 'The email link can take the recipient to the actionable inbox receipt instead of silently bypassing it');
  const unreadAck = await ok('/notifications/inbox');
  check(unreadAck.awaitingAcknowledgement > 0 && unreadAck.notifications.some(n => n.id === lead.id && n.requiresAcknowledgement && !n.acknowledgedAt), 'Inbox shows that the read handoff still needs acknowledgement');
  await delivery.dispatch(org, 10);
  check((await prisma.notificationDelivery.findUniqueOrThrow({ where: { notificationId: lead.id } })).status === 'SENT', 'A read but unacknowledged handoff still reaches the fake email provider');
  const receiptsPath = '/notifications/projects/' + product.id + '/acknowledgements';
  const pendingReceipts = await ok(receiptsPath);
  check(pendingReceipts.some(r => r.id === lead.id && !r.acknowledgedAt && r.emailStatus === 'SENT'), 'Project manager sees waiting acknowledgement and provider acceptance separately');
  check((await request(receiptsPath, { auth: viewer.accessToken })).status === 403, 'An ordinary participant cannot inspect project acknowledgement receipts');
  const ack = await ok('/notifications/'+lead.id+'/acknowledge', { method: 'PATCH', body: {} });
  const repeat = await ok('/notifications/'+lead.id+'/acknowledge', { method: 'PATCH', body: {} });
  check(Boolean(ack.acknowledgedAt) && ack.acknowledgedAt === repeat.acknowledgedAt, 'Acknowledgement is durable and idempotent');
  check((await ok(receiptsPath)).some(r => r.id === lead.id && r.acknowledgedAt === ack.acknowledgedAt), 'Project receipt reflects the confirmed acknowledgement.');

  const pendingBeforeMail = await notice({ type: 'PROJECT_MANAGER_ASSIGNED', entityType: 'Product', entityId: product.id });
  await ok('/notifications/'+pendingBeforeMail.id+'/acknowledge', { method: 'PATCH', body: {} });
  await delivery.dispatch(org, 10);
  check(!await prisma.notificationDelivery.findUnique({ where: { notificationId: pendingBeforeMail.id } }), 'A handoff acknowledged before queueing does not send redundant email');
  const staleLead = await notice({ type: 'PROJECT_MANAGER_ASSIGNED', entityType: 'Product', entityId: product.id });
  await queue(staleLead);
  await prisma.product.update({ where: { id: product.id }, data: { projectManagerId: null } });
  await delivery.dispatch(org, 10);
  check((await prisma.notificationDelivery.findUniqueOrThrow({ where: { notificationId: staleLead.id } })).status === 'SKIPPED', 'A reassigned lead does not receive a stale queued handoff email');
  await prisma.product.update({ where: { id: product.id }, data: { projectManagerId: owner.user.id } });
  const release = await post('/products/' + product.id + '/releases', { version: 'pilot-alerts-1' });
  await post('/releases/' + release.id + '/decisions', { decision: 'NO_GO', note: 'Sample sign-off decision' });
  const decisions = await prisma.notification.findMany({ where: { organisationId: org, type: 'RELEASE_DECISION', entityId: release.id }, select: { userId: true } });
  check(decisions.length === 1 && decisions[0].userId === viewer.user.id, 'Release decision goes to the assigned project team rather than unrelated organisation members');

  await prisma.membership.update({ where: { organisationId_userId: { organisationId: org, userId: viewer.user.id } }, data: { role: 'CONTRIBUTOR', businessRole: 'STAFF' } });
  await post('/action-items/' + staffTask.id + '/escalate-blocker', { note: 'A sample blocker needs the delivery lead.' }, { auth: viewer.accessToken });
  const blocker = await prisma.notification.findFirstOrThrow({ where: { organisationId: org, entityId: staffTask.id, type: 'TASK_BLOCKER_ESCALATED' } });
  await delivery.dispatch(org, 10);
  check(blocker.userId === owner.user.id && (await prisma.notificationDelivery.findUniqueOrThrow({ where: { notificationId: blocker.id } })).status === 'SENT', 'A real blocker goes to the assigned manager by email');
  await prisma.actionItem.update({ where: { id: staffTask.id }, data: { status: 'IN_PROGRESS' } });
  await post('/action-items/' + staffTask.id + '/submit-review', { note: 'Completed the sample task.' }, { auth: viewer.accessToken });
  const review = await prisma.notification.findFirstOrThrow({ where: { organisationId: org, entityId: staffTask.id, type: 'TASK_REVIEW_REQUESTED' } });
  await delivery.dispatch(org, 10);
  check(review.userId === owner.user.id && (await prisma.notificationDelivery.findUniqueOrThrow({ where: { notificationId: review.id } })).status === 'SENT', 'A task review request goes to the assigned manager by email');
  await ok('/action-items/' + staffTask.id + '/review', { method: 'PATCH', body: { decision: 'RETURNED', note: 'Please add the missing sample evidence.' } });
  const returned = await prisma.notification.findFirstOrThrow({ where: { organisationId: org, entityId: staffTask.id, type: 'TASK_REVIEW_RETURNED' } });
  await delivery.dispatch(org, 10);
  check(returned.userId === viewer.user.id && (await prisma.notificationDelivery.findUniqueOrThrow({ where: { notificationId: returned.id } })).status === 'SENT', 'Returned work is emailed to its assigned teammate, not the rest of the company');
  console.log('PASS: ' + checks + ' notification delivery API/PostgreSQL checks; all provider calls were intercepted in-process.');
} finally {
  try { for (const id of organisations) await prisma.organisation.delete({ where: { id } }); for (const user of users) await prisma.user.delete({ where: { id: user.id } }); }
  finally { await app.close(); }
}
