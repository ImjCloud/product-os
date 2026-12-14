'use client';

import { useEffect, useState } from 'react';
import OpportunityContactFields, { type OpportunityContact } from './OpportunityContactFields';
import { api, json } from '@/lib/api';

type Opportunity = { id: string; name: string; summary: string; createdAt: string; productId?: string | null; contacts?:OpportunityContact[] };

export default function ClientOpportunities({ name, path, organisationId, token, canWrite, onChanged }: {
  name: string;
  path: string;
  organisationId: string;
  token: string;
  canWrite: boolean;
  onChanged?: () => void;
}) {
  const [rows, setRows] = useState<Opportunity[] | null>(null);
  const [editor, setEditor] = useState<Opportunity | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const abort = new AbortController();
    api<Opportunity[]>(path, { signal: abort.signal }, organisationId, token)
      .then(items => { if (!abort.signal.aborted) setRows(items); })
      .catch(cause => { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load opportunities.'); });
    return () => abort.abort();
  }, [path, organisationId, token]);

  function begin(next: Opportunity | 'new' | null) {
    setEditor(next);
    setError('');
    setNotice('');
  }

  const clientId = path.match(/\/client-directory\/([^/]+)\/opportunities$/)?.[1];
  const editing = editor === 'new' ? null : editor;
  return <section className="stack" aria-label={'Opportunities for ' + name}>
    <h3>Opportunities for {name}</h3>
    <p className="muted">Keep potential work here without adding it to delivery reports.</p>
    {error && <p className="alert error" role="alert">{error}</p>}
    {notice && <p className="alert success" role="status">{notice}</p>}
    {rows && canWrite && !editor && <div><button type="button" className="primary" onClick={() => begin('new')}>Add opportunity</button></div>}
    {editor && <form className="stack" aria-label={editing ? 'Edit opportunity' : 'Add opportunity'} onSubmit={async event => {
      event.preventDefault();
      if (saving) return;
      const values = new FormData(event.currentTarget);
      const fields = {name:values.get('name'),summary:values.get('summary'),contacts:JSON.parse(String(values.get('opportunityContacts')||'[]'))};
      setSaving(true);
      setError('');
      try {
        const saved = await api<Opportunity>(editing ? path + '/' + encodeURIComponent(editing.id) : path,
          json(editing ? 'PATCH' : 'POST', fields), organisationId, token);
        setRows(items => editing ? (items || []).map(item => item.id === saved.id ? saved : item) : [saved, ...(items || [])]);
        onChanged?.();
        setEditor(null);
        setNotice(editing ? 'Opportunity updated.' : 'Opportunity added.');
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not save the opportunity.');
      } finally { setSaving(false); }
    }}>
      <label>Opportunity name<input name="name" required minLength={2} maxLength={180} defaultValue={editing?.name} disabled={saving}/></label>
      <label>Summary <span className="muted">(optional)</span><textarea name="summary" rows={3} maxLength={2000} defaultValue={editing?.summary} disabled={saving}/></label>
      <OpportunityContactFields key={editing?.id||'new'} clientId={clientId?decodeURIComponent(clientId):undefined} initial={editing?.contacts} organisationId={organisationId} token={token} disabled={saving}/>
      <div className="row-actions">
        <button type="submit" className="primary" disabled={saving}>{saving ? 'Saving…' : 'Save opportunity'}</button>
        <button type="button" className="secondary" disabled={saving} onClick={() => begin(null)}>Cancel</button>
      </div>
    </form>}
    {!rows && !error && <p role="status">Loading opportunities…</p>}
    {rows?.length === 0 && !editor && <p className="muted">No opportunities for this client yet.</p>}
    {!!rows?.length && <ul className="compact-list">{rows.map(row => <li className="compact-item" key={row.id}>
      <div><b>{row.name}</b>{row.summary && <p className="comment-body">{row.summary}</p>}{!!row.contacts?.length&&<small>{row.contacts.map(link=>link.contact.name+' · '+link.role).join('; ')}</small>}</div>
      {canWrite && !row.productId && <button type="button" className="text-button" disabled={!!editor} aria-label={'Edit opportunity ' + row.name} onClick={() => begin(row)}>Edit</button>}
    </li>)}</ul>}
  </section>;
}
