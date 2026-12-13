'use client';
import { useEffect, useRef, useState } from 'react';
import { api, json } from '../lib/api';
import { workTabForEntity, workKindForEntity, type OpenWork, type WorkTarget } from '@/lib/work-links';

type Props = { staff?:boolean; productId:string; organisationId:string; token:string; revision?:number; onChanged?:()=>Promise<void>|void; onNavigate:OpenWork };
type Page = { page:number; pageSize:number; total:number };
type Action = { id:string; productId:string; title:string; status:string; priority:string; dueAt:string|null; startAt:string|null; overdue:boolean; requirement?:{id:string;title:string}|null; initiative?:{id:string;name:string}|null };
type Approval = { id:string; productId:string; title:string; targetType:string; dueAt:string|null; overdue:boolean; requester?:{name:string|null;email:string}|null };
type FollowUp = { id:string; productId:string; title:string; status:string; priority:string; dueAt:string|null; followUpAt:string; due:boolean; tracker:{id:string;title:string} };
type Notification = { id:string; title:string; body:string; entityType:string|null; entityId:string|null; createdAt:string };
type Queue = {
 returnedTask?:{id:string;productId:string;title:string;reason:string}|null;
 summary:{actionCount:number;overdueActionCount:number;approvalCount:number;overdueApprovalCount:number;unreadNotificationCount:number;followUpCount:number;dueFollowUpCount:number};
 actions:Action[]; approvals:Approval[]; followUps:FollowUp[]; notifications:Notification[];
 pagination:{actions:Page;approvals:Page;followUps:Page;notifications:Page};
};
type NotificationTarget = { available:boolean; target:WorkTarget|null };
const label = (v:string) => v === 'TODO' ? 'To do' : v.replaceAll('_',' ').toLowerCase();
const date = (v:string) => new Date(v).toLocaleDateString(undefined,{timeZone:'UTC'});
const due = (v:string|null) => v ? `Due ${date(v)}` : 'No due date';

function Pages({name,value,onPage}:{name:string;value:Page;onPage:(page:number)=>void}) {
 const last=Math.max(1,Math.ceil(value.total/value.pageSize));
 if(last===1&&value.page===1)return null;
 return <nav className="release-work-pages" aria-label={`${name} pages`}><button type="button" className="secondary" aria-label={`Previous ${name}`} disabled={value.page<=1} onClick={()=>onPage(value.page-1)}>Previous</button><span className="small-text">Page {value.page} of {last}</span><button type="button" className="secondary" aria-label={`Next ${name}`} disabled={value.page>=last} onClick={()=>onPage(value.page+1)}>Next</button></nav>;
}

export default function MyWorkPanel({staff=false,productId,organisationId,token,revision=0,onChanged,onNavigate}:Props) {
 const [pages,setPages]=useState({actions:1,approvals:1,followUps:1,notifications:1});
 const [retry,setRetry]=useState(0);
 const [snapshot,setSnapshot]=useState<{key:string;data?:Queue;error?:string}|null>(null);
 const [operation,setOperation]=useState<{scope:string;id:string;error?:string}|null>(null);
 const scope=`${organisationId}:${productId}:${token}`;
 const currentScope=useRef(scope);currentScope.current=scope;
 const mutation=useRef(false);
 const key=`${scope}:${revision}:${pages.actions}:${pages.approvals}:${pages.followUps}:${pages.notifications}:${retry}`;
 const data=snapshot?.key===key?snapshot.data:undefined;
 const error=snapshot?.key===key?snapshot.error:undefined;
 const returnedTask=data?.returnedTask;
 const operationError=operation?.scope===scope?operation.error:undefined;
 const busy=operation?.scope===scope&&operation.id?operation.id:'';
 const loading=!data&&!error;
 useEffect(()=>{currentScope.current=scope;return()=>{currentScope.current='';};},[scope]);
 useEffect(()=>{setPages({actions:1,approvals:1,followUps:1,notifications:1});setOperation(null);},[scope]);
 useEffect(()=>{
  if(!productId)return;
  const controller=new AbortController();
  api<Queue>(`/products/${productId}/my-work?actionPage=${pages.actions}&approvalPage=${pages.approvals}&followUpPage=${pages.followUps}&notificationPage=${pages.notifications}`,{signal:controller.signal},organisationId,token)
   .then(value=>{if(!controller.signal.aborted)setSnapshot({key,data:value});})
   .catch(error=>{if(!controller.signal.aborted)setSnapshot({key,error:error instanceof Error?error.message:'Could not load your work.'});});
  return()=>controller.abort();
 },[key,productId,organisationId,token,pages.actions,pages.approvals,pages.followUps,pages.notifications]);
 useEffect(()=>{
  if(!data)return;
  setPages(current=>{const next={...current};let changed=false;for(const name of Object.keys(next) as (keyof typeof next)[]){const last=Math.max(1,Math.ceil(data.pagination[name].total/data.pagination[name].pageSize));if(next[name]>last){next[name]=last;changed=true;}}return changed?next:current;});
 },[data]);
 const page=(name:keyof typeof pages,value:number)=>setPages(current=>({...current,[name]:value}));
 const refresh=()=>setRetry(value=>value+1);
 const markRead=async(id:string,open=false)=>{
  if(busy||mutation.current)return;mutation.current=true;
  const expected=scope;setOperation({scope:expected,id});
  try{
   const resolved=open?await api<NotificationTarget>(`/notifications/${id}/target`,{},organisationId,token):null;
   if(currentScope.current!==expected)return;
   await api(`/notifications/${id}/read`,json('PATCH',{}),organisationId,token);
   if(currentScope.current!==expected)return;
   if(onChanged)await onChanged();else refresh();
   if(currentScope.current!==expected)return;
   if(open){const target=resolved?.target;const tab=target?workTabForEntity(target.entityType):undefined;
    if(resolved?.available&&target&&tab)onNavigate(tab,target.entityType==='PersonalTracker'?undefined:target.entityId,target.productId,target.entityType==='PersonalTracker'?target.entityId:target.trackerId,workKindForEntity(target.entityType));
    else onNavigate('Notifications',id);
   }
   setOperation(null);
  }catch(error){if(currentScope.current===expected)setOperation({scope:expected,id:'',error:error instanceof Error?error.message:'Could not update this notification.'});}
  finally{mutation.current=false;}
 };
 return <div className="workspace-intelligence">
  <div className="toolbar"><div><div className="eyebrow">YOUR WORKSPACE / PERSONAL QUEUE</div><h2>My Work</h2><p>{staff?'Open your assigned tasks, update progress and submit for review.':'Open your assigned work, review approvals and follow up on updates from one place.'}</p></div><div className="row-actions"><button type="button" className="secondary" onClick={()=>onNavigate('Conversations')}>Conversations</button><button type="button" className="secondary" onClick={refresh} disabled={loading}>{loading?'Refreshing…':'Refresh'}</button>{!staff&&<details className="task-extra"><summary>More</summary><button type="button" className="text-button" onClick={()=>onNavigate('Personal Tracking')}>Personal trackers</button></details>}</div></div>
  {(error||operationError)&&<div className="alert error" role="alert"><span>{error||operationError}</span>{error&&<button type="button" className="secondary" onClick={refresh}>Try again</button>}</div>}
  {loading&&<p role="status">Loading your work…</p>}
  {data&&<>
   {returnedTask&&<section className="panel" aria-labelledby="my-work-needs-action">
    <div className="panel-head"><div><h3 id="my-work-needs-action">Needs my action</h3><p>Returned for changes</p></div></div>
    <div className="compact-item"><span className="priority-dot high" aria-hidden="true"/>
     <div className="work-item-copy"><strong>{returnedTask.title}</strong><p><b>Reviewer’s reason:</b> {returnedTask.reason}</p></div>
     <div className="row-actions"><button type="button" className="primary" onClick={()=>onNavigate('Action items',returnedTask.id,returnedTask.productId)}>Open returned task</button></div>
    </div>
   </section>}
   <div className="stats-grid">
    <button type="button" className="stat-card stat-link" onClick={()=>document.getElementById('my-work-actions')?.scrollIntoView({block:'start'})}><span className="stat-top">Open actions</span><strong>{data.summary.actionCount}</strong><small>{data.summary.overdueActionCount} overdue</small></button>
    {!staff&&<button type="button" className="stat-card stat-link" onClick={()=>document.getElementById('my-work-approvals')?.scrollIntoView({block:'start'})}><span className="stat-top">Approvals to review</span><strong>{data.summary.approvalCount}</strong><small>{data.summary.overdueApprovalCount} overdue</small></button>}
    {!staff&&<button type="button" className="stat-card stat-link" onClick={()=>document.getElementById('my-work-follow-ups')?.scrollIntoView({block:'start'})}><span className="stat-top">Personal follow-ups</span><strong>{data.summary.followUpCount}</strong><small>{data.summary.dueFollowUpCount} due now</small></button>}
    <button type="button" className="stat-card stat-link" onClick={()=>document.getElementById('my-work-notifications')?.scrollIntoView({block:'start'})}><span className="stat-top">Unread updates</span><strong>{data.summary.unreadNotificationCount}</strong><small>Across this workspace</small></button>
   </div>
   <div className="content-grid">
    <section className="panel" id="my-work-actions"><div className="panel-head"><div><h3>Assigned to me</h3><p>Open an action to update it or follow its linked requirement.</p></div>{!staff&&<button type="button" className="text-button" onClick={()=>onNavigate('Action items')}>Open task register →</button>}</div><div className="compact-list">{data.actions.map(action=><button type="button" className="compact-item linked-task" key={action.id} onClick={()=>onNavigate('Action items',action.id,action.productId)}><span className={`priority-dot ${action.overdue?'urgent':action.priority.toLowerCase()}`}/><span className="work-item-copy"><b>{action.title}</b><small>{label(action.status)}{['HIGH','URGENT'].includes(action.priority)?' · '+label(action.priority):''}{action.overdue?' · Overdue':action.dueAt?' · '+due(action.dueAt):''}</small>{action.startAt&&<small>Start {date(action.startAt)}</small>}{!staff&&(action.requirement||action.initiative)&&<small>{action.requirement?.title||action.initiative?.name}</small>}</span><span aria-hidden="true">→</span></button>)}{!data.actions.length&&<p className="empty-line">{data.pagination.actions.total?'No actions on this page.':'No open action items are assigned to you.'}</p>}</div><Pages name="assigned actions" value={data.pagination.actions} onPage={value=>page('actions',value)}/></section>
   {!staff&&<section className="panel" id="my-work-approvals"><div className="panel-head"><div><h3>Approvals waiting</h3><p>Open a request to review its context and record a decision.</p></div><button type="button" className="text-button" onClick={()=>onNavigate('Approvals')}>Review approvals →</button></div><div className="compact-list">{data.approvals.map(approval=><button type="button" className="compact-item linked-task" key={approval.id} onClick={()=>onNavigate('Approvals',approval.id,approval.productId)}><span className={`priority-dot ${approval.overdue?'urgent':'high'}`}/><span className="work-item-copy"><b>{approval.title}</b><small>{label(approval.targetType)} · From {approval.requester?.name||approval.requester?.email||'Workspace member'} · {approval.overdue?'Overdue':due(approval.dueAt)}</small></span><span aria-hidden="true">→</span></button>)}{!data.approvals.length&&<p className="empty-line">{data.pagination.approvals.total?'No approvals on this page.':'No approvals are waiting for your decision.'}</p>}</div><Pages name="approvals" value={data.pagination.approvals} onPage={value=>page('approvals',value)}/></section>}
   </div>
   {!staff&&<section className="panel" id="my-work-follow-ups"><div className="panel-head"><div><h3>Personal follow-ups</h3><p>Scheduled follow-ups from trackers and individual actions you can access.</p></div><button type="button" className="text-button" onClick={()=>onNavigate('Personal Tracking')}>Open personal tracking →</button></div><div className="compact-list">{data.followUps.map(action=><button type="button" className="compact-item linked-task" key={action.id} onClick={()=>onNavigate('Personal Tracking',action.id,action.productId,action.tracker.id)}><span className={`priority-dot ${action.priority.toLowerCase()}`}/><span className="work-item-copy"><b>{action.title}</b><small>{action.tracker.title} · Follow up {date(action.followUpAt)} · {action.due?'Due now · ':''}{label(action.status)}</small></span><span aria-hidden="true">→</span></button>)}{!data.followUps.length&&<p className="empty-line">{data.pagination.followUps.total?'No follow-ups on this page.':'No personal follow-ups are scheduled.'}</p>}</div><Pages name="personal follow-ups" value={data.pagination.followUps} onPage={value=>page('followUps',value)}/></section>}
   <section className="panel" id="my-work-notifications"><div className="panel-head"><div><h3>Unread updates</h3><p>Open the related record or mark an update as read.</p></div><button type="button" className="text-button" onClick={()=>onNavigate('Notifications')}>Open notifications →</button></div><div className="compact-list">{data.notifications.map(notification=><div className="compact-item" key={notification.id}><span className="priority-dot high"/><div className="work-item-copy"><b>{notification.title}</b><small>{notification.body} · {new Date(notification.createdAt).toLocaleString()}</small></div><div className="row-actions">{notification.entityType&&workTabForEntity(notification.entityType)&&<button type="button" className="text-button" disabled={!!busy} onClick={()=>markRead(notification.id,true)}>{busy===notification.id?'Opening…':'Open related record'}</button>}<button type="button" className="text-button" disabled={!!busy} onClick={()=>markRead(notification.id)}>Mark read</button></div></div>)}{!data.notifications.length&&<p className="empty-line">{data.pagination.notifications.total?'No updates on this page.':"You're up to date. No unread notifications."}</p>}</div><Pages name="unread updates" value={data.pagination.notifications} onPage={value=>page('notifications',value)}/></section>
   <p className="muted work-footnote">Updates open the original record—no duplicate tasks or separate activity copies.</p>
  </>}
 </div>;
}
