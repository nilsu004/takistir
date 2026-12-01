# Support ownership and attachment storage (SCRUM-102)

Owner Mahmut, reviewer Ezgi, parent SCRUM-36. Requirements 13 and 17.
Migration `012_create_support_attachment_storage.sql` and internal helpers
`backend/src/support-storage.js` provide the DB contract for Ezgi's SCRUM-103
secure upload/download implementation and Nilsu's SCRUM-104 client. They do not
introduce HTTP routes, live messaging, object storage or a public file server.

```mermaid
erDiagram
    users o|--o{ support_conversations : customer_or_agent
    support_conversations ||--o{ support_attachments : contains
    users o|--o{ support_attachments : authenticated_sender
```

## Dictionary and constraints

| Conversation column | Type / default      | Rule                                                               |
| ------------------- | ------------------- | ------------------------------------------------------------------ |
| id                  | UUID                | Server-generated PK                                                |
| customer_id         | VARCHAR(60), NULL   | Optional user FK, restricted deletion                              |
| guest_token_hash    | CHAR(64), NULL      | Optional SHA-256 lowercase hex; exactly one owner field is present |
| agent_id            | VARCHAR(60), NULL   | Claimed Support Agent FK, restricted deletion                      |
| status              | VARCHAR(10), queued | queued, active, closed with state CHECK below                      |
| created_at          | TIMESTAMPTZ, now()  | Creation time, queue ordering                                      |
| closed_at           | TIMESTAMPTZ, NULL   | Required only for closed state                                     |

Queued means no agent and no close timestamp. Active requires an agent and no
close timestamp. Closed requires a close timestamp and preserves the assigned
agent, if one existed. A customer may close an unclaimed conversation. Owners
can have multiple conversations; no unsupported one-open-chat limit is imposed.
Indexes cover customer lookup, agent lookup and the queued creation-time list.

| Attachment column | Type / default     | Rule                                                     |
| ----------------- | ------------------ | -------------------------------------------------------- |
| id                | UUID               | Server-generated PK                                      |
| conversation_id   | UUID               | Required conversation FK; deletion restricted            |
| sender_kind       | VARCHAR(10)        | customer, guest or agent; derived by helper              |
| sender_user_id    | VARCHAR(60), NULL  | Required user FK for customer/agent; NULL only for guest |
| client_key        | VARCHAR(100)       | Required nonblank; unique within conversation            |
| filename          | VARCHAR(255)       | Display name, never a path or object key                 |
| storage_key       | UUID               | Server-generated unique opaque private object key        |
| mime_type         | VARCHAR(100)       | PDF, JPEG, PNG, GIF, WebP, MP4 or WebM allowlist         |
| byte_size         | INTEGER            | Positive, validated against handler's server size policy |
| sha256            | CHAR(64)           | Required lowercase SHA-256 of validated bytes            |
| created_at        | TIMESTAMPTZ, now() | Attachment creation audit                                |

Conversation/time and sender indexes support lookups. User, conversation and
attachment FKs retain referenced history. Metadata has no raw guest cookie,
public URL, client-supplied filesystem path or file contents. The database
enforces ownership shape, states, FKs, positive sizes, MIME allowlist, digests
and retry uniqueness. Cross-table role/participant checks are performed by the
helpers; this project does not use database row-level security.

## Handler contract

Every mutation runs inside `db.tx`. Pass a trusted principal as
`{user: req.user}` for authenticated sessions or `{guestTokenHash}` for guests.
The upload handler must create a random high-entropy HttpOnly guest cookie and
hash it on the server. Do not accept a user, role, owner ID, guest hash, sender,
size policy or storage key from the request body as authorization.
An authenticated staff identity cannot fall back to a supplied guest hash.

| Helper                                                    | Authorization and behavior                                                                     |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| createConversation(c, principal)                          | Customer or server-identified guest; creates queued conversation                               |
| queuedConversations(c, user)                              | Support Agent only; returns ID/time cards without owner/file details                           |
| claimConversation(c, user, id)                            | Support Agent only; locks row, queued → active; same agent retry succeeds, competitors get 409 |
| closeConversation(c, principal, id)                       | Owner or assigned agent; locks row, closes once                                                |
| storeAttachment(c, principal, id, input, {maxBytes})      | Owner or assigned agent; locks conversation, validates metadata, inserts once                  |
| attachmentFor(c, principal, conversationId, attachmentId) | Owner or assigned agent; authorizes before returning internal file key                         |

Unknown/unrelated participants receive 404, including other customers,
unassigned Support Agents and Sales/Product Managers. Claiming a queue card is
required before an agent can upload or download. An attachment ID is always
matched with its conversation ID. Both customer-to-agent and agent-to-customer
uploads use the same ownership checks. A guest must retain the original cookie.

`storeAttachment` input is `{key,filename,mimeType,byteSize,sha256}`. It accepts
only positive integer byte sizes within a required server-configured `maxBytes`
(at most PostgreSQL INTEGER range), rejects paths/control characters in names,
and accepts only listed MIME types. A missing server size policy is a
configuration error. These checks do not inspect bytes. **SCRUM-103 must detect
the real MIME type, validate signatures/content, enforce size while streaming,
compute the digest and handle storage/upload errors before trusting metadata.**

The helper returns `{id,storageKey}` for the private storage handler. Concurrent
identical retry keys return that same pair; changed content, filename, MIME,
size or sender gets 409. Closed conversations reject new uploads and claims.
Identical completed retries and authorized historical downloads still work.
There is no reassignment/reopen helper in this contract.

Write bytes to private storage using the generated key and an idempotent
put-if-absent operation. Roll back metadata if the write fails. A DB failure
after a successful external write can leave an unreferenced private object;
clean those up through the storage integration. Never expose the object before
authorization. A download handler calls `attachmentFor` in `db.tx` (a normal
transaction, because it takes a share lock), then streams privately with a safe
encoded Content-Disposition and validated Content-Type. Do not expose storage
keys in public state, queue cards or long-lived public download links.

Example fixture uses the existing CU-001 customer/SA-001 agent, a synthetic
`return-photo.png` attachment, a 1,200-byte metadata size and a synthetic SHA-256.
No real personal files are seeded. The raw guest test cookie is hashed before
creation. Nine tests in `backend/test/support-storage.test.js` cover customer
and guest ownership, private queue cards, competing claims, both directions,
cross-conversation access, idempotency conflicts, validation failures, closure,
schema constraints and rollback. Run on native PostgreSQL to establish actual
multi-session locking; the WASM fixture serializes transactions.
