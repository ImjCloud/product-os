/** Run against a disposable PostgreSQL database after prisma migrate deploy and npm run build. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
const require = createRequire(import.meta.url);
require('reflect-metadata');
const { PrismaClient } = require('@prisma/client');
const { OrganisationsController } = require('../dist/organisations/organisations.controller');
const { WorkspaceIntelligenceController } = require('../dist/workspace-intelligence/workspace-intelligence.controller');
const { AnalysisRegistersController } = require('../dist/analysis-registers/analysis-registers.controller');
const { AnalysisDeliveryController } = require('../dist/analysis-delivery/analysis-delivery.controller');
const { InitiativesController } = require('../dist/initiatives/initiatives.controller');
const { MetricsController } = require('../dist/metrics/metrics.controller');
const { AuditController } = require('../dist/audit/audit.controller');
const { NotificationsController } = require('../dist/notifications/notifications.controller');
const { DigestController } = require('../dist/notifications/digest.controller');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must point to a disposable test database.');
const prisma = new PrismaClient();
const suffix = randomUUID();
const users = [];
let organisation;
let checks = 0;
function check(condition, message) { assert.ok(condition, message); checks += 1; }
const privateMarker = `PRIVATE-TASK-${suffix}`;
const noPrivate = result => check(!JSON.stringify(result).includes(privateMarker), 'Another member\'s private task content must not be exposed');
try {
  for (const name of ['Alice', 'Bob']) users.push(await prisma.user.create({ data: { email: `${name.toLowerCase()}-${suffix}@example.test`, name } }));
  const [alice, bob] = users;
  organisation = await prisma.organisation.create({ data: { name: 'Privacy integration', slug: `privacy-${suffix}` } });
  const organisationId = organisation.id;
  await prisma.membership.createMany({ data: users.map(user => ({ organisationId, userId: user.id, role: 'OWNER' })) });
  const product = await prisma.product.create({ data: { organisationId, name: 'Privacy test product' } });
  const productId = product.id;
  const req = { user: { sub: alice.id }, organisationMembership: { organisationId, userId: alice.id, role: 'OWNER' }, headers: {} };
  const requirement = await prisma.requirement.create({ data: { organisationId, productId, title: 'Privacy test requirement' } });
  const initiative = await prisma.initiative.create({ data: { organisationId, productId, name: 'Privacy initiative' } });
  const tasks = [];
  for (const task of [
    { title: 'Shared task', createdById: bob.id, visibility: 'SHARED' },
    { title: 'My private task', createdById: alice.id, visibility: 'PRIVATE' },
    { title: privateMarker, createdById: bob.id, visibility: 'PRIVATE' },
  ]) tasks.push(await prisma.actionItem.create({ data: { organisationId, productId, requirementId: requirement.id, initiativeId: initiative.id, assigneeId: alice.id, status: 'BLOCKED', dueAt: new Date('2020-01-01'), ...task } }));
  for (const task of tasks) {
    await prisma.notification.create({ data: { organisationId, userId: alice.id, type: 'ACTION_ASSIGNED', title: task.title, body: task.title, entityType: 'ActionItem', entityId: task.id } });
    await prisma.auditLog.create({ data: { organisationId, actorUserId: task.createdById, entityType: 'ActionItem', entityId: task.id, action: 'CREATED', after: { title: task.title } } });
  }
  await prisma.notification.create({ data: { organisationId, userId: alice.id, type: 'GENERAL', title: 'General update', body: 'Workspace update' } });
  await prisma.auditLog.create({ data: { organisationId, actorUserId: bob.id, entityType: 'Initiative', entityId: initiative.id, action: 'UPDATED', before: { name: 'Old', _count: { actionItems: 3 } }, after: { name: initiative.name, _count: { actionItems: 3 } } } });
  const portfolio = await new OrganisationsController(prisma).portfolioOverview(req, organisationId);
  noPrivate(portfolio); check(portfolio.totals.actionsOpen === 2 && portfolio.attentionItems.length === 2, 'Portfolio counts and attention must use the same visibility boundary');
  const workspace = new WorkspaceIntelligenceController(prisma);
  const myWork = await workspace.myWork(req, productId);
  noPrivate(myWork); check(myWork.actions.length === 2 && myWork.notifications.length === 3, 'My Work must exclude inaccessible assigned tasks and their notifications');
  const report = await workspace.report(req, productId, 'DELIVERY');
  noPrivate(report); check(report.summary.openActions === 2, 'Report counts must exclude inaccessible tasks');
  const analysis = new AnalysisRegistersController(prisma);
  const intelligence = await analysis.portfolioIntelligence(req, productId);
  noPrivate(intelligence); check(intelligence.counts.actionsOutstanding === 2, 'Portfolio intelligence counts must be scoped');
  await prisma.changeRequest.create({ data: { organisationId, productId, initiativeId: initiative.id, title: 'Check impact' } });
  const changeImpact = await analysis.changeImpact(req, productId);
  check(changeImpact[0].impactAssessment.affected.actionItem === 2, 'Change impact must not disclose private counts');
  const delivery = new AnalysisDeliveryController(prisma);
  const traceability = await delivery.traceability(req, productId);
  noPrivate(traceability); check(traceability.summary.actions === 2 && traceability.requirements[0].actionItems.length === 2, 'Nested task links must have the same visibility rule as the flat list');
  const command = await delivery.initiativeCommand(req, productId, initiative.id);
  noPrivate(command); check(command.counts.actions === 2, 'Initiative command must exclude inaccessible tasks');
  const metrics = await new MetricsController(prisma).overview(req, productId);
  check(metrics.actionItems.reduce((sum, row) => sum + row.count, 0) === 2, 'Overview status counts must be scoped');
  const initiatives = new InitiativesController(prisma);
  check((await initiatives.list(req, productId))[0]._count.actionItems === 2, 'Initiative relation counts must be scoped');
  await assert.rejects(initiatives.promoteAction(req, tasks[2].id, { initiativeId: initiative.id }), error => error.getStatus() === 404); checks += 1;
  await prisma.workflowStage.create({ data: { organisationId, productId, key: 'TESTING', name: 'Test gate', sortOrder: 0, isGate: true, transitionRules: { requireNoOpenActions: true, requireNoBlockedActions: true } } });
  const gate = await initiatives.stageReadiness(req, initiative.id);
  check(gate.stages[0].checks.every(item => item.count === 1), 'Organisation workflow gates must assess shared tasks only');
  await initiatives.update(req, initiative.id, { objective: 'Updated objective' });
  const rawInitiativeAudits = await prisma.auditLog.findMany({ where: { organisationId, entityType: 'Initiative', entityId: initiative.id, action: 'UPDATED' }, orderBy: { createdAt: 'desc' } });
  check(!('_count' in rawInitiativeAudits[0].after), 'New initiative audit entries must omit caller-specific private task counts');
  const audit = new AuditController(prisma);
  const feed = await audit.list(req, {});
  noPrivate(feed); check(!JSON.stringify(feed.filter(row => row.entityType === 'Initiative')).includes('actionItems'), 'Historical unfiltered relation counts must be redacted');
  const history = await audit.history(req, 'Initiative', initiative.id);
  check(!JSON.stringify(history).includes('actionItems'), 'Direct initiative history must also redact legacy counts');
  await assert.rejects(audit.history(req, 'ActionItem', tasks[2].id), error => error.getStatus() === 404); checks += 1;
  const notifications = new NotificationsController(prisma);
  noPrivate(await notifications.list(req));
  check((await notifications.readAll(req)).updated === 3, 'Mark all read must count/update visible notifications only');
  check((await prisma.notification.findFirst({ where: { entityId: tasks[2].id } })).readAt === null, 'Private notification must remain untouched');
  const hiddenSnapshot = await prisma.digestSnapshot.create({ data: { organisationId, productId, createdById: bob.id, title: 'Historical private totals', summary: { actions: 9, actionScope: 'SHARED' } } });
  const ownSnapshot = await prisma.digestSnapshot.create({ data: { organisationId, productId, createdById: alice.id, title: 'My historical totals', summary: { actions: 7 } } });
  const digest = new DigestController(prisma);
  const saved = await digest.create(req, productId, { title: 'Safe current digest', summary: { actions: 999, privateTitle: privateMarker, actionScope: 'SHARED' } });
  noPrivate(saved); check(saved.summary.actions === 1 && saved.summary.actionScope === 'SHARED', 'Saved digest must be regenerated from shared actions, not trust browser-provided counts');
  const snapshots = await digest.list(req, productId);
  check(!snapshots.some(row => row.id === hiddenSnapshot.id) && snapshots.some(row => row.id === ownSnapshot.id), 'Historical snapshots remain creator-only even with a forged shared-scope JSON marker');
  check(snapshots.find(row => row.id === ownSnapshot.id).actionScope === 'LEGACY', 'Historical snapshot scope is classified server-side');
  check(snapshots.find(row => row.id === saved.id).actionScope === 'SHARED' && saved.actionScope === 'SHARED', 'Server-created shared snapshots have an authoritative scope for comparison');
  const bobReq = { ...req, user: { sub: bob.id }, organisationMembership: { ...req.organisationMembership, userId: bob.id } };
  check((await digest.list(bobReq, productId)).some(row => row.id === saved.id), 'New shared-only snapshots remain available to other organisation members');
  console.log(`PASS: ${checks} action privacy integration checks (PostgreSQL).`);
} finally {
  if (organisation) await prisma.organisation.delete({ where: { id: organisation.id } });
  for (const user of users) await prisma.user.delete({ where: { id: user.id } });
  await prisma.$disconnect();
}
