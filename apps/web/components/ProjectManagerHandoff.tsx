'use client';

import { useEffect, useState } from 'react';
import { api, json } from '@/lib/api';

type Manager = { id: string; name?: string | null; email: string };
type Assignment = { projectId: string; projectManagerId: string | null; manager: Manager | null };
type Candidate = { userId: string; user: Manager };

export default function ProjectManagerHandoff({
  projectId, organisationId, token, canAssign, onAssigned, confirmChange = false,
}: { projectId: string; organisationId: string; token: string; canAssign: boolean; confirmChange?: boolean; onAssigned?: (managerId: string | null) => void }) {
  const [assignment, setAssignment] = useState<Assignment | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [selection, setSelection] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setAssignment(null); setCandidates([]); setSelection(''); setError(''); setNotice(''); setLoading(true);
    Promise.all([
      api<Assignment>(`/products/${projectId}/project-manager`, { signal: controller.signal }, organisationId, token),
      canAssign
        ? api<Candidate[]>(`/organisations/${organisationId}/members/project-managers`, { signal: controller.signal }, organisationId, token)
        : Promise.resolve([]),
    ]).then(([assigned, eligible]) => {
      if (controller.signal.aborted) return;
      setAssignment(assigned); setCandidates(eligible); setSelection(assigned.projectManagerId || '');
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load project ownership.');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [projectId, organisationId, token, canAssign]);

  async function assign() {
    if (!canAssign || !selection || saving || selection === assignment?.projectManagerId) return;
    const candidate = candidates.find(item => item.userId === selection);
    if (confirmChange && (!candidate || !window.confirm(`Assign ${candidate.user.name || candidate.user.email} as project manager? Any pending task reviews will move to them. Staff task assignments will stay unchanged.`))) return;
    setSaving(true); setError(''); setNotice('');
    try {
      const next = await api<Assignment>(
        `/products/${projectId}/project-manager`, json('PATCH', { projectManagerId: selection, ...(confirmChange ? { expectedProjectManagerId: assignment?.projectManagerId ?? null } : {}) }), organisationId, token,
      );
      setAssignment(next); onAssigned?.(next.projectManagerId); setNotice('Project manager assigned and notified.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not assign the project manager.');
    } finally { setSaving(false); }
  }

  return <section className="panel" id="project-ownership" tabIndex={-1}>
    <div className="panel-head"><div><h3>Project ownership</h3><p>The designated project manager coordinates this project's delivery.</p></div></div>
    {error && <p className="alert error" role="alert">{error}</p>}
    {notice && <p className="alert success" role="status">{notice}</p>}
    {loading ? <p role="status" className="muted">Loading project owner…</p> : <>
      <p><b>Project manager:</b> {assignment?.manager ? (assignment.manager.name || assignment.manager.email) : assignment?.projectManagerId ? 'Assigned member is no longer a designated project manager' : 'Not assigned'}</p>
      {canAssign && <div className="row-actions">
        <label>Assign project manager
          <select aria-label="Assign project manager" value={selection} disabled={saving} onChange={event => setSelection(event.target.value)}>
            <option value="">Choose a project manager</option>
            {candidates.map(candidate => <option value={candidate.userId} key={candidate.userId}>{candidate.user.name || candidate.user.email}</option>)}
          </select>
        </label>
        <button className="secondary" type="button" disabled={saving || !selection || selection === assignment?.projectManagerId} onClick={assign}>{confirmChange ? (assignment?.projectManagerId ? 'Change project manager' : 'Assign project manager') : 'Assign'}</button>
      </div>}
      {canAssign && !candidates.length && !error && <p className="muted small-text">No eligible project managers yet. Ask your role administrator to check the person’s Project Manager job function. If they have read-only access, ask an organisation owner or admin to grant edit access.</p>}
    </>}
  </section>;
}
