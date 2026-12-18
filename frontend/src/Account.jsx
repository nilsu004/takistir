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
import { OrderActions, deliveryStatus } from './orders/OrderActions.jsx';
import { ordersPath } from './orders/orders-client.js';
import { InvoiceDocument } from './invoice/InvoiceDocument.jsx';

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
                  <td>
                    {deliveryStatus(order)}
                    {!order.returnRequest && returnEligible(order) && (
                      <small className="return-available">
                        Return available
                      </small>
                    )}
                  </td>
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
  const { user, allProducts: products } = useStore();
  const { data, loading, error, reload } = useApiResource(
    `/orders/${encodeURIComponent(id)}`,
    user?.id,
  );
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
  return (
    <AccountShell active="Orders">
      <a className="text-button" href="#/orders">
        ← Order history
      </a>
      <div className="page-heading order-heading">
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
        <p>{deliveryStatus(order)}</p>
        <p>{order.address}</p>
        {order.deliveryPhone && <p>Phone: {order.deliveryPhone}</p>}
        {order.tracking && (
          <p className="muted">Tracking ID: {order.tracking}</p>
        )}
      </div>
      <OrderActions order={order} reload={reload} />
      {order.returnRequest && (
        <div className="panel return-status">
          <p className="eyebrow">Return {order.returnRequest.id}</p>
          <h2>{order.returnRequest.status}</h2>
          {order.returnRequest.status === 'Awaiting item' && (
            <p>Send the selected items back to the store for review.</p>
          )}
          {order.returnRequest.status === 'Received' && (
            <p>The store received your items and will review your request.</p>
          )}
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
          <strong>
            {order.returnRequest.status === 'Approved'
              ? 'Refund amount'
              : 'Requested amount'}
            : {money(order.returnRequest.amount)}
          </strong>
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
            Based on the price paid at checkout, including discounts.
          </p>
        </div>
      )}
    </AccountShell>
  );
}

export function Invoice({ id }) {
  const { user } = useStore();
  const resource = useApiResource(
    `/orders/${encodeURIComponent(id)}/invoice`,
    user?.id,
  );
  if (!user) return <AccountShell active="Orders" />;
  return <InvoiceDocument id={id} user={user} {...resource} />;
}
