'use client';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { api, json } from '@/lib/api';
import LegacyImportPanel from './LegacyImportPanel';
import DocumentIntelligencePanel from './DocumentIntelligencePanel';
import ProjectDocumentsPanel from './ProjectDocumentsPanel';
import ProjectOverviewContext from './ProjectOverviewContext';
import AnalysisRegistersPanel from './AnalysisRegistersPanel';
import DeliveryAnalysisPanel from './DeliveryAnalysisPanel';
import TraceabilityPanel from './TraceabilityPanel';
import ReleasePlanDialog from './ReleasePlanDialog';
import UatManagementPanel from './UatManagementPanel';
import ChangeImpactPanel from './ChangeImpactPanel';
import DeploymentOperationsPanel from './DeploymentOperationsPanel';
import StakeholderPortfolioPanel from './StakeholderPortfolioPanel';
import EvidenceCentrePanel from './EvidenceCentrePanel';
import BenefitsIntelligencePanel from './BenefitsIntelligencePanel';
import RequirementsQualityPanel from './RequirementsQualityPanel';
import ApprovalsPanel from './ApprovalsPanel';
import AssignedTaskDialog from './AssignedTaskDialog';
import ManagerTaskDialog from './ManagerTaskDialog';
import { requirementProgress } from '@/lib/requirement-progress';
import MyWorkPanel from './MyWorkPanel';
import NotificationsPanel from './NotificationsPanel';
import TaskUpdateAlerts from './TaskUpdateAlerts';
import type { TaskUpdate } from '@/lib/task-updates';
import ConversationsPanel from './ConversationsPanel';
import PrivateOpportunitiesPanel from './PrivateOpportunitiesPanel';
import PrivateChatPanel from './PrivateChatPanel';
import NotificationPreferences from './NotificationPreferences';
import OrganisationPanel from './OrganisationPanel';
import { readWorkspaceLink, clearWorkspaceLink } from '@/lib/workspace-link';
import FeedbackPanel from './FeedbackPanel';
import { workTabForEntity, workKindForEntity, type OpenWork, type WorkRecordKind, type WorkTarget } from '@/lib/work-links';
import ReportingStudioPanel from './ReportingStudioPanel';
import PersonalTrackingPanel from './PersonalTrackingPanel';
import PortfolioOverviewPanel from './PortfolioOverviewPanel';
import ExecutiveWorkspace, { hasExecutiveWorkspace } from './ExecutiveWorkspace';
import ProjectManagerHandoff from './ProjectManagerHandoff';
import AnalystTaskList from './AnalystTaskList';
import TaskStateBadge from './TaskStateBadge';
import { SupportingMaterialsPicker, readSupportingMaterials } from './SupportingMaterials';
import TaskReviewPanel from './TaskReviewPanel';
import ProjectAlertReceipts from './ProjectAlertReceipts';
import ClientProfilePanel from './ClientProfilePanel';
import MicrosoftButton from './MicrosoftButton';
import WorkbookPanel from './WorkbookPanel';
import RequirementDetail from './RequirementDetail';
import RetiredRequirements from './RetiredRequirements';
import RequirementFields from './RequirementFields';
import ReleaseWorkPanel from './ReleaseWorkPanel';
import ReleaseChecklist from './ReleaseChecklist';
import Icon, { type IconName } from './Icon';
import type { User, OrganisationMembership, Product, Feedback, Requirement, ActionItem, Release, Metric } from '@/lib/types';

type Tab='Client record'|'Conversations'|'Private chat'|'Private opportunities'|'Portfolio overview'|'My Work'|'Personal Tracking'|'Reporting Studio'|'Overview'|'Project Studio'|'Analysis registers'|'Delivery analysis'|'Document Intelligence'|'Project documents'|'Feedback'|'Requirements'|'Action items'|'Releases'|'Performance'|'Members'|'Digest'|'Audit'|'Migration'|'Notifications'|'Archived products'|'Traceability & assurance'|'UAT management'|'Change impact'|'Deployment operations'|'Stakeholder & portfolio'|'Initiative command'|'Evidence Centre'|'Benefits intelligence'|'Requirements quality'|'Approvals';
const navGroups:{label:string;items:Tab[]}[]=[{"label":"Home","items":["Overview","Portfolio overview","Client record"]},{"label":"My Work","items":["My Work","Action items","Conversations","Private chat","Private opportunities","Notifications"]},{"label":"Requirements","items":["Feedback","Requirements","Traceability & assurance"]},{"label":"Delivery","items":["Releases","Approvals","Project documents"]},{"label":"Reports","items":["Reporting Studio"]},{"label":"Settings","items":["Members","Archived products"]},{"label":"More tools","items":["Stakeholder & portfolio","Personal Tracking","Analysis registers","Change impact","Delivery analysis","Document Intelligence","Requirements quality","UAT management","Deployment operations","Evidence Centre","Benefits intelligence","Performance","Digest","Audit","Migration"]}];
const staffTabs = new Set<Tab>(['My Work', 'Conversations', 'Notifications', 'Private chat', 'Private opportunities']);
const navLabels:Record<string,string>={'Project Studio':'Initiatives & milestones','Feedback':'Client requests & feedback','Releases':'Sign-off','Action items':'Tasks','Members':'Organisation & team'};
const navIcons:Record<string,IconName>={'Client record':'file','Conversations':'message','Private chat':'message','Portfolio overview':'grid','My Work':'briefcase','Personal Tracking':'target','Overview':'home','Project Studio':'layers','Feedback':'message','Requirements':'file','Action items':'tasks','Releases':'release','Analysis registers':'file','Delivery analysis':'chart','Document Intelligence':'file','Project documents':'file','Traceability & assurance':'link','Requirements quality':'check','Approvals':'shield','UAT management':'check','Change impact':'layers','Deployment operations':'release','Stakeholder & portfolio':'users','Initiative command':'grid','Evidence Centre':'file','Benefits intelligence':'target','Reporting Studio':'chart','Performance':'chart','Digest':'clock','Members':'users','Notifications':'bell','Audit':'clock','Migration':'download','Archived products':'archive'};

const titleCase=(s:string)=>s==='TODO'?'Pending':s.replaceAll('_',' ').toLowerCase().replace(/\b\w/g,c=>c.toUpperCase());
const date=(s?:string|null)=>s?new Date(s).toLocaleDateString(): '—';
// Show overdue and urgent work first, then the nearest due dates. Never reorder the source task list.
const priorityTasks=(items:ActionItem[])=>{
 const now=Date.now();
 const priority:Record<string,number>={URGENT:4,HIGH:3,MEDIUM:2,LOW:1};
 const due=(item:ActionItem)=>item.dueAt?new Date(item.dueAt).getTime():Number.POSITIVE_INFINITY;
 return items.filter(item=>item.status!=='DONE').sort((a,b)=>{
  const overdueA=due(a)+86400000<now?1:0,overdueB=due(b)+86400000<now?1:0;
  return overdueB-overdueA||(priority[b.priority]||0)-(priority[a.priority]||0)||due(a)-due(b);
 }).slice(0,5);
};

export default function Workspace(){
 const [mobileNavOpen,setMobileNavOpen]=useState(false);
 const [sessionReady,setSessionReady]=useState(false); const [membershipsReady,setMembershipsReady]=useState(false);
 const menuButton=useRef<HTMLButtonElement>(null); const sidebar=useRef<HTMLElement>(null);
 useEffect(()=>{
  if(!mobileNavOpen)return;
  const mobile=window.matchMedia('(max-width: 800px)');
  if(!mobile.matches){setMobileNavOpen(false);return;}
  const overflow=document.body.style.overflow;document.body.style.overflow='hidden';
  sidebar.current?.querySelector<HTMLButtonElement>('.sidebar-close')?.focus();
  const onKey=(event:KeyboardEvent)=>{
   if(event.key==='Escape'){event.preventDefault();setMobileNavOpen(false);return;}
   if(event.key!=='Tab')return;
   const controls=Array.from(sidebar.current?.querySelectorAll<HTMLElement>('button:not(:disabled),select:not(:disabled),a[href]')||[]).filter(el=>el.getClientRects().length>0);
   const first=controls[0],last=controls[controls.length-1];
   if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
  };
  const onResize=()=>{if(!mobile.matches)setMobileNavOpen(false);};
  document.addEventListener('keydown',onKey);mobile.addEventListener('change',onResize);
  return()=>{document.body.style.overflow=overflow;document.removeEventListener('keydown',onKey);mobile.removeEventListener('change',onResize);menuButton.current?.focus();};
 },[mobileNavOpen]);
 const [expandedGroup,setExpandedGroup]=useState('Home'); const [showProductSettings,setShowProductSettings]=useState(false); const [token,setToken]=useState(''); const [user,setUser]=useState<User|null>(null); const [memberships,setMemberships]=useState<OrganisationMembership[]>([]); const [orgId,setOrgId]=useState(''); const [products,setProducts]=useState<Product[]>([]); const [productId,setProductId]=useState(''); const [tab,setTab]=useState<Tab>('Overview'); const [initialRegisterKind,setInitialRegisterKind]=useState<'decisions'|'risks'|'dependencies'|'stakeholders'|'issues'|'change-requests'>('decisions'); const [focusRecordId,setFocusRecordId]=useState(''); const [focusReviewId,setFocusReviewId]=useState('');
 const [managerTask,setManagerTask]=useState<{id:string;organisationId:string;productId:string}|null>(null);
 const [releaseDecisions,setReleaseDecisions]=useState<Record<string,string>>({});
 const [releasePlan,setReleasePlan]=useState<{scope:string;release?:Release;requirementId?:string}|null>(null);
 const [members,setMembers]=useState<any[]>([]); const [membersScope,setMembersScope]=useState(''); const [initiatives,setInitiatives]=useState<any[]>([]); const [workflowStages,setWorkflowStages]=useState<any[]>([]); const [workflowHistory,setWorkflowHistory]=useState<Record<string,any[]>>({}); const [editingWorkflow,setEditingWorkflow]=useState(false); const [editingInitiativeId,setEditingInitiativeId]=useState<string|null>(null); const [archivedProducts,setArchivedProducts]=useState<Product[]>([]); const [digestSnapshots,setDigestSnapshots]=useState<any[]>([]); const [selectedActionItems,setSelectedActionItems]=useState<string[]>([]); const [showCompletedTasks,setShowCompletedTasks]=useState(false); const [showFinishedInitiatives,setShowFinishedInitiatives]=useState(false); const [selectedRequirements,setSelectedRequirements]=useState<string[]>([]); const [feedback,setFeedback]=useState<Feedback[]>([]); const [requirements,setRequirements]=useState<Requirement[]>([]); const [actions,setActions]=useState<ActionItem[]>([]); const [releases,setReleases]=useState<Release[]>([]); const [metrics,setMetrics]=useState<Metric[]>([]); const [audit,setAudit]=useState<any[]>([]);
 const [showPrioritisation,setShowPrioritisation]=useState(false); const [recentReleaseId,setRecentReleaseId]=useState('');
 const [busy,setBusy]=useState(false); const [error,setError]=useState(''); const [notice,setNotice]=useState(''); const [authMode,setAuthMode]=useState<'choose'|'login'|'register'>('choose'); const [email,setEmail]=useState(''); const [password,setPassword]=useState(''); const [fullName,setFullName]=useState(''); const [showCreateOrg,setShowCreateOrg]=useState(false); const [showCreateProduct,setShowCreateProduct]=useState(false); const [orgName,setOrgName]=useState(''); const [newProduct,setNewProduct]=useState(''); const [memberEmail,setMemberEmail]=useState(''); const [memberRole,setMemberRole]=useState('CONTRIBUTOR'); const [selectedAction,setSelectedAction]=useState<string>(''); const [comments,setComments]=useState<any[]>([]); const [commentDraft,setCommentDraft]=useState(''); const [metricHistory,setMetricHistory]=useState<Record<string,any[]>>({}); const [editingProduct,setEditingProduct]=useState(false); const [editingMetricId,setEditingMetricId]=useState<string|null>(null); const [editingRecord,setEditingRecord]=useState<{kind:'feedback'|'requirement'|'action'|'release';item:any}|null>(null);
 const [selectedRequirement,setSelectedRequirement]=useState(''); const [draftRequirementId,setDraftRequirementId]=useState(''); const taskFormLaunch=useRef(false); const taskDialog=useRef<HTMLDialogElement>(null); const requirementDialog=useRef<HTMLDialogElement>(null); const [taskSeed,setTaskSeed]=useState<{ feedbackId?:string; title?:string }|null>(null); const [recordRevision,setRecordRevision]=useState(0);
 const [initialDeliveryKind,setInitialDeliveryKind]=useState<'process-analyses'|'test-cases'|'benefits'>('process-analyses');
 const incomingLink=useRef<ReturnType<typeof readWorkspaceLink>>(null); const incomingAttempt=useRef('');
 const analystLanding=useRef('');
 const initialLanding=useRef('');
 const [loadedScope,setLoadedScope]=useState(''); const [focusTrackerId,setFocusTrackerId]=useState('');
 const scope=`${token}:${orgId}:${productId}`; const scopeRef=useRef(scope); scopeRef.current=scope;
 const refreshVersion=useRef(0); const refreshController=useRef<AbortController|null>(null); const operationVersion=useRef(0);
 const pendingNavigation=useRef<{scope:string;tab:Tab;id:string;trackerId:string;registerKind?:WorkRecordKind}|null>(null);
 const navigationVersion=useRef(0); const discussion=useRef<{scope:string;id:string;controller:AbortController}|null>(null);
 const isStaff=memberships.find(member=>member.organisation.id===orgId)?.businessRole==='STAFF';
 const [reviewOpenRequest,setReviewOpenRequest]=useState(0);
 const [staffTask,setStaffTask]=useState<{id:string;workspace:string}|null>(null);
 const staffWorkspace=token+':'+orgId;
 const openAssignedTask=(id:string)=>setStaffTask({id,workspace:staffWorkspace});
 const organisationOnly=['Client record','Portfolio overview','Migration','Notifications','Archived products','Members'].includes(tab);
 const workspaceReady=isStaff||loadedScope===scope;
 useEffect(()=>{if(tab!=='Action items')setFocusReviewId('');},[tab]);
 useEffect(()=>{scopeRef.current=scope;return()=>{scopeRef.current='';refreshController.current?.abort();discussion.current?.controller.abort();};},[scope]);
 useEffect(()=>{setRecentReleaseId('');setSelectedRequirement('');setDraftRequirementId('');setTaskSeed(null);taskFormLaunch.current=false;setSelectedAction('');setComments([]);setCommentDraft('');discussion.current?.controller.abort();discussion.current=null;setEditingRecord(null);setManagerTask(null);setEditingProduct(false);setShowProductSettings(false);setSelectedRequirements([]);setSelectedActionItems([]);setShowCompletedTasks(false);setShowFinishedInitiatives(false);setFocusRecordId('');setFocusReviewId('');setFocusTrackerId('');setError('');setNotice('');setBusy(false);setMetricHistory({});setWorkflowHistory({});},[scope]);
 const run=useCallback(async<T,>(fn:()=>Promise<T>)=>{
  const currentScope=scopeRef.current,operation=++operationVersion.current;
  setBusy(true);setError('');setNotice('');setRecentReleaseId('');
  try{const result=await fn();return scopeRef.current===currentScope?result:undefined;}
  catch(error){if(scopeRef.current===currentScope)setError(error instanceof Error?error.message:'Something went wrong.');return undefined;}
  finally{if(scopeRef.current===currentScope&&operationVersion.current===operation)setBusy(false);}
 },[]);
 const loadMemberships=useCallback(async(t:string)=>{
  const next=await api<OrganisationMembership[]>('/organisations',{},undefined,t);
  if(sessionStorage.getItem('product-os-token')!==t)return;
  const link=readWorkspaceLink(window.location.href);incomingLink.current=link;incomingAttempt.current='';
  const target=next.find(item=>item.organisation.id===link?.organisationId);
  if(!next.length){
   const pending=await api<{organisationId:string|null}>('/company-join/pending',{},undefined,t);
   if(sessionStorage.getItem('product-os-token')!==t)return;
   if(pending.organisationId){window.location.replace('/company-request/'+encodeURIComponent(pending.organisationId));return;}
  }
  const first=target||next.find(item=>item.companySetupOnly)||next.find(item=>item.organisation.isPersonal===false)||next[0];
  if(initialLanding.current!==t&&first){
   initialLanding.current=t;
   setTab(target&&link?.view==='team'&&['OWNER','ADMIN','ROLE_ADMIN'].includes(target.role)?'Members':
    first.companySetupOnly||first.role==='ROLE_ADMIN'?'Members':first.businessRole==='STAFF'?'My Work':'Overview');
  }
  setMemberships(next);setOrgId(current=>target?.organisation.id||(next.some(item=>item.organisation.id===current)?current:(first?.organisation.id||'')));
  if(!next.length&&!link)setShowCreateOrg(true);
  setMembershipsReady(true);
 },[]);
 useEffect(()=>{
  const t=sessionStorage.getItem('product-os-token');if(!t){setSessionReady(true);return;}
  const controller=new AbortController();setToken(t);
  api<User>('/auth/me',{signal:controller.signal},undefined,t).then(async next=>{
   if(controller.signal.aborted||sessionStorage.getItem('product-os-token')!==t)return;
   setUser(next);await loadMemberships(t);
  }).catch(()=>{if(!controller.signal.aborted&&sessionStorage.getItem('product-os-token')===t){sessionStorage.removeItem('product-os-token');setToken('');}}).finally(()=>{if(!controller.signal.aborted)setSessionReady(true);});
  return()=>controller.abort();
 },[loadMemberships]);
 useEffect(()=>{
  setProducts([]);if(!token||!orgId)return;
  const current=memberships.find(item=>item.organisation.id===orgId);
  if(current?.companySetupOnly||current?.role==='ROLE_ADMIN'||hasExecutiveWorkspace(current)){setProductId('');return;}
  const controller=new AbortController();
  api<Product[]>('/products',{signal:controller.signal},orgId,token).then(next=>{
   if(controller.signal.aborted)return;
   const assigned = current?.businessRole === 'BUSINESS_ANALYST' && user?.id
     ? next.find(item => item.leadAnalystId === user.id || item.assistantAnalystId === user.id) : undefined;
   setProducts(next);
   const lastProject = user?.id ? sessionStorage.getItem('product-os-analyst-project:'+user.id+':'+orgId) : null;
   const resume = current?.businessRole === 'BUSINESS_ANALYST' ? next.find(item=>item.id===lastProject) : undefined;
   setProductId(active=>next.some(item=>item.id===active)?active:(resume?.id||assigned?.id||next[0]?.id||''));
   const handoffKey=token+':'+orgId;
   if((assigned||resume) && analystLanding.current!==handoffKey && !incomingLink.current){
    analystLanding.current=handoffKey;
    setTab('Requirements');
   }

  }).catch(error=>{if(!controller.signal.aborted)setError(error.message);});
  return()=>controller.abort();
 },[token,orgId,memberships,user?.id]);
 const refresh=useCallback(async()=>{
  if(isStaff||!token||!orgId||!productId||scopeRef.current!==scope)return;
  const request=++refreshVersion.current;refreshController.current?.abort();
  const controller=new AbortController();refreshController.current=controller;
  try{
   const options={signal:controller.signal};
   const [f,r,a,rel,m,log]=await Promise.all([
    api<Feedback[]>(`/products/${productId}/feedback`,options,orgId,token),api<Requirement[]>(`/products/${productId}/requirements`,options,orgId,token),
    api<ActionItem[]>(`/products/${productId}/action-items`,options,orgId,token),api<Release[]>(`/products/${productId}/releases`,options,orgId,token),
    api<Metric[]>(`/products/${productId}/metrics`,options,orgId,token),api<any[]>('/audit?limit=50',options,orgId,token)
   ]);
   if(controller.signal.aborted||scopeRef.current!==scope||refreshVersion.current!==request)return;
   setFeedback(f);setRequirements(r);setActions(a);setReleases(rel);setMetrics(m);setAudit(log);setLoadedScope(scope);setRecordRevision(value=>value+1);
  }catch(error){if(!controller.signal.aborted&&scopeRef.current===scope)throw error;}
 },[token,orgId,productId,scope,isStaff]);
 useEffect(()=>{refresh().catch(error=>setError(error.message));return()=>refreshController.current?.abort();},[refresh]);
 const refreshActivity=useCallback(async()=>{if(scopeRef.current===scope)setRecordRevision(value=>value+1);},[scope]);
 useEffect(()=>{
  const pending=pendingNavigation.current;if(!workspaceReady||pending?.scope!==scope)return;
  setFocusRecordId(pending.id);setFocusTrackerId(pending.trackerId);applyRecordKind(pending.registerKind);if(pending.tab==='Requirements')setSelectedRequirement(pending.id);setTab(pending.tab);pendingNavigation.current=null;
 },[scope,workspaceReady]);
 useEffect(()=>{
  if(!workspaceReady||!focusRecordId||!['Releases','Action items'].includes(tab))return;
  const element=document.getElementById(`${tab==='Releases'?'release':'action'}-record-${focusRecordId}`);
  element?.focus({preventScroll:true});element?.scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'center'});
 },[tab,focusRecordId,workspaceReady,releases,actions,showCompletedTasks]);
 useEffect(()=>{if(tab==='Action items'&&workspaceReady&&focusRecordId&&actions.some(a=>a.id===focusRecordId&&a.status==='DONE'))setShowCompletedTasks(true);},[tab,workspaceReady,focusRecordId,actions]);
 useEffect(()=>{
  if(!taskFormLaunch.current||!workspaceReady||tab!=='Action items')return;
  const dialog=taskDialog.current;
  if(!dialog)return;
  taskFormLaunch.current=false;
  if(!dialog.open)dialog.showModal();
  dialog.querySelector<HTMLInputElement>('input[name="title"]')?.focus({preventScroll:true});
 },[tab,draftRequirementId,taskSeed,workspaceReady]);
 useEffect(()=>{
  setMembers([]);setMembersScope('');if(!token||!orgId||(isStaff&&(!productId||tab!=='Conversations')))return;
  const controller=new AbortController(),key=token+':'+orgId;
  const url=isStaff?`/products/${productId}/conversations/members`:`/organisations/${orgId}/members`;
  api<any[]>(url,{signal:controller.signal},orgId,token).then(next=>{if(!controller.signal.aborted){setMembers(next);setMembersScope(key);}}).catch(error=>{if(!controller.signal.aborted)setError(error.message);});
  return()=>controller.abort();
 },[token,orgId,isStaff,isStaff?productId:'',isStaff?tab:'']);
 useEffect(()=>{
  setArchivedProducts([]);if(isStaff||!token||!orgId||tab!=='Archived products')return;const controller=new AbortController();
  api<Product[]>('/products/archived',{signal:controller.signal},orgId,token).then(next=>{if(!controller.signal.aborted)setArchivedProducts(next);}).catch(error=>{if(!controller.signal.aborted)setError(error.message);});
  return()=>controller.abort();
 },[token,orgId,tab,isStaff]);
 useEffect(()=>{
  setInitiatives([]);setWorkflowStages([]);setDigestSnapshots([]);if(isStaff||!token||!orgId||!productId)return;
  const controller=new AbortController(),options={signal:controller.signal};
  Promise.all([api<any[]>(`/products/${productId}/digest-snapshots`,options,orgId,token),api<any[]>(`/products/${productId}/initiatives`,options,orgId,token),api<any[]>(`/products/${productId}/workflow-stages`,options,orgId,token)])
   .then(([snapshots,initiatives,stages])=>{if(!controller.signal.aborted&&scopeRef.current===scope){setDigestSnapshots(snapshots);setInitiatives(initiatives);setWorkflowStages(stages);}})
   .catch(error=>{if(!controller.signal.aborted&&scopeRef.current===scope)setError(error.message);});
  return()=>controller.abort();
 },[token,orgId,productId,scope,isStaff]);
 const currentOrg=memberships.find(m=>m.organisation.id===orgId); const currentProduct=products.find(p=>p.id===productId);
 const isManager=currentOrg?.businessRole==='PROJECT_MANAGER';
 const isAnalyst=currentOrg?.businessRole==='BUSINESS_ANALYST';
 const companyWorkspace=currentOrg?.organisation.isPersonal===false;
 const [managerShare,setManagerShare]=useState<{ scope:string; available:boolean }|null>(null);
 const managerShareScope=isManager&&companyWorkspace&&token?token+':'+orgId:'';
 const canShowSharedOpportunities=companyWorkspace&&(!isManager||(managerShareScope!==''&&managerShare?.scope===managerShareScope&&managerShare.available));
 useEffect(()=>{
  if(!managerShareScope)return;
  const controller=new AbortController(); let waiting=false;
  async function checkShares(){
   if(waiting||document.visibilityState==='hidden')return;
   waiting=true;
   try{
    const result=await api<{available:boolean}>('/private-opportunities/shared-status',{signal:controller.signal},orgId,token);
    if(!controller.signal.aborted)setManagerShare({scope:managerShareScope,available:result.available});
   }catch{/* Fail closed on the first check; keep the last verified state on a network error. */}
   finally{waiting=false;}
  }
  void checkShares();
  const interval=window.setInterval(checkShares,15000);
  window.addEventListener('focus',checkShares);
  document.addEventListener('visibilitychange',checkShares);
  return()=>{controller.abort();window.clearInterval(interval);window.removeEventListener('focus',checkShares);document.removeEventListener('visibilitychange',checkShares);};
 },[managerShareScope,orgId,token]);
 useEffect(()=>{
  if(isManager&&tab==='Private opportunities'&&managerShare?.scope===managerShareScope&&!managerShare.available)setTab('My Work');
 },[isManager,tab,managerShare,managerShareScope]);
 const isRoleAdmin=currentOrg?.role==='ROLE_ADMIN';
 const companySetupOnly=currentOrg?.companySetupOnly===true;
 const executiveMode=!companySetupOnly&&hasExecutiveWorkspace(currentOrg);
 useEffect(()=>{if(isRoleAdmin&&tab!=='Members')setTab('Members');else if(isStaff&&!staffTabs.has(tab))setTab('My Work');},[isRoleAdmin,isStaff,tab]);
 useEffect(()=>{setStaffTask(null);},[staffWorkspace]);
 const workspaceNavGroups=(isManager||isAnalyst)?navGroups.flatMap(group=>{
  if(group.label==='More tools')return [];
  const tools:Tab[]=group.label==='Delivery'?['UAT management','Evidence Centre',...(isAnalyst?['Document Intelligence' as Tab]:[])]
    : isAnalyst&&group.label==='Requirements'?['Analysis registers','Requirements quality']
    : isAnalyst&&group.label==='My Work'?['Personal Tracking']
    : isAnalyst&&group.label==='Settings'?['Audit','Migration']
    : isAnalyst&&group.label==='Home'?['Stakeholder & portfolio']:[];
  return [{...group,items:[...group.items,...tools]}];
 }):navGroups;
 useEffect(()=>{const group=workspaceNavGroups.find(g=>g.items.includes(tab));if(group)setExpandedGroup(group.label);setMobileNavOpen(false);},[tab,orgId,productId,isManager,isAnalyst]);
 const canWrite=['OWNER','ADMIN','PRODUCT_MANAGER','CONTRIBUTOR'].includes(currentOrg?.role||'');
 const roleHome = currentOrg?.businessRole==='STAFF' ? { kind:'staff', label:'Staff', tab:'My Work', icon:'tasks', message:'See the work assigned to you and the requirements behind it.' } as const
  : currentOrg?.businessRole==='BUSINESS_ANALYST' ? { kind:'analyst', label:'Business Analyst', tab:'Overview', icon:'file', message:'Capture requirements, connect action points and hand projects to their delivery lead.' } as const
  : currentOrg?.businessRole==='PROJECT_MANAGER' ? { kind:'manager', label:'Project Manager', tab:'Overview', icon:'briefcase', message:'Lead your assigned projects, review work and resolve blockers.' } as const
  : null;
 const canStartProject=canWrite&&roleHome?.kind!=='staff';

 const canAccessProjectDocuments=!isRoleAdmin&&(['CEO','CIO','EXECUTIVE','BUSINESS_ANALYST'].includes(currentOrg?.businessRole||'')||(currentOrg?.businessRole==='PROJECT_MANAGER'&&currentProduct?.projectManagerId===user?.id));
 const workbookControl=<WorkbookPanel key={`${orgId}:${productId}:${token}`} productId={productId} productName={currentProduct?.name||'this product'} organisationId={orgId} token={token} canWrite={canWrite} onImported={refresh} onOpenRelease={id=>{setFocusRecordId(id);setTab('Releases');}}/>;
 const mutate=async(path:string,method:string,body:unknown,after=refresh)=>{const result=await run(()=>api(path,json(method,body),orgId,token));if(result!==undefined){const drafts=(result as {releaseDrafts?:{id:string;version:string}[]}|null)?.releaseDrafts;if(drafts?.length){setNotice(drafts.length===1?`Saved. Release ${drafts[0].version} created.`:`Saved. ${drafts.length} release drafts created.`);setRecentReleaseId(drafts[0].id);}else{setNotice('Saved successfully.');}try{await after();}catch{setError('Your change was saved. Refresh the page to load the latest records.');}}return result;};
 function applyRecordKind(kind?:WorkRecordKind){
  if(!kind)return;
  if(kind==='process-analyses'||kind==='test-cases'||kind==='benefits')setInitialDeliveryKind(kind);
  else setInitialRegisterKind(kind);
 }
 const openWorkspaceRecord=async(target:Tab,id='',targetProductId=productId,trackerId='',registerKind?:WorkRecordKind)=>{
  if(scopeRef.current!==scope)return;
  if(target==='Project Studio'||target==='Initiative command'){setTab('Overview');return;}
  if(isStaff&&!staffTabs.has(target)){
   if(target==='Action items'&&id){setStaffTask({id,workspace:staffWorkspace});setTab('My Work');setMobileNavOpen(false);}
   else setTab('My Work');
   return;
  }
  incomingLink.current=null;clearWorkspaceLink();
  const request=++navigationVersion.current;
  try{
   if(targetProductId&&!products.some(product=>product.id===targetProductId)){
    const latest=await api<Product[]>('/products',{},orgId,token);
    if(scopeRef.current!==scope||request!==navigationVersion.current)return;
    setProducts(latest);
    if(!latest.some(product=>product.id===targetProductId)){setError('This product is no longer available in the selected workspace.');return;}
   }
   const targetScope=`${token}:${orgId}:${targetProductId}`;
   if(targetProductId && currentOrg?.businessRole==='BUSINESS_ANALYST' && user?.id)sessionStorage.setItem('product-os-analyst-project:'+user.id+':'+orgId,targetProductId);
   if(targetProductId!==productId){pendingNavigation.current={scope:targetScope,tab:target,id,trackerId,registerKind};setProductId(targetProductId);}
   setFocusRecordId(id);setFocusTrackerId(trackerId);applyRecordKind(registerKind);if(target==='Requirements')setSelectedRequirement(id);setTab(target);setMobileNavOpen(false);
   if(targetProductId===productId&&id&&['Action items','Feedback','Releases','Requirements'].includes(target))await refresh();
  }catch(error){if(scopeRef.current===scope&&request===navigationVersion.current)setError(error instanceof Error?error.message:'Could not open the linked record.');}
 };
 const openWork:OpenWork=(target,id,product,tracker,kind)=>{void openWorkspaceRecord(target,id,product,tracker,kind);};
 const openNotificationTask=(target:WorkTarget,type:TaskUpdate['type'])=>{
  if(type==='ACTION_ASSIGNED'){openAssignedTask(target.entityId);return;}
  setFocusReviewId(target.entityId);setReviewOpenRequest(value=>value+1);openWork('Action items','',target.productId);
 };
 const openTarget=(type:string,id:string,targetProductId?:string)=>{const target=workTabForEntity(type);if(target)openWork(target,id,targetProductId,undefined,workKindForEntity(type));};
 useEffect(()=>{
  const link=incomingLink.current;if(!link||!token||!user||!memberships.length||!orgId)return;
  if(orgId===link.organisationId&&(link.view==='home'||link.view==='team')){incomingLink.current=null;return;}
  if((executiveMode||companySetupOnly)&&orgId===link.organisationId){incomingLink.current=null;clearWorkspaceLink();return;}
  const key=token+':'+link.organisationId+':'+(link.notificationId||link.conversationId||link.view);if(incomingAttempt.current===key)return;
  if(!memberships.some(item=>item.organisation.id===link.organisationId)){incomingAttempt.current=key;incomingLink.current=null;clearWorkspaceLink();setError('This link belongs to a workspace you cannot access with this account.');return;}
  if(orgId!==link.organisationId)return;
  incomingAttempt.current=key;const controller=new AbortController(),request=++navigationVersion.current;
  const runLink=async()=>{
   try{
    let target:WorkTarget|null=null, acknowledgementNeeded=false;
    if(link.notificationId){const resolved=await api<{available:boolean;target:WorkTarget|null;acknowledgementNeeded?:boolean}>(`/notifications/${link.notificationId}/target`,{signal:controller.signal},orgId,token);target=resolved.target;acknowledgementNeeded=Boolean(resolved.acknowledgementNeeded);}
    else if(link.conversationId){const detail=await api<{conversation:{id:string;productId:string}}>(`/conversations/${link.conversationId}`,{signal:controller.signal},orgId,token);target={entityType:'Conversation',entityId:detail.conversation.id,productId:detail.conversation.productId};}
    if(controller.signal.aborted||scopeRef.current!==scope||request!==navigationVersion.current)return;
    if(link.notificationId){await api(`/notifications/${link.notificationId}/read`,{...json('PATCH',{}),signal:controller.signal},orgId,token);if(controller.signal.aborted||scopeRef.current!==scope||request!==navigationVersion.current)return;setRecordRevision(value=>value+1);}
    incomingLink.current=null;clearWorkspaceLink();
    if(acknowledgementNeeded&&link.notificationId){await openWorkspaceRecord('Notifications',link.notificationId,'');return;}
    const destination=target&&workTabForEntity(target.entityType);
    if(target&&destination){await openWorkspaceRecord(destination,target.entityType==='PersonalTracker'?'':target.entityId,target.productId,target.entityType==='PersonalTracker'?target.entityId:target.trackerId,workKindForEntity(target.entityType));}
    else await openWorkspaceRecord('Notifications',link.notificationId||'');
   }catch(error){if(!controller.signal.aborted&&scopeRef.current===scope){incomingLink.current=null;clearWorkspaceLink();setError(error instanceof Error?error.message:'This link is no longer available.');}}
  };void runLink();return()=>{controller.abort();if(incomingLink.current===link)incomingAttempt.current='';};
 },[token,user?.id,memberships,orgId,scope,executiveMode,companySetupOnly]);
 const openRelease=(id:string)=>openWork('Releases',id);
 const openReleasePlan=(release?:Release,requirementId?:string)=>{setError('');setReleasePlan({scope,release,requirementId});};
 const openRequirementRelease=(release?:Release|null,requirementId?:string)=>{
  if(!release){openWork('Releases');openReleasePlan(undefined,requirementId);return;}
  if(release.status==='PLANNING'&&release.uatRequired&&!release.uatReady){openWork('UAT management', release.uatCycleId||'');return;}
  openRelease(release.id);
 };
 const releaseActionLabel=(release?:Release|null)=>release?.status==='PLANNING'&&release.uatRequired&&!release.uatReady?'Open UAT':release?'Open release':'Plan release';

 const openActionDiscussion=async(id:string)=>{
  discussion.current?.controller.abort();const request={scope,id,controller:new AbortController()};discussion.current=request;
  setSelectedAction(id);setComments([]);setCommentDraft('');
  try{const rows=await api<any[]>(`/action-items/${id}/comments`,{signal:request.controller.signal},orgId,token);if(scopeRef.current===scope&&discussion.current===request)setComments(rows);}
  catch(error){if(!request.controller.signal.aborted&&scopeRef.current===scope&&discussion.current===request)setError(error instanceof Error?error.message:'Could not load this discussion.');}
 };
 const addActionComment=async(e:React.FormEvent)=>{
  e.preventDefault();if(!selectedAction||!commentDraft.trim())return;const request=discussion.current;
  const created=await run(()=>api<any>(`/action-items/${selectedAction}/comments`,json('POST',{body:commentDraft}),orgId,token));
  if(created&&discussion.current===request){setComments(value=>[...value,created]);setCommentDraft('');}
 };
 const loadMetricHistory=async(id:string)=>{
  try{const rows=await api<any[]>(`/metrics/${id}/history`,{},orgId,token);if(scopeRef.current===scope)setMetricHistory(value=>({...value,[id]:rows}));}
  catch(error){if(scopeRef.current===scope)setError(error instanceof Error?error.message:'Could not load metric history.');}
 };
 const signIn=async(e:React.FormEvent)=>{e.preventDefault();const result=await run(()=>api<any>(`/auth/${authMode==='login'?'login':'register'}`,json('POST',{email,password,...(authMode==='register'?{name:fullName}:{})})));if(result){sessionStorage.setItem('product-os-token',result.accessToken);setToken(result.accessToken);setUser(result.user);await loadMemberships(result.accessToken);setPassword('');}};
 const signOut=()=>{setAuthMode('login');setMembershipsReady(false);initialLanding.current='';setTab('Overview');setMobileNavOpen(false);sessionStorage.removeItem('product-os-token');setToken('');setUser(null);setMemberships([]);setOrgId('');setProducts([]);setProductId('');};
 const createOrg=async(e:React.FormEvent)=>{e.preventDefault();const r=await run(()=>api<any>('/organisations',json('POST',{name:orgName,kind:'personal'}),undefined,token));if(r){setOrgName('');setShowCreateOrg(false);await loadMemberships(token);setOrgId(r.organisation.id);}};
 const createProduct=async(e:React.FormEvent)=>{
  e.preventDefault();if(!canStartProject||!newProduct.trim()||busy)return;const expected=scope;
  const result=await run(()=>api<Product>('/products',json('POST',{name:newProduct.trim()}),orgId,token));
  if(!result||scopeRef.current!==expected)return;
  setNewProduct('');setShowCreateProduct(false);
  try{const updated=await api<Product[]>('/products',{},orgId,token);if(scopeRef.current!==expected)return;
    setProducts(updated);setProductId(result.id);setTab('Overview');
  }catch{if(scopeRef.current===expected)setError('Project created. Refresh to load the updated project list.');}
 };
 const exportBackup=async()=>{if(!productId)return;const payload={schemaVersion:1,exportedAt:new Date().toISOString(),organisation:currentOrg?.organisation,product:currentProduct,feedback,requirements,actionItems:actions,releases,metrics,initiatives,workflowStages};const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`product-os-${(currentProduct?.name||'workspace').toLowerCase().replace(/[^a-z0-9]+/g,'-')}-backup.json`;a.click();URL.revokeObjectURL(url);};

 const isProjectManager=Boolean(currentProduct?.projectManagerId&&currentProduct.projectManagerId===user?.id);
 const previousTab=useRef(tab);
 useEffect(()=>{
  const enteredOverview=previousTab.current!=='Overview'&&tab==='Overview';
  previousTab.current=tab;
  if(enteredOverview&&isProjectManager)void refresh().catch(error=>setError(error.message));
 },[tab,isProjectManager,refresh]);
 useEffect(()=>{if(tab!=='Action items'){setTaskSeed(null);setDraftRequirementId('');}},[tab]);
 const assignmentMembers=members.filter(member=>member.user?.email&&member.role!=='ROLE_ADMIN'&&(member.userId!==currentProduct?.projectManagerId||isProjectManager));
 const memberForAssignment=(email:FormDataEntryValue|null)=>assignmentMembers.find(member=>member.user.email.toLowerCase()===String(email||'').trim().toLowerCase());
 const assignmentInput=(id:string,disabled=false)=><label>Assignee<input type="email" name="assigneeEmail" list="task-assignee-members" disabled={disabled} defaultValue={assignmentMembers.find(member=>member.userId===id)?.user.email||''} placeholder="Choose a teammate or enter their email" /></label>;
 const isManagedSharedTask=(task:ActionItem)=>task.visibility==='SHARED'&&Boolean(currentProduct?.projectManagerId);
 const myOpenTasks=actions.filter(task=>task.assigneeId===user?.id&&task.status!=='DONE').length;
 const nextProjectStep=(()=>{
  const role=currentOrg?.businessRole;
  if(role==='STAFF')return {label:'Open my work',description:myOpenTasks ? `${myOpenTasks} open ${myOpenTasks===1?'task is':'tasks are'} assigned to you in this project.` : 'No open tasks assigned to you in this project.',open:()=>setTab('My Work')};
  if(role==='BUSINESS_ANALYST'&&canWrite){
   if(!requirements.length)return {label:'Add project requirements',description:'Write down what the team needs to deliver.',open:()=>setTab('Requirements')};
   if(!currentProduct?.projectManagerId)return {label:'Go to project ownership',description:'Hand the project over to a designated manager.',open:()=>{const ownership=document.getElementById('project-ownership');(ownership?.querySelector('select')||ownership)?.focus();}};
  }
  return null;
 })();
 function clearTaskDraft(){
  taskFormLaunch.current=false;setTaskSeed(null);setDraftRequirementId('');
  taskDialog.current?.querySelector('form')?.reset();
 }
 function launchActionPoint(requirementId='', feedback?:Feedback){
  setError('');setFocusRecordId('');setDraftRequirementId(requirementId);
  setTaskSeed(feedback?{feedbackId:feedback.id,title:feedback.text.trim().slice(0,180)}:{});
  taskFormLaunch.current=true;setTab('Action items');
 }
 const sharedTasks=actions.filter(task=>task.visibility==='SHARED');
 const tasksById=new Map(sharedTasks.map(task=>[task.id,task]));
 const requirementTaskProgress=requirementProgress(actions);
 const tasksComplete=(id:string)=>{const p=requirementTaskProgress.get(id);return !!p&&p.total===p.done;};
 const releaseScope=(id:string)=>{
  const linked=requirements.filter(requirement=>requirement.releaseId===id||requirement.release?.id===id);
  return {total:linked.length,completed:linked.filter(requirement=>tasksComplete(requirement.id)||(!requirementTaskProgress.has(requirement.id)&&requirement.status==='SHIPPED')).length};
 };
 const releaseDecisionWait=(release:Release)=>{
  const linked=releaseScope(release.id);
  if(linked.completed<linked.total)return `${linked.completed} of ${linked.total} release requirements complete`;
  if(release.uatRequired&&!release.uatReady)return 'Required UAT must pass and be accepted';
  return '';
 };
 const renderTaskCards=(status:string)=>actions.filter(a=>a.status===status).map(a=>{const dependency=tasksById.get(a.dependsOnTaskId||'');return <div id={`action-record-${a.id}`} tabIndex={-1} className={`task-card ${focusRecordId===a.id?'task-card-focused':''}`} key={a.id}><div className="task-top">{a.status!=='DONE'&&<label className="task-select"><input type="checkbox" disabled={isManagedSharedTask(a)&&!isProjectManager} checked={selectedActionItems.includes(a.id)} onChange={e=>setSelectedActionItems(v=>e.target.checked?[...v,a.id]:v.filter(id=>id!==a.id))}/> Select</label>}<TaskStateBadge status={a.status}/>{a.priority==='URGENT'&&<span className="pill red">Urgent</span>}<span className={`small-text ${a.status!=='DONE'&&a.dueAt&&new Date(a.dueAt).getTime()+86400000<Date.now()?'overdue-label':'muted'}`}>{a.status!=='DONE'&&a.dueAt&&new Date(a.dueAt).getTime()+86400000<Date.now()?'Overdue · ':''}{a.startAt?`Start ${date(a.startAt)} · `:''}{a.dueAt?`Due ${date(a.dueAt)}`:'No due date'}</span></div>{a.visibility==='SHARED'&&a.assigneeId===user?.id?<button type="button" className="text-button" onClick={()=>openAssignedTask(a.id)}><b>{a.title}</b></button>:isProjectManager&&a.visibility==='SHARED'?<button type="button" className="text-button" onClick={()=>setManagerTask({id:a.id,organisationId:orgId,productId})}><b>{a.title}</b></button>:<b>{a.title}</b>}{a.description&&<p>{a.description}</p>}<p className="task-meta">{a.assignee?.name||a.assignee?.email||a.assigneeLabel||'Unassigned'} · {a.visibility==='SHARED'?'Shared':'Private'}</p>{a.requirement&&<button type="button" className="text-button" onClick={()=>openWork('Requirements',a.requirement!.id)}>Requirement: {a.requirement.title}</button>}{a.feedbackId&&<button type="button" className="text-button" onClick={()=>openWork('Feedback',a.feedbackId!)}>Original client request or feedback</button>}{a.followUpAt&&<small className="task-meta">Follow up {date(a.followUpAt)}</small>}{a.status!=='DONE'&&<select disabled={!canWrite||busy||(isManagedSharedTask(a)&&!isProjectManager&&(a.assigneeId!==user?.id||a.status==='DONE'))} aria-label={`Status for task ${a.title}`} value={a.status} onChange={async e=>{const status=e.target.value;const updated=await mutate(`/action-items/${a.id}`,'PATCH',{status});if(updated&&status==='DONE'){setFocusRecordId('');setShowCompletedTasks(false);setSelectedActionItems(ids=>ids.filter(id=>id!==a.id));}}}>{['TODO','IN_PROGRESS','BLOCKED',...(isManagedSharedTask(a)&&a.status!=='DONE'?[]:['DONE'])].map(s=><option key={s} value={s}>{isProjectManager&&s==='TODO'?'Pending':titleCase(s)}</option>)}</select>}{a.visibility==='SHARED'&&<>{dependency&&<button type="button" className="text-button" onClick={()=>openWork('Action items',dependency.id)}>Depends on: {dependency.title} ({titleCase(dependency.status)})</button>}{a.status!=='DONE'&&canWrite&&(!isManagedSharedTask(a)||isProjectManager)&&sharedTasks.length>1&&<details className="task-extra"><summary>Task dependency</summary><label>Waiting on task<select aria-label={`Dependency for ${a.title}`} value={a.dependsOnTaskId||''} disabled={busy} onChange={e=>void mutate(`/action-items/${a.id}`,'PATCH',{dependsOnTaskId:e.target.value||null})}><option value="">No task dependency</option>{sharedTasks.filter(task=>task.id!==a.id).map(task=><option key={task.id} value={task.id}>{task.title}</option>)}</select></label></details>}</>}<div className="row-actions"><button className="text-button" type="button" disabled={a.status==='DONE'||!canWrite||(isManagedSharedTask(a)&&!isProjectManager)} onClick={()=>setEditingRecord({kind:'action',item:a})}>Edit task</button><button className="text-button" type="button" onClick={()=>openActionDiscussion(a.id)}>Discussion / comments</button></div></div>;});
 const approvalNoticeId=currentOrg?.approvalNoticeId;
 const approvalNotice=approvalNoticeId&&currentOrg&&<div className="alert success page-alert">
  <p role="status"><strong>Company access approved</strong><br/>{currentOrg.organisation.name} assigned you the {currentOrg.businessRole==='CEO'||currentOrg.businessRole==='CIO'?currentOrg.businessRole:titleCase(currentOrg.businessRole||'member')} role.</p>
  <button type="button" className="text-button" onClick={async()=>{
   const saved=await run(()=>api('/notifications/'+encodeURIComponent(approvalNoticeId)+'/read',json('PATCH',{}),orgId,token));
   if(saved)setMemberships(items=>items.map(item=>item.organisation.id===orgId?{...item,approvalNoticeId:null}:item));
  }}>Dismiss approval notice</button>
 </div>;
 const projectOverviewHeading=<section className="welcome-row"><div><div className="eyebrow">PROJECT OVERVIEW</div><h2>{currentProduct?.name}</h2><p className="muted">Requirements, tasks and releases for this project.</p></div><span className="pill green"><span className="status-dot" aria-hidden="true"/> Workspace active</span></section>;
 const projectOverview=workspaceReady&&<ProjectOverviewContext key={scope} productId={productId} organisationId={orgId} token={token}
   showDocuments={canAccessProjectDocuments}
   openDocument={id=>void openWorkspaceRecord('Project documents',id)}
   openDecision={id=>openWork('Analysis registers',id,productId,undefined,'decisions')}/>;
 const organisationPanel=user&&currentOrg&&<OrganisationPanel
   key={orgId}
   organisationId={orgId}
   organisationName={currentOrg.organisation.name} isPersonal={currentOrg.organisation.isPersonal}
   role={currentOrg.role} setupOnly={companySetupOnly}
   userId={user.id}
   token={token}
   members={membersScope===token+':'+orgId?members:[]}
   onMembersChanged={next=>{if(scopeRef.current===scope){setMembers(next);setMembersScope(token+':'+orgId);}}}
   onRenamed={name=>{if(scopeRef.current===scope)setMemberships(current=>current.map(member=>member.organisation.id===orgId?{...member,organisation:{...member.organisation,name}}:member));}}
   onLeft={async()=>{await loadMemberships(token);}}
 />;
 if(!sessionReady||(token&&!membershipsReady))return <main className="auth-shell"><p role="status">Opening your Product OS workspace…</p></main>;
 if(token&&user&&companySetupOnly)return <main className="company-owner-screen">
  <header className="company-owner-header">
   <div className="company-owner-brand"><div className="brand-mark" aria-hidden="true">P</div><strong>Product OS</strong><span>Company setup</span></div>
   <button className="secondary company-owner-signout" type="button" onClick={signOut}><Icon name="logout"/> Sign out</button>
   <div className="company-owner-heading"><h1>Organisation &amp; team</h1><p>Invite colleagues, approve requests and give each person the right role.</p></div>
  </header>
  {error&&<p className="alert error" role="alert">{error}</p>}
  {organisationPanel}
 </main>;
 if(token&&user&&executiveMode)return <ExecutiveWorkspace key={token+':'+orgId} user={user} token={token}
  organisationId={orgId} memberships={memberships} approvalNotice={approvalNotice} onSignOut={signOut} onSwitch={id=>{
   const target=memberships.find(item=>item.organisation.id===id);if(!target)return;
   setOrgId(id);setFocusRecordId('');setTab(target.businessRole==='STAFF'?'My Work':'Overview');
  }}/>;
 if(!token||!user)return <main className={authMode==='choose'?'auth-shell auth-landing':'auth-shell'}>
  <div className="auth-brand"><div className="brand-mark">P</div><div><b>Product OS</b><span>Product operations, in one place</span></div></div>
  <section className="auth-story">
   <div className="eyebrow">CLARITY FROM IDEA TO DELIVERY</div>{authMode==='choose'?<h1>Good work starts with a clear plan.</h1>:<h2>Good work starts with a clear plan.</h2>}<p>Bring your requirements, tasks and decisions together. Give your team a simpler way to move work forward.</p><div className="auth-highlights"><span><Icon name="file"/> Shape the requirement</span><span><Icon name="tasks"/> Connect the work</span><span><Icon name="chart"/> Track the outcome</span></div>
   {authMode==='choose'&&<>
    <div className="auth-choices" aria-label="Choose your workspace">
     <a className="auth-choice company" href="/company-setup" aria-labelledby="choose-company">
      <Icon name="users"/><strong id="choose-company">Set up a company workspace</strong>
      <span>Bring your team together and manage who can join.</span><Icon name="arrow" className="auth-choice-arrow"/>
     </a>
     <button type="button" className="auth-choice personal" onClick={()=>setAuthMode('register')} aria-labelledby="choose-personal">
      <Icon name="target"/><strong id="choose-personal">Create a personal workspace</strong>
      <span>Organise your own projects, requirements and tasks.</span><Icon name="arrow" className="auth-choice-arrow"/>
     </button>
    </div>
    <p className="auth-landing-sign-in">Already have an account? <button type="button" className="link" onClick={()=>setAuthMode('login')}>Sign in</button></p>
   </>}
  </section>
  {authMode!=='choose'&&<section className="auth-card">
   <button type="button" className="link auth-back" onClick={()=>{setAuthMode('choose');setError('');setPassword('');}}>← Back to workspace choices</button>
   <div className="eyebrow">YOUR PRODUCT WORKSPACE</div>
   <h1>{authMode==='login'?'Welcome back':'Create your workspace account'}</h1>
   <p className="muted">Manage feedback, prioritisation, delivery and outcomes without switching tools.</p>
   <form onSubmit={signIn} className="stack">{authMode==='register'&&<label>Full name<input autoComplete="name" value={fullName} onChange={e=>setFullName(e.target.value)} required placeholder="Your name"/></label>}<label>Email address<input type="email" autoComplete="username" spellCheck={false} value={email} onChange={e=>setEmail(e.target.value)} required placeholder="you@company.com"/></label><label>Password<input type="password" autoComplete={authMode==='register'?'new-password':'current-password'} minLength={authMode==='register'?12:1} value={password} onChange={e=>setPassword(e.target.value)} required placeholder={authMode==='register'?'At least 12 characters':'Your password'}/></label>{error&&<div className="alert error">{error}</div>}<button className="primary" disabled={busy}>{busy?'Please wait…':authMode==='login'?'Sign in':'Create account'}</button></form><MicrosoftButton label="Sign in with Microsoft" onToken={async entraAccessToken=>{const result=await api<any>('/auth/login/microsoft',json('POST',{entraAccessToken}));sessionStorage.setItem('product-os-token',result.accessToken);setToken(result.accessToken);setUser(result.user);await loadMemberships(result.accessToken);}}/><p className="switch-auth">{authMode==='login'?"Don't have an account?":"Already registered?"} <button className="link" onClick={()=>{setAuthMode(authMode==='login'?'register':'login');setError('');}}>{authMode==='login'?'Create account':'Sign in'}</button></p>
   <div className="auth-foot">Microsoft sign-in is available when your organisation has configured Entra and linked your account.</div>
  </section>}
 </main>;
 return <div className={`app-shell${mobileNavOpen?' nav-open':''}`}><a className="skip-link" href="#main-content">Skip to content</a>{mobileNavOpen&&<button className="sidebar-backdrop" type="button" tabIndex={-1} aria-label="Close navigation backdrop" onClick={()=>setMobileNavOpen(false)}/>}<aside ref={sidebar} id="workspace-navigation" className="sidebar" role={mobileNavOpen?'dialog':undefined} aria-modal={mobileNavOpen?true:undefined} aria-label="Workspace navigation"><div className="brand"><div className="brand-mark">P</div><div><b>Product OS</b><small>PRODUCT OPERATIONS</small></div><button type="button" className="icon-button sidebar-close" aria-label="Close navigation" onClick={()=>setMobileNavOpen(false)}><Icon name="close"/></button></div><div className="workspace-label">ORGANISATION</div><div className="select-wrap"><select aria-label="Workspace" value={orgId} onChange={e=>{incomingLink.current=null;clearWorkspaceLink();navigationVersion.current++;setProducts([]);setOrgId(e.target.value);setProductId('');pendingNavigation.current=null;}}>{memberships.map(m=><option key={m.organisation.id} value={m.organisation.id}>{m.organisation.name}</option>)}</select></div>{!isRoleAdmin&&<><div className="workspace-label product-label">PROJECT / PRODUCT</div><div className="select-wrap"><select aria-label="Active project or product" value={productId} onChange={e=>{incomingLink.current=null;clearWorkspaceLink();pendingNavigation.current=null;navigationVersion.current++;if(roleHome?.kind==='analyst'&&user?.id){const key='product-os-analyst-project:'+user.id+':'+orgId;if(e.target.value)sessionStorage.setItem(key,e.target.value);else sessionStorage.removeItem(key);}setProductId(e.target.value);}}><option value="">Select project</option>{products.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></div>{canStartProject&&<button type="button" className="secondary" onClick={()=>{setNewProduct('');setShowCreateProduct(true);setMobileNavOpen(false);}}>+ New project</button>}</>}<nav className="nav" aria-label="Workspace navigation">{workspaceNavGroups.filter(group=>(!isRoleAdmin||group.items.includes('Members'))&&(!isStaff||group.label==='My Work')).map(group=><div className="nav-group" key={group.label}><button type="button" className={group.items.includes(tab)?'active':''} aria-expanded={expandedGroup===group.label} onClick={()=>setExpandedGroup(v=>v===group.label?'':group.label)}><span>{group.label}</span><Icon name="chevron" className={expandedGroup===group.label?'nav-chevron is-expanded':'nav-chevron'}/></button>{expandedGroup===group.label&&group.items.filter(t=>(!isStaff||staffTabs.has(t))&&(!isRoleAdmin||t==='Members')&&(t!=='Migration'||roleHome?.kind!=='staff')&&(t!=='Private chat'||companyWorkspace)&&(t!=='Private opportunities'||canShowSharedOpportunities)&&(t!=='Client record'||currentOrg?.businessRole==='BUSINESS_ANALYST')&&(t!=='Project documents'||canAccessProjectDocuments)).map(t=><button key={t} type="button" onClick={()=>{incomingLink.current=null;clearWorkspaceLink();pendingNavigation.current=null;navigationVersion.current++;setFocusRecordId('');setFocusTrackerId('');setSelectedRequirement('');setTab(t);setMobileNavOpen(false);}} className={tab===t?'active':''} aria-current={tab===t?'page':undefined}><span className="nav-icon"><Icon name={navIcons[t]||'file'}/></span>{t==='Private opportunities'&&currentOrg?.businessRole!=='BUSINESS_ANALYST'?'Shared opportunities':navLabels[t]||t}</button>)}</div>)}</nav><div className="sidebar-bottom"><div className="avatar">{(user.name||user.email).slice(0,1).toUpperCase()}</div><div className="user-meta"><b>{user.name||'Workspace user'}</b>{roleHome&&<small className="sidebar-job-function">{roleHome.label}</small>}<small>{user.email}</small></div><button className="icon-button" title="Sign out" aria-label="Sign out" onClick={signOut}><Icon name="logout"/></button></div></aside>

 <datalist id="task-assignee-members">{assignmentMembers.map(member=><option key={member.userId} value={member.user.email} label={member.user.name||member.user.email}/>)}</datalist>
 <main className="main" id="main-content" tabIndex={-1} inert={mobileNavOpen?true:undefined}><header className="topbar"><div className="page-heading"><button ref={menuButton} type="button" className="icon-button mobile-nav-toggle" aria-label="Open navigation" aria-controls="workspace-navigation" aria-expanded={mobileNavOpen} onClick={()=>setMobileNavOpen(true)}><Icon name="menu"/></button><div><div className="breadcrumb">Organisation <span>/</span> {tab==='Members'?currentOrg?.organisation.name||'No organisation':currentProduct?.name||'No project selected'}</div><h1>{tab==='Private opportunities'&&currentOrg?.businessRole!=='BUSINESS_ANALYST'?'Shared opportunities':navLabels[tab]||tab}</h1></div></div><div className="top-actions">{!isStaff&&!isRoleAdmin&&<details className="topbar-options"><summary className="secondary">Workspace options</summary><div className="row-actions"><MicrosoftButton label="Link Microsoft account" onToken={async entraAccessToken=>{await api<any>('/auth/link/microsoft',json('POST',{entraAccessToken}),orgId,token);setNotice('Microsoft account linked successfully.');}}/><button className="secondary" onClick={exportBackup} disabled={!productId||!workspaceReady}><Icon name="download"/> Export backup</button><button className="primary small" onClick={()=>setShowCreateOrg(true)}><Icon name="plus"/> New organisation</button></div></details>}</div></header>
 {!isRoleAdmin&&roleHome&&tab===roleHome.tab&&<section className={`role-welcome role-welcome--${roleHome.kind}`} aria-label={roleHome.label+' welcome'}>
  <div className="role-welcome-icon"><Icon name={roleHome.icon}/></div>
  <div><div className="role-welcome-label"><Icon name="spark"/>{roleHome.label}</div><h2>{user.name?.trim()?`Welcome, ${user.name.trim()}`:'Welcome to Product OS'}</h2><p>{roleHome.message}</p></div>
 </section>}
 {tab==='Overview'&&workspaceReady&&currentProduct&&!isStaff&&!isRoleAdmin&&<section className="project-overview-top" aria-label="Project overview">{projectOverviewHeading}<section className="stats-grid"><Stat onClick={()=>setTab('Feedback')} label="Requests" value={feedback.length} note={`${feedback.filter(x=>x.status==='OPEN').length} open`} icon="message"/><Stat onClick={()=>setTab('Requirements')} label="Requirements" value={requirements.length} note={`${requirements.filter(x=>x.status==='IN_BUILD').length} in build`} icon="file"/><Stat onClick={()=>setTab('Action items')} label="Open tasks" value={actions.filter(x=>x.status!=='DONE').length} note={`${actions.filter(x=>x.status==='DONE').length} completed`} icon="tasks"/><Stat onClick={()=>setTab('Releases')} label="Releases" value={releases.length} note={`${releases.filter(x=>x.status==='READY').length} ready`} icon="release"/></section>{projectOverview}</section>}
 {!isRoleAdmin&&!companySetupOnly&&<TaskUpdateAlerts key={staffWorkspace} organisationId={orgId} token={token} userId={user.id} showSettings={tab==='Notifications'}
   onChanged={()=>{if(tab==='Notifications'||tab==='My Work')void refreshActivity();}}
   onOpen={openNotificationTask}/>}
 {approvalNotice}
 {productId&&roleHome?.kind!=='staff'&&['Overview','Feedback','Requirements','Action items','Releases'].includes(tab)&&
  <nav className="project-flow" aria-label="Project workflow">
    {(['Feedback','Requirements','Action items','Releases'] as Tab[]).map(item=>
      <button type="button" key={item} className="project-flow-step" aria-label={navLabels[item]||item} aria-current={tab===item?'step':undefined}
        onClick={()=>{setFocusRecordId('');setTab(item);}}><Icon name={item==='Feedback'?'message':item==='Requirements'?'file':item==='Action items'?'tasks':'check'}/>{navLabels[item]||item}<small>{item==='Feedback'?'Log what the client said':item==='Requirements'?'Define what to build':item==='Action items'?'Assign the work':'Confirm what’s ready'}</small></button>)}
  </nav>}
 {error&&<div className="alert error page-alert" role="alert">{error}<button type="button" aria-label="Dismiss error" onClick={()=>setError('')}><Icon name="close"/></button></div>}{notice&&<div className="alert success page-alert" role="status"><span>{notice}{recentReleaseId&&<button type="button" className="text-button" onClick={()=>openRelease(recentReleaseId)}>Review release draft</button>}</span><button type="button" aria-label="Dismiss notification" onClick={()=>{setNotice('');setRecentReleaseId('');}}><Icon name="close"/></button></div>}
 {tab==='Private chat'&&currentOrg?.organisation.isPersonal===false&&<PrivateChatPanel key={orgId+':'+token} organisationId={orgId} token={token} userId={user.id} canWrite={canWrite}/>}{tab==='Private opportunities'&&canShowSharedOpportunities&&<PrivateOpportunitiesPanel key={orgId+':'+token} organisationId={orgId} token={token} canManage={canWrite&&currentOrg?.businessRole==='BUSINESS_ANALYST'}/>}{(!isStaff||staffTabs.has(tab))&&!['Private chat','Private opportunities'].includes(tab)&&(!productId&&!organisationOnly?<section className="empty-state"><div className="empty-icon"><Icon name="grid"/></div><h2>{products.length?'Choose an existing project':roleHome?.kind==='staff'?'No tasks assigned yet':roleHome?.kind==='manager'?'No projects to manage yet':'Create your first project'}</h2><p>{products.length?'Select a project from the sidebar to continue your work.':roleHome?.kind==='staff'?'Tasks will appear in My Work when your project manager assigns them.':roleHome?.kind==='manager'?'When a Business Analyst hands you a project, you can assign tasks and review the team’s work here.':'Keep your requirements, tasks and delivery in one place.'}</p>{canStartProject&&roleHome?.kind!=='manager'&&!products.length?<form className="inline-form" onSubmit={createProduct}><input value={newProduct} onChange={e=>setNewProduct(e.target.value)} placeholder="Project name" maxLength={120} required/><button className="primary" disabled={busy}>Create project</button></form>:!canWrite&&!roleHome?<p className="muted">Ask an organisation contributor or admin to create a project.</p>:null}</section>:productId&&!organisationOnly&&!workspaceReady?<section className="panel" aria-busy="true"><p role="status">Loading this product…</p>{error&&<button className="secondary" onClick={()=>refresh().catch(error=>setError(error.message))}>Try again</button>}</section>:<Fragment key={scope}>
 {tab==='Client record'&&currentOrg?.businessRole==='BUSINESS_ANALYST'&&<ClientProfilePanel organisationId={orgId} organisationName={currentOrg?.organisation.name||'Client'} token={token}/>}
 {tab==='Project documents'&&productId&&canAccessProjectDocuments&&<ProjectDocumentsPanel key={`${orgId}:${productId}`} productId={productId} organisationId={orgId} token={token} readOnly={!canWrite} focusDocumentId={focusRecordId}/>}
 {tab==='Portfolio overview'&&<PortfolioOverviewPanel organisationId={orgId} token={token} canWrite={canStartProject} onCreateProject={()=>{setNewProduct('');setShowCreateProduct(true);}} onOpenProduct={id=>{void openWorkspaceRecord('Overview','',id);}} onOpenTasks={id=>{void openWorkspaceRecord('Action items','',id);}} onOpenRecord={item=>{void openWorkspaceRecord(item.target,item.id,item.productId,'',item.registerKind);}}/>}
 {tab==='Conversations'&&<ConversationsPanel productId={productId} organisationId={orgId} token={token} userId={user.id} canWrite={canWrite} members={members} focusRecordId={focusRecordId} revision={recordRevision} onChanged={refreshActivity} onOpenTarget={openTarget} recordOptions={isStaff?[]:[...requirements.map(item=>({entityType:'Requirement',entityId:item.id,title:item.title})),...actions.filter(item=>item.visibility==='SHARED').map(item=>({entityType:'ActionItem',entityId:item.id,title:item.title})),...releases.map(item=>({entityType:'Release',entityId:item.id,title:item.version})),...feedback.map(item=>({entityType:'Feedback',entityId:item.id,title:item.text.slice(0,100)}))]}/>}
 {tab==='My Work'&&<MyWorkPanel staff={isStaff} productId={productId} organisationId={orgId} token={token} revision={recordRevision} onChanged={refreshActivity} onNavigate={openWork} onOpenAssigned={openAssignedTask}/> }
 {tab==='Personal Tracking'&&<PersonalTrackingPanel productId={productId} organisationId={orgId} token={token} canWrite={canWrite} focusRecordId={focusRecordId} focusTrackerId={focusTrackerId} revision={recordRevision} onChanged={refreshActivity}/>}
 {tab==='Reporting Studio'&&<ReportingStudioPanel productId={productId} organisationId={orgId} token={token}/> }
 {tab==='Overview'&&<>{workspaceReady&&isProjectManager&&<ProjectAlertReceipts key={scope} organisationId={orgId} productId={productId} token={token} revision={recordRevision}/>} {workspaceReady&&isProjectManager&&<TaskReviewPanel key={scope} productId={productId} organisationId={orgId} token={token} canWrite={canWrite} recordRevision={recordRevision} onChanged={refresh} overview={{
      blocked:sharedTasks.filter(task=>task.status==='BLOCKED'),
      openBoard:()=>openWork('Action items',''),
      openReview:id=>{setFocusReviewId(id);openWork('Action items','');},
      openBlocker:id=>sharedTasks.find(task=>task.id===id)?.assigneeId===user.id?openAssignedTask(id):setManagerTask({id,organisationId:orgId,productId}),
    }}/>} {workspaceReady&&nextProjectStep&&<section className="panel"><div className="panel-head"><div><h3>Next step</h3><p>{nextProjectStep.description}</p></div><button className="primary" type="button" onClick={nextProjectStep.open}>{nextProjectStep.label}</button></div></section>}<ProjectManagerHandoff key={`${orgId}:${productId}:${token}`} organisationId={orgId} projectId={productId} token={token} canAssign={['BUSINESS_ANALYST','CEO','CIO','EXECUTIVE'].includes(currentOrg?.businessRole||'')&&(!currentProduct?.leadAnalystId||currentProduct.leadAnalystId===user?.id)} onAssigned={managerId=>setProducts(current=>current.map(project=>project.id===productId?{...project,projectManagerId:managerId}:project))}/>{!isProjectManager&&!nextProjectStep&&!feedback.length&&!requirements.length&&!actions.length&&!releases.length&&<section className="getting-started panel"><div className="getting-started-heading"><div><div className="eyebrow">A SIMPLE PLACE TO START</div><h3>What are you working on?</h3><p>Follow these steps as you learn. You can add more detail as the work becomes clearer.</p></div><span className="getting-started-mark"><Icon name="spark"/></span></div><div className="starter-steps"><button type="button" onClick={()=>setTab('Feedback')}><span className="starter-number">1</span><span><b>Capture the request</b><small>Record a problem, idea or feedback from the business.</small></span><span className="starter-arrow"><Icon name="arrow"/></span></button><button type="button" onClick={()=>setTab('Requirements')}><span className="starter-number">2</span><span><b>Describe what is needed</b><small>Turn the request into clear requirements.</small></span><span className="starter-arrow"><Icon name="arrow"/></span></button><button type="button" onClick={()=>setTab('Action items')}><span className="starter-number">3</span><span><b>Plan the next steps</b><small>Track the work that needs to happen.</small></span><span className="starter-arrow"><Icon name="arrow"/></span></button></div><p className="starter-note">You do not need to complete these in order. Start wherever your project is today.</p></section>}{canWrite&&<section className="product-settings-disclosure"><button type="button" className="secondary" onClick={()=>setShowProductSettings(v=>!v)} aria-expanded={showProductSettings}>{showProductSettings?'Hide product settings':'Project settings'} <span>{showProductSettings?'−':'+'}</span></button>{showProductSettings&&<section className="panel form-panel"><div className="toolbar"><div><h3>Product settings</h3><p className="muted">Update this project’s name and optional description.</p></div><button type="button" className="secondary" onClick={()=>setEditingProduct(v=>!v)}>{editingProduct?'Close':'Edit project'}</button></div><button type="button" className="text-danger" disabled={busy} onClick={async()=>{
 if(!confirm('Archive this project? It will disappear from the active list, but all its work will be preserved.'))return;
 const expected=scope;
 const saved=await run(()=>api<Product>(`/products/${productId}/archive`,json('POST',{}),orgId,token));
 if(!saved||scopeRef.current!==expected)return;
 try{
   const [active,archived]=await Promise.all([
     api<Product[]>('/products',{},orgId,token),
     api<Product[]>('/products/archived',{},orgId,token),
   ]);
   if(scopeRef.current!==expected)return;
   setProducts(active);setArchivedProducts(archived);setProductId(active[0]?.id||'');
   setTab('Archived products');setNotice('Project archived. Its work has been preserved.');
 }catch{if(scopeRef.current===expected)setError('Project archived, but the list could not refresh. Reload this page.');}
}}>Archive project</button>{editingProduct&&<form onSubmit={async e=>{e.preventDefault();const fd=new FormData(e.currentTarget);const result=await mutate(`/products/${productId}`,'PATCH',{name:fd.get('name'),description:fd.get('description')||null},async()=>{const rows=await api<Product[]>('/products',{},orgId,token);setProducts(rows);});if(result)setEditingProduct(false);}}><div className="form-grid"><label>Project name<input name="name" defaultValue={currentProduct?.name} required/></label><label className="span-2">Description<textarea name="description" defaultValue={currentProduct?.description||''}/></label></div><button className="primary">Save project details</button></form>}</section>}</section>}<section className="panel"><PanelHead title="Priority tasks" sub="Overdue and higher-priority tasks appear first."/><div className="compact-list">{priorityTasks(actions).map(a=><button type="button" className="compact-item" style={{width:'100%',textAlign:'left',background:'transparent',border:0,cursor:'pointer'}} key={a.id} onClick={()=>openWork('Action items',a.id,productId)}><span className={`priority-dot ${a.priority.toLowerCase()}`}/><div><b>{a.title}</b><small>{titleCase(a.status)} · {titleCase(a.priority)} · {a.dueAt?`Due ${date(a.dueAt)}`:'No due date'}</small></div></button>)}{!actions.some(a=>a.status!=='DONE')&&<EmptyLine text="No outstanding tasks."/>}</div></section><details className="panel project-more"><summary>More project insights</summary><div className="content-grid"><section className="panel"><PanelHead title="Delivery snapshot" sub="Current work across your product"/><div className="snapshot-list"><Snapshot onClick={()=>setTab('Feedback')} label="Feedback resolved" value={feedback.filter(x=>x.status==='DONE').length} total={feedback.length}/><Snapshot onClick={()=>setTab('Requirements')} label="Requirements shipped" value={requirements.filter(x=>x.status==='SHIPPED').length} total={requirements.length}/><Snapshot onClick={()=>setTab('Action items')} label="Tasks completed" value={actions.filter(x=>x.status==='DONE').length} total={actions.length}/><Snapshot onClick={()=>setTab('Releases')} label="Release checks completed" value={releases.reduce((n,r)=>n+(r.checks||[]).filter(c=>c.completed).length,0)} total={releases.reduce((n,r)=>n+(r.checks||[]).length,0)}/></div></section><section className="panel"><PanelHead title="Performance indicators" sub="Latest KPI progress"/>{metrics.length?<div className="metric-grid">{metrics.slice(0,4).map(m=><button type="button" className="metric-card" style={{textAlign:'left',cursor:'pointer'}} key={m.id} onClick={()=>setTab('Performance')}><small>{m.name}</small><strong>{m.actual}{m.unit||''}</strong><div className="progress"><i style={{width:`${Math.max(0,Math.min(100,m.progressPercent))}%`}}/></div><span>{Math.round(m.progressPercent)}% of target progress</span></button>)}</div>:<EmptyLine text="No KPIs recorded yet. Add performance indicators in the Performance section."/>}</section></div></details></>}
 {tab==='Analysis registers'&&<AnalysisRegistersPanel productId={productId} organisationId={orgId} token={token} initialKind={initialRegisterKind} focusRecordId={focusRecordId} canWrite={canWrite} onOpenTarget={openTarget}/> }
 {tab==='Delivery analysis'&&<DeliveryAnalysisPanel productId={productId} organisationId={orgId} token={token} initialKind={initialDeliveryKind} focusRecordId={focusRecordId} canWrite={canWrite} onOpenTarget={openTarget}/> }
 {tab==='Traceability & assurance'&&<TraceabilityPanel productId={productId} organisationId={orgId} token={token} onOpenTarget={openTarget}/> }
 {tab==='UAT management'&&<UatManagementPanel productId={productId} organisationId={orgId} token={token} focusRecordId={focusRecordId} canWrite={canWrite} onOpenTarget={openTarget} releases={releases} onOpenRelease={openRelease} onChanged={refresh}/> }
 {tab==='Change impact'&&<ChangeImpactPanel productId={productId} organisationId={orgId} token={token} onOpenTarget={openTarget}/> }
 {tab==='Deployment operations'&&<DeploymentOperationsPanel productId={productId} organisationId={orgId} token={token} releases={releases} focusRecordId={focusRecordId} canWrite={canWrite} onOpenTarget={openTarget}/> }
 {tab==='Stakeholder & portfolio'&&<StakeholderPortfolioPanel productId={productId} organisationId={orgId} token={token} canWrite={canWrite} onOpenTarget={openTarget}/> }
 {tab==='Evidence Centre'&&<EvidenceCentrePanel productId={productId} organisationId={orgId} token={token} focusRecordId={focusRecordId} canWrite={canWrite} onOpenTarget={openTarget}/> }
 {tab==='Benefits intelligence'&&<BenefitsIntelligencePanel productId={productId} organisationId={orgId} token={token} onOpenTarget={openTarget}/>}
 {tab==='Document Intelligence'&&<DocumentIntelligencePanel productId={productId} organisationId={orgId} token={token} onImported={()=>refresh().catch(e=>setError(e.message))}/> }
 {tab==='Feedback'&&<FeedbackPanel productId={productId} organisationId={orgId} token={token} rows={feedback} requirements={requirements} canWrite={canWrite} focusRecordId={focusRecordId} onChanged={refresh} onOpenRequirement={id=>openWork('Requirements',id)} onOpenRelease={openRelease} onEdit={item=>setEditingRecord({kind:'feedback',item})} onAddTask={item=>launchActionPoint(item.requirementId||'',item)}/>}
 {tab==='Requirements'&&<><Toolbar title="Requirements and prioritised backlog" sub="Agree what the project needs, then link the work and tests." action={<div className="row-actions">{canWrite&&<><button type="button" className="primary" onClick={()=>{setError('');requirementDialog.current?.showModal();}}>Create requirement</button><button type="button" className="secondary" onClick={()=>launchActionPoint()}>Add standalone action point</button></>}{workbookControl}</div>}/>{workspaceReady&&<RetiredRequirements key={scope} productId={productId} organisationId={orgId} token={token} revision={recordRevision} onOpen={id=>setSelectedRequirement(id)}/>}{selectedRequirement&&<RequirementDetail key={selectedRequirement} revision={recordRevision} requirementId={selectedRequirement} organisationId={orgId} token={token} canWrite={canWrite} releases={releases} onChanged={refresh} onClose={()=>setSelectedRequirement('')} onOpenFeedback={id=>openWork('Feedback',id)} onOpenRelease={openRequirementRelease} releaseActionLabel={releaseActionLabel} onOpenTask={id=>openWork('Action items',id)} onAddTask={launchActionPoint} onOpenTest={id=>openWork('Delivery analysis',id,productId,undefined,'test-cases')}/>}<div className="toolbar-row"><button type="button" className="secondary" aria-pressed={showPrioritisation} onClick={()=>setShowPrioritisation(v=>!v)}>{showPrioritisation?'Hide prioritisation':'Show prioritisation'}</button>{selectedRequirements.length>0&&<><span className="muted small-text">{selectedRequirements.length} selected</span><select id="bulk-requirement-status" defaultValue="IN_BUILD"><option value="DISCOVERY">{titleCase('DISCOVERY')}</option><option value="SCOPED">{titleCase('SCOPED')}</option><option value="IN_BUILD">{titleCase('IN_BUILD')}</option><option value="SHIPPED">{titleCase('SHIPPED')}</option></select><button className="secondary" disabled={!selectedRequirements.length||busy||!canWrite} onClick={async()=>{const saved=await mutate(`/products/${productId}/requirements/bulk-update`,'POST',{ids:selectedRequirements,status:(document.getElementById('bulk-requirement-status') as HTMLSelectElement).value});if(saved)setSelectedRequirements([]);}}>Apply status to selected</button></>}</div><div className="panel table-panel"><table><thead><tr><th><input type="checkbox" aria-label="Select all requirements" checked={requirements.length>0&&requirements.every(r=>selectedRequirements.includes(r.id))} onChange={e=>setSelectedRequirements(e.target.checked?requirements.map(r=>r.id):[])}/></th><th>Requirement</th><th>Status</th><th>Priority</th><th>Release</th>{showPrioritisation&&<><th>Reach</th><th>Impact</th><th>Confidence</th><th>Effort</th><th>RICE</th></>}</tr></thead><tbody>{(showPrioritisation?[...requirements].sort((a,b)=>b.riceScore-a.riceScore):requirements).map(r=><tr key={r.id}><td><input type="checkbox" checked={selectedRequirements.includes(r.id)} onChange={e=>setSelectedRequirements(v=>e.target.checked?[...v,r.id]:v.filter(id=>id!==r.id))}/></td><td className="primary-cell"><button type="button" className="requirement-link" onClick={()=>setSelectedRequirement(r.id)}>{r.title}</button>{r.problem&&<small>{r.problem}</small>}{(r.owner||r.dueAt)&&<small>{[r.owner,r.dueAt?'Due '+date(r.dueAt):''].filter(Boolean).join(' · ')}</small>}<button type="button" className="text-button" disabled={!canWrite} onClick={()=>setEditingRecord({kind:'requirement',item:r})}>Edit requirement</button></td><td>{r.status!=='SHIPPED'&&tasksComplete(r.id)?<span className="pill">Completed</span>:<select disabled={!canWrite||busy} value={r.status} onChange={e=>mutate(`/requirements/${r.id}`,'PATCH',{status:e.target.value})}>{['DISCOVERY','SCOPED','IN_BUILD','SHIPPED'].map(s=><option key={s} value={s}>{titleCase(s)}</option>)}</select>}{requirementTaskProgress.has(r.id)&&<small className="muted" style={{display:'block'}}>{requirementTaskProgress.get(r.id)!.done}/{requirementTaskProgress.get(r.id)!.total} tasks done</small>}</td><td>{titleCase(r.priority||'MEDIUM')}</td><td><div className="requirement-release-action"><button type="button" className={tasksComplete(r.id)?'primary':'secondary'} disabled={!tasksComplete(r.id)||(!r.release&&!canWrite)} onClick={()=>openRequirementRelease(releases.find(release=>release.id===r.release?.id)||r.release,r.id)}>{tasksComplete(r.id)?releaseActionLabel(releases.find(release=>release.id===r.release?.id)||r.release):'Release'}</button>{!tasksComplete(r.id)&&<small className="muted">Finish linked tasks first</small>}</div></td>{showPrioritisation&&<><td>{r.reach}</td><td>{r.impact}</td><td>{r.confidence}%</td><td>{r.effort}</td><td><b>{r.riceScore.toFixed(1)}</b></td></>}</tr>)}{!requirements.length&&<tr><td colSpan={showPrioritisation?11:5}><EmptyLine text="No requirements yet."/></td></tr>}</tbody></table></div><dialog ref={requirementDialog} className="studio-dialog studio-dialog-wide" aria-label="Create requirement" onCancel={e=>{if(busy)e.preventDefault();}}><form className="stack" onSubmit={async e=>{e.preventDefault();const form=e.currentTarget;const fd=new FormData(form);if(fd.get('supportingMaterialsUploading')==='yes'){setError('Wait for the supporting file to finish uploading.');return;}const saved=await mutate(`/products/${productId}/requirements`,'POST',{supportingMaterials:readSupportingMaterials(fd),title:fd.get('title'),problem:fd.get('problem'),userStory:fd.get('userStory'),acceptance:fd.get('acceptance'),status:fd.get('status'),reach:Number(fd.get('reach')),impact:Number(fd.get('impact')),confidence:Number(fd.get('confidence')),effort:Number(fd.get('effort')),owner:fd.get('owner')||null,priority:fd.get('priority'),dueAt:fd.get('dueAt')?new Date(String(fd.get('dueAt'))).toISOString():null});if(saved){form.reset();requirementDialog.current?.close();}}}><PanelHead title="Create requirement" sub="Describe what to build and how you will check it. Add further detail only when useful."/><div className="form-grid"><RequirementFields/></div><SupportingMaterialsPicker productId={productId} organisationId={orgId} token={token} forRequirement/><div className="row-actions"><button type="button" className="secondary" disabled={busy} onClick={()=>requirementDialog.current?.close()}>Cancel</button><button className="primary" disabled={busy||!canWrite}>Add to backlog</button></div>{error&&<p className="alert error" role="alert">{error}</p>}</form></dialog></>}
 {tab==='Action items'&&<>{roleHome?.kind==='analyst'?<AnalystTaskList key={scope} productId={productId} organisationId={orgId} token={token} revision={recordRevision} focusTask={focusRecordId} onOpenRequirement={id=>openWork('Requirements',id)} onOpenFeedback={id=>openWork('Feedback',id)}/>:<><TaskReviewPanel key={`${orgId}:${productId}:${token}`} productId={productId} organisationId={orgId} token={token} canWrite={canWrite} recordRevision={recordRevision} onChanged={refresh} focusReviewId={focusReviewId} focusReviewRequest={reviewOpenRequest} onOpenAssigned={openAssignedTask}/><Toolbar title="Tasks" sub="Track the tasks that deliver your requirements." action={<div className="row-actions">{canWrite&&<button type="button" className="primary" onClick={()=>{setError('');clearTaskDraft();taskDialog.current?.showModal();}}>New task</button>}{workbookControl}</div>}/><div className="toolbar-row">{selectedActionItems.length>0&&<><span className="muted small-text">{selectedActionItems.length} selected</span><select id="bulk-action-status" defaultValue="IN_PROGRESS"><option value="TODO">{'Pending'}</option><option value="IN_PROGRESS">In progress</option><option value="BLOCKED">Blocked</option>{!currentProduct?.projectManagerId&&<option value="DONE">Done</option>}</select><button className="secondary" disabled={!selectedActionItems.length||busy||!canWrite} onClick={async()=>{const status=(document.getElementById('bulk-action-status') as HTMLSelectElement).value;const updated=await mutate(`/products/${productId}/action-items/bulk-update`,'POST',{ids:selectedActionItems,status});if(updated){setSelectedActionItems([]);if(status==='DONE'){setFocusRecordId('');setShowCompletedTasks(false);}}}}>Apply status to selected</button></>}</div>{actions.some(a=>a.status!=='DONE')?<div className="board-grid">{['TODO','IN_PROGRESS','BLOCKED'].map(status=><div className="board-column" key={status}><div className="board-title">{titleCase(status)} <span>{actions.filter(a=>a.status===status).length}</span></div>{renderTaskCards(status)}</div>)}</div>:<p className="panel muted" role="status">No active tasks. Completed work is saved below.</p>}{actions.some(a=>a.status==='DONE')&&<details className="panel completed-tasks" open={showCompletedTasks} onToggle={e=>{setShowCompletedTasks(e.currentTarget.open);if(!e.currentTarget.open)setFocusRecordId('');}}><summary>Completed tasks ({actions.filter(a=>a.status==='DONE').length}) — show or hide</summary><p className="muted small-text">Completed tasks are kept for history, reports and releases. Approved project work stays completed.</p><div className="completed-task-list">{showCompletedTasks&&renderTaskCards('DONE')}</div></details>}{selectedAction&&<section className="panel form-panel"><PanelHead title={`Task discussion: ${actions.find(a=>a.id===selectedAction)?.title||''}`} sub="Comments follow this task’s visibility. Imported names retain their original attribution."/><div className="compact-list">{comments.map(c=><div className="compact-item" key={c.id}><span className="avatar">{(c.author?.name||c.author?.email||'U').slice(0,1).toUpperCase()}</span><div><b>{c.sourceAuthor||c.author?.name||c.author?.email}</b><small>{titleCase(c.kind||'COMMENT')} · {new Date(c.occurredAt||c.createdAt).toLocaleString()}{c.sourceAuthor?` · imported by ${c.author?.name||c.author?.email||'a workspace member'}`:''}</small><p className="comment-body">{c.body}</p></div></div>)}{!comments.length&&<EmptyLine text="No comments yet. Start the discussion."/>}</div><form className="inline-form" onSubmit={addActionComment}><input value={commentDraft} onChange={e=>setCommentDraft(e.target.value)} placeholder="Write a comment…" maxLength={5000} required/><button className="primary" disabled={!canWrite||busy}>Post comment</button><button type="button" className="secondary" onClick={()=>setSelectedAction('')}>Close</button></form></section>}</>}<dialog ref={taskDialog} className="studio-dialog studio-dialog-wide" aria-label="Create task" onClose={()=>{if(!taskDialog.current?.open)clearTaskDraft();}} onCancel={e=>{if(busy)e.preventDefault();}}><form id="create-action-item" className="stack" onSubmit={async e=>{e.preventDefault();const form=e.currentTarget;const fd=new FormData(form);if(fd.get('supportingMaterialsUploading')==='yes'){setError('Wait for the supporting file to finish uploading.');return;}const assignee=memberForAssignment(fd.get('assigneeEmail'));if(fd.get('assigneeEmail')&&!assignee){setError('Choose an assignee from this organisation.');return;}const saved=await mutate(`/products/${productId}/action-items`,'POST',{supportingMaterials:readSupportingMaterials(fd),title:fd.get('title'),description:fd.get('description'),priority:fd.get('priority'),assigneeId:assignee?.userId,dueAt:fd.get('dueAt')?new Date(String(fd.get('dueAt'))).toISOString():undefined,startAt:fd.get('startAt')?new Date(String(fd.get('startAt'))).toISOString():undefined,followUpAt:fd.get('followUpAt')?new Date(String(fd.get('followUpAt'))).toISOString():undefined,requirementId:fd.get('requirementId')||null,feedbackId:taskSeed?.feedbackId,visibility:fd.get('visibility')});if(saved){form.reset();taskDialog.current?.close();setDraftRequirementId('');setTaskSeed(null);setNotice('Task created'+(fd.get('requirementId')?' and linked to its requirement.':'.'));}}}><PanelHead title="Create task" sub="A requirement is optional. Choose Shared when assigning work to another member."/>{taskSeed?.feedbackId&&<p className="muted small-text">This task stays linked to the original client request or feedback.</p>}<div className="form-grid">
<label className="span-2">Task title<input name="title" key={taskSeed?.feedbackId||"unseeded"} defaultValue={taskSeed?.title||""} minLength={3} maxLength={180} required placeholder="What needs doing?"/></label>
<label>Requirement<select name="requirementId" value={draftRequirementId} onChange={e=>setDraftRequirementId(e.target.value)}><option value="">Not linked</option>{requirements.map(r=><option key={r.id} value={r.id}>{r.title}</option>)}</select></label>
{roleHome?.kind!=='analyst'&&assignmentInput('',!!currentProduct?.projectManagerId&&!isProjectManager)}
<label>Due date<input name="dueAt" type="date"/></label>
<label>Visibility<select name="visibility" key={(draftRequirementId||"standalone")+Boolean(taskSeed)} defaultValue={draftRequirementId||taskSeed?"SHARED":"PRIVATE"}><option value="PRIVATE">Private — only you</option><option value="SHARED">Shared — organisation members</option></select><small>Choose Shared when assigning another teammate.</small></label>
<details className="span-2 task-extra"><summary>More task details (optional)</summary><div className="form-grid">
<label>Priority<select name="priority" defaultValue="MEDIUM"><option value="MEDIUM">Medium</option><option value="LOW">Low</option><option value="HIGH">High</option><option value="URGENT">Urgent</option></select></label>
<label>Start date<input name="startAt" type="date"/></label>
<label>Follow-up date<input name="followUpAt" type="date"/></label>

<label className="span-2">Description<textarea name="description"/></label>
</div></details>
</div><SupportingMaterialsPicker productId={productId} organisationId={orgId} token={token}/><div className="row-actions"><button type="button" className="secondary" disabled={busy} onClick={()=>taskDialog.current?.close()}>Cancel</button><button className="primary" disabled={busy||!canWrite}>Create task</button></div>{error&&<p className="alert error" role="alert">{error}</p>}</form></dialog></>}
 {tab==='Releases'&&<section className="release-signoff-page" aria-labelledby="release-signoff-title">
 <header className="release-signoff-hero"><div><p className="eyebrow">Delivery · Release governance</p><h2 id="release-signoff-title">Release sign-off</h2><p>Review the scope, confirm the evidence, then record a release decision.</p></div>{canWrite&&<button type="button" className="primary" disabled={busy} onClick={()=>openReleasePlan()}>Plan a release</button>}</header>
 {!releases.length&&<section className="panel release-signoff-empty"><h3>No releases planned</h3><p>Plan a release to gather its work and begin the readiness checks.</p></section>}
 {releases.map(r=>{
  const linked=releaseScope(r.id),checks=r.checks||[],complete=checks.filter(c=>c.completed).length;
  const wait=releaseDecisionWait(r),decision=releaseDecisions[r.id]||'GO',canDecide=canWrite&&!busy&&(!currentProduct?.projectManagerId||isProjectManager);
  const history=Array.isArray(r.decisionLog)?r.decisionLog.slice(-3).reverse():[];
  return <article className="release-signoff-card" id={`release-record-${r.id}`} key={r.id} aria-labelledby={`release-title-${r.id}`}>
   <header className="release-signoff-card-head"><div><p className="eyebrow">Release plan</p><h3 id={`release-title-${r.id}`}>{r.version}</h3><p className="muted">Target date: {date(r.targetDate)}</p></div><div className="row-actions"><span className={`pill ${r.status==='READY'||r.status==='RELEASED'?'green':''}`}>{titleCase(r.status)}</span>{canWrite&&<button type="button" className="secondary" disabled={busy} onClick={()=>openReleasePlan(r)}>Edit release plan</button>}</div></header>
   <dl className="release-signoff-summary"><div><dt>Linked requirements</dt><dd>{linked.total?`${linked.completed} of ${linked.total} complete`:'None linked'}</dd></div><div><dt>Readiness</dt><dd>{checks.length?`${complete} of ${checks.length} checked`:'No checks yet'}</dd></div><div><dt>User acceptance testing</dt><dd>{!r.uatRequired?'Optional':r.uatReady?'Accepted':'Required · pending'}</dd></div></dl>
   <div className="release-signoff-columns"><div className="release-signoff-lane">
    <section className="release-signoff-block"><p className="eyebrow">01 · Scope</p><h4>Linked work</h4><p className="muted">See which requirements and tasks belong to this release.</p><ReleaseWorkPanel releaseId={r.id} organisationId={orgId} token={token} revision={recordRevision} onOpenRequirement={id=>openWork('Requirements',id)} onOpenTask={id=>openWork('Action items',id)}/></section>
    <section className="release-signoff-block"><p className="eyebrow">02 · Readiness</p><h4>Checks and evidence</h4>{checks.length>0&&<progress className="release-signoff-progress" aria-label="Readiness checks complete" value={complete} max={checks.length}/>}<p className="muted">{r.uatRequired?(r.uatReady?'Required UAT is accepted.':'Required UAT must pass and be accepted.'):'UAT is optional for this release.'}</p>{r.uatRequired&&!r.uatReady&&<button type="button" className="secondary" onClick={()=>openWork('UAT management',r.uatCycleId||'')}>Open UAT</button>}<ReleaseChecklist checks={checks} canEdit={canWrite&&r.status==='PLANNING'} busy={busy} onSave={(id,change)=>mutate(`/releases/${r.id}/checks/${id}`,'PATCH',change)}/></section>
   </div><section className="release-signoff-block release-signoff-decision"><p className="eyebrow">03 · Decision</p><h4>Record sign-off</h4><p className="muted">{currentProduct?.projectManagerId&&!isProjectManager?'The assigned project manager records the decision and updates release status.':'The decision and release status are recorded separately.'}</p>
    {wait&&<p className="release-signoff-warning">{wait}. You can still record a No Go.</p>}
    <form className="release-signoff-form" onSubmit={async e=>{e.preventDefault();if(!canDecide||(wait&&decision!=='NO_GO'))return;const form=e.currentTarget,fd=new FormData(form);if(await mutate(`/releases/${r.id}/decisions`,'POST',{decision:fd.get('decision'),note:fd.get('note'),owner:fd.get('owner')||undefined}))form.reset();}}>
     <label>Decision<select name="decision" value={decision} disabled={!canDecide} onChange={e=>{const value=e.target.value;setReleaseDecisions(previous=>({...previous,[r.id]:value}));}}><option value="GO">Go</option><option value="CONDITIONAL_GO">Conditional Go</option><option value="NO_GO">No Go</option></select></label>
     <label>Decision rationale<textarea name="note" required rows={3} disabled={!canDecide}/></label><label>Owner <small>(optional)</small><input name="owner" disabled={!canDecide}/></label><button className="primary" disabled={!canDecide||Boolean(wait&&decision!=='NO_GO')}>Save decision</button>
    </form>
    <label className="release-signoff-status">Release status<select aria-label={'Status for release '+r.version} disabled={!canDecide} value={r.status} onChange={e=>mutate(`/releases/${r.id}`,'PATCH',{status:e.target.value})}><option value="PLANNING">Planning</option><option value="READY">Ready</option><option value="RELEASED">Released</option></select></label>
    {history.length>0&&<details className="release-signoff-history"><summary>Recent decisions ({history.length})</summary><ol>{history.map((d:any,i:number)=><li key={i}><strong>{titleCase(d.decision)}</strong><p>{d.note}</p><small>{d.owner||'No owner'} · {d.at?new Date(d.at).toLocaleString():''}</small></li>)}</ol></details>}
   </section></div>
  </article>;
 })}
 {releasePlan?.scope===scope&&<ReleasePlanDialog key={releasePlan.release?.id||'new'} release={releasePlan.release} productId={productId} organisationId={orgId} token={token} busy={busy} saveError={error} onClose={()=>setReleasePlan(null)} onSave={async plan=>{
  const current=releasePlan.release;
  const result=await mutate(current?`/releases/${current.id}`:`/products/${productId}/releases`,current?'PATCH':'POST',current?plan:{...plan,requirementId:releasePlan.requirementId}) as Release|undefined;
  if(result){setReleasePlan(null);openRelease(result.id);}
 }}/>}</section>}
 {tab==='Performance'&&<><Toolbar title="Product performance" sub="Measure progress against meaningful baselines and targets."/><div className="metric-grid">{metrics.map(m=><div className="panel metric-card" key={m.id}><small>{m.name}</small><strong>{m.actual}{m.unit||''}</strong><div className="progress"><i style={{width:`${Math.max(0,Math.min(100,m.progressPercent))}%`}}/></div><span>{m.progressPercent.toFixed(1)}% target progress · baseline {m.baseline} · target {m.target}</span><button type="button" className="text-button" onClick={()=>setEditingMetricId(editingMetricId===m.id?null:m.id)}>{editingMetricId===m.id?'Close definition editor':'Edit KPI definition'}</button>{editingMetricId===m.id&&<form className="metric-definition" onSubmit={async e=>{e.preventDefault();const fd=new FormData(e.currentTarget);const result=await mutate(`/metrics/${m.id}`,'PATCH',{name:fd.get('name'),unit:fd.get('unit')||null,direction:fd.get('direction'),baseline:Number(fd.get('baseline')),target:Number(fd.get('target')),releaseId:fd.get('releaseId')||null,reviewDate:fd.get('reviewDate')?new Date(String(fd.get('reviewDate'))).toISOString():null});if(result)setEditingMetricId(null);}}><label>Name<input name="name" defaultValue={m.name} required/></label><label>Unit<input name="unit" defaultValue={m.unit||''}/></label><label>Direction<select name="direction" defaultValue={m.direction}><option value="HIGHER_IS_BETTER">Higher is better</option><option value="LOWER_IS_BETTER">Lower is better</option></select></label><label>Baseline<input name="baseline" type="number" step="any" defaultValue={m.baseline} required/></label><label>Target<input name="target" type="number" step="any" defaultValue={m.target} required/></label><label>Review date<input name="reviewDate" type="date" defaultValue={m.reviewDate?new Date(m.reviewDate).toISOString().slice(0,10):''}/></label><label className="span-2">Linked release<select name="releaseId" defaultValue={m.releaseId||''}><option value="">None</option>{releases.map(r=><option key={r.id} value={r.id}>{r.version}</option>)}</select></label><button className="secondary">Save KPI definition</button></form>}<form className="metric-update" onSubmit={async e=>{e.preventDefault();const fd=new FormData(e.currentTarget);await mutate(`/metrics/${m.id}`,'PATCH',{actual:Number(fd.get('actual'))});}}><input name="actual" type="number" step="any" defaultValue={m.actual} aria-label={`Update ${m.name} actual`}/><button className="secondary">Update actual</button></form><button type="button" className="text-button" onClick={()=>loadMetricHistory(m.id)}>View value history</button>{metricHistory[m.id]&&<div className="history-list">{metricHistory[m.id].map(h=><div key={h.id}><b>{h.value}{m.unit||''}</b><small>{new Date(h.recordedAt).toLocaleString()} · Target {h.target}{h.note?` · ${h.note}`:''}</small></div>)}{!metricHistory[m.id].length&&<small>No historical values recorded yet.</small>}</div>}</div>)}</div><form className="panel form-panel" onSubmit={async e=>{e.preventDefault();const fd=new FormData(e.currentTarget);await mutate(`/products/${productId}/metrics`,'POST',{name:fd.get('name'),unit:fd.get('unit')||undefined,direction:fd.get('direction'),baseline:Number(fd.get('baseline')),target:Number(fd.get('target')),actual:Number(fd.get('actual'))});e.currentTarget.reset();}}><PanelHead title="Add KPI" sub="Choose whether a higher or lower value represents better performance."/><div className="form-grid"><label>KPI name<input name="name" required placeholder="e.g. Conversion rate"/></label><label>Unit<input name="unit" placeholder="%, seconds, users…"/></label><label>Direction<select name="direction"><option value="HIGHER_IS_BETTER">{titleCase('HIGHER_IS_BETTER')}</option><option value="LOWER_IS_BETTER">{titleCase('LOWER_IS_BETTER')}</option></select></label><label>Baseline<input name="baseline" type="number" step="any" required/></label><label>Target<input name="target" type="number" step="any" required/></label><label>Actual<input name="actual" type="number" step="any" required/></label></div><button className="primary">Save KPI</button></form></>}

 {tab==='Members'&&organisationPanel}
 {tab==='Digest'&&<><Toolbar title="Weekly product digest" sub="A concise summary of current progress, delivery risks and recent signals." action={<div className="top-actions"><button className="secondary" onClick={async()=>{const summary={feedback:feedback.length,feedbackOpen:feedback.filter(x=>x.status==='OPEN').length,requirements:requirements.length,requirementsInBuild:requirements.filter(x=>x.status==='IN_BUILD').length,requirementsShipped:requirements.filter(x=>x.status==='SHIPPED').length,actions:actions.length,actionsOutstanding:actions.filter(x=>x.status!=='DONE').length,actionsBlocked:actions.filter(x=>x.status==='BLOCKED').length,releases:releases.length,releasesReady:releases.filter(x=>x.status==='READY').length,releasesShipped:releases.filter(x=>x.status==='RELEASED').length,metrics:metrics.map(m=>({name:m.name,actual:m.actual,target:m.target,progressPercent:m.progressPercent}))};const saved=await run(()=>api<any>(`/products/${productId}/digest-snapshots`,json('POST',{title:`Weekly digest — ${new Date().toLocaleDateString()}`,summary}),orgId,token));if(saved){setDigestSnapshots(v=>[saved,...v]);setNotice('Digest snapshot saved.');}}}>Save snapshot</button><button className="secondary" onClick={()=>{const text=[`Product OS weekly digest — ${currentProduct?.name}`,`Feedback: ${feedback.length} total; ${feedback.filter(x=>x.status==='OPEN').length} open; ${feedback.filter(x=>x.status==='DONE').length} resolved.`,`Requirements: ${requirements.length} total; ${requirements.filter(x=>x.status==='IN_BUILD').length} in build; ${requirements.filter(x=>x.status==='SHIPPED').length} shipped.`,`Tasks: ${actions.length} total; ${actions.filter(x=>x.status!=='DONE').length} outstanding; ${actions.filter(x=>x.status==='BLOCKED').length} blocked.`,`Releases: ${releases.length} total; ${releases.filter(x=>x.status==='READY').length} ready; ${releases.filter(x=>x.status==='RELEASED').length} released.`,`KPIs: ${metrics.length} tracked.`].join('\n');const blob=new Blob([text],{type:'text/plain'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='product-os-weekly-digest.txt';a.click();URL.revokeObjectURL(url);}}>↓ Export digest</button></div>}/><div className="stats-grid"><Stat label="Feedback open" value={feedback.filter(x=>x.status==='OPEN').length} note="Needs triage" icon="message"/><Stat label="Requirements in build" value={requirements.filter(x=>x.status==='IN_BUILD').length} note="Active delivery" icon="file"/><Stat label="Blocked tasks" value={actions.filter(x=>x.status==='BLOCKED').length} note="Requires attention" icon="alert"/><Stat label="Upcoming releases" value={releases.filter(x=>x.status!=='RELEASED').length} note="Not yet released" icon="release"/></div><div className="content-grid"><section className="panel"><PanelHead title="Key risks and attention points" sub="Items that may need a product or delivery decision."/><div className="compact-list">{actions.filter(a=>a.status==='BLOCKED'||a.priority==='URGENT'||(a.dueAt&&new Date(a.dueAt)<new Date()&&a.status!=='DONE')).slice(0,8).map(a=><div className="compact-item" key={a.id}><span className="priority-dot urgent"/><div><b>{a.title}</b><small>{titleCase(a.status)} · {titleCase(a.priority)} · Due {date(a.dueAt)}</small></div></div>)}{!actions.some(a=>a.status==='BLOCKED'||a.priority==='URGENT'||(a.dueAt&&new Date(a.dueAt)<new Date()&&a.status!=='DONE'))&&<EmptyLine text="No blocked, urgent or overdue tasks detected."/>}</div></section><section className="panel"><PanelHead title="Latest feedback signals" sub="Recent feedback to review."/><div className="compact-list">{[...feedback].slice(0,6).map(f=><div className="compact-item" key={f.id}><span className="priority-dot"/><div><b>{f.text}</b><small>{f.source} · {titleCase(f.sentiment)} · {titleCase(f.severity)}</small></div></div>)}{!feedback.length&&<EmptyLine text="No feedback has been captured yet."/>}</div></section></div><section className="panel"><PanelHead title="Digest narrative" sub="A snapshot you can use in a weekly product review."/><p className="digest-copy">{currentProduct?.name||'This product'} currently has {feedback.length} feedback records, {requirements.length} requirements, {actions.length} tasks and {releases.length} releases. {actions.filter(a=>a.status==='BLOCKED').length} tasks are blocked, while {actions.filter(a=>a.status!=='DONE').length} remain outstanding. {requirements.filter(r=>r.status==='SHIPPED').length} requirements have shipped. There are {metrics.length} performance indicators available for outcome tracking.</p><p className="muted small-text">This digest is generated from the current product records. Saved snapshots include shared tasks only and enable historical comparison.</p></section><section className="panel"><PanelHead title="Week-over-week movement" sub="Compare the latest checkpoint with the previous one using the same task visibility."/>{digestSnapshots.filter(s=>s.actionScope===digestSnapshots[0]?.actionScope).length>=2?<div className="table-panel"><table><thead><tr><th>Measure</th><th>Previous</th><th>Latest</th><th>Change</th></tr></thead><tbody>{(['feedback','feedbackOpen','requirements','requirementsInBuild','requirementsShipped','actions','actionsOutstanding','actionsBlocked','releases','releasesReady','releasesShipped'] as const).map(key=>{const latest=digestSnapshots[0]?.summary?.[key]??0;const previous=digestSnapshots.filter(s=>s.actionScope===digestSnapshots[0]?.actionScope)[1]?.summary?.[key]??0;const diff=Number(latest)-Number(previous);return <tr key={key}><td>{titleCase(key)}</td><td>{previous}</td><td>{latest}</td><td><span className={`pill ${diff>0?'red':diff<0?'green':''}`}>{diff>0?'+':''}{diff}</span></td></tr>;})}</tbody></table></div>:<EmptyLine text="Save at least two snapshots with the same task visibility to compare progress."/>}</section><section className="panel"><PanelHead title="Saved digest snapshots" sub="Historical product-review checkpoints."/><div className="compact-list">{digestSnapshots.map(s=><div className="compact-item" key={s.id}><span className="priority-dot"/><div><b>{s.title}</b><small>{new Date(s.createdAt).toLocaleString()} · {s.summary?.feedback??0} feedback · {s.summary?.actions??0} actions · {s.summary?.releases??0} releases · {s.actionScope==='LEGACY'?'Legacy snapshot: may include private tasks':'Shared tasks only'}</small></div></div>)}{!digestSnapshots.length&&<EmptyLine text="No snapshots saved yet. Save this week’s digest to begin tracking trends."/>}</div></section></>}
 {tab==='Audit'&&<><Toolbar title="Audit history" sub="A record of changes made across this product workspace."/><div className="panel table-panel"><table><thead><tr><th>Activity</th><th>Entity</th><th>Actor</th><th>When</th></tr></thead><tbody>{audit.map(a=><tr key={a.id}><td className="primary-cell">{titleCase(a.action)}<small>{a.entityId}</small></td><td>{a.entityType}</td><td>{a.actor?.name||a.actor?.email||'System'}</td><td>{new Date(a.createdAt).toLocaleString()}</td></tr>)}{!audit.length&&<tr><td colSpan={4}><EmptyLine text="No audit events available."/></td></tr>}</tbody></table></div></>}
 {tab==='Notifications'&&<><NotificationPreferences organisationId={orgId} token={token}/><NotificationsPanel organisationId={orgId} token={token} revision={recordRevision} focusRecordId={focusRecordId} onChanged={refreshActivity} onNavigate={openWork} onTaskUpdate={openNotificationTask}/></>}
 {tab==='Archived products'&&<><Toolbar title="Archived projects" sub="Archived work stays safe and can be restored at any time." action={<button className="secondary" onClick={async()=>{try{setArchivedProducts(await api<Product[]>('/products/archived',{},orgId,token));}catch(e){setError(e instanceof Error?e.message:'Could not refresh archived projects.');}}}>Refresh list</button>}/><div className="panel table-panel"><table><thead><tr><th>Project</th><th>Archived</th><th>Action</th></tr></thead><tbody>{archivedProducts.map((p:any)=><tr key={p.id}><td className="primary-cell">{p.name}{p.description&&<small>{p.description}</small>}</td><td>{date(p.archivedAt)}</td><td><button className="secondary" disabled={busy||!canWrite} onClick={async()=>{const restored=await run(()=>api(`/products/${p.id}/restore`,json('POST',{}),orgId,token));if(!restored)return;try{const [active,archived]=await Promise.all([api<Product[]>('/products',{},orgId,token),api<Product[]>('/products/archived',{},orgId,token)]);if(!scopeRef.current.startsWith(`${token}:${orgId}:`))return;setProducts(active);setArchivedProducts(archived);setProductId(p.id);setTab('Overview');setNotice(`${p.name} restored. All project work is available.`);}catch{if(scopeRef.current.startsWith(`${token}:${orgId}:`))setError('Project restored, but the active project list could not refresh. Reload the page to open it.');}}}>Restore project</button></td></tr>)}{!archivedProducts.length&&<tr><td colSpan={3}><EmptyLine text="No archived projects."/></td></tr>}</tbody></table></div><details className="panel project-more"><summary>What happens when I archive a project?</summary><p className="digest-copy">Archived projects stay out of the active selector. Their requests, requirements, tasks, releases and history remain available when restored.</p></details></>}
 {tab==='Migration'&&<><Toolbar title="Legacy workspace migration" sub="Bring projects and operational records forward from the original Product OS app."/><LegacyImportPanel organisationId={orgId} token={token} onImported={async()=>{const p=await api<Product[]>('/products',{},orgId,token);setProducts(p);if(p.length&&!productId)setProductId(p[0].id);if(productId)await refresh();}}/></>}
 {tab==='Requirements quality'&&<RequirementsQualityPanel productId={productId} organisationId={orgId} token={token}/> }
 {tab==='Approvals'&&<ApprovalsPanel productId={productId} organisationId={orgId} token={token} userId={user.id} canWrite={canWrite} focusRecordId={focusRecordId} revision={recordRevision} onChanged={refreshActivity} onOpenTarget={openTarget}/>}
 </Fragment>)}
 <footer className="footer"><span>Product OS 2.0</span><span>{busy?'Saving changes…':'Requirements · Tasks · Delivery'}</span></footer></main>
 {editingRecord&&<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setEditingRecord(null);}}><form className="modal record-modal" onSubmit={async e=>{e.preventDefault();const fd=new FormData(e.currentTarget);const v=(key:string)=>String(fd.get(key)||'');let path='',body:any={};const item=editingRecord.item;switch(editingRecord.kind){case 'feedback':path=`/feedback/${item.id}`;body={text:v('text'),status:v('status'),severity:v('severity'),theme:v('theme')||null,owner:v('owner')||null};break;case 'requirement':path=`/requirements/${item.id}`;body={title:v('title'),problem:v('problem'),userStory:v('userStory'),acceptance:v('acceptance'),status:v('status'),owner:v('owner')||null,priority:v('priority'),dueAt:v('dueAt')?new Date(v('dueAt')).toISOString():null,reach:Number(v('reach')),impact:Number(v('impact')),confidence:Number(v('confidence')),effort:Number(v('effort'))};break;case 'action':{const assignee=memberForAssignment(fd.get('assigneeEmail'));if(fd.get('assigneeEmail')&&!assignee){setError('Choose an assignee from this organisation.');return;}path=`/action-items/${item.id}`;body={title:v('title'),description:v('description'),status:v('status'),priority:v('priority'),assigneeId:assignee?.userId||null,dueAt:v('dueAt')?new Date(v('dueAt')).toISOString():null,startAt:v('startAt')?new Date(v('startAt')).toISOString():null,followUpAt:v('followUpAt')?new Date(v('followUpAt')).toISOString():null,requirementId:v('requirementId')||null,visibility:v('visibility')};break;}case 'release':path=`/releases/${item.id}`;body={version:v('version'),targetDate:v('targetDate')?new Date(v('targetDate')).toISOString():null};break;}const saved=await mutate(path,'PATCH',body);if(saved)setEditingRecord(null);}}><button type="button" className="modal-close" onClick={()=>setEditingRecord(null)}>×</button><div className="eyebrow">RECORD MANAGEMENT</div><h2>Edit {editingRecord.kind==='action'?'task':editingRecord.kind}</h2><p className="muted">Changes are validated and recorded in workspace audit history.</p><div className="form-grid">{editingRecord.kind==='feedback'&&<><label className="span-2">Request or feedback<textarea name="text" defaultValue={editingRecord.item.text} minLength={3} maxLength={10000} required /></label><label>Status<select name="status" defaultValue={editingRecord.item.status}><option value="OPEN">{titleCase('OPEN')}</option><option value="IN_PROGRESS">{titleCase('IN_PROGRESS')}</option><option value="DONE">{titleCase('DONE')}</option></select></label><label>Severity<select name="severity" defaultValue={editingRecord.item.severity}><option value="LOW">{titleCase('LOW')}</option><option value="MEDIUM">{titleCase('MEDIUM')}</option><option value="HIGH">{titleCase('HIGH')}</option><option value="CRITICAL">{titleCase('CRITICAL')}</option></select></label><label>Theme<input name="theme" defaultValue={editingRecord.item.theme||''}/></label><label>Owner<input name="owner" defaultValue={editingRecord.item.owner||''}/></label></>}{editingRecord.kind==='requirement'&&<RequirementFields requirement={editingRecord.item}/>}{editingRecord.kind==='action'&&<><label className="span-2">Title<input name="title" defaultValue={editingRecord.item.title} required/></label><label className="span-2">Description<textarea name="description" defaultValue={editingRecord.item.description||''}/></label><label>Status<select name="status" defaultValue={editingRecord.item.status}>{['TODO','IN_PROGRESS','BLOCKED','DONE'].map(x=><option key={x} value={x}>{titleCase(x)}</option>)}</select></label><label>Priority<select name="priority" defaultValue={editingRecord.item.priority}>{['LOW','MEDIUM','HIGH','URGENT'].map(x=><option key={x} value={x}>{titleCase(x)}</option>)}</select></label><label>Requirement<select name="requirementId" defaultValue={editingRecord.item.requirementId||''}><option value="">Not linked</option>{requirements.map(r=><option key={r.id} value={r.id}>{r.title}</option>)}</select></label><label>Visibility<select name="visibility" defaultValue={editingRecord.item.visibility||'PRIVATE'}><option value="PRIVATE" disabled={editingRecord.item.createdById!==user.id}>Private — only creator</option><option value="SHARED">Shared — organisation members</option></select><small>Choose Shared to assign to another member.</small></label><label>Start date<input name="startAt" type="date" defaultValue={editingRecord.item.startAt?.slice(0,10)||''}/></label><label>Follow-up date<input name="followUpAt" type="date" defaultValue={editingRecord.item.followUpAt?.slice(0,10)||''}/></label>{assignmentInput(editingRecord.item.assigneeId||'')}<label>Due date<input name="dueAt" type="date" defaultValue={editingRecord.item.dueAt?new Date(editingRecord.item.dueAt).toISOString().slice(0,10):''}/></label></>}{editingRecord.kind==='release'&&<><label>Version<input name="version" defaultValue={editingRecord.item.version} required/></label><label>Target date<input name="targetDate" type="date" defaultValue={editingRecord.item.targetDate?new Date(editingRecord.item.targetDate).toISOString().slice(0,10):''}/></label></>}</div><div className="row-actions"><button className="primary" disabled={busy}>Save changes</button><button type="button" className="secondary" onClick={()=>setEditingRecord(null)}>Cancel</button></div></form></div>}
 {isProjectManager&&managerTask?.organisationId===orgId&&managerTask?.productId===productId&&
   <ManagerTaskDialog key={managerTask.id} taskId={managerTask.id} organisationId={orgId} token={token} onClose={()=>setManagerTask(null)} onChanged={()=>void refresh()}/>}
 {staffTask?.workspace===staffWorkspace&&<AssignedTaskDialog key={staffTask.id} taskId={staffTask.id} organisationId={orgId} token={token}
  canWrite={canWrite} onClose={()=>setStaffTask(null)} onChanged={()=>{if(isStaff)setRecordRevision(value=>value+1);else void refresh().catch(()=>setError('Refresh to see the updated task.'));}}/>}
 {showCreateProduct&&canStartProject&&<div className="modal-backdrop"><form className="modal" onSubmit={createProduct}>
  <button type="button" className="modal-close" onClick={()=>setShowCreateProduct(false)} aria-label="Close project setup">×</button>
  <div className="eyebrow">PROJECT SETUP</div><h2>New project</h2>
  <p className="muted">Give it a name. Add requirements and tasks when you are ready.</p>
  <label>Project name<input value={newProduct} onChange={e=>setNewProduct(e.target.value)} required maxLength={120} placeholder="e.g. Customer portal"/></label>
  <button className="primary" disabled={busy||!newProduct.trim()}>Create project</button>
 </form></div>}
 {showCreateOrg&&<div className="modal-backdrop"><form className="modal" onSubmit={createOrg}><button type="button" className="modal-close" onClick={()=>setShowCreateOrg(false)}>×</button><div className="eyebrow">ORGANISATION SETUP</div><h2>Create a personal workspace</h2><p className="muted">Use a personal workspace for your own projects. <a href="/company-setup">Setting up for a company?</a></p><label>Workspace name<input value={orgName} onChange={e=>setOrgName(e.target.value)} required placeholder="e.g. Acme Product Team"/></label>{error&&<div className="alert error">{error}</div>}<button className="primary">Create organisation</button></form></div>}
 </div>;
}
function Stat({label,value,note,icon,onClick}:{label:string;value:number;note:string;icon:IconName;onClick?:()=>void}){const content=<><div className="stat-top"><span>{label}</span><i><Icon name={icon}/></i></div><strong>{value}</strong><small>{note}{onClick?' · View →':''}</small></>;return onClick?<button type="button" className="stat-card stat-link" onClick={onClick}>{content}</button>:<div className="stat-card">{content}</div>}
function PanelHead({title,sub}:{title:string;sub:string}){return <div className="panel-head"><div><h3>{title}</h3><p>{sub}</p></div></div>}
function Toolbar({title,sub,action}:{title:string;sub:string;action?:React.ReactNode}){return <div className="toolbar"><div><h2>{title}</h2><p>{sub}</p></div>{action}</div>}
function Snapshot({label,value,total,onClick}:{label:string;value:number;total:number;onClick?:()=>void}){const pct=total?Math.round(value/total*100):0;const content=<><div><span>{label}{onClick?' →':''}</span><b>{value}/{total}</b></div><div className="progress"><i style={{width:`${pct}%`}}/></div></>;return onClick?<button type="button" className="snapshot-row snapshot-link" onClick={onClick}>{content}</button>:<div className="snapshot-row">{content}</div>}
function EmptyLine({text}:{text:string}){return <div className="empty-line">{text}</div>}


