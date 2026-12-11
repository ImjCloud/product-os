'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

type PortfolioRow = { id: string; name: string; description?: string | null; counts: {
  initiatives: number; actionsOpen: number; actionsDone: number; actionsOverdue: number; risksOpen: number;
  issuesOpen: number; decisionsPending: number; dependenciesOpen: number; changesPending: number;
}};
type AttentionItem = { id: string; productId: string; productName: string; title: string; status: string;
  label: string; target: 'Action items' | 'Analysis registers';
  registerKind?: 'risks' | 'issues' | 'decisions' | 'dependencies' | 'change-requests'; kind: string };
type PortfolioData = { generatedAt: string; totals: Record<string, number>; products: PortfolioRow[]; attentionItems: AttentionItem[] };
const signals: [string, string][] = [
  ['Active initiatives', 'initiatives'], ['Open risks', 'risksOpen'], ['Open issues', 'issuesOpen'],
  ['Pending decisions', 'decisionsPending'], ['Dependencies', 'dependenciesOpen'], ['Pending changes', 'changesPending'],
];

export default function PortfolioOverviewPanel({ organisationId, token, canWrite, onCreateProject, onOpenProduct, onOpenTasks, onOpenRecord }: {
  organisationId: string; token: string; canWrite: boolean; onCreateProject: () => void;
  onOpenProduct: (id: string) => void; onOpenTasks: (id: string) => void; onOpenRecord: (item: AttentionItem) => void;
}) {
  const scope = organisationId + ':' + token;
  const [snapshot, setSnapshot] = useState<{ scope: string; data?: PortfolioData; error?: string }>();
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState('');
  const data = snapshot?.scope === scope ? snapshot.data : undefined;
  const error = snapshot?.scope === scope ? snapshot.error : undefined;
  const loading = !data && !error;
  const rows = (data?.products || []).filter(item => item.name.toLowerCase().includes(query.trim().toLowerCase()));
  const attention = data?.attentionItems || [];

  useEffect(() => { setQuery(''); }, [scope]);
  useEffect(() => {
    const controller = new AbortController();
    api<PortfolioData>(`/organisations/${organisationId}/portfolio-overview`, { signal: controller.signal }, organisationId, token)
      .then(data => { if (!controller.signal.aborted) setSnapshot({ scope, data }); })
      .catch(cause => {
        if (!controller.signal.aborted) setSnapshot(current => ({
          scope,
          data: current?.scope === scope ? current.data : undefined,
          error: cause instanceof Error ? cause.message : 'Unable to load projects.',
        }));
      });
    return () => controller.abort();
  }, [scope, organisationId, token, retry]);

  function Attention({ items }: { items: AttentionItem[] }) {
    return <div className="compact-list">{items.map(item =>
      <button type="button" className="compact-item portfolio-attention-item" key={item.kind + ':' + item.id} onClick={() => onOpenRecord(item)}>
        <span className={`priority-dot ${item.kind === 'action' || item.kind === 'issue' ? 'urgent' : ''}`}/>
        <span className="portfolio-attention-copy"><b>{item.title}</b><small>{item.label} · {item.productName}</small></span>
        <span aria-hidden="true">→</span>
      </button>
    )}</div>;
  }

  return <section className="workspace-section">
    <div className="toolbar"><div>
      <div className="eyebrow">ORGANISATION / PROJECTS</div>
      <h2>All projects</h2>
      <p>Find a project, open its work or see what needs attention.</p>
    </div><div className="row-actions">
      {canWrite && <button type="button" className="primary" onClick={onCreateProject}>New project</button>}
      <button type="button" className="secondary" onClick={() => setRetry(value => value + 1)} disabled={loading}>Refresh</button>
    </div></div>
    {error && <div className="alert error" role="alert">{error}</div>}
    {loading ? <p className="panel" role="status">Loading projects…</p> : data && <>
      <div className="stats-grid">
        <div className="stat-card"><div className="stat-top"><span>Active projects</span></div><strong>{data.totals.products || 0}</strong></div>
        <div className="stat-card"><div className="stat-top"><span>Open tasks</span></div><strong>{data.totals.actionsOpen || 0}</strong></div>
        <div className="stat-card"><div className="stat-top"><span>Marked done</span></div><strong>{data.totals.actionsDone || 0}</strong></div>
      </div>
      <section className="panel">
        <div className="panel-head"><div><h3>Projects</h3><p>Each project holds its own requirements, tasks and releases.</p></div>
          {data.products.length > 5 && <input aria-label="Find project" placeholder="Find a project…" value={query} onChange={event => setQuery(event.target.value)} />}
        </div>
        <div className="table-wrap"><table><thead><tr><th>Project</th><th>Open tasks</th><th>Marked done</th><th>Overdue</th><th>Open</th></tr></thead><tbody>
          {rows.map(item => <tr key={item.id}>
            <td><b>{item.name}</b>{item.description && <small>{item.description}</small>}</td>
            <td>{item.counts.actionsOpen ? <button type="button" className="text-button" aria-label={`View ${item.counts.actionsOpen} open tasks in ${item.name}`} onClick={() => onOpenTasks(item.id)}>{item.counts.actionsOpen}</button> : '0'}</td>
            <td>{item.counts.actionsDone || 0}</td>
            <td>{item.counts.actionsOverdue ? <button type="button" className="text-button" aria-label={`Open tasks in ${item.name}, including ${item.counts.actionsOverdue} overdue`} onClick={() => onOpenTasks(item.id)}><span className="pill red">{item.counts.actionsOverdue}</span></button> : '0'}</td>
            <td><button type="button" className="secondary small" onClick={() => onOpenProduct(item.id)}>Open project</button></td>
          </tr>)}
          {!rows.length && <tr><td colSpan={5}><p className="empty-line">{data.products.length ? 'No projects match your search.' : 'No projects yet. Create your first project to begin.'}</p></td></tr>}
        </tbody></table></div>
      </section>
      {!!attention.length && <section className="panel">
        <div className="panel-head"><div><h3>Needs attention</h3><p>Open the linked item in its project.</p></div><span className="pill">{attention.length}</span></div>
        <Attention items={attention.slice(0, 5)} />
        {attention.length > 5 && <details><summary>Show {attention.length - 5} more items</summary><Attention items={attention.slice(5)} /></details>}
      </section>}
      <details className="panel project-more">
        <summary>More portfolio details</summary>
        <p className="muted small-text">Marked done is the task status, not a project-manager sign-off. Formal task review is a separate workflow.</p>
        <div className="stats-grid">{signals.map(([name, key]) => <div className="stat-card" key={key}>
          <div className="stat-top"><span>{name}</span></div><strong>{data.totals[key] || 0}</strong>
        </div>)}</div>
        <div className="table-wrap"><table><thead><tr>
          <th>Project</th><th>Initiatives</th><th>Risks</th><th>Issues</th><th>Decisions</th><th>Dependencies</th><th>Changes</th>
        </tr></thead><tbody>{rows.map(item => <tr key={item.id}>
          <td>{item.name}</td><td>{item.counts.initiatives}</td><td>{item.counts.risksOpen}</td>
          <td>{item.counts.issuesOpen}</td><td>{item.counts.decisionsPending}</td>
          <td>{item.counts.dependenciesOpen}</td><td>{item.counts.changesPending}</td>
        </tr>)}</tbody></table></div>
        <p className="muted small-text">Based on current records, not an automated health score. Updated {new Date(data.generatedAt).toLocaleString()}.</p>
      </details>
    </>}
  </section>;
}
