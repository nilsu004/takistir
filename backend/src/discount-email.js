import { randomUUID } from 'node:crypto';

// Requirement 11: tells customers by email that a product on their wishlist is
// discounted. It works like the refund emails (SCRUM-94): applyDiscount queues
// one email per customer in the campaign's transaction, and this sender claims
// it in a short transaction, sends it outside any transaction and records the
// result. A failed send is retried; after MAX_ATTEMPTS it stays "failed" for a
// person to look at.

export const MAX_ATTEMPTS = 5;

const money = (value) => `${Number(value).toFixed(2)} TRY`;

// "was" is the price just before this campaign. The percentage is always taken
// off the list price, so that is shown too when the two differ (a campaign that
// replaces an earlier one).
const itemLine = ({ name, price, previousPrice, listPrice }) => {
  const list =
    previousPrice === listPrice ? '' : `, list price ${money(listPrice)}`;
  return `- ${name}: ${money(price)} (was ${money(previousPrice)}${list})`;
};

/** Everything the email shows: the stored campaign prices and the customer. */
export async function loadDiscount(c, id) {
  const { rows } = await c.query(
    `SELECT e.id, e.items, d.percent, u.name AS "customerName",
            u.email AS "customerEmail"
     FROM discount_emails e
     JOIN discount_operations d ON d.id = e.operation_id
     JOIN users u ON u.id = e.customer_id
     WHERE e.id = $1`,
    [id],
  );
  if (!rows.length) throw new Error(`Discount email ${id} was not found.`);
  return rows[0];
}

export function discountEmail(discount) {
  const { items, percent } = discount;
  const what =
    items.length === 1 ? items[0].name : `${items.length} wishlist products`;
  return {
    to: discount.customerEmail,
    subject: `Takıştır: ${percent}% off ${what}`,
    // A stable id lets mail servers recognise a resend of the same email.
    messageId: `<discount-${discount.id}@takistir.local>`,
    text: [
      `Hello ${discount.customerName},`,
      '',
      `Good news: ${percent}% discount on your wishlist.`,
      '',
      ...items.map(itemLine),
      '',
      'You receive this email because you saved these products to your wishlist.',
      '',
      'Takıştır',
    ].join('\n'),
  };
}

// An email is claimed only while it has attempts left; this also applies to a
// send whose lease expired (for example after a crash during sending).
async function claimDiscountEmail(c, id) {
  const { rows } = await c.query(
    `UPDATE discount_emails SET status = 'sending', attempt_count = attempt_count + 1,
       claim_token = $2, lease_until = now() + interval '5 minutes', updated_at = now()
     WHERE id = $1 AND attempt_count < $3
       AND (status IN ('pending', 'failed')
         OR (status = 'sending' AND lease_until <= now()))
     RETURNING claim_token`,
    [id, randomUUID(), MAX_ATTEMPTS],
  );
  return rows[0]?.claim_token ?? null;
}

/** A stale sender cannot finish a newer attempt or overwrite a sent email. */
async function finishDiscountEmail(c, id, claimToken, sent) {
  const { rows } = await c.query(
    `UPDATE discount_emails SET status = $3::varchar,
       sent_at = CASE WHEN $3::varchar = 'sent' THEN now() ELSE NULL END,
       claim_token = NULL, lease_until = NULL, updated_at = now()
     WHERE id = $1 AND status = 'sending' AND claim_token = $2
     RETURNING status`,
    [id, claimToken, sent ? 'sent' : 'failed'],
  );
  return rows[0]?.status ?? null;
}

/**
 * Sends one queued discount email. Returns 'sent', 'failed' or null when the
 * email is not waiting (already sent, or another sender has it).
 */
export async function sendDiscountEmail(db, id, mailer) {
  const claimToken = await db.tx((c) => claimDiscountEmail(c, id));
  if (!claimToken) return null;
  let sent = false;
  try {
    const discount = await db.tx((c) => loadDiscount(c, id), {
      readOnly: true,
    });
    await mailer.send(discountEmail(discount));
    sent = true;
  } catch (error) {
    console.error(`Discount email ${id} failed: ${error.message}`);
  }
  return db.tx((c) => finishDiscountEmail(c, id, claimToken, sent));
}

/**
 * Sends the discount emails that are waiting (new, failed or lease expired),
 * up to `limit`. Returns the result of each one by id.
 */
export async function sendPendingDiscountEmails(
  db,
  mailer,
  { limit = 20 } = {},
) {
  // A last attempt that never finished is recorded as failed, so it is not
  // left "sending" forever and is not tried a sixth time.
  await db.query(
    `UPDATE discount_emails SET status = 'failed', claim_token = NULL,
       lease_until = NULL, updated_at = now()
     WHERE status = 'sending' AND lease_until <= now() AND attempt_count >= $1`,
    [MAX_ATTEMPTS],
  );
  const { rows } = await db.query(
    `SELECT id FROM discount_emails
     WHERE attempt_count < $1
       AND (status IN ('pending', 'failed')
         OR (status = 'sending' AND lease_until <= now()))
     ORDER BY updated_at, id
     LIMIT $2`,
    [MAX_ATTEMPTS, limit],
  );
  const results = {};
  for (const { id } of rows)
    results[id] = await sendDiscountEmail(db, id, mailer);
  return results;
}

/**
 * Runs the sender after each campaign (`kick`) and every `intervalMs` for
 * retries. Only one run at a time; a kick during a run starts one more run.
 */
export function startDiscountEmailWorker(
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
          await sendPendingDiscountEmails(db, mailer);
        } catch (error) {
          console.error(`Discount email worker: ${error.message}`);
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
