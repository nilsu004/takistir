import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeMessages, subscribe } from './support.js';

test('history, live events and send responses merge once in numeric order', () => {
  const ids = ['9', '10', '9007199254740992', '9007199254740993'];
  const rows = ids.map((id) => ({ id }));
  assert.deepEqual(mergeMessages([rows[3], rows[1]], rows.slice(0, 3)), rows);
});

test('stream starts after the last history page and closes on cleanup', async (t) => {
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (path) => {
    paths.push(path);
    const id = String(paths.length);
    return Response.json({
      messages: [{ id }],
      nextCursor: id,
      hasMore: id === '1',
    });
  });
  const original = globalThis.EventSource;
  t.after(() => {
    if (original) globalThis.EventSource = original;
    else delete globalThis.EventSource;
  });
  let stream;
  globalThis.EventSource = class {
    constructor(url) {
      this.url = url;
      stream = this;
    }
    close() {
      this.closed = true;
    }
  };
  const rows = [];
  const stop = subscribe(
    'abc',
    (batch) => rows.push(...batch),
    () => {},
  );
  await new Promise((resolve) => setImmediate(resolve));
  const base = '/api/support/conversations/abc/';
  assert.deepEqual(paths, [
    base + 'messages?after=0',
    base + 'messages?after=1',
  ]);
  assert.equal(stream.url, base + 'events?after=2');
  stream.onmessage({ data: '{"id":"3"}' });
  assert.deepEqual(
    rows.map((row) => row.id),
    ['1', '2', '3'],
  );
  stop();
  assert.equal(stream.closed, true);
});
