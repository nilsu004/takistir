import test from 'node:test';
import assert from 'node:assert/strict';
import { createOrdersClient } from './orders-client.js';

test('order clients encode IDs and filters, omit All and forward cancellation', async () => {
  const calls = [];
  const client = createOrdersClient(async (...args) => {
    calls.push(args);
    return { data: [] };
  });
  const signal = new AbortController().signal;
  await client.listOrders({ status: 'All' }, { signal });
  await client.listOrders({ status: 'In transit', completed: false });
  await client.getOrder('TK/42', { signal });
  await client.listDeliveries({ completed: true });
  assert.equal(calls[0][0], '/orders');
  assert.equal(calls[0][1].signal, signal);
  assert.equal(calls[1][0], '/orders?status=In+transit&completed=false');
  assert.equal(calls[2][0], '/orders/TK%2F42');
  assert.equal(calls[2][1].signal, signal);
  assert.equal(calls[3][0], '/manager/deliveries?completed=true');
});
