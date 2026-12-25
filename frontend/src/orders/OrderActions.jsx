import { useRef, useState } from 'react';
import { Button, Notice } from '../components.jsx';
import { money, returnEligible, returnableItems } from '../data.js';
import { useStore } from '../Store.jsx';
import { ReturnForm } from './ReturnForm.jsx';

export function deliveryStatus(order) {
  if (order.status === 'Cancelled') return 'Delivery cancelled';
  return order.completed ? 'Delivered' : 'Not delivered yet';
}

export function OrderActions({ order, reload }) {
  const { user, cancelOrder, requestReturn } = useStore();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const trigger = useRef(null);
  const owner = user?.role === 'customer' && user.id === order.customerId;
  const canCancel = owner && order.status === 'Processing';
  const returnable =
    owner && order.status === 'Delivered' ? returnableItems(order) : [];
  const canReturn = returnable.length > 0 && returnEligible(order);

  function close() {
    setOpen(false);
    setError('');
    trigger.current?.focus();
  }

  async function submit(selected) {
    if (pending) return;
    setPending(true);
    setError('');
    const result = canCancel
      ? await cancelOrder(order.id)
      : await requestReturn(order.id, selected);
    // A shipment or a return in another session can invalidate the open form.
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
        {(canCancel || canReturn) && (
          <Button
            secondary
            ref={trigger}
            disabled={pending}
            aria-expanded={open}
            aria-controls={open ? 'order-action' : undefined}
            onClick={open ? close : () => setOpen(true)}
          >
            {canCancel ? 'Cancel order' : 'Request a return'}
          </Button>
        )}
      </div>
      {returnable.length > 0 && !canReturn && (
        <p className="muted return-window">
          Returns are available within 30 days of purchase. This order is
          outside that window.
        </p>
      )}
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
            <Button disabled={pending} onClick={() => submit()}>
              {pending ? 'Cancelling…' : 'Confirm cancellation'}
            </Button>
          </div>
        </section>
      )}
      {open && canReturn && (
        <ReturnForm
          order={order}
          items={returnable}
          onSubmit={submit}
          onClose={close}
          pending={pending}
          error={error}
        />
      )}
    </>
  );
}
