'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, json } from '@/lib/api';
import { focusWorkRecord, workEntityForRecordType } from '@/lib/work-links';

type Evidence={id:string;title:string;evidenceType:string;targetType:string;targetId:string;description:string;sourceUrl?:string|null;referenceCode?:string|null;ownerLabel?:string|null;verificationStatus:string;verificationNotes:string;createdAt:string};
type Initiative={id:string;name:string};type TargetOption={id:string;label:string};type Coverage={generatedAt:string;summary:{total:number;verified:number;unverified:number;rejected:number};byType:{label:string;targetType:string;total:number;covered:number;withoutEvidence:number;coveragePercent:number|null}[]};
const TARGETS=['INITIATIVE','REQUIREMENT','ACTION_ITEM','DECISION','RISK','DEPENDENCY','STAKEHOLDER','ISSUE','CHANGE_REQUEST','PROCESS_ANALYSIS','TEST_CASE','TEST_EXECUTION','RELEASE','DEPLOYMENT','BENEFIT'];
const TYPES=['DOCUMENT','SCREENSHOT','TEST_RESULT','APPROVAL','MEETING_NOTE','REPORT','URL','OTHER'];
function sourceUrl(value?:string|null){try{const url=new URL(value||'');return ['http:','https:'].includes(url.protocol)?url.href:null;}catch{return null;}}

export default function EvidenceCentrePanel({productId,organisationId,token,initiatives,focusRecordId,canWrite=false,onOpenTarget}:{productId:string;organisationId:string;token:string;initiatives:Initiative[];focusRecordId?:string;canWrite?:boolean;onOpenTarget?:(type:string,id:string)=>void}){
 const [rows,setRows]=useState<Evidence[]>([]),[loading,setLoading]=useState(false),[error,setError]=useState(''),[filter,setFilter]=useState('ALL'),[targetType,setTargetType]=useState('INITIATIVE'),[targetOptions,setTargetOptions]=useState<TargetOption[]>([]),[targetsLoading,setTargetsLoading]=useState(false),[coverage,setCoverage]=useState<Coverage|null>(null),[busy,setBusy]=useState(false);
 const request=useRef<AbortController|null>(null),focused=useRef('');
 const scope=`${organisationId}:${productId}:${token}`,currentScope=useRef(scope);currentScope.current=scope;
 const viewKey=`${scope}:${focusRecordId||''}`,currentView=useRef(viewKey);currentView.current=viewKey;
 useEffect(()=>{currentScope.current=scope;return()=>{currentScope.current='';request.current?.abort();};},[scope]);
 const load=useCallback(async()=>{
  if(!productId||currentScope.current!==scope||currentView.current!==viewKey)return;request.current?.abort();const controller=new AbortController();request.current=controller;setLoading(true);setError('');
  try{const [evidence,coverageData,selected]=await Promise.all([
   api<Evidence[]>(`/products/${productId}/evidence`,{signal:controller.signal},organisationId,token),
   api<Coverage>(`/products/${productId}/evidence/coverage`,{signal:controller.signal},organisationId,token),
   focusRecordId?api<Evidence>(`/products/${productId}/evidence/${focusRecordId}`,{signal:controller.signal},organisationId,token):Promise.resolve(null),
  ]);if(!controller.signal.aborted&&currentScope.current===scope){setRows(selected?[selected,...evidence.filter(row=>row.id!==selected.id)]:evidence);setCoverage(coverageData);}}
  catch(e){if(!controller.signal.aborted&&currentScope.current===scope)setError(e instanceof Error?e.message:'Unable to load evidence.');}
  finally{if(!controller.signal.aborted&&currentScope.current===scope)setLoading(false);}
 },[productId,organisationId,token,scope,focusRecordId,viewKey]);
 useEffect(()=>{setRows([]);setCoverage(null);void load();return()=>request.current?.abort();},[load]);
 useEffect(()=>{setFilter('ALL');focused.current='';},[focusRecordId,scope]);
 useEffect(()=>{if(!loading&&focusRecordId&&focused.current!==`${scope}:${focusRecordId}`&&focusWorkRecord(`evidence-record-${focusRecordId}`))focused.current=`${scope}:${focusRecordId}`;},[rows,loading,focusRecordId,scope,filter]);
 useEffect(()=>{
  if(!productId||!targetType||!canWrite)return;const controller=new AbortController();setTargetsLoading(true);setTargetOptions([]);
  api<TargetOption[]>(`/products/${productId}/evidence/targets?targetType=${encodeURIComponent(targetType)}`,{signal:controller.signal},organisationId,token)
   .then(v=>{if(!controller.signal.aborted)setTargetOptions(v);}).catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Unable to load linked records.');}).finally(()=>{if(!controller.signal.aborted)setTargetsLoading(false);});
  return()=>controller.abort();
 },[productId,organisationId,token,targetType,canWrite]);
 async function create(e:React.FormEvent<HTMLFormElement>){
  e.preventDefault();if(!canWrite||busy)return;const form=e.currentTarget,fd=new FormData(form);const body={title:String(fd.get('title')),evidenceType:String(fd.get('evidenceType')),targetType:String(fd.get('targetType')),targetId:String(fd.get('targetId')),initiativeId:String(fd.get('initiativeId')||'')||null,description:String(fd.get('description')||''),sourceUrl:String(fd.get('sourceUrl')||'')||null,referenceCode:String(fd.get('referenceCode')||'')||null,ownerLabel:String(fd.get('ownerLabel')||'')||null};
  setBusy(true);setError('');try{await api(`/products/${productId}/evidence`,json('POST',body),organisationId,token);if(currentScope.current!==scope)return;form.reset();await load();}catch(err){if(currentScope.current===scope)setError(err instanceof Error?err.message:'Unable to save evidence.');}finally{if(currentScope.current===scope)setBusy(false);}
 }
 async function verify(row:Evidence,status:string){
  if(!canWrite||busy)return;const notes=window.prompt('Verification notes (optional):',row.verificationNotes||'');if(notes===null)return;setBusy(true);setError('');
  try{await api(`/products/${productId}/evidence/${row.id}/verification`,json('PATCH',{verificationStatus:status,verificationNotes:notes}),organisationId,token);if(currentScope.current===scope)await load();}catch(err){if(currentScope.current===scope)setError(err instanceof Error?err.message:'Unable to update verification.');}finally{if(currentScope.current===scope)setBusy(false);}
 }
 async function openTarget(row:Evidence){
  if(!onOpenTarget||busy)return;setBusy(true);setError('');
  try{const result=await api<{available:boolean;target:{entityType:string;entityId:string}}>(`/products/${productId}/evidence/${row.id}/target`,{},organisationId,token);if(currentScope.current===scope&&result.available)onOpenTarget(result.target.entityType,result.target.entityId);}catch(err){if(currentScope.current===scope)setError(err instanceof Error?err.message:'The linked record is no longer available.');}finally{if(currentScope.current===scope)setBusy(false);}
 }
 const visible=rows.filter(r=>filter==='ALL'||r.verificationStatus===filter);
 return <div className="workspace-stack"><div className="toolbar"><div><h2>Evidence Centre</h2><p>Supporting evidence connected to the work it documents.</p></div><span className="pill">{coverage?.summary.total??rows.length} accessible evidence records</span></div>
  <div className="stats-grid">{[['Verified','verified'],['Unverified','unverified'],['Rejected','rejected']].map(([label,key])=><div className="stat-card" key={key}><div className="stat-top">{label}</div><strong>{coverage?.summary[key as 'verified'|'unverified'|'rejected']??0}</strong><small>Across accessible records</small></div>)}</div>
  {canWrite&&<form className="panel form-panel" onSubmit={create}><div className="panel-head"><div><h3>Register evidence</h3><p>Record metadata and a source link. File contents stay at their original source.</p></div></div><div className="form-grid">
   <label>Evidence title<input name="title" required minLength={2} maxLength={180} placeholder="e.g. UAT approval email"/></label><label>Evidence type<select name="evidenceType">{TYPES.map(x=><option key={x}>{x}</option>)}</select></label>
   <label>Linked record type<select name="targetType" value={targetType} onChange={e=>setTargetType(e.target.value)}>{TARGETS.map(x=><option key={x}>{x}</option>)}</select></label><label>Linked record<select key={targetType} name="targetId" required disabled={targetsLoading||!targetOptions.length}><option value="">{targetsLoading?'Loading records…':targetOptions.length?'Choose a record':'No records of this type yet'}</option>{targetOptions.map(x=><option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
   <label>Initiative (optional)<select name="initiativeId"><option value="">Not linked</option>{initiatives.map(i=><option key={i.id} value={i.id}>{i.name}</option>)}</select></label><label>Owner / custodian<input name="ownerLabel" maxLength={160} placeholder="Person or team"/></label><label>Reference code<input name="referenceCode" maxLength={180} placeholder="Document number or ticket"/></label><label>Source URL<input name="sourceUrl" type="url" maxLength={2000} placeholder="https://…"/></label><label className="span-2">Description<textarea name="description" maxLength={10000} placeholder="What does this evidence demonstrate? Include context and limitations."/></label>
  </div><button className="primary" disabled={busy||targetsLoading||!targetOptions.length}>{busy?'Saving…':'Register evidence'}</button></form>}
  <section className="panel"><div className="panel-head"><div><h3>Evidence coverage</h3><p>Records with at least one accessible evidence item.</p></div></div>{coverage?<div className="table-panel"><table><thead><tr><th>Record category</th><th>Total records</th><th>With evidence</th><th>Without evidence</th><th>Coverage</th></tr></thead><tbody>{coverage.byType.map(x=><tr key={x.targetType}><td>{x.label}</td><td>{x.total}</td><td>{x.covered}</td><td>{x.withoutEvidence}</td><td>{x.coveragePercent===null?'—':`${x.coveragePercent}%`}</td></tr>)}</tbody></table></div>:<p className="muted">Coverage data is unavailable.</p>}</section>
  <section className="panel"><div className="toolbar-row"><div><h3>Evidence register</h3><p className="muted">Verification records a human review decision.</p></div><select aria-label="Filter evidence records" value={filter} onChange={e=>setFilter(e.target.value)}><option value="ALL">All statuses</option><option>UNVERIFIED</option><option>VERIFIED</option><option>REJECTED</option></select><button className="secondary" onClick={load} disabled={loading||busy}>Refresh</button></div>
   {rows.length>=250&&<p className="muted small-text">Showing the latest 250 accessible records, plus any record opened directly.</p>}{error&&<div className="alert error" role="alert">{error}</div>}
   {loading?<p className="muted" role="status">Loading evidence…</p>:<div className="table-panel"><table><thead><tr><th>Evidence</th><th>Type / linked record</th><th>Owner</th><th>Verification</th><th>Source</th><th>Actions</th></tr></thead><tbody>{visible.map(r=><tr key={r.id} id={`evidence-record-${r.id}`} tabIndex={-1} className={focusRecordId===r.id?'register-row-focused':undefined}>
    <td className="primary-cell">{r.title}<small>{r.description||r.referenceCode||'No description'}</small></td><td>{r.evidenceType}<small>{onOpenTarget&&workEntityForRecordType(r.targetType)?<button type="button" className="text-button" disabled={busy} onClick={()=>openTarget(r)}>Open {r.targetType.replaceAll('_',' ').toLowerCase()}</button>:r.targetType.replaceAll('_',' ').toLowerCase()}</small></td><td>{r.ownerLabel||'—'}</td><td><span className={`pill ${r.verificationStatus==='VERIFIED'?'green':r.verificationStatus==='REJECTED'?'red':''}`}>{r.verificationStatus}</span></td><td>{sourceUrl(r.sourceUrl)?<a href={sourceUrl(r.sourceUrl)!} target="_blank" rel="noopener noreferrer">Open source ↗</a>:r.referenceCode||'No link'}</td><td>{canWrite?<div className="row-actions"><button className="secondary" disabled={busy} onClick={()=>verify(r,'VERIFIED')}>Verify</button><button className="text-button" disabled={busy} onClick={()=>verify(r,'REJECTED')}>Reject</button></div>:'View only'}</td>
   </tr>)}{!visible.length&&<tr><td colSpan={6}>No evidence records match this filter.</td></tr>}</tbody></table></div>}
  </section>
 </div>;
}
