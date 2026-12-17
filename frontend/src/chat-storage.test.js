import { readConversationId, saveConversationId } from './support.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

function blockStorage(t, get) {
  const original = Object.getOwnPropertyDescriptor(
    globalThis,
    'sessionStorage',
  );
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    get,
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else delete globalThis.sessionStorage;
  });
}

function denied() {
  throw new DOMException('Storage blocked', 'SecurityError');
}

test('closed and open chat render even when accessing sessionStorage throws', async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: { middlewareMode: true, ws: false, watch: null },
    appType: 'custom',
  });
  t.after(() => vite.close());
  const { Chat } = await vite.ssrLoadModule('/src/components.jsx');
  const { StoreContext } = await vite.ssrLoadModule('/src/store-context.js');
  blockStorage(t, denied);
  for (const chatOpen of [false, true]) {
    const html = renderToStaticMarkup(
      createElement(
        StoreContext.Provider,
        { value: { chatOpen, user: null } },
        createElement(Chat),
      ),
    );
    assert.match(html, /Live chat/);
  }
});

test('blocked reads, writes and resets do not interrupt the conversation', (t) => {
  blockStorage(t, () => ({
    getItem: denied,
    setItem: denied,
    removeItem: denied,
  }));
  assert.equal(readConversationId('support:guest'), null);
  assert.doesNotThrow(() => saveConversationId('support:guest', 'abc'));
  assert.doesNotThrow(() => saveConversationId('support:guest', null));
});

test('available storage restores and resets only the selected conversation', (t) => {
  const ids = new Map();
  blockStorage(t, () => ({
    getItem: (key) => ids.get(key) ?? null,
    setItem: (key, id) => ids.set(key, id),
    removeItem: (key) => ids.delete(key),
  }));
  saveConversationId('support:guest', 'abc');
  saveConversationId('support:customer:1', 'xyz');
  assert.equal(readConversationId('support:guest'), 'abc');
  saveConversationId('support:guest', null);
  assert.equal(readConversationId('support:guest'), null);
  assert.equal(readConversationId('support:customer:1'), 'xyz');
});
