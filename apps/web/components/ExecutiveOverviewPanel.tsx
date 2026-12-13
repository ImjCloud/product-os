'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

type Summary = {
  generatedAt: string;
  totals: { projects: number; activeProjects: number; archivedProjects: number; openTasks: number; markedDone: number };
  team: { members: number; staff: number; projectManagers: number; businessAnalysts: number };
  blockers: { id: string; title: string; product: { name: string }; requirementTitle: string | null; assignee: { name: string|null; email: string }|null }[];
  projects: { id: string; name: string; archivedAt: string | null; projectManager: string | null; releasedVersions: number; taskCounts: { open: number; done: number; blocked: number } }[];
};

export default function ExecutiveOverviewPanel({ organisationId, token, onOpenDocuments, onOpenConversation, onOpenTeam }: { organisationId: string; token: string; onOpenDocuments: (id: string, name: string, archived: boolean) => void; onOpenConversation: (id: string, name: string) => void; onOpenTeam: (id: string, name: string, archived: boolean) => void }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setSummary(null); setError('');
    api<Summary>(`/organisations/${organisationId}/executive/summary`, { signal: controller.signal }, organisationId, token)
      .then(data => { if (!controller.signal.aborted) setSummary(data); })
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load the executive summary.'); });
    return () => controller.abort();
  }, [organisationId, token, revision]);
  return <section className="workspace-section">
    <div className="toolbar"><div><div className="eyebrow">EXECUTIVE / DELIVERY</div><h2>Executive overview</h2><p>At-a-glance progress for projects in this organisation.</p></div>
      <button type="button" className="secondary" onClick={() => setRevision(value => value + 1)}>Refresh</button>
    </div>
    {error && <p className="alert error" role="alert">{error}</p>}
    {!error && !summary && <p className="panel" role="status">Loading executive overview…</p>}
    {summary && <>
      <div className="stats-grid">
        <div className="stat-card"><div className="stat-top"><span>Active projects</span></div><strong>{summary.totals.activeProjects}</strong></div>
        <div className="stat-card"><div className="stat-top"><span>Open tasks</span></div><strong>{summary.totals.openTasks}</strong></div>
        <div className="stat-card"><div className="stat-top"><span>Marked done</span></div><strong>{summary.totals.markedDone}</strong></div>
      </div>
      <section className="panel"><div className="panel-head"><div><h3>Project delivery</h3><p>Task counts exclude other members' private work.</p></div></div>
        <div className="table-wrap"><table><thead><tr><th>Project</th><th>State</th><th>Open tasks</th><th>Marked done</th><th>Released versions</th><th>Records</th></tr></thead><tbody>
          {summary.projects.map(item => <tr key={item.id}><td><b>{item.name}</b><small>{item.projectManager || 'No project manager'}</small></td><td>{item.archivedAt ? 'Archived' : 'Active'}</td><td>{item.taskCounts.open}{item.taskCounts.blocked>0&&<small>{item.taskCounts.blocked} blocked</small>}</td><td>{item.taskCounts.done}</td><td>{item.releasedVersions}</td><td><div className="row-actions"><button type="button" className="text-button" aria-label={`Project team for ${item.name}`} onClick={() => onOpenTeam(item.id, item.name, !!item.archivedAt)}>Project team</button><button type="button" className="text-button" aria-label={`Documents for ${item.name}`} onClick={() => onOpenDocuments(item.id, item.name, !!item.archivedAt)}>Documents</button>{!item.archivedAt && <button type="button" className="text-button" aria-label={`Team conversations for ${item.name}`} onClick={() => onOpenConversation(item.id, item.name)}>Group conversations</button>}</div></td></tr>)}
          {!summary.projects.length && <tr><td colSpan={6}>No projects recorded yet.</td></tr>}
        </tbody></table></div>
      </section>
      <details className="panel">
        <summary>Team snapshot · {summary.team.staff} staff</summary>
        <dl className="executive-team" aria-label="Workspace membership counts">
          <div><dt>Workspace members</dt><dd>{summary.team.members}</dd></div>
          <div><dt>Staff</dt><dd>{summary.team.staff}</dd></div>
          <div><dt>Project managers</dt><dd>{summary.team.projectManagers}</dd></div>
          <div><dt>Business analysts</dt><dd>{summary.team.businessAnalysts}</dd></div>
        </dl>
        <p className="muted small-text">Counts reflect this workspace and the job functions recorded here, not company-wide headcount.</p>
      </details>
      {summary.blockers.length > 0 && <details className="panel">
        <summary>Recent shared blockers</summary>
        <div className="compact-list">{summary.blockers.map(task => <div className="compact-item" key={task.id}>
          <div className="work-item-copy"><b>{task.title}</b>
            <small>{task.product.name} · {task.assignee?.name || task.assignee?.email || 'Unassigned'}</small>
            {task.requirementTitle && <small>Requirement: {task.requirementTitle}</small>}
          </div>
        </div>)}</div>
      </details>}
      <p className="muted small-text">“Marked done” is a task status, not project-manager approval. Released versions count shipped releases, not closed projects.</p>
    </>}
  </section>;
}
