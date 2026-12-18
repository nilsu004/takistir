import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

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

const customer = { id: 'CU-1', role: 'customer' };
const order = { customerId: customer.id, id: 'TK-99' };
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

test('managers, guests and other customers cannot cancel an order', () => {
  for (const user of [
    null,
    { ...customer, id: 'CU-2' },
    { ...customer, role: 'product-manager' },
    { ...customer, role: 'sales-manager' },
  ]) {
    for (const status of ['Processing', 'Delivered'])
      assert.doesNotMatch(actions({ status }, user), /Cancel order/);
  }
});
