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
const ExcelJS = req('exceljs');
process.env.JWT_SECRET = randomBytes(48).toString('hex');
const apiPort = +(process.env.PRIVATE_OPPORTUNITY_API_PORT || 4494), webPort = +process.env.PRIVATE_OPPORTUNITY_WEB_PORT;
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

const route = '/private-opportunities';
const title = 'Synthetic private opportunity ' + tag;
async function makeBook(opportunities, feedback) {
  const book = new ExcelJS.Workbook();
  const opp = book.addWorksheet('Opportunities'), notes = book.addWorksheet('Feedback');
  opp.addRow(['Reference', 'Title', 'Client', 'Notes']); opp.addRows(opportunities);
  notes.addRow(['Opportunity reference', 'Feedback reference', 'Feedback']); notes.addRows(feedback);
  return await book.xlsx.writeBuffer();
}
async function upload(user, org, workbook, preview = false) {
  const form = new FormData();
  form.append('file', new Blob([workbook]), 'opportunities.xlsx');
  const response = await fetch(base + route + '/import' + (preview ? '/preview' : ''), {
    method: 'POST', body: form, headers: { Authorization: 'Bearer ' + user.accessToken, 'X-Organisation-Id': org.id },
  });
  return { status: response.status, data: await response.json() };
}

try {
  const [ba, analyst, ceo, staff, admin, outsider, blocked, manager] = await Promise.all(
    ['Taylor Analyst', 'Casey Analyst', 'Robin Executive', 'Jamie Staff', 'Lee Admin', 'Morgan Other', 'Riley Role Admin', 'Sam Manager'].map(account),
  );
  const [company, other] = await Promise.all([
    db.organisation.create({ data: { name: 'Private opportunity fictional pilot', slug: 'private-opp-' + tag } }),
    db.organisation.create({ data: { name: 'Other company', slug: 'private-opp-other-' + tag } }),
  ]);
  const [baMember, analystMember, ceoMember, staffMember, , otherMember, blockedMember, managerMember] = await Promise.all([
    membership(company, ba, 'CONTRIBUTOR', 'BUSINESS_ANALYST'), membership(company, analyst, 'CONTRIBUTOR', 'BUSINESS_ANALYST'),
    membership(company, ceo, 'CONTRIBUTOR', 'CEO'), membership(company, staff, 'CONTRIBUTOR', 'STAFF'), membership(company, admin, 'ADMIN'),
    membership(other, outsider, 'CONTRIBUTOR', 'BUSINESS_ANALYST'), membership(company, blocked, 'ROLE_ADMIN'),
    membership(company, manager, 'PRODUCT_MANAGER', 'PROJECT_MANAGER'),
  ]);
  const initial = await makeBook([['opp-001', title, 'Synthetic client', 'Fictional notes']], [['OPP-001', 'FB-001', 'Original feedback']]);
  ok((await call(route, null, company)).status, 401, 'requires sign-in');
  ok((await call(route, blocked, company)).status, 403, 'role administrators cannot open operational records');
  ok((await upload(ceo, company, initial)).status, 403, 'executive does not own private BA capture');
  const preview = await upload(ba, company, initial, true);
  ok(preview.status, 201, JSON.stringify(preview.data));
  ok(preview.data.issues, [], 'workbook preview accepted');
  ok((await call(route, ba, company)).data.rows, [], 'preview writes nothing');
  const imported = await upload(ba, company, initial);
  ok(imported.status, 201, JSON.stringify(imported.data));
  ok(imported.data, { opportunities: 1, feedback: 1 }, 'import linked one feedback row');
  const opportunities = (await call(route, ba, company)).data.rows;
  ok(opportunities.length, 1, 'owner sees imported opportunity');
  const record = route + '/' + opportunities[0].id;
  const statusRoute = route + '/shared-status';
  const emptyStatus = await call(statusRoute, manager, company);
  ok(emptyStatus.data, { available: false }, 'a manager with no grants has no shared destination');
  ok(emptyStatus.cache, 'private, no-store', 'availability is not cached');
  ok((await call(statusRoute, manager, other)).status, 403, 'manager cannot inspect a different workspace indicator');
  ok((await call(record + '/viewers', ba, company, method('PATCH', { viewers: [managerMember.id] }))).status, 200, 'BA can share explicitly with manager');
  ok((await call(statusRoute, manager, company)).data, { available: true }, 'named grant enables availability');
  ok((await call(record + '/viewers', ba, company, method('PATCH', { viewers: [] }))).status, 200, 'BA can remove manager access');
  ok((await call(statusRoute, manager, company)).data, { available: false }, 'revocation removes availability');
  for (const viewer of [analyst, ceo, staff, admin]) {
    ok((await call(route + '?search=' + encodeURIComponent(title), viewer, company)).data.rows, [], 'unselected member search returns nothing');
    ok((await call(record, viewer, company)).status, 404, 'unselected member detail unavailable');
  }
  ok((await call(record, outsider, other)).status, 404, 'private record isolated by workspace');
  ok((await call(record, outsider, company)).status, 403, 'header cannot grant company access');
  for (const viewers of [[otherMember.id], [blockedMember.id]]) {
    ok((await call(record + '/viewers', ba, company, method('PATCH', { viewers }))).status, 400, 'ineligible grants rejected');
  }
  ok((await call(record + '/viewers', ba, company, method('PATCH', { viewers: [ceoMember.id, staffMember.id] }))).status, 200, 'owner shares explicitly');
  const opened = await call(record, ceo, company);
  ok(opened.cache, 'private, no-store', 'confidential responses not cached');
  ok(opened.data.feedback[0].text, 'Original feedback', 'explicit recipient sees feedback');
  ok(opened.data.viewers, undefined, 'readers do not receive sharing list');
  ok((await call(record, staff, company)).data.title, title, 'second chosen reader sees same opportunity');
  ok((await call(record + '/viewers', analyst, company, method('PATCH', { viewers: [analystMember.id] }))).status, 404, 'another BA cannot grant access');
  ok((await call(record + '/feedback/' + opened.data.feedback[0].id, ceo, company, method('PATCH', { text: 'Unexpected write' }))).status, 403, 'named executive cannot edit');
  ok((await call('/executive/client-directory', ceo, company)).status, 200, 'ordinary executive pipeline available');
  ok(await db.clientOpportunity.count({ where: { name: title } }), 0, 'no executive opportunity created');
  const followup = await makeBook([], [['opp-001', 'fb-001', 'Updated workbook feedback'], ['opp-001', 'fb-002', 'Another workbook note']]);
  ok((await upload(ba, company, followup, true)).data.sharedUpdates, 1, 'preview discloses ongoing viewer access');
  for (let n = 0; n < 2; n++) ok((await upload(ba, company, followup)).status, 201, 'reimport updates by reference');
  let notes = (await call(record, ba, company)).data.feedback;
  ok(notes.map(note => note.text).sort(), ['Another workbook note', 'Updated workbook feedback'], 'no duplicates after reimport');
  ok(notes.find(item => item.reference === 'FB-001').id, opened.data.feedback[0].id, 'feedback update preserves identity');
  const note = (await call(record + '/feedback', ba, company, method('POST', { text: 'Manual follow-up' }))).data;
  ok((await call(record + '/feedback/' + note.id, ba, company, method('PATCH', { text: 'Edited manual follow-up' }))).status, 200, 'feedback can be edited manually');
  const invalid = await makeBook([['OPP-002', 'Must not be saved']], [['MISSING', 'FB-001', 'No parent opportunity']]);
  ok((await upload(ba, company, invalid, true)).data.issues.length, 1, 'unlinked feedback shown in preview');
  ok((await upload(ba, company, invalid)).status, 400, 'invalid batch rejected');
  ok((await call(route, ba, company)).data.rows.length, 1, 'invalid import is all-or-nothing');
  ok((await upload(analyst, company, followup)).status, 400, 'another analyst cannot bulk edit an opportunity they do not own');
  ok((await call(record + '/viewers', ba, company, method('PATCH', { viewers: [ceoMember.id] }))).status, 200, 'owner removes staff');
  ok((await call(record, staff, company)).status, 404, 'revoked reader loses access');
  await db.membership.delete({ where: { id: ceoMember.id } });
  await membership(company, ceo, 'CONTRIBUTOR', 'CEO');
  ok((await call(record, ceo, company)).status, 404, 'rejoining user must be explicitly shared with again');
  ok(await db.privateOpportunity.count({ where: { ownerUserId: ba.user.id } }), 1, 'original belongs to BA');
  await db.membership.delete({ where: { id: baMember.id } });
  ok((await call(record, ba, company)).status, 403, 'departed BA cannot read their old notes');
  ok(await db.privateOpportunity.count({ where: { ownerUserId: ba.user.id } }), 1, 'leaving does not erase the BA notes');
  await membership(company, ba, 'CONTRIBUTOR', 'BUSINESS_ANALYST');
  ok((await call(record, ba, company)).status, 200, 'the original BA can resume work on return');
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

    const managerPage = await signIn(manager);
    await managerPage.getByRole('heading', { name: 'Overview', exact: true, level: 1 }).waitFor();
    const managerNav = managerPage.locator('#workspace-navigation');
    await managerNav.getByRole('button', { name: 'My Work', exact: true }).first().click();
    const managerLink = managerNav.getByRole('button', { name: 'Shared opportunities', exact: true });
    ok(await managerLink.count(), 0, 'manager menu is hidden without a share');

    const baPage = await signIn(ba);
    const privateLink = baPage.getByRole('button', { name: 'Private opportunities', exact: true });
    await baPage.getByRole('heading', { name: 'Overview', exact: true, level: 1 }).waitFor();
    if (!await privateLink.isVisible()) await baPage.locator('#workspace-navigation').getByRole('button', { name: 'My Work', exact: true }).first().click();
    await privateLink.click();
    await baPage.getByRole('button', { name: new RegExp(title) }).click();
    await baPage.getByText('Edited manual follow-up', { exact: true }).waitFor();
    await baPage.getByRole('button', { name: /Manage access/ }).click();
    await baPage.getByRole('checkbox', { name: /Robin Executive/ }).check();
    await baPage.getByRole('checkbox', { name: /Sam Manager/ }).check();
    await baPage.getByRole('button', { name: 'Save access', exact: true }).click();
    await baPage.getByText('Access updated. Nothing was added to the executive pipeline.', { exact: true }).waitFor();
    await managerPage.bringToFront();
    await managerPage.evaluate(() => window.dispatchEvent(new Event('focus')));
    await managerLink.click();
    await managerPage.getByRole('button', { name: new RegExp(title) }).click();
    await managerPage.getByText('Edited manual follow-up', { exact: true }).waitFor();
    ok(await managerPage.getByRole('button', { name: /Manage access|Edit opportunity|Add feedback/ }).count(), 0, 'manager is a reader, not an owner');
    await baPage.getByRole('button', { name: /Manage access/ }).click();
    await baPage.getByRole('checkbox', { name: /Sam Manager/ }).uncheck();
    await baPage.getByRole('button', { name: 'Save access', exact: true }).click();
    await baPage.getByRole('dialog').waitFor({ state: 'hidden' });
    await managerPage.bringToFront();
    await managerPage.evaluate(() => window.dispatchEvent(new Event('focus')));
    await managerPage.getByRole('heading', { name: 'My Work', exact: true, level: 1 }).waitFor();
    ok(await managerLink.count(), 0, 'removing access hides the destination');
    ok(await managerPage.getByText('Edited manual follow-up', { exact: true }).count(), 0, 'revocation closes expired detail in the manager browser');
    const ceoPage = await signIn(ceo);
    await ceoPage.getByRole('button', { name: 'Shared opportunities', exact: true }).click();
    await ceoPage.getByRole('button', { name: new RegExp(title) }).click();
    await ceoPage.getByText('Edited manual follow-up', { exact: true }).waitFor();
    ok(await ceoPage.getByRole('button', { name: /Manage access|Edit opportunity|Add feedback/ }).count(), 0, 'shared reader cannot edit or reshare in browser');
    await baPage.getByRole('button', { name: 'Back to opportunities' }).click();
    await baPage.getByRole('button', { name: 'Import Excel', exact: true }).click();
    await baPage.getByLabel('Excel workbook').setInputFiles({ name: 'pilot.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.from(await makeBook([['OPP-WEB', 'Browser import opportunity']], [['OPP-WEB', 'FB-WEB', 'Browser feedback note']])) });
    await baPage.getByRole('button', { name: 'Preview import' }).click();
    await baPage.getByText('1 opportunity rows · 1 feedback rows', { exact: true }).waitFor();
    await baPage.getByRole('button', { name: 'Confirm import' }).click();
    await baPage.getByRole('button', { name: /Browser import opportunity/ }).click();
    await baPage.getByText('Browser feedback note', { exact: true }).waitFor();
    checks += 3;
  }
  console.log('PASS ' + checks + ' private opportunity checks' + (webPort ? ' including browser' : ''));
} finally {
  if (browser) await browser.close();
  if (web) web.kill('SIGTERM');
  await app.close();
}
