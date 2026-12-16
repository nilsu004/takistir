import { randomUUID } from 'node:crypto';
import { fail, text } from './service.js';

const hashPattern = /^[0-9a-f]{64}$/;
const idPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const mimeTypes = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'video/mp4',
  'video/webm',
]);

// Internal DB contract for SCRUM-103. Mutations must run inside db.tx.
// principal.user comes from the authenticated session; guestTokenHash is the
// server's SHA-256 of an opaque guest cookie, never a body/query parameter.
function owner(principal) {
  if (principal?.user) {
    if (principal.user.role !== 'customer')
      fail(403, 'Only customers can open a support conversation.');
    return { customerId: principal.user.id, guestHash: null };
  }
  if (!hashPattern.test(principal?.guestTokenHash ?? ''))
    fail(401, 'A customer session or guest support token is required.');
  return { customerId: null, guestHash: principal.guestTokenHash };
}
function agent(user) {
  if (user?.role !== 'support-agent')
    fail(user ? 403 : 401, 'Support Agent access is required.');
}
function participant(row, principal) {
  const user = principal?.user;
  // An authenticated staff identity cannot fall back to guest credentials.
  if (user)
    return (
      (user.role === 'customer' && row.customer_id === user.id) ||
      (user.role === 'support-agent' && row.agent_id === user.id)
    );
  return (
    hashPattern.test(principal?.guestTokenHash ?? '') &&
    row.guest_token_hash === principal.guestTokenHash
  );
}
export async function conversation(c, principal, id, { lock = false } = {}) {
  if (!idPattern.test(id ?? '')) fail(404, 'Conversation not found.');
  const row = (
    await c.query(
      `SELECT * FROM support_conversations WHERE id=$1 ${lock ? 'FOR UPDATE' : 'FOR SHARE'}`,
      [id],
    )
  ).rows[0];
  if (!row || !participant(row, principal))
    fail(404, 'Conversation not found.');
  return row;
}

export async function createConversation(c, principal) {
  const { customerId, guestHash } = owner(principal);
  const id = randomUUID();
  await c.query(
    'INSERT INTO support_conversations(id,customer_id,guest_token_hash) VALUES ($1,$2,$3)',
    [id, customerId, guestHash],
  );
  return id;
}

/** Queue cards expose no customer identity, token hash, filename or file key. */
export async function queuedConversations(c, user) {
  agent(user);
  return (
    await c.query(
      "SELECT id, created_at FROM support_conversations WHERE status='queued' ORDER BY created_at,id",
    )
  ).rows;
}

/** The row lock serializes competing claims and attachments/closure. */
export async function claimConversation(c, user, id) {
  agent(user);
  if (!idPattern.test(id ?? '')) fail(404, 'Conversation not found.');
  const row = (
    await c.query(
      'SELECT * FROM support_conversations WHERE id=$1 FOR UPDATE',
      [id],
    )
  ).rows[0];
  if (!row) fail(404, 'Conversation not found.');
  if (row.status === 'active' && row.agent_id === user.id) return;
  if (row.status !== 'queued')
    fail(409, 'This conversation is already claimed or closed.');
  await c.query(
    "UPDATE support_conversations SET agent_id=$2,status='active' WHERE id=$1",
    [id, user.id],
  );
}

export async function closeConversation(c, principal, id) {
  const row = await conversation(c, principal, id, { lock: true });
  if (row.status === 'closed') return;
  await c.query(
    "UPDATE support_conversations SET status='closed',closed_at=now() WHERE id=$1",
    [id],
  );
}

/**
 * Call after SCRUM-103 validates the actual file bytes, detects their MIME type
 * and computes their digest. maxBytes is a trusted server upload policy.
 * The generated storage key is returned only to the authorized upload handler.
 */
export async function storeAttachment(
  c,
  principal,
  conversationId,
  input,
  { maxBytes } = {},
) {
  const row = await conversation(c, principal, conversationId, { lock: true });
  const key = text(input?.key, 'Attachment retry key', 100);
  const filename = text(input?.filename, 'Filename', 255);
  if (/[\x00-\x1f\x7f/\\]/.test(filename))
    fail(400, 'Filename must not contain paths or control characters.');
  if (!mimeTypes.has(input?.mimeType))
    fail(400, 'Choose a supported PDF, image or video file.');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 2147483647)
    throw new Error(
      'Configure a positive upload size limit within INTEGER range.',
    );
  if (
    !Number.isSafeInteger(input?.byteSize) ||
    input.byteSize < 1 ||
    input.byteSize > maxBytes
  )
    fail(400, `File size must be between 1 and ${maxBytes} bytes.`);
  if (!hashPattern.test(input?.sha256 ?? ''))
    fail(400, 'A SHA-256 digest of the validated file is required.');
  const senderKind = principal?.user
    ? principal.user.role === 'customer'
      ? 'customer'
      : 'agent'
    : 'guest';
  const senderId = principal?.user?.id ?? null;
  const prior = (
    await c.query(
      'SELECT * FROM support_attachments WHERE conversation_id=$1 AND client_key=$2',
      [conversationId, key],
    )
  ).rows[0];
  if (prior) {
    if (
      prior.sender_kind !== senderKind ||
      prior.sender_user_id !== senderId ||
      prior.filename !== filename ||
      prior.mime_type !== input.mimeType ||
      prior.byte_size !== input.byteSize ||
      prior.sha256 !== input.sha256
    )
      fail(409, 'This retry key belongs to a different attachment.');
    return { id: prior.id, storageKey: prior.storage_key };
  }
  if (row.status === 'closed') fail(409, 'This conversation is closed.');
  const id = randomUUID();
  const storageKey = randomUUID();
  await c.query(
    `INSERT INTO support_attachments(id,conversation_id,sender_kind,sender_user_id,client_key,filename,storage_key,mime_type,byte_size,sha256)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      id,
      conversationId,
      senderKind,
      senderId,
      key,
      filename,
      storageKey,
      input.mimeType,
      input.byteSize,
      input.sha256,
    ],
  );
  return { id, storageKey };
}

/** Authorize every download before handing this internal file key to storage. */
export async function attachmentFor(
  c,
  principal,
  conversationId,
  attachmentId,
) {
  await conversation(c, principal, conversationId);
  if (!idPattern.test(attachmentId ?? '')) fail(404, 'Attachment not found.');
  const row = (
    await c.query(
      `SELECT id,filename,storage_key,mime_type,byte_size,sha256,created_at
       FROM support_attachments WHERE id=$1 AND conversation_id=$2`,
      [attachmentId, conversationId],
    )
  ).rows[0];
  if (!row) fail(404, 'Attachment not found.');
  return row;
}
