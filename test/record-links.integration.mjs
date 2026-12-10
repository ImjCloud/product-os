/** Specialist record navigation, inherited evidence privacy and historical-link boundaries. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
const require = createRequire(import.meta.url);
require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/database/prisma.service');
if (!process.env.DATABASE_URL || !['127.0.0.1', 'localhost'].includes(new URL(process.env.DATABASE_URL).hostname)) throw new Error('Use a disposable local PostgreSQL database.');
process.env.JWT_SECRET = randomBytes(48).toString('hex');
const app = await NestFactory.create(AppModule, { logger: false }); app.setGlobalPrefix('api'); await app.listen(0, '127.0.0.1');
const base = `${await app.getUrl()}/api`, prisma = app.get(PrismaService), suffix = randomUUID();
const users = [], organisations = []; let org, token, checks = 0;
function check(value, message) { assert.ok(value, message); checks++; }
function equal(actual, expected, message) { assert.deepEqual(actual, expected, message); checks++; }
async function request(path, { method = 'GET', body, auth = token, organisation = org } = {}) {
 const response = await fetch(`${base}${path}`, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(organisation ? { 'X-Organisation-Id': organisation } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
 return { status: response.status, data: await response.json() };
}
async function ok(path, options) { const r = await request(path, options); assert.ok(r.status >= 200 && r.status < 300, `${path}: ${r.status} ${JSON.stringify(r.data)}`); return r.data; }
const post = (path, body, extra = {}) => ok(path, { method: 'POST', body, ...extra });
try {
 const accounts=[];
 for(const name of ['Owner','Colleague','Viewer','Foreign']){
  const a=await post('/auth/register',{email:`record-links-${name.toLowerCase()}-${suffix}@example.test`,name,password:randomBytes(18).toString('hex')},{auth:null,organisation:null});users.push(a.user);accounts.push(a);
 }
 const [owner,colleague,viewer,foreign]=accounts;token=owner.accessToken;
 org=(await post('/organisations',{name:`Record links ${suffix}`},{organisation:null})).organisation.id;organisations.push(org);
 await prisma.membership.createMany({data:[{organisationId:org,userId:colleague.user.id,role:'CONTRIBUTOR'},{organisationId:org,userId:viewer.user.id,role:'VIEWER'}]});
 const otherOrg=(await post('/organisations',{name:`Foreign links ${suffix}`},{auth:foreign.accessToken,organisation:null})).organisation.id;organisations.push(otherOrg);
 const product=await post('/products',{name:'Specialist work'}),otherProduct=await post('/products',{name:'Other product'}),archived=await post('/products',{name:'Archived records'});
 const foreignProduct=await post('/products',{name:'Foreign product'},{auth:foreign.accessToken,organisation:otherOrg});
 const data={organisationId:org,productId:product.id},foreignData={organisationId:otherOrg,productId:foreignProduct.id};
 const initiative=await prisma.initiative.create({data:{...data,name:'Connected initiative'}});
 const release=await prisma.release.create({data:{...data,version:'Connected release'}});
 const requirement=await prisma.requirement.create({data:{...data,title:'Traceable requirement',initiativeId:initiative.id,releaseId:release.id}});
 const testCase=await prisma.testCase.create({data:{...data,key:'TC-CONNECTED',title:'Connected test case',requirementId:requirement.id,initiativeId:initiative.id}});
 const cycle=await prisma.uatCycle.create({data:{...data,name:'Connected UAT cycle'}});
 const execution=await prisma.testExecution.create({data:{...data,testCaseId:testCase.id,uatCycleId:cycle.id,status:'PASSED'}});
 const deployment=await prisma.deployment.create({data:{...data,releaseId:release.id,environment:'TEST'}});
 const benefit=await prisma.benefitMeasure.create({data:{...data,title:'Connected benefit',initiativeId:initiative.id}});
 const cases=[
  ['Decision','decision',{title:'Linked decision'},'analysis/decisions','decisions'],
  ['Risk','risk',{title:'Linked risk'},'analysis/risks','risks'],
  ['Dependency','dependency',{title:'Linked dependency'},'analysis/dependencies','dependencies'],
  ['Stakeholder','stakeholder',{name:'Linked stakeholder'},'analysis/stakeholders','stakeholders'],
  ['Issue','issue',{title:'Linked issue'},'analysis/issues','issues'],
  ['ChangeRequest','changeRequest',{title:'Linked change'},'analysis/change-requests','change-requests'],
  ['ProcessAnalysis','processAnalysis',{title:'Linked process'},'delivery-analysis/process-analyses','process-analyses'],
 ];
 const records=[];
 for(const [type,model,fields,path,kind] of cases){const row=await prisma[model].create({data:{...data,...fields,initiativeId:initiative.id}});records.push({type,row,path,kind});}
 records.push({type:'TestCase',row:testCase,path:'delivery-analysis/test-cases',kind:'test-cases'},{type:'BenefitMeasure',row:benefit,path:'delivery-analysis/benefits',kind:'benefits'},{type:'UatCycle',row:cycle,path:'delivery-analysis/uat-cycles'},{type:'Deployment',row:deployment,path:'deployments'});
 const notices=[];
 for(const {type,row,path} of records){
  const notice=await post('/notifications',{userId:viewer.user.id,type:'RECORD_LINK',title:`Open ${type}`,body:'Review connected work',entityType:type,entityId:row.id});notices.push(notice);
  const target=(await ok(`/notifications/${notice.id}/target`,{auth:viewer.accessToken})).target;
  check(target.entityType===type&&target.entityId===row.id&&target.productId===product.id,`${type} resolves its exact scoped target for a Viewer`);
  check((await ok(`/products/${product.id}/${path}`,{auth:viewer.accessToken})).some(item=>item.id===row.id),`${type} is reachable in its normal register`);
 }
 const issue=records.find(item=>item.type==='Issue').row,risk=records.find(item=>item.type==='Risk').row;
 check((await ok(`/products/${product.id}/analysis/issues/${issue.id}`,{method:'PATCH',body:{impact:'Customers cannot finish onboarding'}})).impact==='Customers cannot finish onboarding','Issue impact remains editable as descriptive text');
 check((await request(`/products/${product.id}/analysis/risks/${risk.id}`,{method:'PATCH',body:{impact:'High impact'}})).status===400,'Risk impact still requires its numeric rating');
 const executionNotice=await post('/notifications',{userId:viewer.user.id,title:'Open execution',body:'Review outcome',entityType:'TestExecution',entityId:execution.id});
 const executionTarget=(await ok(`/notifications/${executionNotice.id}/target`,{auth:viewer.accessToken})).target;
 check(executionTarget.entityType==='TestCase'&&executionTarget.entityId===testCase.id&&executionTarget.productId===product.id,'Execution notification resolves the parent test case');
 const evidencePath=`/products/${product.id}/evidence`;
 const evidence=await post(evidencePath,{title:'Test execution evidence',targetType:'TEST_EXECUTION',targetId:execution.id});
 const evidenceTarget=(await ok(`${evidencePath}/${evidence.id}/target`,{auth:viewer.accessToken})).target;
 check(evidenceTarget.entityType==='TestCase'&&evidenceTarget.entityId===testCase.id,'Evidence opens an execution through its scoped test case');
 const deploymentEvidence=await post(evidencePath,{title:'Deployment evidence',targetType:'DEPLOYMENT',targetId:deployment.id});
 check((await ok(`${evidencePath}/${deploymentEvidence.id}/target`)).target.entityId===deployment.id,'Deployment evidence resolves to the actual deployment');
 const oldEvidence=await prisma.evidenceItem.create({data:{...data,title:'Old but reachable evidence',targetType:'REQUIREMENT',targetId:requirement.id,createdAt:new Date('2000-01-01')}});
 await prisma.evidenceItem.createMany({data:Array.from({length:252},(_,i)=>({...data,title:`Recent evidence ${i}`,targetType:'REQUIREMENT',targetId:requirement.id}))});
 const initialEvidence=await ok(evidencePath);
 check(initialEvidence.length===250&&!initialEvidence.some(item=>item.id===oldEvidence.id),'Ordinary evidence list stays bounded to the latest 250');
 check((await ok(`${evidencePath}/${oldEvidence.id}`,{auth:viewer.accessToken})).id===oldEvidence.id,'Exact evidence read reaches a linked record beyond the list cap');
 const oldNotice=await post('/notifications',{userId:viewer.user.id,title:'Old evidence update',body:'Open the source',entityType:'EvidenceItem',entityId:oldEvidence.id});
 check((await ok(`/notifications/${oldNotice.id}/target`,{auth:viewer.accessToken})).target.entityId===oldEvidence.id,'Evidence notification resolves an old record outside the list cap');

 const sharedTask=await prisma.actionItem.create({data:{...data,title:'Shared task',createdById:owner.user.id,visibility:'SHARED'}});
 const ownPrivate=await prisma.actionItem.create({data:{...data,title:'OWN PRIVATE TASK',createdById:owner.user.id,visibility:'PRIVATE'}});
 const hiddenTask=await prisma.actionItem.create({data:{...data,title:'PRIVATE TASK MARKER',createdById:colleague.user.id,visibility:'PRIVATE',initiativeId:initiative.id}});
 const ownEvidence=await post(evidencePath,{title:'OWN PRIVATE EVIDENCE',targetType:'ACTION_ITEM',targetId:ownPrivate.id});
 const hiddenEvidence=await post(evidencePath,{title:'PRIVATE EVIDENCE MARKER',targetType:'ACTION_ITEM',targetId:hiddenTask.id},{auth:colleague.accessToken});
 const sharedEvidence=await post(evidencePath,{title:'Shared task evidence',targetType:'ACTION_ITEM',targetId:sharedTask.id});
 const options=await ok(`${evidencePath}/targets?targetType=ACTION_ITEM`);
 check(options.some(item=>item.id===sharedTask.id)&&options.some(item=>item.id===ownPrivate.id)&&!options.some(item=>item.id===hiddenTask.id),'Evidence target choices honor existing private-task access');
 check((await request(evidencePath,{method:'POST',body:{title:'Cannot attach privately',targetType:'ACTION_ITEM',targetId:hiddenTask.id}})).status===400,'Another member cannot register evidence against an inaccessible private task');
 check((await request(`${evidencePath}/${hiddenEvidence.id}`)).status===404,'Private evidence metadata is unavailable to other members');
 check((await ok(`${evidencePath}/${hiddenEvidence.id}`,{auth:colleague.accessToken})).id===hiddenEvidence.id,'Private evidence remains available to its task creator');
 check((await request(`${evidencePath}/${ownEvidence.id}`,{auth:viewer.accessToken})).status===404,'Viewer cannot read another member’s private evidence');
 check((await request(`${evidencePath}/${hiddenEvidence.id}/verification`,{method:'PATCH',body:{verificationStatus:'VERIFIED'}})).status===404,'Verification cannot mutate an inaccessible evidence record');
 const privateNotice=await prisma.notification.create({data:{type:'RECORD_LINK',organisationId:org,userId:viewer.user.id,title:'PRIVATE EVIDENCE MARKER',body:'Hidden',entityType:'EvidenceItem',entityId:hiddenEvidence.id}});
 check((await request(`/notifications/${privateNotice.id}/target`,{auth:viewer.accessToken})).status===404,'A stored notification cannot reveal a private evidence destination');
 check((await request('/notifications',{method:'POST',body:{userId:viewer.user.id,title:'Cannot disclose evidence',body:'Private',entityType:'EvidenceItem',entityId:ownEvidence.id}})).status===400,'Notification creation validates evidence access for both participants');
 const viewerInbox=await ok('/notifications/inbox',{auth:viewer.accessToken});
 check(!JSON.stringify(viewerInbox).includes('PRIVATE EVIDENCE MARKER'),'Inbox rows and counts exclude private evidence updates');
 check(!(await ok(evidencePath)).some(item=>item.id===hiddenEvidence.id),'Evidence listing excludes another member’s private evidence');
 const ownerCoverage=await ok(`${evidencePath}/coverage`),viewerCoverage=await ok(`${evidencePath}/coverage`,{auth:viewer.accessToken});
 check(ownerCoverage.summary.total===viewerCoverage.summary.total+1,'Coverage totals use the same inherited evidence visibility as reads');
 const command=await ok(`/products/${product.id}/delivery-analysis/initiative-command/${initiative.id}`);
 check(!JSON.stringify(command).includes('PRIVATE EVIDENCE MARKER')&&!JSON.stringify(command).includes('PRIVATE TASK MARKER'),'Initiative command cannot expose private evidence or its task title');
 check((await request(`${evidencePath}/${sharedEvidence.id}/verification`,{method:'PATCH',auth:viewer.accessToken,body:{verificationStatus:'VERIFIED'}})).status===403,'Viewer cannot change evidence verification');
 check((await request(`/products/${product.id}/analysis/risks`,{method:'POST',auth:viewer.accessToken,body:{title:'Viewer write'}})).status===403,'Viewer cannot create specialist records');

 const foreignRequirement=await prisma.requirement.create({data:{...foreignData,title:'FOREIGN REQUIREMENT MARKER'}});
 const foreignRelease=await prisma.release.create({data:{...foreignData,version:'FOREIGN RELEASE MARKER'}});
 const foreignInitiative=await prisma.initiative.create({data:{...foreignData,name:'FOREIGN INITIATIVE MARKER'}});
 const foreignCase=await prisma.testCase.create({data:{...foreignData,key:'TC-FOREIGN',title:'FOREIGN TEST MARKER',requirementId:requirement.id}});
 const malformedCase=await prisma.testCase.create({data:{...data,key:'TC-INVALID-PARENT',title:'Scoped test with invalid requirement',requirementId:foreignRequirement.id}});
 const scopedCases=await ok(`/products/${product.id}/delivery-analysis/test-cases`),maskedCase=scopedCases.find(row=>row.id===malformedCase.id);
 check(maskedCase.requirement===null&&maskedCase.requirementId===null&&!JSON.stringify(scopedCases).includes('FOREIGN REQUIREMENT MARKER'),'Test-case register masks foreign requirement metadata and identifier');
 await prisma.benefitMeasurement.create({data:{...foreignData,benefitMeasureId:benefit.id,value:123,source:'FOREIGN MEASUREMENT MARKER'}});
 await prisma.stakeholderEngagementLog.create({data:{...foreignData,stakeholderId:records.find(item=>item.type==='Stakeholder').row.id,summary:'FOREIGN ENGAGEMENT MARKER',outcome:'FOREIGN ENGAGEMENT MARKER'}});
 const scopedCommand=await ok(`/products/${product.id}/delivery-analysis/initiative-command/${initiative.id}`);
 check(!JSON.stringify(scopedCommand).includes('FOREIGN MEASUREMENT MARKER')&&!JSON.stringify(scopedCommand).includes('FOREIGN ENGAGEMENT MARKER'),'Initiative summaries exclude foreign nested measurements and engagement outcomes');
 await prisma.benefitMeasure.update({where:{id:benefit.id},data:{initiativeId:foreignInitiative.id}});
 const intelligence=await ok(`/products/${product.id}/delivery-analysis/benefit-intelligence`),scopedBenefit=intelligence.items.find(row=>row.id===benefit.id);
 check(scopedBenefit.initiative===null&&!JSON.stringify(intelligence).includes('FOREIGN INITIATIVE MARKER'),'Benefit intelligence masks a foreign initiative link and name');
 check(scopedBenefit.measurementCount===0&&!JSON.stringify(intelligence).includes('FOREIGN MEASUREMENT MARKER'),'Benefit intelligence excludes measurements outside the current organisation and product');
 await prisma.feedback.create({data:{...foreignData,text:'FOREIGN SOURCE MARKER',requirementId:requirement.id}});
 await prisma.testExecution.create({data:{...foreignData,testCaseId:testCase.id,uatCycleId:cycle.id,status:'FAILED',actualResult:'FOREIGN EXECUTION MARKER',executedAt:new Date('2099-01-01')}});
 const malformedExecution=await prisma.testExecution.create({data:{...data,testCaseId:foreignCase.id,status:'FAILED'}});
 const malformedDeployment=await prisma.deployment.create({data:{...data,releaseId:foreignRelease.id,environment:'TEST'}});
 const malformedEvidence=[];
 for(const [type,id] of [['REQUIREMENT',foreignRequirement.id],['TEST_EXECUTION',malformedExecution.id],['DEPLOYMENT',malformedDeployment.id],['REQUIREMENT',`missing-${suffix}`]])malformedEvidence.push(await prisma.evidenceItem.create({data:{...data,title:'MALFORMED EVIDENCE MARKER',targetType:type,targetId:id}}));
 for(const [type,row] of [['TestExecution',malformedExecution],['Deployment',malformedDeployment],...malformedEvidence.map(e=>['EvidenceItem',e])]){
  const n=await prisma.notification.create({data:{type:'RECORD_LINK',organisationId:org,userId:owner.user.id,title:'Invalid parent marker',body:'Hidden',entityType:type,entityId:row.id}});
  check((await request(`/notifications/${n.id}/target`)).status===404,`${type} with an invalid parent or target does not resolve`);
 }
 check(!(await ok(`/products/${product.id}/deployments`)).some(row=>row.id===malformedDeployment.id),'Deployment list cannot include a release from another organisation');
 check(!(await ok(evidencePath)).some(row=>row.title==='MALFORMED EVIDENCE MARKER'),'Malformed or orphaned evidence is excluded from ordinary reads');
 await prisma.requirement.update({where:{id:requirement.id},data:{releaseId:foreignRelease.id,initiativeId:foreignInitiative.id}});
 const trace=await ok(`/products/${product.id}/delivery-analysis/traceability`),traced=trace.requirements.find(row=>row.id===requirement.id);
 check(traced.release===null&&traced.releaseId===null&&traced.initiative===null&&traced.initiativeId===null,'Traceability masks malformed release and initiative metadata and identifiers');
 check(!JSON.stringify(trace).includes('FOREIGN SOURCE MARKER')&&!JSON.stringify(trace).includes('FOREIGN TEST MARKER'),'Traceability only includes same-product source requests and cases');
 check(traced.testCases[0].executions[0].status==='PASSED','A foreign historical execution cannot replace the current product’s test outcome');
 const cycles=await ok(`/products/${product.id}/delivery-analysis/uat-cycles`);
 check(cycles.find(row=>row.id===cycle.id).executions.length===1,'UAT linked executions retain organisation/product/parent scope');
 check((await request(`/products/${otherProduct.id}/evidence/${evidence.id}`)).status===404,'Exact evidence links cannot cross product boundaries');
 check((await request(`/products/${foreignProduct.id}/evidence`)).status===404,'Evidence reads cannot cross organisation boundaries');
 for(const path of ['analysis/toString','analysis/constructor','delivery-analysis/toString','delivery-analysis/constructor'])check((await request(`/products/${product.id}/${path}`)).status===404,'Unknown/prototype register names are rejected');
 const archivedDecision=await prisma.decision.create({data:{organisationId:org,productId:archived.id,title:'Archived decision'}});
 const archivedNotice=await prisma.notification.create({data:{type:'RECORD_LINK',organisationId:org,userId:owner.user.id,title:'Archived',body:'Hidden',entityType:'Decision',entityId:archivedDecision.id}});
 await prisma.product.update({where:{id:archived.id},data:{archivedAt:new Date()}});
 check((await request(`/notifications/${archivedNotice.id}/target`)).status===404,'Archived specialist targets cannot be opened');
 for(const path of ['analysis/decisions','delivery-analysis/test-cases','evidence'])check((await request(`/products/${archived.id}/${path}`)).status===404,'Archived specialist registers are unavailable');

 // Check client routing against actual target types and prevent prototype-key fallthrough.
 const ts=require('typescript');const source=await readFile(new URL('../apps/web/lib/work-links.ts',import.meta.url),'utf8');
 const compiled=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const client={exports:{}};new Function('exports','module',compiled)(client.exports,client);const links=client.exports;
 for(const {type,kind} of records)check(Boolean(links.workTabForEntity(type))&&links.workKindForEntity(type)===kind,`Client routing retains the register kind for ${type}`);
 check(links.workTabForEntity('Conversation')==='Conversations'&&links.workEntityForRecordType('TEST_EXECUTION')==='TestExecution','Conversation and evidence execution types have canonical client routes');
 for(const name of ['constructor','toString','__proto__','https://example.test'])check(!links.workTabForEntity(name)&&!links.workKindForEntity(name)&&!links.workEntityForRecordType(name),'Unknown types cannot invent client routes');

 // Email and conversation URLs carry one unambiguous destination; identifiers never become executable routes.
 const workspaceSource=await readFile(new URL('../apps/web/lib/workspace-link.ts',import.meta.url),'utf8');
 const workspaceCompiled=ts.transpileModule(workspaceSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const workspaceClient={exports:{}};new Function('exports','module',workspaceCompiled)(workspaceClient.exports,workspaceClient);
 const {readWorkspaceLink,clearWorkspaceLink}=workspaceClient.exports;
 const validLinks=[
  ['https://product.example/?workspace=org_1&notification=notice-1',{organisationId:'org_1',notificationId:'notice-1'}],
  ['https://product.example/work?workspace=org_1&conversation=thread-1',{organisationId:'org_1',conversationId:'thread-1'}],
  ['https://product.example/?workspace=org_1&view=notifications',{organisationId:'org_1',view:'notifications'}],
  ['http://localhost:3000/?campaign=welcome&campaign=trial&workspace=org_1&notification=notice-1#activity',{organisationId:'org_1',notificationId:'notice-1'}],
  [`https://product.example/?workspace=${'a'.repeat(100)}&conversation=${'b'.repeat(100)}`,{organisationId:'a'.repeat(100),conversationId:'b'.repeat(100)}],
 ];
 for(const [href,expected] of validLinks)equal(readWorkspaceLink(href),expected,'A valid workspace link resolves only its intended identifiers');
 const invalidQueries=[
  'workspace=org_1&notification=notice-1&conversation=thread-1',
  'workspace=org_1&notification=notice-1&view=notifications',
  'workspace=org_1&conversation=thread-1&view=notifications',
  'workspace=org_1&notification=&conversation=thread-1',
  'workspace=org_1&notification=notice-1&conversation=',
  'workspace=org_1&notification=notice-1&view=',
  'workspace=org_1&workspace=org_1&notification=notice-1',
  'workspace=org_1&workspace=org_2&notification=notice-1',
  'workspace=org_1&notification=notice-1&notification=notice-1',
  'workspace=org_1&conversation=thread-1&conversation=thread-2',
  'workspace=org_1&view=notifications&view=notifications',
  'workspace=&notification=notice-1',
  'notification=notice-1',
  'workspace=org_1',
  'workspace=org_1&notification=',
  'workspace=org_1&conversation=',
  'workspace=org_1&view=',
  'workspace=org_1&view=settings',
  'workspace=org%2F1&notification=notice-1',
  'workspace=org_1&notification=..%2Fnotice-1',
  'workspace=org_1&conversation=thread%201',
  'workspace=org_1&conversation=thread%0A1',
  'workspace=org_1&notification=%E2%98%83',
  'workspace=org_1&notification=https%3A%2F%2Fevil.example',
  `workspace=${'a'.repeat(101)}&notification=notice-1`,
  `workspace=org_1&notification=${'b'.repeat(101)}`,
  `workspace=org_1&conversation=${'b'.repeat(101)}`,
 ];
 for(const query of invalidQueries)equal(readWorkspaceLink('https://product.example/?'+query),null,'Ambiguous, repeated, empty or invalid workspace link fields are rejected: '+query);
 for(const href of ['javascript:alert(1)?workspace=org_1&notification=notice-1','data:text/plain,?workspace=org_1&notification=notice-1','file:///tmp/?workspace=org_1&notification=notice-1','ftp://product.example/?workspace=org_1&notification=notice-1','/work?workspace=org_1&notification=notice-1','not a URL'])equal(readWorkspaceLink(href),null,'Unsafe schemes and non-absolute URLs do not become workspace links');
 const bounded='https://product.example/?workspace=org_1&notification=notice-1&padding=';
 const maximumLink=bounded+'x'.repeat(4096-bounded.length);
 equal(readWorkspaceLink(maximumLink),{organisationId:'org_1',notificationId:'notice-1'},'A link at the documented length bound still resolves');
 equal(readWorkspaceLink(maximumLink+'x'),null,'An oversized link is rejected before parsing');

 // Clearing a consumed or rejected deep link must preserve application history, path and unrelated URL state.
 const previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
 const historyState={pane:'my-work',scroll:42},replacements=[];
 const fakeWindow={location:{href:'https://product.example/work?campaign=first&workspace=org_1&campaign=second&notification=notice-1&conversation=thread-1&view=notifications&keep=#activity'},history:{state:historyState,replaceState:(...args)=>replacements.push(args)}};
 try{
  Object.defineProperty(globalThis,'window',{configurable:true,writable:true,value:fakeWindow});
  clearWorkspaceLink();
  equal(replacements.length,1,'Clearing a workspace link replaces the current history entry once');
  check(replacements[0][0]===historyState,'Workspace-link cleanup preserves the existing history state object');
  equal(replacements[0][1],'','Workspace-link cleanup does not assign a browser title');
  equal(replacements[0][2],'/work?campaign=first&campaign=second&keep=#activity','Workspace-link cleanup preserves unrelated duplicate query keys, empty values, path and hash');
  fakeWindow.location.href='https://product.example/work?campaign=first#activity';
  clearWorkspaceLink();
  equal(replacements[1][2],'/work?campaign=first#activity','Cleanup remains safe when the URL has no workspace-link fields');
 }finally{if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);else delete globalThis.window;}
 console.log(`PASS: ${checks} specialist record-link API/PostgreSQL and client link checks.`);
} finally {
 try { for(const organisationId of organisations)await prisma.organisation.delete({where:{id:organisationId}});for(const user of users)await prisma.user.delete({where:{id:user.id}}); }
 finally { await app.close(); }
}
