import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from './api.js';

test('claiming a support conversation accepts a 204 response without JSON', async (t) => {
  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status: 204 }),
  );
  const path = '/support/conversations/demo-id/claim';
  assert.equal(await api(path, { method: 'POST' }), null);
  assert.equal(fetchMock.mock.callCount(), 1);
  const [url, options] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, `/api${path}`);
  assert.equal(options.method, 'POST');
});
