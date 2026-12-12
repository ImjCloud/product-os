// Uses a migrated disposable PostgreSQL database and the built Nest API.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';

const database = process.env.DATABASE_URL;
if (!database || !['localhost', '127.0.0.1'].includes(new URL(database).hostname)) {
  throw new Error('Use a disposable migrated local PostgreSQL database for document version checks.');
}

const require = createRequire(import.meta.url);
require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/database/prisma.service');
process.env.JWT_SECRET = randomBytes(48).toString('hex');

const app = await NestFactory.create(AppModule, { logger: false });
app.setGlobalPrefix('api');
await app.listen(0, '127.0.0.1');
const base = `${await app.getUrl()}/api`;
const prisma = app.get(PrismaService);
const suffix = randomUUID();
let checks = 0;
let org;
const users = [];

function check(condition, description) {
  assert.ok(condition, description);
  checks++;
}
async function call(path, { method = 'GET', body, token } = {}) {
  return fetch(base + path, {
    method, signal: AbortSignal.timeout(15000),
    headers: {
      ...(token ? { Authorization: `Bearer ${token}`, 'X-Organisation-Id': org.id } : {}),
      ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
}
async function register(name, businessRole) {
  const response = await call('/auth/register', { method: 'POST', body: {
    email: `doc-${name.toLowerCase()}-${suffix}@example.test`,
    name, password: randomBytes(24).toString('hex'),
  } });
  assert.equal(response.status, 201);
  const account = await response.json();
  users.push(account.user.id);
  await prisma.membership.create({ data: {
    organisationId: org.id, userId: account.user.id, role: 'CONTRIBUTOR', businessRole,
  } });
  return account;
}
function file(version, first = false) {
  const form = new FormData();
  form.append('file', new Blob([`%PDF-1.7\nSynthetic document ${version}\n`], { type: 'application/pdf' }), `agreement-${version}.pdf`);
  if (first) { form.append('title', 'Signed NDA'); form.append('documentType', 'NDA'); }
  return form;
}

try {
  org = await prisma.organisation.create({ data: { name: 'Document version verification', slug: `docs-${suffix}` } });
  const ba = await register('Analyst', 'BUSINESS_ANALYST');
  const executive = await register('Executive', 'EXECUTIVE');
  const manager = await register('Manager', 'PROJECT_MANAGER');
  const staff = await register('Staff', 'STAFF');
  const project = await prisma.product.create({ data: {
    organisationId: org.id, name: 'Signed project documents', projectManagerId: manager.user.id,
  } });
  const otherProject = await prisma.product.create({ data: { organisationId: org.id, name: 'Different project' } });
  const path = `/products/${project.id}/documents`;
  const upload = (entry, token, form) => call(entry, { method: 'POST', body: form, token });
  const start = await upload(path + '/upload', ba.accessToken, file('original', true));
  check(start.status === 201, 'Initial BA document upload succeeds');
  const v1 = await start.json();
  const historyPath = `${path}/${v1.id}/versions`;
  check(v1.version === 1 && v1.fileName === 'agreement-original.pdf', 'The first copy is version one');

  const simultaneous = await Promise.all([
    upload(historyPath, ba.accessToken, file('alpha')),
    upload(historyPath, executive.accessToken, file('beta')),
  ]);
  check(simultaneous.every(response => response.status === 201), 'Concurrent distinct uploads both succeed');
  const next = await Promise.all(simultaneous.map(response => response.json()));
  assert.deepEqual(next.map(row => row.version).sort(), [2, 3]);
  checks++;

  const history = await (await call(historyPath, { token: manager.accessToken })).json();
  check(history.map(row => row.version).join() === '3,2,1', 'Assigned manager sees exactly the append-only history');
  check(history.some(row => row.uploadedByName === 'Executive') && history.some(row => row.uploadedByName === 'Analyst'), 'Uploader names are attributed per copy');
  const list = await (await call(path, { token: ba.accessToken })).json();
  check(list.length === 1 && list[0].id === v1.id && list[0].versionId === history[0].id && list[0].version === 3, 'Listing uses the stable root and only its latest metadata');
  check(list[0].canUploadVersion === true, 'BA can upload revisions');
  check((await (await call(path, { token: manager.accessToken })).json())[0].canUploadVersion === false, 'Assigned manager does not see revision controls');

  for (const row of history) {
    const download = await call(`${path}/${row.id}/download`, { token: manager.accessToken });
    check(download.status === 200 && download.headers.get('content-disposition')?.startsWith('attachment;'), 'All copies download as attachments');
    check((await download.text()) === `%PDF-1.7\nSynthetic document ${row.fileName.slice('agreement-'.length, -'.pdf'.length)}\n`, 'Each immutable copy still returns its own file bytes');
  }
  check((await upload(historyPath, manager.accessToken, file('manager-append'))).status === 403, 'Assigned manager cannot append a version');
  check((await call(historyPath, { token: staff.accessToken })).status === 403, 'Staff cannot read prior versions');
  check((await call(`${path}/${history[0].id}/download`, { token: staff.accessToken })).status === 403, 'Staff cannot download current versions');
  check((await call(`/products/${otherProject.id}/documents/${v1.id}/versions`, { token: ba.accessToken })).status === 404, 'History cannot cross between projects');
  check((await upload(historyPath, ba.accessToken, file('original'))).status === 409, 'Prior copies still participate in the duplicate guard');
  check(await prisma.auditLog.count({ where: { organisationId: org.id, entityType: 'ProjectDocument', entityId: v1.id, action: 'VERSION_UPLOADED' } }) === 2, 'Both version audits use the stable root');
  await prisma.product.update({ where: { id: project.id }, data: { archivedAt: new Date() } });
  check((await upload(historyPath, ba.accessToken, file('archived-append'))).status === 400, 'Archived project rejects appended copies');
  check((await call(historyPath, { token: ba.accessToken })).status === 200, 'Archived project retains readable history');

  console.log(`PASS: ${checks} project document version integration checks.`);
} finally {
  if (org) await prisma.organisation.delete({ where: { id: org.id } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await app.close();
}
