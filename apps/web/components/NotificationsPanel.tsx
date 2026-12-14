'use client';

import { useEffect, useRef, useState } from 'react';
import { api, json } from '@/lib/api';
import type { TaskUpdate } from '@/lib/task-updates';
import { workTabForEntity, workKindForEntity, type OpenWork, type WorkTarget } from '@/lib/work-links';

type Notification = { id: string; type?: string; title: string; body: string; entityType: string | null; entityId: string | null; readAt: string | null; acknowledgedAt?: string | null; requiresAcknowledgement?: boolean; createdAt: string };
type Inbox = { notifications: Notification[]; unreadCount: number; awaitingAcknowledgement?: number; pagination: { page: number; pageSize: number; total: number } };

export default function NotificationsPanel({ organisationId, token, revision, focusRecordId, onChanged, onNavigate, openOnly, onTaskUpdate }:  {
  organisationId: string; token: string; revision: number; focusRecordId?: string;
  onChanged: () => Promise<void> | void; onNavigate: OpenWork; openOnly?: readonly string[]; onTaskUpdate?: (target:WorkTarget, type:TaskUpdate['type'])=>void;
}) {
  const [page, setPage] = useState(1), [retry, setRetry] = useState(0);
  const [snapshot, setSnapshot] = useState<{ key: string; data?: Inbox; error?: string } | null>(null);
  const [busy, setBusy] = useState(''), [notice, setNotice] = useState('');
  const scope = `${organisationId}:${token}`, scopeRef = useRef(scope);
  scopeRef.current = scope;
  useEffect(() => { scopeRef.current = scope; return () => { scopeRef.current = ''; }; }, [scope]);
  const key = `${scope}:${revision}:${page}:${retry}`;
  const data = snapshot?.key === key ? snapshot.data : undefined;
  const error = snapshot?.key === key ? snapshot.error : undefined;
  useEffect(() => { setPage(1); setSnapshot(null); setBusy(''); setNotice(''); }, [scope]);
  useEffect(() => {
    const controller = new AbortController();
    api<Inbox>(`/notifications/inbox?page=${page}`, { signal: controller.signal }, organisationId, token)
      .then(data => { if (!controller.signal.aborted) setSnapshot({ key, data }); })
      .catch(error => { if (!controller.signal.aborted) setSnapshot({ key, error: error instanceof Error ? error.message : 'Could not load your updates.' }); });
    return () => controller.abort();
  }, [key, page, organisationId, token]);
  useEffect(() => {
    if (!data) return;
    setPage(value => Math.min(value, Math.max(1, Math.ceil(data.pagination.total / data.pagination.pageSize))));
    if (focusRecordId) document.getElementById(`notification-record-${focusRecordId}`)?.focus();
  }, [data, focusRecordId]);

  async function act(notification: Notification | null, mode: 'read' | 'open' | 'acknowledge' = 'read') {
    if (busy) return;
    const currentScope = scope;
    setBusy(notification?.id || 'all'); setNotice('');
    try {
      let target: WorkTarget | null = null;
      if (mode === 'open' && notification) {
        const resolved = await api<{ available: boolean; target: WorkTarget | null }>(`/notifications/${notification.id}/target`, {}, organisationId, token);
        target = resolved.available ? resolved.target : null;
        if (!target || !workTabForEntity(target.entityType)) throw new Error('This update has no available linked record.');
      }
      await api(notification ? `/notifications/${notification.id}/${mode === 'acknowledge' ? 'acknowledge' : 'read'}` : '/notifications/read-all', json(notification ? 'PATCH' : 'POST', {}), organisationId, token);
      if (scopeRef.current !== currentScope) return;
      try { await onChanged(); } catch { if (scopeRef.current === currentScope) { setRetry(value => value + 1); setNotice('Read status saved. Refresh the workspace to update its summary.'); } }
      if (scopeRef.current !== currentScope) return;
      if (mode === 'acknowledge') setNotice('Acknowledgement saved.');
      if (target?.entityType==='ActionItem'&&onTaskUpdate&&(notification?.type==='ACTION_ASSIGNED'||notification?.type==='TASK_REVIEW_REQUESTED')) onTaskUpdate(target,notification.type);
      else if (target) onNavigate(notification?.type === 'PROJECT_ANALYSIS_ASSIGNED' ? 'Requirements' : workTabForEntity(target.entityType)!, target.entityType === 'PersonalTracker' || notification?.type === 'PROJECT_ANALYSIS_ASSIGNED' ? undefined : target.entityId, target.productId, target.entityType === 'PersonalTracker' ? target.entityId : target.trackerId, workKindForEntity(target.entityType));
    } catch (error) { if (scopeRef.current === currentScope) setNotice(error instanceof Error ? error.message : 'Could not open this update.'); }
    finally { if (scopeRef.current === currentScope) setBusy(''); }
  }

  const pages = data ? Math.max(1, Math.ceil(data.pagination.total / data.pagination.pageSize)) : 1;
  return <section className="workspace-intelligence notifications-panel">
    <div className="toolbar"><div><h2>Notifications</h2><p>Assignments and activity across this workspace. Linked updates open the correct product.</p></div><div className="row-actions"><button className="secondary" disabled={!data?.unreadCount || !!busy} onClick={() => act(null)}>Mark all as read</button><button className="secondary" disabled={!!busy} onClick={() => setRetry(value => value + 1)}>Refresh updates</button></div></div>
    {notice && <p className="alert" role="status">{notice}</p>}
    {error && <div className="alert error" role="alert">{error}<button className="secondary" onClick={() => setRetry(value => value + 1)}>Try again</button></div>}
    {!data && !error && <p role="status">Loading updates…</p>}
    {data && <><p className="small-text">{data.unreadCount} unread · {data.pagination.total} updates{data.awaitingAcknowledgement ? ` · ${data.awaitingAcknowledgement} to acknowledge` : ''}</p><div className="panel compact-list">{data.notifications.map(notification => <article id={`notification-record-${notification.id}`} tabIndex={-1} className={`compact-item ${focusRecordId === notification.id ? 'record-focused' : ''}`} key={notification.id}>
      <span className={`priority-dot ${notification.readAt ? '' : 'urgent'}`} /><div className="work-item-copy"><b>{notification.title}</b><small>{notification.body} · {new Date(notification.createdAt).toLocaleString()}</small>{notification.requiresAcknowledgement&&<small>{notification.acknowledgedAt?'Acknowledged':'Acknowledgement needed'}</small>}</div>
      <div className="row-actions">{notification.entityId && notification.entityType && (!openOnly || openOnly.includes(notification.entityType)) && workTabForEntity(notification.entityType) && <button className="text-button" disabled={!!busy} onClick={() => act(notification, 'open')}>Open record</button>}{!notification.readAt && <button className="text-button" disabled={!!busy} onClick={() => act(notification)}>Mark read</button>}{notification.requiresAcknowledgement&&!notification.acknowledgedAt&&<button className="secondary small" disabled={!!busy} onClick={() => act(notification, 'acknowledge')}>Acknowledge</button>}</div>
    </article>)}{!data.notifications.length && <p className="empty-line">You’re all caught up. No notifications yet.</p>}</div>
    {pages > 1 && <nav className="release-work-pages" aria-label="Notification pages"><button className="secondary" disabled={page <= 1 || !!busy} onClick={() => setPage(value => value - 1)}>Previous updates</button><span>Page {page} of {pages}</span><button className="secondary" disabled={page >= pages || !!busy} onClick={() => setPage(value => value + 1)}>Next updates</button></nav>}</>}
  </section>;
}
