import { useState } from 'react';
import { Button, Notice } from '../components.jsx';
import { money, returnEligible } from '../data.js';
import { returnSelection } from './return-selection.js';

export function ReturnForm({ order, onSubmit, onClose, pending, error }) {
  const [selected, setSelected] = useState({});
  const [expired, setExpired] = useState(false);
  const selection = returnSelection(order.items, selected);

  function change(id, qty) {
    const next = { ...selected };
    if (qty === null) delete next[id];
    else next[id] = qty;
    setSelected(next);
  }

  function submit(event) {
    event.preventDefault();
    if (pending || selection.error) return;
    if (!returnEligible(order)) {
      setExpired(true);
      return;
    }
    onSubmit(selected);
  }

  return (
    <form
      id="order-action"
      className="panel form-stack order-action"
      aria-labelledby="return-title"
      onSubmit={submit}
    >
      <h2 id="return-title">Select items to return</h2>
      <p>
        You can submit one request per order within 30 days of purchase. Include
        all items you want to return now.
      </p>
      {order.items.map((item, index) => {
        const checked = Object.hasOwn(selected, item.id);
        const name = item.name || item.id;
        return (
          <div className="return-choice" key={item.id}>
            <label>
              <input
                type="checkbox"
                autoFocus={index === 0}
                checked={checked}
                disabled={pending || expired}
                onChange={(event) =>
                  change(item.id, event.target.checked ? 1 : null)
                }
              />
              <span>
                {name}
                <small>
                  {money(item.price)} each · {item.qty} purchased
                </small>
              </span>
            </label>
            <label>
              Quantity
              <select
                aria-label={`Quantity for ${name}`}
                value={checked ? selected[item.id] : 1}
                disabled={!checked || pending || expired}
                onChange={(event) =>
                  change(item.id, Number(event.target.value))
                }
              >
                {Array.from({ length: item.qty }, (_, i) => (
                  <option key={i + 1} value={i + 1}>
                    {i + 1}
                  </option>
                ))}
              </select>
            </label>
          </div>
        );
      })}
      <div aria-live="polite">
        {selection.error ? (
          <p>{selection.error}</p>
        ) : (
          <>
            <strong>Estimated refund: {money(selection.amount)}</strong>
            <p className="muted">
              Based on the price you paid. Refunds require approval after the
              store receives the items.
            </p>
          </>
        )}
      </div>
      {expired ? (
        <Notice error>The 30-day return window has closed.</Notice>
      ) : (
        error && <Notice error>{error}</Notice>
      )}
      <div className="button-row">
        <Button secondary type="button" disabled={pending} onClick={onClose}>
          Close
        </Button>
        <Button
          type="submit"
          disabled={pending || expired || !!selection.error}
        >
          {pending ? 'Submitting…' : 'Submit return request'}
        </Button>
      </div>
    </form>
  );
}
