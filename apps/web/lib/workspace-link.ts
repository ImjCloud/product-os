export type WorkspaceLink = { organisationId: string; notificationId?: string; conversationId?: string; view?: 'notifications' | 'home' | 'team' };

/** URLs carry identifiers only. The API resolves current membership and record access after sign-in. */
export function readWorkspaceLink(href: string): WorkspaceLink | null {
  if (href.length > 4096) return null;
  try {
    const url = new URL(href);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    const params = url.searchParams;
    if (['workspace', 'notification', 'conversation', 'view'].some(key => params.getAll(key).length > 1)) return null;
    const organisationId = params.get('workspace');
    const notificationId = params.get('notification');
    const conversationId = params.get('conversation');
    const view = params.get('view');
    const id = /^[a-zA-Z0-9_-]{1,100}$/;
    if (!organisationId || !id.test(organisationId) || [notificationId, conversationId, view].filter(value => value !== null).length !== 1) return null;
    if (notificationId && id.test(notificationId)) return { organisationId, notificationId };
    if (conversationId && id.test(conversationId)) return { organisationId, conversationId };
    if (view === 'notifications' || view === 'home' || view === 'team') return { organisationId, view };
    return null;
  } catch { return null; }
}

export function clearWorkspaceLink() {
  const url = new URL(window.location.href);
  for (const key of ['workspace', 'notification', 'conversation', 'view']) url.searchParams.delete(key);
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}
