'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { api, json } from '@/lib/api';

type Candidate = { businessRole: 'BUSINESS_ANALYST' | 'PROJECT_MANAGER'; user: { id: string; name: string | null; email: string } };
export default function MoveOpportunityForm({ opportunity, organisationId, token, onClose, onSaved }: {
  opportunity: { id: string; name: string; client: { id: string; name: string } };
  organisationId: string; token: string; onClose: () => void; onSaved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [people, setPeople] = useState<Candidate[] | null>(null);
  const [lead, setLead] = useState('');
  const [assistant, setAssistant] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    const abort = new AbortController();
    api<Candidate[]>('/executive/client-directory/opportunity-assignees', { signal: abort.signal }, organisationId, token)
      .then(rows => {
        if (abort.signal.aborted) return;
        setPeople(rows);
        const analysts = rows.filter(row => row.businessRole === 'BUSINESS_ANALYST');
        if (analysts.length === 1) setLead(analysts[0].user.id);
      }).catch(cause => { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load the team.'); });
    return () => { abort.abort(); element?.close(); };
  }, [organisationId, token]);
  const analysts = people?.filter(row => row.businessRole === 'BUSINESS_ANALYST') ?? [];
  const managers = people?.filter(row => row.businessRole === 'PROJECT_MANAGER') ?? [];
  const options = (list: Candidate[]) => list.map(({ user }) =>
    <option value={user.id} key={user.id}>{user.name ? user.name + ' · ' + user.email : user.email}</option>);
  return <dialog ref={dialog} className="executive-create-dialog" aria-labelledby={heading} onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <form className="stack" onSubmit={async e => {
      e.preventDefault();
      if (busy || !lead) return;
      const manager = new FormData(e.currentTarget).get('manager');
      setBusy(true); setError('');
      try {
        await api('/executive/client-directory/' + encodeURIComponent(opportunity.client.id) + '/opportunities/' + encodeURIComponent(opportunity.id) + '/move-to-work',
          json('POST', { leadAnalystId: lead, assistantAnalystId: assistant || undefined, projectManagerId: manager || undefined }), organisationId, token);
        onSaved();
      } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not move the opportunity.'); }
      finally { setBusy(false); }
    }}>
      <div><h2 id={heading}>Move to work</h2><p>{opportunity.name} · {opportunity.client.name}</p>
        <p className="muted">Create one delivery project and send the assigned analysts a link to its requirements. They can open the workbook when needed.</p></div>
      {error && <p role="alert" className="alert error">{error}</p>}
      {!people && !error && <p role="status">Loading eligible teammates…</p>}
      {people && !analysts.length && <p role="status">Assign someone the Business Analyst role before moving this opportunity.</p>}
      {!!analysts.length && <>
        <label>Lead Business Analyst<select value={lead} required disabled={busy} onChange={e => { setLead(e.target.value); if (e.target.value === assistant) setAssistant(''); }}>
          <option value="">Select lead analyst</option>{options(analysts)}
        </select></label>
        {analysts.length > 1 && <label>Assistant Business Analyst (optional)<select value={assistant} disabled={busy} onChange={e => setAssistant(e.target.value)}>
          <option value="">No assistant analyst</option>{options(analysts.filter(row => row.user.id !== lead))}
        </select></label>}
        {!!managers.length && <label>Project manager (optional)<select name="manager" disabled={busy}>
          <option value="">Assign later</option>{options(managers)}
        </select></label>}
      </>}
      <div className="row-actions"><button type="submit" className="primary" disabled={busy || !lead}>{busy ? 'Moving…' : 'Create delivery project'}</button>
        <button type="button" className="secondary" disabled={busy} onClick={onClose}>Cancel</button></div>
    </form>
  </dialog>;
}
