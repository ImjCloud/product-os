'use client';
import { useEffect, useRef } from 'react';
import TaskReviewContext from './TaskReviewContext';
export default function ManagerTaskDialog({taskId,organisationId,token,onClose,onChanged}:{taskId:string;organisationId:string;token:string;onClose:()=>void;onChanged?:()=>void}){
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const dialog=ref.current;dialog?.showModal();return()=>dialog?.close()},[]);
 return <dialog className="studio-dialog studio-dialog-wide" ref={ref} aria-labelledby="manager-task-title" onCancel={event=>{event.preventDefault();onClose()}}>
  <div className="stack"><div className="panel-head"><h2 id="manager-task-title">Task details</h2><button type="button" className="secondary" onClick={onClose}>Close</button></div>
  <TaskReviewContext taskId={taskId} organisationId={organisationId} token={token} onChanged={onChanged}/></div>
 </dialog>;
}
