import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const url = process.env.DATABASE_URL;
if (!url || !['localhost', '127.0.0.1'].includes(new URL(url).hostname)) throw new Error('Use a disposable local database.');
const req = createRequire(import.meta.url);
req('reflect-metadata');
const { NestFactory } = req('@nestjs/core');
const { AppModule } = req('../dist/app.module');
const { PrismaService } = req('../dist/database/prisma.service');
process.env.JWT_SECRET = randomBytes(48).toString('hex');
const apiPort = +(process.env.STAFF_API_PORT || 4494), webPort = +process.env.STAFF_WEB_PORT;
const base = `http://localhost:${apiPort}/api`;
const webOrigin = `http://localhost:${webPort}`;
const app = await NestFactory.create(AppModule, { logger: false });
app.setGlobalPrefix('api');
if (webPort) app.enableCors({ origin: webOrigin });
await app.listen(apiPort, '127.0.0.1');
const db = app.get(PrismaService), tag = randomUUID().slice(0, 8);
let web, browser, checks = 0;
const ok = (value, expected, what) => { assert.deepEqual(value, expected, what); checks++; };
const method = (verb, body) => [verb, body];
async function call(path, user, org, [verb, body] = ['GET']) {
  const headers = { 'Content-Type': 'application/json' };
  if (user) headers.Authorization = 'Bearer ' + user.accessToken;
  if (org) headers['X-Organisation-Id'] = org.id;
  const response = await fetch(base + path, { headers, method: verb, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json(), cache: response.headers.get('cache-control') };
}
async function account(name) {
  const email = name.toLowerCase().replaceAll(' ', '-') + '-' + tag + '@example.test';
  const credentials = { name, email, password: randomBytes(18).toString('hex') };
  const record = await call('/auth/register', null, null, method('POST', credentials));
  ok(record.status, 201, 'register synthetic user');
  return { ...record.data, credentials };
}
async function membership(organisation, user, role, businessRole = null, companySetupOnly = false) {
  return db.membership.create({ data: { organisationId: organisation.id, userId: user.user.id, role, businessRole, companySetupOnly } });
}


try {
  const [ba, manager, staff, otherStaff] = await Promise.all(['Casey Analyst', 'Robin Manager', 'Jamie Staff', 'Lee Staff'].map(account));
  const company = await db.organisation.create({ data: { name: 'Fictional staff pilot', slug: 'staff-' + tag } });
  await Promise.all([membership(company, ba, 'CONTRIBUTOR', 'BUSINESS_ANALYST'),
    membership(company, manager, 'CONTRIBUTOR', 'PROJECT_MANAGER'), membership(company, staff, 'CONTRIBUTOR', 'STAFF'),
    membership(company, otherStaff, 'CONTRIBUTOR', 'STAFF')]);
  const organisationId = company.id;
  const project = await db.product.create({ data: { organisationId, name: 'Fictional project',
    leadAnalystId: ba.user.id, projectManagerId: manager.user.id } });
  const legacy = await db.product.create({ data: { organisationId, name: 'Out of staff scope' } });
  const productId = project.id;
  const requirement = await db.requirement.create({ data: { organisationId, productId, title: 'Sample receipt requirement',
    problem: 'A teller needs a receipt.', acceptance: 'Exactly one receipt for each successful transaction.', owner: 'Internal owner' } });
  const unlinkedRequirement = await db.requirement.create({ data: { organisationId, productId, title: 'Unrelated client requirement' } });
  const [task, standalone, otherTask] = await Promise.all([
    db.actionItem.create({ data: { organisationId, productId, title: 'Verify sample receipt', description: 'Confirm the sample once.',
      assigneeId: staff.user.id, createdById: manager.user.id, visibility: 'SHARED', requirementId: requirement.id } }),
    db.actionItem.create({ data: { organisationId, productId, title: 'Standalone sample task', description: 'Check the sample handover.',
      assigneeId: staff.user.id, createdById: manager.user.id, visibility: 'SHARED' } }),
    db.actionItem.create({ data: { organisationId, productId, title: 'Another staff member’s task',
      assigneeId: otherStaff.user.id, createdById: manager.user.id, visibility: 'SHARED', requirementId: unlinkedRequirement.id } }),
  ]);
  const p = '/products/' + productId, t = '/action-items/' + task.id;
  for (const path of [p + '/requirements', p + '/feedback', p + '/action-items', p + '/workbook/template',
    p + '/documents', p + '/releases', p + '/metrics', p + '/initiatives', p + '/workflow-stages',
    p + '/approvals', p + '/reports/DELIVERY', '/audit', '/organisations/' + company.id + '/members',
    '/organisations/' + company.id + '/portfolio-overview', '/requirements/' + requirement.id + '/detail']) {
    ok((await call(path, staff, company)).status, 403, path + ' is outside staff work');
  }
  ok((await call(p + '/releases', staff, company, method('POST', { version: 'test' }))).status, 403, 'staff cannot initiate release');
  ok((await call(p + '/releases', ba, company, method('POST', { version: 'BA draft' }))).status, 201, 'BA may initiate sign-off by opening a draft');
  ok((await call(p + '/releases', manager, company, method('POST', { version: 'Manager draft' }))).status, 201, 'assigned manager may initiate sign-off');
  ok((await call('/products', staff, company)).data, [{ id: productId, name: project.name }], 'projects only where assigned, no management fields');
  ok((await call('/products/' + legacy.id + '/my-work', staff, company)).status, 403, 'legacy project without assigned work unavailable');
  const queue = await call(p + '/my-work', staff, company);
  ok(queue.status, 200, JSON.stringify(queue.data));
  ok(queue.data.actions.map(x => x.id).sort(), [task.id, standalone.id].sort(), 'only assigned tasks');
  ok(queue.data.actions.every(x => !x.release && !x.initiative && !x.requirement), true, 'queue excludes release and planning details; requirements open in task only');
  const owned = await call(t + '/assigned-detail', staff, company);
  ok(owned.status, 200, JSON.stringify(owned.data));
  ok(owned.data.requirement, { title: requirement.title, problem: requirement.problem, userStory: '', acceptance: requirement.acceptance }, 'only assigned requirement context');
  ok(owned.cache, 'private, no-store', 'staff details are not cacheable');
  ok(owned.data.taskVersion, 1, 'new assignment starts at version 1');
  ok(owned.data.versionHistory, [], 'new assignment has no prior submissions');
  ok((await call('/action-items/' + standalone.id + '/assigned-detail', staff, company)).data.requirement, null, 'standalone tasks still usable');
  ok((await call('/action-items/' + otherTask.id + '/assigned-detail', staff, company)).status, 404, 'another person’s task cannot be read');
  ok((await call(t, staff, company, method('PATCH', { title: 'Unapproved edit' }))).status, 403, 'cannot edit task instructions');
  ok((await call(t, staff, company, method('PATCH', { status: 'DONE' }))).status, 403, 'cannot self-approve completion');
  ok((await call(t + '/submit-review', staff, company, method('POST', { note: 'Not started yet' }))).status, 400, 'new task cannot be submitted before start');
  ok((await call('/action-items/' + standalone.id, staff, company, method('PATCH', { status: 'IN_PROGRESS' }))).status, 200, 'staff can start assigned work');
  ok((await call('/action-items/' + standalone.id + '/submit-review', staff, company, method('POST', { note: '  ' }))).status, 400, 'review requires a substantive note');
  ok((await call('/action-items/' + standalone.id + '/submit-review', staff, company, method('POST', { note: 'Sample complete', evidenceUrl: 'file:///tmp/x' }))).status, 400, 'evidence must be an ordinary web link');

  ok((await call('/action-items/' + otherTask.id, staff, company, method('PATCH', { status: 'IN_PROGRESS' }))).status, 404, 'cannot update unassigned task');
  await db.notification.create({ data: { organisationId, userId: staff.user.id, type: 'ACTION_ASSIGNED',
    title: 'Unassigned task alert should not leak', body: 'Unrelated sample text', entityType: 'ActionItem', entityId: otherTask.id } });
  ok((await call('/notifications/inbox', staff, company)).data.notifications, [], 'notifications respect current assignments');
  ok((await call(p + '/conversations', staff, company)).status, 200, 'team conversations still available');
  ok((await call('/private-chats', staff, company)).status, 200, 'private chat still available');
  ok((await call('/private-opportunities', staff, company)).status, 200, 'can receive explicitly shared opportunities');
  if (webPort) {
    const { chromium } = req(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');
    const launch = { args: ['--no-sandbox', '--disable-dev-shm-usage'] };
    if (process.env.CHROMIUM_PACKAGE_PATH) {
      const { default: binary } = await import(pathToFileURL(process.env.CHROMIUM_PACKAGE_PATH).href);
      launch.executablePath = await binary.executablePath();
      launch.args = [...new Set([...launch.args, ...binary.args])].filter(flag => !['--disable-web-security', '--allow-running-insecure-content'].includes(flag));
    } else if (process.env.CHROMIUM_EXECUTABLE) launch.executablePath = process.env.CHROMIUM_EXECUTABLE;
    web = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(webPort), '--hostname', '127.0.0.1'], { cwd: 'apps/web', stdio: 'ignore' });
    for (let n = 0; n < 100 && !await fetch(webOrigin).then(response => response.ok).catch(() => false); n++) await sleep(200);
    browser = await chromium.launch(launch);
    async function signIn(user) {
      const context = await browser.newContext(), page = await context.newPage();
      page.setDefaultTimeout(15000);
      await page.goto(webOrigin);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.getByLabel('Email address').fill(user.credentials.email);
      await page.getByLabel('Password', { exact: true }).fill(user.credentials.password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      return page;
    }


    const page = await signIn(staff);
    await page.getByRole('heading', { name: 'My Work', exact: true, level: 1 }).waitFor();
    const nav = page.locator('#workspace-navigation');
    ok((await nav.getByRole('navigation', { name: 'Workspace navigation' }).getByRole('button').allTextContents()).map(x => x.trim()),
      ['My Work', 'My Work', 'Conversations', 'Private chat', 'Shared opportunities', 'Notifications'], 'staff navigation keeps only work and communication');
    ok(await page.getByText(otherTask.title, { exact: true }).count(), 0, 'other staff work not visible');
    ok(await page.getByText('Open task register →', { exact: true }).count(), 0, 'no project-wide register');
    await page.getByRole('button', { name: /Verify sample receipt/ }).click();
    const dialog = page.getByRole('dialog', { name: task.title, exact: true });
    await dialog.getByText(requirement.acceptance, { exact: true }).waitFor();
    ok(await dialog.getByText(unlinkedRequirement.title, { exact: true }).count(), 0, 'unlinked requirement not displayed');
    ok(await dialog.getByRole('button', { name: /import|sign-off|workbook/i }).count(), 0, 'no elevated tools in task popup');
    ok(await dialog.getByRole('button', { name: 'Submit for review', exact: true }).count(), 0, 'new task shows no submit before start');
    await dialog.getByRole('button', { name: 'Start work', exact: true }).click();
    await dialog.getByText('Task is in progress.', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: 'Submit for review' }).click();
    await dialog.getByLabel('What did you complete or change?').fill('Fictional task ready for review.');
    await dialog.getByLabel('Evidence link (optional)').fill('https://example.test/receipt-evidence');
    await dialog.getByRole('button', { name: 'Send to project manager' }).click();
    await dialog.getByText('Submitted to your project manager.', { exact: true }).waitFor();
    await dialog.getByText(/Awaiting review/).waitFor();
    const pending = (await call(p + '/task-reviews', manager, company)).data.pending[0];
    ok(pending.targetId, task.id, 'manager receives staff submission');
    ok(pending.rationale, 'Fictional task ready for review.\n\nEvidence link: https://example.test/receipt-evidence', 'manager can see the submitted note and evidence');
    const managerPage = await signIn(manager);
    await managerPage.getByRole('heading', { name: 'Overview', exact: true, level: 1 }).waitFor();
    const managerNav = managerPage.locator('#workspace-navigation');
    await managerNav.getByRole('button', { name: 'My Work', exact: true }).first().click();
    await managerNav.getByRole('button', { name: 'Tasks', exact: true }).click();
    try {
      await managerPage.getByLabel('Active project or product').selectOption(productId);
      await managerPage.getByRole('button', { name: 'Review', exact: true }).click();
    } catch (error) {
      console.error((await managerPage.locator('body').innerText()).slice(0, 2800));
      throw error;
    }
    await managerPage.getByText('Fictional task ready for review.', { exact: true }).waitFor();
    ok(await managerPage.getByRole('link', { name: 'Open submitted evidence' }).getAttribute('href'), 'https://example.test/receipt-evidence', 'manager evidence link rendered safely');
    ok((await call(t + '/review', manager, company, method('PATCH', { decision: 'RETURNED', note: 'Attach an example receipt.' }))).status, 200, 'manager returns work');
    await dialog.getByRole('button', { name: 'Close task' }).click();
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.getByRole('button', { name: 'Open returned task' }).click();
    await dialog.getByText('Attach an example receipt.').waitFor();
    await dialog.getByText(/In progress · Version 2/).waitFor();
    await dialog.getByText('Task version history', { exact: true }).click();
    await dialog.getByText('Version 1 · Returned', { exact: true }).waitFor();
    await dialog.getByText(/Evidence link: https:\/\/example.test\/receipt-evidence/).waitFor();
    ok(await dialog.getByRole('button', { name: 'Submit for review' }).count(), 0, 'returned task shows no submit before continuing');
    ok((await call(t + '/submit-review', staff, company, method('POST', { note: 'Skipping the requested changes' }))).status, 400, 'server blocks resubmission until staff continue');
    await dialog.getByRole('button', { name: 'Continue work' }).click();
    await dialog.getByText('Continue with the requested changes.', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: 'Submit for review' }).click();
    await dialog.getByLabel('What did you complete or change?').fill('Added an example receipt with the owner and next action.');
    await dialog.getByRole('button', { name: 'Send to project manager', exact: true }).click();
    await dialog.getByText('Submitted to your project manager.', { exact: true }).waitFor();
    ok((await call(p + '/task-reviews', manager, company)).data.pending[0].rationale, 'Added an example receipt with the owner and next action.', 'updated note reaches manager without evidence when omitted');
    const beforeApproval = (await call(t + '/assigned-detail', staff, company)).data;
    ok(beforeApproval.taskVersion, 2, 'resubmission does not bump the task version');
    ok(beforeApproval.versionHistory.map(r => [r.version, r.status]), [[2,'PENDING'],[1,'REJECTED']], 'both task submissions remain in version history');
    ok((await call(t + '/review', manager, company, method('PATCH', { decision: 'APPROVED', note: 'Accepted the example.' }))).status, 200, 'manager approves revision');
    const afterApproval = (await call(t + '/assigned-detail', staff, company)).data;
    ok(afterApproval.taskVersion, 2, 'approval closes current version without creating another');
    ok((await call(t, manager, company, method('PATCH', { status: 'IN_PROGRESS' }))).status, 403, 'manager cannot reopen completed project task');
    ok((await call(p + '/action-items/bulk-update', manager, company, method('POST', { ids:[task.id], status:'BLOCKED' }))).status, 400, 'bulk updates cannot reopen completed project tasks');
    const managerDetails = await call(t + '/manager-detail', manager, company);
    ok(managerDetails.status, 200, 'assigned manager can open historical task details');
    ok(managerDetails.data.reviews[0].status, 'APPROVED', 'read-only detail includes the approval');
    ok(managerDetails.data.reviews[1].rationale.includes('https://example.test/receipt-evidence'), true, 'first version evidence is retained');
    ok((await call(t + '/manager-detail', staff, company)).status, 403, 'staff cannot open manager task detail');

    ok(afterApproval.versionHistory.map(r => [r.version, r.status]), [[2,'APPROVED'],[1,'REJECTED']], 'approved version and original return both remain visible');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: /Standalone sample task/ }).click();
    await page.getByRole('dialog', { name: standalone.title, exact: true }).getByText('This is a standalone task. Follow the instructions above.').waitFor();
    checks += 5;
  }
  console.log('PASS ' + checks + ' staff scope and task pop-up checks' + (webPort ? ' including browser' : ''));
} finally {
  if (browser) await browser.close();
  if (web) web.kill('SIGTERM');
  await app.close();
}
