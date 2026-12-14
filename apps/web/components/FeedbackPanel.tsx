'use client';

import { useEffect, useRef, useState } from 'react';
import { api, json } from '@/lib/api';
import type { Feedback, Requirement } from '@/lib/types';

const label = (value: string) => value.replaceAll('_', ' ').toLowerCase();

export default function FeedbackPanel({ productId, organisationId, token, rows, requirements, canWrite, focusRecordId, onChanged, onOpenRequirement, onOpenRelease, onEdit, onAddTask }: {
  productId: string; organisationId: string; token: string; rows: Feedback[]; requirements: Requirement[]; canWrite: boolean; focusRecordId?: string;
  onChanged: () => Promise<void>; onOpenRequirement: (id: string) => void; onOpenRelease: (id: string) => void; onEdit: (feedback: Feedback) => void; onAddTask: (feedback: Feedback) => void;
}) {
  const [query, setQuery] = useState(''), [selected, setSelected] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState(focusRecordId || '');
  const [choice, setChoice] = useState(''), [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const scope = `${organisationId}:${productId}:${token}`, scopeRef = useRef(scope);
  scopeRef.current = scope;
  useEffect(() => { scopeRef.current = scope; return () => { scopeRef.current = ''; }; }, [scope]);
  const detail = rows.find(row => row.id === selectedId);
  const heading = useRef<HTMLHeadingElement>(null);
  const intakeDialog = useRef<HTMLDialogElement>(null);
  const [intakeError, setIntakeError] = useState('');
  useEffect(() => { setSelectedId(focusRecordId || ''); setQuery(''); }, [focusRecordId]);
  useEffect(() => { setChoice(detail?.requirementId || ''); setCreating(false); }, [detail?.id, detail?.requirementId]);
  useEffect(() => { if (detail) heading.current?.focus(); }, [detail?.id]);
  const visible = rows.filter(row => `${row.text} ${row.source} ${row.theme || ''}`.toLowerCase().includes(query.toLowerCase()));

  async function save<T>(path: string, method: string, body: unknown, reportError = setError): Promise<T | undefined> {
    if (busy || !canWrite) return;
    const currentScope = scope;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await api<T>(path, json(method, body), organisationId, token);
      if (scopeRef.current !== currentScope) return;
      setNotice('Saved successfully.');
      try { await onChanged(); }
      catch { if (scopeRef.current === currentScope) setError('Your change was saved. Refresh the workspace to load the latest records.'); }
      if (scopeRef.current === currentScope) return result;
    } catch (error) { if (scopeRef.current === currentScope) reportError(error instanceof Error ? error.message : 'Could not save this request.'); }
    finally { if (scopeRef.current === currentScope) setBusy(false); }
  }

  return <section className="feedback-workspace studio-arrival">
    <div className="toolbar"><div><h2>Client requests and feedback</h2><p>Capture a client request or observation once. Then link it to a requirement or turn it into an action point.</p></div>{canWrite && <button className="primary" onClick={() => { setIntakeError(''); intakeDialog.current?.showModal(); }}>Add request or feedback</button>}</div>
    {error && <div className="alert error" role="alert">{error}</div>}{notice && <p role="status" className="alert success">{notice}</p>}
    {detail && <section className="panel feedback-detail" aria-label="Feedback details" data-feedback-id={detail.id}>
      <div className="workbook-heading"><h3 ref={heading} tabIndex={-1}>Request details</h3><button className="secondary" onClick={() => setSelectedId('')}>Close request</button></div>
      <p className="comment-body">{detail.text}</p><p className="small-text">{detail.source} · {label(detail.status)} · {label(detail.severity)} · {detail.owner || 'Unassigned'}</p>
      {detail.sourceUrl && /^https?:\/\//i.test(detail.sourceUrl) && <a href={detail.sourceUrl} target="_blank" rel="noopener noreferrer">Open original source</a>}
      {detail.requirement ? <div className="feedback-connection"><h4>Connected delivery</h4><button className="secondary" onClick={() => onOpenRequirement(detail.requirement!.id)}>{detail.requirement.title} →</button>{detail.requirement.release && <button className="text-button" onClick={() => onOpenRelease(detail.requirement!.release!.id)}>View release {detail.requirement.release.version} →</button>}</div> : <p className="muted small-text">Connect this request to the requirement that will address it.</p>}
      {canWrite && <>
        <button type="button" className="secondary" onClick={()=>onEdit(detail)}>Edit client request</button>
        <form className="requirement-release-plan" onSubmit={async event => { event.preventDefault(); await save(`/feedback/${detail.id}`, 'PATCH', { requirementId: choice || null }); }}>
          <label>Linked requirement<select aria-label="Linked requirement" value={choice} onChange={event => setChoice(event.target.value)} disabled={busy}><option value="">Not linked</option>{requirements.map(requirement => <option key={requirement.id} value={requirement.id}>{requirement.title}</option>)}</select></label>
          <button className="secondary" disabled={busy || choice === (detail.requirementId || '')}>Save requirement link</button>
        </form>
        <button type="button" className="secondary" onClick={() => onAddTask(detail)}>Create action point from this request</button>
        {!detail.requirementId && <button className="text-button" aria-expanded={creating} onClick={() => setCreating(value => !value)}>{creating ? 'Close new requirement' : 'Create requirement from request'}</button>}
        {creating && !detail.requirementId && <form className="stack feedback-requirement-form" onSubmit={async event => {
          event.preventDefault(); const form = event.currentTarget, values = new FormData(form);
          const result = await save<{ created: boolean; requirement: Requirement }>(`/feedback/${detail.id}/requirement`, 'POST', { title: values.get('title'), acceptance: values.get('acceptance') });
          if (result) onOpenRequirement(result.requirement.id);
        }}>
          <label>Requirement title<input name="title" defaultValue={detail.text.slice(0, 180)} minLength={3} maxLength={180} required disabled={busy} /></label>
          <label>Acceptance criteria<textarea name="acceptance" maxLength={20000} placeholder="How will you check that this request has been addressed?" disabled={busy} /></label>
          <p className="muted small-text">The request becomes the problem statement. Its owner, priority and due date carry into the new requirement.</p>
          <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Create and open requirement'}</button>
        </form>}
      </>}
    </section>}
    <div className="toolbar-row"><input className="search" aria-label="Search feedback" placeholder="Search feedback, themes or sources…" value={query} onChange={event => setQuery(event.target.value)} /><span className="muted small-text">{visible.length} records</span></div>
    {canWrite && <form className="toolbar-row" onSubmit={async event => { event.preventDefault(); const values = new FormData(event.currentTarget); const result = await save(`/products/${productId}/feedback/bulk-update`, 'POST', { ids: selected, status: values.get('status') }); if (result) setSelected([]); }}><span className="muted small-text">{selected.length} selected</span><select name="status" aria-label="Selected feedback status" defaultValue="DONE"><option value="OPEN">Open</option><option value="IN_PROGRESS">In progress</option><option value="DONE">Done</option></select><button className="secondary" disabled={!selected.length || busy}>Apply status to selected</button></form>}
    <div className="panel table-panel"><table><thead><tr>{canWrite && <th><input type="checkbox" aria-label="Select all visible feedback" checked={visible.length > 0 && visible.every(row => selected.includes(row.id))} onChange={event => setSelected(event.target.checked ? visible.map(row => row.id) : [])} /></th>}<th>Feedback</th><th>Source</th><th>Sentiment</th><th>Severity</th><th>Status</th><th>Date</th></tr></thead><tbody>{visible.map(row => <tr id={`feedback-record-${row.id}`} className={selectedId === row.id ? 'record-focused' : ''} key={row.id}>
      {canWrite && <td><input type="checkbox" aria-label={`Select feedback from ${row.source}`} checked={selected.includes(row.id)} onChange={event => setSelected(value => event.target.checked ? [...value, row.id] : value.filter(id => id !== row.id))} /></td>}
      <td className="primary-cell"><button className="requirement-link" onClick={() => setSelectedId(row.id)}>{row.text}</button><small>{row.theme || 'Uncategorised'}</small>{row.requirement && <button className="text-button" onClick={() => onOpenRequirement(row.requirement!.id)}>Requirement: {row.requirement.title} →</button>}</td>
      <td>{row.source}</td><td><span className="pill">{label(row.sentiment)}</span></td><td><span className={`pill ${['CRITICAL', 'HIGH'].includes(row.severity) ? 'red' : ''}`}>{label(row.severity)}</span></td>
      <td><select aria-label={`Status for feedback ${row.id}`} value={row.status} disabled={!canWrite || busy} onChange={event => save(`/feedback/${row.id}`, 'PATCH', { status: event.target.value })}>{['OPEN', 'IN_PROGRESS', 'DONE'].map(status => <option key={status} value={status}>{label(status)}</option>)}</select></td><td>{new Date(row.occurredAt).toLocaleDateString()}{canWrite && <button className="text-button" disabled={busy} onClick={() => onEdit(row)}>Edit details</button>}</td>
    </tr>)}{!visible.length && <tr><td colSpan={canWrite ? 7 : 6}><p className="empty-line">No feedback found.</p></td></tr>}</tbody></table></div>
    {canWrite && <dialog className="studio-dialog" ref={intakeDialog} aria-labelledby="intake-form-title" onCancel={event => { if (busy) event.preventDefault(); }}><form id="feedback-form" className="stack" onSubmit={async event => { event.preventDefault(); const form = event.currentTarget, values = new FormData(form); setIntakeError(''); const saved = await save<Feedback>(`/products/${productId}/feedback`, 'POST', { text: values.get('text'), source: values.get('source'), sentiment: values.get('sentiment'), severity: values.get('severity'), theme: values.get('theme') || undefined }, setIntakeError); if (saved) { form.reset(); intakeDialog.current?.close(); setSelectedId(saved.id); } }}>
      <div className="panel-head"><div><h2 id="intake-form-title">Add request or feedback</h2><p>Record what was requested or observed.</p></div></div>
      <div className="form-grid">
        <label className="span-2">Request or feedback<textarea name="text" minLength={3} maxLength={10000} required placeholder="What did the client or team say?" /></label>
        <label>Source<input name="source" defaultValue="Internal" maxLength={80} /></label>
      </div>
      <details><summary>Classification (optional)</summary><div className="form-grid"><label>Theme<input name="theme" maxLength={120} placeholder="e.g. Onboarding" /></label><label>Sentiment<select name="sentiment"><option value="NEUTRAL">Neutral</option><option value="POSITIVE">Positive</option><option value="NEGATIVE">Negative</option></select></label><label>Severity<select name="severity"><option value="MEDIUM">Medium</option><option value="LOW">Low</option><option value="HIGH">High</option><option value="CRITICAL">Critical</option></select></label></div></details>
      {intakeError && <p className="alert error" role="alert">{intakeError}</p>}
      <div className="row-actions"><button className="secondary" type="button" disabled={busy} onClick={() => intakeDialog.current?.close()}>Cancel</button><button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save request or feedback'}</button></div>
    </form></dialog>}
  </section>;
}
