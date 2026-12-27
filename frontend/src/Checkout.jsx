import { Button, EmptyState, MissingOrder, Notice } from './components.jsx';
import { money } from './data.js';
import { useStore } from './Store.jsx';

export { Checkout } from './checkout/Checkout.jsx';

export function Confirmation({ id }) {
  const { user, orders, checkout, retryCheckoutCartSync } = useStore();
  if (user?.role !== 'customer')
    return (
      <main className="container page">
        <EmptyState
          title="Sign in as a customer to view an order confirmation"
          action={user ? 'My account' : 'Sign in'}
          href={user ? '#/account' : '#/login?next=%2Forders'}
        />
      </main>
    );
  const order = orders.find(
    (item) => item.id === id && item.customerId === user.id,
  );
  if (!order)
    return (
      <main className="container page">
        <MissingOrder user={user} title="Order not found" />
      </main>
    );
  return (
    <main className="container page confirmation-page">
      <span className="confirmation-check" aria-hidden="true">
        ✓
      </span>
      <p className="eyebrow">Order #{order.id}</p>
      <h1>Order confirmed</h1>
      <p>Order status: {order.status}</p>
      <Notice>
        Your demo payment was confirmed. No real charge was made. Your invoice
        is available below and is queued for email delivery.
      </Notice>
      <div className="panel">
        <h2>Confirmed total</h2>
        <strong>
          {money(
            order.items.reduce(
              (sum, item) => sum + Math.round(item.price * 100) * item.qty,
              0,
            ) / 100,
          )}
        </strong>
      </div>
      {checkout.order?.id === id && checkout.priceWarning && (
        <Notice>{checkout.priceWarning}</Notice>
      )}
      {checkout.order?.id === id && checkout.cartSyncError && (
        <Notice error>
          <strong>Your order is confirmed, but the cart needs reloading</strong>
          <p>{checkout.cartSyncError}</p>
          <p>
            Reloading the cart is safe. Your confirmed order is in your order
            history.
          </p>
          <Button secondary onClick={retryCheckoutCartSync}>
            {checkout.pending ? 'Loading cart…' : 'Reload cart'}
          </Button>
        </Notice>
      )}
      <div className="button-row">
        <a className="button" href={`#/orders/${id}`}>
          View order
        </a>
        <a className="button button-secondary" href={`#/invoice/${id}`}>
          View invoice
        </a>
        <a className="text-button" href="#/catalog">
          Continue shopping →
        </a>
      </div>
    </main>
  );
}
