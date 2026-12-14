'use client';

import { useState } from 'react';
import type { OrganisationMembership, User } from '@/lib/types';
import Icon, { type IconName } from './Icon';
import { api, json } from '@/lib/api';
import ExecutiveClientsPanel from './ExecutiveClientsPanel';
import ExecutiveOverviewPanel from './ExecutiveOverviewPanel';
import ClientProfilePanel from './ClientProfilePanel';
import ProjectDocumentsPanel from './ProjectDocumentsPanel';
import MicrosoftButton from './MicrosoftButton';
import ExecutiveProjectConversations from './ExecutiveProjectConversations';
import ExecutiveProjectTeam from './ExecutiveProjectTeam';
import NotificationsPanel from './NotificationsPanel';
import PrivateOpportunitiesPanel from './PrivateOpportunitiesPanel';
import PrivateChatPanel from './PrivateChatPanel';

const functions = new Set(['CEO', 'CIO', 'EXECUTIVE']);
export function hasExecutiveWorkspace(membership?: OrganisationMembership) {
  return !!membership && membership.role !== 'ROLE_ADMIN' && functions.has(membership.businessRole ?? '');
}

const executiveNav = [
  ['overview', 'Overview', 'grid'], ['clients', 'Clients', 'users'],
  ['opportunities', 'Opportunities', 'spark'], ['updates', 'Updates', 'bell'], ['private-chat', 'Private chat', 'message'],
  ['shared-opportunities', 'Shared opportunities', 'file'],
] as const satisfies ReadonlyArray<readonly [string, string, IconName]>;
type View =
  | { kind: 'overview' | 'clients' | 'opportunities' | 'updates' | 'private-chat' | 'shared-opportunities' }
  | { kind: 'client' | 'delivery'; organisationId: string }
  | { kind: 'documents' | 'team'; organisationId: string; projectId: string; projectName: string; archived: boolean; documentId?: string }
  | { kind: 'conversation'; organisationId: string; projectId: string; projectName: string; conversationId?: string };

export default function ExecutiveWorkspace({ user, token, organisationId, memberships, approvalNotice, onSignOut, onSwitch }: {
  user: User;
  token: string;
  organisationId: string;
  memberships: OrganisationMembership[];
  approvalNotice?: import('react').ReactNode;
  onSignOut: () => void;
  onSwitch: (id: string) => void;
}) {
  const [view, setView] = useState<View>({ kind: 'overview' });
  const [notice, setNotice] = useState('');
  const [updatesRevision, setUpdatesRevision] = useState(0);
  const selectedMembership=memberships.find(member=>member.organisation.id===organisationId);
  const otherWorkspaces = memberships.filter(membership => !hasExecutiveWorkspace(membership));
  const client = !('organisationId' in view) ? null : memberships.find(membership =>
    membership.organisation.id === view.organisationId && hasExecutiveWorkspace(membership),
  )?.organisation;
  const clientRole = memberships.find(membership => membership.organisation.id === client?.id)?.role;
  const canWrite = ['OWNER', 'ADMIN', 'PRODUCT_MANAGER', 'CONTRIBUTOR'].includes(clientRole ?? '');
  function openClient(kind: 'client' | 'delivery', id: string) {
    if (!memberships.some(membership => membership.organisation.id === id && hasExecutiveWorkspace(membership))) return;
    setView({ kind, organisationId: id });
  }

  return <div className="executive-shell studio-executive">
    <a className="skip-link" href="#executive-main">Skip to executive workspace</a>
    <aside className="executive-rail">
      <div className="executive-brand"><span className="brand-mark" aria-hidden="true">✦</span>Product OS</div>
      <div className="executive-workspace-name"><small>Executive workspace</small><strong>{selectedMembership?.organisation.name ?? 'Workspace'}</strong></div>
      <nav aria-label="Executive workspace" className="nav executive-rail-links">
        {executiveNav.filter(([kind]) => !['private-chat','shared-opportunities'].includes(kind) || selectedMembership?.organisation.isPersonal === false).map(([kind, label, icon]) => <button type="button" key={kind}
          aria-current={view.kind === kind ? 'page' : undefined} onClick={() => setView({ kind })}>
          <Icon name={icon} />{label}
        </button>)}
      </nav>
    </aside>
    <div className="executive-stage">
    <header className="executive-header">
      <div><div className="eyebrow executive-hero-kicker"><Icon name="spark"/> PRODUCT OS / EXECUTIVE</div><h1 className="studio-title">Executive dashboard</h1><p>Client relationships, delivery progress, and the decisions that need your attention.</p></div>
      <div className="executive-account">
        <span>{user.name || user.email}</span>
        <details>
          <summary>Account</summary>
          <div className="executive-account-menu">
            <MicrosoftButton label="Link Microsoft account" onToken={async entraAccessToken => {
              await api('/auth/link/microsoft', json('POST', { entraAccessToken }), organisationId, token);
              setNotice('Microsoft account linked.');
            }}/>
            {otherWorkspaces.map(membership => <button type="button" className="secondary" key={membership.organisation.id}
              onClick={() => onSwitch(membership.organisation.id)}>Switch to {membership.organisation.name} workspace</button>)}
            <button type="button" className="secondary" onClick={onSignOut}>Sign out</button>
          </div>
        </details>
      </div>
    </header>
    <main id="executive-main" tabIndex={-1} className="executive-content">
      {approvalNotice}
      {notice && <p className="alert success" role="status">{notice}</p>}
      {view.kind === 'shared-opportunities'
        ? <PrivateOpportunitiesPanel key={organisationId+':'+token} organisationId={organisationId} token={token} canManage={false}/>
        : view.kind === 'private-chat'
        ? <PrivateChatPanel key={organisationId+':'+token} organisationId={organisationId} token={token} userId={user.id}
            canWrite={['OWNER', 'ADMIN', 'PRODUCT_MANAGER', 'CONTRIBUTOR'].includes(selectedMembership?.role ?? '')}/>
        : view.kind === 'updates'
        ? <NotificationsPanel organisationId={organisationId} token={token} revision={updatesRevision} openOnly={['ProjectDocument', 'Conversation']}
            onChanged={() => setUpdatesRevision(value => value + 1)}
            onNavigate={(tab, documentId, projectId) => {
              if (tab==='Project documents' && documentId && projectId) {
                setView({ kind:'documents', organisationId, projectId, projectName:'Project documents', archived:false, documentId });
              } else if (tab==='Conversations' && documentId && projectId) {
                setView({ kind:'conversation', organisationId, projectId, projectName:'Project', conversationId:documentId });
              }
            }}/>
        : view.kind === 'overview' || view.kind === 'clients' || view.kind === 'opportunities'
        ? <ExecutiveClientsPanel key={organisationId} token={token} section={view.kind} organisationId={organisationId}
            onOpenTeam={project => {
              if (memberships.some(m => m.organisation.id === project.organisation.id && hasExecutiveWorkspace(m))) {
                setView({ kind: 'team', organisationId: project.organisation.id, projectId: project.id, projectName: project.name, archived: false });
              }
            }}
            company={selectedMembership?.organisation.isPersonal === false ? selectedMembership.organisation : undefined}
            canWrite={['OWNER', 'ADMIN', 'PRODUCT_MANAGER', 'CONTRIBUTOR'].includes(selectedMembership?.role ?? '')}
            onOpenClient={id => openClient('client', id)} onOpenProjects={id => openClient('delivery', id)} />
        : <>
          <nav aria-label="Executive navigation" className="executive-navigation">
            <button type="button" className="secondary" onClick={() => setView({ kind: 'clients' })}>All clients</button>
            {client && <span>{client.name}</span>}
            {client && view.kind !== 'client' && <button type="button" className="text-button" onClick={() => openClient('client', client.id)}>Client record</button>}
            {client && view.kind !== 'delivery' && <button type="button" className="text-button" onClick={() => openClient('delivery', client.id)}>Delivery summary</button>}
          </nav>
          {!client ? <p className="panel" role="status">This client is no longer available to your executive account.</p>
            : view.kind === 'client' ? <ClientProfilePanel key={client.id} organisationId={client.id} organisationName={client.name} token={token} showContactActions/>
            : view.kind === 'delivery' ? <ExecutiveOverviewPanel key={client.id} organisationId={client.id} token={token}
              onOpenTeam={(projectId, projectName, archived) => setView({ kind: 'team', organisationId: client.id, projectId, projectName, archived })}
              onOpenDocuments={(projectId, projectName, archived) => setView({ kind: 'documents', organisationId: client.id, projectId, projectName, archived })}
              onOpenConversation={(projectId, projectName) => setView({ kind: 'conversation', organisationId: client.id, projectId, projectName })}/>
            : view.kind === 'team' ? <ExecutiveProjectTeam key={view.projectId} organisationId={client.id} token={token} projectId={view.projectId} projectName={view.projectName} archived={view.archived}/>
            : view.kind === 'conversation' ? <><p className="muted">{view.projectName} · Internal project discussion</p><ExecutiveProjectConversations
              key={view.projectId} productId={view.projectId} organisationId={client.id} token={token} userId={user.id} canWrite={canWrite} focusRecordId={view.conversationId}/></>
            : view.kind === 'documents' && <><p className="muted">{view.projectName}{view.archived ? " · Archived" : ""}</p><ProjectDocumentsPanel key={view.projectId} productId={view.projectId} organisationId={client.id} token={token} readOnly={view.archived||!canWrite} focusDocumentId={view.documentId}/></>}
        </>}
    </main>
    </div>
  </div>;
}
