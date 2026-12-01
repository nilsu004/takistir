import { randomUUID } from 'node:crypto';
import { placeOrder } from '../src/service.js';

export const buyer = { id: 'CU-001', role: 'customer' };
export const salesperson = { id: 'SM-001', role: 'sales-manager' };
export const shippingAddress = {
  name: 'Deniz',
  street: 'Demo street 1',
  city: 'İstanbul',
  postcode: '34000',
  phone: '+90 555 000 00 00',
};
export const buy = (db, items = [{ id: 'TK-001', qty: 2 }]) =>
  db.tx((c) =>
    placeOrder(c, buyer, {
      key: randomUUID(),
      items,
      address: shippingAddress,
    }),
  );
export const inventory = async (db) =>
  (await db.query('SELECT code,stock_quantity FROM products ORDER BY id')).rows;
export async function anotherUser(db, id, role = 'customer') {
  await db.query(
    `INSERT INTO users(id,name,email,role,password_hash)
     SELECT $1,$1,$2,$3,password_hash FROM users WHERE id='CU-001'`,
    [id, `${id.toLowerCase()}@example.com`, role],
  );
  return { id, role };
}
