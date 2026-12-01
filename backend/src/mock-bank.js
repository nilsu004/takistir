import { fail, text } from './service.js';
import { recordMockPayment } from './mock-payments.js';

// SCRUM-58: mock payment handling. A real store would send the card to a
// payment provider; here a small in-process "bank" approves or declines it.
// Card verification and limits are out of scope (requirement 15), so the bank
// only checks the format and declines one documented test card.
//
// The card number and security code are never stored, logged or returned.
// Only the outcome (succeeded/failed) and the server-calculated amount are
// recorded in mock_payment_attempts.

/** Test card that the mock bank always declines (same idea as Stripe's). */
export const DECLINED_TEST_CARD = '4000000000000002';

function luhn(digits) {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = Number(digits[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/**
 * Validates the payment details sent with an order.
 * Returns only what the server may keep: the attempt key and the decision
 * input. Error messages never repeat the card number or the security code.
 */
export function readCard(payment, now = new Date()) {
  if (!payment || typeof payment !== 'object' || Array.isArray(payment))
    fail(400, 'Payment details are required.');
  const key = text(payment.key, 'Payment attempt key', 100);
  text(payment.cardholder, 'Cardholder name', 100);
  const number =
    typeof payment.number === 'string'
      ? payment.number.replace(/[\s-]/g, '')
      : '';
  if (!/^\d{13,19}$/.test(number) || !luhn(number))
    fail(400, 'Enter a valid card number.');
  const expiry =
    typeof payment.expiry === 'string'
      ? /^(0[1-9]|1[0-2])\s*\/\s*(\d{2})$/.exec(payment.expiry.trim())
      : null;
  if (!expiry) fail(400, 'Enter the expiry date as MM/YY.');
  // A card is valid until the end of its expiry month (UTC).
  const endOfMonth = Date.UTC(2000 + Number(expiry[2]), Number(expiry[1]), 1);
  if (endOfMonth <= now.getTime()) fail(400, 'This card has expired.');
  if (typeof payment.cvc !== 'string' || !/^\d{3,4}$/.test(payment.cvc))
    fail(400, 'Enter the 3 or 4 digit security code.');
  return { key, approved: number !== DECLINED_TEST_CARD };
}

/**
 * Records a declined attempt. Nothing else changes: no order, no stock
 * decrease, no cart change. The amount is what the server would have charged
 * (current database prices), never a value sent by the client.
 * Sending the same attempt again returns the same record.
 */
export async function recordDeclinedPayment(c, user, body, attemptKey) {
  const checkoutKey = text(body.key, 'Checkout key', 100);
  const items = Array.isArray(body.items) ? body.items : [];
  const codes = items
    .filter((i) => i && typeof i.id === 'string')
    .map((i) => i.id);
  const { rows } = await c.query(
    `SELECT code, price, stock_quantity FROM products
     WHERE code = ANY($1) AND NOT archived`,
    [codes],
  );
  let cents = 0;
  for (const item of items) {
    const p = rows.find((r) => r.code === item?.id);
    if (
      !p ||
      p.price === null ||
      !Number.isSafeInteger(item.qty) ||
      item.qty < 1 ||
      item.qty > p.stock_quantity
    )
      fail(409, 'Stock or availability changed. Please review your cart.');
    cents += Math.round(p.price * 100) * item.qty;
  }
  if (!items.length || items.length > 100)
    fail(400, 'Your cart must contain 1–100 items.');
  return recordMockPayment(c, {
    customerId: user.id,
    checkoutKey,
    attemptKey,
    outcome: 'failed',
    amount: cents / 100,
  });
}
