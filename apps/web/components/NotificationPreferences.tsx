'use client';

import { useEffect, useRef, useState } from 'react';
import { api, json } from '@/lib/api';

type Settings = {
  emailEnabled: boolean; emailVerified: boolean; emailAddress: string; emailAvailable: boolean;
  verificationPending: boolean; retryAfterSeconds: number;
  delivery: { pending: number; failed: number; lastSentAt: string | null };
};
type Props = { organisationId: string; token: string; revision?: number };

export default function NotificationPreferences({ organisationId, token, revision = 0 }: Props) {
  const scope = `${organisationId}:${token}`, currentScope = useRef(scope);
  currentScope.current = scope;
  const [snapshot, setSnapshot] = useState<{ scope: string; data?: Settings; error?: string }>();
  const [retry, setRetry] = useState(0), [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(''), [error, setError] = useState(''), [code, setCode] = useState('');
  const [retryAt, setRetryAt] = useState(0), [now, setNow] = useState(Date.now());
  const operation = useRef<AbortController | null>(null), loadController = useRef<AbortController | null>(null);
  const data = snapshot?.scope === scope ? snapshot.data : undefined;
  const loadError = snapshot?.scope === scope ? snapshot.error : undefined;
  const seconds = Math.max(0, Math.ceil((retryAt - now) / 1000));

  useEffect(() => {
    currentScope.current = scope; setSnapshot(undefined); setBusy(''); setNotice(''); setError(''); setCode(''); setRetryAt(0);
    return () => { currentScope.current = ''; operation.current?.abort(); operation.current = null; };
  }, [scope]);
  useEffect(() => {
    if (operation.current) return;
    const controller = new AbortController(); loadController.current = controller;
    api<Settings>('/notification-settings', { signal: controller.signal }, organisationId, token)
      .then(value => {
        if (controller.signal.aborted || currentScope.current !== scope) return;
        setSnapshot({ scope, data: value }); setRetryAt(Date.now() + value.retryAfterSeconds * 1000); setNow(Date.now());
      })
      .catch(error => { if (!controller.signal.aborted && currentScope.current === scope) setSnapshot({ scope, error: error instanceof Error ? error.message : 'Could not load email preferences.' }); });
    return () => controller.abort();
  }, [scope, organisationId, token, retry, revision]);
  useEffect(() => {
    if (!retryAt) return;
    const timer = window.setInterval(() => { const next = Date.now(); setNow(next); if (next >= retryAt) window.clearInterval(timer); }, 1000);
    return () => window.clearInterval(timer);
  }, [retryAt]);

  async function update(path: string, body: unknown, action: string) {
    if (operation.current) return;
    const controller = new AbortController(); operation.current = controller; loadController.current?.abort();
    setBusy(action); setNotice(''); setError('');
    try {
      const value = await api<Settings>(path, { ...json(path.endsWith('/verify') ? 'POST' : 'PATCH', body), signal: controller.signal }, organisationId, token);
      if (controller.signal.aborted || currentScope.current !== scope) return;
      setSnapshot({ scope, data: value }); setRetryAt(Date.now() + value.retryAfterSeconds * 1000); setNow(Date.now());
      if (action === 'verify') { setCode(''); setNotice('Email address verified. You can now turn on email updates.'); }
      else setNotice(value.emailEnabled ? 'Email updates are on for this workspace.' : 'Email updates are off. Your in-app notifications remain available.');
    } catch (error) { if (!controller.signal.aborted && currentScope.current === scope) setError(error instanceof Error ? error.message : 'Could not save your preference.'); }
    finally { if (operation.current === controller) { operation.current = null; if (currentScope.current === scope) setBusy(''); } }
  }
  async function requestCode() {
    if (operation.current || seconds > 0) return;
    const controller = new AbortController(); operation.current = controller; loadController.current?.abort();
    setBusy('request'); setNotice(''); setError('');
    try {
      const result = await api<{ sent: boolean; expiresInSeconds: number; retryAfterSeconds: number }>('/notification-settings/verify-request', { ...json('POST', {}), signal: controller.signal }, organisationId, token);
      if (controller.signal.aborted || currentScope.current !== scope) return;
      if (!result.sent) throw new Error('The verification email could not be sent. Please try again.');
      setSnapshot(current => current?.scope === scope && current.data ? { scope, data: { ...current.data, verificationPending: true } } : current);
      setRetryAt(Date.now() + result.retryAfterSeconds * 1000); setNow(Date.now());
      setNotice('Check your email for the verification code. It expires in 15 minutes.');
    } catch (error) { if (!controller.signal.aborted && currentScope.current === scope) setError(error instanceof Error ? error.message : 'Could not send a verification code.'); }
    finally { if (operation.current === controller) { operation.current = null; if (currentScope.current === scope) setBusy(''); } }
  }

  return <details className="panel notification-preferences">
    <summary><strong>Email notifications</strong><span className="muted small-text">{data ? data.emailEnabled ? 'On' : 'Off' : 'Your preferences'}</span></summary>
    <div className="stack">
      <p className="muted">Keep important mentions, replies and work updates within reach. In-app notifications are always available.</p>
      {loadError && <div className="alert error" role="alert">{loadError}<button type="button" className="secondary" onClick={() => setRetry(value => value + 1)}>Retry email preferences</button></div>}
      {!data && !loadError && <p role="status">Loading email preferences…</p>}
      {data && <>
        <p className="small-text">{data.emailAddress} · {data.emailVerified ? 'Verified' : 'Verification needed'}</p>
        {!data.emailAvailable && <p className="alert" role="status">Email delivery is not connected yet. You can continue using in-app notifications.</p>}
        <label className="check-row"><input type="checkbox" checked={data.emailEnabled} disabled={!!busy || (!data.emailEnabled && (!data.emailAvailable || !data.emailVerified))} onChange={event => update('/notification-settings', { emailEnabled: event.target.checked }, 'preference')} /><span>Email me about important updates</span></label>
        {!data.emailVerified && data.emailAvailable && <div className="stack">
          <p className="small-text">Verify your address once before turning on email updates.</p>
          <div><button type="button" className="secondary" disabled={!!busy || seconds > 0} onClick={requestCode}>{busy === 'request' ? 'Sending code…' : seconds > 0 ? `Resend code in ${seconds}s` : data.verificationPending ? 'Resend verification code' : 'Send verification code'}</button></div>
          {data.verificationPending && <form className="notification-verification" onSubmit={event => { event.preventDefault(); if (/^\d{6}$/.test(code)) update('/notification-settings/verify', { code }, 'verify'); }}>
            <label>Email verification code<input value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} required disabled={!!busy} /></label>
            <button className="primary" disabled={!!busy || !/^\d{6}$/.test(code)}>{busy === 'verify' ? 'Verifying…' : 'Verify email'}</button>
          </form>}
        </div>}
        {data.delivery.pending > 0 && <p className="small-text">{data.delivery.pending} email {data.delivery.pending === 1 ? 'update is' : 'updates are'} waiting to be sent.</p>}
        {data.delivery.failed > 0 && <p className="small-text">Some email updates could not be sent. Their in-app notifications remain available.</p>}
        {data.delivery.lastSentAt && <p className="small-text muted">Last email sent {new Date(data.delivery.lastSentAt).toLocaleString()}.</p>}
        <div><button type="button" className="text-button" disabled={!!busy} onClick={() => setRetry(value => value + 1)}>Refresh email status</button></div>
      </>}
      {error && <p className="alert error" role="alert">{error}</p>}
      {notice && <p className="alert success" role="status">{notice}</p>}
    </div>
  </details>;
}
