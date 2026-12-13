/**
 * Communications and connected-record browser checks against a disposable local PostgreSQL database.
 * Build API + frontend first, with NEXT_PUBLIC_API_URL=http://localhost:3000/api.
 * Only the external email transport is replaced; all application APIs and database writes are real.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
const require = createRequire(import.meta.url), root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.DATABASE_URL || !['127.0.0.1', 'localhost'].includes(new URL(process.env.DATABASE_URL).hostname)) throw new Error('Use a disposable local PostgreSQL database.');
process.env.JWT_SECRET = randomBytes(48).toString('hex'); process.env.NODE_ENV = 'test';
require('reflect-metadata');
const { Test } = require('@nestjs/testing');
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/database/prisma.service');
const { NotificationEmailService } = require('../dist/notification-delivery/notification-email');
const { NotificationDeliveryInterceptor } = require('../dist/notification-delivery/notification-delivery.module');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');
const capturedMail = [], errors = [], logs = [], delayedReleases = [], users = [];
let app, browser, web, prisma, organisation, checks = 0;
const suffix = randomUUID(), password = randomBytes(18).toString('hex');
function check(value, message) { assert.ok(value, message); checks++; }
async function request(path, method = 'GET', body, token, org = organisation?.id) {
  const response = await fetch(`http://localhost:3000/api${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(org ? { 'X-Organisation-Id': org } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  const value = await response.json(); assert.ok(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(value)}`); return value;
}
async function ready() {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (web.exitCode !== null) throw new Error(`Web server exited: ${logs.join('').slice(-3000)}`);
    try { if ((await fetch('http://localhost:3002', { signal: AbortSignal.timeout(1500) })).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('The web server did not start.');
}
async function navigate(page, group, item) {
  const menu = page.locator('.mobile-nav-toggle');
  if (await menu.isVisible() && await menu.getAttribute('aria-expanded') !== 'true') await menu.click();
  const toggle = page.locator('nav button[aria-expanded]').filter({ hasText: new RegExp(`^${group}`) });
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await page.locator('nav button:not([aria-expanded])').filter({ hasText: new RegExp(`${item}$`) }).click();
  await page.locator('nav button[aria-current=page]').filter({ hasText: new RegExp(`${item}$`) }).waitFor({ state: 'attached' });
}
async function selectProduct(page, id) {
  const menu = page.locator('.mobile-nav-toggle'), selector = page.getByLabel('Active project or product', { exact: true });
  if (!await selector.isVisible()) await menu.click();
  await selector.selectOption(id);
  if (await menu.isVisible() && await menu.getAttribute('aria-expanded') === 'true') await page.keyboard.press('Escape');
}
async function signIn(page, email, url = 'http://localhost:3002/') {
  await page.bringToFront(); await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByLabel('Email address', { exact: true }).fill(email); await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.locator('#workspace-navigation').waitFor({ state: 'attached' });
}
async function login(page, email, productId) {
  await signIn(page, email);
  await page.getByRole('heading', { name: 'Overview', exact: true, level: 1 }).waitFor();
  await page.getByLabel('Active project or product', { exact: true }).locator(`option[value="${productId}"]`).waitFor({ state: 'attached' });
  await selectProduct(page, productId);
}
async function mutate(page, path, method, action) {
  const pending = page.waitForResponse(response => new URL(response.url()).pathname === `/api${path}` && response.request().method() === method);
  await action(); const response = await pending; assert.ok(response.ok(), `${path}: ${response.status()}`); return response.json();
}
async function topic(page, title) {
  const button = page.locator('.conversation-topic').filter({ hasText: title });
  await button.waitFor(); await button.click();
  await page.locator('.conversation-detail').getByRole('heading', { name: title, exact: true }).waitFor();
}
async function withDeadline(promise, label) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 15000); })]); }
  finally { clearTimeout(timer); }
}
async function newContext(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, ...options }); context.setDefaultTimeout(15000);
  const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message)); return { context, page };
}
try {
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(NotificationEmailService).useValue({
      configuration: () => ({ apiKey: 'test-only-not-a-real-key', from: 'Product OS <alerts@example.test>', appUrl: 'http://localhost:3002/' }),
      send: async (payload, idempotencyKey) => { capturedMail.push({ ...payload, idempotencyKey }); return `synthetic-mail-${capturedMail.length}`; },
    })
    .overrideProvider(NotificationDeliveryInterceptor).useValue({ intercept: (_context, next) => next.handle() }).compile();
  app = module.createNestApplication({ logger: false }); app.setGlobalPrefix('api');
  app.enableCors({ origin: ['http://localhost:3002'], methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'], allowedHeaders: ['Content-Type', 'Authorization', 'X-Organisation-Id'], credentials: false });
  await app.listen(3000); prisma = app.get(PrismaService);
  web = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', '3002', '--hostname', '127.0.0.1'], { cwd: resolve(root, 'apps/web'), env: { ...process.env, NODE_ENV: 'production' }, stdio: ['ignore', 'pipe', 'pipe'] });
  web.stdout.on('data', value => logs.push(String(value))); web.stderr.on('data', value => logs.push(String(value))); await ready();
  const accounts = [];
  for (const name of ['Owner', 'Colleague', 'Viewer']) {
    const account = await request('/auth/register', 'POST', { name: `Chat ${name}`, email: `chat-browser-${name.toLowerCase()}-${suffix}@example.test`, password }, null, null); accounts.push(account); users.push(account.user);
  }
  const [owner, colleague, viewer] = accounts;
  organisation = (await request('/organisations', 'POST', { name: `Communication browser ${suffix}` }, owner.accessToken, null)).organisation;
  await prisma.membership.createMany({ data: [{ organisationId: organisation.id, userId: colleague.user.id, role: 'CONTRIBUTOR' }, { organisationId: organisation.id, userId: viewer.user.id, role: 'VIEWER' }] });
  const product = await request('/products', 'POST', { name: 'Communication browser product' }, owner.accessToken);
  const requirement = await request(`/products/${product.id}/requirements`, 'POST', { title: 'Connected delivery requirement', problem: 'The team needs one shared delivery decision' }, owner.accessToken);
  const privateTask = await prisma.actionItem.create({ data: { organisationId: organisation.id, productId: product.id, createdById: owner.user.id, title: 'PRIVATE BROWSER TASK', visibility: 'PRIVATE' } });
  const testCase = await prisma.testCase.create({ data: { organisationId: organisation.id, productId: product.id, requirementId: requirement.id, key: `CHAT-${suffix.slice(0, 8)}`, title: 'Verify the connected delivery', expectedResult: 'The requirement opens its test case' } });
  const launch = { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] };
  if (process.env.CHROMIUM_PACKAGE_PATH) {
    const { default: binary } = await import(pathToFileURL(require.resolve(process.env.CHROMIUM_PACKAGE_PATH)).href); launch.executablePath = await binary.executablePath();
    launch.args = [...new Set([...binary.args, ...launch.args])].filter(flag => !['--disable-web-security', '--allow-running-insecure-content'].includes(flag));
  } else if (process.env.CHROMIUM_EXECUTABLE) launch.executablePath = process.env.CHROMIUM_EXECUTABLE;
  browser = await chromium.launch(launch);
  const { context, page } = await newContext(); await login(page, owner.user.email, product.id);
  await navigate(page, 'My Work', 'Conversations'); await page.getByRole('heading', { name: 'Team conversations', exact: true }).waitFor();
  check(await page.getByText('Conversations are visible to people with access to this project.', { exact: false }).isVisible(), 'Conversation scope is explained before posting');
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  const newForm = page.locator('.conversation-new'), title = 'Delivery discussion', firstBody = 'Discuss the requirement. <script>window.__conversationXss = true</script>';
  await newForm.getByLabel('Conversation title', { exact: true }).fill(title); await newForm.getByLabel('First message', { exact: true }).fill(firstBody);
  const selector = newForm.getByLabel('Linked record (optional)', { exact: false });
  check(await selector.locator(`option[value="ActionItem:${privateTask.id}"]`).count() === 0, 'Private tasks are not offered as public conversation links');
  await selector.selectOption(`Requirement:${requirement.id}`);
  await newForm.locator('.conversation-mentions summary').click();
  await newForm.getByLabel('Choose a teammate', { exact: false }).selectOption(colleague.user.id);
  await newForm.getByLabel('Choose a teammate', { exact: false }).selectOption(viewer.user.id);
  const created = await mutate(page, `/products/${product.id}/conversations`, 'POST', () => newForm.getByRole('button', { name: 'Start conversation', exact: true }).click());
  const conversationId = created.conversation.id, detail = page.locator('.conversation-detail');
  await detail.getByRole('heading', { name: title, exact: true }).waitFor(); await detail.getByText(firstBody, { exact: true }).waitFor();
  check(!await page.evaluate(() => Boolean(window.__conversationXss)), 'Message markup is rendered literally and never executed');
  check(await detail.getByLabel('Notify me about replies', { exact: true }).isChecked(), 'The author follows a newly created conversation');
  check(await prisma.notification.count({ where: { organisationId: organisation.id, entityType: 'Conversation', entityId: conversationId, type: 'CONVERSATION_MENTION' } }) === 2, 'Named mentions create notifications for the selected members');
  check(await prisma.conversationMessage.count({ where: { conversationId } }) === 1, 'Creating a conversation stores one first message');

  const composer = detail.locator('.conversation-composer'), retryBody = 'Retry this message safely';
  await composer.getByRole('textbox', { name: /^Reply/ }).fill(retryBody); await composer.locator('.conversation-mentions summary').click();
  await composer.getByLabel('Choose a teammate', { exact: false }).selectOption(colleague.user.id);
  const messagesUrl = `http://localhost:3000/api/conversations/${conversationId}/messages`;
  let firstClientId, committedResolve;
  const committed = new Promise(resolve => { committedResolve = resolve; });
  const loseResponse = async route => {
    if (route.request().method() !== 'POST' || firstClientId) return route.continue();
    firstClientId = route.request().postDataJSON().clientId;
    const response = await route.fetch(); assert.ok(response.ok(), 'The first send must commit before its response is lost');
    await response.json(); await route.abort('failed'); committedResolve();
  };
  await page.route(messagesUrl, loseResponse); await composer.getByRole('button', { name: 'Send message', exact: true }).click(); await withDeadline(committed, 'committed send with lost response');
  await page.getByRole('alert').filter({ hasText: /fetch|network|failed/i }).waitFor();
  check(await composer.getByRole('textbox', { name: /^Reply/ }).inputValue() === retryBody, 'A failed response preserves the message draft');
  await page.unroute(messagesUrl, loseResponse);
  const retryRequest = page.waitForRequest(request => request.url() === messagesUrl && request.method() === 'POST');
  const retried = await mutate(page, `/conversations/${conversationId}/messages`, 'POST', () => composer.getByRole('button', { name: 'Send message', exact: true }).click());
  check((await retryRequest).postDataJSON().clientId === firstClientId && retried.created === false, 'Retry uses the original client ID and returns the committed message');
  await page.waitForFunction(() => document.querySelector('.conversation-composer textarea')?.value === '');
  check(await prisma.conversationMessage.count({ where: { conversationId, body: retryBody } }) === 1, 'Lost-response retry does not duplicate the message');
  check(await prisma.notification.count({ where: { conversationMessageId: retried.message.id, userId: colleague.user.id } }) === 1, 'Lost-response retry does not duplicate its mention notification');

  const incomingRead = page.waitForResponse(response => new URL(response.url()).pathname === `/api/conversations/${conversationId}/read` && response.request().method() === 'PATCH');
  const incoming = await request(`/conversations/${conversationId}/messages`, 'POST', { body: 'Colleague confirms the acceptance criteria', clientId: randomUUID() }, colleague.accessToken);
  await detail.getByText(incoming.message.body, { exact: true }).waitFor();
  check(await detail.getByText(incoming.message.body, { exact: true }).isVisible(), 'Visible conversations receive new replies through incremental polling');
  await incomingRead;
  check(Boolean((await prisma.notification.findFirst({ where: { conversationMessageId: incoming.message.id, userId: owner.user.id } }))?.readAt), 'Reading at the bottom marks the visible incoming update read');
  await mutate(page, `/conversations/${conversationId}/follow`, 'PATCH', () => detail.getByLabel('Notify me about replies', { exact: true }).click());
  check(!(await request(`/conversations/${conversationId}`, 'GET', undefined, owner.accessToken)).conversation.following, 'Reply following can be turned off');
  const mutedReply = await request(`/conversations/${conversationId}/messages`, 'POST', { body: 'Reply without an owner alert', clientId: randomUUID() }, colleague.accessToken);
  check(await prisma.notification.count({ where: { conversationMessageId: mutedReply.message.id, userId: owner.user.id } }) === 0, 'Unfollowed replies do not create noise for that reader');
  await mutate(page, `/conversations/${conversationId}/follow`, 'PATCH', () => detail.getByLabel('Notify me about replies', { exact: true }).click());

  await detail.getByRole('button', { name: /^Open linked record:/ }).click();
  await page.locator('.requirement-detail').getByRole('heading', { name: requirement.title, exact: true }).waitFor();
  check(await page.locator('.requirement-detail').getByRole('heading', { name: requirement.title, exact: true }).isVisible(), 'A conversation opens its exact linked requirement');
  await navigate(page, 'Requirements', 'Traceability & assurance');
  const journey = page.locator('.trace-item').filter({ has: page.getByRole('button', { name: requirement.title, exact: true }) });
  await journey.locator('summary').filter({ hasText: '1 test cases' }).click(); await journey.getByRole('button', { name: `${testCase.key} · ${testCase.title}`, exact: true }).click();
  const testRecord = page.locator(`#delivery-record-${testCase.id}`); await testRecord.waitFor();
  check((await testRecord.getAttribute('class')).includes('register-row-focused'), 'Specialist traceability opens and focuses the linked test case');

  const second = await request(`/products/${product.id}/conversations`, 'POST', { title: 'Separate planning topic', body: 'Keep this discussion separate', clientId: randomUUID() }, colleague.accessToken);
  await navigate(page, 'My Work', 'Conversations'); await topic(page, title);
  await detail.getByRole('textbox', { name: /^Reply/ }).fill('Keep my unfinished reply'); await topic(page, second.conversation.title);
  await detail.getByRole('textbox', { name: /^Reply/ }).fill('Draft for the second topic'); await topic(page, title);
  check(await detail.getByRole('textbox', { name: /^Reply/ }).inputValue() === 'Keep my unfinished reply', 'Switching topics retains each unsent reply draft');
  await mutate(page, `/conversations/${conversationId}`, 'PATCH', () => detail.getByRole('button', { name: 'Resolve conversation', exact: true }).click());
  await detail.getByRole('button', { name: 'Reopen conversation', exact: true }).waitFor();
  check(await detail.getByRole('textbox', { name: /^Reply/ }).count() === 0, 'Resolved conversations clearly stop accepting replies');
  await page.getByLabel('Show conversations', { exact: true }).selectOption('resolved'); await page.locator('.conversation-topic').filter({ hasText: title }).waitFor();
  check(await page.locator('.conversation-topic').filter({ hasText: title }).isVisible(), 'Resolved topics remain discoverable in the resolved filter');
  await mutate(page, `/conversations/${conversationId}`, 'PATCH', () => detail.getByRole('button', { name: 'Reopen conversation', exact: true }).click());
  await detail.getByRole('textbox', { name: /^Reply/ }).waitFor(); check(await detail.getByRole('textbox', { name: /^Reply/ }).inputValue() === 'Keep my unfinished reply', 'Reopening restores the preserved reply draft');
  await page.getByLabel('Show conversations', { exact: true }).selectOption('open');

  const history = await request(`/products/${product.id}/conversations`, 'POST', { title: 'Message history topic', body: 'Newest history message', clientId: randomUUID() }, owner.accessToken);
  const historyStart = Date.now() - 120000;
  await prisma.conversationMessage.createMany({ data: Array.from({ length: 54 }, (_, index) => ({ organisationId: organisation.id, conversationId: history.conversation.id, authorId: colleague.user.id, clientId: randomUUID(), requestHash: 'browser-fixture', body: `Earlier history message ${index}`, createdAt: new Date(historyStart + index * 1000) })) });
  await page.getByRole('button', { name: 'Refresh conversations', exact: true }).click(); await topic(page, history.conversation.title);
  check(await detail.getByText('Earlier history message 0', { exact: true }).count() === 0, 'A long conversation starts with the bounded recent message page');
  await detail.getByRole('button', { name: 'Load older messages', exact: true }).click(); await detail.getByText('Earlier history message 0', { exact: true }).waitFor();
  check(await detail.getByText('Newest history message', { exact: true }).count() === 1, 'Loading older history keeps the latest message without duplicates');
  check(await detail.getByText('Earlier history message 0', { exact: true }).count() === 1, 'Older history can be loaded through its cursor');

  await page.goto(`http://localhost:3002/?workspace=${organisation.id}&view=notifications`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'Notifications', level: 1, exact: true }).waitFor();
  check(new URL(page.url()).search === '', 'The email-preferences link opens Notifications and consumes its routing parameters');
  const preferences = page.locator('.notification-preferences'); await preferences.locator('summary').click();
  const emailToggle = preferences.getByLabel('Email me about important updates', { exact: true });
  await preferences.getByText(owner.user.email, { exact: false }).waitFor();
  check(!await emailToggle.isChecked() && await emailToggle.isDisabled(), 'Email updates start off and require verification');
  await mutate(page, '/notification-settings/verify-request', 'POST', () => preferences.getByRole('button', { name: 'Send verification code', exact: true }).click());
  const verification = capturedMail.find(mail => mail.to.includes(owner.user.email) && mail.subject === 'Verify your Product OS notification email');
  const code = verification?.text.match(/verification code is (\d{6})/)?.[1]; assert.ok(code, 'The synthetic email transport must receive a verification code');
  check(await preferences.getByRole('button', { name: /Resend code in/ }).isDisabled(), 'The resend countdown prevents immediate repeated verification requests');
  await preferences.getByLabel('Email verification code', { exact: true }).fill(code);
  await mutate(page, '/notification-settings/verify', 'POST', () => preferences.getByRole('button', { name: 'Verify email', exact: true }).click());
  await preferences.getByText('Email address verified. You can now turn on email updates.', { exact: true }).waitFor(); check(!await emailToggle.isDisabled() && !await emailToggle.isChecked(), 'Verifying the address enables the control without silently opting in');
  await mutate(page, '/notification-settings', 'PATCH', () => emailToggle.click());
  check((await request('/notification-settings', 'GET', undefined, owner.accessToken)).emailEnabled, 'The email opt-in is persisted for this workspace');
  await mutate(page, '/notification-settings', 'PATCH', () => emailToggle.click());
  check(!(await request('/notification-settings', 'GET', undefined, owner.accessToken)).emailEnabled, 'The email opt-out is persisted without affecting in-app access');
  check(capturedMail.every(mail => mail.to.every(address => address.endsWith('@example.test'))), 'Only synthetic recipients reach the local mail transport');
  const secondaryProduct = await request('/products', 'POST', { name: 'Newest communication browser product' }, owner.accessToken);
  await request(`/products/${secondaryProduct.id}/conversations`, 'POST', { title: 'Secondary product discussion', body: 'This belongs to another product', clientId: randomUUID() }, owner.accessToken);
  console.log('Browser check: conversation creation, idempotency, polling, links, history and email preferences verified.');
  await context.close();

  const viewerSession = await newContext(), viewerPage = viewerSession.page;
  await signIn(viewerPage, viewer.user.email, `http://localhost:3002/?workspace=${organisation.id}&conversation=${conversationId}`);
  await viewerPage.locator('.conversation-detail').getByRole('heading', { name: title, exact: true }).waitFor();
  check(await viewerPage.getByLabel('Active project or product', { exact: true }).inputValue() === product.id, 'A conversation link survives sign-in and selects the actual product instead of the newest product');
  check(new URL(viewerPage.url()).search === '', 'A consumed conversation link does not keep retriggering navigation');
  check(await viewerPage.getByRole('button', { name: 'New conversation', exact: true }).count() === 0, 'Viewer cannot start conversations');
  check(await viewerPage.locator('.conversation-detail').getByRole('textbox', { name: /^Reply/ }).count() === 0, 'Viewer cannot post messages');
  check(await viewerPage.getByRole('button', { name: 'Resolve conversation', exact: true }).count() === 0, 'Viewer cannot resolve another member’s conversation');
  const viewerFollow = viewerPage.getByLabel('Notify me about replies', { exact: true });
  if (await viewerFollow.isChecked()) await mutate(viewerPage, `/conversations/${conversationId}/follow`, 'PATCH', () => viewerFollow.click());
  await mutate(viewerPage, `/conversations/${conversationId}/follow`, 'PATCH', () => viewerFollow.click());
  check((await request(`/conversations/${conversationId}`, 'GET', undefined, viewer.accessToken)).conversation.following, 'Viewer can choose their own reply notifications');
  await viewerSession.context.close();

  const linkedReply = await request(`/conversations/${conversationId}/messages`, 'POST', { body: 'Open this through the notification link', clientId: randomUUID() }, colleague.accessToken);
  const linkedNotice = await prisma.notification.findFirstOrThrow({ where: { userId: owner.user.id, conversationMessageId: linkedReply.message.id } });
  const mobile = await newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await signIn(mobile.page, owner.user.email, `http://localhost:3002/?workspace=${organisation.id}&notification=${linkedNotice.id}`);
  await mobile.page.locator('.conversation-detail').getByRole('heading', { name: title, exact: true }).waitFor();
  check(await mobile.page.getByLabel('Active project or product', { exact: true }).inputValue() === product.id, 'A notification link survives mobile sign-in and opens its conversation in the correct product');
  check(Boolean((await prisma.notification.findUniqueOrThrow({ where: { id: linkedNotice.id } })).readAt), 'Opening the notification link persists its read state');
  check(await mobile.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'Conversation list and messages fit a mobile viewport');
  await mobile.page.locator('.conversation-composer').getByRole('textbox', { name: /^Reply/ }).fill('Mobile follow-up ' + 'x'.repeat(180));
  const mobileReply = await mutate(mobile.page, `/conversations/${conversationId}/messages`, 'POST', () => mobile.page.getByRole('button', { name: 'Send message', exact: true }).click());
  await mobile.page.getByText(mobileReply.message.body, { exact: true }).waitFor();
  check(await prisma.conversationMessage.count({ where: { id: mobileReply.message.id, authorId: owner.user.id } }) === 1, 'Mobile composer saves the signed-in member’s message');
  check(await mobile.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'Long unbroken message text remains within mobile width');
  await mobile.context.close();
  check(errors.length === 0, `No browser runtime errors: ${errors.join('; ')}`);
  console.log(`PASS: ${checks} communications Chromium workflow checks. External email was replaced by a local capture transport.`);
} catch (error) {
  if (browser) for (const context of browser.contexts()) for (const page of context.pages()) console.error((await page.locator('body').innerText().catch(() => 'Page closed')).slice(0, 10000));
  console.error(logs.join('').slice(-3000)); throw error;
} finally {
  for (const release of delayedReleases) release();
  await browser?.close(); if (web) web.kill('SIGTERM');
  if (prisma && organisation) await prisma.organisation.delete({ where: { id: organisation.id } });
  if (prisma) for (const user of users) await prisma.user.delete({ where: { id: user.id } });
  await app?.close();
}
