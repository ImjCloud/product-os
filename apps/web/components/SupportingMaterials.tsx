'use client';

import { useEffect, useRef, useState } from 'react';
import { api, apiDownload, apiUpload } from '@/lib/api';

type LinkedMaterial = { id:string; kind:'DOCUMENT'|'EVIDENCE'|'LINK'; label:string; url:string|null; fileName?:string|null; version?:number|null };
type DocumentChoice = {id:string;versionId:string;version:number;title:string;fileName:string};
type EvidenceChoice = {id:string;title:string};
type DraftItem = ({kind:'DOCUMENT'|'EVIDENCE';id:string} | {kind:'LINK';url:string}) & {label:string;shareWithAssignee:boolean};
type Scope = {productId:string;organisationId:string;token:string};
export function readSupportingMaterials(form:FormData){
  return JSON.parse(String(form.get('supportingMaterials')||'[]')) as unknown[];
}

export function SupportingMaterialsPicker({productId,organisationId,token,forRequirement=false}:Scope&{forRequirement?:boolean}){
 const container=useRef<HTMLDetailsElement>(null), fileField=useRef<HTMLInputElement>(null);
 const [active,setActive]=useState(false),[items,setItems]=useState<DraftItem[]>([]);
 const [docs,setDocs]=useState<DocumentChoice[]>([]),[evidence,setEvidence]=useState<EvidenceChoice[]>([]);
 const [mode,setMode]=useState<'DOCUMENT'|'EVIDENCE'|'LINK'|'UPLOAD'>('DOCUMENT');
 const [choice,setChoice]=useState(''),[url,setUrl]=useState(''),[label,setLabel]=useState(''),[share,setShare]=useState(false);
 const [uploading,setUploading]=useState(false),[error,setError]=useState(''),[loadError,setLoadError]=useState('');
 const identity=`${organisationId}:${productId}:${token}`;
 const current=useRef(identity);current.current=identity;
 function clear(){setItems([]);setChoice('');setUrl('');setLabel('');setShare(false);setError('');if(fileField.current)fileField.current.value='';}
 useEffect(()=>{
  clear();setDocs([]);setEvidence([]);setLoadError('');
  const form=container.current?.closest('form');form?.addEventListener('reset',clear);
  return ()=>form?.removeEventListener('reset',clear);
 },[identity]);
 useEffect(()=>{
  if(!active)return;
  const controller=new AbortController();
  const load=async()=>{
   const result=await Promise.allSettled([api<DocumentChoice[]>(`/products/${productId}/documents`,{signal:controller.signal},organisationId,token),
     api<EvidenceChoice[]>(`/products/${productId}/evidence`,{signal:controller.signal},organisationId,token)]);
   if(controller.signal.aborted)return;
   if(result[0].status==='fulfilled')setDocs(result[0].value);
   if(result[1].status==='fulfilled')setEvidence(result[1].value);
   setLoadError(result.some(x=>x.status==='rejected')?'Some existing materials could not be loaded. Your account may not have access.':'');
  };void load();
  return ()=>controller.abort();
 },[active,identity,organisationId,productId,token]);
 const key=(item:DraftItem)=>item.kind==='LINK'?item.kind+item.url:item.kind+item.id;
 function add(item:DraftItem){
  if(items.length>=12){setError('Add at most 12 supporting materials.');return;}
  if(items.some(v=>key(v)===key(item))){setError('This material is already attached.');return;}
  setItems(previous=>[...previous,item]);setError('');setChoice('');setLabel('');setUrl('');setShare(false);
 }
 async function pick(){
  if(uploading)return;
  setError('');
  if(mode==='DOCUMENT'){
    const item=docs.find(x=>x.versionId===choice);if(item)add({kind:'DOCUMENT',id:item.versionId,label:`${item.title} · v${item.version}`,shareWithAssignee:share});
  }else if(mode==='EVIDENCE'){
    const item=evidence.find(x=>x.id===choice);if(item)add({kind:'EVIDENCE',id:item.id,label:item.title,shareWithAssignee:false});
  }else if(mode==='LINK'){
    try{const web=new URL(url.trim());if(!['http:','https:'].includes(web.protocol)||web.username||web.password||url.length>1200)throw Error();
      add({kind:'LINK',url:web.href,label:label.trim()||web.hostname,shareWithAssignee:share});
    }catch{setError('Enter a complete web link without login details.');}
  }else{
    const file=fileField.current?.files?.[0];
    if(!file||!file.size||file.size>4*1024*1024){setError('Choose a supported file up to 4 MB.');return;}
    if(items.length>=12){setError('Add at most 12 supporting materials.');return;}
    const form=new FormData();form.set('file',file);form.set('title',(label.trim()||file.name).slice(0,180));form.set('documentType',forRequirement?'REQUIREMENTS':'OTHER');
    setUploading(true);
    try{
     const doc=await apiUpload<{id:string;versionId?:string;title:string;version?:number}>(`/products/${productId}/documents/upload`,form,organisationId,token);
     if(current.current!==identity)return;
     add({kind:'DOCUMENT',id:doc.versionId||doc.id,label:doc.title||file.name,shareWithAssignee:share});
     if(fileField.current)fileField.current.value='';
    }catch(e){if(current.current===identity)setError(e instanceof Error?e.message:'Could not add the file.');}
    finally{if(current.current===identity)setUploading(false);}
  }
 }
 const values=items.map(item=>item.kind==='EVIDENCE'?{kind:item.kind,id:item.id}:item.kind==='DOCUMENT'?
   {kind:item.kind,id:item.id,shareWithAssignee:item.shareWithAssignee}:item.kind==='LINK'?
   {kind:item.kind,label:item.label,url:item.url,shareWithAssignee:item.shareWithAssignee}:null).filter(Boolean);
 return <details className="supporting-materials-form" ref={container} onToggle={e=>setActive(e.currentTarget.open)}>
   <summary>Supporting documents <span className="muted">({items.length}, optional)</span></summary>
   <p className="muted small-text">Give the delivery team reference material before work starts. This is separate from the evidence they submit.</p>
   <input type="hidden" name="supportingMaterials" value={JSON.stringify(values)}/>
   <input type="hidden" name="supportingMaterialsUploading" value={uploading?'yes':'no'}/>
   <label>Source<select value={mode} disabled={uploading} onChange={e=>{setMode(e.target.value as typeof mode);setChoice('');setError('');setShare(false);}}>
      <option value="DOCUMENT">Project documents</option><option value="EVIDENCE">Evidence Centre</option><option value="UPLOAD">Upload from device</option><option value="LINK">Web link</option>
   </select></label>
   {loadError&&<p className="muted small-text">{loadError}</p>}
   {mode==='DOCUMENT'&&<label>Project document<select value={choice} onChange={e=>setChoice(e.target.value)}><option value="">Select a document</option>{docs.map(doc=><option value={doc.versionId} key={doc.id}>{doc.title} · v{doc.version}</option>)}</select></label>}
   {mode==='EVIDENCE'&&<label>Evidence item<select value={choice} onChange={e=>setChoice(e.target.value)}><option value="">Select an item</option>{evidence.map(row=><option key={row.id} value={row.id}>{row.title}</option>)}</select></label>}
   {mode==='LINK'&&<label>Web link<input value={url} maxLength={1200} placeholder="https://" onChange={e=>setUrl(e.target.value)}/></label>}
   {(mode==='LINK'||mode==='UPLOAD')&&<label>Display name <small>(optional)</small><input value={label} maxLength={180} disabled={uploading} onChange={e=>setLabel(e.target.value)}/></label>}
   {mode==='UPLOAD'&&<><label>File<input ref={fileField} type="file" accept=".pdf,.docx,.xlsx,.png,.jpg,.jpeg" disabled={uploading}/></label><p className="muted small-text">Adding a file saves it to Project Documents, even if you close this form afterward. Limit: 4 MB.</p></>}
   {mode!=='EVIDENCE'&&<label className="check-row"><input type="checkbox" checked={share} disabled={uploading} onChange={e=>setShare(e.target.checked)}/><span>{forRequirement?'Share only this material with assignees of linked tasks':'Share only this material with the task assignee'}</span></label>}
   <button type="button" className="secondary" disabled={uploading||((mode==='DOCUMENT'||mode==='EVIDENCE')&&!choice)||items.length>=12} onClick={()=>void pick()}>{uploading?'Uploading…':mode==='UPLOAD'?'Upload and add':'Add reference'}</button>
   {error&&<p role="alert" className="alert error">{error}</p>}
   {items.length>0&&<ul className="compact-list">{items.map(item=><li key={key(item)} className="compact-item"><span>{item.label}<small>{item.shareWithAssignee?'Shared with assignee':'Project access only'}</small></span><button type="button" className="text-button" onClick={()=>setItems(previous=>previous.filter(v=>key(v)!==key(item)))}>Remove</button></li>)}</ul>}
  </details>;
}

export function SupportingMaterialsList({path,organisationId,token,revision=0}:{path:string;organisationId:string;token:string;revision?:number}){
 const [items,setItems]=useState<LinkedMaterial[]>([]),[error,setError]=useState('');
 useEffect(()=>{
  const controller=new AbortController();setItems([]);setError('');
  api<LinkedMaterial[]>(path,{signal:controller.signal},organisationId,token).then(rows=>{if(!controller.signal.aborted)setItems(rows);})
    .catch(()=>{});
  return ()=>controller.abort();
 },[path,organisationId,token,revision]);
 if(!items.length)return null;
 return <section className="task-studio-section"><h3>Supporting documents</h3>
  <ul className="compact-list">{items.map(item=><li key={item.id} className="compact-item"><span><b>{item.label}</b>{item.version&&<small>Document version {item.version}</small>}{item.kind==='EVIDENCE'&&<small>Evidence Centre reference</small>}</span>
    {item.fileName?<button type="button" className="text-button" onClick={()=>void apiDownload(path+'/'+item.id+'/download',organisationId,token,item.fileName!).catch(()=>setError('Could not download this supporting file.'))}>Download</button>
    :item.url&&<a href={item.url} target="_blank" rel="noopener noreferrer">Open link</a>}</li>)}</ul>
  {error&&<p className="alert error" role="alert">{error}</p>}
 </section>;
}
