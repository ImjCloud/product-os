'use client';

import { useEffect, useRef, useState } from 'react';
import { api, json } from '@/lib/api';
import CompanyJoinPanel from './CompanyJoinPanel';
import Icon from './Icon';

export type OrganisationMember = {
  id: string;
  userId: string;
  role: string;
  businessRole?: string | null;
  createdAt: string;
  user?: { id: string; name?: string | null; email: string };
};

type Props = {
  organisationId: string;
  organisationName: string;
  isPersonal?: boolean;
  setupOnly?: boolean;
  role: string;
  userId: string;
  token: string;
  members: OrganisationMember[];
  onMembersChanged: (members: OrganisationMember[]) => void;
  onRenamed: (name: string) => void;
  onLeft: () => Promise<void>;
};

const roles = ['ADMIN', 'ROLE_ADMIN', 'PRODUCT_MANAGER', 'CONTRIBUTOR', 'VIEWER'];
const jobFunctions = ['CEO','CIO','EXECUTIVE','BUSINESS_ANALYST','PROJECT_MANAGER','STAFF'] as const;
const jobLabel = (role: string) => ({ CEO: 'CEO', CIO: 'CIO', EXECUTIVE: 'Executive', BUSINESS_ANALYST: 'Business analyst', PROJECT_MANAGER: 'Project manager', STAFF: 'Staff' } as Record<string,string>)[role] || role;
const roleName = (role: string) => ({
  OWNER: 'Owner',
  ADMIN: 'Admin',
  ROLE_ADMIN: 'Role administrator',
  PRODUCT_MANAGER: 'Product manager',
  CONTRIBUTOR: 'Contributor',
  VIEWER: 'Viewer',
} as Record<string, string>)[role] || role;

export default function OrganisationPanel({
  organisationId, organisationName, isPersonal, setupOnly, role, userId, token, members,
  onMembersChanged, onRenamed, onLeft,
}: Props) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(organisationName);
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('CONTRIBUTOR');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const active = useRef(true);
  const controller = useRef<AbortController | null>(null);
  const owner = role === 'OWNER';
  const manager = owner || role === 'ADMIN';
  const roleAdmin = role === 'ROLE_ADMIN';
  const root = '/organisations/' + encodeURIComponent(organisationId);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; controller.current?.abort(); };
  }, [organisationId, token]);
  useEffect(() => { if (!editing) setName(organisationName); }, [organisationName, editing]);

  async function request(path: string, method: string, data: unknown, success: string, after: (response: any) => Promise<void> | void) {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(path + ':' + method); setError(''); setNotice('');
    let saved = false;
    try {
      const result = await api<any>(path, { ...json(method, data), signal: abort.signal }, organisationId, token);
      if (abort.signal.aborted || !active.current) return;
      saved = true;
      await after(result);
      if (active.current) setNotice(success);
    } catch (cause) {
      if (active.current && !abort.signal.aborted) setError(saved ? 'Change saved, but the team view could not refresh. Reload this page to see the latest details.' : cause instanceof Error ? cause.message : 'Could not save this change.');
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        if (active.current) setBusy('');
      }
    }
  }

  async function reloadMembers() {
    const next = await api<OrganisationMember[]>(root + '/members', {}, organisationId, token);
    if (active.current) onMembersChanged(next);
  }

  return <div className={setupOnly ? "workspace-intelligence company-owner-panels" : "workspace-intelligence"}>
    {!setupOnly&&<div className="toolbar">
      <div>
        <div className="eyebrow">ORGANISATION / PEOPLE & ACCESS</div>
        <h2>Organisation & team</h2>
        <p>{roleAdmin ? 'Assign staff job functions and executive access.' : 'Manage the organisation once. Keep projects, people and permissions together.'}</p>
      </div>
    </div>}
    {error && <div className="alert error" role="alert">{error}<button type="button" className="text-button" onClick={() => setError('')}>Dismiss</button></div>}
    {notice && <p className="alert success" role="status">{notice}</p>}

    {setupOnly && manager && !isPersonal && <CompanyJoinPanel organisationId={organisationId} token={token} onApproved={reloadMembers} setupOnly />}
    {!roleAdmin && <section className={setupOnly ? "panel form-panel company-owner-details" : "panel form-panel"}>
      {setupOnly&&<div className="owner-section-icon"><Icon name="briefcase"/></div>}
      <div className="panel-head"><div><h3>Organisation details</h3><p>{setupOnly ? 'The name teammates see when they join.' : 'The organisation contains your projects, products and members.'}</p></div></div>
      <p className={setupOnly?"company-owner-name":undefined}><strong>{organisationName}</strong>{!setupOnly&&<span className="muted small-text"> · {roleName(role)}</span>}</p>
      {owner && (editing ? <form className="stack" onSubmit={event => {
        event.preventDefault();
        void request(root, 'PATCH', { name: name.trim() }, 'Organisation name updated.', result => { onRenamed(result.name); setEditing(false); });
      }}>
        <label>Organisation name<input value={name} onChange={event => setName(event.target.value)} minLength={2} maxLength={120} required disabled={!!busy} /></label>
        <div className="row-actions"><button className="primary" disabled={!!busy || name.trim().length < 2 || name.trim() === organisationName}>Save name</button><button type="button" className="secondary" disabled={!!busy} onClick={() => { setEditing(false); setName(organisationName); }}>Cancel</button></div>
      </form> : <div><button type="button" className="secondary" onClick={() => setEditing(true)}>Edit organisation name</button></div>)}
    </section>}

    <section className={setupOnly ? "panel table-panel company-owner-roster" : "panel table-panel"}>
      <div className="panel-head">{setupOnly&&<div className="owner-section-icon"><Icon name="users"/></div>}<div><h3>{roleAdmin ? 'Assign job functions' : `Team members (${members.length})`}</h3><p>{roleAdmin ? 'Assign responsibilities without changing project access.' : 'Manage roles and access for people in this organisation.'}</p></div></div>
      <div className="table-scroll"><table role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">Person</th><th role="columnheader">Job function</th>{!roleAdmin&&<><th role="columnheader">Access</th><th role="columnheader">Manage</th></>}</tr></thead><tbody role="rowgroup">
        {members.map(member => {
          const canManageMember = manager && member.role !== 'OWNER' && !(['ADMIN','ROLE_ADMIN'].includes(member.role) && !owner) && member.userId !== userId;
          return <tr role="row" key={member.id}>
            <td role="cell" className="primary-cell">{member.user?.name || 'Team member'}<small>{member.user?.email || 'Email unavailable'}{member.userId === userId ? ' · You' : ''}</small></td>
            <td role="cell">{setupOnly&&<span className="owner-mobile-label" aria-hidden="true">Job function</span>}{(manager || roleAdmin) && (member.role !== 'OWNER' || (owner && !setupOnly)) && (!roleAdmin || (member.userId !== userId && !['ADMIN','ROLE_ADMIN'].includes(member.role))) ? <select aria-label={'Job function for ' + (member.user?.email || 'team member')} value={member.businessRole || ''} disabled={!!busy} onChange={event => void request(root + '/members/' + encodeURIComponent(member.userId) + '/business-role', 'PATCH', { businessRole: event.target.value || null }, 'Job function updated.', reloadMembers)}><option value="">Not assigned</option>{jobFunctions.map(value => <option value={value} key={value}>{jobLabel(value)}</option>)}</select> : setupOnly&&member.role==='OWNER' ? <span className="muted">Company setup</span> : member.businessRole ? jobLabel(member.businessRole) : <span className="muted">Not assigned</span>}</td>
            {!roleAdmin&&<><td role="cell">{setupOnly&&<span className="owner-mobile-label" aria-hidden="true">Access</span>}{canManageMember ? <select id={'role-' + member.id} aria-label={'Role for ' + (member.user?.email || 'team member')} value={member.role} disabled={!!busy} onChange={event => {
                const next = event.target.value;
                if (['ADMIN','ROLE_ADMIN'].includes(next) && !window.confirm('Grant organisation administration to this member?')) return;
                void request(root + '/members/' + encodeURIComponent(member.userId), 'PATCH', { role: next }, 'Member role updated.', reloadMembers);
              }}>
                {roles.map(value => <option key={value} value={value} disabled={['ADMIN','ROLE_ADMIN'].includes(value) && !owner}>{roleName(value)}</option>)}
              </select> : roleName(member.role)}</td>
            <td role="cell">{setupOnly&&<span className="owner-mobile-label" aria-hidden="true">Manage</span>}{canManageMember ? <div className="row-actions">
              <button type="button" className="text-danger" disabled={!!busy} onClick={() => {
                if (!window.confirm('Remove ' + (member.user?.email || 'this member') + ' from this organisation? They will lose access to its projects.')) return;
                void request(root + '/members/' + encodeURIComponent(member.userId), 'DELETE', {}, 'Member removed.', reloadMembers);
              }}>Remove</button>
            </div> : <span className="muted small-text">{member.role === 'OWNER' ? 'Owner' : member.userId === userId ? 'Your account' : 'Managed by owner'}</span>}</td></>}
          </tr>;
        })}
        {!members.length && <tr role="row"><td role="cell" colSpan={roleAdmin?2:4}><p role="status">No members to display.</p></td></tr>}
      </tbody></table></div>
      {!roleAdmin&&<details><summary>What can each role do?</summary>
        <p className="muted small-text">Job function (CEO, CIO, Business analyst, Project manager or Staff) identifies responsibilities. Access level still governs existing permissions; these are separate assignments. {setupOnly ? 'Owner: organisation setup and team management.' : 'Owner: organisation settings and all access.'} Admin: members and shared work, but not owners or other admins. Product manager and contributor: edit shared product work. Viewer: read shared work, follow conversations and manage personal work. Private work remains restricted to authorised people.</p>
      </details>}
    </section>

    {!setupOnly && manager && !isPersonal && <CompanyJoinPanel organisationId={organisationId} token={token} onApproved={reloadMembers} />}

    {!setupOnly && manager && !isPersonal && <form className="panel form-panel" onSubmit={event => {
      event.preventDefault();
      void request(root + '/members', 'POST', { email: email.trim().toLowerCase(), role: inviteRole }, 'Member added.', async () => { await reloadMembers(); if (active.current) setEmail(''); });
    }}>
      <div className="panel-head"><div><h3>Add a teammate</h3><p>The person must already have a Product OS account. For new teammates, use the company join link above.</p></div></div>
      <div className="form-grid">
        <label>Email address<input type="email" value={email} onChange={event => setEmail(event.target.value)} required maxLength={254} disabled={!!busy} placeholder="teammate@company.com" /></label>
        <label>Access level<select value={inviteRole} onChange={event => setInviteRole(event.target.value)} disabled={!!busy}>
          <option value="CONTRIBUTOR">Contributor (recommended)</option>
          <option value="PRODUCT_MANAGER">Product manager</option>
          <option value="VIEWER">Viewer — read only</option>
          {owner && <><option value="ADMIN">Admin</option><option value="ROLE_ADMIN">Role administrator — job assignments only</option></>}
        </select></label>
      </div>
      <button className="primary" disabled={!!busy || !email.trim()}>Add member</button>
    </form>}

    {!owner && !roleAdmin && <section className="panel">
      <div className="panel-head"><div><h3>Leave organisation</h3><p>Leaving removes your access but preserves the organisation and its work.</p></div></div>
      <button type="button" className="text-danger" disabled={!!busy} onClick={() => {
        if (!window.confirm('Leave ' + organisationName + '? You will lose access to its projects until an admin adds you again.')) return;
        void request(root + '/leave', 'POST', {}, '', onLeft);
      }}>Leave organisation</button>
    </section>}
  </div>;
}
