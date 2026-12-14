'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

type SavedContact = { id:string|null; name:string; email:string };
export type OpportunityContact = { role:string; contact: SavedContact & {id:string} };
type Draft = { key:number; source:string; name:string; email:string; role:string };
const root = '/executive/client-directory';
const contactKey=(contact:SavedContact)=>contact.id || 'primary';
const empty=(key:number):Draft=>({key,source:'new',name:'',email:'',role:''});

export default function OpportunityContactFields({ organisationId, token, clientId, initial=[], disabled }: {
  organisationId:string; token:string; clientId?:string; initial?:OpportunityContact[]; disabled:boolean;
}) {
  const [rows,setRows]=useState<Draft[]>(()=>initial.map(({role,contact},i)=>({key:i,source:contact.id,role,name:contact.name,email:contact.email})));
  const [contacts,setContacts]=useState<SavedContact[]>(()=>initial.map(link=>link.contact));
  const [next,setNext]=useState(initial.length);
  const [error,setError]=useState('');
  useEffect(()=>{
    if(!clientId)return;
    const abort=new AbortController();
    api<SavedContact[]>(root+'/'+encodeURIComponent(clientId)+'/contacts',{signal:abort.signal},organisationId,token)
      .then(data=>{if(!abort.signal.aborted)setContacts(data);})
      .catch(()=>{if(!abort.signal.aborted)setError('Saved contacts could not be loaded. You can still add a contact by email.');});
    return ()=>abort.abort();
  },[clientId,organisationId,token]);
  const choice=(source:string)=>contacts.find(contact=>contactKey(contact)===source);
  const payload=rows.map(row=>{
    const saved=choice(row.source);
    if(saved?.id)return {contactId:saved.id,role:row.role};
    return {name:saved?.name??row.name,email:saved?.email??row.email,role:row.role};
  });
  const patch=(id:number,value:Partial<Draft>)=>setRows(items=>items.map(row=>row.key===id?{...row,...value}:row));
  return <section className="executive-advanced-contacts" aria-label="Opportunity stakeholders">
    <p><strong>Stakeholders</strong> <span className="muted">(optional)</span></p>
    {rows.length>0&&<p className="muted small-text">These contacts appear in the project’s stakeholder register when the opportunity moves to work. They are not invited or sent email.</p>}
    <input type="hidden" name="opportunityContacts" value={JSON.stringify(payload)}/>
    {error&&<p role="status" className="muted small-text">{error}</p>}
    {rows.map((row,index)=><fieldset className="form-grid" key={row.key} disabled={disabled}>
      <legend>Stakeholder {index+1}</legend>
      {!!contacts.length&&<label className="span-2">Contact
        <select value={row.source} onChange={event=>patch(row.key,{source:event.target.value,name:'',email:''})}>
          <option value="new">Add a contact</option>
          {contacts.map(contact=><option key={contactKey(contact)} value={contactKey(contact)}>{contact.name} · {contact.email}</option>)}
        </select>
      </label>}
      {row.source==='new'&&<>
        <label>Name<input required minLength={2} maxLength={180} value={row.name} onChange={event=>patch(row.key,{name:event.target.value})}/></label>
        <label>Email<input required type="email" maxLength={254} value={row.email} onChange={event=>patch(row.key,{email:event.target.value})}/></label>
      </>}
      <label className="span-2">Role on this opportunity<input required maxLength={120} placeholder="e.g. Client sponsor" value={row.role} onChange={event=>patch(row.key,{role:event.target.value})}/></label>
      <button type="button" className="text-button" onClick={()=>setRows(items=>items.filter(item=>item.key!==row.key))} aria-label={'Remove stakeholder '+(index+1)}>Remove</button>
    </fieldset>)}
    <button type="button" className="secondary" disabled={disabled||rows.length>=25} onClick={()=>{setRows(items=>[...items,empty(next)]);setNext(next+1);}}>Add stakeholder</button>
  </section>;
}
