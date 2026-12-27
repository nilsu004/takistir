import {
  readConversationId,
  saveConversationId,
  mergeMessages,
  sendSupportMessage,
  subscribe,
} from './support.js';
import { useEffect, useRef, useState } from 'react';
import { ChatAttachments } from './ChatAttachments.jsx';
import { isClosedChat } from './support-attachments.js';
import { canShop, signedInDestination } from './auth/model.js';
import { money, navigate } from './data.js';
import { useStore } from './Store.jsx';

export function Button({
  children,
  secondary = false,
  className = '',
  ...props
}) {
  const { busy } = useStore();
  return (
    <button
      className={`button ${secondary ? 'button-secondary' : ''} ${className}`}
      {...props}
      disabled={busy || props.disabled}
    >
      {children}
    </button>
  );
}

export function Header({ showInvitation = false, section, category, query }) {
  const { cart, user, categories, notifications, wishlist } = useStore();
  const [search, setSearch] = useState(query);
  useEffect(() => setSearch(query), [query, section]);
  const activeCategory =
    section === 'catalog' ? category || 'All accessories' : null;
  const count = cart.reduce((sum, item) => sum + item.qty, 0);
  return (
    <header className="site-header">
      {showInvitation ? (
        <div className="brand-invitation">
          <img src="/assets/takistir-invitation-banner.jpg" alt="" />
        </div>
      ) : (
        <div className="brand-strip" aria-hidden="true" />
      )}
      <div className="header-main container">
        <a className="brand" href="#/" aria-label="Takıştır home">
          <img
            className="brand-mark"
            src="/assets/takistir-monogram.png"
            alt=""
          />
          <span>akıştır</span>
        </a>
        <form
          className="search"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            const value = search.trim();
            setSearch(value);
            navigate(
              value ? `/catalog?q=${encodeURIComponent(value)}` : '/catalog',
            );
          }}
        >
          <input
            type="search"
            aria-label="Search products"
            placeholder="Search products"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <button aria-label="Submit search" title="Search">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            >
              <circle cx="10" cy="10" r="7" />
              <path d="M15 15l6 6" />
            </svg>
          </button>
        </form>
        <nav className="account-nav" aria-label="Account navigation">
          <a href={user ? '#/account' : '#/login'}>My account</a>
          {user?.role === 'product-manager' && (
            <a href="#/product-manager">Management panel</a>
          )}
          {user?.role === 'sales-manager' && (
            <a href="#/sales-manager">Sales panel</a>
          )}
          {user?.role === 'support-agent' && (
            <a href="#/support">Support inbox</a>
          )}
          {user?.role === 'customer' && (
            <a href="#/notifications">
              Notifications ({notifications.filter((n) => !n.readAt).length})
            </a>
          )}
          {canShop(user) && (
            <>
              <a href="#/wishlist">
                ♡ Wishlist{wishlist.length > 0 && ' (' + wishlist.length + ')'}
              </a>
              <a href="#/cart">Cart ({count})</a>
            </>
          )}
        </nav>
      </div>
      <nav className="category-nav container" aria-label="Product categories">
        <a
          aria-current={section === 'seasonal-picks' ? 'page' : undefined}
          href="#/seasonal-picks"
        >
          Seasonal Picks
        </a>
        {categories.map((name) => (
          <a
            key={name}
            aria-current={activeCategory === name ? 'page' : undefined}
            href={`#/catalog?category=${encodeURIComponent(name)}`}
          >
            {name}
          </a>
        ))}
        <a
          aria-current={
            activeCategory === 'All accessories' ? 'page' : undefined
          }
          href="#/catalog"
        >
          All accessories
        </a>
      </nav>
    </header>
  );
}

export function Footer() {
  const { setChatOpen, user } = useStore();
  return (
    <footer className="site-footer">
      <div className="container footer-main">
        <a className="brand" href="#/">
          Takıştır
        </a>
        <nav aria-label="Footer navigation">
          <a href="#/info/contact">Contact</a>
          <span>·</span>
          <a href="#/info/returns">Delivery and returns</a>
          <span>·</span>
          <a href="#/info/privacy">Privacy</a>
          {user?.role === 'product-manager' && (
            <a href="#/product-manager">Management panel</a>
          )}
        </nav>
        {user?.role === 'support-agent' && (
          <a href="#/support">Support inbox ↗</a>
        )}
        {canShop(user) && (
          <button onClick={() => setChatOpen(true)}>Live chat ↗</button>
        )}
      </div>
    </footer>
  );
}

export function ProductArt({ product, detail = false }) {
  return (
    <div className={`product-art ${detail ? 'product-art-detail' : ''}`}>
      <img
        src={`/assets/${detail && product.detailImage ? product.detailImage : product.image}`}
        alt={product.name}
      />
    </div>
  );
}

export function ProductGallery({ product }) {
  const track = useRef(null);
  const [active, setActive] = useState(0);

  if (!product.detailImage || product.detailImage === product.image) {
    return <ProductArt product={product} detail />;
  }

  function showPhoto(index) {
    if (index < 0 || index > 1) return;
    track.current.scrollTo({ left: index * track.current.clientWidth });
  }

  return (
    <section className="product-gallery" aria-label="Product photos">
      <div
        ref={track}
        className="product-gallery-track product-art"
        role="group"
        aria-label="Swipe or use the arrow keys to browse product photos"
        tabIndex={0}
        onScroll={(event) => {
          const { scrollLeft, clientWidth } = event.currentTarget;
          setActive(scrollLeft >= clientWidth / 2 ? 1 : 0);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          showPhoto(event.key === 'ArrowRight' ? 1 : 0);
        }}
      >
        <img src={`/assets/${product.image}`} alt={product.name} />
        <img
          src={`/assets/${product.detailImage}`}
          alt={`${product.name} shown in use`}
          loading="lazy"
        />
      </div>
      <div className="product-gallery-controls">
        <button
          type="button"
          aria-label="Previous photo"
          aria-disabled={active === 0}
          onClick={() => showPhoto(active - 1)}
        >
          ‹
        </button>
        <span role="status" aria-label={`Photo ${active + 1} of 2`}>
          {active + 1} / 2
        </span>
        <button
          type="button"
          aria-label="Next photo"
          aria-disabled={active === 1}
          onClick={() => showPhoto(active + 1)}
        >
          ›
        </button>
      </div>
    </section>
  );
}

export function ProductCard({ product, inWishlist }) {
  const { wishlist, toggleWishlist, user, busy } = useStore();
  const saved = wishlist.includes(product.id);
  return (
    <article className="product-card">
      <a className="product-picture-link" href={`#/product/${product.id}`}>
        <ProductArt product={product} />
      </a>
      <p
        className="eyebrow"
        data-unavailable={!product.stock || product.price === null}
      >
        {!product.stock
          ? 'Out of stock'
          : product.price === null
            ? 'Price pending'
            : product.collection || 'In stock'}
      </p>
      <h3>
        <a href={`#/product/${product.id}`}>{product.name}</a>
      </h3>
      <div className="card-price">
        <span>
          {product.originalPrice != null && (
            <>
              <del className="muted">{money(product.originalPrice)}</del>{' '}
            </>
          )}
          {money(product.price)}
          {product.discount > 0 && <small> · {product.discount}% off</small>}
        </span>{' '}
        {(!user || user.role === 'customer') && (
          <button
            type="button"
            disabled={busy}
            className={inWishlist ? 'text-button wishlist-remove' : 'heart'}
            aria-label={`${saved ? 'Remove' : 'Save'} ${product.name} ${saved ? 'from' : 'to'} wishlist`}
            aria-pressed={inWishlist ? undefined : saved}
            onClick={() => toggleWishlist(product.id)}
          >
            {inWishlist ? 'Remove' : saved ? '♥' : '♡'}
          </button>
        )}
      </div>
      <a className="button button-secondary" href={`#/product/${product.id}`}>
        View product
      </a>
    </article>
  );
}

export function ProductGrid({ products, inWishlist = false }) {
  return (
    <div className="product-grid">
      {products.map((product) => (
        <ProductCard
          key={product.id}
          product={product}
          inWishlist={inWishlist}
        />
      ))}
    </div>
  );
}

export function Quantity({
  value,
  onChange,
  max,
  label = 'Quantity',
  disabled = false,
}) {
  return (
    <div className="quantity" role="group" aria-label={label}>
      <button
        aria-label={`Decrease ${label.toLowerCase()}`}
        disabled={disabled || value <= 1}
        onClick={() => onChange(value - 1)}
      >
        −
      </button>
      <output aria-label={label}>{value}</output>
      <button
        aria-label={`Increase ${label.toLowerCase()}`}
        disabled={disabled || value >= max}
        onClick={() => onChange(value + 1)}
      >
        +
      </button>
    </div>
  );
}

export function MissingOrder({ user, title }) {
  return (
    <EmptyState
      title={title}
      action={user.role === 'customer' ? 'View orders' : 'Back to workspace'}
      href={'#' + signedInDestination(user, '/orders')}
    />
  );
}

export function EmptyState({
  title,
  children,
  action = 'Browse products',
  href = '#/catalog',
  onAction,
}) {
  return (
    <div className="empty-state">
      <span className="empty-symbol" aria-hidden="true">
        ◇
      </span>
      <h1>{title}</h1>
      <p>{children}</p>
      <a className="button" href={href} onClick={onAction}>
        {action}
      </a>
    </div>
  );
}

export function Notice({ children, error = false }) {
  return (
    <div
      className={`notice ${error ? 'notice-error' : ''}`}
      role={error ? 'alert' : undefined}
    >
      {children}
    </div>
  );
}

export function Summary({ children }) {
  const { cartItems, total } = useStore();
  return (
    <aside className="panel order-summary">
      <h2>Order summary</h2>
      {cartItems.map((item) => (
        <div className="summary-line" key={item.id}>
          <span>
            {item.name} × {item.qty}
          </span>
          <span>
            {item.available ? money(item.price * item.qty) : 'Unavailable'}
          </span>
        </div>
      ))}
      <hr />
      <div className="summary-line">
        <span>Subtotal</span>
        <span>{money(total)}</span>
      </div>
      <div className="summary-line">
        <span>Delivery</span>
        <span>Free</span>
      </div>
      <div className="summary-line summary-total">
        <strong>Total</strong>
        <strong>{money(total)}</strong>
      </div>
      {children}
    </aside>
  );
}

export function Field({ label, name, ...props }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input name={name} {...props} />
    </label>
  );
}

export function Chat() {
  const { chatOpen, setChatOpen, user } = useStore();
  const ref = useRef(null);
  const [draft, setDraft] = useState('');
  const storageKey = 'support:' + (user ? 'customer:' + user.id : 'guest');
  const [id, setId] = useState(() => readConversationId(storageKey));
  const [closed, setClosed] = useState(
    () => Boolean(id) && readConversationId(storageKey + ':closed') === id,
  );
  const [uploading, setUploading] = useState(false);
  const [chatSession, newSession] = useState(0);
  const [messages, setMessages] = useState([]);
  const [status, setStatus] = useState('');
  const [attempt, retry] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(null);
  const log = useRef(null);
  useEffect(() => {
    if (!chatOpen) return;
    if (!ref.current.open) ref.current.showModal();
    if (id)
      return subscribe(
        id,
        (rows) => setMessages((old) => mergeMessages(old, rows)),
        (next) => {
          if (next === 'Chat closed') {
            saveConversationId(storageKey + ':closed', id);
            setClosed(true);
          }
          setStatus(next);
        },
      );
  }, [chatOpen, id, attempt, storageKey]);
  useEffect(() => {
    if (chatOpen) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, chatOpen]);
  function close() {
    ref.current.close();
    setChatOpen(false);
  }
  function reset() {
    setDraft('');
    newSession((n) => n + 1);
    saveConversationId(storageKey, null);
    saveConversationId(storageKey + ':closed', null);
    setClosed(false);
    setId(null);
    setMessages([]);
    setStatus('');
    setError('');
    pending.current = null;
  }
  function unavailable(error) {
    if (isClosedChat(error)) {
      saveConversationId(storageKey + ':closed', id);
      setClosed(true);
    } else if (error.status === 404) setStatus('Unavailable');
  }
  async function startChat() {
    const conversation = (await sendSupportMessage()).id;
    setId(conversation);
    saveConversationId(storageKey, conversation);
    return conversation;
  }
  function receive(message) {
    setMessages((old) => mergeMessages(old, [message]));
  }
  async function send(event) {
    event.preventDefault();
    const body = draft.trim();
    if (!body || sending || uploading || closed) return;
    setSending(true);
    setError('');
    try {
      const conversation = id || (await startChat());
      if (pending.current?.body !== body)
        pending.current = { key: crypto.randomUUID(), body };
      const saved = await sendSupportMessage(conversation, pending.current);
      receive(saved);
      pending.current = null;
      setDraft('');
    } catch (e) {
      unavailable(e);
      setError(e.message);
    } finally {
      setSending(false);
    }
  }
  return (
    <dialog
      ref={ref}
      className="chat-dialog"
      aria-labelledby="chat-title"
      onCancel={() => setChatOpen(false)}
      onClose={() => setChatOpen(false)}
    >
      <div className="chat-heading">
        <div>
          <h2 id="chat-title">Live chat</h2>
          <p role="status">
            {user ? user.name : 'Guest'} ·{' '}
            {closed ? 'Chat closed' : id ? status : 'Customer support'}
          </p>
        </div>
        <button
          className="icon-button"
          aria-label="Close live chat"
          onClick={close}
        >
          ×
        </button>
      </div>
      <div
        ref={log}
        className="chat-messages"
        role="log"
        aria-label="Conversation"
      >
        {!id && (
          <p className="message">
            How can we help? Send a message or file to start a conversation with
            our team.
          </p>
        )}
        {messages.map((message) => (
          <p
            className={
              'message ' +
              (message.senderKind === 'agent' ? 'agent' : 'customer')
            }
            key={message.id}
          >
            <span className="sr-only">
              {message.senderKind === 'agent' ? 'Support: ' : 'You: '}
            </span>
            {message.body}
          </p>
        ))}
      </div>
      {(!user || user.role === 'customer') && (
        <ChatAttachments
          key={chatSession}
          id={id}
          active={chatOpen}
          messages={messages}
          startChat={startChat}
          onMessage={receive}
          onUnavailable={unavailable}
          disabled={sending}
          closed={closed || status === 'Unavailable'}
          uploading={uploading}
          setUploading={setUploading}
        />
      )}
      <form className="chat-form" onSubmit={send}>
        <label className="sr-only" htmlFor="chat-message">
          Message
        </label>
        <textarea
          id="chat-message"
          disabled={sending || closed || status === 'Unavailable'}
          maxLength={2000}
          placeholder="Write a message…"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          required
        />
        {error && <p role="alert">{error}</p>}
        <div className="chat-actions">
          <small>{draft.length} / 2000</small>
          {closed || status === 'Unavailable' ? (
            <Button
              type="button"
              disabled={sending || uploading}
              onClick={reset}
            >
              Start new chat
            </Button>
          ) : status === 'Disconnected' ? (
            <Button
              type="button"
              disabled={uploading}
              onClick={() => retry((n) => n + 1)}
            >
              Reconnect
            </Button>
          ) : (
            <Button
              type="submit"
              disabled={sending || uploading || !draft.trim()}
            >
              {sending ? 'Sending…' : error ? 'Retry' : 'Send'}
            </Button>
          )}
        </div>
      </form>
    </dialog>
  );
}

export function Overlays() {
  const { user, toast, chatOpen, setChatOpen } = useStore();
  return (
    <>
      {canShop(user) && !chatOpen && (
        <button
          className="chat-launcher"
          onClick={() => setChatOpen(true)}
          aria-label="Open live chat"
          title="Live chat"
        >
          <span className="chat-launcher-icon" aria-hidden="true">
            ···
          </span>
        </button>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
      {canShop(user) && <Chat key={user?.id ?? 'guest'} />}
    </>
  );
}
