import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { returnableItems } from '../data.js';
import { returnSelection } from './return-selection.js';

const vite = await createServer({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  server: { middlewareMode: true, ws: false, watch: null },
  appType: 'custom',
});
after(() => vite.close());
const { StoreContext } = await vite.ssrLoadModule('/src/store-context.js');
const { OrderActions, deliveryStatus } = await vite.ssrLoadModule(
  '/src/orders/OrderActions.jsx',
);
const { ReturnForm } = await vite.ssrLoadModule('/src/orders/ReturnForm.jsx');

const customer = { id: 'CU-1', role: 'customer' };
const daysAgo = (days) =>
  new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
const order = {
  customerId: customer.id,
  id: 'TK-99',
  status: 'Delivered',
  date: daysAgo(0),
  items: [
    { id: 'A', name: 'Pearl', price: 0.1, qty: 3 },
    { id: 'B', name: 'Ring', price: 45.25, qty: 1 },
  ],
};
function render(component, props, user = customer) {
  return renderToStaticMarkup(
    createElement(
      StoreContext.Provider,
      { value: { user } },
      createElement(component, props),
    ),
  );
}
function actions(fields, user) {
  return render(OrderActions, { order: { ...order, ...fields } }, user);
}

test('only the owner sees cancellation and only while processing', () => {
  assert.match(actions({ status: 'Processing' }), /Cancel order/);
  for (const status of ['In transit', 'Delivered', 'Cancelled'])
    assert.doesNotMatch(actions({ status }), /Cancel order/);
  assert.equal(deliveryStatus({ status: 'Cancelled' }), 'Delivery cancelled');
  assert.match(actions({ status: 'Cancelled' }), /View invoice/);
});

test('managers, guests and other customers cannot start either action', () => {
  for (const user of [
    null,
    { ...customer, id: 'CU-2' },
    { ...customer, role: 'product-manager' },
    { ...customer, role: 'sales-manager' },
  ]) {
    for (const status of ['Processing', 'Delivered'])
      assert.doesNotMatch(
        actions({ status }, user),
        /Cancel order|Request a return/,
      );
  }
});

test('only delivered orders through day 30 allow a return', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 18) });
  for (const day of [0, 30])
    assert.match(actions({ date: daysAgo(day) }), /Request a return/);
  assert.match(actions({ date: daysAgo(31) }), /outside that window/);
  for (const fields of [
    { date: daysAgo(-1) },
    { date: daysAgo(31) },
    { status: 'Processing' },
    { status: 'In transit' },
    { status: 'Cancelled' },
  ])
    assert.doesNotMatch(actions(fields), /Request a return/);
});

test('return starts with no selections, bounded quantities and submit disabled', () => {
  const html = render(ReturnForm, { order, items: order.items });
  assert.doesNotMatch(html, /checked=""/);
  assert.match(html, /Select at least one item/);
  assert.match(html, /<select[^>]*Quantity for Pearl[^>]*disabled/);
  assert.match(html, /<option value="3">3/);
  assert.doesNotMatch(html, /<option value="4"/);
  assert.match(html, /<button[^>]*type="submit"[^>]*disabled/);
});

test('the return button stays while items remain and hides when every item was requested', () => {
  const request = (status, ...items) => ({ id: 'R-' + status, status, items });
  const one = [request('Approved', { id: 'A', qty: 2 })];
  // Two of three A are used; one A and B are left.
  assert.deepEqual(
    returnableItems({ ...order, returnRequests: one }).map((i) => [
      i.id,
      i.qty,
    ]),
    [
      ['A', 1],
      ['B', 1],
    ],
  );
  assert.match(actions({ returnRequests: one }), /Request a return/);
  assert.match(
    actions({ returnRequests: one, date: daysAgo(31) }),
    /outside that window/,
  );

  // A rejected item stays closed, the other item does not.
  const rejected = [request('Rejected', { id: 'B', qty: 1 }), ...one];
  assert.deepEqual(
    returnableItems({ ...order, returnRequests: rejected }).map((i) => i.id),
    ['A'],
  );

  const all = [request('Awaiting item', { id: 'A', qty: 1 }), ...rejected];
  assert.deepEqual(returnableItems({ ...order, returnRequests: all }), []);
  for (const date of [daysAgo(0), daysAgo(31)])
    assert.doesNotMatch(
      actions({ returnRequests: all, date }),
      /Request a return|outside that window/,
    );
});

test('the return form offers only the remaining items and quantities', () => {
  const returnRequests = [
    { id: 'R-1', status: 'Rejected', items: [{ id: 'B', qty: 1 }] },
    { id: 'R-2', status: 'Awaiting item', items: [{ id: 'A', qty: 1 }] },
  ];
  const html = render(ReturnForm, {
    order,
    items: returnableItems({ ...order, returnRequests }),
  });
  assert.match(html, /2 can be returned/);
  assert.match(html, /<option value="2">2/);
  assert.doesNotMatch(html, /<option value="3"|Ring|one request per order/);
});

test('partial returns use purchased prices in cents and reject the whole invalid selection', () => {
  assert.deepEqual(returnSelection(order.items, { A: 3 }), { amount: 0.3 });
  assert.deepEqual(returnSelection(order.items, { A: 2, B: 1 }), {
    amount: 45.45,
  });
  for (const selected of [
    {},
    { A: 0 },
    { A: -1 },
    { A: 1.5 },
    { A: '1' },
    { A: 1, B: 2 },
    { A: 1, C: 1 },
  ])
    assert.ok(returnSelection(order.items, selected).error);
});
