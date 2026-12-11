'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

type Summary = {
  generatedAt: string;
  totals: { projects: number; activeProjects: number; archivedProjects: number; openTasks: number; markedDone: number };
  projects: { id: string; name: string; archivedAt: string | null; taskCounts: { open: number; done: number } }[];
};

export default function ExecutiveOverviewPanel({ organisationId, token }: { organisationId: string; token: string }) {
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
        <div className="table-wrap"><table><thead><tr><th>Project</th><th>State</th><th>Open tasks</th><th>Marked done</th></tr></thead><tbody>
          {summary.projects.map(item => <tr key={item.id}><td><b>{item.name}</b></td><td>{item.archivedAt ? 'Archived' : 'Active'}</td><td>{item.taskCounts.open}</td><td>{item.taskCounts.done}</td></tr>)}
          {!summary.projects.length && <tr><td colSpan={4}>No projects recorded yet.</td></tr>}
        </tbody></table></div>
      </section>
      <p className="muted small-text">“Marked done” is a task status, not project-manager approval. Client CRM profiles and scoring are not yet included in this view.</p>
    </>}
  </section>;
}
