import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import {
  claimConversation,
  closeConversation,
} from '../src/support-storage.js';
import { anotherUser, buyer, salesperson } from './order-fixtures.js';
import { freshDb, stopServer } from './postgres.js';

after(stopServer);

const path = '/api/support/conversations';
const agent = { id: 'SA-001', role: 'support-agent' };

async function fixture(t) {
  const { db } = await freshDb(t);
  const server = createApp({ db }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    return closed;
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function client(user) {
    let cookie = '';
    if (user) {
      const token = randomBytes(32).toString('hex');
      const hash = createHash('sha256').update(token).digest('hex');
      await db.query(
        "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES ($1,$2,now()+interval '1 hour')",
        [hash, user.id],
      );
      cookie = `takistir_session=${token}`;
    }
    return async (route, { method = 'GET', body, headers = {} } = {}) => {
      const response = await fetch(base + route, {
        method,
        headers: {
          'X-Takistir-Request': '1',
          ...(body && { 'Content-Type': 'application/json' }),
          ...(cookie && { Cookie: cookie }),
          ...headers,
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(8_000),
      });
      const issued = response.headers.get('set-cookie');
      if (issued) cookie = issued.split(';')[0];
      return response;
    };
  }
  return { db, client };
}

async function start(client) {
  const response = await client(path, { method: 'POST' });
  assert.equal(response.status, 201);
  return (await response.json()).id;
}

const send = (client, id, key, body) =>
  client(`${path}/${id}/messages`, { method: 'POST', body: { key, body } });

const claim = (client, id) => client(`${path}/${id}/claim`, { method: 'POST' });

test('only the assigned agent can close a chat and retain its transcript', async (t) => {
  const { db, client } = await fixture(t);
  const customer = await client(buyer);
  const guest = await client();
  const support = await client(agent);
  const other = await client(
    await anotherUser(db, 'CLOSE-AGENT', 'support-agent'),
  );
  const id = await start(customer);
  const close = (actor) => actor(`${path}/${id}/close`, { method: 'POST' });

  assert.equal((await close(guest)).status, 401);
  assert.equal((await close(customer)).status, 403);
  assert.equal((await close(support)).status, 404);
  assert.equal((await claim(support, id)).status, 204);
  assert.equal((await close(other)).status, 404);
  const posted = await send(customer, id, 'pre-close', 'My order has arrived.');
  assert.equal(posted.status, 201);
  const message = await posted.json();

  const results = await Promise.all([close(support), close(support)]);
  for (const result of results) {
    assert.equal(result.status, 204);
    assert.equal(await result.text(), '');
  }
  const assigned = await support(`${path}/assigned`);
  assert.equal(assigned.status, 200);
  assert.deepEqual(await assigned.json(), { conversations: [] });
  assert.equal((await send(support, id, 'new', 'Thanks.')).status, 409);
  assert.equal(
    (await send(customer, id, 'pre-close', message.body)).status,
    200,
  );
  for (const participant of [support, customer]) {
    const history = await participant(`${path}/${id}/messages`);
    assert.equal(history.status, 200);
    assert.deepEqual((await history.json()).messages, [message]);
  }
  assert.equal((await other(`${path}/${id}/messages`)).status, 404);
});

test('the support queue exposes only queued IDs and timestamps to agents', async (t) => {
  const { db, client } = await fixture(t);
  const customer = await client(buyer);
  const guest = await client();
  const staff = await client(salesperson);
  const support = await client(agent);
  const queued = await start(customer);
  const claimed = await start(guest);
  assert.equal((await claim(support, claimed)).status, 204);

  const route = `${path}/queue`;
  assert.equal((await guest(route)).status, 401);
  assert.equal((await customer(route)).status, 403);
  assert.equal((await staff(route)).status, 403);
  const response = await support(route);
  assert.equal(response.status, 200);
  const row = (
    await db.query('SELECT created_at FROM support_conversations WHERE id=$1', [
      queued,
    ])
  ).rows[0];
  assert.deepEqual(await response.json(), {
    conversations: [{ id: queued, createdAt: row.created_at.toISOString() }],
  });
});

test('concurrent HTTP claims have one winner and retries preserve ownership', async (t) => {
  const { db, client } = await fixture(t);
  const customer = await client(buyer);
  const guest = await client();
  const secondAgent = await anotherUser(db, 'CLAIM-AGENT', 'support-agent');
  const agents = await Promise.all([client(agent), client(secondAgent)]);
  const id = await start(customer);
  assert.equal((await claim(guest, id)).status, 401);
  assert.equal((await claim(customer, id)).status, 403);
  assert.equal((await claim(agents[0], 'invalid')).status, 404);

  const results = await Promise.all(
    agents.map((support) => claim(support, id)),
  );
  assert.deepEqual(results.map(({ status }) => status).sort(), [204, 409]);
  const winner = agents[results.findIndex(({ status }) => status === 204)];
  const loser = agents[results.findIndex(({ status }) => status === 409)];
  assert.equal((await claim(winner, id)).status, 204);

  const assigned = `${path}/assigned`;
  assert.equal((await customer(assigned)).status, 403);
  const response = await winner(assigned);
  assert.equal(response.status, 200);
  assert.deepEqual(
    (await response.json()).conversations.map((chat) => chat.id),
    [id],
  );
  assert.deepEqual(await (await loser(assigned)).json(), { conversations: [] });

  await db.tx((c) => closeConversation(c, { user: buyer }, id));
  assert.equal((await claim(winner, id)).status, 409);
  assert.deepEqual(await (await winner(assigned)).json(), {
    conversations: [],
  });
});

test('only the assigned agent receives customer context and guests have no account data', async (t) => {
  const { db, client } = await fixture(t);
  const customer = await client(buyer);
  const guest = await client();
  const support = await client(agent);
  const other = await client(
    await anotherUser(db, 'CONTEXT-HTTP-AGENT', 'support-agent'),
  );
  const customerId = await start(customer);
  const guestId = await start(guest);
  const route = `${path}/${customerId}/context`;

  assert.equal((await support(route)).status, 404);
  assert.equal((await claim(support, customerId)).status, 204);
  assert.equal((await claim(support, guestId)).status, 204);
  assert.equal((await guest(route)).status, 401);
  assert.equal((await customer(route)).status, 403);
  assert.equal((await other(route)).status, 404);
  const response = await support(route);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const context = await response.json();
  assert.equal(context.guest, false);
  assert.deepEqual(Object.keys(context.profile).sort(), [
    'address',
    'email',
    'name',
  ]);
  assert.equal(context.profile.email, 'deniz@example.com');
  const guestResponse = await support(`${path}/${guestId}/context`);
  assert.equal(guestResponse.status, 200);
  assert.deepEqual(await guestResponse.json(), { guest: true });
});

async function* messages(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  let pending = '';
  for await (const chunk of response.body.pipeThrough(
    new TextDecoderStream(),
  )) {
    pending += chunk;
    const frames = pending.split('\n\n');
    pending = frames.pop();
    for (const frame of frames) {
      const data = frame.split('\n').find((line) => line.startsWith('data: '));
      if (data) {
        const message = JSON.parse(data.slice(6));
        assert.ok(frame.startsWith(`id: ${message.id}\n`));
        yield message;
      }
    }
  }
}

test('customer and assigned agent receive committed messages live and replay only missed messages on reconnect', async (t) => {
  const { db, client } = await fixture(t);
  const customer = await client(buyer);
  const assigned = await client(agent);
  const id = await start(customer);
  await db.tx((c) => claimConversation(c, agent, id));
  const events = `${path}/${id}/events`;
  const customerStream = messages(await customer(events));
  const agentStream = messages(await assigned(events));
  try {
    const first = await send(customer, id, '1', 'Yardım eder misiniz?');
    assert.equal(first.status, 201);
    const sent = await first.json();
    assert.equal(sent.senderKind, 'customer');
    assert.deepEqual((await agentStream.next()).value, sent);
    assert.deepEqual((await customerStream.next()).value, sent);
    await customerStream.return();

    const reply = await send(assigned, id, '1', 'Elbette.');
    assert.equal(reply.status, 201);
    const expected = await reply.json();
    assert.equal(expected.senderKind, 'agent');
    const resumed = messages(
      await customer(`${events}?after=0`, {
        headers: { 'Last-Event-ID': sent.id },
      }),
    );
    try {
      assert.deepEqual((await resumed.next()).value, expected);
    } finally {
      await resumed.return();
    }
  } finally {
    await agentStream.return();
    await customerStream.return();
  }
});

test('guest history, sending and streaming are isolated to the guest and assigned agent', async (t) => {
  const { db, client } = await fixture(t);
  const guest = await client();
  const outsider = await client();
  const customer = await client(buyer);
  const staff = await client(salesperson);
  const assigned = await client(agent);
  const otherAgent = await client(
    await anotherUser(db, 'OTHER-SUPPORT', 'support-agent'),
  );
  const id = await start(guest);
  await start(outsider);
  assert.equal((await assigned(`${path}/${id}/events`)).status, 404);
  assert.equal((await staff(path, { method: 'POST' })).status, 403);
  await db.tx((c) => claimConversation(c, agent, id));

  for (const nonParticipant of [outsider, customer, staff, otherAgent]) {
    assert.equal((await nonParticipant(`${path}/${id}/messages`)).status, 404);
    assert.equal((await nonParticipant(`${path}/${id}/events`)).status, 404);
    assert.equal((await send(nonParticipant, id, '1', 'Hello')).status, 404);
  }

  const sent = await send(guest, id, '1', 'Merhaba');
  assert.equal(sent.status, 201);
  const expected = await sent.json();
  assert.equal(expected.senderKind, 'guest');
  const history = await assigned(`${path}/${id}/messages`);
  assert.deepEqual(await history.json(), {
    messages: [expected],
    nextCursor: expected.id,
    hasMore: false,
  });
  assert.equal(
    (await guest(`${path}/${id}/messages?after=invalid`)).status,
    400,
  );
});

test('history batches and the live stream share a cursor without skipping messages', async (t) => {
  const { db, client } = await fixture(t);
  const customer = await client(buyer);
  const id = await start(customer);
  const history = `${path}/${id}/messages`;
  await db.query(
    `INSERT INTO support_messages(conversation_id, sender_kind, sender_user_id, client_key, body)
     SELECT $1, 'customer', $2, 'message-' || n, 'Message ' || n
     FROM generate_series(1, 101) AS n ORDER BY n`,
    [id, buyer.id],
  );

  const first = await customer(history);
  assert.equal(first.status, 200);
  const firstPage = await first.json();
  assert.equal(firstPage.hasMore, true);
  assert.deepEqual(
    firstPage.messages.map((message) => message.body),
    Array.from({ length: 100 }, (_, index) => `Message ${index + 1}`),
  );
  assert.equal(firstPage.nextCursor, firstPage.messages.at(-1).id);

  const second = await customer(`${history}?after=${firstPage.nextCursor}`);
  assert.equal(second.status, 200);
  const secondPage = await second.json();
  assert.equal(secondPage.hasMore, false);
  assert.deepEqual(
    secondPage.messages.map((message) => message.body),
    ['Message 101'],
  );
  assert.equal(secondPage.nextCursor, secondPage.messages[0].id);

  const stream = messages(
    await customer(`${path}/${id}/events?after=${secondPage.nextCursor}`),
  );
  try {
    const sent = await send(customer, id, 'new', 'Live message');
    assert.equal(sent.status, 201);
    assert.deepEqual((await stream.next()).value, await sent.json());
  } finally {
    await stream.return();
  }
});

test('logging out ends an already open support stream', async (t) => {
  const { db, client } = await fixture(t);
  const customer = await client(buyer);
  const assigned = await client(agent);
  const id = await start(customer);
  await db.tx((c) => claimConversation(c, agent, id));
  const events = `${path}/${id}/events`;
  const stream = messages(await customer(events));

  try {
    const logout = await customer('/api/auth/logout', { method: 'POST' });
    assert.equal(logout.status, 200);
    await logout.json();
    const sent = await send(assigned, id, 'after-logout', 'Agent reply');
    assert.equal(sent.status, 201);
    await sent.json();
    assert.equal((await stream.next()).done, true);
    assert.equal((await customer(events)).status, 404);
  } finally {
    await stream.return();
  }
});

test('concurrent send retries deduplicate and closing a chat blocks new sends', async (t) => {
  const { db, client } = await fixture(t);
  const customer = await client(buyer);
  const id = await start(customer);
  const responses = await Promise.all([
    send(customer, id, 'retry', 'Hello'),
    send(customer, id, 'retry', 'Hello'),
  ]);
  assert.deepEqual(
    responses.map((response) => response.status).sort(),
    [200, 201],
  );
  const [first, second] = await Promise.all(
    responses.map((response) => response.json()),
  );
  assert.deepEqual(first, second);
  assert.equal(
    (await send(customer, id, 'retry', 'Different message')).status,
    409,
  );
  await db.tx((c) => closeConversation(c, { user: buyer }, id));
  assert.equal((await send(customer, id, 'new', 'Closed')).status, 409);
  assert.equal((await send(customer, id, 'retry', 'Hello')).status, 200);
});

test('SCRUM-96: each message saves who sent it', async (t) => {
  const { db, client } = await fixture(t);
  const customer = await client(buyer);
  const assigned = await client(agent);
  const guest = await client();

  const customerChat = await start(customer);
  await db.tx((c) => claimConversation(c, agent, customerChat));
  assert.equal(
    (await send(customer, customerChat, '1', 'Merhaba')).status,
    201,
  );
  assert.equal(
    (await send(assigned, customerChat, '1', 'Merhaba!')).status,
    201,
  );

  const guestChat = await start(guest);
  assert.equal(
    (await send(guest, guestChat, '1', 'Kargo ne zaman?')).status,
    201,
  );

  const { rows } = await db.query(
    'SELECT sender_kind, sender_user_id FROM support_messages ORDER BY id',
  );
  assert.deepEqual(rows, [
    { sender_kind: 'customer', sender_user_id: buyer.id },
    { sender_kind: 'agent', sender_user_id: agent.id },
    { sender_kind: 'guest', sender_user_id: null },
  ]);
});

for (const actor of [buyer, undefined]) {
  test(
    `closing notifies a live ${actor ? 'customer' : 'guest'} after the last reply`,
    { timeout: 10000 },
    async (t) => {
      const { client } = await fixture(t);
      const owner = await client(actor);
      const support = await client(agent);
      const id = await start(owner);
      await claim(support, id);
      const stream = await owner(`${path}/${id}/events`, {
        signal: AbortSignal.timeout(6000),
      });
      await send(support, id, 'final', 'Goodbye');
      assert.equal(
        (await support(`${path}/${id}/close`, { method: 'POST' })).status,
        204,
      );
      assert.match(
        await stream.text(),
        /Goodbye[\s\S]*event: closed\ndata: {}/,
      );
      assert.equal(
        (await (await owner(`${path}/${id}/messages`)).json()).closed,
        true,
      );
    },
  );
}
