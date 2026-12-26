import { useEffect, useRef, useState } from 'react';
import { Button, EmptyState, Field, Notice, Summary } from '../components.jsx';
import { money, navigate } from '../data.js';
import { useStore } from '../Store.jsx';
import {
  cartQuote,
  cursorAfterDigits,
  formatCardNumber,
  formatExpiry,
  sameQuote,
  validateAddress,
} from './model.js';
import './checkout.css';

/** Formats a card field in place and keeps the cursor where it was. */
function formatInput(format) {
  return ({ target, nativeEvent }) => {
    const action = nativeEvent.inputType ?? '';
    const cursor = target.selectionStart;
    const atEnd = cursor === target.value.length;
    const deleting = action.startsWith('delete');
    // Formatting the part before the cursor counts an added leading zero too.
    const digits = format(target.value.slice(0, cursor), deleting).replace(
      /\D/g,
      '',
    ).length;
    target.value = format(target.value, deleting);
    const position = atEnd
      ? target.value.length
      : cursorAfterDigits(
          target.value,
          digits,
          action !== 'deleteContentBackward',
        );
    target.setSelectionRange(position, position);
  };
}
const onCardNumberChange = formatInput(formatCardNumber);
const onExpiryChange = formatInput(formatExpiry);

export function Checkout({ step }) {
  const {
    user,
    cartItems,
    total,
    address,
    setAddress,
    cartReady,
    cartLoading,
    cartSyncError,
    refreshCart,
    placeOrder,
    checkout,
    retryCheckoutCartSync,
    acknowledgeCheckout,
    busy,
  } = useStore();
  const [reviewed, setReviewed] = useState(null);
  const [errors, setErrors] = useState({});
  const [requestError, setRequestError] = useState('');
  const form = useRef(null);
  const mounted = useRef(true);
  const submitting = useRef(false);
  const payment = step === 'payment' && !!address;
  const quote = cartQuote({ items: cartItems, total });
  const changed = !!reviewed && !sameQuote(reviewed, quote);
  const unavailable = cartItems.some((item) => !item.available);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (payment && cartReady && !reviewed) setReviewed(quote);
  }, [payment, cartReady, reviewed, cartItems, total]);
  useEffect(() => {
    const first = ['name', 'street', 'city', 'postcode', 'phone'].find(
      (name) => errors[name],
    );
    if (first) form.current?.elements.namedItem(first)?.focus();
  }, [errors]);

  async function pay(event) {
    event?.preventDefault();
    if (submitting.current || busy) return;
    submitting.current = true;
    setRequestError('');
    try {
      let card;
      if (event) {
        const fields = new FormData(event.currentTarget);
        card = {
          cardholder: fields.get('cardholder'),
          number: fields.get('cardnumber'),
          expiry: fields.get('expiry'),
          cvc: fields.get('securitycode'),
        };
      }
      const result = await placeOrder(reviewed, card);
      if (!mounted.current) return;
      if (result.order) navigate(`/confirmation/${result.order.id}`);
      else {
        setRequestError(
          result.error || 'Unable to place your order. Please retry.',
        );
        if (result.fieldErrors) navigate('/checkout/delivery');
      }
    } finally {
      submitting.current = false;
    }
  }

  if (user?.role !== 'customer')
    return (
      <main className="container page">
        <EmptyState
          title="Sign in as a customer to continue"
          action={user ? 'My account' : 'Sign in'}
          href={user ? '#/account' : '#/login?next=%2Fcheckout%2Fdelivery'}
        >
          Your guest cart will be kept when you sign in or create a customer
          account.
        </EmptyState>
      </main>
    );
  // These recovery paths remain available even if checkout depleted the stock
  // or emptied the cart. They must not create a fresh checkout attempt.
  if (checkout.uncertain)
    return (
      <main className="container page checkout-page">
        <h1>Check your previous order</h1>
        <Notice error>
          <strong>We could not confirm the result</strong>
          <p>{checkout.error}</p>
          <p>
            Your previous order may have been created. Confirm it before
            starting another order.
          </p>
        </Notice>
        <Button onClick={() => pay()}>
          {checkout.pending
            ? 'Checking your order…'
            : 'Retry order confirmation'}
        </Button>
        <a className="text-button checkout-history-link" href="#/orders">
          View order history
        </a>
      </main>
    );
  if (checkout.cartSyncError && checkout.order)
    return (
      <main className="container page checkout-page">
        <h1>Your order is already confirmed</h1>
        <Notice error>
          Order {checkout.order.id} is confirmed. Reload the cart to see its
          current contents.
        </Notice>
        <div className="button-row">
          <Button onClick={retryCheckoutCartSync}>Reload cart</Button>
          <a
            className="button button-secondary"
            href={`#/confirmation/${checkout.order.id}`}
          >
            View confirmation
          </a>
        </div>
      </main>
    );
  if (!cartReady)
    return (
      <main className="container page">
        <h1>Checkout</h1>
        {cartSyncError ? (
          <Notice error>
            <p>{cartSyncError}</p>
            <Button onClick={refreshCart}>Retry loading cart</Button>
          </Notice>
        ) : (
          <p role="status">Loading your cart…</p>
        )}
      </main>
    );
  if (!cartItems.length && !checkout.pending)
    return (
      <main className="container page">
        <EmptyState title="Your cart is empty">
          Add products before checking out.
        </EmptyState>
      </main>
    );
  const blocked =
    busy || cartLoading || !!cartSyncError || unavailable || !cartItems.length;
  return (
    <main className="container page checkout-page" aria-busy={checkout.pending}>
      <p className="breadcrumb">
        <a href="#/cart">Cart</a> /{' '}
        <a
          href="#/checkout/delivery"
          onClick={(event) => {
            if (busy) event.preventDefault();
          }}
        >
          Delivery
        </a>{' '}
        / Payment
      </p>
      <h1>{payment ? 'Payment' : 'Delivery address'}</h1>
      {payment && (
        <Notice>
          Use test cards only. The mock bank approves 4242 4242 4242 4242 and
          declines 4000 0000 0000 0002. Enter a future expiry date and a sample
          security code. Card details are not stored.
        </Notice>
      )}
      {cartSyncError && (
        <Notice error>
          <p>{cartSyncError}</p>
          <Button onClick={refreshCart} disabled={cartLoading}>
            Retry loading cart
          </Button>
        </Notice>
      )}
      {unavailable && (
        <Notice error>
          <strong>Stock or availability changed</strong>
          <p>
            {cartItems
              .filter((item) => !item.available)
              .map(
                (item) =>
                  `${item.name}: requested ${item.qty}, ${item.stock} in stock`,
              )
              .join('; ')}
          </p>
          <a className="text-button" href="#/cart">
            Review quantities in your cart
          </a>
        </Notice>
      )}
      {payment && (changed || checkout.reviewRequired) && (
        <Notice>
          <strong>Review your updated order</strong>
          <p>
            The products, quantities or prices changed. Check the current
            summary before continuing.
          </p>
          <Button
            secondary
            disabled={blocked}
            onClick={() => {
              setReviewed(quote);
              setRequestError('');
              acknowledgeCheckout();
            }}
          >
            I have reviewed this summary · {money(total)}
          </Button>
        </Notice>
      )}
      {(requestError || checkout.error) && !checkout.reviewRequired && (
        <Notice error>
          <strong>
            {checkout.paymentDeclined
              ? 'Payment failed'
              : 'Order was not confirmed'}
          </strong>
          <p>{requestError || checkout.error}</p>
          <p>Your delivery address and cart have been kept.</p>
        </Notice>
      )}
      {checkout.pending && (
        <p role="status">
          Confirming your order and loading your cart. Please wait…
        </p>
      )}
      <div className="checkout-layout">
        {payment ? (
          <section>
            <form className="panel form-stack" onSubmit={pay}>
              <fieldset className="checkout-fields form-stack" disabled={busy}>
                <Field
                  label="Cardholder name"
                  name="cardholder"
                  autoComplete="off"
                  defaultValue={user.name}
                  required
                  maxLength={100}
                />
                <Field
                  label="Card number"
                  name="cardnumber"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="4242 4242 4242 4242"
                  pattern="[0-9 \-]{13,37}"
                  title="Use a sample card number with 13–19 digits."
                  maxLength={37}
                  onChange={onCardNumberChange}
                  required
                />
                <div className="form-row">
                  <Field
                    label="Expiry date"
                    name="expiry"
                    placeholder="MM/YY"
                    inputMode="numeric"
                    autoComplete="off"
                    pattern="(0[1-9]|1[0-2])\s*/\s*[0-9]{2}"
                    title="Enter an expiry date in MM/YY format."
                    onChange={onExpiryChange}
                    required
                  />
                  <Field
                    label="Security code"
                    name="securitycode"
                    placeholder="123"
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    pattern="[0-9]{3,4}"
                    maxLength={4}
                    required
                  />
                </div>
                <Button
                  type="submit"
                  disabled={
                    blocked || changed || checkout.reviewRequired || !reviewed
                  }
                >
                  {checkout.pending
                    ? 'Placing order…'
                    : checkout.paymentDeclined
                      ? 'Try demo payment again'
                      : 'Place demo order'}{' '}
                  · {money(total)}
                </Button>
                <a
                  className="text-button"
                  href="#/checkout/delivery"
                  onClick={(event) => {
                    if (busy) event.preventDefault();
                  }}
                >
                  ← Back to delivery
                </a>
              </fieldset>
            </form>
          </section>
        ) : (
          <form
            ref={form}
            className="panel form-stack"
            noValidate
            onChange={() => setErrors({})}
            onSubmit={(event) => {
              event.preventDefault();
              const result = validateAddress(
                Object.fromEntries(new FormData(event.currentTarget)),
              );
              setErrors(result.errors);
              if (Object.keys(result.errors).length || blocked) return;
              setAddress(result.address);
              navigate('/checkout/payment');
            }}
          >
            <fieldset className="checkout-fields form-stack" disabled={busy}>
              {[
                ['name', 'Full name', address?.name || user.name, 'name', 160],
                [
                  'street',
                  'Street address',
                  address?.street || user.home || '',
                  'street-address',
                  300,
                ],
                ['city', 'City', address?.city || '', 'address-level2', 160],
                [
                  'postcode',
                  'Postcode',
                  address?.postcode || '',
                  'postal-code',
                  20,
                ],
                ['phone', 'Phone', address?.phone || '', 'tel', 40],
              ].map(([name, label, defaultValue, autoComplete, maxLength]) => (
                <div key={name}>
                  <Field
                    label={label}
                    name={name}
                    type={name === 'phone' ? 'tel' : undefined}
                    defaultValue={defaultValue}
                    autoComplete={autoComplete}
                    maxLength={maxLength}
                    required
                    aria-invalid={!!errors[name]}
                    aria-describedby={
                      errors[name] ? `checkout-${name}-error` : undefined
                    }
                  />
                  {errors[name] && (
                    <small
                      className="checkout-field-error"
                      id={`checkout-${name}-error`}
                    >
                      {errors[name]}
                    </small>
                  )}
                </div>
              ))}
              <Button type="submit" disabled={blocked}>
                Continue to payment
              </Button>
            </fieldset>
          </form>
        )}
        <Summary>
          {address && (
            <div className="delivery-summary">
              <h3>Delivery to</h3>
              <p>
                {address.name}
                <br />
                {address.street}
                <br />
                {address.city} {address.postcode}
                <br />
                {address.phone}
              </p>
            </div>
          )}
        </Summary>
      </div>
    </main>
  );
}
