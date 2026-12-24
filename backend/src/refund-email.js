import { randomUUID } from 'node:crypto';

// SCRUM-94: tells the customer by email that their refund was approved and how
// much was refunded (requirement 16). It works like the invoice emails
// (SCRUM-61): resolveReturn queues one email in the approval transaction, and
// this sender claims it in a short transaction, sends it outside any
// transaction and records the result. A failed send is retried; after
// MAX_ATTEMPTS it stays "failed" for a person to look at.

export const MAX_ATTEMPTS = 5;

const money = (value) => `${Number(value).toFixed(2)} TRY`;

/** Everything the email shows, read from the stored refund and order. */
export async function loadRefund(c, returnId) {
  const head = (
    await c.query(
      `SELECT f.return_id AS "returnId", f.amount, f.approved_at AS "approvedAt",
              r.order_id AS "orderId", u.name AS "customerName",
              u.email AS "customerEmail", o.card_last4 AS "cardLast4"
       FROM refunds f
       JOIN return_requests r ON r.id = f.return_id
       JOIN orders o ON o.id = r.order_id
       JOIN users u ON u.id = o.customer_id
       WHERE f.return_id = $1`,
      [returnId],
    )
  ).rows[0];
  if (!head) throw new Error(`Refund ${returnId} was not found.`);
  const { rows: items } = await c.query(
    `SELECT oi.product_name AS name, ri.quantity, oi.unit_price AS "unitPrice"
     FROM return_request_items ri
     JOIN return_requests r ON r.id = ri.return_id
     JOIN order_items oi ON oi.order_id = r.order_id AND oi.product_id = ri.product_id
     WHERE ri.return_id = $1
     ORDER BY oi.product_name, ri.product_id`,
    [returnId],
  );
  return { ...head, amount: Number(head.amount), items };
}

export function refundEmail(refund) {
  // Orders placed before SCRUM-150 have no card digits.
  const card = refund.cardLast4 ? ` (**** ${refund.cardLast4})` : '';
  return {
    to: refund.customerEmail,
    subject: `Takıştır refund approved for order ${refund.orderId}`,
    // A stable id lets mail servers recognise a resend of the same email.
    messageId: `<refund-${refund.returnId}@takistir.local>`,
    text: [
      `Hello ${refund.customerName},`,
      '',
      `Your return for order ${refund.orderId} has been received and approved.`,
      `Refunded amount: ${money(refund.amount)}`,
      '',
      'Returned items (refunded at the price you paid):',
      ...refund.items.map(
        (i) => `- ${i.quantity} × ${i.name}: ${money(i.unitPrice)} each`,
      ),
      '',
      `The amount is refunded to the card you paid with${card}.`,
      'This is a demo store, so no real money is moved.',
      '',
      'Takıştır',
    ].join('\n'),
  };
}

// An email is claimed only while it has attempts left; this also applies to a
// send whose lease expired (for example after a crash during sending).
export async function claimRefundEmail(c, returnId) {
  const { rows } = await c.query(
    `UPDATE refund_emails SET status = 'sending', attempt_count = attempt_count + 1,
       claim_token = $2, lease_until = now() + interval '5 minutes', updated_at = now()
     WHERE return_id = $1 AND attempt_count < $3
       AND (status IN ('pending', 'failed')
         OR (status = 'sending' AND lease_until <= now()))
     RETURNING return_id, claim_token, attempt_count`,
    [returnId, randomUUID(), MAX_ATTEMPTS],
  );
  return rows[0] ?? null;
}

/** A stale sender cannot finish a newer attempt or overwrite a sent email. */
export async function finishRefundEmail(c, returnId, claimToken, sent) {
  if (typeof sent !== 'boolean') throw new TypeError('sent must be a boolean.');
  const { rows } = await c.query(
    `UPDATE refund_emails SET status = $3::varchar,
       sent_at = CASE WHEN $3::varchar = 'sent' THEN now() ELSE NULL END,
       claim_token = NULL, lease_until = NULL, updated_at = now()
     WHERE return_id = $1 AND status = 'sending' AND claim_token = $2
     RETURNING return_id, status, attempt_count, sent_at`,
    [returnId, claimToken, sent ? 'sent' : 'failed'],
  );
  return rows[0] ?? null;
}

/**
 * Sends one queued refund email. Returns 'sent', 'failed' or null when the
 * email is not waiting (already sent, or another sender has it).
 */
export async function sendRefundEmail(db, returnId, mailer) {
  const claim = await db.tx((c) => claimRefundEmail(c, returnId));
  if (!claim) return null;
  let sent = false;
  try {
    const refund = await db.tx((c) => loadRefund(c, returnId), {
      readOnly: true,
    });
    await mailer.send(refundEmail(refund));
    sent = true;
  } catch (error) {
    console.error(`Refund email for ${returnId} failed: ${error.message}`);
  }
  const done = await db.tx((c) =>
    finishRefundEmail(c, returnId, claim.claim_token, sent),
  );
  return done ? done.status : null;
}

/** Sends every refund email that is waiting (new, failed or lease expired). */
export async function sendPendingRefundEmails(db, mailer, { limit = 20 } = {}) {
  // A last attempt that never finished is recorded as failed, so it is not
  // left "sending" forever and is not tried a sixth time.
  await db.query(
    `UPDATE refund_emails SET status = 'failed', claim_token = NULL,
       lease_until = NULL, updated_at = now()
     WHERE status = 'sending' AND lease_until <= now() AND attempt_count >= $1`,
    [MAX_ATTEMPTS],
  );
  const { rows } = await db.query(
    `SELECT return_id FROM refund_emails
     WHERE attempt_count < $1
       AND (status IN ('pending', 'failed')
         OR (status = 'sending' AND lease_until <= now()))
     ORDER BY updated_at, return_id
     LIMIT $2`,
    [MAX_ATTEMPTS, limit],
  );
  const results = {};
  for (const { return_id } of rows)
    results[return_id] = await sendRefundEmail(db, return_id, mailer);
  return results;
}

/**
 * Runs the sender after each approval (`kick`) and every `intervalMs` for
 * retries. Only one run at a time; a kick during a run starts one more run.
 */
export function startRefundEmailWorker(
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
          await sendPendingRefundEmails(db, mailer);
        } catch (error) {
          console.error(`Refund email worker: ${error.message}`);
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
