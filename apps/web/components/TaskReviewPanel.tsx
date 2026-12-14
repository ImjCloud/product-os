'use client';
import { useEffect, useRef, useState } from 'react';
import { api, apiDownload, apiUpload, json } from '@/lib/api';
import TaskReviewContext from './TaskReviewContext';

const taskStatus = (status: string) => status === 'TODO' ? 'Pending' : status.replaceAll('_',' ').toLowerCase();
type AssignedTask = { id: string; title: string; status: string; pendingReview: boolean };
type PendingReview = { id: string; targetId: string; title: string; requesterUserId: string; createdAt: string; rationale?: string | null; submittedDocument?: {id:string;fileName:string}|null };
type ReviewList = { enabled: boolean; manager?: boolean; assigned: AssignedTask[]; pending: PendingReview[] };
type Overview = {
  blocked: { id: string; title: string }[];
  openBoard: () => void;
  openReview: (id: string) => void;
  openBlocker: (id: string) => void;
};

export function ReviewSubmission({ rationale }: { rationale: string }) {
  const match = rationale.match(/\n\nEvidence link: (https?:[^\s]+)$/i);
  let evidence: URL | undefined;
  try {
    if (match) {
      const candidate = new URL(match[1]);
      if (['https:', 'http:'].includes(candidate.protocol) && !candidate.username && !candidate.password) evidence = candidate;
    }
  } catch { /* Render an invalid link as plain text. */ }
  return <><p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
    {evidence && match ? rationale.slice(0, match.index) : rationale}</p>
    {evidence && <a href={evidence.href} target="_blank" rel="noopener noreferrer">Open submitted evidence</a>}</>;
}

export default function TaskReviewPanel({
  productId, organisationId, token, canWrite, recordRevision, onChanged, overview, focusReviewId,
}: { productId: string; organisationId: string; token: string; canWrite: boolean; recordRevision: number; onChanged: () => Promise<void>; overview?: Overview; focusReviewId?: string }) {
  const [data, setData] = useState<ReviewList | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [escalating, setEscalating] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const reviewDialog = useRef<HTMLDialogElement>(null);
  const ownDialog = useRef<HTMLDialogElement>(null);
  const [ownTask, setOwnTask] = useState<AssignedTask | null>(null);
  useEffect(() => {
    if (!ownTask) return;
    const dialog = ownDialog.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [ownTask]);
  const activeReview = data?.manager ? data.pending.find(row => row.targetId === reviewing) : undefined;
  useEffect(() => {
    if (!activeReview) return;
    const dialog = reviewDialog.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, [activeReview?.id]);

  useEffect(() => {
    setData(null); setError(''); setReviewing(null); setEscalating(null); setOwnTask(null); setNote('');
  }, [productId, organisationId, token]);
  useEffect(() => {
    if (!productId) return;
    const controller = new AbortController();
    let inFlight = false, manager = false;
    async function load(first = false) {
      if (controller.signal.aborted || inFlight || (!first && (!manager || document.visibilityState !== 'visible'))) return;
      inFlight = true;
      try {
        const result = await api<ReviewList>(`/products/${productId}/task-reviews`, { signal: controller.signal }, organisationId, token);
        if (!controller.signal.aborted) {
          manager = !!result.manager;
          setData(result);
          if (first) setError('');
        }
      } catch (cause) {
        if (first && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load task reviews.');
      } finally { inFlight = false; }
    }
    void load(true);
    const refreshWhenVisible = () => { void load(); };
    const timer = window.setInterval(refreshWhenVisible, 12000);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    window.addEventListener('focus', refreshWhenVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      window.removeEventListener('focus', refreshWhenVisible);
    };
  }, [productId, organisationId, token, revision, recordRevision]);

  const focusAvailable = !!(focusReviewId && data?.manager && data.pending.some(review => review.targetId === focusReviewId));
  useEffect(() => { if (focusAvailable && focusReviewId) setReviewing(focusReviewId); }, [focusAvailable, focusReviewId]);

  async function act(path: string, method: 'POST' | 'PATCH', payload: unknown) {
    if (!canWrite || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      type Result = { escalated?: boolean; completed?: boolean; releaseDrafts?: {version:string}[] };
      const result = payload instanceof FormData
        ? await apiUpload<Result>(path, payload, organisationId, token)
        : await api<Result>(path, json(method, payload), organisationId, token);
      setReviewing(null); setEscalating(null); setOwnTask(null); setNote('');
      setRevision(value => value + 1);
      setNotice(result.completed ? 'Marked complete by the project manager.' + (result.releaseDrafts?.length ? ` Release ${result.releaseDrafts[0].version} is ready to plan.` : '') : result.escalated === undefined
        ? path.endsWith('/submit-review') ? 'Completion submitted to your project manager.' : path.endsWith('/review') ? 'Review decision saved.' : 'Work started.'
        : result.escalated ? 'Blocker sent to your project manager.' : 'This blocker has already been sent.');
      try { await onChanged(); } catch { setError('Saved. Refresh Tasks to see the latest task status.'); }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save task review.');
    } finally { setBusy(false); }
  }

  if (overview) {
    // The server confirms the manager assignment, even if the project list is temporarily stale.
    if (data && !data.manager) return null;
    const pending = data?.pending ?? [];
    const { blocked } = overview;
    return <section className="panel" aria-label="Manager attention">
      <div className="panel-head"><div><h3>Needs your attention</h3>
        <p>{error ? 'Could not load reviews. You can check the task board.' : !data ? 'Checking for reviews…' :
          pending.length || blocked.length
            ? `${pending.length === 100 ? '100+' : pending.length} awaiting review · ${blocked.length} blocked`
            : 'Nothing is awaiting review or blocked.'}</p>
      </div><button type="button" className="secondary" onClick={overview.openBoard}>Open the task board</button></div>
      <div className="compact-list">
        {pending.slice(0, 2).map(review => <div className="compact-item" key={review.id}>
          <div className="work-item-copy"><b>{review.title}</b><small>Awaiting your review</small></div>
          <button type="button" className="text-button" aria-label={`Review ${review.title}`} onClick={() => overview.openReview(review.targetId)}>Review</button>
        </div>)}
        {blocked.slice(0, 2).map(task => <div className="compact-item" key={task.id}>
          <div className="work-item-copy"><b>{task.title}</b><small>Blocked</small></div>
          <button type="button" className="text-button" aria-label={`Open blocked task ${task.title}`} onClick={() => overview.openBlocker(task.id)}>Open task</button>
        </div>)}
      </div>
    </section>;
  }

  if (!data?.enabled && !error) return null;
  const assigned = data?.assigned || [];
  const pending = data?.pending || [];
  if (data && !data.manager && !assigned.length && !pending.length) return null;

  return <section className="panel">
    <div className="panel-head"><div><h3>Task completion review</h3><p>Assigned staff can raise a blocker or submit finished work for manager review.</p></div></div>
    {error && <p role="alert" className="alert error">{error}</p>}
    {notice && <p role="status" className="alert success">{notice}</p>}
    {!data ? <p className="muted">Loading task review…</p> : <>
      {data.manager ? <>
        <p className="muted small-text">{pending.length ? `${pending.length} task(s) awaiting your decision.` : 'No task completion is awaiting review.'}</p>
        <div className="compact-list task-review-queue">{pending.map(review => <div className="compact-item" key={review.id}>
          <div className="work-item-copy"><b>{review.title}</b><small>Completion submitted for review</small></div>
          <button type="button" className="secondary small" onClick={() => { setReviewing(review.targetId); setNote(''); }}>Review</button>
        </div>)}</div>
        {assigned.length>0&&<section className="manager-own-work"><h4>My assigned tasks</h4><div className="compact-list">{assigned.map(task=><div className="compact-item" key={task.id}>
          <div><b>{task.title}</b><small>{taskStatus(task.status)}</small></div>
          {task.status==='IN_PROGRESS' ? <button type="button" className="secondary" disabled={!canWrite||busy||task.pendingReview} onClick={()=>{setError('');setOwnTask(task);}}>Mark my work complete</button>
          : <button type="button" className="secondary" disabled={!canWrite||busy||task.pendingReview} onClick={()=>void act(`/action-items/${task.id}`,'PATCH',{status:'IN_PROGRESS'})}>{task.status==='BLOCKED'?'Resume work':'Start work'}</button>}
        </div>)}</div></section>}
        {ownTask&&<dialog ref={ownDialog} className="studio-dialog studio-dialog-wide" aria-labelledby="manager-completion-title" onCancel={event=>{event.preventDefault();if(!busy)setOwnTask(null);}}>
          <form className="stack" onSubmit={event=>{
            event.preventDefault();
            const payload=new FormData(event.currentTarget);
            if(!String(payload.get('evidenceUrl')||'').trim())payload.delete('evidenceUrl');
            const file=payload.get('file');
            if(file instanceof File&&!file.size)payload.delete('file');
            void act(`/action-items/${ownTask.id}/complete-my-work`,'POST',payload);
          }}>
            <header><p className="eyebrow">MY ASSIGNED WORK</p><h2 id="manager-completion-title">{ownTask.title}</h2><p>This records your completion, not an independent approval or release sign-off.</p></header>
            {error&&<p className="alert error" role="alert">{error}</p>}
            <label>What did you complete?<textarea autoFocus name="note" required rows={4} minLength={3} maxLength={2000}/></label>
            <label>Evidence link <small>(optional)</small><input name="evidenceUrl" type="url" maxLength={1000}/></label>
            <label>Evidence file <small>(optional, up to 4 MB)</small><input type="file" name="file" accept=".pdf,.docx,.xlsx,.png,.jpg,.jpeg"/></label>
            <div className="row-actions"><button className="primary" disabled={busy}>Mark complete</button><button className="secondary" type="button" disabled={busy} onClick={()=>setOwnTask(null)}>Cancel</button></div>
          </form>
        </dialog>}
        {activeReview && <dialog ref={reviewDialog} className="studio-dialog studio-dialog-wide" aria-labelledby="task-review-title"
          onCancel={event => { event.preventDefault(); if (!busy) setReviewing(null); }}>
          <div className="stack">
            <header><p className="eyebrow">Task completion review</p><h2 id="task-review-title">{activeReview.title}</h2></header>
            <section className="panel"><h3>Staff submission</h3>{activeReview.rationale && <ReviewSubmission rationale={activeReview.rationale}/>}
            {activeReview.submittedDocument&&<button type="button" className="text-button" onClick={()=>{const doc=activeReview.submittedDocument!;void apiDownload(`/products/${productId}/documents/${doc.id}/download`,organisationId,token,doc.fileName).catch(()=>setError('Could not download the submission file.'));}}>Download {activeReview.submittedDocument.fileName}</button>}</section>
            <TaskReviewContext key={activeReview.targetId} taskId={activeReview.targetId} organisationId={organisationId} token={token} inReview/>
            {error && <p role="alert" className="alert error">{error}</p>}
            <div className="stack">
              <label htmlFor="manager-task-review-note">Review note</label>
              <textarea id="manager-task-review-note" autoFocus rows={4} value={note} minLength={3} maxLength={3000} required
                onChange={event => setNote(event.target.value)} placeholder="Confirm approval or explain what needs to change." />
            </div>
            <div className="row-actions">
              <button type="button" className="primary" disabled={!canWrite || busy || note.trim().length < 3} onClick={() => void act(`/action-items/${activeReview.targetId}/review`, 'PATCH', { decision: 'APPROVED', note })}>Approve</button>
              <button type="button" className="secondary" disabled={!canWrite || busy || note.trim().length < 3} onClick={() => void act(`/action-items/${activeReview.targetId}/review`, 'PATCH', { decision: 'RETURNED', note })}>Return</button>
              <button type="button" className="text-button" disabled={busy} onClick={() => setReviewing(null)}>Cancel</button>
            </div>
          </div>
        </dialog>}
      </> : <>
        <div className="compact-list">{assigned.filter(task => task.status !== 'DONE').map(task => <div key={task.id} className="compact-item">
          <div className="work-item-copy"><b>{task.title}</b><small>{task.pendingReview ? 'Awaiting project manager review' : taskStatus(task.status)}</small></div>
          {escalating === task.id ? <form className="stack" onSubmit={event => {
            event.preventDefault();
            void act(`/action-items/${task.id}/escalate-blocker`, 'POST', { note });
          }}>
            <label>What is blocking this task?<textarea value={note} onChange={event => setNote(event.target.value)} minLength={3} maxLength={2000} required /></label>
            <div className="row-actions"><button className="primary small" disabled={busy || note.trim().length < 3}>Send to manager</button>
              <button type="button" className="text-button" disabled={busy} onClick={() => setEscalating(null)}>Cancel</button></div>
          </form> : <div className="row-actions">
            {!task.pendingReview && <button type="button" className="text-button" disabled={!canWrite || busy} onClick={() => { setEscalating(task.id); setNote(''); }}>Escalate blocker</button>}
            <button type="button" className="secondary small" disabled={!canWrite || busy || task.pendingReview || task.status === 'BLOCKED'} onClick={() => void act(`/action-items/${task.id}/submit-review`, 'POST', { note: '' })}>
              {task.pendingReview ? 'Submitted' : 'Submit completed work'}
            </button>
          </div>}
        </div>)}</div>
      </>}
    </>}
  </section>;
}
