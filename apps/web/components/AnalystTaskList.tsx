'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import TaskStateBadge from './TaskStateBadge';
import TaskReviewContext from './TaskReviewContext';

type Task = { id:string; title:string; status:string; assignee:string|null; assignedAt:string|null; dueAt:string|null;
  requirement:{id:string;title:string}|null; dependency:{id:string;title:string}|null };
const groups = [['TODO','Pending'],['IN_PROGRESS','In progress'],['BLOCKED','Blocked'],['IN_REVIEW','Under review'],['DONE','Completed']] as const;
const date = (value:string) => new Date(value).toLocaleDateString();

export default function AnalystTaskList({ productId, organisationId, token, revision, focusTask, onOpenRequirement, onOpenFeedback }: {
  productId:string; organisationId:string; token:string; revision:number; focusTask?:string;
  onOpenRequirement:(id:string)=>void; onOpenFeedback:(id:string)=>void;
}) {
  const [rows,setRows] = useState<Task[]|null>(null);
  const [error,setError] = useState('');
  const [selected,setSelected] = useState<string|null>(null);
  const [filter,setFilter] = useState('');
  const [status,setStatus] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const controller=new AbortController();
    setError('');
    api<Task[]>(`/products/${productId}/analyst-tasks`,{signal:controller.signal},organisationId,token)
      .then(value=>{if(!controller.signal.aborted)setRows(value);})
      .catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Could not load project tasks.');});
    return ()=>controller.abort();
  },[productId,organisationId,token,revision]);
  const targetVisible=!!(focusTask&&rows?.some(row=>row.id===focusTask));
  useEffect(()=>{if(targetVisible&&focusTask)setSelected(focusTask);},[targetVisible,focusTask]);
  useEffect(()=>{if(!selected)return;const modal=dialog.current;modal?.showModal();return ()=>modal?.close();},[selected]);
  const visible = rows?.filter(row => (!status||row.status===status)&&[row.title,row.assignee,row.requirement?.title].some(v=>v?.toLowerCase().includes(filter.trim().toLowerCase()))) || [];
  return <div className="stack">
    <header className="toolbar"><div><p className="eyebrow">BUSINESS ANALYST / DELIVERY TRACKING</p><h2>Project tasks</h2><p>See who is doing what. The project manager assigns and reviews delivery tasks.</p></div></header>
    {error&&<p className="alert error" role="alert">{error}</p>}
    {!error&&!rows&&<p role="status">Loading shared project tasks…</p>}
    {rows&&<>
      <div className="row-actions analyst-task-filters" aria-label="Filter by task status">
        <button type="button" className={!status?'primary':'secondary'} aria-pressed={!status} onClick={()=>setStatus('')}>All · {rows.length}</button>
        {groups.map(([key,label])=><button type="button" className={status===key?'primary':'secondary'} aria-pressed={status===key} key={key} onClick={()=>setStatus(key)}>{label} · {rows.filter(row=>row.status===key).length}</button>)}
      </div>
      <label>Find a task<input type="search" value={filter} onChange={e=>setFilter(e.target.value)} placeholder="Search tasks, owners, or requirements" /></label>
      {!visible.length&&<p className="panel empty-line">No shared tasks match this view.</p>}
      {groups.map(([key,label])=>{
        const tasks=visible.filter(task=>task.status===key); if(!tasks.length)return null;
        return <section className="panel analyst-stage" key={key}><header><h3>{label}</h3><TaskStateBadge status={key}/></header><div className="compact-list">
          {tasks.map(task=><button type="button" className="compact-item linked-task analyst-task-row" key={task.id} onClick={()=>setSelected(task.id)}>
            <span><b>{task.title}</b><small>{task.requirement?.title||'Standalone task'}</small>{task.dependency&&<small>Depends on: {task.dependency.title}</small>}</span>
            <span><b>{task.assignee||'Unassigned'}</b><small>{task.assignedAt?`Assigned ${date(task.assignedAt)}`:task.assignee?'Assignment date not recorded':'Not assigned'}{task.dueAt?` · Due ${date(task.dueAt)}`:''}</small></span>
            <span aria-hidden="true">→</span>
          </button>)}
        </div></section>;
      })}
    </>}
    {selected&&<dialog ref={dialog} className="studio-dialog studio-dialog-wide task-studio-dialog" aria-label="Task details" onCancel={e=>{e.preventDefault();setSelected(null);}}>
      <div className="stack"><div className="task-studio-header"><div><p className="eyebrow">PROJECT TASK</p><span className="pill">Read only</span></div><button type="button" className="secondary" onClick={()=>setSelected(null)}>Close task</button></div>
        <TaskReviewContext key={selected} taskId={selected} organisationId={organisationId} token={token}
          onOpenFeedback={id=>{setSelected(null);onOpenFeedback(id);}}/>
        {rows?.find(row=>row.id===selected)?.requirement&&<button type="button" className="text-button" onClick={()=>{
          const id=rows.find(row=>row.id===selected)?.requirement?.id;if(id){setSelected(null);onOpenRequirement(id);}
        }}>Open linked requirement</button>}
      </div>
    </dialog>}
  </div>;
}
