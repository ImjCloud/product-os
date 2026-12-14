'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { api, apiDownload, apiUpload, json } from '@/lib/api';
import { taskDisplayState } from '@/lib/task-display-state';
import TaskStateBadge from './TaskStateBadge';
import Icon from './Icon';

type VersionReview = {
  id: string; status: string; version: number; rationale: string | null; decisionNote: string | null; approverUserId?:string|null; createdAt: string; decidedAt: string | null; submittedDocument?:{fileName:string}|null;
};
type Detail = {
  id: string; title: string; status: string; description: string; dueAt: string | null; projectName: string; hasReviewer: boolean; managerOwnWork?:boolean; needsResume: boolean;
  requirement: { title: string; problem: string; userStory: string; acceptance: string } | null;
  review: { status: string; decisionNote: string | null } | null;
  taskVersion?: number; versionHistory?: VersionReview[]; assignedAt?:string|null;
};
const message = (error: unknown) => error instanceof Error ? error.message : 'The assigned task is unavailable.';
export default function AssignedTaskDialog({ taskId, organisationId, token, canWrite, onClose, onChanged }: {
  taskId: string; organisationId: string; token: string; canWrite: boolean; onClose: () => void; onChanged: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), heading = useId();
  const firstField = useRef<HTMLTextAreaElement>(null);
  const [detail, setDetail] = useState<Detail | null>(null), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [refreshWarning,setRefreshWarning] = useState(false);
  const [busy, setBusy] = useState(false), [mode, setMode] = useState<'review' | 'blocker' | null>(null);
  const path = '/action-items/' + encodeURIComponent(taskId);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    api<Detail>(path + '/assigned-detail', { signal: controller.signal }, organisationId, token)
      .then(value => { if (!controller.signal.aborted) setDetail(value); })
      .catch(cause => { if (!controller.signal.aborted) setError(message(cause)); });
    return () => controller.abort();
  }, [path, organisationId, token]);

  useEffect(()=>{ if(mode) firstField.current?.focus(); },[mode]);

  async function update(suffix: string, method: string, body: unknown, success: string, file?:File) {
    if (busy || !canWrite) return;
    setBusy(true); setError(''); setNotice('');
    try {
      if(file){
        const payload=new FormData();
        for(const [key,value] of Object.entries(body as Record<string,string>))payload.set(key,value);
        payload.set('file',file);
        await apiUpload(path+suffix,payload,organisationId,token);
      }else await api(path + suffix, json(method, body), organisationId, token);
      // Update immediately after the write succeeds; a failed follow-up read must not look like a failed save.
      setDetail(current=>{
        if(!current)return current;
        if(suffix==='/submit-review')return {...current,review:{status:'PENDING',decisionNote:null},needsResume:false};
        if(suffix==='/complete-my-work')return {...current,status:'DONE',needsResume:false};
        if(suffix==='/escalate-blocker')return {...current,status:'BLOCKED'};
        return {...current,status:'IN_PROGRESS',needsResume:false};
      });
      setNotice(success);setMode(null);setRefreshWarning(false);onChanged();
      try { setDetail(await api<Detail>(path + '/assigned-detail', {}, organisationId, token)); }
      catch { setRefreshWarning(true); }
    } catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }
  const myCompletion = !!detail?.managerOwnWork;
  const pending = detail?.review?.status === 'PENDING';
  const working = detail?.status === 'IN_PROGRESS' && !detail.needsResume;
  return <dialog ref={dialog} className="studio-dialog studio-dialog-wide task-studio-dialog" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="stack">
      <header className="task-studio-header"><div className="task-studio-title">
        <p className="eyebrow"><Icon name="tasks"/> ASSIGNED WORK</p>
        <h2 id={heading}>{detail?.title || 'Assigned task'}</h2>
        {detail&&<div className="task-studio-meta"><TaskStateBadge status={taskDisplayState(detail.status,detail.review?.status,detail.needsResume)}/>
          <span>{detail.projectName}{detail.taskVersion ? ' · Version ' + detail.taskVersion : ''}</span>
          {detail.dueAt&&<span>Due {new Date(detail.dueAt).toLocaleDateString(undefined,{timeZone:'UTC'})}</span>}
        </div>}
      </div><button className="secondary" type="button" disabled={busy} onClick={onClose}>Close task</button></header>
      {error && <p role="alert" className="alert error">{error}</p>}
      {notice && <p role="status" className="task-studio-success"><Icon name="check"/>{notice}</p>}
      {refreshWarning && <p className="muted small-text">Saved successfully. Reopen this task for the latest history.</p>}
      {!detail && !error && <p role="status">Loading your task…</p>}
      {detail && <>
        {canWrite && detail.status !== 'DONE' && !pending && <>
          {!detail.hasReviewer && !myCompletion && <p>A project manager must be assigned before you can request approval or report a blocker.</p>}
          <div className="row-actions task-studio-actions">
            {!working && <button type="button" className="primary" disabled={busy}
              onClick={() => void update('', 'PATCH', { status: 'IN_PROGRESS' }, detail.needsResume ? 'Continue with the requested changes.' : 'Task is in progress.')}>
              {detail.status === 'BLOCKED' ? 'Resume work' : detail.needsResume ? 'Continue work' : 'Start work'}</button>}
            {(detail.hasReviewer||myCompletion) && working && <>
              <button type="button" className="primary" disabled={busy} onClick={() => setMode('review')}>{myCompletion?'Mark my work complete':'Submit for review'}</button>
              {detail.hasReviewer&&<button type="button" className="secondary" disabled={busy} onClick={() => setMode('blocker')}>Report blocker</button>}
            </>}
          </div>
        </>}
        {detail.assignedAt&&<p><strong>Assigned:</strong> {new Date(detail.assignedAt).toLocaleString()}</p>}
        {detail.review?.status === 'REJECTED' && detail.review.decisionNote && <p className="alert"><strong>Returned for changes:</strong> {detail.review.decisionNote}</p>}
        <section className="task-studio-section">
          <h3>Task instructions</h3>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{detail.description || 'No extra instructions were added.'}</p>
        </section>
        <section className="task-studio-section">
          <h3>Linked requirement</h3>
          {detail.requirement ? <>
            <h4>{detail.requirement.title}</h4>
            {([['Background', detail.requirement.problem], ['User story', detail.requirement.userStory], ['Acceptance criteria', detail.requirement.acceptance]] as const)
              .filter(([, value]) => Boolean(value)).map(([name, value]) => <div key={name}><b>{name}</b>
                <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{value}</p></div>)}
          </> : <p>This is a standalone task. Follow the instructions above.</p>}
        </section>
        {!!detail.versionHistory?.length && <details className="task-studio-section">
          <summary>Task version history</summary>
          <ol className="stack">
            {detail.versionHistory.map(review => { const own=review.approverUserId===null&&review.decisionNote==='Completed by the project manager'; return <li key={review.id}>
              <strong>Version {review.version} · {own ? 'Completed by project manager' : review.status === 'REJECTED' ? 'Returned' : review.status === 'APPROVED' ? 'Approved' : 'Awaiting review'}</strong>
              <p>{own ? 'Completed' : 'Submitted'} {new Date(review.createdAt).toLocaleString()}{!own&&review.decidedAt? ' · Reviewed '+new Date(review.decidedAt).toLocaleString():''}</p>
              {review.submittedDocument&&<p><button type="button" className="text-button" onClick={()=>void apiDownload(path+'/submission-file/'+review.id,organisationId,token,review.submittedDocument!.fileName).catch(()=>setError('Could not download this submission file.'))}>Download {review.submittedDocument.fileName}</button></p>}{review.rationale && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{review.rationale}</p>}
              {!own&&review.decisionNote && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><strong>Manager’s note:</strong> {review.decisionNote}</p>}
            </li>})}
          </ol>
        </details>}
        {canWrite && detail.status !== 'DONE' && !pending && <>
          {mode && <form key={mode} className="stack task-studio-section task-studio-form" onSubmit={event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const note = String(data.get('note') || '').trim(), evidenceUrl = String(data.get('evidenceUrl') || '').trim();
            const picked = data.get('file');
            const file = mode==='review'&&picked instanceof File&&picked.name ? picked : undefined;
            if(file && (!file.size || file.size>4*1024*1024)){setError('Choose one supported file up to 4 MB.');return;}
            if (note.length < 3) { setError(mode === 'review' ? 'Tell your reviewer what you completed or changed.' : 'Describe what is blocking you.'); return; }
            void update(mode === 'review' ? (myCompletion ? '/complete-my-work' : '/submit-review') : '/escalate-blocker', 'POST',
              { note, ...(mode === 'review' && evidenceUrl ? { evidenceUrl } : {}) },
              mode === 'review' ? (myCompletion ? 'Marked complete. Release sign-off is separate.' : 'Submitted to your project manager.') : 'Blocker sent to your project manager.',file);
          }}>
            <label>{mode === 'review' ? 'What did you complete or change?' : 'What is blocking you?'}
              <textarea ref={firstField} name="note" rows={3} maxLength={2000} required minLength={3} disabled={busy}/></label>
            {mode === 'review' && <label>Attach evidence file (optional)<input name="file" type="file" accept=".pdf,.docx,.xlsx,.png,.jpg,.jpeg" disabled={busy}/><small>PDF, DOCX, XLSX, PNG or JPEG, up to 4 MB.</small></label>}
            {mode === 'review' && <label>Evidence link (optional)<input name="evidenceUrl" type="url" maxLength={1000} disabled={busy} placeholder="https://"/></label>}
            <div className="row-actions"><button className="primary" disabled={busy}>{busy ? 'Saving…' : mode==='blocker' ? 'Send to project manager' : myCompletion ? 'Mark complete' : 'Send to project manager'}</button>
              <button type="button" className="secondary" onClick={() => setMode(null)} disabled={busy}>Cancel</button></div>
          </form>}
        </>}
      </>}
    </div>
  </dialog>;
}
