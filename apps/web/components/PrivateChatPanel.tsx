'use client';

import { useEffect, useRef, useState } from 'react';
import { api, json } from '@/lib/api';

type Person = { id: string; name: string | null; email: string };
type Chat = { id: string; peer: Person; lastMessageId: string | null; updatedAt: string; unread: boolean; following: boolean };
type Message = { id: string; senderId: string; body: string; createdAt: string };
type History = { chat: Chat; messages: Message[]; older: string | null };
const nameOf = (person: Person) => person.name || person.email;
const messageOf = (error: unknown) => error instanceof Error ? error.message : 'Private chat is unavailable.';

export default function PrivateChatPanel({ organisationId, token, userId, canWrite }: {
  organisationId: string; token: string; userId: string; canWrite: boolean;
}) {
  const [chats, setChats] = useState<Chat[]>([]), [people, setPeople] = useState<Person[]>([]);
  const [selected, setSelected] = useState(''), [peer, setPeer] = useState('');
  const [history, setHistory] = useState<History | null>(null), [message, setMessage] = useState('');
  const [search, setSearch] = useState(''), [query, setQuery] = useState('');
  const [revision, setRevision] = useState(0), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const pending = useRef<{ text: string; target: string; id: string } | null>(null);
  const loadedChat = history?.chat.id === selected ? history : null;

  useEffect(() => {
    const controller = new AbortController();
    const suffix = query ? '?' + new URLSearchParams({ search: query }) : '';
    api<Chat[]>('/private-chats' + suffix, { signal: controller.signal }, organisationId, token)
      .then(rows => { if (!controller.signal.aborted) { setChats(rows); setLoading(false); } })
      .catch(cause => { if (!controller.signal.aborted) { setChats([]); setError(messageOf(cause)); setLoading(false); } });
    return () => controller.abort();
  }, [organisationId, token, query, revision]);

  useEffect(() => {
    if (!canWrite) return;
    const controller = new AbortController();
    api<Person[]>('/private-chats/people', { signal: controller.signal }, organisationId, token)
      .then(rows => { if (!controller.signal.aborted) setPeople(rows); })
      .catch(cause => { if (!controller.signal.aborted) setError(messageOf(cause)); });
    return () => controller.abort();
  }, [organisationId, token, canWrite]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    const url = '/private-chats/' + encodeURIComponent(selected);
    api<History>(url, { signal: controller.signal }, organisationId, token)
      .then(async next => {
        if (controller.signal.aborted) return;
        setHistory(next);
        const throughMessageId = next.chat.lastMessageId;
        if (next.chat.unread && throughMessageId && next.messages.some(item => item.id === throughMessageId)) {
          await api(url + '/read', { ...json('PATCH', { throughMessageId }), signal: controller.signal }, organisationId, token);
          if (!controller.signal.aborted) setChats(rows => rows.map(row =>
            row.id === selected && row.lastMessageId === throughMessageId ? { ...row, unread: false } : row));
        }
      })
      .catch(cause => { if (!controller.signal.aborted) { setHistory(null); setError(messageOf(cause)); } });
    return () => controller.abort();
  }, [organisationId, token, selected, revision]);

  function refresh() { setError(''); setRevision(value => value + 1); }
  function choose(id: string) { setSelected(id); setHistory(null); setMessage(''); pending.current = null; setError(''); }

  async function send() {
    const body = message.trim(), target = selected || peer;
    if (!canWrite || busy || !target || !body || (selected && !loadedChat)) return;
    setBusy(true); setError('');
    if (pending.current?.text !== body || pending.current?.target !== target) pending.current = { text: body, target, id: crypto.randomUUID() };
    const payload = { body, clientId: pending.current.id, ...(selected ? {} : { peerId: peer }) };
    try {
      const result = await api<{ chatId: string }>(
        selected ? '/private-chats/' + encodeURIComponent(selected) + '/messages' : '/private-chats',
        json('POST', payload), organisationId, token,
      );
      pending.current = null; setMessage(''); setPeer(''); setSelected(result.chatId); refresh();
    } catch (cause) { setError(messageOf(cause)); }
    finally { setBusy(false); }
  }

  async function older() {
    if (!loadedChat?.older || busy) return;
    setBusy(true); setError('');
    try {
      const previous = await api<History>(
        '/private-chats/' + encodeURIComponent(selected) + '?' + new URLSearchParams({ before: loadedChat.older }), {}, organisationId, token);
      setHistory(state => state?.chat.id === selected
        ? { ...state, messages: [...previous.messages, ...state.messages], older: previous.older } : state);
    } catch (cause) { setError(messageOf(cause)); }
    finally { setBusy(false); }
  }

  async function follow() {
    if (!loadedChat || busy) return;
    setBusy(true); setError('');
    try {
      const result = await api<{ following: boolean }>('/private-chats/' + encodeURIComponent(selected) + '/follow',
        json('PATCH', { following: !loadedChat.chat.following }), organisationId, token);
      setHistory(state => state?.chat.id === selected ? { ...state, chat: { ...state.chat, following: result.following } } : state);
      setChats(rows => rows.map(row => row.id === selected ? { ...row, following: result.following } : row));
    } catch (cause) { setError(messageOf(cause)); }
    finally { setBusy(false); }
  }

  const unread = chats.filter(chat => chat.unread && chat.following).length;
  return <section className="workspace-intelligence" aria-labelledby="private-chat-title">
    <header className="toolbar">
      <div><div className="eyebrow">COMPANY / PARTICIPANTS ONLY</div><h2 id="private-chat-title">Private chat</h2>
        <p>Other Product OS users cannot open your messages. This is not end-to-end encryption. Keep project decisions in Team conversations.</p></div>
      <button type="button" className="secondary" onClick={refresh} disabled={busy}>Refresh private chats</button>
    </header>
    {error && <p className="alert error" role="alert">{error}</p>}
    <div className="content-grid">
      <section className="panel" aria-label="Private inbox">
        <h3>Private inbox</h3>
        <p className="muted" aria-live="polite">{unread ? `${unread} ${unread===1?'chat has':'chats have'} new messages` : 'No private inbox alerts'}{query ? ' in these results' : ''}.</p>
        <form className="stack" onSubmit={event => { event.preventDefault(); setQuery(search.trim()); }}>
          <label>Search your private chats<input value={search} onChange={event => setSearch(event.target.value)} maxLength={100} /></label>
          <div className="row-actions">
            <button className="secondary" type="submit">Search</button>
            {query && <button className="text-button" type="button" onClick={() => { setSearch(''); setQuery(''); }}>Clear search</button>}
          </div>
        </form>
        {loading ? <p role="status">Loading private chats…</p>
          : !chats.length ? <p className="muted">{query ? 'No matching private chats.' : 'No private chats yet.'}</p>
          : <div className="compact-list">{chats.map(chat => <button key={chat.id} type="button"
            aria-current={chat.id === selected ? 'true' : undefined} className="compact-item linked-task"
            disabled={busy} onClick={() => { if (chat.id !== selected) choose(chat.id); }}>
            <span className="work-item-copy"><b>{nameOf(chat.peer)}</b><small>{chat.unread ? 'Unread · ' : ''}{new Date(chat.updatedAt).toLocaleDateString()}</small></span>
          </button>)}</div>}
        {canWrite && <button type="button" className="secondary" disabled={busy} onClick={() => choose('')}>New private chat</button>}
      </section>
      <section className="panel" aria-label={loadedChat ? 'Private messages' : 'Start a private chat'}>
        {loadedChat ? <>
          <div className="panel-head"><h3>{nameOf(loadedChat.chat.peer)}</h3>
            <button className="text-button" type="button" disabled={busy} onClick={follow}>{loadedChat.chat.following ? 'Pause inbox alerts' : 'Resume inbox alerts'}</button>
          </div>
          {loadedChat.older && <button className="secondary" type="button" disabled={busy} onClick={older}>Load older messages</button>}
          <ol className="compact-list" aria-label="Messages">
            {loadedChat.messages.map(item => <li className="compact-item" key={item.id}><div>
              <b>{item.senderId === userId ? 'You' : nameOf(loadedChat.chat.peer)}</b>
              <small> {new Date(item.createdAt).toLocaleString()}</small>
              <p className="comment-body" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.body}</p>
            </div></li>)}
          </ol>
        </> : selected ? <p>Open a chat to read its messages.</p> : <h3>Start a private chat</h3>}
        {canWrite && (!selected || loadedChat) && <form className="stack" onSubmit={event => { event.preventDefault(); void send(); }}>
          {!selected && <label>Choose one teammate<select disabled={busy} value={peer} required onChange={event => { setPeer(event.target.value); pending.current = null; }}>
            <option value="">Select a teammate</option>
            {people.map(person => <option value={person.id} key={person.id}>{person.name ? `${person.name} (${person.email})` : person.email}</option>)}
          </select></label>}
          <label>Private message<textarea value={message} maxLength={5000} rows={3} disabled={busy} required onChange={event => setMessage(event.target.value)} /></label>
          <button className="primary" type="submit" disabled={busy || !message.trim() || (!selected && !peer)}>Send private message</button>
        </form>}
        <p className="muted">Text only. Private messages do not link records, share files, or send email or push alerts.</p>
      </section>
    </div>
  </section>;
}
