# Realtime support chat API (SCRUM-97)

Use same-origin requests with the existing session cookie. Guests receive an
HTTP-only support cookie when they create their first conversation. Include
`X-Takistir-Request: 1` on POSTs and send JSON for message bodies.

| Method | Path                                              | Response                                                                            |
| ------ | ------------------------------------------------- | ----------------------------------------------------------------------------------- |
| POST   | `/api/support/conversations`                      | `201` with `{ id }` for a new queued conversation                                   |
| POST   | `/api/support/conversations/:id/messages`         | `201` with the saved message, or `200` for an identical retry. Send `{ key, body }` |
| GET    | `/api/support/conversations/:id/messages?after=0` | `{ messages, nextCursor, hasMore }` with up to 100 messages                         |
| GET    | `/api/support/conversations/:id/events?after=0`   | Server-Sent Events containing committed messages in order                           |

A message object contains `id` (a decimal string), `senderKind` (`guest`,
`customer` or `agent`), `body` and `createdAt`. Generate a unique key per send
(for example with `crypto.randomUUID()`) and keep it for retries. A reused key
with a different body or a new send after closure returns `409`. Keep message
bodies as plain text when rendering.

Start an `EventSource` using the last history page's `nextCursor` (or `0` to
stream from the beginning). Each event's SSE ID is its message ID. Browsers
automatically send `Last-Event-ID` on reconnect, and it takes precedence over
the query cursor. The feed checks PostgreSQL for committed messages, including
messages sent through another API process.

Only the owning customer or guest and the assigned support agent can read,
stream or send messages. Other sessions receive `404`.

## Support agent API (SCRUM-100)

Use the support agent's session cookie, and include `X-Takistir-Request: 1`
when claiming or closing a conversation. These routes return `401` without a session and
`403` for other signed-in roles.

| Method | Path                                     | Success response                                                                                                                                                             |
| ------ | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/support/conversations/queue`       | `{ conversations }` with `{ id, createdAt }` for each queued chat, oldest first                                                                                              |
| GET    | `/api/support/conversations/assigned`    | `{ conversations }` with `{ id, createdAt, customerName }` for each open chat assigned to this agent, oldest first. Guest names are `null`.                                  |
| POST   | `/api/support/conversations/:id/claim`   | `204` with an empty body. The same agent can retry an active claim. Another agent's claim or a closed chat returns `409`. A missing chat returns `404`.                      |
| POST   | `/api/support/conversations/:id/close`   | `204` with an empty body, including a repeated close by the assigned agent. Unclaimed, missing or differently assigned conversations return `404`.                           |
| GET    | `/api/support/conversations/:id/context` | `{ guest: true }` for guests or `{ guest: false, profile, cart, orders, wishlist }` for registered customers. Missing chats and chats assigned to someone else return `404`. |

The profile contains `name`, `email` and `address`. Cart items contain
`productId`, `name`, `quantity` and `price`, and wishlist items contain
`productId`, `name` and `price`. Orders include `id`, `date`, `status`,
`deliveryId`, `trackingNumber` and `total`, newest first. Prices and totals
are JSON numbers. The queue contains no customer
identity. Once claimed, the conversation is available to its agent for chat
history, streaming and replies.

Closing a conversation removes it from active assignments. The customer or
guest and assigned agent can still read history. New messages and attachments
return `409`. Identical retries of previously saved messages or attachments
remain valid.
