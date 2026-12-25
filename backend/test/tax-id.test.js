// SCRUM-154: a customer can enter a tax ID, and it appears on the invoice
// (requirement 14).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { stopServer } from './postgres.js';
import { fixture } from './customer-api-fixture.js';
import { card } from './payment.js';

after(stopServer);

const account = {
  email: 'new@example.com',
  name: 'New Customer',
  password: 'TestPass!24',
};
const profile = { name: 'Deniz', email: 'deniz@example.com', home: 'Moda' };
const taxId = async (client) => (await client('/state')).body.state.user.taxId;
const invoice = async (client, id) =>
  (await client(`/orders/${id}/invoice`)).body;

test('a tax ID entered at registration is saved and printed on the invoice', async (t) => {
  const { guest: newCustomer } = await fixture(t);
  const registered = await newCustomer('/auth/register', 'POST', {
    ...account,
    taxId: ' 1234567890 ',
  });
  assert.equal(registered.status, 200);
  assert.equal(await taxId(newCustomer), '1234567890');

  const order = await newCustomer('/orders', 'POST', {
    payment: card(),
    key: randomUUID(),
    address: {
      name: 'New',
      street: 'S 1',
      city: 'İstanbul',
      postcode: '34000',
    },
    items: [{ id: 'TK-001', qty: 1 }],
  });
  assert.equal(order.status, 200);
  assert.equal(
    (await invoice(newCustomer, order.body.data)).taxId,
    '1234567890',
  );
});

test('a new tax ID is used on new invoices; old invoices keep theirs', async (t) => {
  const { customer, buy } = await fixture(t);
  const first = await buy([{ id: 'TK-001', qty: 1 }]);
  const saved = await customer('/profile', 'PATCH', {
    ...profile,
    taxId: '9876543210',
  });
  assert.equal(saved.status, 200);
  const second = await buy([{ id: 'TK-001', qty: 1 }]);
  assert.equal((await invoice(customer, first)).taxId, 'DEMO-001');
  assert.equal((await invoice(customer, second)).taxId, '9876543210');
});

test('the tax ID is optional: leaving it out keeps it, an empty one clears it', async (t) => {
  const { customer, other } = await fixture(t);
  assert.equal(await taxId(other), ''); // registered without one
  assert.equal((await customer('/profile', 'PATCH', profile)).status, 200);
  assert.equal(await taxId(customer), 'DEMO-001');
  await customer('/profile', 'PATCH', { ...profile, taxId: ' ' });
  assert.equal(await taxId(customer), '');
});

test('invalid tax IDs are refused and save nothing', async (t) => {
  const { db, customer, guest } = await fixture(t);
  for (const value of ['1'.repeat(41), 42, {}]) {
    const edited = await customer('/profile', 'PATCH', {
      ...profile,
      name: 'Changed',
      taxId: value,
    });
    assert.equal(edited.status, 400);
    const registered = await guest('/auth/register', 'POST', {
      ...account,
      taxId: value,
    });
    assert.equal(registered.status, 400);
  }
  const { rows } = await db.query(
    "SELECT 1 FROM users WHERE email = 'new@example.com' OR name = 'Changed'",
  );
  assert.equal(rows.length, 0);
  assert.equal(await taxId(customer), 'DEMO-001');
});

test('staff accounts cannot store a tax ID', async (t) => {
  const { sales } = await fixture(t);
  const saved = await sales('/profile', 'PATCH', {
    name: 'Sales',
    email: 'sales@takistir.local',
    home: '',
    taxId: '123',
  });
  assert.equal(saved.status, 200);
  assert.equal(await taxId(sales), '');
});
