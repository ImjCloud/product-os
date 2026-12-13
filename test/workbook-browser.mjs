/**
 * Browser regression against a disposable migrated DATABASE_URL.
 * Build API + apps/web first, with NEXT_PUBLIC_API_URL=http://localhost:3000/api.
 * Install playwright separately or set PLAYWRIGHT_MODULE_PATH to its module directory.
 * Optional: CHROMIUM_EXECUTABLE, or CHROMIUM_PACKAGE_PATH for an installed @sparticuz/chromium module.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');
const ExcelJS = require('exceljs');
const { PrismaClient } = require('@prisma/client');
if (!process.env.DATABASE_URL) throw new Error('Use a disposable migrated DATABASE_URL.');
const work = await mkdtemp(resolve(tmpdir(), 'product-os-browser-'));
const screenshot = process.env.BROWSER_SCREENSHOT_PATH;
const prisma = new PrismaClient();
const children = [];
const logs = [];
const errors = [];
const delayedReleases = [];
let browser;
let organisation;
let checks = 0;
function check(condition, message) { assert.ok(condition, message); checks += 1; }
function start(args, cwd, env) {
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', value => logs.push(String(value)));
  child.stderr.on('data', value => logs.push(String(value)));
  child.on('exit', (code, signal) => console.log(`Browser test server exited: ${args[0]} code=${code} signal=${signal}`));
  children.push(child);
  return child;
}
async function ready(url) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (children.some(child => child.exitCode !== null)) throw new Error(`Test server exited during startup.\n${logs.join('').slice(-8000)}`);
    try { if ((await fetch(url, { signal: AbortSignal.timeout(1500) })).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Server did not become ready: ${url}\n${logs.join('').slice(-8000)}`);
}
async function api(path, method = 'GET', body, token, org) {
  const response = await fetch(`http://localhost:3000/api${path}`, { method, signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(org ? { 'X-Organisation-Id': org } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const value = await response.json();
  assert.ok(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(value)}`);
  return value;
}
function setRow(sheet, number, values) {
  const headers = sheet.getRow(1).values;
  for (const key of Object.keys(values)) assert.ok(headers.includes(key), `Template column ${key} must exist before filling it`);
  sheet.getRow(1).eachCell((cell, column) => { if (Object.hasOwn(values, cell.text)) sheet.getRow(number).getCell(column).value = values[cell.text]; });
}
async function navigate(page, group, item) {
  const menu = page.locator('.mobile-nav-toggle');
  if (await menu.isVisible() && await menu.getAttribute('aria-expanded') !== 'true') await menu.click();
  await page.locator('nav button[aria-current=page]').waitFor();
  const toggle = page.locator('#workspace-navigation nav button[aria-expanded]').filter({ hasText: new RegExp(`^${group}`) });
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await page.locator('#workspace-navigation nav button:not([aria-expanded])').filter({ hasText: new RegExp(`${item}$`) }).click();
  await page.locator('nav button[aria-current=page]').filter({ hasText: new RegExp(`${item}$`) }).waitFor({ state: 'attached' });
}
async function selectProduct(page, option) {
  const selector = page.getByLabel('Active project or product', { exact: true });
  const menu = page.locator('.mobile-nav-toggle');
  if (!await selector.isVisible()) await menu.click();
  await selector.selectOption(option);
  if (await menu.isVisible() && await menu.getAttribute('aria-expanded') === 'true') await page.keyboard.press('Escape');
}
async function withDeadline(promise, label) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 15000); })]); }
  finally { clearTimeout(timer); }
}
async function settleFrames(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function login(page, email, password, startTab = 'Overview') {
  await page.bringToFront();
  await page.goto('http://localhost:3002', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('heading', { name: startTab, exact: true, level: 1 }).waitFor();
  // New products sort first. Choose the original fixture explicitly, including in the mobile drawer.
  await page.getByLabel('Active project or product', { exact: true }).locator('option').filter({ hasText: /^Workbook browser product$/ }).waitFor({ state: 'attached' });
  await selectProduct(page, { label: 'Workbook browser product' });
  if (startTab === 'Overview') await page.getByRole('heading', { name: 'Workbook browser product', exact: true }).waitFor();
}
try {
  start(['dist/main.js'], root, { JWT_SECRET: randomBytes(48).toString('hex'), CORS_ORIGINS: 'http://localhost:3002', PORT: '3000', NODE_ENV: 'test' });
  start(['node_modules/next/dist/bin/next', 'start', '-p', '3002', '--hostname', '127.0.0.1'], resolve(root, 'apps/web'), { NODE_ENV: 'production' });
  await Promise.all([ready('http://localhost:3000/api/health/ready'), ready('http://localhost:3002')]);
  console.log('Browser check: API and web ready.');
  const suffix = randomUUID();
  const password = randomBytes(18).toString('hex');
  const owner = await api('/auth/register', 'POST', { email: `browser-owner-${suffix}@example.test`, name: 'Browser Owner', password });
  const viewer = await api('/auth/register', 'POST', { email: `browser-viewer-${suffix}@example.test`, name: 'Browser Viewer', password });
  organisation = (await api('/organisations', 'POST', { name: `Browser workspace ${suffix}` }, owner.accessToken)).organisation;
  await prisma.membership.create({ data: { organisationId: organisation.id, userId: viewer.user.id, role: 'VIEWER' } });
  const product = await api('/products', 'POST', { name: 'Workbook browser product' }, owner.accessToken, organisation.id);
  await prisma.initiative.createMany({ data: [
    { organisationId: organisation.id, productId: product.id, name: 'Active browser initiative', status: 'IN_PROGRESS' },
    { organisationId: organisation.id, productId: product.id, name: 'Delivered browser initiative', status: 'COMPLETED' },
    { organisationId: organisation.id, productId: product.id, name: 'Cancelled browser initiative', status: 'CANCELLED' },
  ] });
  const launch = { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] };
  if (process.env.CHROMIUM_PACKAGE_PATH) {
    const { default: binary } = await import(pathToFileURL(require.resolve(process.env.CHROMIUM_PACKAGE_PATH)).href);
    launch.executablePath = await binary.executablePath();
    // Retain constrained-runtime defaults, while exercising normal web security.
    launch.args = [...new Set([...binary.args, ...launch.args])]
      .filter(flag => !['--disable-web-security', '--allow-running-insecure-content'].includes(flag));
  } else if (process.env.CHROMIUM_EXECUTABLE) launch.executablePath = process.env.CHROMIUM_EXECUTABLE;
  browser = await chromium.launch(launch);
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); context.setDefaultTimeout(15000);
  const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://localhost:3002', { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'Good work starts with a clear plan.', exact: true }).waitFor();
  check(await page.getByLabel('Email address').count() === 0, 'Landing does not show the signup form before a choice');
  await page.getByRole('link', { name: 'Set up a company workspace', exact: true }).click();
  await page.getByRole('heading', { name: 'Set up your organisation', exact: true }).waitFor();
  check(new URL(page.url()).pathname === '/company-setup', 'Company choice opens the existing approved setup route');
  await page.goBack();
  await page.getByRole('button', { name: 'Create a personal workspace', exact: true }).click();
  await page.getByRole('heading', { name: 'Create your workspace account', exact: true }).waitFor();
  check(await page.getByLabel('Full name').isVisible(), 'Personal choice reveals the registration form');
  await page.getByRole('button', { name: /Back to workspace choices/ }).click();
  await login(page, owner.user.email, password); console.log('Browser check: signed in.');
  // Role administrator sees only role assignments, never project, CRM or executive data.
  const roleAdministrator = await api('/auth/register', 'POST', {
    email: `role-admin-${suffix}@example.test`, name: 'Role Administrator', password,
  });
  await prisma.membership.create({ data: { organisationId: organisation.id, userId: roleAdministrator.user.id, role: 'ROLE_ADMIN' } });
  const rolePage = await context.newPage(); rolePage.on('pageerror', error => errors.push(error.message));
  await rolePage.goto('http://localhost:3002', { waitUntil: 'domcontentloaded' });
  await rolePage.getByRole('button', { name: 'Sign in', exact: true }).click();
  await rolePage.getByLabel('Email address').fill(roleAdministrator.user.email);
  await rolePage.getByLabel('Password', { exact: true }).fill(password);
  await rolePage.getByRole('button', { name: 'Sign in', exact: true }).click();
  await rolePage.getByRole('heading', { name: 'Organisation & team', exact: true }).first().waitFor();
  await rolePage.getByLabel('Job function for ' + viewer.user.email).waitFor();
  check(await rolePage.getByLabel('Active project or product', { exact: true }).count() === 0, 'Role administrator has no project selector');
  check(await rolePage.locator('nav button:not([aria-expanded])').filter({ hasText: /^Tasks$/ }).count() === 0, 'Role administrator has no task navigation');
  const assignedJob = await api(`/organisations/${organisation.id}/members/${viewer.user.id}/business-role`, 'PATCH', { businessRole: 'STAFF' }, roleAdministrator.accessToken, organisation.id);
  check(assignedJob.businessRole === 'STAFF', 'Role administrator can assign a staff job function');
  for (const endpoint of ['/products', `/organisations/${organisation.id}/portfolio-overview`, '/executive/clients']) {
    const denied = await fetch(`http://localhost:3000/api${endpoint}`, { headers: { Authorization: `Bearer ${roleAdministrator.accessToken}`, 'X-Organisation-Id': organisation.id } });
    check(denied.status === 403, `Role administrator cannot open ${endpoint}`);
  }
  await rolePage.close();
  console.log('Browser check: restricted role administrator verified.');

  // Managed projects require accountable assignment and independent manager approval.
  const pm = await api('/auth/register', 'POST', { email: `browser-pm-${suffix}@example.test`, name: 'Browser Project Manager', password });
  const staff = await api('/auth/register', 'POST', { email: `browser-staff-${suffix}@example.test`, name: 'Browser Team Member', password });
  await prisma.membership.update({ where: { organisationId_userId: { organisationId: organisation.id, userId: owner.user.id } }, data: { businessRole: 'BUSINESS_ANALYST' } });
  await prisma.membership.createMany({ data: [
    { organisationId: organisation.id, userId: pm.user.id, role: 'VIEWER', businessRole: 'PROJECT_MANAGER' },
    { organisationId: organisation.id, userId: staff.user.id, role: 'CONTRIBUTOR', businessRole: 'STAFF' },
  ] });
  const managedProject = await api('/products', 'POST', { name: 'Managed browser delivery' }, owner.accessToken, organisation.id);
  const baPage = await context.newPage(); baPage.on('pageerror', error => errors.push(error.message));
  await login(baPage, owner.user.email, password);
  await selectProduct(baPage, { label: managedProject.name });
  await baPage.getByText(/No eligible project managers yet.*read-only access/).waitFor();
  check(await baPage.getByRole('button', { name: 'Assign', exact: true }).isDisabled(), 'A read-only manager is not offered, and the empty list explains how to get help');
  await prisma.membership.update({ where: { organisationId_userId: { organisationId: organisation.id, userId: pm.user.id } }, data: { role: 'PRODUCT_MANAGER' } });
  await baPage.getByRole('button', { name: 'Add project requirements', exact: true }).click();
  await baPage.getByRole('heading', { name: 'Requirements and prioritised backlog', exact: true }).waitFor();
  await baPage.getByRole('button', { name: 'Create requirement', exact: true }).click();
  await baPage.getByPlaceholder('What needs to be delivered?').fill('Confirm the delivery handoff');
  await baPage.getByRole('button', { name: 'Add to backlog', exact: true }).click();
  await baPage.getByRole('button', { name: 'Confirm the delivery handoff', exact: true }).waitFor();
  await navigate(baPage, 'Home', 'Overview');
  await baPage.getByRole('button', { name: 'Go to project ownership', exact: true }).click();
  const handoff = baPage.getByLabel('Assign project manager', { exact: true });
  check(await handoff.evaluate(input => input === document.activeElement), 'The BA next step focuses project ownership');
  await handoff.selectOption(pm.user.id);
  await baPage.getByRole('button', { name: 'Assign', exact: true }).click();
  await baPage.getByText('Project manager assigned and notified.', { exact: true }).waitFor();
  await baPage.close();
  const handoffRequirement = await prisma.requirement.findFirstOrThrow({ where: { productId: managedProject.id, title: 'Confirm the delivery handoff' } });
  const managedTask = await api(`/products/${managedProject.id}/action-items`, 'POST', {
    title: 'Review my completed handoff', status: 'IN_PROGRESS', priority: 'HIGH',
    visibility: 'SHARED', requirementId: handoffRequirement.id,
  }, pm.accessToken, organisation.id);
  const pmPage = await context.newPage(); pmPage.on('pageerror', error => errors.push(error.message));
  await login(pmPage, pm.user.email, password);
  await selectProduct(pmPage, { label: managedProject.name });
  const receipts = pmPage.locator('details').filter({ hasText: 'Project alert acknowledgements' });
  await receipts.getByText('Project alert acknowledgements', { exact: true }).click();
  await receipts.getByText('Waiting', { exact: true }).waitFor();
  const leadAlert = await prisma.notification.findFirstOrThrow({ where: { organisationId: organisation.id, userId: pm.user.id, entityId: managedProject.id, type: 'PROJECT_MANAGER_ASSIGNED' }, select: { id: true } });
  await pmPage.goto('http://localhost:3002/?workspace='+encodeURIComponent(organisation.id)+'&notification='+encodeURIComponent(leadAlert.id), { waitUntil: 'domcontentloaded' });
  await pmPage.getByRole('heading', { name: 'Notifications', exact: true, level: 1 }).waitFor();
  const handoffNotice = pmPage.locator('article').filter({ hasText: 'Project assigned to you' }).first();
  await handoffNotice.getByText('Acknowledgement needed', { exact: true }).waitFor();
  await handoffNotice.getByRole('button', { name: 'Acknowledge', exact: true }).click();
  await handoffNotice.getByText('Acknowledged', { exact: true }).waitFor();
  check(Boolean((await prisma.notification.findUniqueOrThrow({ where: { id: leadAlert.id } })).acknowledgedAt), 'Email-style link opens the acknowledgement; manager records it explicitly');
  await navigate(pmPage, 'Home', 'Overview');
  await selectProduct(pmPage, { label: managedProject.name });
  await receipts.getByText('Project alert acknowledgements', { exact: true }).click();
  await receipts.getByText('Acknowledged', { exact: true }).waitFor();
  await navigate(pmPage, 'My Work', 'Tasks');
  await pmPage.locator(`#action-record-${managedTask.id}`).getByRole('button', { name: 'Edit task', exact: true }).click();
  const taskEditor = pmPage.locator('form.record-modal');
  await taskEditor.getByLabel('Assignee', { exact: true }).fill(staff.user.email);
  await taskEditor.getByRole('button', { name: 'Save changes', exact: true }).click();
  await pmPage.getByRole('heading', { name: 'Edit task', exact: true }).waitFor({ state: 'hidden' });
  check((await prisma.actionItem.findUniqueOrThrow({ where: { id: managedTask.id } })).assigneeId === staff.user.id, 'The manager can assign the linked task by work email');
  const bypass = await fetch(`http://localhost:3000/api/action-items/${managedTask.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staff.accessToken}`, 'X-Organisation-Id': organisation.id },
    body: JSON.stringify({ status: 'DONE' }),
  });
  check(bypass.status === 400, 'Managed project staff cannot close their own tasks without manager review');
  const staffPage = await context.newPage(); staffPage.on('pageerror', error => errors.push(error.message));
  await login(staffPage, staff.user.email, password, 'My Work');
  await selectProduct(staffPage, { label: managedProject.name });
  await staffPage.locator('#my-work-actions').getByRole('button', { name: /^Review my completed handoff/ }).waitFor();
  check(await staffPage.getByRole('heading', { name: 'My Work', exact: true, level: 1 }).isVisible(), 'Staff land directly in My Work with their assignments');
  await navigate(staffPage, 'My Work', 'Tasks');
  check(await staffPage.getByRole('button', { name: 'Edit task', exact: true }).isDisabled(), 'Assigned staff cannot edit shared task details in a managed project');
  check(await staffPage.getByLabel('Status for task Review my completed handoff').locator('option[value="DONE"]').count() === 0, 'Managed staff cannot bypass approval with the Done status selector');
  await staffPage.getByRole('button', { name: 'Escalate blocker', exact: true }).click();
  await staffPage.getByLabel('What is blocking this task?').fill('Waiting for the signed design.');
  await staffPage.getByRole('button', { name: 'Send to manager', exact: true }).click();
  await staffPage.getByRole('status').getByText('Blocker sent to your project manager.').waitFor();
  check(await staffPage.getByRole('button', { name: 'Submit completed work', exact: true }).isDisabled(), 'Blocked staff work cannot be submitted');
  const escalation = await prisma.notification.findFirst({ where: { organisationId: organisation.id, entityId: managedTask.id, type: 'TASK_BLOCKER_ESCALATED', userId: pm.user.id } });
  check(!!escalation, 'Only the assigned project manager receives the blocker notification');
  await staffPage.getByLabel('Status for task Review my completed handoff').selectOption('IN_PROGRESS');
  await staffPage.getByRole('button', { name: 'Submit completed work', exact: true }).waitFor();
  await staffPage.getByRole('button', { name: 'Submit completed work', exact: true }).click();
  await staffPage.getByText('Awaiting project manager review', { exact: true }).waitFor();
  const blocker = await api(`/products/${managedProject.id}/action-items`, 'POST', {
    title: 'Waiting for client documents', visibility: 'SHARED', status: 'BLOCKED',
  }, pm.accessToken, organisation.id);
  await api(`/products/${managedProject.id}/action-items`, 'POST', {
    title: 'Private manager reminder', visibility: 'PRIVATE', status: 'BLOCKED',
  }, pm.accessToken, organisation.id);
  await navigate(pmPage, 'Home', 'Overview');
  const attention = pmPage.getByRole('region', { name: 'Manager attention' });
  await attention.getByText('1 awaiting review · 1 blocked', { exact: true }).waitFor();
  checks += 1; // Re-entering Overview loads the block another session added without a browser reload.
  check(await attention.getByText('Private manager reminder').count() === 0, 'Manager attention only counts shared blockers');
  await attention.getByRole('button', { name: 'Open blocked task Waiting for client documents' }).click();
  await pmPage.locator(`#action-record-${blocker.id}.task-card-focused`).waitFor();
  await navigate(pmPage, 'Home', 'Overview');
  await attention.getByRole('button', { name: 'Review Review my completed handoff' }).click();
  await pmPage.getByLabel('Review note').fill('Attach the test evidence.');
  await pmPage.getByRole('button', { name: 'Return', exact: true }).click();
  await pmPage.getByText('No task completion is awaiting review.', { exact: true }).waitFor();
  const reviewerFeedback = await prisma.actionItemComment.findFirst({ where: { actionItemId: managedTask.id, kind: 'REVIEW_FEEDBACK' } });
  check(reviewerFeedback.body === 'Attach the test evidence.', 'Manager return feedback stays with the task');
  await navigate(staffPage, 'My Work', 'My Work');
  const myAction = staffPage.getByRole('region', { name: 'Needs my action', exact: true });
  await myAction.getByText('Attach the test evidence.', { exact: false }).waitFor();
  check(await myAction.getByText(managedTask.title, { exact: true }).isVisible(), 'Staff My Work names the exact returned task and shows the reviewer’s reason');
  await myAction.getByRole('button', { name: 'Open returned task', exact: true }).click();
  await staffPage.locator(`#action-record-${managedTask.id}.task-card-focused`).waitFor();
  check(await staffPage.locator(`#action-record-${managedTask.id}`).isVisible(), 'Returned task opens the exact record from My Work');
  await staffPage.getByRole('button', { name: 'Submit completed work', exact: true }).click();
  await staffPage.getByText('Awaiting project manager review', { exact: true }).waitFor();
  await navigate(staffPage, 'My Work', 'My Work');
  await staffPage.locator('#my-work-actions').getByRole('button', { name: /^Review my completed handoff/ }).waitFor();
  check(await myAction.count() === 0, 'Submitting again clears the returned-task cue');
  await navigate(pmPage, 'Home', 'Overview');
  await navigate(pmPage, 'My Work', 'Tasks');
  await pmPage.getByRole('button', { name: 'Review', exact: true }).click();
  await pmPage.getByLabel('Review note').fill('Verified working solution.');
  await pmPage.getByRole('button', { name: 'Approve', exact: true }).click();
  await pmPage.getByText('No task completion is awaiting review.', { exact: true }).waitFor();
  const approvedTask = await prisma.actionItem.findUnique({ where: { id: managedTask.id } });
  check(approvedTask.status === 'DONE', 'Project manager approval closes the assigned task');
  const upstream = await api(`/products/${managedProject.id}/action-items`, 'POST', {
    title: 'Signed design prerequisite', visibility: 'SHARED',
  }, pm.accessToken, organisation.id);
  await pmPage.reload();
  await pmPage.getByLabel('Active project or product', { exact: true }).waitFor();
  await selectProduct(pmPage, { label: managedProject.name });
  await navigate(pmPage, 'My Work', 'Tasks');
  await pmPage.getByText('Completed tasks (1)', { exact: false }).click();
  const taskCard = pmPage.locator(`#action-record-${managedTask.id}`);
  await taskCard.getByText('Task dependency', { exact: true }).click();
  await taskCard.getByLabel('Dependency for Review my completed handoff').selectOption(upstream.id);
  await taskCard.getByRole('button', { name: 'Depends on: Signed design prerequisite (To do)' }).click();
  await pmPage.locator(`#action-record-${upstream.id}`).waitFor();
  const circular = await fetch(`http://localhost:3000/api/action-items/${upstream.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pm.accessToken}`, 'X-Organisation-Id': organisation.id },
    body: JSON.stringify({ dependsOnTaskId: managedTask.id }),
  });
  check(circular.status === 400, 'Task links cannot create a circular dependency');
  await staffPage.close(); await pmPage.close();
  console.log('Browser check: managed task completion review verified.');

  // Project initiation documents belong to the project, not to a public folder.
  const staffDocAttempt = await fetch(`http://localhost:3000/api/products/${product.id}/documents`, {
    headers: { Authorization: `Bearer ${staff.accessToken}`, 'X-Organisation-Id': organisation.id },
  });
  check(staffDocAttempt.status === 403, 'Regular staff cannot browse restricted initiation documents');
  const unassignedManagerAttempt = await fetch(`http://localhost:3000/api/products/${product.id}/documents`, {
    headers: { Authorization: `Bearer ${pm.accessToken}`, 'X-Organisation-Id': organisation.id },
  });
  check(unassignedManagerAttempt.status === 403, 'Unassigned project managers cannot browse another project documents');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByLabel('Active project or product', { exact: true }).locator('option').filter({ hasText: /^Workbook browser product$/ }).waitFor({ state: 'attached' });
  await selectProduct(page, { label: product.name });
  await page.getByRole('heading', { name: product.name, exact: true }).waitFor();
  await navigate(page, 'Delivery', 'Project documents');
  await page.getByRole('heading', { name: 'Project documents', exact: true }).first().waitFor();
  const ndaPath = resolve(work, 'signed-nda.pdf');
  await writeFile(ndaPath, Buffer.from('%PDF-1.7\\nSigned onboarding NDA'));
  await page.getByLabel('Document title').fill('Signed onboarding NDA');
  await page.getByLabel('Category').selectOption('NDA');
  await page.locator('input[type=file]').setInputFiles(ndaPath);
  await page.getByRole('button', { name: 'Save document' }).click();
  await page.getByText('Document saved to this project.').waitFor();
  await page.getByText('signed-nda.pdf').waitFor();
  const documentDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  const savedNda = await documentDownload;
  check(savedNda.suggestedFilename() === 'signed-nda.pdf', 'Only authorised users can download the original project evidence');
  const v2NdaPath = resolve(work, 'signed-nda-v2.pdf');
  await writeFile(v2NdaPath, Buffer.from('%PDF-1.7\nRevised and signed onboarding NDA'));
  await page.getByRole('button', { name: 'Upload new version', exact: true }).click();
  await page.getByLabel('Version file', { exact: true }).setInputFiles(v2NdaPath);
  await page.getByRole('button', { name: 'Save new version', exact: true }).click();
  await page.getByText('signed-nda-v2.pdf', { exact: false }).first().waitFor();
  const rows = await api(`/products/${product.id}/documents`, 'GET', undefined, owner.accessToken, organisation.id);
  check(rows.length === 1 && rows[0].version === 2, 'A new signed version keeps one stable document record');
  check((await fetch(`http://localhost:3000/api/products/${product.id}/documents/${rows[0].id}/versions`, {
    headers: { Authorization: `Bearer ${staff.accessToken}`, 'X-Organisation-Id': organisation.id },
  })).status === 403, 'Staff cannot read restricted version history');
  const [historyDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download version 1', exact: true }).click(),
  ]);
  check(historyDownload.suggestedFilename() === 'signed-nda.pdf', 'The original signed copy is still downloadable after adding a revision');

  const decision = await api(`/products/${product.id}/analysis/decisions`, 'POST', {
    title: 'Approved browser delivery decision', status: 'APPROVED',
  }, owner.accessToken, organisation.id);
  await api(`/products/${product.id}/analysis/decisions`, 'POST', {
    title: 'Unapproved browser decision', status: 'PROPOSED',
  }, owner.accessToken, organisation.id);
  await navigate(page, 'Home', 'Overview');
  const reference = page.getByRole('region', { name: 'Project reference' });
  await reference.getByText('Version 2', { exact: false }).waitFor();
  await reference.getByRole('button', { name: 'Approved browser delivery decision', exact: true }).waitFor();
  check(await reference.getByText('Unapproved browser decision').count() === 0, 'Overview only highlights approved decisions');
  if (process.env.BROWSER_OVERVIEW_SCREENSHOT_PATH) await reference.screenshot({ path: process.env.BROWSER_OVERVIEW_SCREENSHOT_PATH });
  await reference.getByRole('button', { name: 'Signed onboarding NDA', exact: true }).click();
  const documentRow = page.locator(`#project-document-${rows[0].id}`);
  await documentRow.waitFor();
  await page.waitForFunction(id => document.activeElement?.id === 'project-document-' + id, rows[0].id);
  await navigate(page, 'Home', 'Overview');
  await reference.getByRole('button', { name: 'Approved browser delivery decision', exact: true }).click();
  await page.locator(`#analysis-record-${decision.id}`).waitFor();
  await navigate(page, 'Home', 'Overview');
  console.log('Browser check: signed document versions, permissions, and Overview links verified.');

  await page.getByRole('heading', { name: product.name, exact: true }).waitFor();
  await navigate(page, 'More tools', 'Initiatives & milestones');
  await page.getByRole('heading', { name: 'Initiatives', exact: true }).waitFor();
  check(await page.getByText('Active browser initiative', { exact: true }).isVisible(), 'Active initiative is visible by default');
  check(await page.getByText('Delivered browser initiative', { exact: true }).count() === 0 && await page.getByText('Cancelled browser initiative', { exact: true }).count() === 0, 'Finished initiatives do not clutter active delivery');
  await page.getByRole('button', { name: 'Show completed / cancelled (2)' }).click();
  check(await page.getByText('Delivered browser initiative', { exact: true }).isVisible() && await page.getByText('Cancelled browser initiative', { exact: true }).isVisible(), 'Finished initiative history can be reopened');
  await page.getByRole('button', { name: 'Hide completed / cancelled (2)' }).click();
  check(await page.getByText('Delivered browser initiative', { exact: true }).count() === 0, 'Finished initiative history collapses again');
  await navigate(page, 'Home', 'Overview');
  for (const [label, target] of [['Requests', 'Client requests & feedback'], ['Requirements', 'Requirements'], ['Tasks', 'Tasks'], ['Releases', 'Sign-off']]) {
    await page.locator('button.stat-card').filter({ hasText: label }).click();
    await page.getByRole('heading', { name: target, exact: true }).first().waitFor(); checks += 1;
    await navigate(page, 'Home', 'Overview');
  }
  await navigate(page, 'Requirements', 'Requirements'); console.log('Browser check: Overview links verified.');
  const pathButtons=await page.getByRole('navigation',{name:'Project workflow'}).getByRole('button').evaluateAll(buttons=>buttons.map(button=>button.getAttribute('aria-label')));
  check(pathButtons.join('|')==='Client requests & feedback|Requirements|Tasks|Sign-off','Project workflow keeps the four everyday destinations within reach.');
  await page.getByRole('button',{name:'Add standalone action point',exact:true}).click();
  const standaloneForm=page.locator('#create-action-item');
  await standaloneForm.getByLabel('Task title',{exact:true}).waitFor();
  check(await standaloneForm.locator('select[name=requirementId]').inputValue()===''&&await standaloneForm.locator('select[name=visibility]').inputValue()==='SHARED','Standalone action point needs no requirement and defaults to shared work.');
  await page.keyboard.press('Escape');
  await navigate(page,'Requirements','Requirements');
  await page.getByRole('button',{name:'Create requirement',exact:true}).click();
  const requirementForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Add to backlog', exact: true }) });
  check(await requirementForm.getByLabel('Acceptance criteria', { exact: true }).isVisible() && await requirementForm.getByLabel('Problem', { exact: true }).isVisible() && !await requirementForm.getByLabel('User story', { exact: true }).isVisible(), 'Problem and acceptance criteria are visible while extra context stays optional');
  check(!await requirementForm.getByLabel('Owner', { exact: true }).isVisible(), 'Requirement planning fields stay collapsed by default');
  await requirementForm.getByText('Planning details (optional)', { exact: true }).click();
  check(await requirementForm.getByLabel('Owner', { exact: true }).isVisible() && await requirementForm.locator('select[name=status]').inputValue() === 'DISCOVERY', 'Optional planning details retain their standard defaults');
  await requirementForm.getByText('Planning details (optional)', { exact: true }).click();
  await page.keyboard.press('Escape');
  check(await page.getByRole('columnheader', { name: 'RICE', exact: true }).count() === 0, 'Default requirements view focuses on delivery rather than scoring');
  await page.getByRole('button', { name: 'Show prioritisation', exact: true }).click();
  check(await page.getByRole('columnheader', { name: 'RICE', exact: true }).isVisible(), 'RICE prioritisation remains available on demand');
  await page.getByRole('button', { name: 'Hide prioritisation', exact: true }).click();
  await page.getByRole('button', { name: 'Open workbook' }).click();
  const dialog = page.getByRole('dialog');
  const downloadPromise = page.waitForEvent('download'); await dialog.getByRole('button', { name: 'Download template' }).click();
  const template = await downloadPromise; const templatePath = resolve(work, 'template.xlsx'); await template.saveAs(templatePath);
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.readFile(templatePath);
  check(['Instructions', 'Requirements', 'Action Points', 'Comments & Feedback'].every(name => workbook.getWorksheet(name)), 'Template must contain all four requested sheets');
  const expectedHeaders = {
    Requirements: ['Reference', 'Title', 'Problem', 'Acceptance criteria', 'Owner', 'Priority', 'Status', 'Due date'],
    'Action Points': ['Reference', 'Requirement reference', 'Title', 'Description', 'Owner email', 'Priority', 'Status', 'Start date', 'Due date', 'Visibility'],
    'Comments & Feedback': ['Reference', 'Record type', 'Record reference', 'Type', 'Comment'],
  };
  for (const [name, expected] of Object.entries(expectedHeaders)) {
    const sheet = workbook.getWorksheet(name);
    check(JSON.stringify(sheet.getRow(1).values.slice(1)) === JSON.stringify(expected), `${name} template contains only its essential fields`);
  }
  setRow(workbook.getWorksheet('Requirements'), 2, { Reference: 'REQ-BROWSER-1', Title: 'x' });
  const badFile = resolve(work, 'invalid.xlsx'); await workbook.xlsx.writeFile(badFile);
  await dialog.locator('input[type=file]').setInputFiles(badFile);
  await dialog.getByRole('button', { name: 'Preview import', exact: true }).click();
  await dialog.getByRole('heading', { name: /Fix these .* issues/ }).waitFor();
  check(await dialog.getByRole('button', { name: 'Confirm import' }).isDisabled(), 'Invalid workbook must not be confirmable');
  check(await prisma.requirement.count({ where: { productId: product.id } }) === 0, 'Preview must not create requirements');
  setRow(workbook.getWorksheet('Requirements'), 2, { Reference: 'REQ-BROWSER-1', Title: 'Improve onboarding', Problem: 'Users need clear setup steps before starting their first project', 'Acceptance criteria': 'New users can finish setup', Owner: 'Browser Owner', Priority: 'HIGH', Status: 'IN_BUILD', 'Due date': '2030-02-01' });
  setRow(workbook.getWorksheet('Action Points'), 2, { Reference: 'TASK-BROWSER-1', 'Requirement reference': 'REQ-BROWSER-1', Title: 'Validate onboarding', Description: 'Review the setup flow', 'Owner email': owner.user.email, Priority: 'URGENT', Status: 'IN_PROGRESS', Visibility: 'SHARED', 'Start date': '2030-01-01', 'Due date': '2030-01-20' });
  setRow(workbook.getWorksheet('Action Points'), 3, { Reference: 'TASK-PRIVATE-1', 'Requirement reference': 'REQ-BROWSER-1', Title: 'Private build note', Visibility: 'PRIVATE' });
  setRow(workbook.getWorksheet('Comments & Feedback'), 2, { Reference: 'COMMENT-BROWSER-1', 'Record type': 'REQUIREMENT', 'Record reference': 'REQ-BROWSER-1', Type: 'FEEDBACK', Comment: 'Initial requirement feedback' });
  setRow(workbook.getWorksheet('Comments & Feedback'), 3, { Reference: 'COMMENT-BROWSER-2', 'Record type': 'ACTION_POINT', 'Record reference': 'TASK-BROWSER-1', Type: 'UPDATE', Comment: 'Implementation update' });
  const goodFile = resolve(work, 'valid.xlsx'); await workbook.xlsx.writeFile(goodFile);
  await dialog.locator('input[type=file]').setInputFiles(goodFile);
  await dialog.getByRole('button', { name: 'Preview import', exact: true }).click();
  await dialog.getByText('Validation passed. Confirm to save these changes together.').waitFor();
  await dialog.getByRole('button', { name: 'Confirm import' }).click();
  await dialog.getByRole('heading', { name: 'Import complete', exact: true }).waitFor(); checks += 1; console.log('Browser check: workbook imported.');
  await dialog.getByRole('button', { name: 'Return to workspace' }).click();
  await page.getByRole('button', { name: 'Improve onboarding', exact: true }).click();
  const detail = page.locator('.requirement-detail');
  await detail.getByText('Initial requirement feedback', { exact: true }).waitFor();
  await detail.getByRole('button', { name: /^Validate onboarding/ }).waitFor();
  check((await detail.innerText()).includes('Browser Owner'), 'Requirement detail shows the owner');
  check(await detail.getByText('Users need clear setup steps before starting their first project', { exact: true }).isVisible(), 'Restored Problem column is imported and visible in requirement details');
  await detail.getByRole('button', { name: /^Validate onboarding/ }).click();
  await page.getByRole('heading', { name: 'Tasks', exact: true, level: 1 }).waitFor();
  const action = page.locator('.task-card').filter({ hasText: 'Validate onboarding' });
  await action.waitFor(); check((await action.getAttribute('class')).includes('task-card-focused'), 'Linked task navigation focuses the task');
  check((await action.innerText()).includes('Shared'), 'Shared task is labelled');
  const taskRow = await prisma.actionItem.findFirst({ where: { productId: product.id, externalRef: 'TASK-BROWSER-1' } });
  check(taskRow.assigneeId === owner.user.id && taskRow.startAt.toISOString().startsWith('2030-01-01') && taskRow.dueAt.toISOString().startsWith('2030-01-20'), 'Imported owner, restored start date and due date are persisted');
  await action.getByRole('button', { name: 'Discussion / comments', exact: true }).click();
  await page.getByText('Implementation update', { exact: true }).waitFor(); checks += 1;
  await navigate(page, 'Requirements', 'Requirements');
  await page.getByRole('button', { name: 'Improve onboarding', exact: true }).click();
  await detail.getByRole('button', { name: 'Add linked action point', exact: true }).click();
  const createForm = page.locator('#create-action-item');
  await createForm.getByLabel('Task title', { exact: true }).fill('Review acceptance results');
  check(!await createForm.locator('details.task-extra').evaluate(element => element.open), 'Optional task fields are hidden by default');
  await createForm.locator('details.task-extra summary').click();
  check(await createForm.getByLabel('Start date', { exact: true }).isVisible(), 'Start date remains available in optional task details');
  check(await createForm.locator('select[name=requirementId]').inputValue() !== '', 'New action form keeps the selected requirement link');
  check(await createForm.locator('select[name=visibility]').inputValue() === 'SHARED', 'Task launched from a requirement defaults to shared delivery work');
  await createForm.locator('select[name=visibility]').selectOption('PRIVATE'); // Keep this fixture personal; only the imported shared task should trigger the release. 
  await createForm.getByRole('button', { name: 'Create task', exact: true }).click();
  await page.getByText('Review acceptance results', { exact: true }).waitFor(); checks += 1;
  const manualTask = await prisma.actionItem.findFirst({ where: { productId: product.id, title: 'Review acceptance results' } });
  check(manualTask.requirementId === taskRow.requirementId, 'Manually created action point retains its requirement link');
  await page.getByRole('button', { name: 'Open workbook' }).click();
  await dialog.locator('input[type=file]').setInputFiles(goodFile);
  await dialog.getByRole('button', { name: 'Preview import', exact: true }).click();
  await dialog.getByText('This workbook has already been imported. No duplicate records will be created.').waitFor();
  check(await dialog.getByRole('button', { name: 'Confirm import' }).isDisabled(), 'Duplicate workbook is a disabled no-op');
  await dialog.getByRole('button', { name: 'Close workbook import' }).click();
  await navigate(page, 'My Work', 'Tasks');
  const completedResponse = page.waitForResponse(response => response.url().endsWith(`/api/action-items/${taskRow.id}`) && response.request().method() === 'PATCH');
  await page.locator(`#action-record-${taskRow.id}`).locator('select').first().selectOption('DONE');
  const completed = await (await completedResponse).json();
  const completedPanel = page.locator('.completed-tasks');
  await completedPanel.waitFor();
  await page.waitForFunction(() => !document.querySelector('.completed-tasks')?.open);
  check(await page.locator(`#action-record-${taskRow.id}`).isHidden(), 'Finished tasks leave the active task board but remain in Completed');
  check((await completedPanel.innerText()).includes('Completed tasks (1)'), 'Completed tasks retain an accessible count');
  await completedPanel.locator(':scope > summary').click();
  await page.locator(`#action-record-${taskRow.id}`).waitFor();
  check(await page.locator(`#action-record-${taskRow.id}`).isVisible(), 'Completed task can be viewed again without restoring it');
  await completedPanel.locator(':scope > summary').click();
  check(completed.releaseDrafts?.length === 1, 'Completing the final shared action point creates a release draft');
  await page.getByRole('button', { name: 'Review release draft', exact: true }).click();
  const releaseCard = page.locator(`#release-record-${completed.releaseDrafts[0].id}`);
  await releaseCard.getByRole('heading', { name: completed.releaseDrafts[0].version, exact: true }).waitFor();
  check(await releaseCard.locator('.check-row input:checked').count() === 0 && await releaseCard.locator('.check-row input').count() === 8, 'Release navigation shows all eight readiness checks still open');
  await releaseCard.locator('summary[aria-label="Add evidence for UAT signed off"]').click();
  await releaseCard.getByLabel('Evidence for UAT signed off', { exact: true }).fill('https://example.test/uat-signoff');
  await releaseCard.getByRole('button', { name: 'Save evidence', exact: true }).click();
  await releaseCard.getByRole('link', { name: 'https://example.test/uat-signoff', exact: true }).waitFor();
  const uatCheck = releaseCard.getByRole('checkbox', { name: 'UAT signed off', exact: true });
  check(!await uatCheck.isChecked(), 'Saving readiness evidence does not mark the check complete');
  await uatCheck.click();
  const verifier = releaseCard.locator('small', { hasText: 'Verified by' });
  await verifier.waitFor();
  check((await verifier.innerText()).includes(owner.user.name) && !!await verifier.locator('time').getAttribute('datetime'), 'Release shows who verified the check and when');
  await uatCheck.click();
  await verifier.waitFor({ state: 'hidden' });
  check(await releaseCard.getByRole('link', { name: 'https://example.test/uat-signoff', exact: true }).isVisible(), 'Reopening keeps evidence but removes current verification');
  const requirementAfter = await prisma.requirement.findUnique({ where: { id: taskRow.requirementId } });
  check(requirementAfter.status === 'IN_BUILD' && requirementAfter.releaseId === completed.releaseDrafts[0].id, 'Draft is linked without marking the requirement shipped');
  await navigate(page, 'Requirements', 'Requirements');
  await page.getByRole('button', { name: 'Improve onboarding', exact: true }).click();
  await detail.getByRole('button', { name: 'Review release draft', exact: true }).click();
  await releaseCard.waitFor();
  check(await releaseCard.isVisible(), 'Requirement details open the linked release draft');
  console.log('Browser check: automatic release navigation verified.');
  await releaseCard.getByRole('button', { name: 'View linked work', exact: true }).click();
  await releaseCard.getByRole('progressbar', { name: '1 of 1 shared action points complete', exact: true }).waitFor();
  check(!(await releaseCard.locator('.release-work').innerText()).includes('Private build note'), 'Release work excludes personal tasks even for their owner');
  await releaseCard.locator('[aria-label="Linked requirements"]').getByRole('button', { name: /^Improve onboarding/ }).click();
  await detail.getByRole('heading', { name: 'Improve onboarding', exact: true }).waitFor();
  check(await detail.getByLabel('Release plan', { exact: true }).inputValue() === completed.releaseDrafts[0].id, 'Release work opens its requirement with the correct release selected');
  await navigate(page, 'Delivery', 'Sign-off');
  const releaseForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Create release', exact: true }) });
  await releaseForm.getByLabel('Version', { exact: true }).fill('Planned joint release');
  const plannedResponse = page.waitForResponse(response => response.url().endsWith(`/api/products/${product.id}/releases`) && response.request().method() === 'POST');
  await releaseForm.getByRole('button', { name: 'Create release', exact: true }).click();
  const planned = await (await plannedResponse).json();
  await page.getByRole('heading', { name: 'Planned joint release', exact: true }).waitFor();
  check(await releaseForm.getByLabel('Version', { exact: true }).inputValue() === '', 'Planning a release succeeds and clears its form');
  await navigate(page, 'Requirements', 'Requirements');
  await page.getByRole('button', { name: 'Improve onboarding', exact: true }).click();
  await detail.getByLabel('Release plan', { exact: true }).selectOption(planned.id);
  const linkedResponse = page.waitForResponse(response => response.url().endsWith(`/api/requirements/${taskRow.requirementId}`) && response.request().method() === 'PATCH');
  await detail.getByRole('button', { name: 'Save release link', exact: true }).click();
  const linked = await linkedResponse;
  check(linked.status() === 200 && (await linked.json()).releaseId === planned.id, 'Requirement can join an existing planned release');
  await detail.locator('.row-actions strong').filter({ hasText: 'Planned joint release' }).waitFor();
  await detail.getByRole('button', { name: 'Review release draft', exact: true }).click();
  const plannedCard = page.locator(`#release-record-${planned.id}`);
  await plannedCard.getByRole('button', { name: 'View linked work', exact: true }).click();
  await plannedCard.getByRole('progressbar', { name: '1 of 1 shared action points complete', exact: true }).waitFor();
  const linkedActions = plannedCard.locator('[aria-label="Linked shared action points"]');
  check((await linkedActions.innerText()).includes('Start') && (await linkedActions.innerText()).includes('Browser Owner'), 'Release work shows action owners and scheduling');
  await linkedActions.getByRole('button', { name: /^Validate onboarding/ }).click();
  const linkedCard = page.locator(`#action-record-${taskRow.id}`);
  await linkedCard.waitFor();
  check(await page.locator('.completed-tasks').evaluate(element => element.open), 'Completed history automatically opens when following a release task link');
  check((await linkedCard.getAttribute('class')).includes('task-card-focused'), 'Release work opens and focuses the linked task');
  const reopenedResponse = page.waitForResponse(response => response.url().endsWith(`/api/action-items/${taskRow.id}`) && response.request().method() === 'PATCH');
  await linkedCard.locator('select').first().selectOption('IN_PROGRESS');
  check((await reopenedResponse).status() === 200, 'A linked task can be reopened');
  await navigate(page, 'Delivery', 'Sign-off');
  await plannedCard.getByRole('button', { name: 'View linked work', exact: true }).click();
  await plannedCard.getByRole('progressbar', { name: '0 of 1 shared action points complete', exact: true }).waitFor();
  check((await plannedCard.locator('.release-work-warning').innerText()).includes('1 shared action point needs completion'), 'Reopened work is clearly shown before release readiness');
  console.log('Browser check: release assignment and linked-work navigation verified.');

  // A request becomes a requirement and keeps its source and release navigation.
  const requestText = 'Customers cannot find the onboarding checklist after signing in';
  await navigate(page, 'Requirements', 'Client requests & feedback');
  const intakeButton = page.getByRole('button', { name: 'Add request or feedback', exact: true });
  await intakeButton.click();
  const intakeDialog = page.getByRole('dialog', { name: 'Add request or feedback' });
  await intakeDialog.waitFor();
  await page.keyboard.press('Escape');
  await intakeDialog.waitFor({ state: 'hidden' });
  await intakeButton.click();
  const feedbackForm = intakeDialog.locator('#feedback-form');
  await feedbackForm.getByLabel('Request or feedback', { exact: true }).fill(requestText);
  await feedbackForm.getByLabel('Source', { exact: true }).fill('Browser customer interview');
  const feedbackResponse = page.waitForResponse(response => response.url().endsWith(`/api/products/${product.id}/feedback`) && response.request().method() === 'POST');
  await feedbackForm.getByRole('button', { name: 'Save request or feedback', exact: true }).click();
  const sourceFeedback = await (await feedbackResponse).json();
  const feedbackDetail = page.locator('.feedback-detail');
  await feedbackDetail.getByRole('heading', { name: 'Request details', exact: true }).waitFor();
  check(await page.locator('#feedback-form textarea[name=text]').inputValue() === '', 'Feedback creation resets the form and opens the saved request');
  for (const method of ['Cancel', 'Escape']) {
    await feedbackDetail.getByRole('button',{name:'Create action point from this request',exact:true}).click();
    const creation=page.getByRole('dialog',{name:'Create task',exact:true});
    await creation.getByLabel('Task title',{exact:true}).waitFor();
    if(method==='Escape')await page.keyboard.press('Escape');
    else await creation.getByRole('button',{name:'Cancel',exact:true}).click();
    await page.getByRole('button',{name:'New task',exact:true}).click();
    check(await creation.getByLabel('Task title',{exact:true}).inputValue()==='' &&
      await creation.locator('select[name=requirementId]').inputValue()==='' &&
      await creation.locator('select[name=visibility]').inputValue()==='PRIVATE' &&
      !await creation.getByText('This task stays linked',{exact:false}).count(),
      method+' discards the linked draft; ordinary tasks reopen empty and private.');
    await page.keyboard.press('Escape');
    await navigate(page, 'Requirements', 'Client requests & feedback');
    await page.getByRole('button',{name:requestText,exact:true}).click();
  }
  await feedbackDetail.getByRole('button',{name:'Create action point from this request',exact:true}).click();
  const intakeTask=page.locator('#create-action-item');
  check(await intakeTask.getByLabel('Task title',{exact:true}).inputValue()===requestText,'Intake text is carried into a task without retyping.');
  const intakeTaskResponse=page.waitForResponse(r=>r.url().endsWith('/api/products/'+product.id+'/action-items')&&r.request().method()==='POST');
  await intakeTask.getByRole('button',{name:'Create task',exact:true}).click();
  const savedIntakeTask=await (await intakeTaskResponse).json();
  check(savedIntakeTask.feedbackId===sourceFeedback.id&&savedIntakeTask.requirementId===null,'Standalone task is saved with the original intake reference.');
  await page.locator('#action-record-'+savedIntakeTask.id).getByRole('button',{name:'Original client request or feedback',exact:true}).click();
  await feedbackDetail.getByRole('heading',{name:'Request details',exact:true}).waitFor();
  await feedbackDetail.getByRole('button', { name: 'Create requirement from request', exact: true }).click();
  await feedbackDetail.getByLabel('Requirement title', { exact: true }).fill('Make onboarding checklist discoverable');
  await feedbackDetail.getByLabel('Acceptance criteria', { exact: true }).fill('A new user can open the checklist from the first screen');
  const convertedResponse = page.waitForResponse(response => response.url().endsWith(`/api/feedback/${sourceFeedback.id}/requirement`) && response.request().method() === 'POST');
  await feedbackDetail.getByRole('button', { name: 'Create and open requirement', exact: true }).click();
  const converted = await (await convertedResponse).json();
  await detail.getByRole('heading', { name: 'Make onboarding checklist discoverable', exact: true }).waitFor();
  check(converted.created && await detail.locator('.requirement-copy').getByText(requestText, { exact: true }).isVisible(), 'Converting a request opens its requirement with the source text as Problem');
  const linkedCase=await prisma.testCase.create({data:{organisationId:organisation.id,productId:product.id,requirementId:converted.requirement.id,key:'UX-OPTIONAL-1',title:'Check checklist discovery'}});
  await prisma.testExecution.create({data:{organisationId:organisation.id,productId:product.id,testCaseId:linkedCase.id,status:'PASSED'}});
  await detail.getByRole('button',{name:'Close details',exact:true}).click();
  await page.getByRole('button',{name:'Make onboarding checklist discoverable',exact:true}).click();
  await detail.getByText(/^Linked tests/).click();
  check(await detail.getByRole('button',{name:/Check checklist discovery.*passed/i}).isVisible(),'Requirement shows its linked test and latest run result.');

  await detail.locator('.source-feedback').getByRole('button', { name: new RegExp(`^${requestText}`) }).click();
  await page.locator('.feedback-detail[data-feedback-id="' + sourceFeedback.id + '"]').waitFor();
  await page.waitForFunction(({ feedbackId, requirementId }) => {
    const record = document.querySelector('.feedback-detail[data-feedback-id="' + feedbackId + '"]');
    return record?.querySelector('select[aria-label="Linked requirement"]')?.value === requirementId;
  }, { feedbackId: sourceFeedback.id, requirementId: converted.requirement.id });
  check(await feedbackDetail.getByLabel('Linked requirement', { exact: true }).inputValue() === converted.requirement.id, 'Source request backlink opens the same linked feedback record');
  await feedbackDetail.getByLabel('Linked requirement', { exact: true }).selectOption(taskRow.requirementId);
  const relinkResponse = page.waitForResponse(response => response.url().endsWith(`/api/feedback/${sourceFeedback.id}`) && response.request().method() === 'PATCH');
  await feedbackDetail.getByRole('button', { name: 'Save requirement link', exact: true }).click();
  check((await relinkResponse).status() === 200, 'A request can link to an existing requirement');
  await feedbackDetail.getByRole('button', { name: 'Improve onboarding →', exact: true }).waitFor();
  await feedbackDetail.getByRole('button', { name: 'View release Planned joint release →', exact: true }).click();
  await plannedCard.getByRole('heading', { name: 'Planned joint release', exact: true }).waitFor();
  check(await plannedCard.isVisible(), 'Request delivery link opens the requirement’s planned release');
  check((await prisma.feedback.findUnique({ where: { id: sourceFeedback.id } })).status === 'OPEN', 'Connecting delivery preserves the feedback’s own status');
  console.log('Browser check: request, requirement and release connections verified.');

  // Assigned work opens the exact task and completion removes it from the personal queue.
  await navigate(page, 'My Work', 'My Work');
  const assignedQueue = page.locator('#my-work-actions');
  await assignedQueue.getByRole('button', { name: /^Validate onboarding/ }).click();
  await linkedCard.waitFor();
  check((await linkedCard.getAttribute('class')).includes('task-card-focused'), 'My Work opens and focuses the assigned task');
  const queueCompletedResponse = page.waitForResponse(response => response.url().endsWith(`/api/action-items/${taskRow.id}`) && response.request().method() === 'PATCH');
  await linkedCard.locator('select').first().selectOption('DONE');
  check((await queueCompletedResponse).status() === 200, 'Assigned task can be completed through its task card');
  await navigate(page, 'My Work', 'My Work');
  await assignedQueue.waitFor();
  check(await assignedQueue.getByRole('button', { name: /^Validate onboarding/ }).count() === 0, 'Completed task disappears from My Work without reloading the page');
  await navigate(page, 'My Work', 'Tasks');
  await page.locator('.completed-tasks > summary').click();
  await linkedCard.waitFor();
  const restoreTaskResponse = page.waitForResponse(response => response.url().endsWith(`/api/action-items/${taskRow.id}`) && response.request().method() === 'PATCH');
  await linkedCard.locator('select').first().selectOption('IN_PROGRESS');
  check((await restoreTaskResponse).status() === 200, 'Task can be reopened for the remaining release and viewer checks');

  // Personal activity and scheduled follow-ups lead back to the accessible action.
  const tracker = await api(`/products/${product.id}/personal-trackers`, 'POST', { title: 'Private browser follow-up tracker' }, owner.accessToken, organisation.id);
  const personalAction = await api(`/personal-trackers/${tracker.id}/actions`, 'POST', { title: 'Private browser follow-up action', priority: 'HIGH', followUpAt: new Date(Date.now() - 86400000).toISOString() }, owner.accessToken, organisation.id);
  await navigate(page, 'My Work', 'My Work');
  const followUpQueue = page.locator('#my-work-follow-ups');
  await followUpQueue.getByRole('button', { name: /^Private browser follow-up action/ }).click();
  const personalCard = page.locator(`#personal-action-record-${personalAction.id}`);
  await personalCard.waitFor();
  check((await personalCard.getAttribute('class')).includes('task-card-focused'), 'My Work follow-up opens and focuses the personal action');
  await personalCard.locator('input[name=note]').fill('Confirmed the browser follow-up and recorded the next step');
  const personalUpdateResponse = page.waitForResponse(response => response.url().endsWith(`/api/personal-actions/${personalAction.id}/updates`) && response.request().method() === 'POST');
  await personalCard.getByRole('button', { name: 'Add update', exact: true }).click();
  check((await personalUpdateResponse).status() === 201, 'Personal action accepts a progress update');
  const timelineEvent = page.locator('.personal-timeline-event').filter({ hasText: 'Confirmed the browser follow-up and recorded the next step' });
  await timelineEvent.waitFor();
  await page.getByLabel('Filter personal action points', { exact: true }).selectOption('DONE');
  check(await personalCard.count() === 0, 'Personal action filtering is active before following its activity link');
  await timelineEvent.getByRole('button', { name: 'Private browser follow-up action', exact: true }).click();
  await personalCard.waitFor();
  check(await page.getByLabel('Filter personal action points', { exact: true }).inputValue() === 'ALL' && (await personalCard.getAttribute('class')).includes('task-card-focused'), 'Activity backlink resets filters and focuses the correct personal action');
  const trackerCard = page.locator(`#personal-tracker-record-${tracker.id}`);
  await trackerCard.getByRole('button', { name: '＋ Capture from notes', exact: true }).click();
  await trackerCard.getByLabel('Paste meeting notes', { exact: true }).fill('Review captured actions');
  await trackerCard.getByRole('button', { name: 'Prepare action drafts', exact: true }).click();
  const capturedInput = trackerCard.getByLabel('Draft action 1', { exact: true });
  await capturedInput.fill('');
  await capturedInput.pressSequentially('Keep every typed character');
  check(await capturedInput.inputValue() === 'Keep every typed character' && await capturedInput.evaluate(element => element === document.activeElement), 'Typing a captured action preserves every character and input focus');
  console.log('Browser check: My Work task, follow-up and personal activity connections verified.');

  // Create another product after sign-in so its first notification tests the cached-product fallback.
  const secondary = await api('/products', 'POST', { name: 'Secondary browser product' }, owner.accessToken, organisation.id);
  const secondaryTask = await api(`/products/${secondary.id}/action-items`, 'POST', { title: 'Cross-product task from an update', visibility: 'SHARED', assigneeId: owner.user.id }, owner.accessToken, organisation.id);
  // Portfolio task shortcuts should land in the correct project without creating another screen.
  await navigate(page, 'Home', 'Portfolio overview');
  const projectRow = page.getByRole('row').filter({ hasText: 'Secondary browser product' });
  await projectRow.getByRole('button', { name: 'View 1 open tasks in Secondary browser product' }).click();
  await page.getByRole('heading', { name: 'Tasks', exact: true }).first().waitFor();
  check(await page.getByLabel('Active project or product', { exact: true }).inputValue() === secondary.id, 'Portfolio open task shortcut opens tasks in the selected project');
    const crossNotification = await prisma.notification.create({ data: { organisationId: organisation.id, userId: owner.user.id, type: 'ACTION_ASSIGNED', title: 'Browser cross-product assignment', body: 'Open the task in the second product', entityType: 'ActionItem', entityId: secondaryTask.id } });
  await navigate(page, 'My Work', 'My Work');
  const crossUpdate = page.locator('#my-work-notifications .compact-item').filter({ hasText: 'Browser cross-product assignment' });
  await crossUpdate.getByRole('button', { name: 'Open related record', exact: true }).click();
  const secondaryCard = page.locator(`#action-record-${secondaryTask.id}`);
  await secondaryCard.waitFor();
  check(await page.getByLabel('Active project or product', { exact: true }).inputValue() === secondary.id && (await secondaryCard.getAttribute('class')).includes('task-card-focused'), 'Workspace-wide update opens the correct product and task without a page reload');
  check(!!(await prisma.notification.findUnique({ where: { id: crossNotification.id } })).readAt, 'Opening a My Work update marks it read');
  const returnNotification = await prisma.notification.create({ data: { organisationId: organisation.id, userId: owner.user.id, type: 'ACTION_ASSIGNED', title: 'Browser return to original task', body: 'Review the original task', entityType: 'ActionItem', entityId: taskRow.id } });
  await navigate(page, 'My Work', 'Notifications');
  await page.locator(`#notification-record-${returnNotification.id}`).getByRole('button', { name: 'Open record', exact: true }).click();
  await linkedCard.waitFor();
  check(await page.getByLabel('Active project or product', { exact: true }).inputValue() === product.id && (await linkedCard.getAttribute('class')).includes('task-card-focused'), 'Notifications inbox opens its actual record in the original product');
  check(!!(await prisma.notification.findUnique({ where: { id: returnNotification.id } })).readAt, 'Opening an inbox record synchronizes read status');

  // Hold the second product’s feedback response while switching away, then release it late.
  const secondaryFeedback = await api(`/products/${secondary.id}/feedback`, 'POST', { text: 'Secondary browser signal', source: 'Browser test' }, owner.accessToken, organisation.id);
  await navigate(page, 'Requirements', 'Client requests & feedback');
  await page.getByRole('button', { name: requestText, exact: true }).waitFor();
  let releaseFeedback, feedbackStarted, feedbackDone, delayedFeedback = false;
  const feedbackGate = new Promise(resolve => { releaseFeedback = resolve; delayedReleases.push(resolve); });
  const feedbackIntercepted = new Promise(resolve => { feedbackStarted = resolve; });
  const feedbackHandled = new Promise(resolve => { feedbackDone = resolve; });
  const secondaryFeedbackUrl = `http://localhost:3000/api/products/${secondary.id}/feedback`;
  const delayFeedback = async route => {
    if (route.request().method() !== 'GET' || delayedFeedback) return route.continue();
    delayedFeedback = true; feedbackStarted(); await feedbackGate;
    // Aborted obsolete fetches may discard the interception before it is fulfilled.
    try { await route.fulfill({ status: 200, contentType: 'application/json', json: [{ ...secondaryFeedback, text: 'Late secondary response must stay hidden' }] }); } catch (error) { if (!/closed|interception|handled|cancel/i.test(error.message)) throw error; } finally { feedbackDone(); }
  };
  await page.route(secondaryFeedbackUrl, delayFeedback);
  await selectProduct(page, secondary.id);
  await withDeadline(feedbackIntercepted, 'delayed product feedback request');
  await page.getByText('Loading this product…', { exact: true }).waitFor();
  check(await page.getByRole('button', { name: requestText, exact: true }).count() === 0, 'Product loading gate hides records from the previous product');
  const primaryReload = page.waitForResponse(response => response.url().endsWith(`/api/products/${product.id}/feedback`) && response.request().method() === 'GET');
  await selectProduct(page, product.id);
  await primaryReload;
  await page.getByRole('button', { name: requestText, exact: true }).waitFor();
  releaseFeedback(); await withDeadline(feedbackHandled, 'late product feedback response'); await page.unroute(secondaryFeedbackUrl, delayFeedback); await settleFrames(page);
  check(await page.getByRole('button', { name: requestText, exact: true }).isVisible() && !((await page.locator('main').innerText()).includes('Late secondary response must stay hidden')), 'Late old-product response cannot overwrite the current product');

  // A late discussion response must not replace the task discussion selected afterward.
  await api(`/action-items/${manualTask.id}/comments`, 'POST', { body: 'Current second-task discussion stays visible' }, owner.accessToken, organisation.id);
  await navigate(page, 'My Work', 'Tasks');
  let releaseDiscussion, discussionStarted, discussionDone;
  const discussionGate = new Promise(resolve => { releaseDiscussion = resolve; delayedReleases.push(resolve); });
  const discussionIntercepted = new Promise(resolve => { discussionStarted = resolve; });
  const discussionHandled = new Promise(resolve => { discussionDone = resolve; });
  const originalDiscussionUrl = `http://localhost:3000/api/action-items/${taskRow.id}/comments`;
  const delayDiscussion = async route => {
    if (route.request().method() !== 'GET') return route.continue();
    discussionStarted(); await discussionGate;
    try { await route.fulfill({ status: 200, contentType: 'application/json', json: [{ id: 'late-discussion', body: 'Late original discussion must stay hidden', kind: 'COMMENT', createdAt: new Date().toISOString(), author: { name: 'Browser Owner', email: owner.user.email } }] }); } catch (error) { if (!/closed|interception|handled|cancel/i.test(error.message)) throw error; } finally { discussionDone(); }
  };
  await page.route(originalDiscussionUrl, delayDiscussion);
  await linkedCard.getByRole('button', { name: 'Discussion / comments', exact: true }).click();
  await withDeadline(discussionIntercepted, 'delayed task discussion request');
  await page.locator(`#action-record-${manualTask.id}`).getByRole('button', { name: 'Discussion / comments', exact: true }).click();
  await page.getByText('Current second-task discussion stays visible', { exact: true }).waitFor();
  releaseDiscussion(); await withDeadline(discussionHandled, 'late task discussion response'); await page.unroute(originalDiscussionUrl, delayDiscussion); await settleFrames(page);
  check(await page.getByText('Current second-task discussion stays visible', { exact: true }).isVisible() && await page.getByText('Late original discussion must stay hidden', { exact: true }).count() === 0, 'Late task discussion cannot replace the current task’s comments');
  console.log('Browser check: notification routing and stale-response isolation verified.');

  const viewerApproval = await api(`/products/${product.id}/approvals`, 'POST', { targetType: 'REQUIREMENT', targetId: taskRow.requirementId, title: 'Review browser onboarding requirement', rationale: 'Confirm the requirement is suitable for the next delivery step', approverUserId: viewer.user.id }, owner.accessToken, organisation.id);

  if (screenshot) await page.screenshot({ path: screenshot, fullPage: true });
  // These sessions run sequentially. Release finished pages before starting another
  // so constrained headless Chromium can keep actionability frames responsive.
  await context.close();

  const viewerContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); viewerContext.setDefaultTimeout(15000);
  const viewerPage = await viewerContext.newPage(); viewerPage.on('pageerror', error => errors.push(error.message));
  await login(viewerPage, viewer.user.email, password, 'My Work');
  await navigate(viewerPage, 'My Work', 'My Work');
  const viewerQueue = viewerPage.locator('#my-work-approvals');
  await viewerQueue.getByRole('button', { name: /^Review browser onboarding requirement/ }).waitFor();
  check(!(await viewerPage.locator('#my-work-follow-ups').innerText()).includes('Private browser follow-up action'), 'Viewer My Work excludes another member’s private personal follow-up');
  await viewerQueue.getByRole('button', { name: /^Review browser onboarding requirement/ }).click();
  const approvalRow = viewerPage.locator(`#approval-record-${viewerApproval.id}`);
  await approvalRow.waitFor();
  check((await approvalRow.getAttribute('class')).includes('register-row-focused'), 'My Work approval opens and focuses its exact request');
  check(await viewerPage.getByRole('button', { name: 'Submit approval request', exact: true }).count() === 0, 'Viewer cannot create approval requests');
  await approvalRow.getByRole('button', { name: 'Approve', exact: true }).click();
  await approvalRow.getByLabel('Decision note for Review browser onboarding requirement', { exact: true }).fill('The requirement is clear and the source request is traceable');
  const decisionResponse = viewerPage.waitForResponse(response => response.url().endsWith(`/api/products/${product.id}/approvals/${viewerApproval.id}/decision`) && response.request().method() === 'PATCH');
  await approvalRow.getByRole('button', { name: 'Confirm approval', exact: true }).click();
  check((await decisionResponse).status() === 200, 'Assigned viewer can record the explicitly authorised approval decision');
  await approvalRow.getByText('approved', { exact: true }).waitFor();
  await navigate(viewerPage, 'My Work', 'My Work');
  await viewerQueue.getByText('No approvals are waiting for your decision.', { exact: true }).waitFor();
  check(await viewerQueue.getByRole('button', { name: /^Review browser onboarding requirement/ }).count() === 0, 'Decided approval leaves the My Work queue immediately');
  console.log('Browser check: assigned approval decision and private follow-up boundary verified.');
  await navigate(viewerPage, 'Requirements', 'Requirements');
  await viewerPage.getByRole('button', { name: 'Open workbook' }).click();
  const viewerDialog = viewerPage.getByRole('dialog');
  check(await viewerDialog.locator('input[type=file]').count() === 0, 'Viewer cannot submit an import');
  check(await viewerDialog.getByRole('button', { name: 'Download template' }).isEnabled(), 'Viewer can download the template');
  await viewerDialog.getByRole('button', { name: 'Close workbook import' }).click();
  await viewerPage.getByRole('button', { name: 'Improve onboarding', exact: true }).click();
  await viewerPage.locator('.requirement-detail').getByRole('button', { name: /^Validate onboarding/ }).waitFor();
  check(!(await viewerPage.locator('.requirement-detail').innerText()).includes('Private build note'), 'Requirement detail must not expose another member\'s private tasks');
  check(await viewerPage.locator('.requirement-detail').getByRole('button', { name: 'Add linked action point' }).count() === 0, 'Viewer cannot add linked work');
  check(await viewerPage.locator('.requirement-detail').getByLabel('Release plan', { exact: true }).count() === 0, 'Viewer cannot change release assignment');
  await viewerPage.locator('.requirement-detail').getByRole('button', { name: 'Review release draft', exact: true }).click();
  const viewerRelease = viewerPage.locator(`#release-record-${planned.id}`);
  await viewerRelease.getByRole('button', { name: 'View linked work', exact: true }).click();
  await viewerRelease.getByRole('progressbar', { name: '0 of 1 shared action points complete', exact: true }).waitFor();
  check(!(await viewerRelease.locator('.release-work').innerText()).includes('Private build note') && await viewerRelease.locator('.check-row input:not(:disabled)').count() === 0, 'Viewer can inspect shared release work but cannot edit readiness');
  await viewerContext.close();

  // A designated executive gets a separate client workspace, not a filtered project sidebar.
  await prisma.membership.update({ where: { organisationId_userId: { organisationId: organisation.id, userId: viewer.user.id } },
    data: { businessRole: 'EXECUTIVE' } });
  await prisma.clientProfile.upsert({ where: { organisationId: organisation.id }, create: {
    organisationId: organisation.id, contactName: 'Sample client contact', email: 'client@example.test',
    phone: '+234 800 000 0000', relationshipStartedAt: new Date('2020-01-01'),
  }, update: { contactName: 'Sample client contact', email: 'client@example.test', phone: '+234 800 000 0000' } });
  const executiveContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const executivePage = await executiveContext.newPage(); executivePage.on('pageerror', error => errors.push(error.message));
  await executivePage.goto('http://localhost:3002', { waitUntil: 'domcontentloaded' });
  await executivePage.getByRole('button', { name: 'Sign in', exact: true }).click();
  await executivePage.getByLabel('Email address').fill(viewer.user.email);
  await executivePage.getByLabel('Password', { exact: true }).fill(password);
  await executivePage.getByRole('button', { name: 'Sign in', exact: true }).click();
  await executivePage.getByRole('heading', { name: 'Executive dashboard', exact: true, level: 1 }).waitFor();
  const relationships = executivePage.locator('details').filter({ hasText: 'Workspace relationships and delivery records' });
  await relationships.waitFor();
  if (!(await relationships.evaluate(el => el.open))) await relationships.locator('summary').first().click();
  await executivePage.getByRole('cell', { name: /Sample client contact/ }).waitFor();
  check(await executivePage.getByText('+234 800 000 0000', { exact: true }).isVisible(), 'Executive lands on client and contact information');
  check(await executivePage.locator('#workspace-navigation').count() === 0 &&
    await executivePage.getByLabel('Active project or product', { exact: true }).count() === 0, 'Executive workspace has no staff sidebar or project selector');
  await executivePage.getByRole('button', { name: /Open client record for/ }).click();
  await executivePage.getByRole('heading', { name: 'Client contact', exact: true }).waitFor();
  check((await executivePage.getByRole('link', { name: 'Draft email', exact: true }).getAttribute('href')).startsWith('mailto:client@example.test?'), 'Executive can open an email draft without sending one');
  await executivePage.getByRole('button', { name: 'Delivery summary', exact: true }).click();
  await executivePage.getByRole('heading', { name: 'Project delivery', exact: true }).waitFor();
  await executivePage.getByText('Team snapshot · 1 staff', { exact: true }).click();
  check(await executivePage.getByText('Workspace members', { exact: true }).isVisible(), 'Executive can view read-only team counts');
  await executivePage.getByText('Recent shared blockers', { exact: true }).click();
  await executivePage.getByText('Waiting for client documents', { exact: true }).waitFor();
  check(await executivePage.getByText('Private manager reminder', { exact: true }).count() === 0, 'Executive detail only shows shared blockers');
  const replacement = await prisma.user.create({ data: { email: `browser-replacement-pm-${suffix}@example.test`, name: 'Replacement Project Manager' } });
  await prisma.membership.create({ data: { organisationId: organisation.id, userId: replacement.id, role: 'PRODUCT_MANAGER', businessRole: 'PROJECT_MANAGER' } });
  await prisma.actionItem.update({ where: { id: blocker.id }, data: { assigneeId: staff.user.id } });
  await prisma.actionItem.updateMany({ where: { organisationId: organisation.id, productId: managedProject.id, title: 'Private manager reminder' }, data: { assigneeId: pm.user.id } });
  await executivePage.getByRole('button', { name: 'Project team for Managed browser delivery', exact: true }).click();
  await executivePage.getByRole('heading', { name: 'Project team', exact: true }).waitFor();
  const roster = executivePage.getByRole('table');
  const currentManager = roster.getByRole('row', { name: /Browser Project Manager/ });
  await currentManager.waitFor();
  check(await currentManager.locator('summary').count() === 0, 'A private blocked task does not become a roster responsibility');
  const rosterStaff = roster.getByRole('row', { name: /Browser Team Member/ });
  await rosterStaff.locator('summary').click();
  await rosterStaff.getByText('Waiting for client documents (blocked)', { exact: true }).waitFor();
  check(await executivePage.getByText('Private manager reminder', { exact: false }).count() === 0, 'Project team only exposes responsibilities from shared work');
  const staffRosterAccess = await fetch(`http://localhost:3000/api/organisations/${organisation.id}/executive/projects/${managedProject.id}/team`,
    { headers: { Authorization: `Bearer ${staff.accessToken}`, 'X-Organisation-Id': organisation.id } });
  check(staffRosterAccess.status === 403, 'Staff cannot open the executive team roster');
  await executivePage.getByLabel('Assign project manager', { exact: true }).selectOption(replacement.id);
  const changeManager = executivePage.getByRole('button', { name: 'Change project manager', exact: true });
  executivePage.once('dialog', dialog => dialog.dismiss());
  await changeManager.click();
  check((await prisma.product.findUnique({ where: { id: managedProject.id } })).projectManagerId === pm.user.id, 'Cancelling the confirmation leaves the existing manager in place');
  executivePage.once('dialog', dialog => dialog.accept());
  await changeManager.click();
  await executivePage.getByText('Project manager assigned and notified.', { exact: true }).waitFor();
  await roster.getByRole('row', { name: /Replacement Project Manager/ }).waitFor();
  check((await prisma.actionItem.findUnique({ where: { id: blocker.id } })).assigneeId === staff.user.id, 'Changing the lead does not reassign staff work');
  const handoffAudit = await prisma.auditLog.findFirst({ where: { organisationId: organisation.id, actorUserId: viewer.user.id, entityId: managedProject.id, action: 'PROJECT_MANAGER_ASSIGNED' } });
  check(handoffAudit?.before?.projectManagerId === pm.user.id && handoffAudit?.after?.projectManagerId === replacement.id, 'The handoff audit records the actor and both managers');
  await executivePage.getByRole('button', { name: 'Delivery summary', exact: true }).click();
  await executivePage.getByRole('row', { name: /Managed browser delivery.*Replacement Project Manager/ }).waitFor();
  await executivePage.getByRole('button', { name: /Documents for Workbook browser product/ }).click();
  await executivePage.getByText('Signed onboarding NDA', { exact: true }).waitFor();
  check(await executivePage.getByRole('heading', { name: 'Executive dashboard', exact: true, level: 1 }).isVisible(), 'Authorised project records open inside the executive view');
  await executivePage.getByRole('button', { name: 'Delivery summary', exact: true }).click();
  await executivePage.getByRole('button', { name: 'Team conversations for Workbook browser product' }).click();
  await executivePage.getByRole('heading', { name: 'Team conversations', exact: true }).waitFor();
  check(await executivePage.getByRole('button', { name: 'New conversation', exact: true }).count() === 0, 'Executive reporting does not override viewer conversation permissions');
  await executiveContext.close();
  await prisma.membership.update({ where: { organisationId_userId: { organisationId: organisation.id, userId: viewer.user.id } },
    data: { businessRole: 'STAFF' } });
  console.log('Browser check: separation of the executive workspace and client drill-down verified.');


  const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); mobileContext.setDefaultTimeout(15000);
  const mobilePage = await mobileContext.newPage(); mobilePage.on('pageerror', error => errors.push(error.message));
  await login(mobilePage, owner.user.email, password);
  const originalOverflow = await mobilePage.evaluate(() => document.body.style.overflow);
  const menu = mobilePage.locator('.mobile-nav-toggle');
  await menu.focus(); await menu.press('Enter');
  await mobilePage.getByRole('button', { name: 'Close navigation', exact: true }).waitFor();
  check(await menu.getAttribute('aria-expanded') === 'true', 'Mobile menu opens from the keyboard');
  await mobilePage.waitForFunction(() => document.getElementById('workspace-navigation')?.contains(document.activeElement));
  check(await mobilePage.evaluate(() => document.getElementById('workspace-navigation').contains(document.activeElement)), 'Opening mobile navigation moves focus into the drawer');
  await mobilePage.keyboard.press('Escape');
  check(await menu.getAttribute('aria-expanded') === 'false', 'Escape closes mobile navigation');
  await mobilePage.waitForFunction(() => document.activeElement?.matches('.mobile-nav-toggle'));
  check(await menu.evaluate(element => element === document.activeElement), 'Closing mobile navigation restores focus to its button');
  check(await mobilePage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'Mobile Overview fits the page width');
  await navigate(mobilePage, 'Requirements', 'Requirements');
  await mobilePage.getByRole('heading', { name: 'Requirements', exact: true, level: 1 }).waitFor();
  check(await menu.getAttribute('aria-expanded') === 'false', 'Choosing a mobile navigation destination closes the drawer');
  check(await mobilePage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'Mobile requirements table scrolls within the page');
  await navigate(mobilePage, 'Delivery', 'Sign-off');
  const mobileRelease = mobilePage.locator(`#release-record-${planned.id}`);
  await mobileRelease.getByRole('button', { name: 'View linked work', exact: true }).click();
  await mobileRelease.getByRole('progressbar', { name: '0 of 1 shared action points complete', exact: true }).waitFor();
  check(await mobilePage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'Expanded linked work fits a mobile viewport');
  await navigate(mobilePage, 'My Work', 'My Work');
  const mobileAssigned = mobilePage.locator('#my-work-actions').getByRole('button', { name: /^Validate onboarding/ });
  await mobileAssigned.waitFor();
  check(await mobilePage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'My Work queues fit a mobile viewport');
  await mobileAssigned.click();
  const mobileTask = mobilePage.locator(`#action-record-${taskRow.id}`);
  await mobileTask.waitFor();
  check((await mobileTask.getAttribute('class')).includes('task-card-focused'), 'Mobile My Work opens the selected task');

  await menu.click();
  await mobilePage.getByRole('button', { name: 'Sign out', exact: true }).click();
  await mobilePage.getByLabel('Email address').waitFor();
  check(await mobilePage.locator('.sidebar').count() === 0, 'Signing out from mobile navigation returns to sign-in');
  check(await mobilePage.evaluate(() => document.body.style.overflow) === originalOverflow, 'Mobile sign-out restores body scrolling');
  console.log('Browser check: mobile navigation and responsive layout verified.');
  check(errors.length === 0, `No browser runtime errors: ${errors.join('; ')}`);
  console.log(`PASS: ${checks} Chromium workflow checks.${screenshot ? ` Screenshot: ${screenshot}` : ''}`);
} catch (error) {
  if (browser) for (const context of browser.contexts()) for (const page of context.pages()) {
    console.error('Browser focus state:', await page.evaluate(() => ({
      tag: document.activeElement?.tagName, id: document.activeElement?.id,
      label: document.activeElement?.getAttribute('aria-label'),
      inDrawer: document.getElementById('workspace-navigation')?.contains(document.activeElement),
      menuExpanded: document.querySelector('.mobile-nav-toggle')?.getAttribute('aria-expanded'),
      documentVisible: document.visibilityState, documentFocused: document.hasFocus(),
      mainInert: document.querySelector('main')?.hasAttribute('inert'),
    })));
    console.error((await page.locator('body').innerText()).slice(0,11000));
  }
  console.error(logs.join('').slice(-6000));
  throw error;
} finally {
  for (const release of delayedReleases) release();
  await browser?.close();
  for (const child of children) child.kill('SIGTERM');
  if (organisation) {
    const memberships = await prisma.membership.findMany({ where: { organisationId: organisation.id }, select: { userId: true } });
    await prisma.organisation.delete({ where: { id: organisation.id } });
    for (const membership of memberships) await prisma.user.delete({ where: { id: membership.userId } });
  }
  await prisma.$disconnect();
  if (!process.env.BROWSER_SCREENSHOT_PATH) await rm(work, { recursive: true, force: true });
}
