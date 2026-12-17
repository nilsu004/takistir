import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { detectMimeType } from '../src/support-attachments.js';
import {
  claimConversation,
  closeConversation,
} from '../src/support-storage.js';
import { anotherUser, buyer, salesperson } from './order-fixtures.js';
import { freshDb, stopServer } from './postgres.js';

// SCRUM-103: upload and download of support chat attachments (R13, R17).

after(stopServer);

const path = '/api/support/conversations';
const agent = { id: 'SA-001', role: 'support-agent' };
const limit = 64 * 1024;

const files = {
  pdf: Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(200)]),
  jpeg: Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    randomBytes(200),
  ]),
  png: Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    randomBytes(200),
  ]),
  gif: Buffer.concat([Buffer.from('GIF89a'), randomBytes(200)]),
  webp: Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.from([0x10, 0, 0, 0]),
    Buffer.from('WEBPVP8 '),
    randomBytes(200),
  ]),
  mp4: Buffer.concat([
    Buffer.from([0, 0, 0, 0x18]),
    Buffer.from('ftypisom'),
    randomBytes(200),
  ]),
  webm: Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84]),
    Buffer.from('webm'),
    randomBytes(200),
  ]),
};

async function fixture(t, { maxBytes = limit } = {}) {
  const { db } = await freshDb(t);
  const dir = await mkdtemp(join(tmpdir(), 'takistir-attachments-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createApp({
    db,
    supportAttachments: { dir, maxBytes },
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    return closed;
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function client(user) {
    let cookie = '';
    if (user) {
      const token = randomBytes(32).toString('hex');
      const hash = createHash('sha256').update(token).digest('hex');
      await db.query(
        "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES ($1,$2,now()+interval '1 hour')",
        [hash, user.id],
      );
      cookie = `takistir_session=${token}`;
    }
    return async (route, { method = 'GET', body, headers = {} } = {}) => {
      const response = await fetch(base + route, {
        method,
        headers: {
          'X-Takistir-Request': '1',
          ...(cookie && { Cookie: cookie }),
          ...headers,
        },
        body,
        signal: AbortSignal.timeout(8_000),
      });
      const issued = response.headers.get('set-cookie');
      if (issued) cookie = issued.split(';')[0];
      return response;
    };
  }
  async function start(c) {
    const response = await c(path, { method: 'POST' });
    assert.equal(response.status, 201);
    return (await response.json()).id;
  }
  const stored = async () => await readdir(dir).catch(() => []);
  return { db, dir, client, start, stored };
}

const upload = (
  c,
  id,
  bytes,
  { key = 'file-1', name = 'photo.png', type } = {},
) =>
  c(`${path}/${id}/attachments`, {
    method: 'POST',
    body: bytes,
    headers: {
      'Content-Type': type ?? 'application/octet-stream',
      ...(key !== null && { 'X-Attachment-Key': key }),
      ...(name !== null && { 'X-Attachment-Name': encodeURIComponent(name) }),
    },
  });

async function claimed(t) {
  const f = await fixture(t);
  const customer = await f.client(buyer);
  const assigned = await f.client(agent);
  const id = await f.start(customer);
  await f.db.tx((c) => claimConversation(c, agent, id));
  return { ...f, customer, assigned, id };
}

test('file types are detected from their bytes, not from names or claims', () => {
  assert.equal(detectMimeType(files.pdf), 'application/pdf');
  assert.equal(detectMimeType(files.jpeg), 'image/jpeg');
  assert.equal(detectMimeType(files.png), 'image/png');
  assert.equal(detectMimeType(files.gif), 'image/gif');
  assert.equal(detectMimeType(files.webp), 'image/webp');
  assert.equal(detectMimeType(files.mp4), 'video/mp4');
  assert.equal(detectMimeType(files.webm), 'video/webm');
  for (const bytes of [
    Buffer.from('MZ\x90\x00 windows program'),
    Buffer.from('<html><script>alert(1)</script>'),
    Buffer.from('plain text pretending to be a photo'),
    // HEIC photos and QuickTime movies share MP4's "ftyp" box.
    Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic')]),
    Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from('ftypqt  ')]),
    // A Matroska file that is not WebM.
    Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
      Buffer.from('matroska'),
    ]),
    Buffer.from('%PD'),
    Buffer.alloc(0),
  ])
    assert.equal(detectMimeType(bytes), null, bytes.toString('latin1'));
});

test('a customer uploads a photo and the assigned agent downloads the same bytes safely', async (t) => {
  const { customer, assigned, id, stored } = await claimed(t);
  const name = 'İade fotoğrafı "kutu".png';
  const sent = await upload(customer, id, files.png, { name });
  assert.equal(sent.status, 201);
  const meta = await sent.json();
  assert.equal(meta.senderKind, 'customer');
  assert.equal(meta.filename, name);
  assert.equal(meta.mimeType, 'image/png');
  assert.equal(meta.byteSize, files.png.length);
  assert.equal(
    meta.sha256,
    createHash('sha256').update(files.png).digest('hex'),
  );
  assert.equal((await stored()).length, 1);
  assert(!(await stored())[0].includes('png'), 'stored under a random name');

  const list = await (await assigned(`${path}/${id}/attachments`)).json();
  assert.deepEqual(list.attachments, [meta]);
  assert(!JSON.stringify(list).includes('storage'));

  const download = await assigned(`${path}/${id}/attachments/${meta.id}`);
  assert.equal(download.status, 200);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), files.png);
  assert.equal(download.headers.get('content-type'), 'image/png');
  assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
  assert.match(download.headers.get('content-security-policy'), /sandbox/);
  assert.match(download.headers.get('cache-control'), /no-store/);
  const disposition = download.headers.get('content-disposition');
  assert.match(disposition, /^attachment; filename="[\x20-\x7e]+"; /);
  assert(disposition.includes(`filename*=UTF-8''${encodeURIComponent(name)}`));
});

test('an agent sends a PDF and a video back, and the customer receives them', async (t) => {
  const { customer, assigned, id } = await claimed(t);
  const pdf = await upload(assigned, id, files.pdf, {
    key: 'invoice',
    name: 'fatura.pdf',
  });
  assert.equal(pdf.status, 201);
  const video = await upload(assigned, id, files.mp4, {
    key: 'how-to',
    name: 'nasıl takılır.mp4',
  });
  assert.equal(video.status, 201);
  const { attachments } = await (
    await customer(`${path}/${id}/attachments`)
  ).json();
  assert.deepEqual(
    attachments.map((a) => [a.senderKind, a.mimeType]),
    [
      ['agent', 'application/pdf'],
      ['agent', 'video/mp4'],
    ],
  );
  const got = await customer(`${path}/${id}/attachments/${attachments[0].id}`);
  assert.equal(got.status, 200);
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), files.pdf);
});

test('a guest can attach files to their own chat with their support cookie', async (t) => {
  const { client, start, db } = await fixture(t);
  const guest = await client();
  const id = await start(guest);
  const sent = await upload(guest, id, files.jpeg, { name: 'kolye.jpg' });
  assert.equal(sent.status, 201);
  const meta = await sent.json();
  assert.equal(meta.senderKind, 'guest');
  const back = await guest(`${path}/${id}/attachments/${meta.id}`);
  assert.deepEqual(Buffer.from(await back.arrayBuffer()), files.jpeg);
  // Without the cookie the same conversation is invisible.
  const stranger = await client();
  assert.equal(
    (await stranger(`${path}/${id}/attachments/${meta.id}`)).status,
    404,
  );
  assert.equal((await upload(stranger, id, files.jpeg)).status, 404);
  assert.equal(
    (await db.query('SELECT count(*)::int AS n FROM support_attachments'))
      .rows[0].n,
    1,
  );
});

test('only conversation participants can upload, list or download', async (t) => {
  const { db, client, customer, assigned, id, stored } = await claimed(t);
  const meta = await (await upload(customer, id, files.png)).json();
  const outsiders = [
    await client(await anotherUser(db, 'CU-OTHER')),
    await client(await anotherUser(db, 'SA-OTHER', 'support-agent')),
    await client(salesperson),
    await client({ id: 'PM-001', role: 'product-manager' }),
    await client(),
  ];
  for (const outsider of outsiders) {
    assert.equal((await upload(outsider, id, files.gif)).status, 404);
    assert.equal((await outsider(`${path}/${id}/attachments`)).status, 404);
    assert.equal(
      (await outsider(`${path}/${id}/attachments/${meta.id}`)).status,
      404,
    );
  }
  // An agent who has not claimed the chat is an outsider too.
  const queued = await customer(path, { method: 'POST' });
  const otherId = (await queued.json()).id;
  assert.equal((await upload(assigned, otherId, files.gif)).status, 404);
  // A real attachment id cannot be read through another conversation.
  const mine = await customer(`${path}/${otherId}/attachments/${meta.id}`);
  assert.equal(mine.status, 404);
  assert.equal((await stored()).length, 1);
});

test('unsupported, disguised, empty or oversized files get clear errors and are not stored', async (t) => {
  const { customer, id, stored, db } = await claimed(t);
  const cases = [
    [Buffer.from('MZ fake program'), { name: 'virus.png' }, 415, /PDF, JPEG/],
    [Buffer.from('<svg onload=alert(1)>'), { name: 'a.svg' }, 415, /PDF/],
    [files.png, { type: 'image/png' }, 415, /octet-stream/],
    [Buffer.alloc(0), {}, 400, /empty/],
    [Buffer.alloc(limit + 1, 0xff), {}, 413, /too large/],
    [files.png, { key: null }, 400, /retry key/],
    [files.png, { name: null }, 400, /Filename/],
    [files.png, { name: '../../etc/passwd' }, 400, /paths/],
    [files.png, { name: 'x'.repeat(256) }, 400, /255/],
  ];
  for (const [bytes, options, status, message] of cases) {
    const r = await upload(customer, id, bytes, options);
    assert.equal(r.status, status, JSON.stringify(options));
    assert.match((await r.json()).error, message);
  }
  const badEncoding = await customer(`${path}/${id}/attachments`, {
    method: 'POST',
    body: files.png,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Attachment-Key': 'k',
      'X-Attachment-Name': '%E0%A4%A',
    },
  });
  assert.equal(badEncoding.status, 400);
  assert.deepEqual(await stored(), []);
  assert.equal(
    (await db.query('SELECT count(*)::int AS n FROM support_attachments'))
      .rows[0].n,
    0,
  );
});

test('uploads need the request protection header', async (t) => {
  const { customer, id } = await claimed(t);
  const r = await customer(`${path}/${id}/attachments`, {
    method: 'POST',
    body: files.png,
    headers: {
      'X-Takistir-Request': '0',
      'Content-Type': 'application/octet-stream',
      'X-Attachment-Key': 'k',
      'X-Attachment-Name': 'a.png',
    },
  });
  assert.equal(r.status, 403);
});

test('retries with the same key store one file; a different file under that key is refused', async (t) => {
  const { customer, id, stored } = await claimed(t);
  const first = await upload(customer, id, files.png, { key: 'retry' });
  assert.equal(first.status, 201);
  const again = await upload(customer, id, files.png, { key: 'retry' });
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), await first.json());
  const other = await upload(customer, id, files.gif, { key: 'retry' });
  assert.equal(other.status, 409);
  assert.equal((await stored()).length, 1);
});

test('the same upload sent twice at once is stored exactly once', async (t) => {
  const { customer, id, stored, db } = await claimed(t);
  const results = await Promise.all(
    Array.from({ length: 4 }, () =>
      upload(customer, id, files.webm, { key: 'parallel', name: 'v.webm' }),
    ),
  );
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 200, 200, 201]);
  const ids = new Set(
    await Promise.all(results.map(async (r) => (await r.json()).id)),
  );
  assert.equal(ids.size, 1);
  assert.equal((await stored()).length, 1);
  assert.equal(
    (await db.query('SELECT count(*)::int AS n FROM support_attachments'))
      .rows[0].n,
    1,
  );
});

test('a closed chat accepts no new files but keeps earlier ones downloadable', async (t) => {
  const { db, customer, assigned, id } = await claimed(t);
  const meta = await (await upload(customer, id, files.png)).json();
  await db.tx((c) => closeConversation(c, { user: agent }, id));
  const late = await upload(assigned, id, files.pdf, { key: 'late' });
  assert.equal(late.status, 409);
  const old = await customer(`${path}/${id}/attachments/${meta.id}`);
  assert.equal(old.status, 200);
  assert.deepEqual(Buffer.from(await old.arrayBuffer()), files.png);
});

test('a missing file on disk is reported as unavailable, not served as something else', async (t) => {
  const { customer, id, dir } = await claimed(t);
  const meta = await (await upload(customer, id, files.png)).json();
  await rm(dir, { recursive: true, force: true });
  const r = await customer(`${path}/${id}/attachments/${meta.id}`);
  assert.equal(r.status, 404);
  assert.match((await r.json()).error, /unavailable/);
});
