'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, api, json } from '@/lib/api';

type Person = { id: string; name: string | null };
type Member = { id?: string; userId?: string; user: { id?: string; name?: string | null; email?: string } };
export type ConversationRecordOption = { entityType: string; entityId: string; title: string };
type Context = ConversationRecordOption & { productId: string };
type Message = { id: string; body: string; createdAt: string; author: Person; mentionedUsers: Person[] };
type Summary = {
  id: string; productId: string; title: string; createdBy: Person; createdAt: string; updatedAt: string;
  resolvedAt: string | null; following: boolean; lastReadAt: string | null; unread: boolean; messageCount: number;
  lastMessage: Omit<Message, 'mentionedUsers'> | null; context: Context | null; contextUnavailable: boolean; canManage: boolean;
};
type MessagePage = { messages: Message[]; pagination: { pageSize: number; olderCursor: string | null; newerCursor: string | null; hasMore: boolean }; conversation?: Summary };
type Detail = MessagePage & { conversation: Summary };
type TopicPage = { conversations: Summary[]; pagination: { page: number; pageSize: number; total: number }; unreadCount: number };
type Draft = { body: string; mentionedUserIds: string[] };
type Props = {
  productId: string; organisationId: string; token: string; userId: string; canWrite: boolean; members: Member[];
  recordOptions?: ConversationRecordOption[]; focusRecordId?: string; revision?: number;
  onChanged?: () => Promise<void> | void; onOpenTarget: (entityType: string, entityId: string, productId?: string) => void;
};
const emptyDraft = (): Draft => ({ body: '', mentionedUserIds: [] });
const messageDate = (value: string) => new Date(value).toLocaleString();
const personName = (person?: { name?: string | null }) => person?.name || 'Workspace member';
const accessError = (error: unknown): error is ApiError => error instanceof ApiError && [401, 403, 404].includes(error.status);
function mergeMessages(current: Message[], incoming: Message[]) {
  return [...new Map([...current, ...incoming].map(message => [message.id, message])).values()]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

function Mentions({ members, currentUserId, selected, onChange, disabled }: {
  members: Member[]; currentUserId: string; selected: string[]; onChange: (ids: string[]) => void; disabled: boolean;
}) {
  const people = members.map(member => ({ id: member.userId || member.user.id || '', name: member.user.name || member.user.email || 'Workspace member' })).filter(person => person.id && person.id !== currentUserId);
  return <details className="conversation-mentions"><summary>Notify people{selected.length ? ` (${selected.length})` : ''}</summary>
    <label>Choose a teammate<select value="" disabled={disabled || selected.length >= 20} onChange={event => { if (event.target.value && !selected.includes(event.target.value)) onChange([...selected, event.target.value]); }}>
      <option value="">Select someone to mention…</option>{people.filter(person => !selected.includes(person.id)).map(person => <option value={person.id} key={person.id}>{person.name}</option>)}
    </select></label>
    <div className="row-actions">{selected.map(id => <button type="button" className="secondary small" key={id} disabled={disabled} aria-label={`Remove mention for ${people.find(person => person.id === id)?.name || 'workspace member'}`} onClick={() => onChange(selected.filter(value => value !== id))}>{people.find(person => person.id === id)?.name || 'Workspace member'} ×</button>)}</div>
    <small className="muted">Selected people receive an in-app notification. Up to 20 people per message.</small>
  </details>;
}

export default function ConversationsPanel({ productId, organisationId, token, userId, canWrite, members, recordOptions = [], focusRecordId, revision = 0, onChanged, onOpenTarget }: Props) {
  const scope = `${organisationId}:${productId}:${token}`, scopeRef = useRef(scope); scopeRef.current = scope;
  const [page, setPage] = useState(1), [status, setStatus] = useState('open');
  const [selectedId, setSelectedId] = useState(focusRecordId || '');
  const selectedRef = useRef(selectedId); selectedRef.current = selectedId;
  const [listRetry, setListRetry] = useState(0), [detailRetry, setDetailRetry] = useState(0);
  const [listSnapshot, setListSnapshot] = useState<{ key: string; data?: TopicPage; error?: string }>();
  const [detailSnapshot, setDetailSnapshot] = useState<{ scope: string; id: string; data?: Detail; error?: string }>();
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState(''), [updateError, setUpdateError] = useState('');
  const [creating, setCreating] = useState(false), [title, setTitle] = useState(''), [newDraft, setNewDraft] = useState<Draft>(emptyDraft);
  const [contextKey, setContextKey] = useState(''), [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [visible, setVisible] = useState(true), [nearBottom, setNearBottom] = useState(true);
  const nearBottomRef = useRef(true), forceScroll = useRef(false), scroller = useRef<HTMLDivElement>(null), heading = useRef<HTMLHeadingElement>(null);
  const preserveScroll = useRef<{ id: string; height: number; top: number } | null>(null);
  const detailController = useRef<AbortController | null>(null), pollController = useRef<AbortController | null>(null);
  const operation = useRef<{ scope: string; controller: AbortController } | null>(null);
  const attempts = useRef(new Map<string, { fingerprint: string; clientId: string }>());
  const readThrough = useRef(new Map<string, string>());
  const callbacks = useRef({ onChanged }); callbacks.current = { onChanged };
  const listKey = `${scope}:${page}:${status}`;
  const list = listSnapshot?.key === listKey ? listSnapshot.data : undefined;
  const listError = listSnapshot?.key === listKey ? listSnapshot.error : undefined;
  const detail = detailSnapshot?.scope === scope && detailSnapshot.id === selectedId ? detailSnapshot.data : undefined;
  const detailError = detailSnapshot?.scope === scope && detailSnapshot.id === selectedId ? detailSnapshot.error : undefined;
  const detailRef = useRef(detail); detailRef.current = detail;
  const draft = drafts[selectedId] || emptyDraft();
  const latestId = detail?.messages.at(-1)?.id;

  useEffect(() => {
    scopeRef.current = scope; setPage(1); setStatus('open'); setSelectedId(focusRecordId || ''); setListSnapshot(undefined); setDetailSnapshot(undefined);
    setCreating(false); setTitle(''); setNewDraft(emptyDraft()); setDrafts({}); setContextKey(''); setBusy(''); setError(''); setNotice(''); setUpdateError('');
    attempts.current.clear(); readThrough.current.clear(); nearBottomRef.current = true; setNearBottom(true);
    return () => { scopeRef.current = ''; detailController.current?.abort(); pollController.current?.abort(); operation.current?.controller.abort(); operation.current = null; };
  }, [scope]);
  useEffect(() => { if (focusRecordId) { setSelectedId(focusRecordId); setCreating(false); } }, [focusRecordId]);
  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState === 'visible'); onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  useEffect(() => {
    if (!visible || !productId) return;
    let stopped = false, timer: ReturnType<typeof setTimeout> | undefined, controller: AbortController | undefined;
    const load = async () => {
      try {
        if (operation.current) return;
        controller = new AbortController();
        const data = await api<TopicPage>(`/products/${productId}/conversations?page=${page}&status=${status}`, { signal: controller.signal }, organisationId, token);
        if (!stopped && !controller.signal.aborted && scopeRef.current === scope) setListSnapshot({ key: listKey, data });
      } catch (error) {
        if (!stopped && !controller?.signal.aborted && scopeRef.current === scope) setListSnapshot(current => ({ key: listKey, data: !accessError(error) && current?.key === listKey ? current.data : undefined, error: error instanceof Error ? error.message : 'Could not load conversations.' }));
      } finally { if (!stopped) timer = setTimeout(load, 30000); }
    };
    void load();
    return () => { stopped = true; controller?.abort(); if (timer) clearTimeout(timer); };
  }, [scope, productId, organisationId, token, page, status, listKey, listRetry, revision, visible]);
  useEffect(() => {
    if (list) setPage(value => Math.min(value, Math.max(1, Math.ceil(list.pagination.total / list.pagination.pageSize))));
  }, [list]);
  useEffect(() => {
    if (!selectedId) return;
    const controller = new AbortController(); detailController.current?.abort(); detailController.current = controller;
    setUpdateError('');
    api<Detail>(`/conversations/${selectedId}`, { signal: controller.signal }, organisationId, token)
      .then(data => {
        if (controller.signal.aborted || scopeRef.current !== scope || selectedRef.current !== selectedId || operation.current) return;
        setDetailSnapshot(current => {
          const previous = current?.scope === scope && current.id === selectedId ? current.data : undefined;
          return { scope, id: selectedId, data: previous ? { ...data, messages: mergeMessages(previous.messages, data.messages), pagination: { ...data.pagination, olderCursor: previous.messages.length > data.messages.length ? previous.pagination.olderCursor : data.pagination.olderCursor } } : data };
        });
      })
      .catch(error => { if (!controller.signal.aborted && scopeRef.current === scope && selectedRef.current === selectedId) setDetailSnapshot({ scope, id: selectedId, error: error instanceof Error ? error.message : 'Could not open this conversation.' }); });
    return () => controller.abort();
  }, [scope, selectedId, organisationId, token, detailRetry, revision]);
  useEffect(() => {
    if (detail?.conversation.id) heading.current?.focus({ preventScroll: true });
  }, [detail?.conversation.id]);
  useLayoutEffect(() => {
    const element = scroller.current; if (!element || !detail) return;
    const previous = preserveScroll.current;
    if (previous?.id === selectedId) { element.scrollTop = previous.top + element.scrollHeight - previous.height; preserveScroll.current = null; }
    else if (nearBottomRef.current || forceScroll.current) { element.scrollTop = element.scrollHeight; nearBottomRef.current = true; setNearBottom(true); }
    forceScroll.current = false;
  }, [detail?.messages, selectedId]);
  useEffect(() => {
    nearBottomRef.current = true; setNearBottom(true); preserveScroll.current = null; forceScroll.current = true; setError(''); setNotice('');
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId || !visible) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>, failures = 0;
    const poll = async () => {
      let delay = 8000;
      const current = detailRef.current;
      if (current && !operation.current) {
        const controller = new AbortController(); pollController.current = controller;
        try {
          const after = current.messages.at(-1)?.id;
          const result = await api<MessagePage>(`/conversations/${selectedId}/messages${after ? `?after=${encodeURIComponent(after)}` : ''}`, { signal: controller.signal }, organisationId, token);
          if (stopped || controller.signal.aborted || scopeRef.current !== scope || selectedRef.current !== selectedId || operation.current) return;
          failures = 0; setUpdateError('');
          setDetailSnapshot(snapshot => snapshot?.scope === scope && snapshot.id === selectedId && snapshot.data ? { ...snapshot, data: { ...snapshot.data, conversation: result.conversation || snapshot.data.conversation, messages: mergeMessages(snapshot.data.messages, result.messages), pagination: { ...snapshot.data.pagination, newerCursor: result.pagination.newerCursor } } } : snapshot);
          if (result.messages.length) setListRetry(value => value + 1);
          if (result.pagination.hasMore) delay = 1000;
        } catch (error) {
          if (!stopped && !controller.signal.aborted && scopeRef.current === scope && selectedRef.current === selectedId) {
            if (accessError(error)) { setDetailSnapshot({ scope, id: selectedId, error: error.message }); }
            else { failures += 1; delay = Math.min(60000, 8000 * 2 ** failures); setUpdateError('Updates are paused. We will retry automatically, or you can refresh now.'); }
          }
        }
      }
      if (!stopped) timer = setTimeout(poll, delay);
    };
    timer = setTimeout(poll, 8000);
    return () => { stopped = true; clearTimeout(timer); pollController.current?.abort(); };
  }, [scope, selectedId, organisationId, token, visible, detailRetry]);

  useEffect(() => {
    if (!detail?.conversation.unread || !latestId || !nearBottom || !visible || readThrough.current.get(selectedId) === latestId) return;
    const controller = new AbortController(); const through = latestId; readThrough.current.set(selectedId, through);
    api<{ lastReadAt: string }>(`/conversations/${selectedId}/read`, { ...json('PATCH', { throughMessageId: through }), signal: controller.signal }, organisationId, token)
      .then(result => {
        if (controller.signal.aborted || scopeRef.current !== scope || selectedRef.current !== selectedId) return;
        setDetailSnapshot(current => current?.scope === scope && current.id === selectedId && current.data ? { ...current, data: { ...current.data, conversation: { ...current.data.conversation, lastReadAt: result.lastReadAt, unread: current.data.messages.at(-1)?.id === through ? false : current.data.conversation.unread } } } : current);
        setListRetry(value => value + 1);
        void Promise.resolve().then(() => callbacks.current.onChanged?.()).catch(() => {});
      })
      .catch(error => {
        if (!controller.signal.aborted && scopeRef.current === scope) {
          if (readThrough.current.get(selectedId) === through) readThrough.current.delete(selectedId);
          if (accessError(error)) setDetailSnapshot({ scope, id: selectedId, error: error.message });
          else setUpdateError('Messages are open, but read status could not be saved. Refresh to try again.');
        }
      });
    return () => { controller.abort(); if (readThrough.current.get(selectedId) === through) readThrough.current.delete(selectedId); };
  }, [scope, selectedId, latestId, detail?.conversation.unread, nearBottom, visible, organisationId, token, detailRetry]);

  function retryId(key: string, payload: unknown) {
    const fingerprint = JSON.stringify(payload), previous = attempts.current.get(key);
    if (previous?.fingerprint === fingerprint) return previous.clientId;
    const clientId = crypto.randomUUID(); attempts.current.set(key, { fingerprint, clientId }); return clientId;
  }
  async function mutate(action: string, work: (signal: AbortSignal) => Promise<void>, notify = true) {
    if (operation.current) return;
    const controller = new AbortController(); operation.current = { scope, controller };
    detailController.current?.abort(); pollController.current?.abort(); setBusy(action); setError(''); setNotice('');
    try {
      await work(controller.signal);
      if (controller.signal.aborted || scopeRef.current !== scope) return;
      if (notify) { try { await callbacks.current.onChanged?.(); } catch { if (!controller.signal.aborted && scopeRef.current === scope) setNotice('Your change was saved. Refresh the workspace to update its summary.'); } }
    } catch (error) { if (!controller.signal.aborted && scopeRef.current === scope) setError(error instanceof Error ? error.message : 'Could not save your change.'); }
    finally {
      if (operation.current?.controller === controller) operation.current = null;
      if (scopeRef.current === scope) { setBusy(''); setListRetry(value => value + 1); setDetailRetry(value => value + 1); }
    }
  }
  async function createConversation(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!canWrite || !title.trim() || !newDraft.body.trim()) return;
    const context = recordOptions.find(option => `${option.entityType}:${option.entityId}` === contextKey);
    if (contextKey && !context) { setError('The selected record is no longer available. Choose another record or a general discussion.'); return; }
    const payload = { title: title.trim(), body: newDraft.body.trim(), mentionedUserIds: newDraft.mentionedUserIds, ...(context ? { contextType: context.entityType, contextId: context.entityId } : {}) };
    const clientId = retryId('new', payload), previousSelection = selectedId;
    await mutate('create', async signal => {
      const result = await api<{ created: boolean; conversation: Summary; message: Message }>(`/products/${productId}/conversations`, { ...json('POST', { ...payload, clientId }), signal }, organisationId, token);
      if (signal.aborted || scopeRef.current !== scope) return;
      attempts.current.delete('new'); setTitle(''); setNewDraft(emptyDraft()); setContextKey(''); setCreating(false); setStatus('open'); setPage(1);
      if (selectedRef.current === previousSelection) {
        setSelectedId(result.conversation.id); forceScroll.current = true;
        setDetailSnapshot({ scope, id: result.conversation.id, data: { conversation: result.conversation, messages: [result.message], pagination: { pageSize: 50, olderCursor: null, newerCursor: result.message.id, hasMore: false } } });
        setNotice('Conversation started.');
      }
    });
  }
  async function sendMessage(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!canWrite || !detail || detail.conversation.resolvedAt || !draft.body.trim()) return;
    const id = selectedId, payload = { body: draft.body.trim(), mentionedUserIds: draft.mentionedUserIds }, clientId = retryId(id, payload);
    await mutate('send', async signal => {
      const result = await api<{ created: boolean; message: Message; conversation?: Summary }>(`/conversations/${id}/messages`, { ...json('POST', { ...payload, clientId }), signal }, organisationId, token);
      if (signal.aborted || scopeRef.current !== scope) return;
      attempts.current.delete(id); setDrafts(current => ({ ...current, [id]: emptyDraft() })); if (selectedRef.current === id) forceScroll.current = true;
      setDetailSnapshot(current => current?.scope === scope && current.id === id && current.data ? { ...current, data: { ...current.data, conversation: result.conversation || current.data.conversation, messages: mergeMessages(current.data.messages, [result.message]), pagination: { ...current.data.pagination, newerCursor: result.message.id } } } : current);
      if (selectedRef.current === id) setNotice('Message sent.');
    });
  }
  async function olderMessages() {
    if (!detail?.pagination.olderCursor) return;
    const id = selectedId, before = detail.pagination.olderCursor;
    await mutate('history', async signal => {
      const result = await api<MessagePage>(`/conversations/${id}/messages?before=${encodeURIComponent(before)}`, { signal }, organisationId, token);
      if (signal.aborted || scopeRef.current !== scope || selectedRef.current !== id) return;
      if (scroller.current) preserveScroll.current = { id, height: scroller.current.scrollHeight, top: scroller.current.scrollTop };
      nearBottomRef.current = false; setNearBottom(false);
      setDetailSnapshot(current => current?.scope === scope && current.id === id && current.data ? { ...current, data: { ...current.data, conversation: result.conversation || current.data.conversation, messages: mergeMessages(current.data.messages, result.messages), pagination: { ...current.data.pagination, olderCursor: result.pagination.olderCursor } } } : current);
    }, false);
  }
  async function follow(following: boolean) {
    const id = selectedId;
    await mutate('follow', async signal => {
      const result = await api<{ following: boolean }>(`/conversations/${id}/follow`, { ...json('PATCH', { following }), signal }, organisationId, token);
      if (signal.aborted || scopeRef.current !== scope) return;
      setDetailSnapshot(current => current?.scope === scope && current.id === id && current.data ? { ...current, data: { ...current.data, conversation: { ...current.data.conversation, following: result.following } } } : current);
      if (selectedRef.current === id) setNotice(result.following ? 'You will be notified about replies.' : 'Reply notifications are off. Direct mentions will still reach you.');
    }, false);
  }
  async function resolveConversation(resolved: boolean) {
    const id = selectedId;
    await mutate('resolve', async signal => {
      const result = await api<{ conversation: Summary }>(`/conversations/${id}`, { ...json('PATCH', { resolved }), signal }, organisationId, token);
      if (signal.aborted || scopeRef.current !== scope) return;
      setDetailSnapshot(current => current?.scope === scope && current.id === id && current.data ? { ...current, data: { ...current.data, conversation: result.conversation } } : current);
      if (selectedRef.current === id) setNotice(resolved ? 'Conversation resolved.' : 'Conversation reopened.');
    });
  }
  const refresh = () => { setListRetry(value => value + 1); setDetailRetry(value => value + 1); };
  const pages = list ? Math.max(1, Math.ceil(list.pagination.total / list.pagination.pageSize)) : 1;

  return <section className="conversations-workspace">
    <div className="toolbar"><div><h2>Team conversations</h2><p>Keep decisions and discussion beside the work. Conversations are visible to everyone in this workspace.</p></div><div className="row-actions"><button type="button" className="secondary" disabled={!!busy} onClick={refresh}>Refresh conversations</button>{canWrite && <button type="button" className="primary" disabled={!!busy} aria-expanded={creating} onClick={() => setCreating(value => !value)}>{creating ? 'Close new conversation' : 'New conversation'}</button>}</div></div>
    {error && <p className="alert error" role="alert">{error}</p>}{notice && <p className="alert success" role="status">{notice}</p>}
    {creating && canWrite && <form className="panel stack conversation-new" onSubmit={createConversation}>
      <h3>Start a conversation</h3><label>Conversation title<input value={title} onChange={event => setTitle(event.target.value)} maxLength={180} required disabled={!!busy} /></label>
      <label>First message<textarea value={newDraft.body} onChange={event => setNewDraft(current => ({ ...current, body: event.target.value }))} maxLength={5000} required disabled={!!busy} rows={4} /></label>
      {recordOptions.length > 0 && <label>Linked record (optional)<select value={contextKey} onChange={event => setContextKey(event.target.value)} disabled={!!busy}><option value="">General team discussion</option>{recordOptions.map(option => <option key={`${option.entityType}:${option.entityId}`} value={`${option.entityType}:${option.entityId}`}>{option.title}</option>)}</select></label>}
      <Mentions members={members} currentUserId={userId} selected={newDraft.mentionedUserIds} onChange={mentionedUserIds => setNewDraft(current => ({ ...current, mentionedUserIds }))} disabled={!!busy} />
      <p className="muted small-text">Visible to workspace members. Keep private notes in Personal Tracking.</p>
      <div><button className="primary" disabled={!!busy || !title.trim() || !newDraft.body.trim()}>{busy === 'create' ? 'Starting…' : 'Start conversation'}</button></div>
    </form>}
    <div className="conversation-layout">
      <section className="panel conversation-topics" aria-label="Conversation topics">
        <div className="panel-head"><h3>Conversations</h3><label className="small-text">Show<select aria-label="Show conversations" value={status} disabled={!!busy} onChange={event => { setStatus(event.target.value); setPage(1); }}><option value="open">Open</option><option value="all">All</option><option value="resolved">Resolved</option></select></label></div>
        {listError && <div className="alert error" role="alert">{listError}<button type="button" className="text-button" onClick={() => setListRetry(value => value + 1)}>Retry conversations</button></div>}
        {!list && !listError && <p role="status">Loading conversations…</p>}
        {list && <><p className="small-text muted">{list.pagination.total} conversations · {list.unreadCount} unread</p><div className="compact-list">{list.conversations.map(conversation => <button type="button" key={conversation.id} className={`conversation-topic${selectedId === conversation.id ? ' is-selected' : ''}${conversation.unread ? ' is-unread' : ''}`} aria-current={selectedId === conversation.id ? 'true' : undefined} disabled={!!busy} onClick={() => { setSelectedId(conversation.id); setCreating(false); }}>
          <span className="conversation-topic-title">{conversation.unread && <span className="priority-dot high" aria-label="Unread" />}<strong>{conversation.title}</strong></span>
          <small>{conversation.resolvedAt ? 'Resolved' : 'Open'} · {conversation.messageCount} {conversation.messageCount === 1 ? 'message' : 'messages'}</small>
          {conversation.lastMessage && <span className="conversation-excerpt">{personName(conversation.lastMessage.author)}: {conversation.lastMessage.body.slice(0, 150)}</span>}
        </button>)}{!list.conversations.length && <p className="empty-line">{status === 'resolved' ? 'No resolved conversations yet.' : status === 'open' ? 'No open conversations. Start one when the team needs to discuss something.' : 'No conversations yet.'}</p>}</div>
          {pages > 1 && <nav className="release-work-pages" aria-label="Conversation pages"><button type="button" className="secondary" disabled={page <= 1 || !!busy} onClick={() => setPage(value => value - 1)}>Previous</button><span>Page {page} of {pages}</span><button type="button" className="secondary" disabled={page >= pages || !!busy} onClick={() => setPage(value => value + 1)}>Next</button></nav>}
        </>}
      </section>
      <section className="panel conversation-detail" aria-label="Conversation messages">
        {!selectedId && <div className="conversation-empty"><h3>Keep the conversation connected</h3><p>Choose a conversation to read the messages, or start one for this product.</p></div>}
        {selectedId && !detail && !detailError && <p role="status">Opening conversation…</p>}
        {detailError && <div className="alert error" role="alert">{detailError}<button type="button" className="secondary" onClick={() => setDetailRetry(value => value + 1)}>Try opening again</button></div>}
        {detail && <>
          <div className="panel-head"><div><h3 ref={heading} tabIndex={-1} id={`conversation-record-${detail.conversation.id}`}>{detail.conversation.title}</h3><p>{detail.conversation.resolvedAt ? 'Resolved' : 'Open'} · Started by {personName(detail.conversation.createdBy)}</p></div>{canWrite && detail.conversation.canManage && <button type="button" className="secondary" disabled={!!busy} onClick={() => resolveConversation(!detail.conversation.resolvedAt)}>{detail.conversation.resolvedAt ? 'Reopen conversation' : 'Resolve conversation'}</button>}</div>
          <div className="conversation-controls"><label className="check-row"><input type="checkbox" checked={detail.conversation.following} disabled={!!busy} onChange={event => follow(event.target.checked)} /><span>Notify me about replies</span></label>{detail.conversation.context && <button type="button" className="text-button" onClick={() => onOpenTarget(detail.conversation.context!.entityType, detail.conversation.context!.entityId, detail.conversation.context!.productId)}>Open linked record: {detail.conversation.context.title} →</button>}{detail.conversation.contextUnavailable && <span className="small-text muted">The linked record is no longer available.</span>}</div>
          {updateError && <p className="alert" role="status">{updateError}<button type="button" className="text-button" onClick={refresh}>Refresh now</button></p>}
          <div className="conversation-messages" ref={scroller} aria-label="Message history" tabIndex={0} onScroll={event => { const element = event.currentTarget; const next = element.scrollHeight - element.scrollTop - element.clientHeight < 80; nearBottomRef.current = next; setNearBottom(next); }}>
            {detail.pagination.olderCursor && <button type="button" className="secondary conversation-older" disabled={!!busy} onClick={olderMessages}>{busy === 'history' ? 'Loading older messages…' : 'Load older messages'}</button>}
            {detail.messages.map(message => <article className={`conversation-message${message.author.id === userId ? ' is-own' : ''}`} id={`conversation-message-${message.id}`} key={message.id}>
              <div className="conversation-message-meta"><strong>{message.author.id === userId ? 'You' : personName(message.author)}</strong><time dateTime={message.createdAt}>{messageDate(message.createdAt)}</time></div><p className="comment-body">{message.body}</p>
              {!!message.mentionedUsers?.length && <p className="small-text muted">Notified: {message.mentionedUsers.map(personName).join(', ')}</p>}
            </article>)}
          </div>
          {!nearBottom && <button type="button" className="text-button" onClick={() => { if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; nearBottomRef.current = true; setNearBottom(true); }}>Jump to latest messages ↓</button>}
          {detail.conversation.resolvedAt ? <p className="alert">This conversation is resolved.{canWrite && detail.conversation.canManage ? ' Reopen it to continue the discussion.' : ''}</p> : canWrite ? <form className="stack conversation-composer" onSubmit={sendMessage}>
            <label>Reply<textarea value={draft.body} onChange={event => { const body = event.target.value; setDrafts(current => ({ ...current, [selectedId]: { ...(current[selectedId] || emptyDraft()), body } })); }} required maxLength={5000} rows={3} disabled={!!busy} placeholder="Write a message for the team…" /></label>
            <Mentions members={members} currentUserId={userId} selected={draft.mentionedUserIds} onChange={mentionedUserIds => setDrafts(current => ({ ...current, [selectedId]: { ...(current[selectedId] || emptyDraft()), mentionedUserIds } }))} disabled={!!busy} />
            <div className="row-actions"><button className="primary" disabled={!!busy || !draft.body.trim()}>{busy === 'send' ? 'Sending…' : 'Send message'}</button><span className="muted small-text">Visible to workspace members.</span></div>
          </form> : <p className="small-text muted">Your workspace role can read conversations and follow replies.</p>}
          <p className="muted small-text">Messages refresh while this page is open.</p>
        </>}
      </section>
    </div>
  </section>;
}
