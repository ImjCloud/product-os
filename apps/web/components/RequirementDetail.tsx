'use client';

import { useEffect, useRef, useState } from 'react';
import { api, json } from '@/lib/api';
import type { ActionItem, Requirement } from '@/lib/types';

type Comment = { id: string; body: string; kind?: string; sourceAuthor?: string | null; occurredAt?: string | null; createdAt: string; author?: { id: string; name?: string | null; email: string } };
type Detail = { requirement: Requirement; actionItems: ActionItem[]; comments: Comment[] };
const label = (value: string) => value.replaceAll('_', ' ').toLowerCase();
const date = (value?: string | null) => value ? new Date(value).toLocaleDateString(undefined, { timeZone: 'UTC' }) : 'No due date';

export default function RequirementDetail({ requirementId, organisationId, token, canWrite, revision, onClose, onOpenTask, onAddTask }: {
  requirementId: string; organisationId: string; token: string; canWrite: boolean; revision: number; onClose: () => void; onOpenTask: (id: string) => void; onAddTask: (id: string) => void;
}) {
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => { setDraft(''); }, [requirementId, organisationId, token]);
  useEffect(() => {
    const current = ++version.current;
    setData(null); setError(''); setBusy(false);
    api<Detail>(`/requirements/${requirementId}/detail`, {}, organisationId, token)
      .then(next => { if (version.current === current) setData(next); })
      .catch(e => { if (version.current === current) setError(e instanceof Error ? e.message : 'Could not load this requirement.'); });
    return () => { version.current++; };
  }, [requirementId, organisationId, token, revision]);
  useEffect(() => { if (data) heading.current?.focus(); }, [data?.requirement.id]);

  async function addComment(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!draft.trim() || busy || !canWrite) return;
    const current = version.current;
    setBusy(true); setError('');
    try {
      const comment = await api<Comment>(`/requirements/${requirementId}/comments`, json('POST', { body: draft.trim() }), organisationId, token);
      if (version.current === current) { setData(value => value && { ...value, comments: [...value.comments, comment] }); setDraft(''); }
    } catch (e) { if (version.current === current) setError(e instanceof Error ? e.message : 'Could not save your comment.'); }
    finally { if (version.current === current) setBusy(false); }
  }

  const completed = data?.actionItems.filter(task => task.status === 'DONE').length || 0;
  return <section className="panel requirement-detail" aria-label="Requirement details">
    <div className="workbook-heading"><h3 ref={heading} tabIndex={-1}>{data?.requirement.title || 'Requirement details'}</h3><button type="button" className="secondary" onClick={onClose}>Close details</button></div>
    {error && <div className="alert error" role="alert">{error}</div>}
    {!data && !error && <p role="status">Loading requirement…</p>}
    {data && <>
      <div className="requirement-summary"><span className="pill">{label(data.requirement.status)}</span><span>Owner: {data.requirement.owner || 'Unassigned'}</span><span>Priority: {label(data.requirement.priority || 'MEDIUM')}</span><span>Due: {date(data.requirement.dueAt)}</span>{data.requirement.externalRef && <span>Reference: {data.requirement.externalRef}</span>}</div>
      <dl className="requirement-copy"><dt>Problem</dt><dd>{data.requirement.problem || 'No problem statement yet.'}</dd><dt>User story</dt><dd>{data.requirement.userStory || 'No user story yet.'}</dd><dt>Acceptance criteria</dt><dd>{data.requirement.acceptance || 'No acceptance criteria yet.'}</dd></dl>
      <div className="workbook-heading"><div><h4>Linked action points</h4><p className="muted small-text">{completed} of {data.actionItems.length} visible action points complete. The requirement status is reviewed separately.</p></div>{canWrite && <button type="button" className="secondary" onClick={() => onAddTask(requirementId)}>Add linked action point</button>}</div>
      {data.actionItems.length > 0 ? <><progress max={data.actionItems.length} value={completed} aria-label={`${completed} of ${data.actionItems.length} visible action points complete`} /><div className="compact-list">{data.actionItems.map(task => <button type="button" className="compact-item linked-task" key={task.id} onClick={() => onOpenTask(task.id)}><span className={`priority-dot ${task.priority.toLowerCase()}`} /><div><b>{task.title}</b><small>{label(task.status)} · {task.assignee?.name || task.assignee?.email || task.assigneeLabel || 'Unassigned'} · {date(task.dueAt)}</small></div><span aria-hidden="true">→</span></button>)}</div></> : <p className="muted">No linked action points are visible to you yet.</p>}
      <h4>Comments & feedback</h4>
      <div className="compact-list">{data.comments.map(comment => <article className="compact-item" key={comment.id}><div><b>{comment.sourceAuthor || comment.author?.name || comment.author?.email || 'Workspace member'}</b><small>{label(comment.kind || 'COMMENT')} · {new Date(comment.occurredAt || comment.createdAt).toLocaleString()}{comment.sourceAuthor ? ` · imported by ${comment.author?.name || comment.author?.email || 'a workspace member'}` : ''}</small><p className="comment-body">{comment.body}</p></div></article>)}</div>
      {!data.comments.length && <p className="muted">No comments yet.</p>}
      {canWrite && <form onSubmit={addComment} className="stack"><label>Add a comment or feedback<textarea value={draft} onChange={e => setDraft(e.target.value)} required maxLength={5000} disabled={busy} /></label><div><button className="primary" disabled={busy || !draft.trim()}>{busy ? 'Saving…' : 'Add comment'}</button></div></form>}
    </>}
  </section>;
}
