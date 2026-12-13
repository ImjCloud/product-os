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
const { resolveNotificationTarget } = req('../dist/notifications/notification-access');
process.env.JWT_SECRET = randomBytes(48).toString('hex');
const apiPort = +(process.env.PRIVATE_CHAT_API_PORT || 4490), webPort = +process.env.PRIVATE_CHAT_WEB_PORT;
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
const send = (body, extra = {}) => ({ body, clientId: randomUUID(), ...extra });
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
const route = '/private-chats';
try {
  const [alex, sam, owner, admin, roleAdmin, setupOwner, outsider, viewer, executive] = await Promise.all(
    ['Alex Analyst', 'Sam Staff', 'Riley Owner', 'Jordan Admin', 'Morgan Role Admin', 'Robin Setup Owner', 'Jamie Outside', 'Lee Viewer', 'Taylor Executive'].map(account),
  );
  const [company, other, personal] = await Promise.all([
    db.organisation.create({ data: { name: 'Synthetic company', slug: 'chat-company-' + tag } }),
    db.organisation.create({ data: { name: 'Other company', slug: 'chat-other-' + tag } }),
    db.organisation.create({ data: { name: 'Private workspace', slug: 'chat-personal-' + tag, isPersonal: true } }),
  ]);
  await Promise.all([
    membership(company, alex, 'CONTRIBUTOR', 'BUSINESS_ANALYST'), membership(company, sam, 'CONTRIBUTOR', 'STAFF'),
    membership(company, owner, 'OWNER'), membership(company, admin, 'ADMIN'), membership(company, executive, 'CONTRIBUTOR', 'CEO'),
    membership(company, roleAdmin, 'ROLE_ADMIN'), membership(company, setupOwner, 'OWNER', null, true),
    membership(company, viewer, 'VIEWER'), membership(other, outsider, 'ADMIN'), membership(other, alex, 'CONTRIBUTOR'),
    membership(personal, alex, 'OWNER'),
  ]);
  ok((await call(route, null, company)).status, 401, 'signed-out blocked');
  ok((await call(route, alex, personal)).status, 403, 'personal workspace blocked');
  for (const user of [roleAdmin, setupOwner, outsider]) ok((await call(route, user, company)).status, 403, 'restricted or unrelated accounts blocked');
  const people = (await call(route + '/people', alex, company)).data;
  ok(people.map(p => p.id).sort(), [sam, owner, admin, executive].map(p => p.user.id).sort(), 'only eligible internal teammates');
  for (const peer of [roleAdmin, setupOwner, outsider, viewer]) {
    ok((await call(route, alex, company, method('POST', send('hello', { peerId: peer.user.id })))).status, 404, 'recipient eligibility checked');
  }
  ok((await call(route, alex, company, method('POST', send('hello', { peerId: alex.user.id })))).status, 400, 'self-chat disallowed');
  ok((await call(route, viewer, company, method('POST', send('hello', { peerId: alex.user.id })))).status, 403, 'viewer cannot send');
  for (const field of ['contextId', 'attachment', 'mentionedUserIds', 'externalGuest']) {
    ok((await call(route, alex, company, method('POST', send('hello', { peerId: sam.user.id, [field]: 'not supported' })))).status, 400, 'unrequested sharing fields rejected');
  }
  const beforeNotifications = await db.notification.count();
  const beforeAudit = await db.auditLog.count();
  const marker = 'Synthetic confidential text ' + tag, input = send(marker, { peerId: sam.user.id });
  const created = await call(route, alex, company, method('POST', input));
  ok(created.status, 201, 'start private chat');
  const { chatId, message } = created.data;
  const chat = route + '/' + chatId;
  ok((await call(route, alex, company, method('POST', input))).data.message.id, message.id, 'send retry is idempotent');
  ok((await call(route, alex, company, method('POST', { ...input, body: 'different' }))).status, 409, 'send retry cannot overwrite message');
  for (const user of [owner, admin, viewer, executive]) {
    ok((await call(route, user, company)).data, [], 'outsider never listed including privileged roles');
    ok((await call(route + '?search=' + encodeURIComponent(marker), user, company)).data, [], 'private search cannot reveal matching text');
    for (const [path, args] of [
      [chat, ['GET']], [chat + '?before=' + message.id, ['GET']],
      [chat + '/messages', method('POST', send('Unselected'))],
      [chat + '/read', method('PATCH', { throughMessageId: message.id })],
      [chat + '/follow', method('PATCH', { following: false })],
    ]) ok((await call(path, user, company, args)).status, user === viewer && path.endsWith('/messages') ? 403 : 404, 'unselected account cannot access known chat');
  }
  ok((await call(chat, alex, other)).status, 404, 'participant cannot resolve a chat under another company');
  ok((await call(chat, outsider, other)).status, 404, 'other company admin cannot resolve a private chat');
  const opened = await call(chat, sam, company);
  ok(opened.cache, 'private, no-store', 'private responses explicitly not cacheable');
  ok(opened.data.messages.map(item => item.body), [marker], 'selected participant sees the message');
  ok(opened.data.chat.unread, true, 'private inbox indicates unread');
  ok((await call(route + '?search=' + encodeURIComponent(marker.toUpperCase()), sam, company)).data.map(item => item.id), [chatId], 'participant may search their own messages');
  ok((await call(chat + '/follow', sam, company, method('PATCH', { following: false }))).data.following, false, 'participant controls their own private inbox alerts');
  ok((await call(chat, alex, company)).data.chat.following, true, 'follow preferences are not shared');
  const reply = await call(chat + '/messages', alex, company, method('POST', send('Latest synthetic message')));
  ok(reply.status, 201, 'participant can reply');
  await call(chat + '/read', sam, company, method('PATCH', { throughMessageId: message.id }));
  ok((await call(chat, sam, company)).data.chat.unread, true, 'stale read cannot consume an unseen arrival');
  await call(chat + '/read', sam, company, method('PATCH', { throughMessageId: reply.data.message.id }));
  ok((await call(chat, sam, company)).data.chat.unread, false, 'current read clears the participant’s unread badge');
  const openingBack = await call(route, sam, company, method('POST', send('Reply from existing pair', { peerId: alex.user.id })));
  ok(openingBack.data.chatId, chatId, 'reverse initiation reaches the same two-person thread');
  const withAdmin = await call(route, sam, company, method('POST', send('Admin selected only here', { peerId: admin.user.id })));
  ok((await call(route + '/' + withAdmin.data.chatId, admin, company)).status, 200, 'an administrator can participate only when selected');
  ok((await call(chat + '?before=' + withAdmin.data.message.id, sam, company)).status, 404, 'cursor from another private chat cannot resolve');
  ok((await call('/conversations/' + chatId, sam, company)).status, 404, 'shared conversation route cannot resolve a private chat');
  ok(await resolveNotificationTarget(db, company.id, sam.user.id, 'PrivateChat', chatId), null, 'generic notification links cannot resolve private chats');
  ok(await db.notification.count(), beforeNotifications, 'no generic notification is created for any message');
  ok(await db.auditLog.count(), beforeAudit, 'no shared audit record contains private chat content or metadata');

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
    const first = await signIn(sam);
    const privateLink = first.getByRole('button', { name: 'Private chat', exact: true });
    await first.getByRole('heading', { name: 'My Work', exact: true, level: 1 }).waitFor();
    if (!await privateLink.isVisible()) await first.locator('#workspace-navigation').getByRole('button', { name: 'My Work', exact: true }).first().click();
    await privateLink.click();
    await first.getByRole('button', { name: /Alex Analyst/ }).click();
    await first.getByText(marker, { exact: true }).waitFor();
    await first.getByRole('textbox', { name: 'Private message', exact: true }).fill('Browser-only private reply');
    await first.getByRole('button', { name: 'Send private message' }).click();
    await first.getByText('Browser-only private reply', { exact: true }).waitFor();
    const second = await signIn(executive);
    await second.getByRole('button', { name: 'Private chat', exact: true }).click();
    await second.getByText('No private chats yet.', { exact: true }).waitFor();
    await second.getByLabel('Search your private chats').fill('Browser-only private reply');
    await second.getByRole('button', { name: 'Search', exact: true }).click();
    await second.getByText('No matching private chats.', { exact: true }).waitFor();
    checks += 2;
  }

  await db.membership.delete({ where: { organisationId_userId: { organisationId: company.id, userId: sam.user.id } } });
  ok((await call(chat, sam, company)).status, 403, 'membership removal ends access despite existing chat');
  ok((await call(chat + '/messages', alex, company, method('POST', send('No departed recipients')))).status, 404, 'remaining participant cannot send to departed recipient');
  const newcomer = await account('Casey New Teammate');
  await membership(company, newcomer, 'CONTRIBUTOR', 'STAFF');
  ok((await call(route, newcomer, company)).data, [], 'newly joined teammate sees no existing private history');
  ok((await call(chat, newcomer, company)).status, 404, 'newly joined teammate cannot resolve existing thread');
  ok((await call(chat, alex, company)).status, 200, 'remaining participant can still read their copy after removal');
  await membership(company, sam, 'CONTRIBUTOR', 'STAFF');
  ok((await call(chat, sam, company)).status, 200, 'restoring the same account restores its existing thread access');
  console.log(`PASS: ${checks} private chat authorization and behavior checks${webPort ? ', including browser checks' : ''}.`);
} finally {
  if (browser) await browser.close();
  if (web) web.kill('SIGTERM');
  await app.close();
}
