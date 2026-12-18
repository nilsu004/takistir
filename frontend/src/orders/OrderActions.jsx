import { useRef, useState } from 'react';
import { Button, Notice } from '../components.jsx';
import { money } from '../data.js';
import { useStore } from '../Store.jsx';

export function deliveryStatus(order) {
  if (order.status === 'Cancelled') return 'Delivery cancelled';
  return order.completed ? 'Delivered' : 'Not delivered yet';
}

export function OrderActions({ order, reload, children }) {
  const { user, cancelOrder } = useStore();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const trigger = useRef(null);
  const owner = user?.role === 'customer' && user.id === order.customerId;
  const canCancel = owner && order.status === 'Processing';

  function close() {
    setOpen(false);
    setError('');
    trigger.current?.focus();
  }

  async function submit() {
    if (pending) return;
    setPending(true);
    setError('');
    const result = await cancelOrder(order.id);
    // A shipment in another session can invalidate the open form.
    if (!result.error || result.status === 409) {
      reload();
      return;
    }
    setPending(false);
    setError(result.error);
  }

  return (
    <>
      <div className="button-row">
        <a
          className="button button-secondary"
          href={`#/invoice/${encodeURIComponent(order.id)}`}
        >
          View invoice
        </a>
        {canCancel && (
          <Button
            secondary
            ref={trigger}
            disabled={pending}
            aria-expanded={open}
            aria-controls={open ? 'order-action' : undefined}
            onClick={open ? close : () => setOpen(true)}
          >
            Cancel order
          </Button>
        )}
        {children}
      </div>
      {open && canCancel && (
        <section
          id="order-action"
          className="panel order-action"
          aria-labelledby="cancel-title"
        >
          <h2 id="cancel-title">Cancel order #{order.id}?</h2>
          <p>
            This cancels all items in the order ({money(order.total)}). You
            cannot undo this action.
          </p>
          {error && <Notice error>{error}</Notice>}
          <div className="button-row">
            <Button secondary autoFocus disabled={pending} onClick={close}>
              Keep order
            </Button>
            <Button disabled={pending} onClick={submit}>
              {pending ? 'Cancelling…' : 'Confirm cancellation'}
            </Button>
          </div>
        </section>
      )}
    </>
  );
}
