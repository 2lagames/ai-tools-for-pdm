import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { SLOT_TIMES, getMoscowDate, getState, openDb } from '../src/db.js';
import { createServer } from '../src/server.js';

const dir = mkdtempSync(path.join(os.tmpdir(), 'boris-stage4-'));
let fileCount = 0;
const newDbFile = () => path.join(dir, `test-${++fileCount}.sqlite`);

after(() => rmSync(dir, { recursive: true, force: true }));

async function startServer(db) {
  const server = createServer(db);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function stopServer(server) {
  await new Promise((resolve) => server.close(resolve));
}

function findSlot(state, slotTime) {
  return state.slots.find((slot) => slot.slot_time === slotTime);
}

function book(base, body) {
  return fetch(`${base}/api/slots/book`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function feed(base, employeeName) {
  return fetch(`${base}/api/feedings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ employeeName }),
  });
}

test('разметка, стили и скрипт: семантика, адаптивность и базовая доступность', async () => {
  const db = openDb(':memory:');
  const { server, base } = await startServer(db);

  try {
    const html = await (await fetch(`${base}/`)).text();
    const css = await (await fetch(`${base}/styles.css`)).text();
    const js = await (await fetch(`${base}/app.js`)).text();

    assert.ok(html.includes('name="viewport"'));
    assert.ok(html.includes('width=device-width'));
    for (const tag of ['<header', '<main', '<section', '<aside']) {
      assert.ok(html.includes(tag), `нет ${tag}`);
    }
    assert.ok(html.includes('for="feeding-name"'));
    assert.ok(html.includes('role="alert"'));
    assert.ok(html.includes('class="button button--secondary"'));

    assert.ok(css.includes('align-items: start'));
    assert.ok(css.includes('min(100%,'));
    assert.ok(css.includes(':focus-visible'));
    assert.ok(css.includes(':disabled'));
    assert.ok(css.includes('min-height: 2.75rem'));
    assert.ok(css.includes('font-size: 1rem'));
    assert.ok(css.includes('#d4cec6'));
    assert.ok(css.includes('#3a352f'));

    for (const token of ['aria-label', 'aria-expanded', 'aria-invalid', 'aria-describedby']) {
      assert.ok(js.includes(token), `нет ${token}`);
    }
    assert.ok(!js.includes('Слот свободен'));
    assert.ok(!js.includes('innerHTML'));
    assert.ok(!js.includes('outerHTML'));
    assert.ok(!js.includes('insertAdjacentHTML'));
  } finally {
    await stopServer(server);
    db.close();
  }
});

test('сквозная регрессия 7 DoD: слоты, запись, 400, 409, кормление и персистентность', async () => {
  const dbPath = newDbFile();
  let db = openDb(dbPath);
  const { server, base } = await startServer(db);

  try {
    const initial = await (await fetch(`${base}/api/state`)).json();
    assert.equal(initial.date, getMoscowDate());
    assert.deepEqual(
      initial.slots.map((slot) => slot.slot_time),
      SLOT_TIMES
    );
    assert.ok(initial.slots.every((slot) => slot.booked_by === null));
    assert.equal(initial.lastFeeding, null);

    const empty = await book(base, { slotTime: '09:00', employeeName: '   ' });
    assert.equal(empty.status, 400);
    assert.deepEqual(await empty.json(), { error: 'Введите ФИО' });

    const first = await book(base, { slotTime: '09:00', employeeName: 'Анна Тестова' });
    assert.equal(first.status, 200);
    const bookedAt = findSlot(await first.json(), '09:00').booked_at;
    assert.ok(bookedAt);

    const conflict = await book(base, { slotTime: '09:00', employeeName: 'Илья Примеров' });
    assert.equal(conflict.status, 409);
    const conflictPayload = await conflict.json();
    assert.ok(conflictPayload.error.includes('Анна Тестова'));
    assert.equal(findSlot(conflictPayload.state, '09:00').booked_by, 'Анна Тестова');
    assert.equal(findSlot(conflictPayload.state, '09:00').booked_at, bookedAt);

    const fed = await feed(base, 'Анна Тестова');
    assert.equal(fed.status, 201);
    const fedState = await fed.json();
    assert.equal(fedState.lastFeeding.employee_name, 'Анна Тестова');

    const refed = await feed(base, 'Илья Примеров');
    assert.equal(refed.status, 201);
    assert.equal((await refed.json()).lastFeeding.employee_name, 'Илья Примеров');

    const stored = await (await fetch(`${base}/api/state`)).json();
    assert.equal(findSlot(stored, '09:00').booked_by, 'Анна Тестова');
    assert.equal(findSlot(stored, '09:00').booked_at, bookedAt);
    assert.equal(stored.lastFeeding.employee_name, 'Илья Примеров');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM feedings').get().n, 2);
  } finally {
    await stopServer(server);
    db.close();
  }

  db = openDb(dbPath);
  const restored = getState(db, getMoscowDate());
  assert.equal(findSlot(restored, '09:00').booked_by, 'Анна Тестова');
  assert.equal(restored.slots.length, 5);
  assert.equal(restored.lastFeeding.employee_name, 'Илья Примеров');
  db.close();

  const appSource = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(!appSource.includes('innerHTML'));
  assert.ok(!appSource.includes('outerHTML'));
  assert.ok(!appSource.includes('insertAdjacentHTML'));
});
