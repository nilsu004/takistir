import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import { createApp } from '../src/app.js';
import { placeOrder } from '../src/service.js';
import { loadInvoice } from '../src/invoices.js';
import { FONT, invoiceContent, renderInvoicePdf } from '../src/invoice-pdf.js';
import {
  MAX_ATTEMPTS,
  sendInvoiceEmail,
  sendPendingInvoiceEmails,
  startInvoiceEmailWorker,
} from '../src/invoice-email.js';
import { mailerFromEnv, outboxMailer } from '../src/mailer.js';
import { freshDb, stopServer } from './postgres.js';

after(stopServer);

// SCRUM-61: invoice PDF and invoice email.

const customer = { id: 'CU-001', role: 'customer' };
const address = {
  name: 'Deniz Yılmaz',
  street: 'Örnek Mah. Çiçek Sok. No: 12',
  city: 'İstanbul',
  postcode: '34710',
};
// Accepted by the SCRUM-58 mock bank; ignored by servers without it.
const payment = () => ({
  key: crypto.randomUUID(),
  cardholder: 'Deniz Yılmaz',
  number: '4242 4242 4242 4242',
  expiry: '12/40',
  cvc: '123',
});

function fakeMailer({ fail = false, delayMs = 0 } = {}) {
  const sent = [];
  return {
    sent,
    async send(message) {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (fail) throw new Error('SMTP connection refused');
      sent.push(message);
    },
  };
}

async function order(
  db,
  key = 'invoice-1',
  items = [{ id: 'TK-001', qty: 2 }],
) {
  return db.tx((c) => placeOrder(c, customer, { key, items, address }));
}

const queue = async (db, id) =>
  (
    await db.query(
      'SELECT status, attempt_count, sent_at FROM invoice_emails WHERE order_id = $1',
      [id],
    )
  ).rows[0];

const sample = {
  id: 'TK-1001',
  invoiceNumber: 'TK-F-1001',
  customerName: 'Deniz Yılmaz',
  customerEmail: 'deniz@example.com',
  taxId: 'DEMO-001',
  address: 'Deniz Yılmaz · Örnek Mah. Çiçek Sok. No: 12, İstanbul 34710',
  date: new Date('2026-12-01T00:00:00Z'),
  currency: 'TRY',
  total: 3749.99,
  items: [
    { id: 'TK-001', name: 'İnci Küpe', qty: 2, price: 1250 },
    { id: 'TK-002', name: 'Gümüş Şerit Bileklik', qty: 1, price: 1249.99 },
  ],
};

test('invoice content keeps Turkish text and adds up the lines', () => {
  const content = invoiceContent(sample);
  assert.equal(content.title, 'Invoice TK-F-1001');
  assert.deepEqual(content.details.slice(0, 4), [
    ['Invoice number', 'TK-F-1001'],
    ['Order', 'TK-1001'],
    ['Date', '2026-12-01'],
    ['Customer', 'Deniz Yılmaz'],
  ]);
  assert.equal(content.details[6][1], sample.address);
  assert.deepEqual(
    content.rows.map((r) => [r.name, r.qty, r.price, r.total]),
    [
      ['İnci Küpe', 2, '1.250,00 TRY', '2.500,00 TRY'],
      ['Gümüş Şerit Bileklik', 1, '1.249,99 TRY', '1.249,99 TRY'],
    ],
  );
  assert.equal(content.total, '3.749,99 TRY');
});

test('the PDF is valid and embeds a font that can draw Turkish letters', async () => {
  const pdf = await renderInvoicePdf(sample);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.match(pdf.subarray(-8).toString(), /%%EOF\s*$/);
  assert.match(pdf.toString('latin1'), /DejaVuSans/);
  // Glyph 0 means "missing letter" (a box in the PDF).
  const doc = new PDFDocument();
  doc.font(FONT);
  for (const ch of 'şŞğĞıİüÜöÖçÇ')
    assert.notEqual(doc._font.font.glyphForCodePoint(ch.codePointAt(0)).id, 0);
  // Long invoices continue on a second page instead of being cut off.
  const many = {
    ...sample,
    items: Array.from({ length: 60 }, (_, i) => ({
      id: `TK-${i}`,
      name: `Ürün ${i}`,
      qty: 1,
      price: 1,
    })),
  };
  const pages = (await renderInvoicePdf(many))
    .toString('latin1')
    .match(/\/Type \/Page\b/g);
  assert(pages.length >= 2);
});

test('a queued invoice is emailed once to the customer with the PDF attached', async (t) => {
  const { db } = await freshDb(t);
  const id = await order(db);
  assert.equal((await queue(db, id)).status, 'pending');
  const mailer = fakeMailer();
  assert.equal(await sendInvoiceEmail(db, id, mailer), 'sent');
  // Already sent: nothing happens the second time.
  assert.equal(await sendInvoiceEmail(db, id, mailer), null);
  assert.equal(mailer.sent.length, 1);
  const [message] = mailer.sent;
  const invoice = await db.tx((c) => loadInvoice(c, id));
  assert.equal(message.to, 'deniz@example.com');
  assert.equal(message.subject, `Takıştır invoice ${invoice.invoiceNumber}`);
  assert.equal(message.messageId, `<${invoice.invoiceNumber}@takistir.local>`);
  assert.match(message.text, /Deniz Yılmaz/);
  assert.equal(message.attachments.length, 1);
  assert.equal(message.attachments[0].filename, `${invoice.invoiceNumber}.pdf`);
  assert.equal(message.attachments[0].contentType, 'application/pdf');
  assert.equal(
    message.attachments[0].content.subarray(0, 5).toString(),
    '%PDF-',
  );
  const row = await queue(db, id);
  assert.equal(row.status, 'sent');
  assert.equal(row.attempt_count, 1);
  assert(row.sent_at);
});

test('a failed send keeps the order, is retried later and stops after the limit', async (t) => {
  const { db } = await freshDb(t);
  const id = await order(db);
  assert.equal(
    await sendInvoiceEmail(db, id, fakeMailer({ fail: true })),
    'failed',
  );
  assert.equal(
    (await db.query('SELECT 1 FROM orders WHERE id = $1', [id])).rowCount,
    1,
  );
  assert.deepEqual(await sendPendingInvoiceEmails(db, fakeMailer()), {
    [id]: 'sent',
  });
  assert.equal((await queue(db, id)).attempt_count, 2);

  const other = await order(db, 'invoice-2');
  for (let i = 0; i < MAX_ATTEMPTS; i += 1)
    await sendPendingInvoiceEmails(db, fakeMailer({ fail: true }));
  assert.deepEqual(await queue(db, other), {
    status: 'failed',
    attempt_count: MAX_ATTEMPTS,
    sent_at: null,
  });
  // After the limit the worker leaves it for a person to look at.
  assert.deepEqual(await sendPendingInvoiceEmails(db, fakeMailer()), {});
});

test('an interrupted send is retried only while attempts are left, never a sixth time', async (t) => {
  const { db } = await freshDb(t);
  const crash = (id, attempts) =>
    db.query(
      `UPDATE invoice_emails SET status='sending', attempt_count=$2,
         claim_token=gen_random_uuid(), lease_until=now()-interval '1 second'
       WHERE order_id=$1`,
      [id, attempts],
    );
  // A worker crashed during the fourth attempt: the expired lease is retried.
  const id = await order(db);
  await crash(id, MAX_ATTEMPTS - 1);
  const mailer = fakeMailer();
  assert.deepEqual(await sendPendingInvoiceEmails(db, mailer), {
    [id]: 'sent',
  });
  assert.equal(mailer.sent.length, 1);

  // The same crash on the last attempt: no sixth attempt, recorded as failed.
  const other = await order(db, 'invoice-2');
  await crash(other, MAX_ATTEMPTS);
  assert.deepEqual(await sendPendingInvoiceEmails(db, mailer), {});
  assert.equal(await sendInvoiceEmail(db, other, mailer), null);
  assert.equal(mailer.sent.length, 1);
  assert.deepEqual(await queue(db, other), {
    status: 'failed',
    attempt_count: MAX_ATTEMPTS,
    sent_at: null,
  });
});

test('two workers running at the same time send each invoice once', async (t) => {
  const { db } = await freshDb(t);
  const ids = [
    await order(db, 'w-1'),
    await order(db, 'w-2', [{ id: 'TK-002', qty: 1 }]),
  ];
  const mailer = fakeMailer({ delayMs: 50 });
  await Promise.all([
    sendPendingInvoiceEmails(db, mailer),
    sendPendingInvoiceEmails(db, mailer),
  ]);
  assert.deepEqual(
    mailer.sent.map((m) => m.attachments[0].filename).sort(),
    ids.map((id) => `TK-F-${id.replace('TK-', '')}.pdf`).sort(),
  );
  for (const id of ids) assert.equal((await queue(db, id)).status, 'sent');
});

test('the outbox mailer saves the email with its PDF; SMTP is used only when configured', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'takistir-outbox-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { db } = await freshDb(t);
  const id = await order(db);
  const mailer = outboxMailer(dir);
  assert.equal(await sendInvoiceEmail(db, id, mailer), 'sent');
  const number = `TK-F-${id.replace('TK-', '')}`;
  assert.deepEqual(await readdir(dir), [`${number}.eml`]);
  const eml = await readFile(join(dir, `${number}.eml`), 'utf8');
  assert.match(eml, /^To: deniz@example\.com$/m);
  assert.match(eml, new RegExp(`filename=${number}\\.pdf`));
  assert.match(eml, /Content-Type: application\/pdf/);
  assert.match(eml, /JVBERi0/); // "%PDF-" in base64

  assert.equal(mailerFromEnv({}, { outboxDir: dir }).kind, 'outbox');
  assert.equal(
    mailerFromEnv({
      SMTP_HOST: 'smtp.example.com',
      SMTP_USER: 'a@example.com',
      SMTP_PASS: 'x',
    }).kind,
    'smtp',
  );
  assert.throws(
    () => mailerFromEnv({ SMTP_HOST: 'smtp.example.com' }),
    /MAIL_FROM/,
  );
});

async function api(t, mailer) {
  const { db } = await freshDb(t);
  const invoiceEmails = startInvoiceEmailWorker(db, mailer, {
    intervalMs: 3_600_000,
  });
  t.after(() => invoiceEmails.stop());
  const server = createApp({ db, invoiceEmails }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  function client() {
    let cookie = '';
    return async (path, method = 'GET', body) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Takistir-Request': '1',
          ...(cookie ? { Cookie: cookie } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      for (const c of res.headers.getSetCookie())
        if (c.startsWith('takistir_session=')) cookie = c.split(';')[0];
      const type = res.headers.get('content-type') ?? '';
      return {
        status: res.status,
        type,
        disposition: res.headers.get('content-disposition'),
        body: type.includes('json')
          ? await res.json()
          : Buffer.from(await res.arrayBuffer()),
      };
    };
  }
  async function signIn(email, password) {
    const c = client();
    assert.equal(
      (await c('/auth/login', 'POST', { email, password })).status,
      200,
    );
    return c;
  }
  return { db, client, signIn, invoiceEmails };
}

test('checkout sends the invoice email after the order is saved', async (t) => {
  const mailer = fakeMailer();
  const { signIn, invoiceEmails } = await api(t, mailer);
  const deniz = await signIn('deniz@example.com', 'CustomerDemo!24');
  const placed = await deniz('/orders', 'POST', {
    key: 'api-invoice',
    items: [{ id: 'TK-001', qty: 1 }],
    address,
    payment: payment(),
  });
  assert.equal(placed.status, 200);
  await invoiceEmails.runNow();
  assert.equal(mailer.sent.length, 1);
  assert.equal(
    mailer.sent[0].attachments[0].filename,
    `TK-F-${placed.body.data.replace('TK-', '')}.pdf`,
  );
});

test('the invoice PDF can be downloaded by its customer and managers only', async (t) => {
  const { db, client, signIn } = await api(t, fakeMailer());
  const id = await order(db);
  const number = `TK-F-${id.replace('TK-', '')}`;
  const deniz = await signIn('deniz@example.com', 'CustomerDemo!24');
  const own = await deniz(`/orders/${id}/invoice.pdf`);
  assert.equal(own.status, 200);
  assert.equal(own.type, 'application/pdf');
  assert.equal(own.disposition, `attachment; filename="${number}.pdf"`);
  assert.equal(own.body.subarray(0, 5).toString(), '%PDF-');

  const manager = await signIn('manager@takistir.local', 'ManagerDemo!24');
  assert.equal((await manager(`/orders/${id}/invoice.pdf`)).status, 200);

  const stranger = client();
  await stranger('/auth/register', 'POST', {
    email: 'other@example.com',
    name: 'Other',
    password: 'OtherPass!24',
  });
  assert.equal((await stranger(`/orders/${id}/invoice.pdf`)).status, 404);
  assert.equal((await client()(`/orders/${id}/invoice.pdf`)).status, 401);
  assert.equal((await deniz('/orders/TK-999999/invoice.pdf')).status, 404);
});
