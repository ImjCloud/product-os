'use client';

import { useEffect, useId, useRef, useState } from 'react';
import OpportunityContactFields from './OpportunityContactFields';
import { api, json } from '@/lib/api';

type ClientChoice = { id: string; name: string };
const directoryPath = '/executive/client-directory';
const nameKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export default function ExecutiveCreateDialog({ mode, clients, organisationId, token, onCancel, onSaved }: {
  mode: 'client' | 'opportunity';
  clients: ClientChoice[];
  organisationId: string;
  token: string;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [name, setName] = useState('');
  const [chosenId, setChosenId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const isOpportunity = mode === 'opportunity';
  const chosen = clients.find(client => client.id === chosenId);
  const key = nameKey(name);
  const exactMatch = isOpportunity && !chosen ? clients.find(client => nameKey(client.name) === key) : undefined;
  const matches = isOpportunity && key && !chosen
    ? [...(exactMatch ? [exactMatch] : []), ...clients.filter(client => client !== exactMatch && nameKey(client.name).includes(key))].slice(0, 8)
    : [];

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);

  return <dialog ref={dialog} className="executive-create-dialog" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}>
    <form className="stack" onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      if (exactMatch) { setError('Select the existing client from the suggestions.'); return; }
      const fields = new FormData(event.currentTarget);
      const contact = Object.fromEntries(['contactName','email','phone','website','relationshipStartedAt'].map(field => [field, fields.get(field) || '']));
      const client = { name, ...contact };
      const opportunity = { name: fields.get('opportunityName'), summary: fields.get('summary') || '', contacts: JSON.parse(String(fields.get('opportunityContacts') || '[]')) };
      const path = !isOpportunity ? directoryPath : chosen
        ? directoryPath + '/' + encodeURIComponent(chosen.id) + '/opportunities'
        : directoryPath + '/opportunities';
      const payload = !isOpportunity ? client : chosen ? opportunity : { client, opportunity };
      setBusy(true); setError('');
      try {
        await api(path, json('POST', payload), organisationId, token);
        onSaved();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not save the record.');
      } finally {
        setBusy(false);
      }
    }}>
      <div>
        <h2 id={heading}>{isOpportunity ? 'Add opportunity' : 'Add client'}</h2>
        <p className="muted">{isOpportunity ? 'Choose an existing client or enter a new name.' : 'Only the client name is required.'}</p>
      </div>
      {error && <p role="alert" className="alert error">{error}</p>}
      <label>Client name<input name="clientName" value={name} required minLength={2} maxLength={180}
        disabled={busy} autoComplete="off" autoFocus onChange={event => {
          setName(event.target.value); setChosenId(''); setError('');
        }}/></label>
      {!!matches.length && <ul aria-label="Matching clients" className="executive-client-suggestions">
        {matches.map(client => <li key={client.id}><button type="button" className="text-button" disabled={busy}
          onClick={() => { setChosenId(client.id); setName(client.name); setError(''); }}>{client.name}</button></li>)}
      </ul>}
      {chosen && <p className="muted small-text">Using the existing client. Their contact details will not change.</p>}
      {isOpportunity && <>
        <label>Opportunity name<input name="opportunityName" required minLength={2} maxLength={180} disabled={busy}/></label>
        <label>Summary (optional)<textarea name="summary" rows={2} maxLength={2000} disabled={busy}/></label>
      </>}
      {isOpportunity&&<OpportunityContactFields key={chosen?.id||'new-client'} clientId={chosen?.id} organisationId={organisationId} token={token} disabled={busy}/>}
      {!chosen && <details className="executive-advanced-contacts" open={!isOpportunity}>
        <summary>{isOpportunity ? 'Advanced' : 'Contact details'} <span className="muted">(optional)</span></summary>
        <fieldset disabled={busy} className="form-grid">
          <label>Contact person<input name="contactName" maxLength={180}/></label>
          <label>Contact email<input name="email" type="email" maxLength={254}/></label>
          <label>Phone<input name="phone" type="tel" maxLength={40}/></label>
          <label>Website<input name="website" type="url" maxLength={500}/></label>
          <label>Relationship start date<input name="relationshipStartedAt" type="date"/></label>
        </fieldset>
      </details>}
      <div className="row-actions">
        <button type="submit" className="primary" disabled={busy}>{busy ? 'Saving…' : isOpportunity ? 'Save opportunity' : 'Save client'}</button>
        <button type="button" className="secondary" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  </dialog>;
}
