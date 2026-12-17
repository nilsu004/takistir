import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import express from 'express';
import {
  attachmentFor,
  conversation,
  storeAttachment,
} from './support-storage.js';
import { fail } from './service.js';

// SCRUM-103: file transport for support chat attachments (requirement 13).
// SCRUM-102 (support-storage.js) owns the metadata and who may see it; this
// module checks the real file bytes, keeps the files on disk and serves them
// only to the conversation's participants.

export const DEFAULT_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

const mp4Brands = new Set([
  'isom',
  'iso2',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'dash',
  'M4V ',
  'MSNV',
]);
const ascii = (bytes, offset, text) =>
  bytes.length >= offset + text.length &&
  bytes.subarray(offset, offset + text.length).toString('latin1') === text;
const startsWith = (bytes, signature) =>
  bytes.length >= signature.length &&
  signature.every((value, i) => bytes[i] === value);

/**
 * Detects the file type from its first bytes. The filename and the type the
 * browser claims are never trusted: a renamed .exe stays unsupported.
 * Returns null for anything that is not one of the allowed types.
 */
export function detectMimeType(bytes) {
  if (ascii(bytes, 0, '%PDF-')) return 'application/pdf';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    return 'image/png';
  if (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a'))
    return 'image/gif';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return 'image/webp';
  // MP4 shares its "ftyp" box with HEIC photos and QuickTime movies, so the
  // major brand must be an MP4 one.
  if (
    ascii(bytes, 4, 'ftyp') &&
    mp4Brands.has(bytes.subarray(8, 12).toString('latin1'))
  )
    return 'video/mp4';
  // WebM is a Matroska (EBML) file whose DocType element says "webm".
  if (
    startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3]) &&
    bytes.subarray(0, 64).includes(Buffer.from('webm', 'latin1'))
  )
    return 'video/webm';
  return null;
}

/** Files are named by their random storage key, never by the user's filename. */
export function attachmentFiles(dir) {
  const path = (storageKey) => join(dir, storageKey);
  return {
    dir,
    path,
    async saveTemporary(bytes) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const temporary = join(dir, `upload-${randomUUID()}.part`);
      await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' });
      return temporary;
    },
    async exists(storageKey) {
      return stat(path(storageKey)).then(
        (s) => s.isFile(),
        () => false,
      );
    },
    async keep(temporary, storageKey) {
      await rename(temporary, path(storageKey));
    },
    async discard(file) {
      await rm(file, { force: true });
    },
  };
}

function header(req, name, label, max) {
  const raw = req.get(name);
  if (!raw) fail(400, `${label} is required.`);
  let value;
  try {
    value = decodeURIComponent(raw);
  } catch {
    fail(400, `${label} must be URL-encoded UTF-8.`);
  }
  if (value.length > max)
    fail(400, `${label} must contain at most ${max} characters.`);
  return value;
}

const publicFields = `id, sender_kind AS "senderKind", filename,
  mime_type AS "mimeType", byte_size AS "byteSize", sha256,
  created_at AS "createdAt"`;

async function describe(c, id) {
  return (
    await c.query(
      `SELECT ${publicFields} FROM support_attachments WHERE id=$1`,
      [id],
    )
  ).rows[0];
}

// RFC 6266: an ASCII fallback plus the exact UTF-8 name for modern browsers.
function disposition(filename) {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\%;]/g, '_');
  const exact = encodeURIComponent(filename).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${exact}`;
}

export function mountSupportAttachments(
  app,
  { db, principalFor, dir, maxBytes = DEFAULT_MAX_ATTACHMENT_BYTES },
) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 2147483647)
    throw new Error('The attachment size limit must be a positive integer.');
  const files = attachmentFiles(dir);
  const path = '/api/support/conversations/:id/attachments';

  // Only participants may send a body at all: the conversation is checked
  // before any upload bytes are read.
  async function participantOnly(req, _res, next) {
    await db.tx((c) => conversation(c, principalFor(req), req.params.id));
    if (!req.is('application/octet-stream'))
      fail(415, 'Send the file as application/octet-stream.');
    next();
  }

  app.post(
    path,
    participantOnly,
    express.raw({ type: 'application/octet-stream', limit: maxBytes }),
    async (req, res) => {
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!bytes.length) fail(400, 'The file is empty.');
      const key = header(req, 'X-Attachment-Key', 'Attachment retry key', 100);
      const filename = header(req, 'X-Attachment-Name', 'Filename', 255);
      const mimeType = detectMimeType(bytes);
      if (!mimeType)
        fail(
          415,
          'Only PDF, JPEG, PNG, GIF, WebP, MP4 and WebM files can be sent.',
        );
      const input = {
        key,
        filename,
        mimeType,
        byteSize: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
      const temporary = await files.saveTemporary(bytes);
      let kept = null;
      let result;
      try {
        result = await db.tx(async (c) => {
          // storeAttachment locks the conversation row, so retries with the
          // same key are handled one at a time.
          const { id, storageKey } = await storeAttachment(
            c,
            principalFor(req),
            req.params.id,
            input,
            { maxBytes },
          );
          const created = !(await files.exists(storageKey));
          if (created) {
            await files.keep(temporary, storageKey);
            kept = files.path(storageKey);
          }
          return { created, attachment: await describe(c, id) };
        });
      } catch (error) {
        // The database row was rolled back, so its file must not stay behind.
        if (kept) await files.discard(kept);
        throw error;
      } finally {
        await files.discard(temporary);
      }
      // Answer only after cleanup, so a finished upload leaves no temp file.
      res.status(result.created ? 201 : 200).json(result.attachment);
    },
  );

  app.get(path, async (req, res) => {
    const attachments = await db.tx(async (c) => {
      await conversation(c, principalFor(req), req.params.id);
      return (
        await c.query(
          `SELECT ${publicFields} FROM support_attachments
           WHERE conversation_id=$1 ORDER BY created_at, id`,
          [req.params.id],
        )
      ).rows;
    });
    res.json({ attachments });
  });

  app.get(`${path}/:attachmentId`, async (req, res, next) => {
    const row = await db.tx((c) =>
      attachmentFor(
        c,
        principalFor(req),
        req.params.id,
        req.params.attachmentId,
      ),
    );
    const file = files.path(row.storage_key);
    const size = await stat(file).then(
      (s) => s.size,
      () => null,
    );
    if (size !== row.byte_size) fail(404, 'Attachment file is unavailable.');
    res.set({
      'Content-Type': row.mime_type,
      'Content-Length': String(size),
      'Content-Disposition': disposition(row.filename),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
    });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).on('error', next).pipe(res);
  });
}
