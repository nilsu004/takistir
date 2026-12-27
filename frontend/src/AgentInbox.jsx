import { useState, useEffect, useRef } from 'react';
import { useStore } from './store-context.js';
import { api } from './api.js';
import { useApiResource } from './use-api-resource.js';
import { mergeMessages, sendSupportMessage, subscribe } from './support.js';
import { money } from './data.js';
import { EmptyState } from './components.jsx';
import { ChatAttachments } from './ChatAttachments.jsx';
import { isClosedChat } from './support-attachments.js';
import './agent.css';

const root = '/support/conversations';
const timestamp = (value) =>
  new Date(value).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

export default function AgentInbox() {
  const { user } = useStore();
  if (user?.role !== 'support-agent')
    return (
      <main className="container page">
        <EmptyState
          title="Support agent access required"
          href={user ? '#/' : '#/login?next=/support'}
          action={user ? 'Back to home' : 'Sign in'}
        />
      </main>
    );
  return <Inbox key={user.id} agent={user.id} />;
}

function Inbox({ agent }) {
  const [lists, setLists] = useState(null);
  const [selected, select] = useState(null);
  const [closedChat, setClosedChat] = useState(null);
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    async function load() {
      try {
        const [waiting, mine] = await Promise.all(
          ['queue', 'assigned'].map((path) =>
            api(root + '/' + path, { signal }),
          ),
        );
        if (signal.aborted) return;
        setLists({
          queue: waiting.conversations,
          assigned: mine.conversations,
        });
        setLoadError('');
      } catch (e) {
        if (!signal.aborted) {
          setLoadError(e.message);
          if ([401, 403].includes(e.status)) setLists(null);
        }
      } finally {
        if (!signal.aborted) timer = setTimeout(load, 5000);
      }
    }
    load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [revision]);
  async function act(id, action) {
    if (busy) return;
    if (
      action === 'close' &&
      !window.confirm(
        'Close this conversation? You will no longer be able to reply.',
      )
    )
      return;
    setBusy(true);
    setError('');
    try {
      await api(root + '/' + id + '/' + action, { method: 'POST' });
      setClosedChat(action === 'close' ? chat : null);
      select(action === 'claim' ? id : null);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
      refresh((n) => n + 1);
    }
  }
  const chat = closedChat || lists?.assigned.find((row) => row.id === selected);
  return (
    <main className="container page desk">
      <header>
        <h1>Support inbox</h1>
        <div className="button-row">
          <a className="text-button" href="#/catalog">
            View storefront ↗
          </a>
          <button onClick={() => refresh((n) => n + 1)}>Refresh inbox ↻</button>
        </div>
      </header>
      {(error || loadError) && <p role="alert">{error || loadError}</p>}
      {!lists && !loadError && <p role="status">Loading conversations…</p>}
      {lists && (
        <div className="desk-grid">
          <aside aria-label="Conversations">
            <h2>Waiting · {lists.queue.length}</h2>
            {!lists.queue.length && (
              <p>No chats waiting. New requests appear here automatically.</p>
            )}
            {lists.queue.map((row, i) => (
              <button
                className="desk-row"
                disabled={busy || uploading}
                key={row.id}
                onClick={() => act(row.id, 'claim')}
              >
                <strong>Request {i + 1}</strong>
                <small>{timestamp(row.createdAt)}</small>
                <b>Claim chat →</b>
              </button>
            ))}
            <h2>My chats · {lists.assigned.length}</h2>
            {!lists.assigned.length && (
              <p>Claim a request to start replying.</p>
            )}
            {lists.assigned.map((row) => (
              <button
                key={row.id}
                disabled={busy || uploading}
                className="desk-row"
                aria-pressed={selected === row.id}
                onClick={() => {
                  setClosedChat(null);
                  select(row.id);
                  setError('');
                }}
              >
                <strong>{row.customerName || 'Guest'}</strong>
                <small>
                  {timestamp(row.createdAt)} · #{String(row.id).slice(-6)}
                </small>
              </button>
            ))}
          </aside>
          {chat ? (
            <>
              <Thread
                key={chat.id}
                chat={chat}
                busy={busy}
                uploading={uploading}
                setUploading={setUploading}
                closed={Boolean(closedChat)}
                close={() => act(chat.id, 'close')}
              />
              {!closedChat && (
                <Context key={'context' + chat.id} id={chat.id} agent={agent} />
              )}
            </>
          ) : (
            <section className="desk-empty">
              <h2>{selected ? 'Chat unavailable' : 'Select a conversation'}</h2>
              <p>
                Claim a waiting request or open one of your chats to see
                messages and customer details.
              </p>
            </section>
          )}
        </div>
      )}
    </main>
  );
}

function Thread({ chat, busy, close, closed, uploading, setUploading }) {
  const [rows, setRows] = useState([]);
  const [status, setStatus] = useState('Connecting…');
  const [retry, reconnect] = useState(0);
  const [draft, write] = useState('');
  const [sending, setSending] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const readOnly = closed || unavailable || status === 'Unavailable';
  const [error, setError] = useState('');
  const pending = useRef(null);
  const log = useRef(null);
  useEffect(() => {
    if (closed || unavailable) return;
    return subscribe(
      chat.id,
      (m) => setRows((old) => mergeMessages(old, m)),
      setStatus,
    );
  }, [chat.id, retry, closed, unavailable]);
  useEffect(() => {
    log.current.scrollTop = log.current.scrollHeight;
  }, [rows.length]);
  function receive(message) {
    setRows((old) => mergeMessages(old, [message]));
  }
  async function send(event) {
    event.preventDefault();
    const body = draft.trim();
    if (!body || sending || busy || uploading || readOnly) return;
    setSending(true);
    setError('');
    try {
      if (pending.current?.body !== body)
        pending.current = { key: crypto.randomUUID(), body };
      const message = await sendSupportMessage(chat.id, pending.current);
      receive(message);
      pending.current = null;
      write('');
    } catch (e) {
      if (isClosedChat(e) || e.status === 404) setUnavailable(true);
      setError(e.message);
    } finally {
      setSending(false);
    }
  }
  return (
    <section className="desk-thread" data-closed={closed}>
      <header>
        <div>
          <h2>{chat.customerName || 'Guest'}</h2>
          <small role="status" data-live={!readOnly && status === 'Connected'}>
            {closed ? 'Closed' : unavailable ? 'Unavailable' : status}
          </small>
          {!closed &&
            !unavailable &&
            ['Unavailable', 'Disconnected'].includes(status) && (
              <button onClick={() => reconnect((n) => n + 1)}>Reconnect</button>
            )}
        </div>
        {!readOnly && (
          <button disabled={busy || sending || uploading} onClick={close}>
            Close chat
          </button>
        )}
      </header>
      <div role="log" aria-label="Conversation" ref={log}>
        {!rows.length && status === 'Connected' && (
          <p>Waiting for a message…</p>
        )}
        {rows.map((m) => (
          <p key={m.id} className={m.senderKind === 'agent' ? 'outgoing' : ''}>
            <small>
              {m.senderKind === 'agent' ? 'You' : chat.customerName || 'Guest'}
            </small>
            {m.body}
          </p>
        ))}
      </div>
      <ChatAttachments
        id={chat.id}
        agent
        messages={rows}
        onMessage={receive}
        onUnavailable={() => setUnavailable(true)}
        disabled={busy || sending}
        closed={readOnly}
        uploading={uploading}
        setUploading={setUploading}
      />
      {!readOnly && (
        <form onSubmit={send}>
          <textarea
            aria-label="Reply"
            placeholder="Write a reply…"
            maxLength={2000}
            disabled={sending || busy}
            value={draft}
            onChange={(e) => write(e.target.value)}
          />
          <button disabled={busy || sending || uploading || !draft.trim()}>
            {sending ? 'Sending…' : 'Send'}
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function Context({ id, agent }) {
  const { data, loading, error, reload } = useApiResource(
    root + '/' + id + '/context',
    agent,
  );
  return (
    <aside aria-label="Customer details">
      <header>
        <h2>Customer</h2>
        <button onClick={reload} disabled={loading}>
          Refresh
        </button>
      </header>
      {loading && <p>Loading details…</p>}
      {error && <p role="alert">{error.message}</p>}
      {data?.guest && (
        <p>Guest conversation. No account details are available.</p>
      )}
      {data && !data.guest && (
        <>
          <p>
            <strong>{data.profile.name}</strong>
            <br />
            {data.profile.email}
            <br />
            {data.profile.address || 'No address saved'}
          </p>
          <Items title="Cart" items={data.cart} />
          <h2>Orders · {data.orders.length}</h2>
          {!data.orders.length && <p>No orders yet.</p>}
          {data.orders.map((order) => (
            <p key={order.id}>
              <strong>
                {order.id} · {money(order.total)}
              </strong>
              <br />
              {String(order.date).slice(0, 10)} · {order.status}
              {order.deliveryId && <small>Delivery {order.deliveryId}</small>}
              {order.trackingNumber && (
                <small>Tracking {order.trackingNumber}</small>
              )}
            </p>
          ))}
          <Items title="Wishlist" items={data.wishlist} />
        </>
      )}
    </aside>
  );
}
function Items({ title, items }) {
  return (
    <>
      <h2>
        {title} · {items.length}
      </h2>
      {!items.length && <p>No items.</p>}
      {items.map((item) => (
        <p key={item.productId}>
          {item.name}
          <small>
            {item.quantity && item.quantity + ' × '}
            {money(item.price)}
          </small>
        </p>
      ))}
    </>
  );
}
