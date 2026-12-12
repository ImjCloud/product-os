'use client';

import { useEffect, useState } from 'react';
import { api, json } from '@/lib/api';
import Icon from './Icon';

const functions = [
  ['CEO','CEO'], ['CIO','CIO'], ['EXECUTIVE','Executive'], ['BUSINESS_ANALYST','Business analyst'],
  ['PROJECT_MANAGER','Project manager'], ['STAFF','Staff'],
] as const;
type Queue = { expiresAt: string | null; requests: { userId: string; user: { name?: string | null; email: string; emailVerifiedAt: string | null } }[] };

export default function CompanyJoinPanel({ organisationId, token, onApproved, setupOnly }: {
  organisationId: string; token: string; onApproved: () => Promise<void>; setupOnly?: boolean;
}) {
  const [queue, setQueue] = useState<Queue | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const root = '/organisations/' + encodeURIComponent(organisationId);
  const requestsPath = root + '/join-requests';
  const linkPath = root + '/join-link';

  useEffect(() => {
    const abort = new AbortController();
    api<Queue>(requestsPath, { signal: abort.signal }, undefined, token)
      .then(data => { if (!abort.signal.aborted) setQueue(data); })
      .catch(cause => { if (!abort.signal.aborted) setError(cause.message); });
    return () => abort.abort();
  }, [requestsPath, token]);

  async function refresh() { setQueue(await api<Queue>(requestsPath, {}, undefined, token)); }
  async function action(run: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try { await run(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update company onboarding.'); }
    finally { setBusy(false); }
  }
  const active = !!queue?.expiresAt && new Date(queue.expiresAt).getTime() > Date.now();
  return <section className={setupOnly ? "panel form-panel company-owner-invite" : "panel form-panel"} aria-label="Company join link and requests">
    <div className="panel-head"><div>
      {setupOnly&&<div className="owner-section-icon"><Icon name="link"/></div>}
      <h3>{setupOnly?'Invite your team':'Join your organisation'}</h3>
      <p>{setupOnly?'Share a join link. Teammates wait for your approval and role assignment.':'Share one link with your team. Nobody gets project access until you approve their request and assign a job function.'}</p>
    </div>{setupOnly&&queue&&<span className={active?'pill green':'pill'}>{active?'Link active':'No active link'}</span>}</div>
    {error && <p className="alert error" role="alert">{error}</p>}
    {notice && <p className="alert success" role="status">{notice}</p>}
    <div className="row-actions">
      <button type="button" className={url ? 'secondary' : 'primary'} disabled={busy || !queue} onClick={() => {
        if (active && !window.confirm('Generate a new join link? The active link will stop accepting new requests. Existing requests will stay.')) return;
        void action(async () => {
          const result = await api<{ token: string }>(linkPath, { method: 'POST' }, undefined, token);
          setUrl(window.location.origin + '/join/' + result.token); await refresh();
        });
      }}>{active ? 'Generate new link' : 'Generate join link'}</button>
      {active && <button type="button" className="secondary" disabled={busy} onClick={() => void action(async () => {
        await api(linkPath, { method: 'DELETE' }, undefined, token); setUrl(''); await refresh(); setNotice('Join link revoked. Existing requests can still be reviewed.');
      })}>Revoke link</button>}
      {!setupOnly&&<button type="button" className="secondary" disabled={busy} onClick={() => void action(refresh)}>Refresh requests</button>}
    </div>
    {active && <p className="muted">The link expires {new Date(queue!.expiresAt!).toLocaleDateString()}.{url ? ' Copy this link to keep sharing it.' : ' To share the active link, use the copy you saved. Generate a new one if you no longer have it.'}</p>}
    {url && <div className="row-actions"><label>Company join link<input readOnly value={url} /></label><button type="button" className="primary" disabled={busy} onClick={() => void action(async () => { await navigator.clipboard.writeText(url); setNotice('Company join link copied.'); })}>Copy link</button></div>}
    <div className={setupOnly?'company-owner-requests':undefined}>
    <div className={setupOnly?'company-owner-requests-head':undefined}>
      <h4>Requests awaiting approval{queue ? ' (' + queue.requests.length + ')' : ''}</h4>
      {setupOnly&&<button type="button" className="text-button" disabled={busy} onClick={() => void action(refresh)}>Refresh requests</button>}
    </div>
    {queue?.requests.length === 0 && <p className="muted">No pending requests.</p>}
    {queue?.requests.map(({ userId, user }) => <form className="stack" aria-label={'Join request from ' + user.email} key={userId} onSubmit={event => {
      event.preventDefault(); const form = new FormData(event.currentTarget);
      void action(async () => {
        await api(requestsPath + '/' + encodeURIComponent(userId), json('POST', { decision: 'APPROVE', businessRole: form.get('role'), identityConfirmed: form.get('confirmed') === 'on' }), undefined, token);
        await Promise.all([refresh(), onApproved()]); setNotice('Access approved. The teammate will open their role’s workspace.');
      });
    }}>
      <p><strong>{user.name || user.email}</strong> · {user.email}{!user.emailVerifiedAt && <small> · Email not verified by Product OS</small>}</p>
      <label>Job function for {user.email}<select name="role" aria-label={'Job function for ' + user.email} defaultValue="" required><option value="" disabled>Select a job function</option>{functions.map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label><input type="checkbox" name="confirmed" required /> I confirmed this person and their work email with our organisation.</label>
      <div className="row-actions">
        <button className="primary" disabled={busy}>Approve and assign</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void action(async () => {
          await api(requestsPath + '/' + encodeURIComponent(userId), json('POST', { decision: 'DECLINE' }), undefined, token); await refresh(); setNotice('Request declined.');
        })}>Decline request</button>
      </div>
    </form>)}
    </div>
  </section>;
}
