'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

type ClientRow = {
  id: string; name: string; tenureYears: number | null; relationshipIndex: number;
  activeProjects: number; releasedVersions: number; staffCount: number;
  profile: { contactName: string; email: string; phone: string; website: string } | null;
};
type Portfolio = { generatedAt: string; clients: ClientRow[]; totals: {
  clients: number; activeProjects: number; releasedVersions: number;
} };

export default function ExecutiveClientsPanel({ token, onOpenClient, onOpenProjects }: { token: string; onOpenClient: (organisationId: string) => void; onOpenProjects: (organisationId: string) => void }) {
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
  const rows = (data?.clients || []).filter(item => [item.name, item.profile?.contactName, item.profile?.email, item.profile?.phone].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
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
        <div className="stat-card"><div className="stat-top"><span>Released versions</span></div><strong>{data.totals.releasedVersions}</strong></div>
      </div>
      <section className="panel"><div className="panel-head"><div><h3>Client list</h3><p>Ranked by relationship points.</p></div>
        {data.clients.length > 5 && <input aria-label="Find client" placeholder="Find a client…" value={query} onChange={event => setQuery(event.target.value)} />}
      </div>
      <div className="table-wrap"><table><thead><tr><th>Client</th><th>Contact</th><th>Delivery</th><th>Points</th><th>Open</th></tr></thead><tbody>
        {rows.map(item => <tr key={item.id}>
          <td><b>{item.name}</b><small>{item.tenureYears === null ? 'Start date not recorded' : item.tenureYears + (item.tenureYears === 1 ? ' year together' : ' years together')}</small></td>
          <td>{item.profile?.contactName || 'No contact recorded'}{item.profile?.email && <small>{item.profile.email}</small>}{item.profile?.phone && <small>{item.profile.phone}</small>}</td>
          <td>{item.releasedVersions} released<small>{item.activeProjects} active · {item.staffCount} staff</small></td>
          <td>{item.relationshipIndex}</td>
          <td><div className="row-actions"><button className="secondary small" aria-label={`Open client record for ${item.name}`} onClick={() => onOpenClient(item.id)}>Client record</button>
            <button type="button" className="text-button" aria-label={`View projects for ${item.name}`} onClick={() => onOpenProjects(item.id)}>Delivery summary</button></div></td>
        </tr>)}
        {!rows.length && <tr><td colSpan={5}>{data.clients.length ? 'No clients match your search.' : 'No client organisations have been assigned to your executive account.'}</td></tr>}
      </tbody></table></div></section>
      <details className="panel"><summary>How relationship points work</summary><p className="muted">Five points per full recorded year and three per linked project. Points are for comparison, not automatic incentives.</p></details>
    </>}
  </section>;
}
