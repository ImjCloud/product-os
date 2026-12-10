/** Rehearse the v0.46 (21 migrations) -> v0.47 (22 migrations) upgrade on an empty local database. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const run = promisify(execFile), require = createRequire(import.meta.url);
const { PrismaClient, Prisma } = require('@prisma/client');
const repository = fileURLToPath(new URL('..', import.meta.url));
const baseRevision = '67543432c2da5f7fc4709f5da543c51769f9c860';
const newMigration = '20261210090000_team_communications';
const url = process.env.DATABASE_URL;
if (!url || !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('Use a fresh disposable local PostgreSQL database.');
// Never inherit a pooled or external application connection for a migration rehearsal.
const prisma = new PrismaClient({ datasources: { db: { url } } });
const environment = { ...process.env, DATABASE_URL: url, DATABASE_URL_POOLED: '', RESEND_API_KEY: '' };
const temporary = await mkdtemp(join(tmpdir(), 'product-os-upgrade-'));
const oldTables = ['User', 'Organisation', 'Membership', 'Product', 'Requirement', 'ActionItem', 'Notification'];
const newTables = ['Conversation', 'ConversationMessage', 'ConversationParticipant', 'NotificationPreference', 'NotificationEmailVerification', 'NotificationDelivery'];
let checks = 0;
function check(value, message) { assert.ok(value, message); checks++; }
function same(actual, expected, message) { assert.deepEqual(actual, expected, message); checks++; }
async function command(executable, args) {
  const { stdout } = await run(executable, args, { cwd: repository, env: environment, maxBuffer: 2 * 1024 * 1024 });
  return stdout;
}
async function snapshot(tables, stripAddedColumns = false) {
  const output = {};
  for (const table of tables) {
    // Identifiers are fixed test constants, never supplied by a caller or database record.
    const order = table === 'NotificationEmailVerification' ? 'userId' : 'id';
    const rows = await prisma.$queryRaw(Prisma.sql`SELECT to_jsonb(t) AS row FROM ${Prisma.raw(`"${table}"`)} t ORDER BY ${Prisma.raw(`"${order}"`)}`);
    output[table] = rows.map(({ row }) => {
      if (stripAddedColumns && table === 'User') delete row.emailVerifiedAt;
      if (stripAddedColumns && table === 'Notification') delete row.conversationMessageId;
      return row;
    });
  }
  return output;
}
const migrationHistory = () => prisma.$queryRaw`SELECT migration_name, checksum, finished_at, rolled_back_at, applied_steps_count FROM "_prisma_migrations" ORDER BY migration_name`;
try {
  await prisma.$connect();
  const tables = await prisma.$queryRaw`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
  check(tables.length === 0, 'Rehearsal refuses to operate on a populated database');
  const files = (await command('git', ['ls-tree', '-r', '--name-only', baseRevision, '--', 'prisma/schema.prisma', 'prisma/migrations'])).trim().split('\n');
  for (const file of files) {
    assert.ok(file.startsWith('prisma/') && !file.includes('..'), 'Unexpected snapshot path');
    const target = join(temporary, file); await mkdir(dirname(target), { recursive: true });
    await writeFile(target, await command('git', ['show', `${baseRevision}:${file}`]));
  }
  check(files.filter(file => file.endsWith('/migration.sql')).length === 21, 'The v0.46 snapshot contains the expected 21 migrations');
  console.log(`BASE: ${baseRevision}; 21 migration files extracted into an isolated temporary schema.`);
  console.log(await command(process.execPath, [join(repository, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', join(temporary, 'prisma/schema.prisma')]));
  const beforeHistory = await migrationHistory();
  check(beforeHistory.length === 21 && beforeHistory.every(row => row.finished_at && !row.rolled_back_at), 'All 21 baseline migrations applied successfully');
  check((await prisma.$queryRaw`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'Conversation'`).length === 0, 'Communication tables do not exist before the upgrade');
  check((await prisma.$queryRaw`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'User' AND column_name = 'emailVerifiedAt'`).length === 0, 'Old users have no email verification column before the upgrade');

  const suffix = randomUUID();
  const ids = Object.fromEntries(['owner', 'colleague', 'organisation', 'ownerMembership', 'colleagueMembership', 'product', 'archivedProduct', 'requirement', 'completedRequirement', 'privateAction', 'sharedAction', 'unreadNotice', 'readNotice'].map(key => [key, `${key}-${suffix}`]));
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`INSERT INTO "User" (id, email, name, "passwordHash", "entraObjectId", "entraTenantId", "createdAt", "updatedAt") VALUES
      (${ids.owner}, ${`upgrade-owner-${suffix}@example.test`}, 'Existing owner', 'synthetic-existing-hash', 'synthetic-existing-object', 'synthetic-existing-tenant', TIMESTAMP '2026-12-09 12:00:00', TIMESTAMP '2026-12-09 13:00:00'),
      (${ids.colleague}, ${`upgrade-colleague-${suffix}@example.test`}, 'Existing contributor', 'synthetic-other-hash', NULL, NULL, TIMESTAMP '2026-12-09 12:00:00', TIMESTAMP '2026-12-09 13:00:00')`;
    await tx.$executeRaw`INSERT INTO "Organisation" (id, name, slug, "createdAt", "updatedAt") VALUES (${ids.organisation}, 'Existing workspace', ${`upgrade-${suffix}`}, TIMESTAMP '2026-12-09 12:00:00', TIMESTAMP '2026-12-09 13:00:00')`;
    await tx.$executeRaw`INSERT INTO "Membership" (id, "organisationId", "userId", role, "createdAt") VALUES
      (${ids.ownerMembership}, ${ids.organisation}, ${ids.owner}, 'OWNER', TIMESTAMP '2026-12-09 12:00:00'),
      (${ids.colleagueMembership}, ${ids.organisation}, ${ids.colleague}, 'CONTRIBUTOR', TIMESTAMP '2026-12-09 12:00:00')`;
    await tx.$executeRaw`INSERT INTO "Product" (id, "organisationId", name, description, "archivedAt", "createdAt", "updatedAt") VALUES
      (${ids.product}, ${ids.organisation}, 'Existing active product', 'Keep its existing workflows', NULL, TIMESTAMP '2026-12-09 12:00:00', TIMESTAMP '2026-12-09 13:00:00'),
      (${ids.archivedProduct}, ${ids.organisation}, 'Existing archived product', 'Retain archive state', TIMESTAMP '2026-12-09 14:00:00', TIMESTAMP '2026-12-09 12:00:00', TIMESTAMP '2026-12-09 13:00:00')`;
    await tx.$executeRaw`INSERT INTO "Requirement" (id, "organisationId", "productId", title, problem, "userStory", acceptance, status, owner, "externalRef", priority, reach, impact, confidence, effort, "createdAt", "updatedAt") VALUES
      (${ids.requirement}, ${ids.organisation}, ${ids.product}, 'Existing requirement', 'Preserve the problem field', 'As a teammate, I need reliable updates.', 'Existing acceptance criteria', 'IN_BUILD', 'Existing owner', 'REQ-OLD-001', 'HIGH', 250, 3.5, 80, 4, TIMESTAMP '2026-12-09 12:00:00', TIMESTAMP '2026-12-09 13:00:00'),
      (${ids.completedRequirement}, ${ids.organisation}, ${ids.product}, 'Completed existing requirement', 'Existing completed problem', '', 'Already accepted', 'SHIPPED', 'Existing contributor', 'REQ-OLD-002', 'MEDIUM', 100, 1, 50, 2, TIMESTAMP '2026-12-09 12:00:00', TIMESTAMP '2026-12-09 13:00:00')`;
    await tx.$executeRaw`INSERT INTO "ActionItem" (id, "organisationId", "productId", title, description, status, priority, visibility, "assigneeId", "createdById", "requirementId", "externalRef", "startAt", "dueAt", "createdAt", "updatedAt") VALUES
      (${ids.privateAction}, ${ids.organisation}, ${ids.product}, 'Existing private action', 'Private content remains private', 'TODO', 'HIGH', 'PRIVATE', ${ids.owner}, ${ids.owner}, ${ids.requirement}, 'TASK-OLD-001', TIMESTAMP '2026-12-09 10:00:00', TIMESTAMP '2026-12-12 18:00:00', TIMESTAMP '2026-12-09 12:00:00', TIMESTAMP '2026-12-09 13:00:00'),
      (${ids.sharedAction}, ${ids.organisation}, ${ids.product}, 'Existing shared completed action', 'Existing shared detail', 'DONE', 'MEDIUM', 'SHARED', ${ids.colleague}, ${ids.owner}, ${ids.completedRequirement}, 'TASK-OLD-002', TIMESTAMP '2026-12-08 10:00:00', TIMESTAMP '2026-12-09 18:00:00', TIMESTAMP '2026-12-09 12:00:00', TIMESTAMP '2026-12-09 13:00:00')`;
    await tx.$executeRaw`INSERT INTO "Notification" (id, "organisationId", "userId", type, title, body, "entityType", "entityId", "readAt", "createdAt") VALUES
      (${ids.unreadNotice}, ${ids.organisation}, ${ids.colleague}, 'ACTION_ASSIGNED', 'Existing assignment update', 'Preserve existing body', 'ActionItem', ${ids.sharedAction}, NULL, TIMESTAMP '2026-12-09 12:00:00'),
      (${ids.readNotice}, ${ids.organisation}, ${ids.owner}, 'GENERAL', 'Existing read update', 'Preserve read state', NULL, NULL, TIMESTAMP '2026-12-09 14:00:00', TIMESTAMP '2026-12-09 12:00:00')`;
  });
  const before = await snapshot(oldTables);
  same(Object.fromEntries(oldTables.map(table => [table, before[table].length])), { User: 2, Organisation: 1, Membership: 2, Product: 2, Requirement: 2, ActionItem: 2, Notification: 2 }, 'Seeded 13 representative existing records across seven old models');
  console.log('SEEDED: 13 old records; shared/private actions, active/archived products, read/unread notifications, requirement problem/prioritisation, owners and dates.');

  const migrationSql = await readFile(join(repository, 'prisma/migrations', newMigration, 'migration.sql'));
  console.log(`UPGRADE SQL: ${newMigration}; sha256=${createHash('sha256').update(migrationSql).digest('hex')}`);
  console.log(await command('npm', ['run', 'db:deploy']));
  const afterHistory = await migrationHistory();
  check(afterHistory.length === 22 && afterHistory.every(row => row.finished_at && !row.rolled_back_at), 'All 22 migrations completed without an unresolved failure');
  same(afterHistory.filter(row => row.migration_name !== newMigration), beforeHistory, 'Existing 21 migration checksums and applied records remain unchanged');
  check(afterHistory.some(row => row.migration_name === newMigration), 'Exactly the team communications migration was added');
  const after = await snapshot(oldTables, true);
  for (const table of oldTables) same(after[table], before[table], `${table}: every existing column value and row count is preserved`);
  const existingUsers = await prisma.user.findMany({ where: { id: { in: [ids.owner, ids.colleague] } }, select: { id: true, emailVerifiedAt: true } });
  check(existingUsers.every(row => row.emailVerifiedAt === null), 'Upgrade does not silently verify existing email addresses');
  const existingNotices = await prisma.notification.findMany({ where: { id: { in: [ids.unreadNotice, ids.readNotice] } }, select: { conversationMessageId: true } });
  check(existingNotices.every(row => row.conversationMessageId === null), 'Existing notifications retain a nullable message reference');
  const emptyNewTables = await snapshot(newTables);
  check(newTables.every(table => emptyNewTables[table].length === 0), 'All six new tables are available and initially empty');

  const conversation = await prisma.conversation.create({ data: { organisationId: ids.organisation, productId: ids.product, createdById: ids.owner, clientId: randomUUID(), requestHash: 'synthetic-conversation-hash', title: 'Post-upgrade team discussion', contextType: 'Requirement', contextId: ids.requirement } });
  const message = await prisma.conversationMessage.create({ data: { organisationId: ids.organisation, conversationId: conversation.id, authorId: ids.owner, clientId: randomUUID(), requestHash: 'synthetic-message-hash', body: 'The existing requirement remains linked.', mentionedUserIds: [ids.colleague] } });
  const participant = await prisma.conversationParticipant.create({ data: { organisationId: ids.organisation, conversationId: conversation.id, userId: ids.colleague } });
  check(!participant.following && !participant.followPreferenceSet && participant.lastReadAt === null && participant.lastReadMessageId === null, 'Participant defaults preserve explicit follow/read semantics');
  const preference = await prisma.notificationPreference.create({ data: { organisationId: ids.organisation, userId: ids.colleague } });
  check(!preference.emailEnabled, 'New notification preferences default to email disabled');
  const verification = await prisma.notificationEmailVerification.create({ data: { userId: ids.colleague, codeHash: 'synthetic-verification-hash', requestedAt: new Date(), windowStartedAt: new Date(), expiresAt: new Date(Date.now() + 900000) } });
  check(verification.requestCount === 1 && verification.failedAttempts === 0, 'Verification challenge defaults are available after upgrade');
  const notice = await prisma.notification.create({ data: { organisationId: ids.organisation, userId: ids.colleague, type: 'CONVERSATION_MENTION', title: 'Post-upgrade mention', body: 'Open the existing product discussion.', entityType: 'Conversation', entityId: conversation.id, conversationMessageId: message.id } });
  const delivery = await prisma.notificationDelivery.create({ data: { notificationId: notice.id, createdAt: new Date(), nextAttemptAt: new Date() } });
  check(delivery.status === 'PENDING' && delivery.attempts === 0 && delivery.payload === null && delivery.leaseToken === null, 'Delivery outbox is writable with safe initial defaults');
  check((await prisma.notification.findUnique({ where: { id: notice.id }, include: { conversationMessage: true, delivery: true } })).conversationMessage.id === message.id, 'New notification source-message relationship works beside old nullable rows');
  await assert.rejects(() => prisma.notificationPreference.create({ data: { organisationId: ids.organisation, userId: ids.colleague } }), error => error.code === 'P2002'); checks++;
  await assert.rejects(() => prisma.notificationDelivery.create({ data: { notificationId: notice.id } }), error => error.code === 'P2002'); checks++;
  await assert.rejects(() => prisma.conversationMessage.create({ data: { organisationId: ids.organisation, conversationId: 'missing-conversation', authorId: ids.owner, clientId: randomUUID(), requestHash: 'synthetic-invalid-hash', body: 'Must fail' } }), error => error.code === 'P2003'); checks++;
  const beforeRepeat = await snapshot([...oldTables, ...newTables]);
  console.log(await command('npm', ['run', 'db:deploy']));
  same(await migrationHistory(), afterHistory, 'A repeated deploy applies no extra migration');
  same(await snapshot([...oldTables, ...newTables]), beforeRepeat, 'Repeated deploy preserves old and newly created records exactly');
  console.log(`PASS: ${checks} populated-database upgrade checks; 21 -> 22 migrations; all 13 seeded legacy records preserved; six new tables writable; repeat deploy unchanged.`);
} finally {
  await prisma.$disconnect();
  await rm(temporary, { recursive: true, force: true });
}
