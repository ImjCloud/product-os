'use client';
import { useEffect, useState } from 'react';
import { api, json } from '@/lib/api';

type AssignedTask = { id: string; title: string; status: string; pendingReview: boolean };
type PendingReview = { id: string; targetId: string; title: string; requesterUserId: string; createdAt: string };
type ReviewList = { enabled: boolean; manager?: boolean; assigned: AssignedTask[]; pending: PendingReview[] };

export default function TaskReviewPanel({
  productId, organisationId, token, canWrite, recordRevision, onChanged,
}: { productId: string; organisationId: string; token: string; canWrite: boolean; recordRevision: number; onChanged: () => Promise<void> }) {
  const [data, setData] = useState<ReviewList | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [note, setNote] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setData(null); setError(''); setNotice(''); setReviewing(null); setNote('');
    api<ReviewList>(`/products/${productId}/task-reviews`, { signal: controller.signal }, organisationId, token)
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load task reviews.'); });
    return () => controller.abort();
  }, [productId, organisationId, token, revision, recordRevision]);

  async function act(path: string, method: 'POST' | 'PATCH', payload: unknown) {
    if (!canWrite || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await api(path, json(method, payload), organisationId, token);
      setReviewing(null); setNote('');
      setRevision(value => value + 1);
      setNotice(method === 'POST' ? 'Completion submitted to your project manager.' : 'Review decision saved.');
      try { await onChanged(); } catch { setError('Review saved. Refresh Tasks to see the latest task status.'); }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save task review.');
    } finally { setBusy(false); }
  }

  if (!data?.enabled && !error) return null;
  const assigned = data?.assigned || [];
  const pending = data?.pending || [];
  if (data && !data.manager && !assigned.length && !pending.length) return null;

  return <section className="panel">
    <div className="panel-head"><div><h3>Task completion review</h3><p>Assigned staff submit work; the project manager approves closure or returns it for changes.</p></div></div>
    {error && <p role="alert" className="alert error">{error}</p>}
    {notice && <p role="status" className="alert success">{notice}</p>}
    {!data ? <p className="muted">Loading task review…</p> : <>
      {data.manager ? <>
        <p className="muted small-text">{pending.length ? `${pending.length} task(s) awaiting your decision.` : 'No task completion is awaiting review.'}</p>
        <div className="compact-list">{pending.map(review => <div className="compact-item" key={review.id}>
          <div className="work-item-copy"><b>{review.title}</b><small>Completion submitted for review</small>
            {reviewing === review.targetId && <label>Review note<textarea value={note} minLength={3} maxLength={3000} required onChange={event => setNote(event.target.value)} placeholder="Approval confirmation or changes required" /></label>}
          </div>
          <div className="row-actions">
            {reviewing !== review.targetId
              ? <button type="button" className="secondary small" onClick={() => { setReviewing(review.targetId); setNote(''); }}>Review</button>
              : <><button type="button" className="primary small" disabled={!canWrite || busy || note.trim().length < 3} onClick={() => void act(`/action-items/${review.targetId}/review`, 'PATCH', { decision: 'APPROVED', note })}>Approve</button>
                <button type="button" className="secondary small" disabled={!canWrite || busy || note.trim().length < 3} onClick={() => void act(`/action-items/${review.targetId}/review`, 'PATCH', { decision: 'RETURNED', note })}>Return</button>
                <button type="button" className="text-button" disabled={busy} onClick={() => setReviewing(null)}>Cancel</button></>}
          </div>
        </div>)}</div>
      </> : <>
        <div className="compact-list">{assigned.filter(task => task.status !== 'DONE').map(task => <div key={task.id} className="compact-item">
          <div className="work-item-copy"><b>{task.title}</b><small>{task.pendingReview ? 'Awaiting project manager review' : task.status.replaceAll('_', ' ').toLowerCase()}</small></div>
          <button type="button" className="secondary small" disabled={!canWrite || busy || task.pendingReview} onClick={() => void act(`/action-items/${task.id}/submit-review`, 'POST', { note: '' })}>
            {task.pendingReview ? 'Submitted' : 'Submit completed work'}
          </button>
        </div>)}</div>
      </>}
    </>}
  </section>;
}
