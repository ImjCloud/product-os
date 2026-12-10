'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';

type Props={productId:string;organisationId:string;token:string;onOpenTarget?:(type:string,id:string)=>void};
type Traceability={summary:Record<string,number>;unlinked:Record<string,number>;requirements:Array<{id:string;title:string;status:string;feedback:Array<{id:string;text:string;status:string}>;actionItems:Array<{id:string;title:string;status:string}>;testCases:Array<{id:string;key:string;title:string;status:string;executions:Array<{status:string;executedAt:string;defectReference:string|null}>}>;release:{id:string;version:string;status:string}|null;initiative:{id:string;name:string;status:string}|null}>};
type Assurance={counts:Record<string,number>;releases:Array<{id:string;version:string;status:string;completionPercent:number;overdue:boolean}>;testCases:Array<{id:string;key:string;title:string;latestExecution:{status:string;executedAt:string;defectReference:string|null}|null}>};
const label=(s:string)=>s.replaceAll('_',' ').toLowerCase().replace(/\b\w/g,c=>c.toUpperCase());

export default function TraceabilityPanel({productId,organisationId,token,onOpenTarget}:Props){
 const [trace,setTrace]=useState<Traceability|null>(null),[assurance,setAssurance]=useState<Assurance|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState(''),[view,setView]=useState<'traceability'|'assurance'>('traceability');
 const request=useRef<AbortController|null>(null);
 const load=useCallback(async()=>{if(!productId||!organisationId||!token)return;request.current?.abort();const controller=new AbortController();request.current=controller;setLoading(true);setError('');try{const [t,a]=await Promise.all([api<Traceability>(`/products/${productId}/delivery-analysis/traceability`,{signal:controller.signal},organisationId,token),api<Assurance>(`/products/${productId}/delivery-analysis/assurance`,{signal:controller.signal},organisationId,token)]);if(!controller.signal.aborted){setTrace(t);setAssurance(a);}}catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Unable to load traceability.');}finally{if(!controller.signal.aborted)setLoading(false);}},[productId,organisationId,token]);
 useEffect(()=>{setTrace(null);setAssurance(null);void load();return()=>request.current?.abort();},[load]);
 const record=(type:string,id:string,title:string)=>onOpenTarget?<button type="button" className="text-button" onClick={()=>onOpenTarget(type,id)}>{title}</button>:<span>{title}</span>;
 if(!productId)return <section className="panel"><p>Select a product to view traceability and delivery assurance.</p></section>;
 return <div className="stack">
  <div className="toolbar"><div><h2>Traceability & assurance</h2><p>Follow a requirement from its source request through delivery, testing and release.</p></div><button className="secondary" onClick={load} disabled={loading}>{loading?'Refreshing…':'Refresh'}</button></div>
  <div className="tabs-inline"><button className={view==='traceability'?'active':''} onClick={()=>setView('traceability')}>Requirement traceability</button><button className={view==='assurance'?'active':''} onClick={()=>setView('assurance')}>Delivery assurance</button></div>
  {error&&<div className="alert error" role="alert">{error}</div>}
  {view==='traceability'&&trace&&<>
   <div className="stats-grid">{Object.entries(trace.summary).filter(([k])=>k!=='recordsWithoutPrimaryLink').map(([k,v])=><div className="stat-card" key={k}><div className="stat-top"><span>{label(k)}</span></div><strong>{v}</strong><small>Current product records</small></div>)}<div className="stat-card"><div className="stat-top"><span>Records needing links</span></div><strong>{trace.summary.recordsWithoutPrimaryLink}</strong><small>Link records where the relationship is useful</small></div></div>
   <section className="panel"><div className="panel-head"><div><h3>Requirement journey</h3><p>Open any linked record to review its details.</p></div></div>
    {!trace.requirements.length?<p className="muted">No requirements have been recorded for this product yet.</p>:<div className="compact-list">{trace.requirements.map(r=><article className="compact-item" key={r.id}><span className="priority-dot"/><div className="trace-item">
     <b>{record('Requirement',r.id,r.title)}</b><small>{label(r.status)} · {r.initiative?record('Initiative',r.initiative.id,r.initiative.name):'No initiative linked'} · {r.release?record('Release',r.release.id,`Release ${r.release.version}`):'No release linked'}</small>
     <div className="trace-links">
      <details><summary>{r.feedback.length} source requests</summary><div className="compact-list">{r.feedback.map(f=><div key={f.id}>{record('Feedback',f.id,f.text)}<small>{label(f.status)}</small></div>)}{!r.feedback.length&&<small>No source request linked.</small>}</div></details>
      <details><summary>{r.actionItems.length} action points</summary><div className="compact-list">{r.actionItems.map(a=><div key={a.id}>{record('ActionItem',a.id,a.title)}<small>{label(a.status)}</small></div>)}{!r.actionItems.length&&<small>No accessible action points linked.</small>}</div></details>
      <details><summary>{r.testCases.length} test cases</summary><div className="compact-list">{r.testCases.map(t=><div key={t.id}>{record('TestCase',t.id,`${t.key} · ${t.title}`)}<small>{t.executions[0]?label(t.executions[0].status):'Not executed'}</small></div>)}{!r.testCases.length&&<small>No test cases linked.</small>}</div></details>
     </div>
    </div></article>)}</div>}
   </section>
   <section className="panel"><div className="panel-head"><div><h3>Unlinked records</h3><p>Link these when a relationship improves traceability.</p></div></div><div className="compact-list">{Object.entries(trace.unlinked).map(([k,v])=><div className="compact-item" key={k}><span className="priority-dot"/><div><b>{label(k)}</b><small>{v} without a primary link</small></div></div>)}</div></section>
  </>}
  {view==='assurance'&&assurance&&<>
   <div className="stats-grid">{Object.entries(assurance.counts).map(([k,v])=><div className="stat-card" key={k}><div className="stat-top"><span>{label(k)}</span></div><strong>{v}</strong><small>Current assurance snapshot</small></div>)}</div>
   <section className="panel"><div className="panel-head"><div><h3>Release readiness</h3><p>Open a release to review its checklist and linked delivery work.</p></div></div><div className="compact-list">{assurance.releases.map(r=><div className="compact-item" key={r.id}><span className="priority-dot"/><div className="trace-item"><b>{record('Release',r.id,r.version)} · {label(r.status)}</b><small>{r.completionPercent}% checklist complete {r.overdue?'· Target date passed':''}</small><div className="progress"><i style={{width:`${r.completionPercent}%`}}/></div></div></div>)}{!assurance.releases.length&&<p className="muted">No releases planned yet.</p>}</div></section>
   <section className="panel"><div className="panel-head"><div><h3>Latest test outcomes</h3><p>Open a test case to inspect its expected result and execution history.</p></div></div><div className="compact-list">{assurance.testCases.map(t=><div className="compact-item" key={t.id}><span className="priority-dot"/><div><b>{record('TestCase',t.id,`${t.key} · ${t.title}`)}</b><small>{t.latestExecution?label(t.latestExecution.status):'Not executed'}{t.latestExecution?.defectReference?` · Defect ${t.latestExecution.defectReference}`:''}</small></div></div>)}{!assurance.testCases.length&&<p className="muted">No test cases have been created.</p>}</div></section>
  </>}
 </div>;
}
