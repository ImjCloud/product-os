'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { api, apiDownload, apiUpload, json } from '@/lib/api';

const route = '/private-opportunities';
type Profile = { name: string | null; email: string };
type Person = { id: string; user: Profile };
type Opportunity = { id: string; title: string; client: string; mine: boolean; owner: Profile };
type Note = { id: string; reference: string; text: string; updatedAt: string };
type Detail = Opportunity & { notes: string; reference: string; viewers?: string[]; feedback: Note[] };
type Batch = { opportunities: number; feedback: number; sharedUpdates: number; issues: { sheet: string; row: number; column: string; message: string }[] };
type Mode = 'create' | 'edit' | 'import' | 'share';
const personName = (person: Profile) => person.name || person.email;
const message = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed.';

export default function PrivateOpportunitiesPanel({ organisationId, token, canManage }: {
  organisationId: string; token: string; canManage: boolean;
}) {
  const [list, setList] = useState<{ rows: Opportunity[]; next: string | null } | null>(null);
  const [query, setQuery] = useState(''), [search, setSearch] = useState(''), [after, setAfter] = useState('');
  const [selected, setSelected] = useState(''), [detail, setDetail] = useState<Detail | null>(null);
  const [revision, setRevision] = useState(0);
  const [mode, setMode] = useState<Mode | null>(null), [note, setNote] = useState<Note | null>(null);
  const [writingNote, setWritingNote] = useState(false), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [detailError, setDetailError] = useState(''), [notice, setNotice] = useState('');
  const record = detail?.id === selected ? detail : null;
  const mine = canManage && record?.mine;
  const path = route + '/' + encodeURIComponent(selected);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ ...(search ? { search } : {}), ...(after ? { after } : {}) });
    api<{ rows: Opportunity[]; next: string | null }>(route + '?' + params, { signal: controller.signal }, organisationId, token)
      .then(result => { if (!controller.signal.aborted) setList(result); })
      .catch(cause => {
        if (!controller.signal.aborted) { setList(null); setError(message(cause)); }
      });
    return () => controller.abort();
  }, [organisationId, token, search, after, revision]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    api<Detail>(path, { signal: controller.signal }, organisationId, token)
      .then(result => { if (!controller.signal.aborted) { setDetail(result); setDetailError(''); } })
      .catch(cause => { if (!controller.signal.aborted) { setDetail(null); setDetailError(message(cause)); } });
    return () => controller.abort();
  }, [organisationId, token, selected, path, revision]);

  function open(id: string) {
    setSelected(id); setDetail(null); setDetailError(''); setNote(null); setWritingNote(false);
  }
  function saved(text: string) { setNotice(text); setError(''); setRevision(value => value + 1); }

  return <section className="panel" aria-label={canManage ? 'Private opportunities' : 'Shared opportunities'}>
    <div className="panel-head">
      <div><h2>{canManage ? 'Private opportunities' : 'Shared opportunities'}</h2>
        <p>{canManage ? 'Track early opportunities and feedback. Only you and people you choose can view them.' : 'Opportunities someone has privately shared with you. These are separate from the executive pipeline.'}</p></div>
      <div className="row-actions">
        {canManage && <><button className="primary" onClick={() => setMode('create')}>New private opportunity</button>
          <button className="secondary" onClick={() => setMode('import')}>Import Excel</button></>}
        <button className="secondary" onClick={() => {
          setAfter(''); setDetail(null); setDetailError(''); setError(''); setRevision(value => value + 1);
        }}>Refresh</button>
      </div>
    </div>
    {notice && <p className="alert success" role="status">{notice}</p>}
    {error && <p className="alert error" role="alert">{error}</p>}
    {selected ? <>
      <button className="secondary" onClick={() => open('')}>Back to opportunities</button>
      {detailError ? <p className="alert error" role="alert">{detailError}</p>
        : !record ? <p role="status">Loading opportunity…</p>
        : <div className="stack">
          <div className="panel-head">
            <div><h3>{record.title}</h3><p>{record.client || 'No client name'} · {record.mine ? 'Your private opportunity' : 'Shared by ' + personName(record.owner)}</p>
              {mine && <p>Excel reference: <code>{record.reference}</code></p>}</div>
            {mine && <div className="row-actions">
              <button className="secondary" onClick={() => setMode('edit')}>Edit opportunity</button>
              <button className="secondary" onClick={() => setMode('share')}>Manage access{record.viewers?.length ? ' (' + record.viewers.length + ')' : ''}</button>
            </div>}
          </div>
          {record.notes && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{record.notes}</p>}
          <div className="panel-head"><h3>Feedback</h3>
            {mine && !writingNote && <button className="primary" onClick={() => { setWritingNote(true); setNote(null); }}>Add feedback</button>}
          </div>
          {mine && writingNote && <form key={note?.id || 'new'} className="stack" onSubmit={async event => {
            event.preventDefault();
            if (busy) return;
            const values = new FormData(event.currentTarget);
            setBusy(true); setError('');
            try {
              await api(path + '/feedback' + (note ? '/' + encodeURIComponent(note.id) : ''),
                json(note ? 'PATCH' : 'POST', { text: values.get('feedback') }), organisationId, token);
              setWritingNote(false); setNote(null); saved('Feedback saved.');
            } catch (cause) { setError(message(cause)); }
            finally { setBusy(false); }
          }}>
            <label>{note ? 'Edit feedback' : 'New feedback'}<textarea name="feedback" rows={3} defaultValue={note?.text} maxLength={5000} required autoFocus disabled={busy}/></label>
            <div className="row-actions"><button className="primary" disabled={busy}>Save feedback</button>
              <button className="secondary" type="button" disabled={busy} onClick={() => { setWritingNote(false); setNote(null); }}>Cancel</button></div>
          </form>}
          {!record.feedback.length && <p>No feedback yet.</p>}
          <ul className="stack">{record.feedback.map((item, index) => <li key={item.id}>
            <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.text}</p>
            <small>Updated {new Date(item.updatedAt).toLocaleDateString()}{mine && <> · Reference: <code>{item.reference}</code></>}</small>
            {mine && <button type="button" className="secondary" aria-label={'Edit feedback ' + (index + 1)} disabled={busy} onClick={() => { setNote(item); setWritingNote(true); }}>Edit feedback</button>}
          </li>)}</ul>
        </div>}
    </> : <>
      <form className="inline-form" onSubmit={event => {
        event.preventDefault(); setError(''); setAfter(''); setSearch(query.trim());
      }}>
        <label>Find an opportunity<input type="search" maxLength={180} value={query} onChange={event => setQuery(event.target.value)} /></label>
        <button className="secondary">Search</button>
      </form>
      {!list && !error && <p role="status">Loading opportunities…</p>}
      {list?.rows.length === 0 && <p>{search ? 'No matching opportunities.' : canManage ? 'No private opportunities yet.' : 'No opportunities have been shared with you.'}</p>}
      <div className="compact-list">
        {list?.rows.map(item => <button type="button" key={item.id} onClick={() => open(item.id)}>
          <strong>{item.title}</strong><small>{item.client ? item.client + ' · ' : ''}{item.mine ? 'Yours' : 'Shared by ' + personName(item.owner)}</small>
        </button>)}
      </div>
      <div className="row-actions">
        {after && <button className="secondary" onClick={() => setAfter('')}>First page</button>}
        {list?.next && <button className="secondary" onClick={() => setAfter(list.next!)}>Next page</button>}
      </div>
    </>}
    {mode && <OpportunityDialog key={mode} mode={mode} record={record} organisationId={organisationId} token={token}
      onClose={() => setMode(null)} onSaved={(text, id) => { setMode(null); if (id) open(id); setAfter(''); saved(text); }}/>}
  </section>;
}

function OpportunityDialog({ mode, record, organisationId, token, onClose, onSaved }: {
  mode: Mode; record: Detail | null; organisationId: string; token: string; onClose: () => void;
  onSaved: (text: string, id?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), heading = useId();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [people, setPeople] = useState<Person[] | null>(null), [personSearch, setPersonSearch] = useState('');
  const [viewerIds, setViewerIds] = useState(record?.viewers ?? []);
  const [file, setFile] = useState<File | null>(null), [batch, setBatch] = useState<Batch | null>(null);
  const title = { create: 'New private opportunity', edit: 'Edit opportunity', share: 'Manage access', import: 'Import private opportunities' }[mode];
  const matches = people?.filter(person => (personName(person.user) + ' ' + person.user.email).toLowerCase().includes(personSearch.trim().toLowerCase()));
  const recordPath = route + '/' + encodeURIComponent(record?.id || '');

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    if (mode !== 'share') return;
    const controller = new AbortController();
    api<Person[]>(route + '/people', { signal: controller.signal }, organisationId, token).then(list => {
      if (!controller.signal.aborted) setPeople(list);
    }).catch(cause => { if (!controller.signal.aborted) setError(message(cause)); });
    return () => controller.abort();
  }, [mode, organisationId, token]);

  return <dialog ref={dialog} className="executive-create-dialog" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form className="stack" onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      const fields = new FormData(event.currentTarget);
      setBusy(true); setError('');
      try {
        if (mode === 'import') {
          if (!file || batch?.issues.length) return;
          const attachment = new FormData();
          attachment.append('file', file);
          if (!batch) setBatch(await apiUpload<Batch>(route + '/import/preview', attachment, organisationId, token));
          else {
            const result = await apiUpload<{ opportunities: number; feedback: number }>(route + '/import', attachment, organisationId, token);
            onSaved('Saved ' + result.opportunities + ' opportunity rows and ' + result.feedback + ' feedback rows.');
          }
        } else if (mode === 'share') {
          if (!people) return;
          await api(recordPath + '/viewers', json('PATCH', { viewers: viewerIds.filter(id => people.some(person => person.id === id)) }), organisationId, token);
          onSaved('Access updated. Nothing was added to the executive pipeline.');
        } else {
          const payload = Object.fromEntries(['title', 'client', 'notes'].map(key => [key, fields.get(key)]));
          const result = await api<{ id: string }>(mode === 'create' ? route : recordPath,
            json(mode === 'create' ? 'POST' : 'PATCH', payload), organisationId, token);
          onSaved('Private opportunity saved.', mode === 'create' ? result.id : undefined);
        }
      } catch (cause) { setError(message(cause)); }
      finally { setBusy(false); }
    }}>
      <h2 id={heading}>{title}</h2>
      {error && <p role="alert" className="alert error">{error}</p>}
      {mode === 'create' || mode === 'edit' ? <>
        <p>Only you and people you choose can view this. It won’t appear in the executive pipeline.</p>
        <label>Title<input name="title" required maxLength={180} autoFocus disabled={busy} defaultValue={record?.title}/></label>
        <label>Client name (optional)<input name="client" maxLength={180} disabled={busy} defaultValue={record?.client}/></label>
        <label>Notes (optional)<textarea name="notes" rows={3} maxLength={5000} disabled={busy} defaultValue={record?.notes}/></label>
      </> : mode === 'share' ? <>
        <p>Selected people can read this opportunity and all of its feedback. They can’t edit it or invite anyone else.</p>
        <label>Find a teammate<input type="search" value={personSearch} onChange={event => setPersonSearch(event.target.value)}/></label>
        {people && <fieldset disabled={busy} className="stack">
          <legend>Viewers ({viewerIds.filter(id => people.some(person => person.id === id)).length})</legend>
          {!matches?.length && <p>No matching teammates.</p>}
          {matches?.map(person => <label key={person.id}><input type="checkbox" checked={viewerIds.includes(person.id)}
            onChange={event => { const checked = event.currentTarget.checked; setViewerIds(ids => checked ? [...ids, person.id] : ids.filter(id => id !== person.id)); }}/>
            {person.user.name ? person.user.name + ' (' + person.user.email + ')' : person.user.email}</label>)}
        </fieldset>}
      </> : <>
        <p>Upload an .xlsx workbook (up to 3 MB and 250 rows). Keep references the same to update existing opportunities or feedback. New opportunities start private.</p>
        <button type="button" className="secondary" disabled={busy} onClick={() => {
          apiDownload(route + '/template', organisationId, token, 'Private-opportunities.xlsx').catch(cause => setError(message(cause)));
        }}>Download Excel template</button>
        <label>Excel workbook<input type="file" accept=".xlsx" disabled={busy} required
          onChange={event => { setFile(event.target.files?.[0] ?? null); setBatch(null); setError(''); }}/></label>
        {batch && <div className="stack">
          <p role="status">{batch.opportunities} opportunity rows · {batch.feedback} feedback rows</p>
          {batch.sharedUpdates > 0 && <p>{batch.sharedUpdates} existing shared {batch.sharedUpdates === 1 ? 'opportunity will' : 'opportunities will'} keep current viewers, who can see the updated content.</p>}
          {!!batch.issues.length && <><p role="alert">Fix {batch.issues.length} workbook {batch.issues.length === 1 ? 'issue' : 'issues'} before importing, then select the corrected file.</p>
            <ul>{batch.issues.slice(0, 20).map((issue, index) => <li key={index}>{issue.sheet}{issue.row ? ', row ' + issue.row : ''}{issue.column ? ' (' + issue.column + ')' : ''}: {issue.message}</li>)}</ul>
            {batch.issues.length > 20 && <p>Showing the first 20 issues.</p>}</>}
        </div>}
      </>}
      <div className="row-actions">
        <button type="submit" className="primary" disabled={busy || (mode === 'share' && !people) || (mode === 'import' && (!file || !!batch?.issues.length))}>
          {busy ? 'Working…' : mode === 'import' ? batch ? 'Confirm import' : 'Preview import' : mode === 'share' ? 'Save access' : 'Save opportunity'}
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={onClose}>Cancel</button>
      </div>
    </form>
  </dialog>;
}
