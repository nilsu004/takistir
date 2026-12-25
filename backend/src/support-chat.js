import { setTimeout as delay } from 'node:timers/promises';
import { agentConversations, customerContext } from './support-context.js';
import {
  claimConversation,
  closeConversation,
  conversation,
  createConversation,
  queuedConversations,
} from './support-storage.js';
import { fail, text } from './service.js';

const messageFields =
  'id, sender_kind AS "senderKind", body, created_at AS "createdAt"';
const batchSize = 100;
const heartbeatInterval = 15_000;
const streamLifetime = 60_000;

function cursor(value) {
  if (value === undefined) return '0';
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9][0-9]{0,18})$/.test(value) ||
    BigInt(value) > 9223372036854775807n
  )
    fail(400, 'Invalid message cursor.');
  return value;
}

async function readMessages(c, principal, id, after) {
  const chat = await conversation(c, principal, id);
  const { rows } = await c.query(
    `SELECT ${messageFields} FROM support_messages
     WHERE conversation_id=$1 AND id>$2 ORDER BY id LIMIT $3`,
    [id, after, batchSize + 1],
  );
  const messages = rows.slice(0, batchSize);
  return {
    ...(chat.status === 'closed' && { closed: true }),
    messages,
    nextCursor: messages.at(-1)?.id ?? after,
    hasMore: rows.length > batchSize,
  };
}

async function sendMessage(c, principal, id, input) {
  // Serialize sends per conversation so committed messages cannot appear
  // behind a cursor already delivered to a client.
  const row = await conversation(c, principal, id, { lock: true });
  const senderKind = principal.user
    ? principal.user.role === 'support-agent'
      ? 'agent'
      : 'customer'
    : 'guest';
  const key = text(input?.key, 'Message retry key', 100);
  const body = text(input?.body, 'Message', 2000);
  if (key.includes('\0') || body.includes('\0'))
    fail(400, 'Messages and retry keys must not contain null characters.');
  const prior = (
    await c.query(
      `SELECT ${messageFields} FROM support_messages
       WHERE conversation_id=$1 AND sender_kind=$2 AND client_key=$3`,
      [id, senderKind, key],
    )
  ).rows[0];
  if (prior) {
    if (prior.body !== body)
      fail(409, 'This retry key belongs to a different message.');
    return { message: prior, created: false };
  }
  if (row.status === 'closed') fail(409, 'This conversation is closed.');
  const { rows } = await c.query(
    `INSERT INTO support_messages(conversation_id,sender_kind,sender_user_id,client_key,body)
     VALUES ($1,$2,$3,$4,$5) RETURNING ${messageFields}`,
    [id, senderKind, principal.user?.id ?? null, key, body],
  );
  return { message: rows[0], created: true };
}

export function mountSupportChat(
  app,
  { db, guestHash, issueGuestCookie, sessionUser },
) {
  const path = '/api/support/conversations';
  const principalFor = (req) => ({
    user: req.user,
    guestTokenHash: guestHash(req),
  });

  app.post(path, async (req, res) => {
    const principal = principalFor(req);
    if (!principal.user && !principal.guestTokenHash)
      principal.guestTokenHash = issueGuestCookie(res);
    const id = await db.tx((c) => createConversation(c, principal));
    res.status(201).json({ id });
  });

  app.get(`${path}/queue`, async (req, res) => {
    const rows = await queuedConversations(db, req.user);
    res.json({
      conversations: rows.map(({ id, created_at }) => ({
        id,
        createdAt: created_at,
      })),
    });
  });

  app.get(`${path}/assigned`, async (req, res) => {
    res.json({ conversations: await agentConversations(db, req.user) });
  });

  app.post(`${path}/:id/claim`, async (req, res) => {
    await db.tx((c) => claimConversation(c, req.user, req.params.id));
    res.status(204).end();
  });

  app.post(`${path}/:id/close`, async (req, res) => {
    const { user } = req;
    if (user?.role !== 'support-agent')
      fail(user ? 403 : 401, 'Support Agent access is required.');
    await db.tx((c) => closeConversation(c, { user }, req.params.id));
    res.status(204).end();
  });

  app.get(`${path}/:id/context`, async (req, res) => {
    res.json(await db.tx((c) => customerContext(c, req.user, req.params.id)));
  });

  app.get(`${path}/:id/messages`, async (req, res) => {
    const after = cursor(req.query.after);
    res.json(
      await db.tx((c) =>
        readMessages(c, principalFor(req), req.params.id, after),
      ),
    );
  });

  app.post(`${path}/:id/messages`, async (req, res) => {
    const result = await db.tx((c) =>
      sendMessage(c, principalFor(req), req.params.id, req.body),
    );
    res.status(result.created ? 201 : 200).json(result.message);
  });

  app.get(`${path}/:id/events`, async (req, res, next) => {
    let after = cursor(req.get('Last-Event-ID') ?? req.query.after);
    const { id } = req.params;
    const principal = principalFor(req);
    const read = () => db.tx((c) => readMessages(c, principal, id, after));
    let page = await read();
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    if (req.method === 'HEAD' || res.destroyed) return res.end();
    const disconnected = new AbortController();
    res.once('close', () => disconnected.abort());
    res.flushHeaders();
    res.write(': connected\n\n');
    const deadline = Date.now() + streamLifetime;
    let heartbeat = Date.now() + heartbeatInterval;
    try {
      while (!disconnected.signal.aborted && Date.now() < deadline) {
        for (const message of page.messages) {
          if (
            !res.write(
              `id: ${message.id}\nevent: message\ndata: ${JSON.stringify(message)}\n\n`,
            )
          )
            return res.end();
        }
        if (page.closed && !page.hasMore) {
          res.write('event: closed\ndata: {}\n\n');
          break;
        }
        after = page.nextCursor;
        if (Date.now() >= heartbeat) {
          if (!res.write(': heartbeat\n\n')) return res.end();
          heartbeat = Date.now() + heartbeatInterval;
        }
        if (!page.hasMore)
          await delay(500, undefined, { signal: disconnected.signal });
        if (principal.user) {
          const user = await sessionUser(req.sessionHash);
          if (
            user?.id !== principal.user.id ||
            user.role !== principal.user.role
          )
            break;
        }
        page = await read();
      }
    } catch (error) {
      if (error.name !== 'AbortError' && error.status !== 404)
        return next(error);
    }
    res.end();
  });
}
