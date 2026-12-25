import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const vite = await createServer({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  server: { middlewareMode: true, ws: false, watch: null },
  appType: 'custom',
});
after(() => vite.close());
const { InvoiceDocument } = await vite.ssrLoadModule(
  '/src/invoice/InvoiceDocument.jsx',
);
const user = {
  role: 'customer',
  name: 'Current name',
  email: 'current@example.com',
};
const invoice = {
  invoiceNumber: 'TK-F-STORED-42',
  date: '2026-11-20',
  status: 'Delivered',
  customerName: 'Özgür Şahin',
  customerEmail: 'stored@example.com',
  taxId: '123456',
  address: 'Çiçek Sokak, İzmir',
  currency: 'TRY',
  total: 73.25,
  items: [{ id: 'TK-001', name: 'Stored necklace', qty: 2, price: 12 }],
};
const render = (props) =>
  renderToStaticMarkup(
    createElement(InvoiceDocument, { id: 'TK-42', user, ...props }),
  );
test('invoice renders the API snapshot and stored total rather than the current profile or computed total', () => {
  const html = render({ data: invoice });
  for (const value of [
    'TK-F-STORED-42',
    'Özgür Şahin',
    'stored@example.com',
    '123456',
    'Çiçek Sokak',
    'Stored necklace',
    '73.25',
  ])
    assert.ok(html.includes(value), value);
  assert.ok(!html.includes('Current name'));
  assert.ok(html.includes('This invoice was also emailed to'));
});
test('invoice shows the last four card digits only when the order has them', () => {
  assert.match(
    render({ data: { ...invoice, cardLast4: '0042' } }),
    /Paid with card \*\*\*\* 0042/,
  );
  assert.doesNotMatch(
    render({ data: { ...invoice, cardLast4: null } }),
    /Paid with card/,
  );
});
test('invoice links to an encoded PDF download endpoint', () => {
  const html = renderToStaticMarkup(
    createElement(InvoiceDocument, { id: 'TK/42', user, data: invoice }),
  );
  assert.match(html, /href="\/api\/orders\/TK%2F42\/invoice.pdf" download/);
});
test('invoice handles loading, missing invoice and network errors', () => {
  assert.match(render({ loading: true }), /Loading invoice/);
  assert.match(render({ error: { status: 404 } }), /Invoice not found/);
  assert.match(
    render({ error: new Error('Connection failed') }),
    /role="alert".*Connection failed/,
  );
});
