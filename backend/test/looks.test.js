import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { freshDb, stopServer } from './postgres.js';

after(stopServer);

async function setup(t) {
  const { db } = await freshDb(t);
  const server = createApp({ db }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  function client() {
    let cookie = '';
    return async (path, method = 'GET', body) => {
      const response = await fetch(
        `http://127.0.0.1:${server.address().port}/api${path}`,
        {
          method,
          headers: {
            'Content-Type': 'application/json',
            'X-Takistir-Request': '1',
            Cookie: cookie,
          },
          body: body && JSON.stringify(body),
        },
      );
      for (const c of response.headers.getSetCookie())
        if (c.startsWith('takistir_session=')) cookie = c.split(';')[0];
      return { status: response.status, body: await response.json() };
    };
  }

  const manager = client();
  const login = await manager('/auth/login', 'POST', {
    email: 'manager@takistir.local',
    password: 'ManagerDemo!24',
  });
  assert.equal(login.status, 200);

  const guest = client();
  const guestLooks = async () => (await guest('/state')).body.state.looks;
  return { manager, guestLooks };
}

const look = { name: 'Pearl set', ids: ['TK-004', 'TK-001', 'TK-002'] };

test('a look saved by the manager is visible in another session', async (t) => {
  const { manager, guestLooks } = await setup(t);
  assert.deepEqual(await guestLooks(), []);

  const saved = await manager('/manager/looks', 'POST', look);
  assert.equal(saved.status, 200);

  const looks = await guestLooks();
  assert.equal(looks.length, 1);
  assert.equal(looks[0].name, 'Pearl set');
  assert.deepEqual(looks[0].ids, look.ids);
});

test('the manager can edit and delete a look', async (t) => {
  const { manager, guestLooks } = await setup(t);
  await manager('/manager/looks', 'POST', look);
  const { id } = (await guestLooks())[0];

  const changed = { name: 'New name', ids: ['TK-002', 'TK-004'] };
  const edited = await manager(`/manager/looks/${id}`, 'PUT', changed);
  assert.equal(edited.status, 200);
  assert.deepEqual(await guestLooks(), [{ id, ...changed }]);

  const deleted = await manager(`/manager/looks/${id}`, 'DELETE');
  assert.equal(deleted.status, 200);
  assert.deepEqual(await guestLooks(), []);
});

test('invalid looks are not saved', async (t) => {
  const { manager, guestLooks } = await setup(t);
  const invalid = [
    { name: '', ids: ['TK-001', 'TK-002'] },
    { name: 'One product', ids: ['TK-001'] },
    { name: 'Same product twice', ids: ['TK-001', 'TK-001'] },
    { name: 'Unknown product', ids: ['TK-001', 'TK-UNKNOWN'] },
    {
      name: 'Six products',
      ids: ['TK-001', 'TK-002', 'TK-003', 'TK-004', 'TK-005', 'TK-006'],
    },
  ];
  for (const body of invalid)
    assert.equal((await manager('/manager/looks', 'POST', body)).status, 400);
  assert.deepEqual(await guestLooks(), []);
});

test('a failed edit keeps the old look', async (t) => {
  const { manager, guestLooks } = await setup(t);
  await manager('/manager/looks', 'POST', look);
  const before = await guestLooks();

  const result = await manager(`/manager/looks/${before[0].id}`, 'PUT', {
    name: 'Broken',
    ids: ['TK-001', 'TK-UNKNOWN'],
  });
  assert.equal(result.status, 400);
  assert.deepEqual(await guestLooks(), before);
});

test('editing or deleting a missing look gives 404', async (t) => {
  const { manager } = await setup(t);
  for (const id of ['999', 'abc']) {
    const path = `/manager/looks/${id}`;
    assert.equal((await manager(path, 'PUT', look)).status, 404);
    assert.equal((await manager(path, 'DELETE')).status, 404);
  }
});
