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
stream or send messages. Other sessions receive `404`. An agent gets access
after claiming the conversation through the existing storage layer. The queue,
claim and customer context HTTP endpoints are tracked in SCRUM-100.
