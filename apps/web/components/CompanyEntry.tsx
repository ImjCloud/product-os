'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, api, json } from '@/lib/api';
import type { User } from '@/lib/types';

type JoinState = { organisation: { id: string; name: string }; status: 'PENDING' | 'APPROVED' | 'DECLINED' };
const tokenKey = 'product-os-token';

export default function CompanyEntry({ invite, requestOrganisationId }: { invite?: string; requestOrganisationId?: string }) {
  const joining = !!(invite || requestOrganisationId);
  const [token, setToken] = useState('');
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [companyName, setCompanyName] = useState('');
  const [setupInvite, setSetupInvite] = useState('');
  const [canIssue, setCanIssue] = useState(false);
  const [issuedLink, setIssuedLink] = useState('');
  const [copied, setCopied] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [request, setRequest] = useState<JoinState | null>(null);

  const apply = useCallback((result: JoinState) => {
    setRequest(result);
    if (result.status === 'APPROVED') window.location.replace('/?workspace=' + encodeURIComponent(result.organisation.id) + '&view=home');
  }, []);

  const refresh = useCallback(async (accessToken: string, id: string, signal?: AbortSignal) => {
    try {
      const result = await api<JoinState>('/company-join/requests/' + encodeURIComponent(id), { signal }, undefined, accessToken);
      if (!signal?.aborted) apply(result);
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : 'Could not check approval. Please try again.');
    }
  }, [apply]);

  useEffect(() => {
    if (!joining) {
      const code = new URLSearchParams(window.location.hash.slice(1)).get('setup') || '';
      setSetupInvite(code);
      if (code && !/^[A-Za-z0-9_-]{43}$/.test(code)) setInvalid(true);
    }
    const session = sessionStorage.getItem(tokenKey);
    const abort = new AbortController();
    (async () => {
      if (session) {
        try {
          const identity = await api<User>('/auth/me', { signal: abort.signal }, undefined, session);
          if (abort.signal.aborted) return;
          setToken(session); setUser(identity);
          if (requestOrganisationId) await refresh(session, requestOrganisationId, abort.signal);
        } catch {
          if (!abort.signal.aborted && sessionStorage.getItem(tokenKey) === session) sessionStorage.removeItem(tokenKey);
        }
      }
      if (invite && !abort.signal.aborted) {
        try {
          const details = await api<{name: string}>('/company-join/inspect', { ...json('POST', { token: invite }), signal: abort.signal });
          if (!abort.signal.aborted) setCompanyName(details.name);
        } catch (cause) {
          if (!abort.signal.aborted) {
            setInvalid(cause instanceof ApiError && cause.status === 404);
            setError(cause instanceof Error ? cause.message : 'Could not open the organisation link.');
          }
        }
      }
      if (!abort.signal.aborted) setReady(true);
    })();
    return () => abort.abort();
  }, [invite, joining, requestOrganisationId, refresh]);

  useEffect(() => {
    setCanIssue(false);
    if (joining || setupInvite || !token) return;
    const abort = new AbortController();
    api<{ canIssue: boolean }>('/organisations/company-setup-invites/capability', { signal: abort.signal }, undefined, token)
      .then(result => { if (!abort.signal.aborted) setCanIssue(result.canIssue); })
      .catch(() => {});
    return () => abort.abort();
  }, [joining, setupInvite, token]);

  const pendingId = request?.status === 'PENDING' ? request.organisation.id : '';
  useEffect(() => {
    if (!pendingId || !token) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => { void refresh(token, pendingId, controller.signal); }, 8000);
    return () => { window.clearInterval(timer); controller.abort(); };
  }, [pendingId, token, refresh]);

  async function action(run: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError('');
    try { await run(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not continue. Please try again.'); }
    finally { setBusy(false); }
  }

  function signOut() {
    sessionStorage.removeItem(tokenKey);
    setUser(null); setToken(''); setRequest(null); setError(''); setIssuedLink(''); setCopied(false);
  }

  return <main className="auth-shell">
    <div className="auth-brand"><div className="brand-mark">P</div><div><b>Product OS</b><span>Company workspace</span></div></div>
    <section className="auth-story">
      <div className="eyebrow">WORK TOGETHER</div>
      <h2>{joining ? (request?.organisation.name || companyName || 'Join your organisation') : 'Set up your organisation'}</h2>
      <p>{joining ? 'Join the company workspace with your work email. An authorised person will assign your role.' : setupInvite ? 'Sign in or create a work account using the email this setup link was sent to.' : 'Create a company workspace for your team. Use a company setup link or an approved owner account.'}</p>
    </section>
    <section className="auth-card">
      {!ready ? <p role="status">Opening your workspace…</p> : <>
        {error && <p className="alert error" role="alert">{error}</p>}
        {request ? <>
          <h1>{request.status === 'DECLINED' ? 'Request not approved' : request.status === 'APPROVED' ? 'Opening your company workspace…' : 'Waiting for your role'}</h1>
          <p>{request.status === 'DECLINED' ? 'Ask your company administrator if you need access.' : request.status === 'APPROVED' ? 'Your organisation has approved your access.' : 'Your request was sent. You won’t see company projects until your organisation approves your access and assigns your role.'}</p>
          {pendingId && <button className="secondary" disabled={busy} onClick={() => void action(() => refresh(token, pendingId))}>Check my status</button>}
        </> : invalid ? <h1>{joining ? 'Join link expired or invalid' : 'Company setup link is invalid'}</h1> : !user ? <>
          <h1>{mode === 'login' ? 'Sign in with your work account' : 'Create a work account'}</h1>
          <form className="stack" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); void action(async () => {
            const body = { email: form.get('email'), password: form.get('password'), ...(mode === 'register' ? { name: form.get('name') } : {}) };
            const res = await api<{ user: User; accessToken: string }>('/auth/' + mode, json('POST', body));
            sessionStorage.setItem(tokenKey, res.accessToken);
            setUser(res.user); setToken(res.accessToken);
            if (requestOrganisationId) await refresh(res.accessToken, requestOrganisationId);
          }); }}>
            {mode === 'register' && <label>Full name<input name="name" autoComplete="name" maxLength={120} required /></label>}
            <label>Work email<input name="email" type="email" autoComplete="username" required /></label>
            <label>Password<input name="password" type="password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} minLength={mode === 'register' ? 12 : 1} required /></label>
            <button className="primary" disabled={busy}>{mode === 'login' ? 'Sign in' : 'Create account'}</button>
          </form>
          <p className="switch-auth"><button className="link" onClick={() => { setError(''); setMode(mode === 'login' ? 'register' : 'login'); }}>{mode === 'login' ? 'I need an account' : 'I already have an account'}</button></p>
        </> : invite ? <>
          <h1>Join {companyName || 'your organisation'}</h1>
          <p>Signed in as <strong>{user.email}</strong>. Use your work account so your administrator can identify you.</p>
          <button className="primary" disabled={busy || !companyName} onClick={() => void action(async () => {
            const result = await api<JoinState>('/company-join/request', json('POST', { token: invite }), undefined, token);
            if (result.status === 'APPROVED') apply(result);
            else window.location.replace('/company-request/' + encodeURIComponent(result.organisation.id));
          })}>Request to join</button>
        </> : requestOrganisationId ? <h1>Company access status</h1> : <>
          <h1>Create a company workspace</h1>
          <p>Signed in as <strong>{user.email}</strong>. {setupInvite ? 'You can use this link once to create your company.' : 'Use a setup link or sign in as an approved company owner.'}</p>
          {!setupInvite && <details><summary>Need owner approval?</summary><p>Ask the Product OS operator to verify your authority and approve this account ID: <code>{user.id}</code>.</p></details>}
          <form className="stack" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); void action(async () => {
            const result = await api<{ organisation: { id:string } }>('/organisations', json('POST', { kind: 'company', name: form.get('name'), ...(setupInvite ? { setupInvite } : {}) }), undefined, token);
            window.location.replace('/?workspace=' + encodeURIComponent(result.organisation.id) + '&view=team');
          }); }}>
            <label>Company name<input name="name" minLength={2} maxLength={120} required /></label>
            <button className="primary" disabled={busy}>Create company workspace</button>
          </form>
        </>}
        {user && canIssue && <details>
          <summary>Invite a new company owner</summary>
          <p>This creates a separate company, not access to your company. Verify the recipient’s authority and work email before issuing a link. Send it privately to that exact email address. It expires in 72 hours and works once.</p>
          <form className="stack" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); void action(async () => {
            setIssuedLink(''); setCopied(false);
            const result = await api<{ token: string }>('/organisations/company-setup-invites', json('POST', { email: form.get('email'), recipientConfirmed: form.get('recipientConfirmed') === 'on' }), undefined, token);
            setIssuedLink(window.location.origin + '/company-setup#setup=' + encodeURIComponent(result.token));
          }); }}>
            <label>New owner’s email<input name="email" type="email" required maxLength={254} /></label>
            <label className="check-row"><input name="recipientConfirmed" type="checkbox" required /> I verified this email address and the recipient’s authority.</label>
            <button className="secondary" disabled={busy}>Generate company setup link</button>
          </form>
          {issuedLink && <div className="stack">
            <label>Company setup link<input readOnly value={issuedLink} onFocus={event => event.currentTarget.select()} /></label>
            <button className="secondary" type="button" disabled={busy} onClick={() => void action(async () => { await navigator.clipboard.writeText(issuedLink); setCopied(true); })}>Copy setup link</button>
            {copied && <p role="status">Setup link copied.</p>}
          </div>}
        </details>}
        {user && <p><button className="link" disabled={busy} onClick={signOut}>Use a different account</button></p>}
        {!joining && <p><a href="/">Use Product OS personally instead</a></p>}
      </>}
    </section>
  </main>;
}
