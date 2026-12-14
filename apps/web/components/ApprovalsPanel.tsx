'use client';
import { useEffect, useRef, useState } from 'react';
import { api, json } from '@/lib/api';
import { workEntityForRecordType } from '@/lib/work-links';

type Member={userId:string;role:string;user:{id:string;name:string|null;email:string}};
type TargetOption={id:string;label:string};
type Approval={id:string;title:string;rationale:string;targetType:string;targetId:string;status:string;dueAt:string|null;createdAt:string;decisionNote:string;requester:{id:string;name:string|null;email:string}|null;approver:{id:string;name:string|null;email:string}|null;requesterUserId:string|null;approverUserId:string|null};
type Props={productId:string;organisationId:string;token:string;userId:string;canWrite:boolean;focusRecordId?:string;revision?:number;onChanged?:()=>Promise<void>|void;onOpenTarget?:(targetType:string,id:string)=>void};
const targetTypes=['REQUIREMENT','CHANGE_REQUEST','RELEASE','DEPLOYMENT','UAT_CYCLE','EVIDENCE','DECISION','RISK'];
const label=(value:string)=>value.replaceAll('_',' ').toLowerCase();

export default function ApprovalsPanel({productId,organisationId,token,userId,canWrite,focusRecordId,revision=0,onChanged,onOpenTarget}:Props){
 const [snapshot,setSnapshot]=useState<{key:string;rows?:Approval[];members?:Member[];error?:string}|null>(null);
 const [targetSnapshot,setTargetSnapshot]=useState<{key:string;rows?:TargetOption[];error?:string}|null>(null);
 const [retry,setRetry]=useState(0);
 const [operation,setOperation]=useState<{scope:string;busy:boolean;error?:string;notice?:string}|null>(null);
 const [scopeFilter,setScopeFilter]=useState('ALL');
 const [title,setTitle]=useState('');const [rationale,setRationale]=useState('');const [targetType,setTargetType]=useState('REQUIREMENT');const [targetId,setTargetId]=useState('');const [approverUserId,setApproverUserId]=useState('');const [dueAt,setDueAt]=useState('');
 const [decision,setDecision]=useState<{id:string;value:'APPROVED'|'REJECTED';note:string}|null>(null);
 const scope=`${organisationId}:${productId}:${token}`;
 const currentScope=useRef(scope);currentScope.current=scope;
 const mutation=useRef(false);
 const focused=useRef('');
 const key=`${scope}:${revision}:${retry}:${focusRecordId||''}`;
 const ready=snapshot?.key===key&&!!snapshot.rows;
 const rows=ready?snapshot.rows!:[];const members=ready?snapshot.members!:[];
 const loading=!ready&&!(snapshot?.key===key&&snapshot.error);
 const busy=operation?.scope===scope&&operation.busy;
 const notice=operation?.scope===scope?operation.notice:undefined;
 const error=snapshot?.key===key?snapshot.error:undefined;
 const operationError=operation?.scope===scope?operation.error:undefined;
 const targetKey=`${scope}:${targetType}:${revision}:${retry}`;
 const targets=targetSnapshot?.key===targetKey?targetSnapshot.rows||[]:[];
 const targetError=targetSnapshot?.key===targetKey?targetSnapshot.error:undefined;
 const refresh=()=>setRetry(value=>value+1);
 useEffect(()=>{currentScope.current=scope;return()=>{currentScope.current='';};},[scope]);
 useEffect(()=>{setTitle('');setRationale('');setTargetId('');setApproverUserId('');setDueAt('');setDecision(null);setScopeFilter('ALL');setOperation(null);focused.current='';},[scope]);
 useEffect(()=>{setScopeFilter('ALL');setDecision(null);focused.current='';},[focusRecordId]);
 useEffect(()=>{
  if(!productId)return;
  const controller=new AbortController();
  Promise.all([
   api<Approval[]>(`/products/${productId}/approvals`,{signal:controller.signal},organisationId,token),
   api<Member[]>(`/organisations/${organisationId}/members`,{signal:controller.signal},organisationId,token),
   focusRecordId?api<Approval>(`/products/${productId}/approvals/${focusRecordId}`,{signal:controller.signal},organisationId,token):Promise.resolve(null),
  ]).then(([rows,members,selected])=>{if(!controller.signal.aborted)setSnapshot({key,rows:selected?[selected,...rows.filter(row=>row.id!==selected.id)]:rows,members});})
   .catch(error=>{if(!controller.signal.aborted)setSnapshot({key,error:error instanceof Error?error.message:'Unable to load approval requests.'});});
  return()=>controller.abort();
 },[key,productId,organisationId,token,focusRecordId]);
 useEffect(()=>{
  if(!canWrite||!productId)return;
  const controller=new AbortController();
  api<TargetOption[]>(`/products/${productId}/approval-targets?targetType=${targetType}`,{signal:controller.signal},organisationId,token)
   .then(rows=>{if(!controller.signal.aborted)setTargetSnapshot({key:targetKey,rows});})
   .catch(error=>{if(!controller.signal.aborted)setTargetSnapshot({key:targetKey,error:error instanceof Error?error.message:'Unable to load approval targets.'});});
  return()=>controller.abort();
 },[targetKey,canWrite,productId,targetType,organisationId,token]);
 useEffect(()=>{
  if(!ready||!focusRecordId||focused.current===`${scope}:${focusRecordId}`)return;
  const row=document.getElementById(`approval-record-${focusRecordId}`);
  if(row){row.scrollIntoView({block:'center'});row.focus({preventScroll:true});focused.current=`${scope}:${focusRecordId}`;}
 },[ready,focusRecordId,scope,scopeFilter]);
 const act=async(path:string,method:string,body:unknown,success:string,after?:()=>void)=>{
  if(mutation.current)return;mutation.current=true;
  const expected=scope;setOperation({scope:expected,busy:true});
  try{
   await api(path,json(method,body),organisationId,token);
   if(currentScope.current!==expected)return;
   after?.();setOperation({scope:expected,busy:false,notice:success});
   try{if(onChanged)await onChanged();else refresh();}catch{if(currentScope.current===expected){refresh();setOperation({scope:expected,busy:false,notice:success,error:'The change was saved. Refresh the workspace to update its other views.'});}}
  }catch(error){if(currentScope.current===expected)setOperation({scope:expected,busy:false,error:error instanceof Error?error.message:'Unable to update approval workflow.'});}
  finally{mutation.current=false;}
 };
 const now=new Date();const today=Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate());
 const isOverdue=(row:Approval)=>row.status==='PENDING'&&!!row.dueAt&&new Date(row.dueAt).getTime()<today;
 const pending=rows.filter(row=>row.status==='PENDING').length;
 const mine=rows.filter(row=>row.status==='PENDING'&&row.approverUserId===userId).length;
 const filtered=rows.filter(row=>scopeFilter==='ALL'||(scopeFilter==='PENDING'&&row.status==='PENDING')||(scopeFilter==='ASSIGNED'&&row.approverUserId===userId)||(scopeFilter==='REQUESTED'&&row.requesterUserId===userId));
 const create=(event:React.FormEvent)=>{
  event.preventDefault();if(!canWrite)return;
  void act(`/products/${productId}/approvals`,'POST',{title,rationale,targetType,targetId,approverUserId,dueAt:dueAt?`${dueAt}T23:59:00.000Z`:null},'Approval request submitted.',()=>{setTitle('');setRationale('');setTargetId('');setDueAt('');});
 };
 return <div className="workspace-stack">
  <div className="toolbar"><div><h2>Approval inbox</h2><p>Request, review and record accountable decisions with an auditable history.</p></div><button type="button" className="secondary" onClick={refresh} disabled={loading||busy}>Refresh</button></div>
  {notice&&<div className="alert success" role="status">{notice}</div>}{(error||operationError)&&<div className="alert error" role="alert"><span>{error||operationError}</span>{error&&<button type="button" className="secondary" onClick={refresh}>Try again</button>}</div>}
  {loading&&<p role="status">Loading approvals…</p>}
  {ready&&<>
   {canWrite&&<section className="panel"><div className="panel-head"><div><h3>Request an approval</h3><p>Choose the record being approved and assign another organisation member. Self-approval is not allowed.</p></div></div>{targetError&&<div className="alert error" role="alert">{targetError}<button type="button" className="secondary" onClick={refresh}>Try again</button></div>}<form className="form-grid" onSubmit={create}>
    <label className="span-2">Approval title<input value={title} onChange={event=>setTitle(event.target.value)} required minLength={3} maxLength={180} placeholder="e.g. Approve revised release scope"/></label>
    <label>Record type<select value={targetType} onChange={event=>{setTargetType(event.target.value);setTargetId('');}}>{targetTypes.map(type=><option key={type} value={type}>{label(type)}</option>)}</select></label>
    <label>Record to approve<select value={targetId} onChange={event=>setTargetId(event.target.value)} required><option value="">Select a record</option>{targets.map(target=><option key={target.id} value={target.id}>{target.label}</option>)}</select></label>
    <label>Approver<select value={approverUserId} onChange={event=>setApproverUserId(event.target.value)} required><option value="">Select an approver</option>{members.filter(member=>member.userId!==userId).map(member=><option key={member.userId} value={member.userId}>{member.user.name||member.user.email} · {member.role}</option>)}</select></label>
    <label>Due date<input type="date" value={dueAt} onChange={event=>setDueAt(event.target.value)}/></label><label className="span-2">Reason and decision context<textarea value={rationale} onChange={event=>setRationale(event.target.value)} required minLength={5} maxLength={10000} rows={3} placeholder="Explain what needs approval, why, and any relevant impact."/></label>
    <div className="span-2"><button className="primary" disabled={busy||!title.trim()||!targetId||!approverUserId||!rationale.trim()}>Submit approval request</button></div>
   </form></section>}
   <div className="stats-grid"><div className="stat-card"><span>Pending in this list</span><strong>{pending}</strong></div><div className="stat-card"><span>Assigned to me in this list</span><strong>{mine}</strong></div><div className="stat-card"><span>Overdue in this list</span><strong>{rows.filter(isOverdue).length}</strong></div></div>
   <section className="panel"><div className="toolbar-row"><div><h3>Approval records</h3><p className="muted">Decisions are restricted to the assigned approver. My Work shows the full assigned queue.</p></div><select aria-label="Filter approval records" value={scopeFilter} onChange={event=>setScopeFilter(event.target.value)}><option value="ALL">All requests</option><option value="PENDING">Pending</option><option value="ASSIGNED">Assigned to me</option><option value="REQUESTED">Requested by me</option></select></div>
    {rows.length>=300&&<p className="muted small-text">Showing up to 300 requests, plus the request opened directly.</p>}
    <div className="table-panel"><table><thead><tr><th>Request</th><th>Record</th><th>Requester / approver</th><th>Due</th><th>Status</th><th>Decision</th></tr></thead><tbody>{filtered.map(row=><tr key={row.id} id={`approval-record-${row.id}`} tabIndex={-1} className={focusRecordId===row.id?'register-row-focused':undefined}>
     <td className="primary-cell">{row.title}<small>{row.rationale}</small></td><td>{onOpenTarget&&row.targetType!=='INITIATIVE'&&workEntityForRecordType(row.targetType)?<button type="button" className="text-button" onClick={()=>onOpenTarget(workEntityForRecordType(row.targetType)!,row.targetId)}>Open {label(row.targetType)}</button>:row.targetType==='INITIATIVE'?'Historical record':label(row.targetType)}</td>
     <td>{row.requester?.name||row.requester?.email||'Former member'}<small>To: {row.approver?.name||row.approver?.email||'Former member'}</small></td><td>{row.dueAt?<>{new Date(row.dueAt).toLocaleDateString(undefined,{timeZone:'UTC'})}{isOverdue(row)&&<small className="text-danger">Overdue</small>}</>:'—'}</td><td><span className={`pill ${row.status==='APPROVED'?'green':row.status==='REJECTED'?'red':''}`}>{label(row.status)}</span></td>
     <td>{row.status==='PENDING'?<>{decision?.id===row.id&&row.approverUserId===userId?<form className="stack" onSubmit={event=>{event.preventDefault();void act(`/products/${productId}/approvals/${row.id}/decision`,'PATCH',{decision:decision.value,decisionNote:decision.note.trim()},'Approval decision saved.',()=>setDecision(null));}}><label>Decision note<textarea aria-label={`Decision note for ${row.title}`} value={decision.note} onChange={event=>setDecision({...decision,note:event.target.value})} required minLength={3} maxLength={5000} rows={2}/></label><div className="row-actions"><button className="secondary" disabled={busy||decision.note.trim().length<3}>{decision.value==='APPROVED'?'Confirm approval':'Confirm rejection'}</button><button type="button" className="text-button" disabled={busy} onClick={()=>setDecision(null)}>Cancel</button></div></form>:<div className="row-actions">{row.approverUserId===userId&&<><button type="button" className="secondary" disabled={busy} onClick={()=>setDecision({id:row.id,value:'APPROVED',note:''})}>Approve</button><button type="button" className="secondary" disabled={busy} onClick={()=>setDecision({id:row.id,value:'REJECTED',note:''})}>Reject</button></>}{row.requesterUserId===userId&&<button type="button" className="ghost" disabled={busy} onClick={()=>act(`/products/${productId}/approvals/${row.id}/withdraw`,'PATCH',{},'Approval request withdrawn.')}>Withdraw</button>}</div>}</>:row.decisionNote||'—'}</td>
    </tr>)}{!filtered.length&&<tr><td colSpan={6}>No approval requests in this view.</td></tr>}</tbody></table></div>
   </section>
  </>}
  <p className="muted small-text">Approval requests record decisions. Apply resulting changes through the linked record’s normal workflow.</p>
 </div>;
}
