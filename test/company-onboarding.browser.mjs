import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const database = process.env.DATABASE_URL;
if (!database || !['127.0.0.1','localhost'].includes(new URL(database).hostname)) throw new Error('Use a disposable local PostgreSQL database.');
const require = createRequire(import.meta.url);
require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/database/prisma.service');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');
process.env.JWT_SECRET = randomBytes(48).toString('hex');
const app = await NestFactory.create(AppModule, { logger: false });
app.setGlobalPrefix('api');
app.enableCors({origin: 'http://localhost:3002'});
await app.listen(3000, '127.0.0.1');
const prisma = app.get(PrismaService);
const base = 'http://localhost:3002';
const webPath = resolve('apps/web');
const web = spawn(process.execPath, ['node_modules/next/dist/bin/next','start','-p','3002','--hostname','127.0.0.1'], { cwd: webPath, stdio: 'ignore' });
const tag = randomBytes(4).toString('hex');
const pass = randomBytes(18).toString('hex');
const credentials = who => ({ email: `${who}-${tag}@example.test`, password: pass, name: `Sample ${who}` });
let browser;
let tests = 0;
const check = (condition, label) => { assert.ok(condition, label); tests++; };
async function request(path, method = 'GET', body, accessToken, organisationId) {
  const response = await fetch('http://localhost:3000/api' + path, { method, headers: {
    ...(accessToken ? { Authorization: 'Bearer ' + accessToken } : {}), ...(organisationId ? { 'X-Organisation-Id': organisationId } : {}), 'Content-Type': 'application/json',
  }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
async function open(path) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(base + path);
  return page;
}
async function signIn(page, who) {
  const cred = credentials(who);
  await page.getByLabel('Work email', {exact:true}).fill(cred.email);
  await page.getByLabel('Password', {exact:true}).fill(cred.password);
  await page.getByRole('button', { name:'Sign in', exact:true }).click();
}

async function homeSignIn(who, path='/') {
  const cred = credentials(who);
  const page = await open(path);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.getByLabel('Email address',{exact:true}).fill(cred.email);
  await page.getByLabel('Password',{exact:true}).fill(cred.password);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  return page;
}

try {
  const options = { args:['--no-sandbox','--disable-dev-shm-usage'] };
  if (process.env.CHROMIUM_PACKAGE_PATH) {
    const { default: binary } = await import(pathToFileURL(process.env.CHROMIUM_PACKAGE_PATH).href);
    options.executablePath = await binary.executablePath();
    options.args = [...new Set([...options.args,...binary.args])].filter(flag=>!['--disable-web-security','--allow-running-insecure-content'].includes(flag));
  } else if(process.env.CHROMIUM_EXECUTABLE) options.executablePath = process.env.CHROMIUM_EXECUTABLE;
  browser = await chromium.launch(options);
  for (let n = 0; n < 120; n++) {
    if (web.exitCode !== null) throw new Error('Web server failed to start.');
    if (await fetch(base).then(r=>r.ok).catch(()=>false)) break;
    await sleep(250);
  }
  const owner = (await request('/auth/register','POST',credentials('owner'))).data;
  const staff = (await request('/auth/register','POST',credentials('staff'))).data;
  const personalUser = (await request('/auth/register','POST',credentials('personal'))).data;
  process.env.COMPANY_SETUP_OWNER_IDS = owner.user.id;
  const blocked = await request('/organisations','POST',{kind:'company',name:'Unapproved ' + tag},staff.accessToken);
  check(blocked.status===403,'Ordinary account does not provision a company.');
  const personal = (await request('/organisations','POST',{kind:'personal',name:'Personal '+tag},personalUser.accessToken)).data.organisation;
  check(personal.isPersonal===true,'Personal account can create a private workspace.');
  check((await request(`/organisations/${personal.id}/join-link`,'POST',undefined,personalUser.accessToken)).status===403,'Private personal workspace cannot distribute a company link.');

  // A setup invitation grants exactly one new company, not a role in the issuer's company.
  process.env.COMPANY_SETUP_INVITER_IDS = owner.user.id;
  const newOwner = (await request('/auth/register','POST',credentials('invited-owner'))).data;
  const inviteRoute = '/organisations/company-setup-invites';
  const recipient = credentials('invited-owner').email;
  const createCompany = (name, setupInvite, token) => request('/organisations','POST',{kind:'company',name,setupInvite},token);
  check((await request(inviteRoute,'POST',{email:recipient,recipientConfirmed:true},staff.accessToken)).status===403,'Ordinary users cannot issue company setup links.');
  check((await request(inviteRoute,'POST',{email:recipient},owner.accessToken)).status===400,'The issuer must confirm the recipient and their work email.');
  const issuer = await open('/company-setup');
  await signIn(issuer,'owner');
  await issuer.getByText('Invite a new company owner',{exact:true}).click();
  await issuer.getByLabel('New owner’s email').fill(recipient.toUpperCase());
  await issuer.getByRole('checkbox',{name:'I verified this email address and the recipient’s authority.'}).check();
  await issuer.getByRole('button',{name:'Generate company setup link'}).click();
  const setupInput = issuer.getByLabel('Company setup link',{exact:true});
  await setupInput.waitFor();
  const setupUrl = new URL(await setupInput.inputValue());
  const code = new URLSearchParams(setupUrl.hash.slice(1)).get('setup');
  check(setupUrl.pathname==='/company-setup' && !setupUrl.search && code?.length===43,'Bearer code is in the URL fragment, not the request URL.');
  const captured = await prisma.companySetupInvite.findFirstOrThrow({where:{email:recipient,recipientConfirmed:true}});
  check(captured.tokenHash!==code && captured.tokenHash.length===64 && !captured.usedAt,'Only the code digest is stored.');
  check((await createCompany('Wrong owner '+tag,code,staff.accessToken)).status===403,'Wrong account is rejected and cannot consume the invite.');
  const invitedPage = await open(setupUrl.pathname+setupUrl.hash);
  await signIn(invitedPage,'invited-owner');
  await invitedPage.getByLabel('Company name').fill('Invited company '+tag);
  await invitedPage.getByRole('button',{name:'Create company workspace'}).click();
  await invitedPage.getByRole('heading',{name:'Organisation & team',exact:true,level:1}).waitFor();
  const invitedId = new URL(invitedPage.url()).searchParams.get('workspace');
  const membership = await prisma.membership.findUniqueOrThrow({where:{organisationId_userId:{organisationId:invitedId,userId:newOwner.user.id}}});
  check(membership.role==='OWNER' && membership.companySetupOnly,'Invite creates a separate company with the normal owner role.');
  check((await createCompany('Replay '+tag,code,newOwner.accessToken)).status===403,'Reusing the same link is denied.');
  check((await request(inviteRoute,'POST',{email:recipient,recipientConfirmed:true},newOwner.accessToken)).status===403,'An invited owner does not become an operator.');
  const second = await request(inviteRoute,'POST',{email:recipient,recipientConfirmed:true},owner.accessToken);
  const racing = await Promise.all(['A','B'].map(x=>createCompany('Invite race '+x+' '+tag,second.data.token,newOwner.accessToken)));
  check(racing.map(x=>x.status).sort().join(',')==='201,403','Two concurrent redemptions create at most one company.');
  const expired = await request(inviteRoute,'POST',{email:recipient,recipientConfirmed:true},owner.accessToken);
  const storedExpired = await prisma.companySetupInvite.findFirstOrThrow({where:{email:recipient,usedAt:null}});
  await prisma.companySetupInvite.update({where:{tokenHash:storedExpired.tokenHash},data:{expiresAt:new Date(0)}});
  check((await createCompany('Expired '+tag,expired.data.token,newOwner.accessToken)).status===403,'An expired invitation cannot be used.');
  await issuer.context().close();
  await invitedPage.context().close();

  const ownerPage = await open('/company-setup');
  await signIn(ownerPage,'owner');
  await ownerPage.getByLabel('Company name').fill('Acme Pilot '+tag);
  await ownerPage.getByRole('button',{name:'Create company workspace'}).click();
  await ownerPage.getByRole('heading',{name:'Organisation & team',exact:true,level:1}).waitFor();
  check(await ownerPage.locator('#workspace-navigation').count()===0,'Company setup owner has no product navigation.');
  check(await ownerPage.getByLabel('Workspace',{exact:true}).count()===0,'Company setup owner has no workspace switcher.');
  await ownerPage.getByRole('heading',{name:'Team members (1)',exact:true}).waitFor();
  const invitation = ownerPage.getByRole('region',{name:'Company join link and requests'});
  const companyDetails = ownerPage.getByRole('heading',{name:'Organisation details',exact:true});
  await ownerPage.setViewportSize({width:1320,height:960});
  const inviteDesktop = await invitation.boundingBox(), detailsDesktop = await companyDetails.boundingBox();
  check(inviteDesktop.x < detailsDesktop.x,'Desktop setup puts invitations before company details.');
  if(process.env.OWNER_VISUAL_DIR) await ownerPage.screenshot({path:process.env.OWNER_VISUAL_DIR+'/Company-Owner-Desktop.png',fullPage:true});
  await ownerPage.setViewportSize({width:390,height:844});
  const inviteMobile = await invitation.boundingBox(), detailsMobile = await companyDetails.boundingBox();
  check(inviteMobile.y + inviteMobile.height <= detailsMobile.y && await ownerPage.evaluate(()=>document.documentElement.scrollWidth===window.innerWidth),'Mobile setup stacks without sideways page overflow.');
  if(process.env.OWNER_VISUAL_DIR) await ownerPage.screenshot({path:process.env.OWNER_VISUAL_DIR+'/Company-Owner-Mobile.png',fullPage:true});
  await ownerPage.setViewportSize({width:1320,height:960});

  await ownerPage.getByRole('button',{name:'Edit organisation name'}).click();
  await ownerPage.getByLabel('Organisation name',{exact:true}).fill('Acme Pilot '+tag+' Updated');
  await ownerPage.getByRole('button',{name:'Save name'}).click();
  await ownerPage.getByText('Organisation name updated.',{exact:true}).waitFor();
  await ownerPage.reload();
  await ownerPage.getByRole('heading',{name:'Organisation & team',exact:true,level:1}).waitFor();
  check(await ownerPage.getByText('Acme Pilot '+tag+' Updated',{exact:true}).isVisible(),'Rename persists and setup screen opens again on reload.');
  await ownerPage.getByRole('button',{name:'Generate join link'}).click();
  const linkInput = ownerPage.getByLabel('Company join link',{exact:true});
  await linkInput.waitFor();
  const link = new URL(await linkInput.inputValue());
  check(link.origin===base&&link.pathname.startsWith('/join/'),'Company owner receives a company-specific join link.');
  const companyId = new URL(ownerPage.url()).searchParams.get('workspace');
  check((await request('/products','GET',undefined,owner.accessToken,companyId)).status===403,'Company owner has no product access.');
  check((await request('/organisations/'+companyId+'/portfolio-overview','GET',undefined,owner.accessToken)).status===403,'Company owner has no portfolio access.');
  check((await request('/organisations/'+companyId+'/members','GET',undefined,owner.accessToken,companyId)).status===200,'Company owner retains team access.');
  check((await request('/organisations/'+companyId+'/members/'+owner.user.id+'/business-role','PATCH',{businessRole:'CEO'},owner.accessToken,companyId)).status===403,'Company owner cannot assign themselves an executive job.');
  const joinToken = link.pathname.split('/').at(-1);
  const personalJoin = await request('/company-join/request','POST',{token:joinToken},personalUser.accessToken);
  check(personalJoin.status===403&&personalJoin.data.message.includes('different work email'),'A personal workspace email cannot start a company join.');
  const personalJoinPage = await open(link.pathname);
  await signIn(personalJoinPage,'personal');
  await personalJoinPage.getByRole('button',{name:'Request to join'}).click();
  await personalJoinPage.getByRole('alert').getByText(/Use a different work email/).waitFor();
  check(await prisma.organisationJoinRequest.count({where:{organisationId:companyId,userId:personalUser.user.id}})===0,'No pending request is created for a personal workspace account.');

  const stored = await prisma.organisation.findUniqueOrThrow({where:{id:companyId},select:{joinTokenHash:true}});
  check(stored.joinTokenHash.length===64&&stored.joinTokenHash!==joinToken,'Join credential is stored only as a digest.');

  console.log('Company owner and restricted personal setup verified.');
  const ceoPage = await open(link.pathname);
  await ceoPage.addInitScript(() => {
    const check = () => { if(document.querySelector('#workspace-navigation')) sessionStorage.setItem('company-walkthrough-generic-shell', 'shown'); };
    new MutationObserver(check).observe(document, { childList: true, subtree: true });
  });
  await ceoPage.getByRole('heading',{name:'Acme Pilot '+tag+' Updated'}).waitFor();
  await ceoPage.getByRole('button',{name:'I need an account'}).click();
  const exec = credentials('executive');
  await ceoPage.getByLabel('Full name').fill(exec.name);
  await ceoPage.getByLabel('Work email').fill(exec.email);
  await ceoPage.getByLabel('Password',{exact:true}).fill(exec.password);
  await ceoPage.getByRole('button',{name:'Create account',exact:true}).click();
  await ceoPage.getByRole('button',{name:'Request to join'}).click();
  await ceoPage.getByRole('heading',{name:'Waiting for your role'}).waitFor();
  check(await ceoPage.locator('#workspace-navigation').count()===0,'The pending CEO does not see the personal or staff workspace.');
  const pendingExec = await prisma.user.findUniqueOrThrow({where:{email:exec.email},select:{id:true}});
  check(await prisma.membership.count({where:{organisationId:companyId,userId:pendingExec.id}})===0,'Pending status does not grant company membership.');
  await ceoPage.reload();
  await ceoPage.getByRole('heading',{name:'Waiting for your role'}).waitFor();

  const staffPage = await open(link.pathname);
  await signIn(staffPage,'staff');
  await staffPage.getByRole('button',{name:'Request to join'}).click();
  await staffPage.getByRole('heading',{name:'Waiting for your role'}).waitFor();
  await request('/company-join/request','POST',{token:joinToken},staff.accessToken);
  const pendingStaffHome = await homeSignIn('staff');
  await pendingStaffHome.getByRole('heading',{name:'Waiting for your role',exact:true}).waitFor();
  check(await pendingStaffHome.getByRole('heading',{name:'Acme Pilot '+tag+' Updated',exact:true}).isVisible(), 'Normal sign-in identifies the company while the work account is pending.');
  check(await pendingStaffHome.locator('#workspace-navigation').count()===0, 'Pending normal sign-in opens no operational navigation.');
  const stillPersonal = await homeSignIn('personal');
  await stillPersonal.locator('#workspace-navigation').waitFor();
  check((await stillPersonal.getByLabel('Workspace',{exact:true}).inputValue())===personal.id, 'Normal sign-in still opens the personal workspace for the rejected personal email.');
  check((await request('/organisations','POST',{kind:'personal',name:'Blocked '+tag},staff.accessToken)).status===403,'A pending company email cannot create a personal workspace.');
  const duplicate = await request('/auth/register','POST',{...credentials('staff'),email:credentials('staff').email.toUpperCase()});
  check(duplicate.status===409,'A join account cannot be registered again under different email capitalisation.');

  check(await prisma.notification.count({where:{organisationId:companyId,userId:owner.user.id,type:'COMPANY_JOIN_REQUEST'}})===2,'The owner gets one in-app alert per distinct request.');

  console.log('Both join requests are pending and the owner has exactly two in-app notices.');
  await ownerPage.getByRole('button',{name:'Refresh requests'}).click();
  await ownerPage.getByRole('heading',{name:'Requests awaiting approval (2)',exact:true}).waitFor();
  for (const [email, job] of [[exec.email,'CEO'],[credentials('staff').email,'STAFF']]) {
    const row = ownerPage.getByRole('form',{name:'Join request from '+email,exact:true});
    await row.getByRole('combobox').selectOption(job);
    await row.getByRole('checkbox').check();
    await row.getByRole('button',{name:'Approve and assign'}).click();
    await row.waitFor({state:'detached'});
  }
  for (const p of [ceoPage, staffPage]) {
    const refresh = p.getByRole('button',{name:'Check my status'});
    if (await refresh.isVisible()) await refresh.click();
  }
  await ceoPage.getByRole('heading',{name:'Executive dashboard',exact:true,level:1}).waitFor();
  check(await ceoPage.locator('#workspace-navigation').count()===0,'An approved CEO opens the dedicated executive screen directly.');
  check(await ceoPage.evaluate(() => !sessionStorage.getItem('company-walkthrough-generic-shell')), 'No generic workspace flashed before the executive page.');
  await staffPage.getByRole('heading',{name:'My Work',exact:true,level:1}).waitFor();
  const approvedStaffHome = await homeSignIn('staff');
  await approvedStaffHome.getByRole('heading',{name:'My Work',exact:true,level:1}).waitFor();
  await approvedStaffHome.getByText('Company access approved',{exact:true}).waitFor();
  check(await approvedStaffHome.getByText(/assigned you the Staff role/).isVisible(),'Normal sign-in opens staff work and displays the assigned-role notice.');
  await approvedStaffHome.getByRole('button',{name:'Dismiss approval notice'}).click();
  await approvedStaffHome.getByText('Company access approved',{exact:true}).waitFor({state:'detached'});
  await approvedStaffHome.reload();
  await approvedStaffHome.getByRole('heading',{name:'My Work',exact:true,level:1}).waitFor();
  check(await approvedStaffHome.getByText('Company access approved',{exact:true}).count()===0,'The dismissed approval notice stays read.');
  const approvedCeoHome = await homeSignIn('executive');
  await approvedCeoHome.getByRole('heading',{name:'Executive dashboard',exact:true,level:1}).waitFor();
  check(await approvedCeoHome.getByText(/assigned you the CEO role/).isVisible(),'Normal sign-in opens the executive dashboard with its private role notice.');
  check(await prisma.notification.count({where:{organisationId:companyId,type:'COMPANY_JOIN_APPROVED'}})===2,'Each approved teammate receives one in-app notification.');
  check(await approvedStaffHome.getByRole('heading',{name:'No tasks assigned yet',exact:true}).isVisible(),'Staff see an assigned-work empty state.');
  check(await approvedStaffHome.getByRole('region',{name:'Staff welcome',exact:true}).getByRole('heading',{name:'Welcome, Sample staff',exact:true}).isVisible(),'Staff see their name and role after dismissing the approval notice.');
  check(await approvedStaffHome.getByRole('button',{name:/New project|Create project/}).count()===0,'Staff are not prompted to create a project.');
  check((await request('/products','POST',{name:'Not for staff'},staff.accessToken,companyId)).status===403,'Staff cannot create projects by calling the project service.');
  const passwordHash = (await prisma.user.findUniqueOrThrow({where:{id:staff.user.id},select:{passwordHash:true}})).passwordHash;
  for(const [sample, role, label] of [['analyst','BUSINESS_ANALYST','Business Analyst'],['manager','PROJECT_MANAGER','Project Manager']]){
    const details=credentials(sample);
    const member=await prisma.user.create({data:{email:details.email,name:details.name,passwordHash}});
    await prisma.membership.create({data:{organisationId:companyId,userId:member.id,role:'CONTRIBUTOR',businessRole:role}});
    const rolePage=await homeSignIn(sample);
    await rolePage.getByRole('region',{name:label+' welcome',exact:true}).getByRole('heading',{name:'Welcome, '+details.name,exact:true}).waitFor();
    if(role==='PROJECT_MANAGER'){
      check(await rolePage.getByRole('heading',{name:'No projects to manage yet',exact:true}).isVisible(),'Manager sees a management-specific empty state.');
    } else {
      check(await rolePage.getByRole('heading',{name:'Create your first project',exact:true}).isVisible(),'Analyst sees the project setup next step.');
    }
  }
  const directory=approvedCeoHome.getByRole('region',{name:'Client directory',exact:true});
  await approvedCeoHome.getByRole('button',{name:'Add client',exact:true}).click();
  const addClient=approvedCeoHome.getByRole('dialog',{name:'Add client',exact:true});
  await addClient.getByLabel('Client name',{exact:true}).fill('Sample Noma Services');
  await addClient.getByRole('button',{name:'Save client',exact:true}).click();
  await approvedCeoHome.getByText('Client added.',{exact:true}).waitFor();
  await directory.getByText('Sample Noma Services',{exact:true}).waitFor();
  check(!await addClient.isVisible(),'Top Add Client opens a centered dialog and accepts only a name.');
  await directory.getByRole('button',{name:'Edit client Sample Noma Services',exact:true}).click();
  await directory.getByLabel('Phone',{exact:true}).fill('+234 800 000 1111');
  await directory.getByRole('button',{name:'Save client',exact:true}).click();
  await directory.getByText('Client details updated.',{exact:true}).waitFor();
  await approvedCeoHome.reload();
  await directory.getByText('+234 800 000 1111',{exact:true}).waitFor();
  check(await directory.getByText('Sample Noma Services',{exact:true}).isVisible(),'Executive can create and update a company client, with details persisted after reload.');
  check((await request('/executive/client-directory','GET',undefined,staff.accessToken,companyId)).status===403,'Staff cannot read the executive client directory.');
  const ceoLogin=(await request('/auth/login','POST',{email:exec.email,password:exec.password})).data;
  check((await request('/executive/client-directory','POST',{name:' sample noma services '},ceoLogin.accessToken,companyId)).status===409,'Duplicate client names are prevented within a company.');
  check((await request('/executive/client-directory','GET',undefined,ceoLogin.accessToken,personal.id)).status===403,'Client directory access follows the selected company membership.');
  await prisma.membership.update({where:{organisationId_userId:{organisationId:personal.id,userId:personalUser.user.id}},data:{businessRole:'CEO'}});
  check((await request('/executive/client-directory','GET',undefined,personalUser.accessToken,personal.id)).status===403,'A personal workspace cannot open a company client directory even with an executive job label.');


  await directory.getByRole('button',{name:'Opportunities for Sample Noma Services',exact:true}).click();
  const pipeline = directory.getByRole('region',{name:'Opportunities for Sample Noma Services',exact:true});
  await pipeline.getByText('No opportunities for this client yet.',{exact:true}).waitFor();
  for (const name of ['Discovery engagement', 'Portal rollout']) {
    await pipeline.getByRole('button',{name:'Add opportunity',exact:true}).click();
    await pipeline.getByLabel('Opportunity name',{exact:true}).fill(name);
    await pipeline.getByLabel(/Summary/).fill('Potential work, not yet in delivery.');
    await pipeline.getByRole('button',{name:'Save opportunity',exact:true}).click();
    await pipeline.getByText('Opportunity added.',{exact:true}).waitFor();
  }
  await pipeline.getByRole('button',{name:'Edit opportunity Portal rollout',exact:true}).click();
  await pipeline.getByLabel('Opportunity name',{exact:true}).fill('Client portal rollout');
  await pipeline.getByRole('button',{name:'Save opportunity',exact:true}).click();
  await pipeline.getByText('Opportunity updated.',{exact:true}).waitFor();
  await approvedCeoHome.reload();
  await directory.getByRole('button',{name:'Opportunities for Sample Noma Services',exact:true}).click();
  await pipeline.getByText('Client portal rollout',{exact:true}).waitFor();
  check((await pipeline.getByRole('listitem').allTextContents()).map(row=>row.split('Potential')[0]).join(',')==='Client portal rollout,Discovery engagement','Executive can create and edit opportunities; newest appears first after reload.');
  const prismaClient = await prisma.clientDirectoryEntry.findFirstOrThrow({where:{organisationId:companyId}});
  const oppPath = '/executive/client-directory/'+prismaClient.id+'/opportunities';
  check((await request(oppPath,'GET',undefined,staff.accessToken,companyId)).status===403,'Staff cannot list client opportunities.');
  check((await request(oppPath,'GET',undefined,personalUser.accessToken,personal.id)).status===403,'Personal workspaces cannot access company opportunities.');
  check((await request(oppPath,'POST',{name:'Not approved',projectManagerId:'ignored'},ceoLogin.accessToken,companyId)).status===400,'Unknown assignment fields are rejected.');
  check((await request('/executive/client-directory/missing/opportunities','POST',{name:'Not approved'},ceoLogin.accessToken,companyId)).status===404,'The client must belong to the selected company.');
  const otherCompany = await prisma.organisation.create({data:{slug:'other-client-company-'+tag,name:'Other Client Company'}});
  await prisma.membership.create({data:{organisationId:otherCompany.id,userId:ceoLogin.user.id,role:'CONTRIBUTOR',businessRole:'CEO'}});
  check((await request(oppPath,'GET',undefined,ceoLogin.accessToken,otherCompany.id)).status===404,'Executive access does not cross companies.');
  check((await request(oppPath,'POST',{name:'Cross-company opportunity'},ceoLogin.accessToken,otherCompany.id)).status===404,'Executive cannot create opportunities on another company’s client.');
  await prisma.membership.update({where:{organisationId_userId:{organisationId:otherCompany.id,userId:ceoLogin.user.id}},data:{role:'VIEWER'}});
  check((await request('/executive/client-directory','GET',undefined,ceoLogin.accessToken,otherCompany.id)).status===200,'Read-only executives retain access to their company client list.');
  check((await request(oppPath,'POST',{name:'Read-only opportunity'},ceoLogin.accessToken,otherCompany.id)).status===403,'Read-only executives cannot create opportunities.');
  const saved = await prisma.clientOpportunity.findFirstOrThrow({where:{organisationId:companyId,name:'Client portal rollout'}});
  const otherClient = await request('/executive/client-directory','POST',{name:'Unrelated client'},ceoLogin.accessToken,companyId);
  check(otherClient.status===201,'Executive can add a second client.');
  check((await request('/executive/client-directory/'+otherClient.data.id+'/opportunities/'+saved.id,'PATCH',{name:'Wrong client'},ceoLogin.accessToken,companyId)).status===404,'Opportunity edits must match the correct client.');
  check(await prisma.auditLog.count({where:{organisationId:companyId,entityType:'ClientOpportunity'}})===3,'Opportunity creates and edits have audit entries.');
  check(await prisma.product.count({where:{organisationId:companyId}})===0,'Recording an opportunity does not create work.');

  const activeProject = await prisma.product.create({data:{organisationId:companyId,name:'Tile test active project'}});
  const archivedProject = await prisma.product.create({data:{organisationId:companyId,name:'Tile test archived project',archivedAt:new Date()}});
  await prisma.release.createMany({data:[
    {organisationId:companyId,productId:activeProject.id,version:'Released test v1',status:'RELEASED'},
    {organisationId:companyId,productId:archivedProject.id,version:'Draft test v2',status:'PLANNING'},
  ]});
  await approvedCeoHome.getByRole('button',{name:'Refresh',exact:true}).click();
  const executiveTiles = approvedCeoHome.locator('.executive-overview-tiles');
  await executiveTiles.getByRole('button',{name:/Active projects 1/}).waitFor();
  const executiveNav = approvedCeoHome.getByRole('navigation',{name:'Executive workspace',exact:true});
  check((await executiveNav.getByRole('button').allTextContents()).join('|')==='Overview|Clients|Opportunities|Updates|Private chat|Shared opportunities','Executive sidebar contains only executive destinations.');
  check(await executiveNav.getByRole('button',{name:'Overview',exact:true}).getAttribute('aria-current')==='page','Overview is selected at executive sign-in.');
  check((await request('/executive/delivery-overview','GET',undefined,staff.accessToken,companyId)).status===403,'Staff cannot read executive decision data.');
  const attention=approvedCeoHome.getByRole('region',{name:'Needs attention',exact:true});
  const spotlight=approvedCeoHome.getByRole('region',{name:'Project spotlight',exact:true});
  check(await spotlight.getByText(activeProject.name,{exact:true}).isVisible() && !await spotlight.getByText(archivedProject.name,{exact:true}).count(),'Spotlight shows the newest active project, not an archived one.');
  await attention.getByRole('button',{name:'Assign manager for '+activeProject.name,exact:true}).click();
  await approvedCeoHome.getByRole('heading',{name:'Project team',exact:true}).waitFor();
  check(await approvedCeoHome.getByText(activeProject.name,{exact:true}).isVisible(),'Decision cue opens the exact project team.');
  await executiveNav.getByRole('button',{name:'Opportunities',exact:true}).click();
  await approvedCeoHome.getByRole('region',{name:'Opportunities list',exact:true}).waitFor();
  check(!await executiveTiles.count(),'Sidebar Opportunities displays the dedicated list.');
  await executiveNav.getByRole('button',{name:'Clients',exact:true}).click();
  await directory.getByText('Sample Noma Services',{exact:true}).waitFor();
  await executiveNav.getByRole('button',{name:'Overview',exact:true}).click();
  await executiveTiles.getByRole('button',{name:/Active projects 1/}).waitFor();

  check((await executiveTiles.locator('.stat-top').allTextContents()).join('|')==='Clients|Active projects|Released versions|Opportunities','Four overview tiles appear in the requested order.');
  await executiveTiles.getByRole('button',{name:/^Active projects/}).click();
  const projectList=approvedCeoHome.getByRole('region',{name:'Active projects list'});
  check(await projectList.getByText('Tile test active project',{exact:true}).isVisible() && !await projectList.getByText('Tile test archived project',{exact:true}).isVisible(),'Active projects opens a list without archived rows.');
  await executiveTiles.getByRole('button',{name:/^Released versions/}).click();
  const releaseList=approvedCeoHome.getByRole('region',{name:'Released versions list'});
  check(await releaseList.getByText('Released test v1',{exact:true}).isVisible() && !await releaseList.getByText('Draft test v2',{exact:true}).isVisible(),'Released versions opens a list without draft releases.');
  await executiveTiles.getByRole('button',{name:/Opportunities 2/}).click();
  check(await approvedCeoHome.getByRole('region',{name:'Opportunities list',exact:true}).getByText('Client portal rollout',{exact:true}).isVisible(),'Opportunities shows the company opportunity list.');
  await executiveTiles.getByRole('button',{name:/^Clients/}).click();
  await directory.getByText('Sample Noma Services',{exact:true}).waitFor();
  check(await approvedCeoHome.getByRole('button',{name:'Add client',exact:true}).isVisible(),'Clients returns to the client records and add client action.');
  check((await request('/executive/client-directory/opportunities','GET',undefined,staff.accessToken,companyId)).status===403,'The aggregate opportunities list is executive-only.');

  await approvedCeoHome.getByRole('button',{name:'Add opportunity',exact:true}).click();
  const addOpp=approvedCeoHome.getByRole('dialog',{name:'Add opportunity',exact:true});
  await addOpp.getByLabel('Client name',{exact:true}).fill('noma');
  await addOpp.getByRole('button',{name:'Sample Noma Services',exact:true}).click();
  await addOpp.getByLabel('Opportunity name',{exact:true}).fill('Existing client top-form test');
  await addOpp.getByRole('button',{name:'Save opportunity',exact:true}).click();
  await approvedCeoHome.getByRole('region',{name:'Opportunities list',exact:true}).getByText('Existing client top-form test',{exact:true}).waitFor();
  const unchanged = await prisma.clientDirectoryEntry.findUniqueOrThrow({where:{id:prismaClient.id}});
  check(unchanged.phone==='+234 800 000 1111','Typeahead adds to the existing client without changing contact details.');

  await approvedCeoHome.getByRole('button',{name:'Add opportunity',exact:true}).click();
  await addOpp.getByLabel('Client name',{exact:true}).fill('Brand new client via opportunity');
  await addOpp.getByLabel('Opportunity name',{exact:true}).fill('New client opportunity top-form test');
  await addOpp.getByText('Advanced',{exact:false}).click();
  await addOpp.getByLabel('Contact person',{exact:true}).fill('Synthetic contact');
  await addOpp.getByLabel('Contact email',{exact:true}).fill('new-contact@example.test');
  await addOpp.getByRole('button',{name:'Save opportunity',exact:true}).click();
  await approvedCeoHome.getByRole('region',{name:'Opportunities list',exact:true}).getByText('New client opportunity top-form test',{exact:true}).waitFor();
  const combined = await prisma.clientOpportunity.findFirstOrThrow({where:{organisationId:companyId,name:'New client opportunity top-form test'},include:{client:true}});
  check(combined.client.name==='Brand new client via opportunity' && combined.client.email==='new-contact@example.test','One save links the new client and opportunity and stores Advanced contact details on the client.');
  const justCreatedPath='/executive/client-directory/opportunities';
  const duplicateClient = await request(justCreatedPath,'POST',{client:{name:'Brand new client via opportunity'},opportunity:{name:'Should never save'}},ceoLogin.accessToken,companyId);
  check(duplicateClient.status===409 && (await prisma.clientOpportunity.count({where:{organisationId:companyId,name:'Should never save'}}))===0,'Duplicate clients are rejected without leaving orphan opportunities.');
  check((await request(justCreatedPath,'POST',{client:{name:'Staff attempt'},opportunity:{name:'Not allowed'}},staff.accessToken,companyId)).status===403,'Staff cannot create a client and opportunity.');

  await approvedCeoHome.setViewportSize({width:390,height:760});
  await approvedCeoHome.getByRole('button',{name:'Add opportunity',exact:true}).click();
  const bounds=await addOpp.boundingBox();
  check(bounds && bounds.x>0 && bounds.x+bounds.width<390,'Opportunity dialog fits inside a phone viewport.');
  await addOpp.getByLabel('Client name',{exact:true}).fill('Unsaved new client');
  await approvedCeoHome.keyboard.press('Escape');
  check(!await addOpp.isVisible() && (await prisma.clientDirectoryEntry.count({where:{organisationId:companyId,name:'Unsaved new client'}}))===0,'Escape closes the dialog without saving.');
  await approvedCeoHome.setViewportSize({width:1280,height:850});

  const analyst = await prisma.user.findUniqueOrThrow({where:{email:credentials('analyst').email}});
  const manager = await prisma.user.findUniqueOrThrow({where:{email:credentials('manager').email}});
  const assistantAccount = credentials('assistant-ba');
  const assistantBa = await prisma.user.create({data:{email:assistantAccount.email,name:assistantAccount.name,passwordHash}});
  await prisma.membership.create({data:{organisationId:companyId,userId:assistantBa.id,role:'CONTRIBUTOR',businessRole:'BUSINESS_ANALYST'}});
  const movePath = '/executive/client-directory/'+combined.client.id+'/opportunities/'+combined.id+'/move-to-work';
  check((await request(movePath,'POST',{leadAnalystId:staff.user.id},ceoLogin.accessToken,companyId)).status===400,'Only an eligible BA can lead a project.');
  await approvedCeoHome.getByRole('region',{name:'Opportunities list',exact:true}).getByRole('listitem').filter({hasText:'New client opportunity top-form test'}).getByRole('button',{name:'Move to work',exact:true}).click();
  const moveDialog = approvedCeoHome.getByRole('dialog',{name:'Move to work',exact:true});
  const candidateResponse = await request('/executive/client-directory/opportunity-assignees','GET',undefined,ceoLogin.accessToken,companyId);
  assert.equal(candidateResponse.status,200,'Eligible team endpoint must load');
  assert.ok(candidateResponse.data.some(x=>x.user.id===analyst.id),'Lead analyst must be selectable');

  await moveDialog.getByRole('combobox',{name:/Lead Business Analyst/}).selectOption(analyst.id);
  await moveDialog.getByRole('combobox',{name:/Assistant Business Analyst/}).selectOption(assistantBa.id);
  await moveDialog.getByRole('combobox',{name:/Project manager/}).selectOption(manager.id);
  await moveDialog.getByRole('button',{name:'Create delivery project',exact:true}).click();
  await approvedCeoHome.getByText('Moved to work. The assigned team has been notified.',{exact:true}).waitFor();
  const movedOpportunity = await prisma.clientOpportunity.findUniqueOrThrow({where:{id:combined.id},include:{product:true}});
  const project = movedOpportunity.product;
  check(project?.leadAnalystId===analyst.id && project.assistantAnalystId===assistantBa.id && project.projectManagerId===manager.id,'Conversion links one project to the client and all selected roles.');
  await spotlight.getByText('New client opportunity top-form test',{exact:true}).waitFor();
  check(await spotlight.getByText(/Project manager:/).isVisible() && !await attention.getByRole('button',{name:'Assign manager for New client opportunity top-form test',exact:true}).count(),'Spotlight shows the assigned lead and does not raise an already-resolved cue.');
  await approvedCeoHome.setViewportSize({width:390,height:844});
  check(await executiveNav.getByRole('button',{name:'Overview',exact:true}).isVisible() &&
    await approvedCeoHome.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Executive navigation fits a phone screen.');
  await approvedCeoHome.setViewportSize({width:1280,height:720});

  const retried = await request(movePath,'POST',{leadAnalystId:analyst.id},ceoLogin.accessToken,companyId);
  check(retried.status===201 && retried.data.productId===project.id && retried.data.created===false,'Retry returns the existing project without duplicating it.');
  check(await prisma.notification.count({where:{organisationId:companyId,entityType:'Product',entityId:project.id}})===3,'Exactly the assigned lead BA, assistant BA and manager receive an in-app handoff.');
  check(!(await request('/products','GET',undefined,staff.accessToken,companyId)).data.some(row=>row.id===project.id),'Unassigned staff cannot list the converted project.');
  check((await request('/products/'+project.id+'/requirements','GET',undefined,staff.accessToken,companyId)).status===403,'Unassigned staff cannot read the converted project worksheet.');
  check((await request('/products/'+project.id+'/requirements','POST',{title:'Executive requirement'},ceoLogin.accessToken,companyId)).status===403,'Executive cannot create an operational requirement on the converted project.');
  const assistantLogin=(await request('/auth/login','POST',{email:assistantAccount.email,password:assistantAccount.password})).data;
  check((await request('/products/'+project.id+'/requirements','POST',{title:'Assistant analysis requirement'},assistantLogin.accessToken,companyId)).status===201,'Assigned assistant BA can contribute to the project analysis.');
  check((await request('/products/'+project.id+'/project-manager','PATCH',{projectManagerId:manager.id},assistantLogin.accessToken,companyId)).status===403,'Assistant BA cannot change the manager.');
  const analystHome=await homeSignIn('analyst');
  const openedWorkbook=analystHome.getByRole('dialog',{name:'One workbook, connected work',exact:true});
  await analystHome.getByRole('heading',{name:'Requirements and prioritised backlog',exact:true}).waitFor({timeout:18000});
  check(await analystHome.getByLabel('Active project or product',{exact:true}).inputValue()===project.id,'Lead BA sign-in lands on the assigned project requirements.');
  check(!await openedWorkbook.isVisible(),'The workbook does not interrupt the initial Requirements view.');
  await analystHome.getByRole('button',{name:'Open workbook',exact:true}).click();
  check(await openedWorkbook.getByText('New client opportunity top-form test',{exact:true}).isVisible(),'Opening the workbook is an explicit action for the right project.');
  await openedWorkbook.getByRole('button',{name:'Close workbook import',exact:true}).click();
  await analystHome.reload();
  await analystHome.getByRole('heading',{name:'Requirements and prioritised backlog',exact:true}).waitFor();
  check(!await openedWorkbook.isVisible(),'A returning BA is not interrupted by the workbook on reload.');

  const sampleDocument = await prisma.projectDocument.create({data:{
    organisationId:companyId,productId:project.id,uploadedById:analyst.id,title:'Sample signed document',documentType:'NDA',
    fileName:'sample-document.pdf',mimeType:'application/pdf',fileSize:8,fileHash:'sample-document-'+tag,fileContent:Buffer.from('%PDF-1.7'),version:1,
  }});
  await prisma.notification.create({data:{organisationId:companyId,userId:ceoLogin.user.id,type:'PROJECT_DOCUMENT_VERSION_UPLOADED',
    title:'New project document version',body:'Sample version alert.',entityType:'ProjectDocument',entityId:sampleDocument.id}});
  await approvedCeoHome.getByRole('button',{name:'Updates',exact:true}).click();
  const docNotice=approvedCeoHome.getByRole('article').filter({hasText:'Sample version alert.'});
  await docNotice.getByRole('button',{name:'Open record',exact:true}).click();
  await approvedCeoHome.getByRole('row',{name:/Sample signed document/}).waitFor();
  check(await approvedCeoHome.locator('#project-document-'+sampleDocument.id).evaluate(row=>document.activeElement===row),'Executive inbox alert opens and focuses the project document.');
  await approvedCeoHome.getByRole('button',{name:'All clients',exact:true}).click();

  const chatPath = '/products/'+project.id+'/conversations';
  const signedOutStaffRecipients = (await request(chatPath+'/members','GET',undefined,ceoLogin.accessToken,companyId)).data;
  check(!signedOutStaffRecipients.some(row=>row.userId===staff.user.id),'An unassigned staff member is not offered as a project conversation recipient.');
  await prisma.actionItem.create({data:{organisationId:companyId,productId:project.id,createdById:manager.id,assigneeId:staff.user.id,visibility:'SHARED',title:'Sample staff conversation task'}});
  await executiveNav.getByRole('button',{name:'Overview',exact:true}).click();
  await executiveTiles.getByRole('button',{name:/^Active projects/}).click();
  await approvedCeoHome.getByRole('listitem').filter({hasText:project.name}).getByRole('button',{name:'Delivery summary',exact:true}).click();
  await approvedCeoHome.getByRole('button',{name:'Team conversations for '+project.name,exact:true}).click();
  await approvedCeoHome.getByRole('button',{name:/^New (group )?conversation$/i}).click();
  const threadForm=approvedCeoHome.locator('.conversation-new');
  const threadTitle='Executive and staff test conversation';
  await threadForm.getByLabel('Conversation title',{exact:true}).fill(threadTitle);
  await threadForm.getByLabel('First message',{exact:true}).fill('Please confirm the sample handoff.');
  await threadForm.locator('.conversation-mentions summary').click();
  await threadForm.getByLabel('Choose a teammate',{exact:false}).selectOption(staff.user.id);
  await threadForm.getByLabel('Choose a teammate',{exact:false}).selectOption(analyst.id);
  await threadForm.getByRole('button',{name:'Start conversation',exact:true}).click();
  await approvedCeoHome.getByRole('region',{name:'Conversation messages'}).getByRole('heading',{name:threadTitle,exact:true}).waitFor();
  const thread=await prisma.conversation.findFirstOrThrow({where:{productId:project.id,title:threadTitle}});
  check(await prisma.notification.count({where:{organisationId:companyId,userId:{in:[staff.user.id,analyst.id]},entityId:thread.id,type:'CONVERSATION_MENTION'}})===2,'Executive can start a group conversation and notify both assigned teammates.');
  const reply='Staff confirms the sample handoff.';
  check((await request('/conversations/'+thread.id+'/messages','POST',{clientId:randomUUID(),body:reply},staff.accessToken,companyId)).status===201,'Assigned staff can reply to the Executive.');
  await executiveNav.getByRole('button',{name:'Updates',exact:true}).click();
  await approvedCeoHome.getByRole('article').filter({hasText:threadTitle}).getByRole('button',{name:'Open record',exact:true}).click();
  await approvedCeoHome.locator('.conversation-messages').getByText(reply,{exact:true}).waitFor();
  check(await approvedCeoHome.getByRole('heading',{name:threadTitle,exact:true}).isVisible(),'Executive update opens the exact project thread and reply.');
  const execReply='Thanks for confirming.';
  await approvedCeoHome.locator('.conversation-composer').getByRole('textbox',{name:/Reply/}).fill(execReply);
  await approvedCeoHome.getByRole('button',{name:'Send message',exact:true}).click();
  await approvedCeoHome.locator('.conversation-messages').getByText(execReply,{exact:true}).waitFor();
  check(true,'Executive can reply from the project thread.');

  console.log('Separate CEO and staff screens verified.');
  check((await request('/organisations','GET',undefined,staff.accessToken)).data.length===1,'The staff account belongs only to the approved company workspace.');
  check((await request('/organisations','POST',{kind:'personal',name:'Approved blocked '+tag},staff.accessToken)).status===403,'An approved company email cannot create a personal workspace.');
  check(await prisma.auditLog.count({where:{organisationId:companyId,action:'COMPANY_JOIN_APPROVED'}})===2,'Approvals were recorded in the company audit trail.');

  ownerPage.once('dialog', dialog => dialog.dismiss());
  await ownerPage.getByRole('button',{name:'Generate new link',exact:true}).click();
  check((await request('/company-join/inspect','POST',{token:joinToken})).status===201,'Cancelling new-link generation keeps the current link active.');
  ownerPage.once('dialog', dialog => dialog.accept());
  await ownerPage.getByRole('button',{name:'Generate new link',exact:true}).click();
  await ownerPage.waitForFunction(old => document.querySelector('input[readonly]')?.value !== old, link.href);
  check((await request('/company-join/inspect','POST',{token:joinToken})).status===404,'The replaced link no longer accepts new requests.');
  const newLink = new URL(await linkInput.inputValue());
  const newToken = newLink.pathname.split('/').at(-1);
  check((await request('/company-join/inspect','POST',{token:newToken})).data.name==='Acme Pilot '+tag+' Updated','The replacement link identifies only the company name.');
  await ownerPage.getByRole('button',{name:'Revoke link'}).click();
  await ownerPage.getByText('Join link revoked.',{exact:false}).waitFor();
  check((await request('/company-join/inspect','POST',{token:newToken})).status===404,'The revoked link is inactive.');
  console.log(`PASS: ${tests} company onboarding checks through the browser and API.`);
} finally {
  if(browser)await browser.close();
  web.kill('SIGTERM');
  await app.close();
}
