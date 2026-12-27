import { api } from './api.js';

const root = '/support/conversations';

export function mergeMessages(rows, incoming) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const row of incoming) byId.set(row.id, row);
  // IDs are decimal strings and may exceed Number.MAX_SAFE_INTEGER.
  return [...byId.values()].sort(
    (a, b) => a.id.length - b.id.length || a.id.localeCompare(b.id),
  );
}

export async function sendSupportMessage(id, payload) {
  return api(id ? root + '/' + id + '/messages' : root, {
    method: 'POST',
    body: payload,
  });
}

export function subscribe(id, receive, status) {
  const controller = new AbortController();
  const { signal } = controller;
  let stream;
  const path = root + '/' + id;
  async function start() {
    status('Connecting…');
    let cursor = '0';
    try {
      while (!signal.aborted) {
        const page = await api(path + '/messages?after=' + cursor, { signal });
        if (signal.aborted) return;
        receive(page.messages);
        cursor = page.nextCursor;
        if (!page.hasMore) {
          if (page.closed) return status('Chat closed');
          break;
        }
      }
      stream = new EventSource('/api' + path + '/events?after=' + cursor);
      stream.addEventListener('closed', () => {
        stream.close();
        if (!signal.aborted) status('Chat closed');
      });
      stream.onopen = () => status('Connected');
      stream.onmessage = (event) => receive([JSON.parse(event.data)]);
      stream.onerror = () =>
        status(
          stream.readyState === EventSource.CLOSED
            ? 'Disconnected'
            : 'Reconnecting…',
        );
    } catch (error) {
      if (!signal.aborted)
        status(error.status === 404 ? 'Unavailable' : 'Disconnected');
    }
  }
  start();
  return () => {
    controller.abort();
    stream?.close();
  };
}

export function readConversationId(key) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function saveConversationId(key, id) {
  try {
    if (id === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, id);
  } catch {
    // React state keeps the conversation usable without reload persistence.
  }
}
