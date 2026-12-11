'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

type ClientRow = {
  id: string; name: string; tenureYears: number | null; relationshipIndex: number;
  projects: number; activeProjects: number; archivedProjects: number;
  tasks: { open: number; done: number };
  profile: { contactName: string; email: string; phone: string; website: string } | null;
};
type Portfolio = { generatedAt: string; clients: ClientRow[]; totals: {
  clients: number; projects: number; activeProjects: number; archivedProjects: number; openTasks: number; markedDone: number;
} };

export default function ExecutiveClientsPanel({ token, onOpenClient }: { token: string; onOpenClient: (organisationId: string) => void }) {
  const [data, setData] = useState<Portfolio | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData(null); setError('');
    api<Portfolio>('/executive/clients', { signal: controller.signal }, undefined, token)
      .then(next => { if (!controller.signal.aborted) setData(next); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load clients.'); });
    return () => controller.abort();
  }, [token, revision]);
  const rows = (data?.clients || []).filter(item => (item.name + ' ' + (item.profile?.contactName || '')).toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="workspace-section">
    <div className="toolbar"><div><div className="eyebrow">EXECUTIVE / CLIENT RELATIONSHIPS</div><h2>Clients</h2><p>Client relationships and project history across your authorised organisations.</p></div>
      <button className="secondary" type="button" onClick={() => setRevision(current => current + 1)}>Refresh</button>
    </div>
    {error && <p className="alert error" role="alert">{error}</p>}
    {!error && !data && <p className="panel" role="status">Loading clients…</p>}
    {data && <>
      <div className="stats-grid">
        <div className="stat-card"><div className="stat-top"><span>Clients</span></div><strong>{data.totals.clients}</strong></div>
        <div className="stat-card"><div className="stat-top"><span>Active projects</span></div><strong>{data.totals.activeProjects}</strong></div>
        <div className="stat-card"><div className="stat-top"><span>Archived projects</span></div><strong>{data.totals.archivedProjects}</strong></div>
      </div>
      <section className="panel"><div className="panel-head"><div><h3>Client list</h3><p>Ranked using a simple relationship index, not a commercial valuation.</p></div>
        {data.clients.length > 5 && <input aria-label="Find client" placeholder="Find a client…" value={query} onChange={event => setQuery(event.target.value)} />}
      </div>
      <div className="table-wrap"><table><thead><tr><th>Client</th><th>Relationship</th><th>Projects</th><th>Tasks open / done</th><th>Index</th><th></th></tr></thead><tbody>
        {rows.map(item => <tr key={item.id}>
          <td><b>{item.name}</b><small>{item.profile?.contactName || 'No contact recorded'}{item.profile?.email ? ' · ' + item.profile.email : ''}</small></td>
          <td>{item.tenureYears === null ? 'Not recorded' : item.tenureYears + ' years'}</td>
          <td>{item.projects} total · {item.activeProjects} active</td>
          <td>{item.tasks.open} / {item.tasks.done}</td>
          <td>{item.relationshipIndex}/100</td>
          <td><button className="secondary small" onClick={() => onOpenClient(item.id)}>Open record</button></td>
        </tr>)}
        {!rows.length && <tr><td colSpan={6}>{data.clients.length ? 'No clients match your search.' : 'No client organisations have been assigned to your executive account.'}</td></tr>}
      </tbody></table></div></section>
      <p className="muted small-text">Relationship index = 5 points for each full recorded year + 3 points per project, capped at 100. It is a starting indicator, not an automatic discount or incentive decision. Archived projects are not automatically treated as completed. Task counts include shared work and your own private tasks only.</p>
    </>}
  </section>;
}
