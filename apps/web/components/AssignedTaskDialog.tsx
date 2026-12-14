'use client';
import { SupportingMaterialsList } from './SupportingMaterials';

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
  blocker?: {state:'WAITING_FOR_MANAGER'|'READY_TO_RESUME'|'ASSIGNEE_BLOCKED';note:string|null}|null;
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
  const [busy, setBusy] = useState(false), [mode, setMode] = useState<'review' | 'blocker' | 'resolve' | null>(null);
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

  const waitingForManager = detail?.blocker?.state === 'WAITING_FOR_MANAGER';
  useEffect(() => {
    if (!waitingForManager || busy) return;
    const controller = new AbortController();
    let loading = false;
    const check = async () => {
      if (loading || document.visibilityState !== 'visible') return;
      loading = true;
      try {
        const next = await api<Detail>(path + '/assigned-detail', { signal: controller.signal }, organisationId, token);
        if (!controller.signal.aborted) {
          setDetail(next);
          if (next.blocker?.state !== 'WAITING_FOR_MANAGER') setNotice('');
        }
      } catch { /* Leave the last confirmed status visible. */ }
      finally { loading = false; }
    };
    const timer = window.setInterval(() => void check(), 12000);
    const onFocus = () => void check();
    window.addEventListener('focus', onFocus);
    return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener('focus', onFocus); };
  }, [path, organisationId, token, waitingForManager, busy]);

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
        if(suffix==='/escalate-blocker'){
          const request=body as {resolution:'MANAGER'|'ASSIGNEE';note:string};
          return {...current,status:'BLOCKED',blocker:{state:request.resolution==='MANAGER'?'WAITING_FOR_MANAGER':'ASSIGNEE_BLOCKED',note:request.note}};
        }
        return {...current,status:'IN_PROGRESS',needsResume:false,blocker:null};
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
  const readyToResume = detail?.blocker?.state === 'READY_TO_RESUME';
  return <dialog ref={dialog} className="studio-dialog studio-dialog-wide task-studio-dialog" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="stack">
      <header className="task-studio-header"><div className="task-studio-title">
        <p className="eyebrow"><Icon name="tasks"/> ASSIGNED WORK</p>
        <h2 id={heading}>{detail?.title || 'Assigned task'}</h2>
        {detail&&<div className="task-studio-meta">{waitingForManager?<span className="pill">Waiting for manager</span>:readyToResume?<span className="pill">Ready to resume</span>:<TaskStateBadge status={taskDisplayState(detail.status,detail.review?.status,detail.needsResume)}/>}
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
          {!detail.hasReviewer && !myCompletion && <p>A project manager must be assigned before you can request approval or ask them to clear a blocker.</p>}
          <div className="row-actions task-studio-actions">
            {!working && detail.status !== 'BLOCKED' && <button type="button" className="primary" disabled={busy}
              onClick={() => void update('', 'PATCH', { status: 'IN_PROGRESS' }, detail.needsResume ? 'Continue with the requested changes.' : 'Task is in progress.')}>
              {detail.needsResume ? 'Continue work' : 'Start work'}</button>}
            {detail.status === 'BLOCKED' && !waitingForManager && <button type="button" className="primary" disabled={busy} onClick={()=>{
              if(readyToResume)void update('/resolve-blocker','POST',{action:'RESUME'},'Work resumed.');
              else setMode('resolve');
            }}>{readyToResume?'Resume work':'Resolve and resume'}</button>}
            {(detail.hasReviewer||myCompletion) && working && <button type="button" className="primary" disabled={busy} onClick={() => setMode('review')}>{myCompletion?'Mark my work complete':'Submit for review'}</button>}
            {working&&<button type="button" className="secondary" disabled={busy} onClick={() => setMode('blocker')}>Report blocker</button>}
          </div>
        </>}
        {detail.status==='BLOCKED'&&<p className="alert" role="status">
          <strong>{waitingForManager?'Waiting for manager.':readyToResume?'Manager cleared the blocker.':'Task is blocked.'}</strong>{' '}
          {detail.blocker?.note || (waitingForManager?'Your project manager needs to respond before work can resume.':readyToResume?'You can resume the task now.':'Record a resolution before resuming work.')}
        </p>}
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
    <SupportingMaterialsList path={path+'/supporting-materials'} organisationId={organisationId} token={token}/>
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
            if (note.length < 3) { setError(mode === 'review' ? 'Tell your reviewer what you completed or changed.' : mode==='resolve'?'Describe the resolution.':'Describe what is blocking you.'); return; }
            if(mode==='resolve'){void update('/resolve-blocker','POST',{action:'RESUME',note},'Resolution recorded. Work resumed.');return;}
            if(mode==='blocker'){
              const resolution=data.get('resolution')==='MANAGER'?'MANAGER':'ASSIGNEE';
              void update('/escalate-blocker','POST',{note,resolution}, resolution==='MANAGER'?'Waiting for your project manager.':'Blocker recorded.');
              return;
            }
            void update(myCompletion ? '/complete-my-work' : '/submit-review', 'POST',
              { note, ...(evidenceUrl ? { evidenceUrl } : {}) },
              myCompletion ? 'Marked complete. Release sign-off is separate.' : 'Submitted to your project manager.',file);
          }}>
            {mode==='blocker'&&detail.hasReviewer&&<label>Who can unblock this?
              <select name="resolution" defaultValue="MANAGER" disabled={busy}><option value="MANAGER">I need my project manager</option><option value="ASSIGNEE">I can resolve it myself</option></select>
            </label>}
            <label>{mode === 'review' ? 'What did you complete or change?' : mode==='resolve'?'What resolved the blocker?':'What is blocking you?'}
              <textarea ref={firstField} name="note" rows={3} maxLength={2000} required minLength={3} disabled={busy}/></label>
            {mode === 'review' && <label>Attach evidence file (optional)<input name="file" type="file" accept=".pdf,.docx,.xlsx,.png,.jpg,.jpeg" disabled={busy}/><small>PDF, DOCX, XLSX, PNG or JPEG, up to 4 MB.</small></label>}
            {mode === 'review' && <label>Evidence link (optional)<input name="evidenceUrl" type="url" maxLength={1000} disabled={busy} placeholder="https://"/></label>}
            <div className="row-actions"><button className="primary" disabled={busy}>{busy ? 'Saving…' : mode==='blocker' ? 'Report blocker' : mode==='resolve'?'Resolve and resume':myCompletion ? 'Mark complete' : 'Send to project manager'}</button>
              <button type="button" className="secondary" onClick={() => setMode(null)} disabled={busy}>Cancel</button></div>
          </form>}
        </>}
      </>}
    </div>
  </dialog>;
}
