'use client';
import { SupportingMaterialsList } from './SupportingMaterials';
import { useEffect, useState } from 'react';
import { api, apiDownload, json } from '@/lib/api';

type Review = { id:string; version:number; status:string; rationale:string|null; createdAt:string; decidedAt:string|null; decisionNote:string|null; approverUserId?:string|null; submittedDocument?:{id:string;fileName:string}|null };
type Comment = { id:string; body:string; author:{name:string|null;email:string}; createdAt:string; occurredAt:string|null; sourceAuthor:string|null };
type Context = { title:string; productId:string; description:string; status:string; taskVersion:number; assignee:string|null; assignedAt:string|null;
  blocker?:{state:'WAITING_FOR_MANAGER'|'READY_TO_RESUME'|'ASSIGNEE_BLOCKED';note:string|null}|null;canClearBlocker?:boolean;
  source?:{id:string;text:string}|null; requirement:{title:string;problem:string;userStory:string;acceptance:string}|null; reviews:Review[]; comments:Comment[] };
const time = (value:string) => new Date(value).toLocaleString();
const label = (value:string) => ({TODO:'Pending',IN_PROGRESS:'In progress',BLOCKED:'Blocked',DONE:'Completed'}[value] || value);
const state = (value:string) => ({PENDING:'Awaiting review',APPROVED:'Approved',REJECTED:'Returned'}[value] || value);

function Submission({text}:{text:string}){
 const parts=text.match(/^([\s\S]*)\n\nEvidence link: (https?:[^\s]+)$/i);
 let url:URL|undefined;
 try { if(parts){const x=new URL(parts[2]); if(['http:','https:'].includes(x.protocol)&&!x.username&&!x.password)url=x;} } catch {}
 return <><p className="comment-body">{url&&parts?parts[1]:text}</p>{url&&<a href={url.href} target="_blank" rel="noopener noreferrer">Open submitted evidence</a>}</>;
}
export default function TaskReviewContext({taskId,organisationId,token,inReview=false,onOpenFeedback,onChanged}:{taskId:string;organisationId:string;token:string;inReview?:boolean;onOpenFeedback?:(id:string)=>void;onChanged?:()=>void}){
 const [data,setData]=useState<Context|null>(null);
 const [error,setError]=useState('');
 const [blockerError,setBlockerError]=useState('');
 const [saving,setSaving]=useState(false);
 useEffect(()=>{const abort=new AbortController();api<Context>(`/action-items/${taskId}/manager-detail`,{signal:abort.signal},organisationId,token).then(x=>{if(!abort.signal.aborted)setData(x)}).catch(()=>{if(!abort.signal.aborted)setError('Task details could not be loaded.')});return ()=>abort.abort()},[taskId,organisationId,token]);
 if(error)return <p role="alert">{error}</p>;
 if(!data)return <p role="status">Loading task details…</p>;
 return <div className="stack">
  {!inReview&&<header><h3>{data.title}</h3><p>{label(data.status)} · Version {data.taskVersion}</p></header>}
  <section><h3>Assignment</h3><p><strong>Assigned to:</strong> {data.assignee||'Unassigned'}</p>
   <p><strong>Assigned on:</strong> {data.assignedAt?time(data.assignedAt):'Not recorded'}</p>
   {data.description&&<p className="comment-body">{data.description}</p>}
  </section>
  {!inReview&&data.blocker&&<section className="task-studio-section">
   <h3>{data.blocker.state==='WAITING_FOR_MANAGER'?'Waiting for manager':data.blocker.state==='READY_TO_RESUME'?'Ready to resume':'Task blocker'}</h3>
   {data.blocker.note&&<p className="comment-body">{data.blocker.note}</p>}
   {data.canClearBlocker&&data.blocker.state==='WAITING_FOR_MANAGER'&&<form className="stack" onSubmit={async event=>{
     event.preventDefault();
     if(saving)return;
     const note=String(new FormData(event.currentTarget).get('resolution')||'').trim();
     if(note.length<3){setBlockerError('Record what resolved the blocker.');return;}
     setSaving(true);setBlockerError('');
     try {
       const result=await api<{blocker:Context['blocker']}>(`/action-items/${encodeURIComponent(taskId)}/resolve-blocker`,json('POST',{action:'CLEAR',note}),organisationId,token);
       setData(value=>value&&{...value,blocker:result.blocker});onChanged?.();
     } catch(err) { setBlockerError(err instanceof Error?err.message:'The blocker could not be cleared.'); }
     finally { setSaving(false); }
   }}>
    <label>Clarification or resolution<textarea name="resolution" required minLength={3} maxLength={2000} rows={3} disabled={saving}/></label>
    <div><button type="submit" className="primary" disabled={saving}>{saving?'Clearing…':'Clear blocker'}</button></div>
   </form>}
   {blockerError&&<p className="alert error" role="alert">{blockerError}</p>}
  </section>}
  {data.source&&<section><h3>Client request or feedback</h3><p className="comment-body">{data.source.text}</p>{onOpenFeedback&&<button type="button" className="text-button" onClick={()=>onOpenFeedback(data.source!.id)}>Open client request</button>}</section>}
  <section><h3>Linked requirement</h3>{data.requirement?<><p><strong>{data.requirement.title}</strong></p>
   {data.requirement.acceptance&&<p className="comment-body">{data.requirement.acceptance}</p>}</>:<p>No requirement linked.</p>}</section>
    <SupportingMaterialsList path={'/action-items/'+encodeURIComponent(taskId)+'/supporting-materials'} organisationId={organisationId} token={token}/>
  {!inReview&&<section><h3>Submission and review history</h3>{data.reviews.length?<ol className="stack">{data.reviews.map(r=>{const own=r.approverUserId===null&&r.decisionNote==='Completed by the project manager'; return <li key={r.id}>
   <strong>Version {r.version} · {own?'Completed by project manager':state(r.status)}</strong><p>{own?'Completed':'Submitted'} {time(r.createdAt)}{!own&&r.decidedAt?` · Decided ${time(r.decidedAt)}`:''}</p>
   {r.rationale&&<Submission text={r.rationale}/>}{r.submittedDocument&&<button type="button" className="text-button" onClick={()=>{const d=r.submittedDocument!;void apiDownload(`/products/${data.productId}/documents/${d.id}/download`,organisationId,token,d.fileName).catch(()=>setError('Could not download the submission file.'));}}>Download {r.submittedDocument.fileName}</button>}
   {!own&&r.decisionNote&&<p className="comment-body"><strong>Manager note:</strong> {r.decisionNote}</p>}
  </li>})}</ol>:<p>No submissions yet.</p>}</section>}
  {!!data.comments.length&&<details><summary>Task comments ({data.comments.length})</summary><ul>{data.comments.map(c=><li key={c.id}>
   <strong>{c.sourceAuthor||c.author.name||c.author.email}</strong> · {time(c.occurredAt||c.createdAt)}<p className="comment-body">{c.body}</p>
  </li>)}</ul></details>}
 </div>;
}
