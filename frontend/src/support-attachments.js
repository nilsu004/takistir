import { api } from './api.js';
import { sendSupportMessage } from './support.js';

export const attachmentTypes = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'video/mp4',
  'video/webm',
].join(',');

const path = (id) =>
  '/support/conversations/' + encodeURIComponent(id) + '/attachments';

export function downloadUrl(id, attachmentId) {
  return '/api' + path(id) + '/' + encodeURIComponent(attachmentId);
}

export async function listAttachments(id, signal) {
  const { attachments } = await api(path(id), { signal });
  return attachments;
}

export function isClosedChat(error) {
  // A different file reusing a key also returns 409.
  return (
    error.status === 409 && error.message === 'This conversation is closed.'
  );
}

async function upload(id, file, key, signal) {
  // api() encodes bodies as JSON. SCRUM-103 expects the original bytes.
  const response = await fetch('/api' + path(id), {
    method: 'POST',
    credentials: 'same-origin',
    signal,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Takistir-Request': '1',
      'X-Attachment-Key': key,
      'X-Attachment-Name': encodeURIComponent(file.name),
    },
    body: file,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.id) {
    const error = new Error(result?.error || 'The file could not be uploaded.');
    error.status = response.status;
    throw error;
  }
  return result;
}

// One selection owns both retry keys. If only the live notification failed,
// retry that message without uploading the file a second time.
export function prepareAttachment(file) {
  if (!file.size) throw new Error('The file is empty.');
  if (file.size > 10 * 1024 * 1024)
    throw new Error('Choose a file of 10 MB or less.');
  const key = crypto.randomUUID();
  let saved;
  return {
    name: file.name,
    get uploaded() {
      return Boolean(saved);
    },
    async send(id, onUploaded, signal) {
      if (!saved) {
        saved = await upload(id, file, key, signal);
        onUploaded(saved);
      }
      signal?.throwIfAborted();
      return sendSupportMessage(id, {
        key: 'attachment-' + key,
        body: 'Shared a file: ' + saved.filename,
      });
    },
  };
}
