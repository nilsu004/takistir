import { useState } from 'react';
import { ProfileForm } from './profile/ProfileForm.jsx';
import {
  Button,
  EmptyState,
  MissingOrder,
  Notice,
  ProductArt,
} from './components.jsx';
import {
  displayDate,
  money,
  navigate,
  returnEligible,
  returnableItems,
} from './data.js';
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
              ...(user.role === 'customer'
                ? [
                    ['Orders', '/orders'],
                    ['Wishlist', '/wishlist'],
                    ['Notifications', '/notifications'],
                  ]
                : []),
              ...(user.role === 'support-agent'
                ? [['Support inbox', '/support']]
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
  const { user } = useStore();
  return (
    <AccountShell active="Profile">
      <h1>Profile</h1>
      {user && <ProfileForm key={user.id} user={user} />}
    </AccountShell>
  );
}

export function Orders() {
  const { user } = useStore();
  const [filter, setFilter] = useState('All');
  const { data, loading, error } = useApiResource(
    ordersPath('/orders', { status: filter }),
    user?.role === 'customer' ? user.id : null,
  );
  if (user && user.role !== 'customer')
    return (
      <AccountShell>
        <EmptyState
          title="Order history is for customers"
          action="My account"
          href="#/account"
        />
      </AccountShell>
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
                    {returnEligible(order) &&
                      returnableItems(order).length > 0 && (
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

function OrderAccessDenied() {
  return (
    <main className="container page">
      <EmptyState
        title="Customer or manager access required"
        href="#/account"
        action="My account"
      />
    </main>
  );
}

export function Order({ id }) {
  const { user, allProducts: products } = useStore();
  const { data, loading, error, reload } = useApiResource(
    `/orders/${encodeURIComponent(id)}`,
    user?.role === 'support-agent' ? null : user?.id,
  );
  if (user?.role === 'support-agent') return <OrderAccessDenied />;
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
        <MissingOrder user={user} title="Order not found" />
      </AccountShell>
    );
  return (
    <AccountShell active="Orders">
      {user.role === 'customer' && (
        <a className="text-button" href="#/orders">
          ← Order history
        </a>
      )}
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
                {user.role === 'customer' && order.status === 'Delivered' && (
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
      {order.returnRequests.map((request) => (
        <div className="panel return-status" key={request.id}>
          <p className="eyebrow">Return {request.id}</p>
          <h2>{request.status}</h2>
          {request.status === 'Awaiting item' && (
            <p>Send the selected items back to the store for review.</p>
          )}
          {request.status === 'Received' && (
            <p>The store received your items and will review your request.</p>
          )}
          <ul>
            {request.items.map((item) => (
              <li key={item.id}>
                {item.name ||
                  products.find((p) => p.id === item.id)?.name ||
                  item.id}{' '}
                × {item.qty}
              </li>
            ))}
          </ul>
          <strong>
            {request.status === 'Approved'
              ? 'Refund amount'
              : 'Requested amount'}
            : {money(request.amount)}
          </strong>
          {request.reason && <p>Reason: {request.reason}</p>}
          {request.status === 'Approved' && (
            <p>
              Demo refund approved. Returned items have been restocked. See
              Notifications for confirmation.
            </p>
          )}
          <p className="muted">
            Based on the price paid at checkout, including discounts.
          </p>
        </div>
      ))}
    </AccountShell>
  );
}

export function Invoice({ id }) {
  const { user } = useStore();
  const { data, loading, error } = useApiResource(
    `/orders/${encodeURIComponent(id)}/invoice`,
    user?.role === 'support-agent' ? null : user?.id,
  );
  if (!user) return <AccountShell active="Orders" />;
  if (user.role === 'support-agent') return <OrderAccessDenied />;
  return (
    <InvoiceDocument
      id={id}
      user={user}
      data={data}
      loading={loading}
      error={error}
    />
  );
}
