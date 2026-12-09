/**
 * Browser regression against a disposable migrated DATABASE_URL.
 * Build API + apps/web first, with NEXT_PUBLIC_API_URL=http://localhost:3000/api.
 * Install playwright separately or set PLAYWRIGHT_MODULE_PATH to its module directory.
 * Optional: CHROMIUM_EXECUTABLE, or CHROMIUM_PACKAGE_PATH for an installed @sparticuz/chromium module.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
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
const prisma = new PrismaClient();
const children = [];
const logs = [];
const errors = [];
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
  const toggle = page.locator('nav button[aria-expanded]').filter({ hasText: new RegExp(`^${group}`) });
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await page.locator('nav button:not([aria-expanded])').filter({ hasText: new RegExp(`${item}$`) }).click();
  await page.locator('nav button[aria-current=page]').filter({ hasText: new RegExp(`${item}$`) }).waitFor({ state: 'attached' });
}
async function login(page, email, password) {
  await page.goto('http://localhost:3002', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor();
  // Wait for the selected workspace to finish loading before testing its navigation.
  await page.getByRole('heading', { name: 'Workbook browser product', exact: true }).waitFor();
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
  const launch = { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] };
  if (process.env.CHROMIUM_PACKAGE_PATH) {
    const { default: binary } = await import(pathToFileURL(require.resolve(process.env.CHROMIUM_PACKAGE_PATH)).href);
    launch.executablePath = await binary.executablePath(); launch.args = binary.args;
  } else if (process.env.CHROMIUM_EXECUTABLE) launch.executablePath = process.env.CHROMIUM_EXECUTABLE;
  browser = await chromium.launch(launch);
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); context.setDefaultTimeout(15000);
  const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  await login(page, owner.user.email, password); console.log('Browser check: signed in.');
  await page.getByRole('heading', { name: product.name, exact: true }).waitFor();
  for (const [label, target] of [['Feedback items', 'Requests & feedback'], ['Requirements', 'Requirements'], ['Tasks', 'Tasks'], ['Releases', 'Releases']]) {
    await page.locator('button.stat-card').filter({ hasText: label }).click();
    await page.getByRole('heading', { name: target, exact: true }).first().waitFor(); checks += 1;
    await navigate(page, 'Home', 'Overview');
  }
  await navigate(page, 'Requirements', 'Requirements'); console.log('Browser check: Overview links verified.');
  const requirementForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Add to backlog', exact: true }) });
  check(await requirementForm.getByLabel('Acceptance criteria', { exact: true }).isVisible() && await requirementForm.getByLabel('Problem', { exact: true }).isVisible() && !await requirementForm.getByLabel('User story', { exact: true }).isVisible(), 'Problem and acceptance criteria are visible while extra context stays optional');
  check(await page.getByRole('columnheader', { name: 'RICE', exact: true }).count() === 0, 'Default requirements view focuses on delivery rather than scoring');
  await page.getByRole('button', { name: 'Show prioritisation', exact: true }).click();
  check(await page.getByRole('columnheader', { name: 'RICE', exact: true }).isVisible(), 'RICE prioritisation remains available on demand');
  await page.getByRole('button', { name: 'Hide prioritisation', exact: true }).click();
  await page.getByRole('button', { name: 'Import / export workbook' }).click();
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
  check(await createForm.locator('select[name=requirementId]').inputValue() !== '', 'New action form keeps the selected requirement link');
  await createForm.getByRole('button', { name: 'Create task', exact: true }).click();
  await page.getByText('Review acceptance results', { exact: true }).waitFor(); checks += 1;
  const manualTask = await prisma.actionItem.findFirst({ where: { productId: product.id, title: 'Review acceptance results' } });
  check(manualTask.requirementId === taskRow.requirementId, 'Manually created action point retains its requirement link');
  await page.getByRole('button', { name: 'Import / export workbook' }).click();
  await dialog.locator('input[type=file]').setInputFiles(goodFile);
  await dialog.getByRole('button', { name: 'Preview import', exact: true }).click();
  await dialog.getByText('This workbook has already been imported. No duplicate records will be created.').waitFor();
  check(await dialog.getByRole('button', { name: 'Confirm import' }).isDisabled(), 'Duplicate workbook is a disabled no-op');
  await dialog.getByRole('button', { name: 'Close workbook import' }).click();
  await navigate(page, 'My Work', 'Tasks');
  const completedResponse = page.waitForResponse(response => response.url().endsWith(`/api/action-items/${taskRow.id}`) && response.request().method() === 'PATCH');
  await page.locator(`#action-record-${taskRow.id}`).locator('select').first().selectOption('DONE');
  const completed = await (await completedResponse).json();
  check(completed.releaseDrafts?.length === 1, 'Completing the final shared action point creates a release draft');
  await page.getByRole('button', { name: 'Review release draft', exact: true }).click();
  const releaseCard = page.locator(`#release-record-${completed.releaseDrafts[0].id}`);
  await releaseCard.getByRole('heading', { name: completed.releaseDrafts[0].version, exact: true }).waitFor();
  check(await releaseCard.locator('.check-row input:checked').count() === 0 && await releaseCard.locator('.check-row input').count() === 8, 'Release navigation shows all eight readiness checks still open');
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
  await navigate(page, 'Delivery', 'Releases');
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
  check((await linkedCard.getAttribute('class')).includes('task-card-focused'), 'Release work opens and focuses the linked task');
  const reopenedResponse = page.waitForResponse(response => response.url().endsWith(`/api/action-items/${taskRow.id}`) && response.request().method() === 'PATCH');
  await linkedCard.locator('select').first().selectOption('IN_PROGRESS');
  check((await reopenedResponse).status() === 200, 'A linked task can be reopened');
  await navigate(page, 'Delivery', 'Releases');
  await plannedCard.getByRole('button', { name: 'View linked work', exact: true }).click();
  await plannedCard.getByRole('progressbar', { name: '0 of 1 shared action points complete', exact: true }).waitFor();
  check((await plannedCard.locator('.release-work-warning').innerText()).includes('1 shared action point needs completion'), 'Reopened work is clearly shown before release readiness');
  console.log('Browser check: release assignment and linked-work navigation verified.');

  const viewerContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); viewerContext.setDefaultTimeout(15000);
  const viewerPage = await viewerContext.newPage(); viewerPage.on('pageerror', error => errors.push(error.message));
  await login(viewerPage, viewer.user.email, password);
  await navigate(viewerPage, 'Requirements', 'Requirements');
  await viewerPage.getByRole('button', { name: 'Import / export workbook' }).click();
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
  await navigate(mobilePage, 'Delivery', 'Releases');
  const mobileRelease = mobilePage.locator(`#release-record-${planned.id}`);
  await mobileRelease.getByRole('button', { name: 'View linked work', exact: true }).click();
  await mobileRelease.getByRole('progressbar', { name: '0 of 1 shared action points complete', exact: true }).waitFor();
  check(await mobilePage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'Expanded linked work fits a mobile viewport');

  await menu.click();
  await mobilePage.getByRole('button', { name: 'Sign out', exact: true }).click();
  await mobilePage.getByLabel('Email address').waitFor();
  check(await mobilePage.locator('.sidebar').count() === 0, 'Signing out from mobile navigation returns to sign-in');
  check(await mobilePage.evaluate(() => document.body.style.overflow) === originalOverflow, 'Mobile sign-out restores body scrolling');
  console.log('Browser check: mobile navigation and responsive layout verified.');
  const screenshot = process.env.BROWSER_SCREENSHOT_PATH || resolve(work, 'workbook-workflow.png');
  await page.screenshot({ path: screenshot, fullPage: true });
  check(errors.length === 0, `No browser runtime errors: ${errors.join('; ')}`);
  console.log(`PASS: ${checks} Chromium workflow checks. Screenshot: ${screenshot}`);
} catch (error) {
  if (browser) for (const context of browser.contexts()) for (const page of context.pages()) console.error((await page.locator('body').innerText()).slice(0,11000));
  console.error(logs.join('').slice(-6000));
  throw error;
} finally {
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
