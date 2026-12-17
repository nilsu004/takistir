import {
  claimInvoiceEmail,
  finishInvoiceEmail,
  loadInvoice,
} from './invoices.js';
import { renderInvoicePdf } from './invoice-pdf.js';

// SCRUM-61: sends the invoice PDF to the customer using the SCRUM-60 queue.
// Each email is claimed in its own short transaction, sent outside any
// transaction, and its result is recorded afterwards. Checkout never waits for
// email and is never rolled back by an email failure. A failed send is retried
// later; after MAX_ATTEMPTS it stays "failed" for a person to look at.

export const MAX_ATTEMPTS = 5;

export function invoiceEmail(invoice, pdf) {
  const name = `${invoice.invoiceNumber}.pdf`;
  return {
    to: invoice.customerEmail,
    subject: `Takıştır invoice ${invoice.invoiceNumber}`,
    // A stable id lets mail servers recognise a resend of the same invoice.
    messageId: `<${invoice.invoiceNumber}@takistir.local>`,
    text: [
      `Hello ${invoice.customerName},`,
      '',
      `Thank you for your order ${invoice.id}. Your payment has been confirmed.`,
      `The invoice ${invoice.invoiceNumber} is attached as a PDF.`,
      '',
      'Takıştır',
    ].join('\n'),
    attachments: [
      { filename: name, content: pdf, contentType: 'application/pdf' },
    ],
  };
}

/**
 * Sends one queued invoice email. Returns 'sent', 'failed' or null when the
 * email is not waiting (already sent, or another worker is sending it).
 */
export async function sendInvoiceEmail(db, orderId, mailer) {
  const claim = await db.tx((c) => claimInvoiceEmail(c, orderId, MAX_ATTEMPTS));
  if (!claim) return null;
  let sent = false;
  try {
    const snapshot = await db.tx((c) => loadInvoice(c, orderId), {
      readOnly: true,
    });
    const invoice = { id: orderId, ...snapshot };
    await mailer.send(invoiceEmail(invoice, await renderInvoicePdf(invoice)));
    sent = true;
  } catch (error) {
    console.error(`Invoice email for ${orderId} failed: ${error.message}`);
  }
  const done = await db.tx((c) =>
    finishInvoiceEmail(c, orderId, claim.claim_token, sent),
  );
  return done ? done.status : null;
}

/** Sends every email that is waiting (new, failed or with an expired lease). */
export async function sendPendingInvoiceEmails(
  db,
  mailer,
  { limit = 20 } = {},
) {
  // A last attempt that never finished is recorded as failed, so it is not
  // left "sending" forever and is not tried a sixth time.
  await db.query(
    `UPDATE invoice_emails SET status = 'failed', claim_token = NULL,
       lease_until = NULL, updated_at = now()
     WHERE status = 'sending' AND lease_until <= now() AND attempt_count >= $1`,
    [MAX_ATTEMPTS],
  );
  const { rows } = await db.query(
    `SELECT order_id FROM invoice_emails
     WHERE attempt_count < $1
       AND (status IN ('pending', 'failed')
         OR (status = 'sending' AND lease_until <= now()))
     ORDER BY updated_at, order_id
     LIMIT $2`,
    [MAX_ATTEMPTS, limit],
  );
  const results = {};
  for (const { order_id } of rows)
    results[order_id] = await sendInvoiceEmail(db, order_id, mailer);
  return results;
}

/**
 * Runs the sender after each checkout (`kick`) and every `intervalMs` for
 * retries. Only one run at a time; a kick during a run starts one more run.
 */
export function startInvoiceEmailWorker(
  db,
  mailer,
  { intervalMs = 30_000 } = {},
) {
  let running = null;
  let again = false;
  const run = async () => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        try {
          await sendPendingInvoiceEmails(db, mailer);
        } catch (error) {
          console.error(`Invoice email worker: ${error.message}`);
        }
      } while (again);
    })();
    try {
      await running;
    } finally {
      running = null;
    }
  };
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return {
    kick: () => {
      run();
    },
    runNow: run,
    stop: () => clearInterval(timer),
  };
}
