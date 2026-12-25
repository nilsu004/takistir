import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  attachmentTypes,
  downloadUrl,
  isClosedChat,
  listAttachments,
  prepareAttachment,
} from './support-attachments.js';

const file = new File(['%PDF-1.7'], 'Gümüş & gold #1.pdf', {
  type: 'application/pdf',
});
const saved = {
  id: 'first',
  filename: file.name,
  mimeType: file.type,
  byteSize: file.size,
  senderKind: 'guest',
};
const base = '/api/support/conversations/abc/attachments';

test('input accepts all supported formats and checks size before opening a chat', () => {
  assert.equal(
    attachmentTypes,
    'application/pdf,image/jpeg,image/png,image/gif,image/webp,video/mp4,video/webm',
  );
  assert.throws(() => prepareAttachment(new File([], 'empty.pdf')), /empty/);
  assert.doesNotThrow(() =>
    prepareAttachment({ name: 'limit.pdf', size: 10 * 1024 * 1024 }),
  );
  assert.throws(
    () => prepareAttachment({ size: 10 * 1024 * 1024 + 1 }),
    /10 MB/,
  );
});

test('a lost upload response retries the original raw file and key, then notifies the chat', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, ...options });
    if (requests.length === 1) throw new TypeError('Connection lost');
    if (url === base) return Response.json(saved);
    return Response.json({ id: '42', ...JSON.parse(options.body) });
  });
  const task = prepareAttachment(file);
  const received = [];
  const send = () => task.send('abc', (item) => received.push(item));
  await assert.rejects(send, /Connection lost/);
  const message = await send();
  assert.deepEqual(received, [saved]);
  assert.equal(message.body, 'Shared a file: ' + file.name);
  const [first, retry, notice] = requests;
  assert.equal(first.url, base);
  assert.equal(first.method, 'POST');
  assert.equal(first.credentials, 'same-origin');
  assert.equal(first.body, file);
  assert.equal(first.headers['Content-Type'], 'application/octet-stream');
  assert.equal(first.headers['X-Takistir-Request'], '1');
  assert.equal(
    first.headers['X-Attachment-Name'],
    encodeURIComponent(file.name),
  );
  assert.match(first.headers['X-Attachment-Key'], /^[a-f0-9-]{36}$/);
  assert.deepEqual(first.headers, retry.headers);
  assert.equal(notice.url, '/api/support/conversations/abc/messages');
  await prepareAttachment(file).send('abc', () => {});
  assert.notEqual(
    first.headers['X-Attachment-Key'],
    requests[3].headers['X-Attachment-Key'],
  );
});

test('retrying a failed message preserves its key without uploading again', async (t) => {
  const notices = [];
  let uploads = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === base) {
      uploads++;
      return Response.json(saved, { status: 201 });
    }
    notices.push(JSON.parse(options.body));
    if (notices.length === 1)
      return Response.json({ error: 'Try later' }, { status: 503 });
    return Response.json({ id: '10' });
  });
  const task = prepareAttachment(file);
  const send = () => task.send('abc', () => {});
  await assert.rejects(send, /Try later/);
  assert.equal(task.uploaded, true);
  await send();
  assert.equal(uploads, 1);
  assert.equal(notices.length, 2);
  assert.deepEqual(notices[0], notices[1]);
});

test('server errors are preserved and only a closed chat disables new uploads on 409', async (t) => {
  let failure;
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: failure.message }, { status: failure.status }),
  );
  for (const [status, message] of [
    [400, 'Invalid name'],
    [404, 'Conversation not found.'],
    [409, 'This retry key belongs to a different attachment.'],
    [409, 'This conversation is closed.'],
    [413, 'Request body too large.'],
    [415, 'Not a supported format'],
  ]) {
    failure = { status, message };
    await assert.rejects(
      prepareAttachment(file).send('abc', assert.fail),
      (e) => {
        assert.equal(e.status, status);
        assert.equal(e.message, message);
        assert.equal(
          isClosedChat(e),
          message === 'This conversation is closed.',
        );
        return true;
      },
    );
  }
});

test('attachment requests use the conversation URL and forward cancellation', async (t) => {
  const { signal } = new AbortController();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, base);
    assert.equal(options.signal, signal);
    assert.equal(options.method, 'GET');
    return Response.json({ attachments: [saved] });
  });
  assert.deepEqual(await listAttachments('abc', signal), [saved]);
  assert.equal(downloadUrl('abc', 'first'), base + '/first');
});

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  server: { middlewareMode: true, ws: false, watch: null },
  appType: 'custom',
});
after(() => vite.close());
const { ChatAttachments, AttachmentList } = await vite.ssrLoadModule(
  '/src/ChatAttachments.jsx',
);
const { Chat } = await vite.ssrLoadModule('/src/components.jsx');
const { StoreContext } = await vite.ssrLoadModule('/src/store-context.js');

test('files use download links, escaped names, sender labels and inline image/video controls', () => {
  const files = [
    saved,
    {
      ...saved,
      id: 'second',
      filename: '<img onerror=x>.png',
      senderKind: 'agent',
      mimeType: 'image/png',
    },
    {
      ...saved,
      id: 'third',
      filename: 'clip.webm',
      senderKind: 'customer',
      mimeType: 'video/webm',
    },
  ];
  const html = renderToStaticMarkup(
    createElement(AttachmentList, { id: 'abc', files, agent: true }),
  );
  assert.ok(html.includes('href="' + base + '/first"'));
  assert.match(html, /download="Gümüş &amp; gold #1.pdf"/);
  assert.match(html, /&lt;img onerror=x&gt;/);
  assert.doesNotMatch(html, /<img onerror/);
  assert.match(html, /<img [^>]*src="[^"]+\/second"/);
  assert.match(html, /<video [^>]*controls[^>]*src="[^"]+\/third"/);
  for (const sender of ['You', 'Guest', 'Customer'])
    assert.ok(html.includes(sender + ' ·'));
});

test('closed chats have no upload control and customers and guests can attach their first file', () => {
  assert.doesNotMatch(
    renderToStaticMarkup(createElement(ChatAttachments, { closed: true })),
    /type="file"/,
  );
  for (const role of [null, 'customer', 'sales-manager', 'product-manager']) {
    const value = { chatOpen: true, user: role ? { role, id: '1' } : null };
    const html = renderToStaticMarkup(
      createElement(StoreContext.Provider, { value }, createElement(Chat)),
    );
    assert.equal(html.includes('type="file"'), !role || role === 'customer');
  }
});
