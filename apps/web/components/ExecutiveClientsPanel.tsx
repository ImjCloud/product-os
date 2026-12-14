'use client';
import { useEffect, useState } from 'react';
import Icon, { type IconName } from './Icon';
import { api } from '@/lib/api';
import MoveOpportunityForm from './MoveOpportunityForm';
import ExecutiveClientDirectory from './ExecutiveClientDirectory';
import ClientOpportunities from './ClientOpportunities';
import ExecutiveCreateDialog from './ExecutiveCreateDialog';

const tiles = ['Clients', 'Active projects', 'Released versions', 'Opportunities'] as const;
type Tile = typeof tiles[number];
const tileIcons: Record<Tile, IconName> = { Clients: 'users', 'Active projects': 'layers', 'Released versions': 'release', Opportunities: 'spark' };
type Workspace = { id: string; name: string };
type DeliveryProject = { id: string; name: string; organisation: Workspace; projectManager: string | null };
type Delivery = {
  projects: DeliveryProject[];
  releases: { id: string; version: string; project: string; organisation: Workspace }[];
};
type Opportunity = { id: string; name: string; summary: string; client: Workspace; productId: string | null };
type Directory = { clients: Workspace[]; opportunities: Opportunity[] };
const directoryPath = '/executive/client-directory';

type ClientRow = {
  id: string; name: string; tenureYears: number | null; relationshipIndex: number;
  activeProjects: number; releasedVersions: number; staffCount: number;
  profile: { contactName: string; email: string; phone: string; website: string } | null;
};
type Portfolio = { generatedAt: string; clients: ClientRow[]; totals: {
  clients: number; activeProjects: number; releasedVersions: number;
} };

export default function ExecutiveClientsPanel({ token, section, organisationId, company, canWrite, onOpenClient, onOpenProjects, onOpenTeam }: {
  token: string; section: 'overview' | 'clients' | 'opportunities'; organisationId: string; company?: Workspace; canWrite: boolean;
  onOpenTeam: (project: DeliveryProject) => void;
  onOpenClient: (organisationId: string) => void; onOpenProjects: (organisationId: string) => void;
}) {
  const [create, setCreate] = useState<'client' | 'opportunity' | null>(null);
  const [movingId, setMovingId] = useState('');
  const [notice, setNotice] = useState('');
  const [directoryVersion, setDirectoryVersion] = useState(0);
  const [overviewTile, setTile] = useState<Tile>('Clients');
  const tile = section === 'clients' ? 'Clients' : section === 'opportunities' ? 'Opportunities' : overviewTile;
  const [clientId, setClientId] = useState('');
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [directory, setDirectory] = useState<Directory | null>(null);
  const companyId = company?.id;
  const [data, setData] = useState<Portfolio | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    const options = { signal: controller.signal };
    void Promise.all([
      api<Portfolio>('/executive/clients', options, undefined, token),
      api<Delivery>('/executive/delivery-overview', options, undefined, token),
      companyId ? Promise.all([
        api<Workspace[]>(directoryPath, options, companyId, token),
        api<Opportunity[]>(directoryPath + '/opportunities', options, companyId, token),
      ]).then(([clients, opportunities]) => ({ clients, opportunities })) : Promise.resolve(null),
    ]).then(([portfolio, deliveries, directoryData]) => {
      if (controller.signal.aborted) return;
      setData(portfolio); setDelivery(deliveries); setDirectory(directoryData);
    })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load clients.'); });
    return () => controller.abort();
  }, [companyId, token, revision]);
  const refresh = () => setRevision(current => current + 1);
  const selectedClient = directory?.clients.find(client => client.id === clientId);
  const counts: Record<Tile, number | undefined> = {
    'Clients': company ? directory?.clients.length : data?.totals.clients,
    'Active projects': delivery?.projects.length,
    'Released versions': delivery?.releases.length,
    'Opportunities': directory?.opportunities.length ?? (company ? undefined : 0),
  };
  const rows = (data?.clients || []).filter(item => [item.name, item.profile?.contactName, item.profile?.email, item.profile?.phone].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const workspaceProjects = delivery?.projects.filter(project => project.organisation.id === organisationId);
  const missingManager = (workspaceProjects ?? []).filter(project => !project.projectManager);
  const spotlight = workspaceProjects?.[0];
  return <section className="workspace-section">
    <div className="toolbar"><div><div className="eyebrow">EXECUTIVE / CLIENT RELATIONSHIPS</div><h2>{section === 'overview' ? 'Portfolio overview' : section === 'clients' ? 'Clients' : 'Opportunities'}</h2>
      <p>{section === 'overview' ? 'Select a tile to explore your authorised workspaces.' : section === 'clients' ? 'View your client relationships and delivery records.' : 'Review potential work and move it into delivery.'}</p></div>
      <div className="row-actions">
        {company && canWrite && <>
          {section !== 'opportunities' && <button className="primary" type="button" onClick={() => { setCreate('client'); setNotice(''); }}>Add client</button>}
          {section !== 'clients' && <button className={section === 'opportunities' ? 'primary' : 'secondary'} type="button" disabled={!directory} onClick={() => { setCreate('opportunity'); setNotice(''); }}>Add opportunity</button>}
        </>}
        <button className="text-button" type="button" onClick={refresh}>Refresh</button>
      </div>
    </div>
    {create && company && <ExecutiveCreateDialog mode={create} clients={directory?.clients ?? []}
      organisationId={company.id} token={token} onCancel={() => setCreate(null)} onSaved={() => {
        setNotice(create === 'client' ? 'Client added.' : 'Opportunity added.');
        setTile(create === 'client' ? 'Clients' : 'Opportunities');
        setCreate(null); setClientId(''); setDirectoryVersion(version => version + 1); refresh();
      }}/>}
    {notice && <p className="alert success" role="status">{notice}</p>}
    {error && <p className="alert error" role="alert">{error}</p>}
    {!error && !data && <p className="panel" role="status">Loading clients…</p>}
    {section === 'overview' && <div className="stats-grid executive-overview-tiles" aria-label="Executive overview">
      {tiles.map(label => <button key={label} type="button" className="stat-card" aria-pressed={tile === label}
        aria-label={label + ' ' + (counts[label] ?? '—')} aria-controls="executive-overview-list" onClick={() => setTile(label)}>
        <span className="stat-top">{label}<i><Icon name={tileIcons[label]}/></i></span><strong>{counts[label] ?? '—'}</strong><small>{{ Clients: 'Client relationships', 'Active projects': 'In delivery', 'Released versions': 'Shipped to clients', Opportunities: 'In the pipeline' }[label]}</small>
      </button>)}
    </div>}
    {company && canWrite && directory?.opportunities.some(row => row.id === movingId && !row.productId) &&
      <MoveOpportunityForm key={movingId} opportunity={directory.opportunities.find(row => row.id === movingId)!}
        organisationId={company.id} token={token} onClose={() => setMovingId('')} onSaved={() => {
          setMovingId(''); setNotice('Moved to work. The assigned team has been notified.'); refresh();
        }}/>}
    <div className={section === 'overview' ? 'executive-overview-columns' : undefined}>
    <div id="executive-overview-list" aria-label={tile+' details'} role="region" className="studio-arrival" key={tile}>
    {tile === 'Clients' && <>
      {company && <ExecutiveClientDirectory key={directoryVersion} organisationId={company.id} organisationName={company.name}
        token={token} canWrite={canWrite} onChanged={refresh}/>}
      {data && <details className="panel" open={!company}><summary>Workspace relationships and delivery records</summary>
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
      </details>}
    </>}
    {tile === 'Active projects' && <section className="panel" aria-label="Active projects list">
      <h3>Active projects</h3>
      {delivery?.projects.length ? <ul className="compact-list">{delivery.projects.map(project => <li className="compact-item" key={project.id}>
        <div><b>{project.name}</b><small>{project.organisation.name}</small></div>
        <button className="text-button" type="button" onClick={() => onOpenProjects(project.organisation.id)}>Delivery summary</button>
      </li>)}</ul> : delivery && <p className="muted">No active projects yet.</p>}
    </section>}
    {tile === 'Released versions' && <section className="panel" aria-label="Released versions list">
      <h3>Released versions</h3>
      {delivery?.releases.length ? <ul className="compact-list">{delivery.releases.map(release => <li className="compact-item" key={release.id}>
        <div><b>{release.version}</b><small>{release.project} · {release.organisation.name}</small></div>
        <button className="text-button" type="button" onClick={() => onOpenProjects(release.organisation.id)}>Delivery summary</button>
      </li>)}</ul> : delivery && <p className="muted">No released versions yet.</p>}
    </section>}
    {tile === 'Opportunities' && <section className="panel" aria-label="Opportunities list">
      <h3>Opportunities</h3>
      {directory?.opportunities.length ? <ul className="compact-list">{directory.opportunities.map(row => <li className="compact-item" key={row.id}>
        <div><b>{row.name}</b><small>{row.client.name}</small></div>
        {row.productId && company ? <button type="button" className="text-button"
          onClick={() => onOpenProjects(company.id)}>In delivery · View project</button> : <div className="row-actions">
          {canWrite && company && <button type="button" className="secondary"
            onClick={() => { setMovingId(row.id); setNotice(''); }}>Move to work</button>}
          <button className="text-button" type="button" aria-label={'Open opportunities for ' + row.client.name}
            onClick={() => setClientId(row.client.id)}>Open client opportunities</button>
        </div>}
      </li>)}</ul> : <p className="muted">{company ? 'No opportunities recorded yet.' : 'Opportunities are available in company workspaces.'}</p>}
      {!!directory?.clients.length && <label>Choose a client to {canWrite ? 'add or edit' : 'view'} opportunities
        <select value={clientId} onChange={e => setClientId(e.target.value)}>
          <option value="">Select a client</option>
          {directory.clients.map(client => <option key={client.id} value={client.id}>{client.name}</option>)}
        </select>
      </label>}
      {selectedClient && company && <ClientOpportunities key={selectedClient.id} name={selectedClient.name}
        path={directoryPath + '/' + encodeURIComponent(selectedClient.id) + '/opportunities'}
        organisationId={company.id} token={token} canWrite={canWrite} onChanged={refresh}/>}
    </section>}
    </div>
    {section === 'overview' && <aside aria-label="Executive decision support" className="executive-decision-panels">
      <section className="panel executive-attention" aria-labelledby="executive-attention" data-attention={missingManager.length>0}>
        <div className="eyebrow"><Icon name="alert"/> Decision cues</div>
        <h3 id="executive-attention">Needs attention</h3>
        {error ? <p>Decision cues are unavailable. Refresh to try again.</p> : !workspaceProjects ? <p role="status">Checking active projects…</p> :
          !canWrite ? <p>This workspace is read-only for your account.</p> :
          !missingManager.length ? <p>No active projects need a project manager.</p> :
          <><p>{missingManager.length} active {missingManager.length === 1 ? 'project needs' : 'projects need'} a project manager.</p>
            <ul className="compact-list">{missingManager.slice(0, 3).map(project => <li key={project.id}>
              <button type="button" className="text-button" onClick={() => onOpenTeam(project)}>Assign manager for {project.name}</button>
            </li>)}</ul>
            {missingManager.length > 3 && <button type="button" className="text-button" onClick={() => setTile('Active projects')}>View all active projects</button>}
          </>}
      </section>
      <section className="panel executive-spotlight" aria-labelledby="executive-spotlight">
        <div className="eyebrow"><Icon name="spark"/> Latest active project</div>
        <h3 id="executive-spotlight">Project spotlight</h3>
        {error ? <p>Project details are unavailable.</p> : !workspaceProjects ? <p role="status">Loading project…</p> :
          !spotlight ? <p>Your newest active project will appear here.</p> :
          <><strong className="executive-feature-name">{spotlight.name}</strong>
            <p>{spotlight.projectManager ? 'Project manager: ' + spotlight.projectManager : 'Next step: assign a project manager.'}</p>
            <button type="button" className="text-button" onClick={() => onOpenTeam(spotlight)}>Open project team →</button></>}
      </section>
    </aside>}
    </div>
  </section>;
}
