import { useState } from 'react';
import {
  Button,
  EmptyState,
  Field,
  Notice,
  ProductArt,
} from './components.jsx';
import { displayDate, money, navigate, returnEligible } from './data.js';
import { useStore } from './Store.jsx';
import { useApiResource } from './use-api-resource.js';
import { ordersPath } from './orders/orders-client.js';

export { Login } from './auth/Login.jsx';

export function AccountShell({ children, active }) {
  const { user, logout } = useStore();
  if (!user)
    return (
      <main className="container page">
        <EmptyState
          title="Sign in to view your account"
          action="Sign in"
          href={`#/login?next=${encodeURIComponent(active === 'Orders' ? '/orders' : '/account')}`}
        >
          Use the demo account to explore profile and order screens.
        </EmptyState>
      </main>
    );
  return (
    <main className="container page">
      <p className="breadcrumb">
        <a href="#/">Home</a> / My account
      </p>
      <div className="account-layout">
        <aside className="account-sidebar">
          <h2>My account</h2>
          <p className="muted">{user.name}</p>
          <nav aria-label="Account pages">
            {[
              ['Profile', '/account'],
              ['Orders', '/orders'],
              ['Wishlist', '/wishlist'],
              ...(user.role === 'customer'
                ? [['Notifications', '/notifications']]
                : []),
              ...(user.role === 'sales-manager'
                ? [['Sales panel', '/sales-manager']]
                : []),
              ...(user.role === 'product-manager'
                ? [['Management panel', '/product-manager']]
                : []),
            ].map(([label, url]) => (
              <a
                key={url}
                href={`#${url}`}
                aria-current={active === label ? 'page' : undefined}
              >
                {label}
              </a>
            ))}
            <button
              onClick={async () => {
                if (!(await logout())) navigate('/');
              }}
            >
              Log out
            </button>
          </nav>
        </aside>
        <section className="account-content">{children}</section>
      </div>
    </main>
  );
}

export function Profile() {
  const { user, updateProfile, busy } = useStore();
  return (
    <AccountShell active="Profile">
      <h1>Profile</h1>
      {user && (
        <form
          className="panel form-stack"
          onSubmit={async (event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            await updateProfile({
              name: data.get('name'),
              email: data.get('email'),
              home: data.get('home'),
            });
          }}
        >
          <p className="muted">Account ID: {user.id}</p>
          <Field
            label="Full name"
            name="name"
            defaultValue={user.name}
            autoComplete="name"
            required
          />
          <Field
            label="Email"
            name="email"
            type="email"
            defaultValue={user.email}
            autoComplete="email"
            required
          />
          <Field
            label="Home address"
            name="home"
            defaultValue={user.home}
            autoComplete="street-address"
          />
          <Button type="submit" disabled={busy}>
            Save changes
          </Button>
        </form>
      )}
    </AccountShell>
  );
}

export function Orders() {
  const { user } = useStore();
  const [filter, setFilter] = useState('All');
  const { data, loading, error } = useApiResource(
    ordersPath('/orders', { status: filter }),
    user?.id,
  );
  const orders = data || [];
  return (
    <AccountShell active="Orders">
      <h1>Order history</h1>
      <label className="field">
        Order status
        <select value={filter} onChange={(e) => setFilter(e.target.value)}>
          {['All', 'Processing', 'In transit', 'Delivered', 'Cancelled'].map(
            (s) => (
              <option key={s}>{s}</option>
            ),
          )}
        </select>
      </label>
      {loading ? (
        <Notice>Loading orders…</Notice>
      ) : error ? (
        <Notice error>{error.message}</Notice>
      ) : !orders.length ? (
        <EmptyState title="No orders yet" />
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Order</th>
                <th>Date</th>
                <th>Items</th>
                <th>Total</th>
                <th>Status</th>
                <th>Delivery</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => (
                <tr key={order.id}>
                  <td>#{order.id}</td>
                  <td>{displayDate(order.date)}</td>
                  <td>{order.items.reduce((n, item) => n + item.qty, 0)}</td>
                  <td>{money(order.total)}</td>
                  <td>
                    <span
                      className={`badge ${order.status.toLowerCase().replaceAll(' ', '-')}`}
                    >
                      {order.status}
                    </span>
                  </td>
                  <td>{order.completed ? 'Delivered' : 'Not delivered yet'}</td>
                  <td>
                    <a
                      className="text-button"
                      href={`#/orders/${encodeURIComponent(order.id)}`}
                    >
                      View order →
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </AccountShell>
  );
}

export function Order({ id }) {
  const {
    user,
    allProducts: products,
    cancelOrder,
    requestReturn,
  } = useStore();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const { data, loading, error, reload } = useApiResource(
    `/orders/${encodeURIComponent(id)}`,
    user?.id,
  );
  const [actionError, setActionError] = useState('');
  const order = data;
  if (loading)
    return (
      <AccountShell active="Orders">
        <Notice>Loading order…</Notice>
      </AccountShell>
    );
  if (error && error.status !== 404)
    return (
      <AccountShell active="Orders">
        <Notice error>{error.message}</Notice>
      </AccountShell>
    );
  if (!order)
    return (
      <AccountShell active="Orders">
        <EmptyState
          title="Order not found"
          action="View orders"
          href="#/orders"
        />
      </AccountShell>
    );
  const eligible = returnEligible(order);
  return (
    <AccountShell active="Orders">
      <a className="text-button" href="#/orders">
        ← Order history
      </a>
      <div className="page-heading">
        <h1>Order #{id}</h1>
        <span className="badge">{order.status}</span>
      </div>
      <p className="muted">Purchased {displayDate(order.date)}</p>
      {order.status === 'Cancelled' ? (
        <Notice>This order was cancelled.</Notice>
      ) : (
        <div className="order-progress" aria-label="Order progress">
          {['Processing', 'In transit', 'Delivered'].map((status, index) => (
            <div
              className={
                index <=
                ['Processing', 'In transit', 'Delivered'].indexOf(order.status)
                  ? 'completed'
                  : ''
              }
              key={status}
            >
              <span>{index + 1}</span>
              {status}
            </div>
          ))}
        </div>
      )}
      {actionError && <Notice error>{actionError}</Notice>}
      <div className="panel">
        <h2>Items</h2>
        {order.items.map((item) => {
          const product = {
            ...products.find((p) => p.id === item.id),
            ...item,
          };
          return (
            <div className="order-item" key={item.id}>
              <ProductArt product={product} />
              <div>
                <a href={`#/product/${item.id}`}>{product.name}</a>
                <p className="muted">Quantity: {item.qty}</p>
                {order.status === 'Delivered' && (
                  <a className="text-button" href={`#/product/${item.id}`}>
                    Rate and review
                  </a>
                )}
              </div>
              <strong>{money(item.qty * item.price)}</strong>
            </div>
          );
        })}
        <div className="summary-line summary-total">
          <strong>Total paid</strong>
          <strong>{money(order.total)}</strong>
        </div>
      </div>
      <div className="panel">
        <h2>Delivery</h2>
        <p>Delivery ID: {order.deliveryId}</p>
        <p>{order.completed ? 'Delivered' : 'Not delivered yet'}</p>
        <p>{order.address}</p>
        {order.deliveryPhone && <p>Phone: {order.deliveryPhone}</p>}
        {order.tracking && (
          <p className="muted">Tracking ID: {order.tracking}</p>
        )}
      </div>
      <div className="button-row">
        <a className="button button-secondary" href={`#/invoice/${id}`}>
          View invoice
        </a>
        {order.status === 'Processing' && (
          <Button secondary onClick={() => setCancelOpen(true)}>
            Cancel order
          </Button>
        )}
        {eligible && !order.returnRequest && (
          <Button secondary onClick={() => setReturnOpen(!returnOpen)}>
            Request a return
          </Button>
        )}
      </div>
      {cancelOpen && order.status === 'Processing' && (
        <div className="panel">
          <h2>Cancel this order?</h2>
          <p>The order has not shipped yet.</p>
          <div className="button-row">
            <Button
              onClick={async () => {
                const failure = await cancelOrder(id);
                setActionError(failure || '');
                if (!failure) {
                  setCancelOpen(false);
                  reload();
                }
              }}
            >
              Confirm cancellation
            </Button>
            <Button secondary onClick={() => setCancelOpen(false)}>
              Keep order
            </Button>
          </div>
        </div>
      )}
      {returnOpen && eligible && !order.returnRequest && (
        <form
          className="panel form-stack"
          onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            const selected = Object.fromEntries(
              order.items
                .filter((item) => data.has(item.id))
                .map((item) => [item.id, Number(data.get(`${item.id}-qty`))]),
            );
            if (await requestReturn(id, selected)) {
              setReturnOpen(false);
              setActionError('');
              reload();
            } else {
              setActionError(
                'The return request could not be submitted. Please try again.',
              );
              form.querySelector('input[type="checkbox"]')?.focus();
            }
          }}
        >
          <h2>Select items to return</h2>
          <p className="muted">
            Delivered items can be returned within 30 days of purchase.
          </p>
          {order.items.map((item) => (
            <div className="return-choice" key={item.id}>
              <label>
                <input type="checkbox" name={item.id} defaultChecked />{' '}
                {item.name ||
                  products.find((p) => p.id === item.id)?.name ||
                  item.id}
              </label>
              <label>
                Quantity{' '}
                <select name={`${item.id}-qty`}>
                  {Array.from({ length: item.qty }, (_, index) => (
                    <option key={index} value={index + 1}>
                      {index + 1}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ))}
          <Button type="submit">Submit return request</Button>
        </form>
      )}
      {order.returnRequest && (
        <div className="panel return-status">
          <p className="eyebrow">Return {order.returnRequest.id}</p>
          <h2>{order.returnRequest.status}</h2>
          <p>
            Send the selected items back to the store. Your request will be
            reviewed after receipt.
          </p>
          <ul>
            {order.returnRequest.items.map((item) => (
              <li key={item.id}>
                {item.name ||
                  products.find((p) => p.id === item.id)?.name ||
                  item.id}{' '}
                × {item.qty}
              </li>
            ))}
          </ul>
          <strong>Refund amount: {money(order.returnRequest.amount)}</strong>
          {order.returnRequest.reason && (
            <p>Reason: {order.returnRequest.reason}</p>
          )}
          {order.returnRequest.status === 'Approved' && (
            <p>
              Demo refund approved. Returned items have been restocked. See
              Notifications for confirmation.
            </p>
          )}
          <p className="muted">
            Original amount paid, including any discount. Approved returns
            record a demo refund and in-app notification; no real payment or
            email is sent.
          </p>
        </div>
      )}
    </AccountShell>
  );
}

export function Invoice({ id }) {
  const { orders, allProducts: products, user } = useStore();
  const order = orders.find((row) => row.id === id);
  if (!user) return <AccountShell active="Orders" />;
  if (!order)
    return (
      <main className="container page">
        <EmptyState
          title="Invoice not found"
          href="#/orders"
          action="View orders"
        />
      </main>
    );
  return (
    <main className="container page invoice-page">
      <div className="button-row no-print">
        <a
          className="text-button"
          href={
            user.role === 'sales-manager' ? '#/sales-manager' : `#/orders/${id}`
          }
        >
          ← {user.role === 'sales-manager' ? 'Sales panel' : 'Order details'}
        </a>
        <Button secondary onClick={() => window.print()}>
          Print / Save PDF
        </Button>
      </div>
      <article className="panel invoice">
        <div className="invoice-heading">
          <span className="brand">Takıştır</span>
          <div>
            <h1>Invoice</h1>
            <p>TK-F-{id.replace('TK-', '')}</p>
          </div>
        </div>
        <p>
          {displayDate(order.date)} · {order.status}
        </p>
        <h2>Bill to</h2>
        <p>
          {order.customerName || user.name}
          <br />
          {order.customerEmail || user.email}
          <br />
          {order.address}
        </p>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th>Quantity</th>
                <th>Unit price</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {order.items.map((item) => (
                <tr key={item.id}>
                  <td>
                    {item.name ||
                      products.find((p) => p.id === item.id)?.name ||
                      item.id}
                  </td>
                  <td>{item.qty}</td>
                  <td>{money(item.price)}</td>
                  <td>{money(item.price * item.qty)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="summary-line summary-total">
          <strong>Total</strong>
          <strong>
            {money(
              order.items.reduce((sum, item) => sum + item.qty * item.price, 0),
            )}
          </strong>
        </div>
        <Notice>
          Sample invoice for the frontend preview. Not a tax invoice.
        </Notice>
      </article>
    </main>
  );
}
