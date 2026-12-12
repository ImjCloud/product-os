'use client';

import { useEffect, useState } from 'react';
import { api, json } from '@/lib/api';
import Icon from './Icon';
import ClientOpportunities from './ClientOpportunities';

type Client = {
  id: string;
  name: string;
  contactName: string;
  email: string;
  phone: string;
  website: string;
  relationshipStartedAt: string | null;
};

export default function ExecutiveClientDirectory({ organisationId, organisationName, token, canWrite }: {
  organisationId: string;
  organisationName: string;
  token: string;
  canWrite: boolean;
}) {
  const [clients, setClients] = useState<Client[] | null>(null);
  const [selectedClientId, setSelectedClientId] = useState('');
  const [editor, setEditor] = useState<Client | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const path = '/executive/client-directory';

  useEffect(() => {
    const abort = new AbortController();
    api<Client[]>(path, { signal: abort.signal }, organisationId, token)
      .then(rows => { if (!abort.signal.aborted) setClients(rows); })
      .catch(cause => { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load the client directory.'); });
    return () => abort.abort();
  }, [organisationId, token]);

  const selectedClient = clients?.find(client => client.id === selectedClientId);
  const editing = editor && editor !== 'new' ? editor : null;
  function begin(value: Client | 'new') {
    setError(''); setNotice(''); setEditor(value);
  }

  return <section className="panel executive-client-directory" aria-label="Client directory">
    <div className="panel-head"><div><div className="eyebrow">CLIENT DIRECTORY</div><h2>Clients at {organisationName}</h2><p>Keep contact details and track potential work for each client.</p></div>
      {canWrite && !editor && <button type="button" className="primary" disabled={!clients} onClick={() => begin('new')}><Icon name="plus"/> Add client</button>}
    </div>
    {error && <p className="alert error" role="alert">{error}</p>}
    {notice && <p className="alert success" role="status">{notice}</p>}
    {editor && <form className="stack client-directory-form" aria-label={editing ? 'Edit client' : 'Add client'} onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      const fields = new FormData(event.currentTarget);
      setBusy(true); setError(''); setNotice('');
      try {
        const saved = await api<Client>(editing ? path + '/' + encodeURIComponent(editing.id) : path,
          json(editing ? 'PATCH' : 'POST', Object.fromEntries(fields)), organisationId, token);
        setClients(rows => [...(rows || []).filter(row => row.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)));
        setEditor(null); setNotice(editing ? 'Client details updated.' : 'Client added.');
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not save the client.');
      } finally { setBusy(false); }
    }}>
      <h3>{editing ? 'Edit client details' : 'Add a client'}</h3>
      <fieldset disabled={busy} className="form-grid">
        <label>Client name<input name="name" required minLength={2} maxLength={180} defaultValue={editing?.name} /></label>
        <label>Contact name<input name="contactName" maxLength={180} defaultValue={editing?.contactName} /></label>
        <label>Contact email<input name="email" type="email" maxLength={254} defaultValue={editing?.email} /></label>
        <label>Phone<input name="phone" type="tel" maxLength={40} defaultValue={editing?.phone} /></label>
        <label>Website<input name="website" type="url" maxLength={500} placeholder="https://example.com" defaultValue={editing?.website} /></label>
        <label>Relationship start date<input name="relationshipStartedAt" type="date" defaultValue={editing?.relationshipStartedAt?.slice(0, 10)} /></label>
      </fieldset>
      <div className="row-actions">
        <button type="submit" className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save client'}</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => { setEditor(null); setError(''); }}>Cancel</button>
      </div>
    </form>}
    {!clients && !error && <p role="status">Loading client directory…</p>}
    {clients?.length === 0 && !editor && <p className="muted">No clients added yet.</p>}
    {!!clients?.length && <div className="table-scroll"><table>
      <thead><tr><th>Client</th><th>Contact</th><th>Client since</th><th>Manage</th></tr></thead>
      <tbody>{clients.map(client => <tr key={client.id}>
        <td className="primary-cell">{client.name}{client.website && <small>{client.website}</small>}</td>
        <td>{client.contactName || '—'}{client.email && <small>{client.email}</small>}{client.phone && <small>{client.phone}</small>}</td>
        <td>{client.relationshipStartedAt ? new Date(client.relationshipStartedAt).toLocaleDateString(undefined, { timeZone: 'UTC' }) : '—'}</td>
        <td><div className="row-actions">
          <button type="button" className="text-button" aria-expanded={client.id === selectedClientId} aria-label={'Opportunities for ' + client.name}
            onClick={() => setSelectedClientId(id => id === client.id ? '' : client.id)}>Opportunities</button>
          {canWrite && <button type="button" className="text-button" disabled={!!editor} aria-label={'Edit client ' + client.name} onClick={() => begin(client)}>Edit</button>}
        </div></td>
      </tr>)}</tbody>
    </table></div>}
    {selectedClient && <ClientOpportunities key={selectedClient.id} name={selectedClient.name}
      path={path + '/' + encodeURIComponent(selectedClient.id) + '/opportunities'} organisationId={organisationId} token={token} canWrite={canWrite}/>}
  </section>;
}
