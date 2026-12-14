'use client';
import { SupportingMaterialsList } from './SupportingMaterials';

import { useEffect, useRef, useState } from 'react';
import { api, json } from '@/lib/api';
import type { ActionItem, Release, Requirement } from '@/lib/types';

type Comment = { id: string; body: string; kind?: string; sourceAuthor?: string | null; occurredAt?: string | null; createdAt: string; author?: { id: string; name?: string | null; email: string } };
type SourceFeedback = { id: string; text: string; source: string; status: string; severity: string; occurredAt: string };
type Retirement = { retiredAt?: string | null; retirementReason?: string | null };
type Detail = { requirement: Requirement & Retirement; canRetire?: boolean; actionItems: ActionItem[]; comments: Comment[]; sourceFeedback?: SourceFeedback[]; sourceFeedbackTotal?: number; linkedTests?: { id: string; title: string; key: string; latestResult: string }[] };
const label = (value: string) => value === 'TODO' ? 'Pending' : value.replaceAll('_', ' ').toLowerCase();
const date = (value?: string | null) => value ? new Date(value).toLocaleDateString(undefined, { timeZone: 'UTC' }) : 'Not set';

export default function RequirementDetail({ requirementId, organisationId, token, canWrite, revision, releases, onChanged, onClose, onOpenTask, onAddTask, onOpenRelease, releaseActionLabel, onOpenFeedback, onOpenTest }: {
  requirementId: string; organisationId: string; token: string; canWrite: boolean; revision: number; releases: Release[]; onChanged: () => Promise<void>;
  onClose: () => void; onOpenTask: (id: string) => void; onAddTask: (id: string) => void; onOpenRelease: (release?: Release | null, requirementId?: string) => void; releaseActionLabel: (release?: Release | null) => string; onOpenFeedback: (id: string) => void; onOpenTest: (id: string) => void;
}) {
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [releaseChoice, setReleaseChoice] = useState('');
  const [linkNotice, setLinkNotice] = useState('');
  const [confirmRetirement, setConfirmRetirement] = useState(false);
  const [reason, setReason] = useState('');
  const retirementDialog = useRef<HTMLDialogElement>(null);
  const version = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => { setDraft(''); setReleaseChoice(''); setLinkNotice(''); }, [requirementId, organisationId, token]);
  useEffect(() => {
    const current = ++version.current;
    setData(null); setError(''); setBusy(false);
    api<Detail>(`/requirements/${requirementId}/detail`, {}, organisationId, token)
      .then(next => { if (version.current === current) { setData(next); setReleaseChoice(next.requirement.releaseId || ''); } })
      .catch(e => { if (version.current === current) setError(e instanceof Error ? e.message : 'Could not load this requirement.'); });
    return () => { version.current++; };
  }, [requirementId, organisationId, token, revision]);
  useEffect(() => { if (data) heading.current?.focus(); }, [data?.requirement.id]);
  useEffect(() => {
    if (!confirmRetirement) return;
    const dialog = retirementDialog.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [confirmRetirement]);

  async function retire(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!data?.canRetire || !canWrite || !reason.trim() || busy) return;
    const current = version.current;
    setBusy(true); setError('');
    try {
      const retired = await api<Retirement>(`/requirements/${requirementId}/retire`,
        json('POST', { reason: reason.trim(), openTaskIds: openSharedTasks.map(task => task.id) }), organisationId, token);
      if (version.current !== current) return;
      setData(value => value && { ...value, canRetire: false, requirement: { ...value.requirement, ...retired } });
      setConfirmRetirement(false); setReason('');
      try { await onChanged(); }
      catch { if (version.current === current) setError('The requirement was retired. Refresh to update the active list.'); }
    } catch (e) { if (version.current === current) setError(e instanceof Error ? e.message : 'Could not retire this requirement.'); }
    finally { if (version.current === current) setBusy(false); }
  }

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

  async function saveRelease(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!data || busy || !canWrite || releaseChoice === (data.requirement.releaseId || '')) return;
    const current = version.current;
    setBusy(true); setError(''); setLinkNotice('');
    try {
      await api(`/requirements/${requirementId}`, json('PATCH', { releaseId: releaseChoice || null }), organisationId, token);
      if (version.current !== current) return;
      setLinkNotice('Release link saved.');
      try { await onChanged(); }
      catch { if (version.current === current) setError('The release link was saved. Refresh the page to load the latest work.'); }
    } catch (e) { if (version.current === current) setError(e instanceof Error ? e.message : 'Could not save the release link.'); }
    finally { if (version.current === current) setBusy(false); }
  }

  const completed = data?.actionItems.filter(task => task.status === 'DONE').length || 0;
  const shared = data?.actionItems.filter(task => task.visibility !== 'PRIVATE') || [];
  const retired = !!data?.requirement.retiredAt;
  const openSharedTasks = shared.filter(task => task.status !== 'DONE');
  const eligible = !retired && shared.length > 0 && shared.every(task => task.status === 'DONE');
  const currentRelease = releases.find(release => release.id === data?.requirement.releaseId) || data?.requirement.release;
  const releaseLocked = !!currentRelease && currentRelease.status !== 'PLANNING';
  const releaseOptions = releases.filter(release => release.status === 'PLANNING' || release.id === currentRelease?.id);
  if (currentRelease && !releaseOptions.some(release => release.id === currentRelease.id)) releaseOptions.push(currentRelease);
  return <section className="panel requirement-detail" aria-label="Requirement details">
    <div className="workbook-heading"><h3 ref={heading} tabIndex={-1}>{data?.requirement.title || 'Requirement details'}</h3><button type="button" className="secondary" onClick={onClose}>Close details</button></div>
    {error && !confirmRetirement && <div className="alert error" role="alert">{error}</div>}
    {!data && !error && <p role="status">Loading requirement…</p>}
    {data && <>
      <div className="requirement-summary"><span className="pill">{retired ? 'Retired' : label(data.requirement.status)}</span><span>Owner: {data.requirement.owner || 'Unassigned'}</span><span>Priority: {label(data.requirement.priority || 'MEDIUM')}</span><span>Due: {date(data.requirement.dueAt)}</span>{data.requirement.externalRef && <span>Reference: {data.requirement.externalRef}</span>}</div>
      {retired && <p className="alert"><strong>Retired {date(data.requirement.retiredAt)}.</strong> {data.requirement.retirementReason}</p>}
      {canWrite && data.canRetire && <button className="secondary" type="button" onClick={() => { setError(''); setConfirmRetirement(true); }}>Retire requirement</button>}
      {confirmRetirement && <dialog ref={retirementDialog} className="modal" aria-labelledby="retire-requirement-title"
        onCancel={event => { event.preventDefault(); if (!busy) setConfirmRetirement(false); }}>
        <form className="stack" onSubmit={retire}>
          <h3 id="retire-requirement-title">Retire this requirement?</h3>
          <p>Removes it from the active backlog. Tasks, notes, evidence and release links stay as they are.
            {currentRelease && <> If the release scope also needs changing, update it before retirement.</>}</p>
          {openSharedTasks.length ? <>
            <p><strong>{openSharedTasks.length} linked shared {openSharedTasks.length === 1 ? 'task is' : 'tasks are'} still open.</strong> They will not be closed automatically.</p>
            <ul>{openSharedTasks.map(task => <li key={task.id}>{task.title} · {label(task.status)}</li>)}</ul>
          </> : <p>No linked shared tasks are open.</p>}
          {error && <div className="alert error" role="alert">{error}</div>}
          <label>Reason<textarea required maxLength={240} value={reason} onChange={event => setReason(event.target.value)} disabled={busy} /></label>
          <div className="row-actions"><button className="secondary" type="button" disabled={busy} onClick={() => setConfirmRetirement(false)}>Cancel</button><button className="primary" disabled={busy || !reason.trim()}>Retire requirement</button></div>
        </form>
      </dialog>}
      <dl className="requirement-copy">{data.requirement.problem && <><dt>Problem</dt><dd>{data.requirement.problem}</dd></>}<dt>Acceptance criteria</dt><dd>{data.requirement.acceptance || 'Describe how you will check that this requirement is complete.'}</dd></dl>
      {data.requirement.userStory && <details><summary>Additional context</summary><dl className="requirement-copy"><dt>User story</dt><dd>{data.requirement.userStory}</dd></dl></details>}
      {!!data.sourceFeedback?.length && <section className="source-feedback"><h4>Source requests</h4><p className="muted small-text">{data.sourceFeedbackTotal || data.sourceFeedback.length} linked requests{(data.sourceFeedbackTotal || 0) > data.sourceFeedback.length ? ` · latest ${data.sourceFeedback.length} shown` : ''}</p><div className="compact-list">{data.sourceFeedback.map(feedback => <button type="button" className="compact-item linked-task" key={feedback.id} onClick={() => onOpenFeedback(feedback.id)}><div><b>{feedback.text}</b><small>{feedback.source} · {label(feedback.status)} · {new Date(feedback.occurredAt).toLocaleDateString()}</small></div><span aria-hidden="true">→</span></button>)}</div></section>}
      {canWrite && !retired && <form className="requirement-release-plan" onSubmit={saveRelease}>
        <label>Release plan<select aria-label="Release plan" value={releaseChoice} disabled={busy || releaseLocked} onChange={e => { setReleaseChoice(e.target.value); setLinkNotice(''); }}><option value="">Automatic draft on completion</option>{releaseOptions.map(release => <option key={release.id} value={release.id}>{release.version}{release.status !== 'PLANNING' ? ` · ${label(release.status)}` : ''}</option>)}</select></label>
        <button type="submit" className="secondary" disabled={busy || releaseLocked || releaseChoice === (data.requirement.releaseId || '')}>Save release link</button>
      </form>}
      {canWrite && !retired && releaseLocked && <p className="small-text muted">Return {currentRelease?.version} to Planning before changing its linked work.</p>}
      {linkNotice && <p className="small-text" role="status">{linkNotice}</p>}
      <div className="workbook-heading"><div><h4>Linked action points</h4><p className="muted small-text">{completed} of {data.actionItems.length} visible action points complete.</p></div>{canWrite && !retired && <button type="button" className="secondary" onClick={() => onAddTask(requirementId)}>Add linked action point</button>}</div>
      {!retired && <p className="muted small-text">Completing the last shared action point prepares a release draft, or keeps the release already linked here. Private tasks are personal work and do not affect this trigger. Readiness checks and the shipped status are reviewed separately.</p>}
      <div className="requirement-release-action"><span>Release{currentRelease && <>: <strong>{currentRelease.version}</strong></>}</span>{!retired && <button type="button" className={eligible?'primary':'secondary'} disabled={!eligible||(!currentRelease&&!canWrite)} onClick={() => onOpenRelease(currentRelease,requirementId)}>{eligible ? releaseActionLabel(currentRelease) : 'Release'}</button>}{!retired && !eligible && <small className="muted">Finish all linked shared tasks first.</small>}</div>
      {data.actionItems.length > 0 ? <><progress max={data.actionItems.length} value={completed} aria-label={`${completed} of ${data.actionItems.length} visible action points complete`} /><div className="compact-list">{data.actionItems.map(task => <button type="button" className="compact-item linked-task" key={task.id} onClick={() => onOpenTask(task.id)}><span className={`priority-dot ${task.priority.toLowerCase()}`} /><div><b>{task.title}</b><small>{label(task.status)} · {task.assignee?.name || task.assignee?.email || task.assigneeLabel || 'Unassigned'} · {task.startAt ? `Start ${date(task.startAt)} · ` : ''}Due {date(task.dueAt)}</small></div><span aria-hidden="true">→</span></button>)}</div></> : <p className="muted">No linked action points are visible to you yet.</p>}
    <SupportingMaterialsList path={'/requirements/'+encodeURIComponent(requirementId)+'/supporting-materials'} organisationId={organisationId} token={token} revision={revision}/>
      <details className="requirement-tests">
        <summary>Linked tests{data.linkedTests?.length ? ' · ' + data.linkedTests.length + (data.linkedTests.length === 15 ? '+' : '') : ''}</summary>
        {data.linkedTests?.length ? <div className="compact-list">{data.linkedTests.map(test =>
          <button type="button" key={test.id} className="compact-item linked-task" onClick={() => onOpenTest(test.id)}>
            <div><b>{test.title}</b><small>{test.key} · Latest result: {label(test.latestResult)}</small></div><span aria-hidden="true">→</span>
          </button>)}</div> : <p className="muted small-text">No tests linked yet.</p>}
        <button type="button" className="text-button" onClick={() => onOpenTest('')}>Open test cases</button>
      </details>
      <h4>Comments & feedback</h4>
      <div className="compact-list">{data.comments.map(comment => <article className="compact-item" key={comment.id}><div><b>{comment.sourceAuthor || comment.author?.name || comment.author?.email || 'Workspace member'}</b><small>{label(comment.kind || 'COMMENT')} · {new Date(comment.occurredAt || comment.createdAt).toLocaleString()}{comment.sourceAuthor ? ` · imported by ${comment.author?.name || comment.author?.email || 'a workspace member'}` : ''}</small><p className="comment-body">{comment.body}</p></div></article>)}</div>
      {!data.comments.length && <p className="muted">No comments yet.</p>}
      {canWrite && <form onSubmit={addComment} className="stack"><label>Add a comment or feedback<textarea value={draft} onChange={e => setDraft(e.target.value)} required maxLength={5000} disabled={busy} /></label><div><button className="primary" disabled={busy || !draft.trim()}>{busy ? 'Saving…' : 'Add comment'}</button></div></form>}
    </>}
  </section>;
}
